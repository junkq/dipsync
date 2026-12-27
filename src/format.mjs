const ru = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
export const num = n => ru.format(n).replaceAll('\u00a0', ' ')
export const rub = cents => num(cents / 100) + ' ₽'
export const pct = n => num(n) + '%'
export const date = day => day ? day.split('-').reverse().join('.') : '—'
const dayFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
export const humanDay = day => dayFormat.format(new Date(day))
const plural = new Intl.PluralRules('ru')
export const count = (n, one, few, many) => num(n) + ' ' + ({ one, few, many }[plural.select(n)] ?? many)
export const productsCount = n => count(n, 'товар', 'товара', 'товаров')
export const period = (from, to) => from === to ? date(to) : date(from) + ' – ' + date(to)
export const shift = (day, offset) => new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10)
export const clip = (s, n = 54) => s.length <= n ? s : s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…'
export const title = card => card.name && card.name !== card.sku ? card.name + ' (' + card.sku + ')' : card.sku
export const button = (label, action, props) => ({ label: clip(label), action, ...props })
export const view = (text, ...buttons) => ({ text, buttons: buttons.filter(Boolean) })
export const home = button('🏠 Главное меню', 'home')
export const back = button('К отчёту', 'summary')
export const products = button('📦 Выбрать товар', 'products')
export const upload = button('📎 Загрузить CSV', 'upload')
export const files = button('📁 История загрузок', 'history')
export const current = button('📊 Открыть отчёт', 'current', { style: 'primary' })

// Telegram считает смещения в кодовых единицах UTF-16, как String.length.
// Названия из CSV и ответы модели остаются обычным текстом без HTML и Markdown.
export const bold = text => ({ type: 'bold', text: String(text) })
export const italic = text => ({ type: 'italic', text })
export const code = text => ({ type: 'code', text })
export const quote = text => ({ type: 'blockquote', text })
// Название и пояснение — один блок. Пустая строка отделяет следующий раздел.
const joined = separator => (...parts) => parts.filter(p => p && (!Array.isArray(p) || p.length))
  .flatMap((p, i) => i ? [separator, p] : [p])
export const lines = joined('\n')
export const blocks = joined('\n\n')
export const section = (label, ...body) => lines(bold(label), blocks(...body))
export const metric = (label, value) => [label, ' — ', bold(value)]
export const divider = '──────────────'
export function rich(...parts) {
  let text = ''
  const entities = []
  for (const part of parts.flat(Infinity)) {
    if (part === false || part == null) continue
    if (part.type && part.text) entities.push({ type: part.type, offset: text.length, length: part.text.length })
    text += part.text ?? part
  }
  return { text, entities }
}
export function heading(screen, title) {
  const first = title || screen.text.split('\n')[0]
  const body = title ? screen.text : screen.text.slice(first.length).trimStart()
  const rest = body ? '\n' + body : ''
  const message = rich(bold(first), rest)
  message.entities.push(...highlights(rest).map(e => ({ ...e, offset: e.offset + first.length })))
  return { ...screen, ...message }
}
export function highlights(text) {
  const amounts = /(?:\b\d{2}\.\d{2}\.\d{4}\b|[−-]?\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?[ \u00a0\u202f]*(?:₽|%|шт\.|(?:кг|г|Вт|мл|см|мм)(?!\p{L})|(?:товар(?:ов|а)?|заказ(?:ов|а)?|дн(?:я|ей)|день)(?!\p{L})))/gu
  return Array.from(text.matchAll(amounts), m => ({ type: 'bold', offset: m.index, length: m[0].length })).slice(0, 24)
}
