import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { I18n } from '@grammyjs/i18n'
import { Bot } from 'grammy'
import OpenAI from 'openai'
import { createChatFlow } from '../src/chat-flow.mjs'
import { importDialogue } from '../src/import-dialogue.mjs'

const i18n = new I18n({
  defaultLocale: 'ru',
  directory: fileURLToPath(new URL('../locales', import.meta.url)),
  fluentBundleOptions: { useIsolating: false },
})
const preview = { step: 'preview', count: 12, period: '1–2 октября', date: '2 октября',
  added: 24, changed: 0, repeated: 0, multipleDays: true }
const chatHint = '💬 Если возникнут вопросы, пишите в чат.'
const summary = { step: 'summary', text: 'Сводка за 2 октября', topic: 'stock' }

// Настоящие контексты grammY и тексты Fluent, все сетевые вызовы перехватываются.
function fixture(handlers = {}, options = {}) {
  const botInfo = { id: 101, is_bot: true, first_name: 'Тест', username: 'test_bot' }
  const bot = new Bot('offline', { botInfo })
  const calls = []
  let id = 0
  bot.api.config.use(async (_, method, payload) => {
    const message = { ...payload, message_id: payload.message_id ?? ++id }
    calls.push({ method, ...message })
    return { ok: true, result: method === 'answerCallbackQuery' ? true : message }
  })
  bot.use(i18n.middleware())
  bot.use(createChatFlow({
    command: (_, { t }) => importDialogue(t, { step: 'welcome' }),
    file: (_, { t }) => importDialogue(t, preview),
    question: text => ({ text: 'Ответ на ' + text }),
    ...handlers,
  }, options))
  function send(userId, input) {
    const from = { id: userId, is_bot: false, first_name: 'Тест' }
    const chat = { id: userId, type: 'private' }
    const update = { update_id: ++id }
    if (input.callback) {
      update.callback_query = { id: String(id), from, data: input.callback,
        message: { message_id: input.messageId, chat, from: botInfo, date: 1 } }
    } else {
      update.message = { message_id: id, date: 1, chat, from, ...input }
    }
    return bot.handleUpdate(update)
  }
  return {
    calls,
    text: (text, user = 1) => send(user, { text }),
    upload: (name = 'report.csv', user = 1) => send(user, { document: { file_name: name } }),
    click: (msg, user = 1, row = 0) => send(user, {
      callback: msg.reply_markup.inline_keyboard[row][0].callback_data, messageId: msg.message_id,
    }),
  }
}

test('обычный текст принимается без кнопки, команда обрабатывается отдельно', async () => {
  const f = fixture()
  await f.text('/start')
  const welcome = f.calls.at(-1)
  assert.match(welcome.text, /^👋 Добро пожаловать!/)
  assert.match(welcome.text, /Пишите в чат в любое время/)
  assert.deepEqual(welcome.reply_markup.inline_keyboard.map(row => row[0].text),
    ['📎 Загрузить CSV', '📄 Формат и образец CSV'])
  assert.deepEqual(welcome.entities.slice(0, 1), [{ type: 'bold', offset: 0, length: '👋 Добро пожаловать!'.length }])
  await f.text('А по кружкам?')
  assert.match(f.calls.at(-3).text, /Готовлю ответ/)
  assert.equal(f.calls.at(-2).method, 'editMessageReplyMarkup')
  assert.deepEqual(f.calls.at(-2).reply_markup.inline_keyboard, [])
  assert.equal(f.calls.at(-1).text, 'Ответ на А по кружкам?')
  assert.equal(f.calls.at(-3).message_id, f.calls.at(-1).message_id)
})

test('проверка, сверка и предпросмотр занимают одно сообщение', async () => {
  const f = fixture({ file: async (_, job) => {
    await job.comparing()
    return importDialogue(job.t, preview)
  } })
  await f.upload('продажи.csv')
  assert.deepEqual(f.calls.map(x => x.method), ['sendMessage', 'editMessageText', 'editMessageText'])
  assert.equal(new Set(f.calls.map(x => x.message_id)).size, 1)
  assert.match(f.calls[0].text, /продажи.csv/)
  assert.match(f.calls[1].text, /Сравниваю/)
  assert.match(f.calls[2].text, /12 товаров/)
})

test('в занятом чате второй файл и вопрос отклоняются сразу, другой чат свободен', async () => {
  const waiting = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const jobs = []
  const f = fixture({ file: async (file, job) => {
    jobs.push(file.file_name)
    if (job.userId === 1) {
      entered.resolve()
      await waiting.promise
    }
    return importDialogue(job.t, preview)
  } })
  const first = f.upload('first.csv')
  await entered.promise
  await f.upload('second.csv')
  assert.match(f.calls.at(-1).text, /Отправьте .*second\.csv.*ещё раз/)
  await f.text('Что с выручкой?')
  assert.match(f.calls.at(-1).text, /Повторите вопрос/)
  await f.upload('other.csv', 2)
  assert.equal(f.calls.at(-1).chat_id, 2)
  assert.match(f.calls.at(-1).text, /12 товаров/)
  waiting.resolve()
  await first
  assert.deepEqual(jobs, ['first.csv', 'other.csv'])
  assert.ok(!f.calls.some(c => c.text?.startsWith('Ответ на')))
})

test('предпросмотр принимает вопросы, двойной клик и старая кнопка не повторяют запись', async () => {
  const waiting = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let writes = 0
  const f = fixture({ button: async (button, job) => {
    assert.equal(button.action, 'apply')
    job.commit(() => ++writes)
    await job.summarizing()
    entered.resolve()
    await waiting.promise
    return importDialogue(job.t, summary)
  } })
  await f.upload()
  const card = f.calls.at(-1)
  await f.text('А за второе продажи не задвоятся?')
  assert.match(f.calls.at(-1).text, /Ответ на/)
  const latest = f.calls.at(-1)
  await f.click(card)
  assert.match(f.calls.at(-1).text, /неактивна/)
  assert.equal(writes, 0)
  const first = f.click(latest)
  await entered.promise
  const saving = f.calls.at(-1).message_id
  assert.notEqual(saving, latest.message_id)
  assert.deepEqual(f.calls.at(-1).reply_markup.inline_keyboard, [])
  await f.click(card)
  assert.equal(f.calls.at(-1).method, 'answerCallbackQuery')
  assert.match(f.calls.at(-1).text, /Готовлю отчёт/)
  waiting.resolve()
  await first
  assert.equal(f.calls.at(-1).message_id, saving)
  assert.ok(f.calls.at(-1).text.endsWith(chatHint))
  await f.click(card)
  assert.match(f.calls.at(-1).text, /неактивна/)
  assert.equal(writes, 1)
})

test('подсказка остаётся видимой при повторном открытии отчёта', async () => {
  const f = fixture({ command: (_, { t }) => importDialogue(t, { ...summary, topic: 'ads' }) })
  for (const user of [1, 1, 2]) {
    await f.text('/summary', user)
    const result = f.calls.at(-1)
    assert.equal(result.text, summary.text + '\n\n' + chatHint)
    assert.equal(result.reply_markup.inline_keyboard.at(-1)[0].text, '📦 Выбрать товар')
  }
})

test('чужая кнопка и кнопка от заменённого файла отклоняются', async () => {
  const f = fixture()
  await f.upload()
  const old = f.calls.at(-1)
  await f.click(old, 2)
  assert.match(f.calls.at(-1).text, /неактивна/)
  await f.upload('updated.csv')
  await f.click(old)
  assert.match(f.calls.at(-1).text, /неактивна/)
})

test('ошибка после сохранения оставляет расчёты и освобождает чат', async () => {
  const f = fixture({ button: async (_, job) => {
    job.commit(() => {})
    await job.summarizing(importDialogue(job.t, { ...summary, aiUnavailable: true }))
    throw new Error('test offline')
  } })
  await f.upload()
  await f.click(f.calls.at(-1))
  assert.match(f.calls.at(-1).text, /Сводка за 2 октября/)
  assert.match(f.calls.at(-1).text, /рекомендации основаны на настройках/)
  assert.ok(f.calls.at(-1).text.endsWith(chatHint))
  await f.text('Проверка')
  assert.equal(f.calls.at(-1).text, 'Ответ на Проверка')
})

test('тайм-аут снимает блокировку, запоздалый результат не изменяет данные', async () => {
  let lateJob
  const delayed = Promise.withResolvers()
  const f = fixture({ button: async (_, job) => {
    lateJob = job
    return delayed.promise
  } }, { timeoutMs: 50 })
  await f.upload()
  await f.click(f.calls.at(-1))
  assert.match(f.calls.at(-1).text, /слишком много времени/)
  assert.ok(lateJob.signal.aborted)
  assert.throws(() => lateJob.commit(() => assert.fail()), { name: 'AbortError' })
  await f.text('Следующий вопрос')
  delayed.resolve({ text: 'Поздний ответ' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.calls.at(-1).text, 'Ответ на Следующий вопрос')
})

// Подменяем только HTTP. SDK сам собирает запрос, разбирает JSON и проверяет схему Zod.
function withLuna(responses, handlers = {}) {
  const requests = []
  const errors = []
  const openai = new OpenAI({
    apiKey: 'offline',
    maxRetries: 0,
    fetch: async (_url, { body }) => {
      const request = JSON.parse(body)
      requests.push({ ...request, input: JSON.parse(request.input) })
      const source = responses[requests.length - 1]
      if (source instanceof Response) return source
      const [kind, answer = '', evidence = []] = source
      const text = JSON.stringify({ kind, answer, evidence })
      return Response.json({ status: 'completed', output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
      ] })
    },
  })
  const f = fixture({ question: undefined, ...handlers }, { openai, onError: e => errors.push(e) })
  return { ...f, requests, errors, last: () => f.calls.at(-1).text }
}

test('до первого CSV доступны справка, объяснение метрики и свободный разговор', async () => {
  const f = withLuna([
    ['general', 'Сравните затраты на рекламу с прибылью от привлечённых заказов.'],
    ['missing', 'неподтверждённое значение'],
  ])
  await f.text('/start')
  await f.text('Что ты умеешь?')
  assert.match(f.last(), /Задавайте вопросы в чате/)
  await f.text('Какой отчёт подойдёт?')
  assert.match(f.last(), /названия, кода или штрихкода/)
  await f.text('Как работает анализ остатков?')
  assert.match(f.last(), /проданных штук в день/)
  await f.text('Что такое ДРР?')
  assert.match(f.last(), /Доля рекламных расходов/)
  assert.equal(f.requests.length, 0)
  await f.text('А как понять, окупается ли реклама?')
  assert.match(f.last(), /Сравните затраты/)
  assert.doesNotMatch(f.last(), /CSV/)
  const request = f.requests[0]
  assert.equal(request.model, 'gpt-6-luna')
  assert.equal(request.store, false)
  assert.equal(request.text.format.strict, true)
  assert.equal(request.input.context.mode, 'empty')
  assert.equal(request.input.turns.at(-1).question, 'Что такое ДРР?')
  assert.match(request.instructions, /без файла/)
  await f.text('Сколько у меня заказов за неделю?')
  assert.match(f.last(), /Отправьте в чат отчёт/)
  assert.doesNotMatch(f.last(), /неподтверждённое значение/)
  assert.deepEqual(f.errors, [])
})

test('посторонний запрос не меняет тему и не попадает в историю', async () => {
  const f = withLuna([
    ['general', 'Сравните расходы и выручку.'],
    ['off_topic', 'посторонний текст'],
    ['clarify', 'Вы хотите сравнить расходы за день или за неделю?'],
  ])
  await f.text('Как оценить рекламу?')
  await f.text('Напиши стихотворение')
  assert.match(f.last(), /за рамки моей работы.*магазина/)
  assert.doesNotMatch(f.last(), /посторонний текст/)
  await f.text('А за какой период?')
  assert.deepEqual(f.requests[2].input.turns, [
    { question: 'Как оценить рекламу?', answer: 'Сравните расходы и выручку.' },
  ])
})

test('вопрос на предпросмотре не подтверждает импорт, после кнопки видна сохранённая сводка', async () => {
  let writes = 0
  const f = withLuna([
    ['store', 'Совпадающие строки не добавятся повторно.', [1]],
    ['store', 'По лампам получили 12 заказов.', [2]],
    ['store', 'По кружкам получили 8 заказов.', [3]],
  ], {
    file: (_, { t }) => importDialogue(t, {
      ...preview, added: 12, repeated: 12, newItems: ['Лампа'], raw: 'private row',
    }),
    button: (_, job) => {
      job.commit(() => ++writes)
      return importDialogue(job.t, {
        ...summary, name: 'Лампа', period: '1–2 октября', topic: 'orders',
        facts: ['Лампа — 12 заказов', 'Кружка — 8 заказов'],
      })
    },
  })
  await f.upload()
  const card = f.calls.at(-1)
  await f.text('Да, сохраняй')
  assert.match(f.last(), /подтвердите сохранение кнопкой/)
  assert.equal(f.requests.length, 0)
  assert.equal(writes, 0)
  await f.text('Продажи не задвоятся? Если нет, сохраняй.')
  assert.equal(writes, 0)
  assert.match(f.last(), /не добавятся/)
  const check = f.requests[0].input.context
  assert.equal(check.mode, 'preview')
  assert.match(JSON.stringify(check), /Совпадений — 12/)
  assert.doesNotMatch(JSON.stringify(check), /private row/)
  const current = f.calls.at(-1)
  await f.click(card)
  assert.match(f.last(), /неактивна/)
  assert.equal(writes, 0)
  await f.click(current)
  assert.equal(writes, 1)
  assert.match(f.last(), /Сводка за 2 октября/)
  await f.text('Сколько заказов?')
  assert.match(f.last(), /12 заказов/)
  const saved = f.requests[1].input
  assert.equal(saved.context.mode, 'store')
  assert.equal(saved.context.period, '1–2 октября')
  assert.equal(saved.context.item, 'Лампа')
  assert.equal(saved.context.topic, 'orders')
  assert.deepEqual(saved.turns, [])
  await f.text('А по кружкам?')
  assert.match(f.last(), /8 заказов/)
  assert.equal(f.requests[2].input.turns[0].answer, 'По лампам получили 12 заказов.')
  assert.deepEqual(f.errors, [])
})

test('пример, другой аккаунт и новый файл не получают чужой контекст', async () => {
  const f = withLuna([
    ['store', 'Осталось 7 ламп.', [1]],
    ['store', 'Осталось 7 ламп.', [1]],
    ['missing', 'В загрузке нет сведений об остатках.'],
  ], { button: (_, { t }) => importDialogue(t, { ...summary, text: 'Лампа из примера — 7 шт.' }) })
  await f.text('/start')
  await f.click(f.calls.at(-1), 1, 1)
  await f.text('Сколько ламп?')
  assert.equal(f.last(), 'Осталось 7 ламп.')
  assert.equal(f.requests[0].input.context.mode, 'store')
  await f.text('А у меня?', 2)
  assert.match(f.last(), /Отправьте в чат отчёт/)
  assert.equal(f.requests[1].input.context.mode, 'empty')
  await f.upload('own.csv')
  await f.text('Что с остатками?')
  assert.equal(f.requests[2].input.context.mode, 'preview')
  for (const { input } of f.requests.slice(1)) {
    assert.deepEqual(input.turns, [])
    assert.doesNotMatch(JSON.stringify(input), /Лампа из примера|7 ламп/)
  }
})

test('проверка источников отклоняет новые числа и ссылки на отсутствующие факты', async () => {
  const f = withLuna([
    ['store', 'Продажи составили 99 000 ₽.', [1]],
    ['store', 'Продажи составили 12 000 ₽.', [5]],
    ['store', 'Продажи составили 12 000 ₽.', []],
    ['store', 'Продажи составили 12 000 ₽.', [1]],
  ], { command: (_, { t }) => importDialogue(t, { ...summary, text: 'Выручка 12000 ₽' }) })
  await f.text('/summary')
  for (let i = 0; i < 3; i++) {
    await f.text('Какая выручка?')
    assert.match(f.last(), /По этому отчёту пока не получается дать точный ответ/)
  }
  await f.text('Какая выручка?')
  assert.equal(f.last(), 'Продажи составили 12 000 ₽.')
  assert.deepEqual(f.requests[3].input.turns, [])
})

test('если есть выручка, но нет себестоимости, бот может объяснить, чего не хватает для прибыли', async () => {
  const f = withLuna([
    ['missing', 'За день выручка составила 12 000 ₽. Для расчёта прибыли нужны себестоимость и расходы.', [1]],
    ['missing', 'Не хватает только данных о комиссии в 18%.'],
    ['clarify', 'Вы хотите сравнить выручку за 2 и 3 октября?'],
  ], { command: (_, { t }) => importDialogue(t, { ...summary, text: 'Выручка 12000 ₽' }) })
  await f.text('/summary')
  assert.match(f.last(), /12000 ₽/)
  await f.text('Сколько мы на этом заработали?')
  assert.match(f.last(), /себестоимость/)
  assert.doesNotMatch(f.last(), /Отправьте в чат отчёт/)
  await f.text('А комиссия?')
  assert.match(f.last(), /По этому отчёту пока не получается дать точный ответ/)
  await f.text('Сравни за 2 и 3 октября')
  assert.match(f.last(), /2 и 3 октября/)
})

test('сбой Luna не застревает в истории, чат помнит три последних обмена', async () => {
  const f = withLuna([
    Response.json({ error: { message: 'private diagnostic' } }, { status: 503 }),
    ...Array.from({ length: 5 }, () => ['general', 'Сравните продажи.']),
  ])
  await f.text('Что проверить?')
  assert.match(f.last(), /Попробуйте ещё раз/)
  assert.doesNotMatch(f.last(), /private diagnostic/)
  for (let i = 1; i <= 5; i++) await f.text('Вопрос ' + i)
  assert.deepEqual(f.requests[1].input.turns, [])
  assert.deepEqual(f.requests.at(-1).input.turns.map(x => x.question), ['Вопрос 2', 'Вопрос 3', 'Вопрос 4'])
  assert.equal(f.errors.length, 1)
})

test('запись даты словами допустима, а подмена даты и использование года как суммы отклоняются', async () => {
  const f = withLuna([
    ['store', '3 октября было 10 заказов.', [1]],
    ['store', '4 октября было 10 заказов.', [1]],
    ['store', 'Выручка составила 2026 ₽.', [1]],
  ], { command: (_, { t }) => importDialogue(t, { ...summary, text: '03.10.2026, заказы — 10' }) })
  await f.text('/summary')
  await f.text('Сколько было заказов?')
  assert.equal(f.last(), '3 октября было 10 заказов.')
  await f.text('А на следующий день?')
  assert.match(f.last(), /По этому отчёту пока не получается дать точный ответ/)
  await f.text('Сколько выручки?')
  assert.match(f.last(), /По этому отчёту пока не получается дать точный ответ/)
})

test('в ответах о ДРР проверяются обе даты сравнения и коэффициент роста', async () => {
  const f = withLuna([
    ['store', '3 октября расходы остались прежними, как и 1 и 2 октября.', [1]],
    ['store', 'С 1 по 3 октября ДРР выросла в 2 раза.', [1]],
    ['store', 'ДРР выросла с 10% 1–2 октября до 20% 3 октября.', [1]],
    ['store', 'За 4 и 2 октября расходов не было.', [1]],
    ['store', 'ДРР выросла в 10 раз.', [1]],
    ['store', 'Всего 2 заказа.', [1]],
  ], { command: (_, { t }) => importDialogue(t, { ...summary,
    text: '01.10.2026 и 02.10.2026 ДРР 10%, 03.10.2026 ДРР 20%. ДРР выросла в 2 раза.',
  }) })
  await f.text('/summary')
  for (const phrase of ['1 и 2 октября', 'в 2 раза', '1–2 октября']) {
    await f.text('Что с рекламой?')
    assert.ok(f.last().includes(phrase), f.last())
  }
  for (let i = 0; i < 3; i++) {
    await f.text('А ещё?')
    assert.match(f.last(), /По этому отчёту пока не получается дать точный ответ/)
  }
})

test('уточнение наследует последний показатель, а разница заказов проверяется отдельно от количества', async () => {
  const f = withLuna([
    ['store', 'Доля рекламы — 20%.', [1]],
    ['store', 'Было 10 заказов.', [1]],
    ['store', 'По кружкам 16 заказов, на 1 больше, чем 2 октября.', [1]],
    ['store', 'На 1 меньше.', [1]],
    ['store', 'Был 1 заказ.', [1]],
  ], { command: (_, { t }) => importDialogue(t, { ...summary,
    text: '02.10.2026 и 03.10.2026. Доля рекламы 20%. Лампы — 10, кружки — 16. Заказов на 1 больше, чем за предыдущий день.',
  }) })
  await f.text('/summary')
  await f.text('Какая ДРР?')
  const last = 'Сколько заказов ламп было 3 октября?'
  await f.text(last)
  await f.text('А по кружкам?')
  assert.match(f.last(), /16 заказов/)
  assert.deepEqual(f.requests[2].input.continuation, { metric: 'orders', previousQuestion: last })
  await f.text('Стало больше или меньше?')
  assert.match(f.last(), /По этому отчёту пока не получается дать точный ответ/)
  await f.text('Сколько было заказов?')
  assert.match(f.last(), /По этому отчёту пока не получается дать точный ответ/)
})

test('справка только по просьбе, для нехватки данных и постороннего вопроса разные ответы', async () => {
  const f = withLuna([
    ['off_topic', 'Могу пояснить расчёты.'],
    ['missing', 'В каталоге нет себестоимости.'],
    ['general', 'Могу пояснить расчёты и сравнить показатели по товарам.'],
  ], { command: (_, { t }) => importDialogue(t, { ...summary, topic: 'catalog' }) })
  await f.text('/start')
  await f.text('На какие вопросы ты отвечаешь?')
  assert.match(f.last(), /остатках, ценах и характеристиках/)
  assert.equal(f.requests.length, 0)
  await f.text('Сделай мне прогноз погоды')
  assert.match(f.last(), /за рамки моей работы.*каталогу/iu)
  await f.text('Какая себестоимость?')
  assert.equal(f.last(), 'В каталоге нет себестоимости.')
  await f.text('Ты уверен?')
  assert.match(f.last(), /Уточните, пожалуйста, какой товар или показатель/)
  assert.doesNotMatch(f.last(), /Могу пояснить/)
})
