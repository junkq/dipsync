import { Api } from 'grammy'
import { readFileSync } from 'node:fs'
import { ShopDB } from '../src/db.mjs'
import { readCSV } from '../src/csv.mjs'
import { previewImport } from '../src/import.mjs'
import { analyze, digestText, chatFacts } from '../src/analytics.mjs'
import { createLuna, secret } from '../src/luna.mjs'
import { createStoreChat } from '../src/store-chat.mjs'
import { date } from '../src/format.mjs'

const db = new ShopDB(':memory:')
async function check() {
  const token = secret('TELEGRAM_BOT_TOKEN'), key = secret('OPENAI_API_KEY')
  if (!token && !key) {
    console.error('Нет ключей. Заполните .env для проверки Telegram и OpenAI.')
    process.exitCode = 1
    return
  }
  if (token) {
    try {
      const api = new Api(token)
      const me = await api.getMe(AbortSignal.timeout(12000))
      const webhook = await api.getWebhookInfo(AbortSignal.timeout(12000))
      console.log('Telegram отвечает для @' + me.username)
      if (webhook.url) {
        process.exitCode = 1
        console.warn('У бота уже настроен webhook. Для проверки используйте отдельного бота.')
      }
    } catch { process.exitCode = 1; console.error('Проверьте доступ к Telegram и токен.') }
  } else console.log('Telegram пропущен. Нет токена.')
  if (!key) { console.log('Luna пропущена. Нет ключа.'); return }
  const shop = 'synthetic'
  const sample = readFileSync(new URL('../examples/shop.csv', import.meta.url))
  const plan = previewImport(db, shop, readCSV(sample))
  db.apply(shop, plan)
  const a = analyze(db, shop), luna = createLuna(db)
  const result = await luna.choose(a, AbortSignal.timeout(50000))
  if (result.source !== 'luna') {
    process.exitCode = 1
    console.error('Проверенный ответ Luna по сводке не получен. Проверьте доступ к модели и формат ответа.')
    return
  }
  const text = digestText(a, result.choices)
  console.log(text)
  const again = await luna.choose(a, AbortSignal.timeout(5000))
  if (again.source !== 'cache') throw new Error('Cache test failed')
  console.log('Повторная сводка получена из кэша.')
  const context = { mode: 'store', period: date(a.day), item: 'Настольная лампа (LAMP-01)',
    facts: [text, ...chatFacts(a)].map((text, i) => ({ id: i + 1, text })) }
  const ask = createStoreChat({ openai: luna.chat })
  const turns = []
  for (const [question, expect] of [
    ['По лампам почему выросла ДРР? Расходы увеличились?', /выруч|оборот/iu],
    ['Сколько заказов ламп было 3 октября?', /\b10\b/u],
    ['А по кружкам?', /\b16\b/u],
    ['Можно ли посчитать точную чистую прибыль?', /себестоим|комисси|расход/iu],
  ]) {
    const response = await ask(question, { context, turns, signal: AbortSignal.timeout(50000), t: k => k })
    console.log(question, '\n', response.text)
    if (!response.remember || !expect.test(response.text)) {
      process.exitCode = 1
      console.warn('Ответ требует ручной проверки.')
    }
    if (response.remember) turns.push({ question, answer: response.text })
  }
  console.table(db.all('SELECT * FROM usage'))
}
try { await check() } catch {
  process.exitCode = 1
  console.error('Живая проверка прервана. Секреты и ответы сетевых ошибок скрыты.')
} finally { db.close() }
