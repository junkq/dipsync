import { Bot } from 'grammy'
import { I18n } from '@grammyjs/i18n'
import { fileURLToPath } from 'node:url'
import { maxBytes, Issue } from './csv.mjs'
import { heading } from './format.mjs'
import { createChatFlow } from './chat-flow.mjs'
import { createHandlers } from './handlers.mjs'
import { createLuna } from './luna.mjs'

const i18n = new I18n({
  defaultLocale: 'ru', directory: fileURLToPath(new URL('../locales', import.meta.url)),
  fluentBundleOptions: { useIsolating: false },
})

function fileLoader(bot, token) {
  return async (doc, signal) => {
    const tooBig = () => new Issue('Размер файла превышает 5 МБ. Разделите таблицу на несколько CSV-файлов и отправьте их по очереди.')
    if (doc.file_size > maxBytes) throw tooBig()
    if (!doc.file_name?.toLowerCase().endsWith('.csv')) throw new Issue('Сохраните таблицу в формате CSV и отправьте её в чат как документ.')
    const file = await bot.api.getFile(doc.file_id, signal)
    if (file.file_size > maxBytes) throw tooBig()
    if (!file.file_path || !/^documents\/[a-zA-Z0-9._-]+$/u.test(file.file_path)) {
      throw new Issue('Не удалось получить файл из Telegram. Отправьте его ещё раз.')
    }
    const res = await fetch('https://api.telegram.org/file/bot' + token + '/' + file.file_path,
      { signal, redirect: 'error' })
    if (!res.ok) throw new Issue('Не удалось получить файл из Telegram. Отправьте его ещё раз.')
    const chunks = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > maxBytes) throw tooBig()
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
}

export function createApp({ token, db, botInfo, openai, download, onError = (_, meta) => {
  console.error('Ошибка обработки', meta.stage)
} }) {
  const bot = new Bot(token, { botInfo })
  const luna = createLuna(db, openai)
  const handlers = createHandlers({ db, luna, download: download ?? fileLoader(bot, token) })
  bot.use(i18n.middleware())
  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot || (!ctx.message && !ctx.callbackQuery)) return
    if (ctx.chat?.type !== 'private') {
      if (ctx.callbackQuery) return ctx.answerCallbackQuery({ text: ctx.t('private-only') })
      if (ctx.message?.text?.startsWith('/start')) await ctx.reply(ctx.t('private-only'))
      return
    }
    const code = /^\/start(?:@\w+)?\s+([\w-]+)$/u.exec(ctx.message?.text ?? '')?.[1]
    const access = db.access(ctx.from.id, code)
    if (access !== 'joined' && access !== 'ok') {
      if (ctx.callbackQuery) return ctx.answerCallbackQuery({ text: ctx.t(access), show_alert: true })
      const { text, entities } = heading({ text: ctx.t(access) })
      return ctx.reply(text, { entities })
    }
    return next()
  })
  bot.use(createChatFlow(handlers, { openai: luna.chat, onError }))
  bot.catch(() => console.error('Не удалось обработать обновление Telegram.'))
  return bot
}
