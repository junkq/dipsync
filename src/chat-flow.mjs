import { randomUUID } from 'node:crypto'
import { highlights, clip } from './format.mjs'
import { createStoreChat } from './store-chat.mjs'

function readInput(ctx) {
  if (ctx.callbackQuery?.data) return { type: 'button', data: ctx.callbackQuery.data }
  if (ctx.message?.document) return { type: 'file', data: ctx.message.document }
  const text = ctx.message?.text?.trim()
  if (text) return { type: text.startsWith('/') ? 'command' : 'question', data: text }
  if (ctx.message) return { type: 'unsupported' }
}

// Для долгих действий меняем одно сообщение. Быстрые переходы обходятся без статуса.
function presenter(ctx, session, initialMessageId) {
  let messageId = initialMessageId
  let previous = session.keyboard
  let previousStatus
  return async function show(view, signal) {
    signal?.throwIfAborted()
    const buttons = view.buttons ?? []
    const hint = view.chatHint && ctx.t('chat-hint')
    const body = clip(view.text, hint ? 4094 - hint.length : 4096)
    const text = hint ? body + '\n\n' + hint : body
    if (!buttons.length && text === previousStatus) return

    const callbacks = new Map()
    const makeKey = button => {
      const id = randomUUID()
      callbacks.set(id, button)
      const style = button.style ?? (['apply', 'card-update', 'confirm-diff'].includes(button.action) ? 'success' :
        button.action === 'confirm-clear' ? 'danger' : undefined)
      return { text: button.label, callback_data: id, ...(style && { style }) }
    }
    const rows = buttons.map(row => (Array.isArray(row) ? row : [row]).map(makeKey)).filter(row => row.length)
    const entities = (view.entities ?? []).filter(e => e.length > 0 && e.offset + e.length <= body.length)
    if (hint) entities.push({ type: 'italic', offset: body.length + 2, length: hint.length })
    const options = { entities, reply_markup: { inline_keyboard: rows }, link_preview_options: { is_disabled: true } }
    if (previous && previous.messageId !== messageId && (buttons.length || !session.keyboard)) {
      // Старый ответ остаётся в переписке, но уже не предлагает устаревшие действия.
      await ctx.api.editMessageReplyMarkup(ctx.chat.id, previous.messageId,
        { reply_markup: { inline_keyboard: [] } }, signal).catch(() => {})
      previous = session.keyboard = null
      signal?.throwIfAborted()
    }
    if (messageId == null) {
      const result = await ctx.reply(text, options, signal)
      messageId = result.message_id
    } else {
      try {
        await ctx.api.editMessageText(ctx.chat.id, messageId, text, options, signal)
      } catch (error) {
        // Если пользователь удалил статус, отправляем результат новым сообщением.
        if (error.error_code !== 400 || !/message to edit not found/i.test(error.description)) throw error
        messageId = (await ctx.reply(text, options, signal)).message_id
      }
    }
    signal?.throwIfAborted()
    if (buttons.length) session.keyboard = { messageId, callbacks, rows: buttons, keep: view.keep }
    else if (session.keyboard?.messageId === messageId) session.keyboard = null
    previousStatus = buttons.length ? undefined : text
  }
}

async function notifyBusy(ctx, input, task) {
  const status = ctx.t('busy-' + task.stage)
  if (input.type === 'button') return ctx.answerCallbackQuery({ text: status })
  if (input.type === 'unsupported') return ctx.reply(status)
  const advice = ctx.t('busy-next-' + input.type, { file: clip(input.data.file_name ?? 'CSV', 80) })
  return ctx.reply(status + ' ' + advice)
}

function setContext(session, context = null) {
  session.context = context
  session.turns = []
}

// Обработчики получают (данные, job) и возвращают { text, buttons?, chatHint?, context? }.
// Все долгие операции используют job.signal. Запись — синхронная транзакция SQLite.
export function createChatFlow(handlers, { timeoutMs = 60_000, onError = () => {}, openai } = {}) {
  const sessions = new Map()
  const answer = handlers.question ?? createStoreChat({ openai })
  return async function chat(ctx, next) {
    const input = readInput(ctx)
    if (ctx.chat?.type !== 'private' || !ctx.from || !input) return next()
    const userId = ctx.from.id
    const restored = input.type === 'button' && !sessions.has(userId) && Boolean(handlers.menu)
    const session = sessions.get(userId) ?? { turns: [] }
    sessions.set(userId, session)
    if (session.task) return notifyBusy(ctx, input, session.task)

    // После перезапуска не повторяем действие со старой кнопки, особенно сохранение.
    if (restored) input.type = 'menu'
    const isButton = input.type === 'button'
    const keyboard = session.keyboard
    if (isButton) {
      const button = keyboard?.callbacks.get(input.data)
      if (!button || keyboard.messageId !== ctx.callbackQuery.message?.message_id) {
        return ctx.answerCallbackQuery({ text: ctx.t('button-expired') })
      }
      input.data = button
    }

    // Занимаем чат до первого await. Повторный клик не попадёт в обработчик.
    const task = { stage: 'other', saved: false }
    session.task = task
    const controller = new AbortController()
    const { signal } = controller
    const save = isButton && ['apply', 'replace', 'confirm-diff', 'card-update'].includes(input.data.action)
    const edit = isButton && !keyboard.keep && input.data.action !== 'sample'
    const show = presenter(ctx, session, edit ? keyboard.messageId : undefined)
    const t = (key, vars) => ctx.t(key, vars)
    const status = (stage, key, vars) => {
      signal.throwIfAborted()
      task.stage = stage
      return show({ text: t(key, vars) }, signal)
    }
    const job = {
      userId, t, signal,
      replyFile: (file, caption) => ctx.replyWithDocument(file, { caption }, signal),
      preparing: () => status('summary', 'progress-calculating'),
      comparing: () => status('file', 'upload-busy-history'),
      commit(write) {
        signal.throwIfAborted()
        if (!save || task.saved) throw new Error('Import must be confirmed once')
        const result = write()
        task.saved = true
        setContext(session)
        return result
      },
      summarizing(basicSummary) {
        if (!task.saved) throw new Error('Cannot announce an uncommitted import')
        task.basicSummary = basicSummary
        return status('summary', 'progress-summary')
      },
    }

    // Клавиатуру переносим к ответу со свежими callback_data. Команды нельзя
    // повторить из истории, а переход по кнопке не затирает ответ в переписке.
    function withMenu(reply, context) {
      const buttons = reply.buttons?.length ? reply.buttons
        : handlers.shortcuts?.(userId, context, t, keyboard?.rows) ?? keyboard?.rows
      // В ответе на вопрос уже не нужно предлагать пользователю написать в чат.
      const response = { entities: highlights(reply.text), ...reply, buttons, keep: true, chatHint: false }
      const pending = handlers.pendingFile?.(userId)
      if (pending && buttons?.flat().some(b => ['apply', 'replace', 'confirm-diff', 'card-update'].includes(b.action))) {
        const label = t('chat-pending', { file: clip(pending, 55) })
        const offset = response.text.length + 2
        response.text += '\n\n' + label
        response.entities = [...response.entities, { type: 'bold', offset, length: label.length }]
      }
      return response
    }

    async function perform() {
      if (restored) {
        await ctx.answerCallbackQuery({}, signal)
        return handlers.menu(job)
      }
      if (input.type === 'unsupported') return withMenu({ text: t('unsupported-message') }, session.context)
      if (isButton) {
        if (save || ['cancel', 'keep-previous'].includes(input.data.action)) session.keyboard = null
        await ctx.answerCallbackQuery({}, signal)
        if (['cancel', 'keep-previous', 'home', 'history', 'upload', 'current', 'confirm-clear'].includes(input.data.action)) {
          setContext(session)
        }
        if (save) await status('saving', 'progress-saving')
      } else if (input.type === 'file') {
        session.keyboard = null
        setContext(session)
        await status('file', 'upload-busy', { file: clip(input.data.file_name ?? 'CSV', 80) })
      } else if (input.type === 'question') {
        await status('answer', 'progress-answer')
        signal.throwIfAborted()
        const context = session.context ?? handlers.savedContext?.(userId, t)
        const reply = handlers.localQuestion?.(input.data, context, job)
          ?? await answer(input.data, { t, signal, userId, context, turns: session.turns })
        return withMenu(reply, context)
      }
      signal.throwIfAborted()
      return handlers[input.type](input.data, job)
    }

    let timer
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(signal.reason)
        }, timeoutMs)
      })
      let result
      try {
        result = await Promise.race([perform(), deadline])
      } catch (error) {
        const key = task.saved ? 'processing-saved'
          : signal.aborted ? 'processing-timeout'
          : input.type === 'question' ? 'chat-unavailable' : 'processing-error'
        onError(error, { stage: task.stage })
        result = task.basicSummary ?? (input.type === 'question' ? withMenu({ text: t(key) }, session.context) : { text: t(key) })
      }
      clearTimeout(timer)
      // Сообщение о тайм-ауте доставляем отдельно от уже отменённого запроса.
      await show(result, AbortSignal.timeout(10_000))
      if (Object.hasOwn(result, 'context')) {
        setContext(session, result.context)
      } else if (input.type === 'question' && result.remember && !signal.aborted) {
        // Только доставленные ответы текущего экрана. В SQLite переписку не пишем.
        session.turns = [...session.turns.slice(-2), { question: input.data, answer: result.text }]
      }
    } finally {
      clearTimeout(timer)
      controller.abort()
      delete session.task
    }
  }
}
