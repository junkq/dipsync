import { digest } from './db.mjs'
import { Issue, labels, normalized, parseRows } from './csv.mjs'
import { date, period, rub, num, title, clip } from './format.mjs'

const metrics = ['orders', 'units', 'revenue', 'ads', 'stock']
const show = (field, n) => n == null ? 'не указано' : ['revenue', 'ads'].includes(field) ? rub(n) : num(n)
const key = (sku, day) => day + '/' + sku
function indexCards(cards) {
  const exact = new Map(), similar = new Map(), barcodes = new Map(), names = new Map()
  function index(card) {
    for (const id of [card.sku, ...card.aliases]) {
      exact.set(id, card.sku)
      const name = normalized(id)
      if (!similar.has(name)) similar.set(name, new Set())
      similar.get(name).add(card.sku)
    }
    if (card.barcode) barcodes.set(card.barcode, card.sku)
    if (card.name) {
      const key = card.name.toLowerCase()
      if (!names.has(key)) names.set(key, new Set())
      names.get(key).add(card.sku)
    }
  }
  for (const card of cards.values()) index(card)
  return { exact, similar, barcodes, names, index }
}

export function previewImport(db, shop, sheet) {
  const unidentified = !['sku', 'barcode', 'name'].some(field => sheet.map[field] != null)
  const rows = unidentified ? [] : parseRows(sheet)
  const undated = []
  const fingerprint = !rows[0]?.daily ? digest(JSON.stringify([sheet.headers, sheet.map, sheet.rows.map(r => r.cells)])) : null
  const days = [...new Set(rows.map(r => r.daily?.day).filter(Boolean))].sort()
  const original = db.cards(shop)
  const ids = indexCards(original), cards = new Map(), seen = new Map()
  const previous = new Map((days.length ? db.rows(shop, days[0], days.at(-1)) : []).map(r => [key(r.sku, r.day), r]))
  const writes = [], differences = [], newItems = [], newFields = new Set(), changedDays = new Set()
  const same = new Set(), fresh = new Set(), products = new Set()
  const knownFields = new Set([...original.values()].flatMap(c => Object.keys(c.attrs).map(normalized)))
  let added = 0, changed = 0, repeated = 0

  // Применяем строки в порядке дат. Пустое значение никогда не стирает характеристику.
  rows.sort((a, b) => (a.daily?.day ?? '').localeCompare(b.daily?.day ?? ''))
  for (const r of rows) {
    const named = r.name ? [...(ids.names.get(r.name.toLowerCase()) ?? [])] : []
    const sameName = r.byName && named.length === 1 ? named[0] : undefined
    const byCode = r.barcode && ids.barcodes.get(r.barcode)
    const linked = ids.exact.get(r.sku) ?? sheet.links.get(r.sku) ?? sameName ?? (r.byBarcode ? byCode : undefined)
    if (linked && byCode && byCode !== linked) {
      throw new Issue('Строка ' + r.line + '. Этот штрихкод уже указан в карточке «' + byCode +
        '». Проверьте, какому товару он принадлежит.')
    }
    if (!linked) {
      const similar = [...(ids.similar.get(normalized(r.sku)) ?? [])]
      const options = byCode ? [byCode] : similar.length ? similar :
        named.filter(sku => r.byName || original.get(sku)?.byName)
      if (options.length) return { step: 'match', newSku: r.sku, knownSku: options[0], options, byCode: Boolean(byCode) }
    }
    const sku = linked || r.sku
    const rowKey = key(sku, r.daily?.day ?? '')
    if (seen.has(rowKey)) throw new Issue('В строках ' + seen.get(rowKey) + ' и ' + r.line +
      ' повторяется товар «' + sku + '»' + (r.daily ? ' за ' + date(r.daily.day) : '') +
      '. Оставьте одну строку для каждого товара' + (r.daily ? ' за день.' : '.'))
    seen.set(rowKey, r.line)
    products.add(sku)
    let card = cards.get(sku)
    if (!card) {
      card = original.has(sku) ? structuredClone(original.get(sku)) :
        { sku, name: '', barcode: '', aliases: [], attrs: {}, first: r.daily?.day }
      cards.set(sku, card)
    }
    if (r.byName && !original.has(sku)) card.byName = true
    if (!r.byName && !r.byBarcode && sku !== r.sku && !card.aliases.includes(r.sku)) card.aliases.push(r.sku)
    if (r.daily && (!card.first || r.daily.day < card.first)) card.first = r.daily.day
    if (r.name) card.name = r.name
    if (r.barcode) {
      if (card.barcode && card.barcode !== r.barcode && card.barcode !== original.get(sku)?.barcode) {
        throw new Issue('В одном файле для «' + sku + '» указаны разные штрихкоды. Проверьте строку ' + r.line + '.')
      }
      card.barcode = r.barcode
      if (!original.get(sku)?.barcode) newFields.add('Штрихкод')
    }
    for (const [label, value] of Object.entries(r.attrs)) {
      const name = Object.keys(card.attrs).find(x => normalized(x) === normalized(label)) ?? label
      if (!knownFields.has(normalized(name))) newFields.add(name)
      card.attrs[name] = value
    }
    ids.index(card)
    if (!r.daily) {
      undated.push({ ...r.snapshot, sku, card })
      continue
    }
    const next = { ...r.daily, sku }
    const old = previous.get(rowKey)
    if (!old) {
      writes.push(next)
      added++
      fresh.add(next.day)
      continue
    }
    // Пустые ячейки не стирают уже известные показатели за тот же день.
    if (next.units == null || (next.estimated && old.units != null && !old.estimated)) {
      next.units = old.units
      next.estimated = old.estimated
    }
    for (const k of metrics) if (next[k] == null) next[k] = old[k]
    const diff = metrics.filter(k => old[k] !== next[k])
    if (old.estimated && !next.estimated && !diff.includes('units')) diff.push('estimated')
    if (!diff.length) {
      repeated++
      same.add(next.day)
      continue
    }
    if (diff.every(k => old[k] == null)) {
      writes.push(next)
      added++
      fresh.add(next.day)
      continue
    }
    changed++
    changedDays.add(next.day)
    writes.push(next)
    for (const k of diff) {
      const display = n => k === 'estimated' ? (n ? 'по заказам' : 'по продажам в штуках') : show(k, n)
      differences.push({ metric: k, name: title(card), date: date(next.day), field: labels[k] ?? 'Расчёт запаса',
        previous: k === 'orders' ? old[k] : display(old[k]), incoming: display(next[k]) })
    }
  }

  for (const [sku, card] of cards) {
    const before = original.get(sku)
    if (!before) { newItems.push(title(card)); continue }
    if (JSON.stringify(before) === JSON.stringify(card)) { cards.delete(sku); continue }
    const compare = (field, old, value) => {
      if (old && old !== value) differences.push({ metric: 'card', sku, name: title(card), date: 'Карточка',
        field, previous: clip(String(old), 96), incoming: clip(String(value), 96) })
    }
    for (const k of ['name', 'barcode']) compare(labels[k], before[k], card[k])
    for (const [k, v] of Object.entries(card.attrs)) compare(k, before.attrs[k], v)
  }
  const whole = (set, other) => {
    const dates = [...set]
    if (dates.some(d => other.has(d) || changedDays.has(d))) return
    if (dates.length === 1) return date(dates[0])
    if (dates.length > 1 && (Date.parse(dates.at(-1)) - Date.parse(dates[0])) / 86400000 === dates.length - 1) {
      return period(dates[0], dates.at(-1))
    }
  }
  const last = days.at(-1)
  const kind = unidentified ? 'table' : undated.some(r => r.orders != null || r.units != null ||
    r.ads != null || r.revenue != null) ? 'period' : 'catalog'
  const snapshot = last ? null : { kind, filename: sheet.filename, rows: undated,
    count: sheet.rows.length, headers: unidentified ? sheet.headers : undefined }
  const existing = snapshot && !cards.size ? db.existing(shop, fingerprint) : undefined
  return {
    step: 'preview', shop, snapshot, fingerprint, existing, revision: db.state(shop).revision, filename: sheet.filename,
    signature: sheet.signature, map: { ...sheet.map }, cards, writes, differences, added, changed, repeated,
    cardsChanged: cards.size, newItems, newFields: [...newFields], count: unidentified ? sheet.rows.length : products.size, date: last,
    singleDifference: differences.length === 1 ? differences[0] : null,
    multipleDays: days.length > 1, hasHistory: original.size > 0,
    period: days.length ? period(days[0], last) : { table: 'Таблица', catalog: 'Каталог', period: 'Продажи без даты' }[kind],
    samePeriod: whole(same, fresh), newPeriod: whole(fresh, same),
  }
}
