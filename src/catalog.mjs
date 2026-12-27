import { attributeName, normalized } from './csv.mjs'
import { blocks, bold, clip, count, lines, metric, num, productsCount, rich, section, italic } from './format.mjs'

// Состояние до последней загрузки и после неё. Пропущенный товар или пустая
// ячейка не означают, что остаток стал нулевым. Суммировать снимки склада нельзя.
function merge(rows, batch) {
  for (const r of batch.rows) {
    const stock = r.stock ?? rows.get(r.sku)?.stock ?? null
    rows.set(r.sku, { ...r, stock })
  }
}

function compare(rows, batch, sku) {
  const d = { added: 0, matched: 0, barcodes: 0, names: 0, prices: 0, newFields: new Set(), changedFields: new Set(),
    newStock: 0, newKnown: 0, newItems: [], priced: [], increased: 0, decreased: 0,
    stockChanges: 0, known: 0, stockAdded: 0, before: 0, after: 0, updated: 0, stockExamples: [] }
  for (const row of batch.rows) {
    if (sku && row.sku !== sku) continue
    const prev = rows.get(row.sku)
    if (!prev) {
      d.added++
      if (row.stock != null) { d.newStock += row.stock; d.newKnown++ }
      if (d.newItems.length < 3) d.newItems.push([clip(row.card.name || row.sku, 50),
        row.stock != null && ' — ', row.stock != null && bold(num(row.stock) + ' шт.')])
      continue
    }
    d.matched++
    const { card } = row
    if (row.stock != null) {
      if (prev.stock == null) d.stockAdded++
      else {
        d.known++
        d.before += prev.stock
        d.after += row.stock
        if (row.stock !== prev.stock) {
          d.stockChanges++
          if (row.stock > prev.stock) d.increased++
          else d.decreased++
          if (d.stockExamples.length < 3) d.stockExamples.push([clip(card.name || card.sku, 55),
            ' — ', bold(num(prev.stock) + ' шт.'), ' → ', bold(num(row.stock) + ' шт.')])
        }
      }
    }
    const barcode = card.barcode && card.barcode !== prev.card.barcode
    const name = card.name && card.name !== prev.card.name
    if (barcode) d.barcodes++
    if (name) d.names++
    let changed = false, priceChanged = false
    const attrs = new Map(Object.entries(prev.card.attrs).map(([k, v]) => [normalized(k), v]))
    for (const [k, v] of Object.entries(card.attrs)) {
      const was = attrs.get(normalized(k))
      if (v === was) continue
      changed = true
      const label = attributeName(k)
      if (was == null) d.newFields.add(label)
      else if (label === 'Цена') {
        priceChanged = true
        if (d.priced.length < 3) d.priced.push([clip(card.name || card.sku, 55),
          ' — ', clip(was, 28), ' → ', bold(clip(v, 28))])
      } else d.changedFields.add(label)
    }
    if (priceChanged) d.prices++
    if (barcode || name || changed) d.updated++
  }
  return d
}

export function catalog(db, shop, { until, incoming, sku } = {}) {
  const rows = new Map()
  let last, previous, files = 0
  const accept = snapshot => {
    if (last) merge(rows, last)
    previous = last
    last = snapshot
    files++
  }
  for (const snapshot of db.catalogs(shop, until)) accept(snapshot)
  if (incoming) accept(incoming)
  if (!last) return null
  const delta = files > 1 ? compare(rows, last, sku) : null
  if (delta && !sku) {
    const ids = new Set(last.rows.map(r => r.sku))
    const missing = previous.rows.filter(r => !ids.has(r.sku))
    delta.omitted = missing.length
    if (missing.length === 1) {
      const row = rows.get(missing[0].sku)
      delta.omittedItem = [clip(row.card.name || row.sku, 60), row.stock != null && ' — ',
        row.stock != null && bold(num(row.stock) + ' шт.')]
    }
    delta.file = clip(last.filename, 56)
    delta.totalBefore = stockTotal(rows)
    delta.fileStock = stockTotal(last.rows)
  }
  merge(rows, last)
  if (delta && !sku) delta.totalAfter = stockTotal(rows)
  if (!until && !incoming) {
    const cards = db.cards(shop)
    for (const row of rows.values()) row.card = cards.get(row.sku) ?? row.card
  }
  return { kind: 'catalog', combined: true, files, count: rows.size, rows: [...rows.values()], delta }
}

// Сравниваем остатки только там, где известны оба значения.
// Общий итог включает товары из прежних файлов, даже если их нет в обновлении.
function stockTotal(rows) {
  let total = 0
  for (const row of rows.values()) {
    if (row.stock == null) return null
    total += row.stock
  }
  return total
}

const pieces = n => num(n) + ' шт.'
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + pieces(Math.abs(n))
const fieldList = fields => clip([...fields].join(', '), 280)
export const stockMovement = (before, after) => [
  pieces(before), ' → ', bold(pieces(after)), before !== after && ' (' + signed(after - before) + ')',
]
export function catalogChanges(source, { short = false, focus, preview = false } = {}) {
  const d = source.delta
  const title = preview ? '📋 После сохранения' : '🔎 Что изменилось'
  if (!d) return section(title, 'Это первый каталог. Загрузите следующий файл, чтобы сравнить остатки и характеристики товаров.')
  if (focus && !d.added && !d.matched) return section(title,
    'В последней выгрузке этого товара нет. В карточке сохранились прежние данные.')
  const stock = d.totalBefore != null && d.totalAfter != null && d.totalBefore !== d.totalAfter
  const updates = lines(
    d.added && focus && 'Это новый товар.',
    d.updated && !focus && metric('Обновлено карточек', d.updated),
    d.prices && !focus && metric('Изменились цены', productsCount(d.prices)),
    d.barcodes && (focus ? 'Обновлён штрихкод.' : metric('Обновлено штрихкодов', d.barcodes)),
    d.names && (focus ? 'Изменилось название.' : metric('Обновлено названий', d.names)))
  if (short) {
    const overview = lines(
      d.added && metric('Новых товаров', d.added),
      d.stockChanges && metric('Изменились остатки', productsCount(d.stockChanges)),
      d.updated && metric('Обновлено карточек', d.updated),
      d.stockAdded && metric('Впервые указан остаток', productsCount(d.stockAdded)))
    return section('🔄 Последнее обновление',
      lines(stock && stockMovement(d.totalBefore, d.totalAfter), overview.length ? overview : 'Карточки и остатки без изменений.'))
  }
  const both = d.known && section(focus ? '📦 Остаток' : '📦 Сравнение остатков',
    lines(!focus && (d.known > 1 || !d.stockChanges) && lines(bold(productsCount(d.known)), stockMovement(d.before, d.after)),
      d.stockChanges ? d.stockChanges <= 3 ? lines(...d.stockExamples) :
        lines(metric('Остаток уменьшился', productsCount(d.decreased)),
          metric('Остаток вырос', productsCount(d.increased))) : '🟢 Остатки без изменений.'))
  const newItems = d.added && !focus && section('🆕 Новые товары',
    lines(d.added <= 3 ? lines(...d.newItems) : bold(productsCount(d.added)),
      d.newKnown === d.added && d.added > 1 && metric('Итого', pieces(d.newStock))))
  const fields = lines(
    d.changedFields.size && metric('Изменились характеристики', fieldList(d.changedFields)),
    d.stockAdded && (focus ? 'Появились данные об остатке.' : metric('Впервые указан остаток', productsCount(d.stockAdded))),
    d.prices && focus && lines(...d.priced))
  const profile = lines(updates, fields)
  const missing = d.omitted && section('📌 Нет в новой выгрузке',
    lines(d.omittedItem || bold(productsCount(d.omitted)),
      italic(preview ? 'По этим товарам сохранятся прежние данные.' : 'Сохранились данные из предыдущей выгрузки.')))
  const parts = [
    stock && section('📊 Остаток по всему каталогу',
      lines(stockMovement(d.totalBefore, d.totalAfter),
        d.fileStock != null && d.fileStock < d.totalAfter &&
          lines(metric('В последнем файле', pieces(d.fileStock)),
            metric('Из прежних загрузок', pieces(d.totalAfter - d.fileStock))))),
    both, newItems, missing, profile.length && section('🏷 Карточки товаров', profile),
    d.newFields.size && section('📋 Новые характеристики (' + d.newFields.size + ')', fieldList(d.newFields)),
  ].filter(Boolean)
  return blocks(section(title, !focus && d.file && italic(d.file)),
    ...parts, !parts.length && 'Карточки и остатки не изменились.')
}

export const fileCount = n => count(n, 'файл', 'файла', 'файлов')
export const catalogMessage = (source, options) => rich(blocks(catalogChanges(source, options)))
