import { defaults } from './db.mjs'
import { catalog as combinedCatalog, catalogChanges, fileCount } from './catalog.mjs'
import { productInfo, productFacts } from './product.mjs'
import { date, shift, period, num, rub, pct, title, clip, rich, bold, italic, quote, count, productsCount,
  lines, blocks, section, metric, highlights } from './format.mjs'

const sum = (rows, key) => rows.length && rows.every(r => r[key] != null) ? rows.reduce((s, row) => s + row[key], 0) : null
export function totals(rows) {
  const orders = sum(rows, 'orders'), units = sum(rows, 'units')
  const revenue = sum(rows, 'revenue'), ads = sum(rows, 'ads')
  return { orders, units, revenue, ads, share: revenue && ads != null ? ads * 100 / revenue : null }
}
const share = n => n == null ? 'не определена' : pct(n)
function line(r) {
  return [r.orders != null && 'Заказы — ' + num(r.orders), r.units != null && r.orders == null && 'Продано — ' + num(r.units) + ' шт.',
    r.revenue != null && 'Выручка — ' + rub(r.revenue), r.ads != null && 'Реклама — ' + rub(r.ads),
    r.share != null && 'ДРР — ' + share(r.share)].filter(Boolean).join(', ')
}
const daysText = days => days == null ? 'нет продаж для прогноза' : num(days) + ' дн.'
const ruPlural = new Intl.PluralRules('ru', { maximumFractionDigits: 2 })
const timesText = n => num(n) + (['few', 'other'].includes(ruPlural.select(n)) ? ' раза' : ' раз')
const rank = { out: 0, critical: 1, wasted: 2, drop: 3, low: 4, ads: 5 }
export const signalNames = {
  out: 'нет в наличии', critical: 'срочная поставка', wasted: 'реклама без выручки',
  drop: 'меньше заказов', low: 'пора пополнить запас', ads: 'высокая доля расходов на рекламу',
}
const actions = {
  supply: 'Проверьте, успеет ли прийти следующая партия до того, как закончится товар.',
  expedite: 'Уточните у поставщика, можно ли привезти часть партии раньше.',
  availability: 'Проверьте дату ближайшей поставки и уточните, можно ли ускорить отгрузку.',
  lost: 'Проверьте, когда товар закончился и когда поступит новая партия.',
  campaign: 'Сравните расходы и число заказов по рекламным кампаниям.',
  cost: 'Сравните затраты на привлечение одного заказа с маржой от него.',
  views: 'Проверьте, стали ли покупатели реже открывать карточку.',
  price: 'Проверьте, менялась ли цена и был ли товар в наличии весь день.',
}
function allowed(flags) {
  switch (flags[0]) {
    case 'out': return flags.includes('drop') ? ['lost', 'availability'] : ['availability', 'lost']
    case 'critical': case 'low': return ['supply', 'expedite']
    case 'drop': return ['price', 'views']
    case 'wasted': return ['campaign']
    case 'ads': return ['campaign', 'cost']
    default: return []
  }
}

function inspect(card, rows, limits) {
  const r = rows.at(-1), prev = rows.at(-2)
  const { share: ratio } = totals([r])
  const units = sum(rows, 'units')
  const daily = r.day && units != null ? units / rows.length : null
  const days = daily && r.stock != null ? r.stock / daily : null
  const base = rows.length === 3 && rows.every(x => x.orders != null) ? (rows[0].orders + rows[1].orders) / 2 : null
  const decline = base && base >= limits.base ? (base - r.orders) * 100 / base : null
  const flags = []
  if (r.stock === 0) flags.push('out')
  else if (days !== null && days < limits.critical) flags.push('critical')
  else if (days !== null && days < limits.days) flags.push('low')
  if (decline != null && decline >= limits.drop) flags.push('drop')
  if (r.ads && r.revenue === 0) flags.push('wasted')
  else if (ratio !== null && ratio > limits.ads) flags.push('ads')
  flags.sort((a, b) => rank[a] - rank[b])
  const facts = {}
  if (r.stock === 0) facts.out = 'На складе нет товара.'
  if (flags.includes('drop')) facts.drop = 'Заказы снизились на ' + pct(decline) +
    ', с ' + num(base) + ' в среднем за два дня до ' + r.orders + '.'
  if (flags.includes('critical') || flags.includes('low')) {
    facts[flags.find(x => x === 'critical' || x === 'low')] =
      'Осталось ' + r.stock + ' шт. При текущем темпе хватит примерно на ' + daysText(days)
  }
  if (flags.includes('wasted')) facts.wasted = 'На рекламу ушло ' + rub(r.ads) + ' при нулевой выручке.'
  if (flags.includes('ads')) {
    facts.ads = prev?.revenue && prev.revenue > r.revenue && prev.ads === r.ads
      ? 'ДРР выросла с ' + pct(prev.ads * 100 / prev.revenue) + ' до ' + pct(ratio) +
        '. Расходы прежние (' + rub(r.ads) + '), выручка снизилась.'
      : 'На рекламу ушло ' + rub(r.ads) + ' — ' + pct(ratio) + ' выручки при пороге ' + pct(limits.ads) + '.'
  }
  return { card, sku: card.sku, rows, r, daily, days, base, decline, ratio, flags, facts, allowed: allowed(flags) }
}

export function analyze(db, shop, day = db.lastReport(shop)) {
  if (!day) return null
  const { limits, revision } = db.state(shop)
  if (day === 'catalog' || typeof day === 'number') {
    const source = day === 'catalog' ? combinedCatalog(db, shop) : db.snapshot(shop, day)
    if (!source) return null
    const items = source.rows.map(r => inspect(r.card, [r], limits))
    const alerts = items.filter(i => i.flags.length).sort((a, b) => rank[a.flags[0]] - rank[b.flags[0]])
    return { shop, day: null, ref: day, source, revision, limits, rows: source.rows,
      items, alerts, stats: totals(source.rows), gaps: [], short: 0 }
  }
  const rows = db.rows(shop, shift(day, -13), day)
  const bySku = new Map(), cards = db.cards(shop)
  for (const r of rows) {
    if (!bySku.has(r.sku)) bySku.set(r.sku, new Map())
    bySku.get(r.sku).set(r.day, r)
  }
  const today = rows.filter(r => r.day === day)
  if (!today.length) return null
  const items = [], gaps = []
  for (const card of cards.values()) {
    if (!card.first || card.first > day) continue
    const history = bySku.get(card.sku)
    if (!history?.has(day)) { gaps.push(card); continue }
    const sequence = []
    for (let k = 0; k < 3; k++) {
      const row = history.get(shift(day, -k))
      if (!row) break
      sequence.unshift(row)
    }
    items.push(inspect(card, sequence, limits))
  }
  const alerts = items.filter(i => i.flags.length).sort((a, b) =>
    rank[a.flags[0]] - rank[b.flags[0]] || b.r.revenue - a.r.revenue || a.sku.localeCompare(b.sku))
  return { shop, day, ref: day, limits, revision, rows, items, gaps, alerts, stats: totals(today),
    estimated: items.some(i => i.rows.some(r => r.estimated)), short: items.filter(i => i.rows.length < 3).length }
}

export function recommendation(item, choices = {}) {
  const preferred = Object.hasOwn(choices, item.sku) && choices[item.sku]
  return actions[item.allowed.includes(preferred) ? preferred : item.allowed[0]] ?? ''
}
export const priority = item => {
  if (item.flags.length) return ['out', 'critical', 'wasted'].includes(item.flags[0]) ? '🔴' : '🟠'
  return item.days != null || item.ratio != null || item.decline != null || item.r.stock > 0 ? '🟢' : ''
}
export const statusLabel = item => ({
  out: '🔴 Нет в наличии', critical: '🔴 Запас заканчивается', wasted: '🔴 Реклама без выручки',
  drop: '🟠 Заказов стало меньше', low: '🟠 Пора пополнить запас', ads: '🟠 Высокая доля расходов на рекламу',
})[item.flags[0]] ?? ''

export function compactFacts(item, limits) {
  const { r, flags, base, decline, days, ratio } = item
  const lines = []
  if (flags.includes('critical') || flags.includes('low')) {
    const unit = { one: 'день', few: 'дня', many: 'дней', other: 'дня' }[ruPlural.select(days)]
    const cover = days < 0.1 ? 'меньше чем на день' : 'примерно на ' + num(days) + ' ' + unit
    lines.push('Осталось ' + num(r.stock) + ' шт. Хватит ' + cover + '.')
  }
  if (flags.includes('drop')) {
    lines.push(count(r.orders, 'заказ', 'заказа', 'заказов') + ' за день вместо ' + num(base) +
      ' в среднем за два предыдущих дня. Снижение на ' + pct(decline) + '.')
  }
  if (flags.includes('ads')) {
    const prev = item.rows.at(-2)
    if (prev?.revenue > r.revenue && prev.ads === r.ads) {
      lines.push('Расходы на рекламу остались прежними — ' + rub(r.ads) + '. Выручка снизилась, и доля расходов выросла с ' +
        pct(prev.ads * 100 / prev.revenue) + ' до ' + pct(ratio) + '.')
    } else lines.push('На рекламу ушло ' + pct(ratio) + ' выручки. Установленный предел — ' + pct(limits.ads) + '.')
  }
  if (flags.includes('wasted')) lines.push('Расходы на рекламу — ' + rub(r.ads) + '. Выручки за этот период нет.')
  return lines.join('\n')
}

export const displayName = card => clip(card.name || card.sku, 70)
const availableStock = a => a.items.filter(i => i.r.stock != null).sort((a, b) => a.r.stock - b.r.stock)
export function digest(a, choices) {
  const { stats, alerts, day, gaps, source } = a
  if (source?.kind === 'table') return rich(blocks(section('📄 ' + clip(source.filename, 50),
    lines(bold(count(source.count, 'строка', 'строки', 'строк')),
      bold(count(source.headers.length, 'столбец', 'столбца', 'столбцов')))),
    section('📋 Столбцы файла', clip(source.headers.join(', '), 650)),
    italic('Для карточек товаров загрузите файл ещё раз и укажите столбец с названием, кодом или штрихкодом.')))
  const stock = availableStock(a)
  const catalog = source?.kind === 'catalog' || (stock.length && !line(stats) && a.items.every(i => !line(totals([i.r]))))
  const title = source?.combined ? '📦 Общий каталог' : source ? (catalog ? '📦 Каталог товаров' : '📈 Продажи за период') :
    (catalog ? '📦 Остатки' : '📈 Продажи') + ' за ' + date(day)
  const numbers = [
    stats.revenue != null && metric('Выручка', rub(stats.revenue)),
    stats.orders != null && metric('Заказы', num(stats.orders)),
    stats.units != null && stats.orders == null && metric('Продано', num(stats.units) + ' шт.'),
    stats.ads != null && [metric('Реклама', rub(stats.ads)), stats.share != null && [' (', bold(pct(stats.share)), ' выручки)']],
  ].filter(Boolean)
  const sections = []
  if (source?.filename) numbers.unshift(italic(clip(source.filename, 60)))
  if (catalog || source || !numbers.length) {
    numbers.unshift([bold(productsCount(a.items.length)), source?.combined && '   │   ' + fileCount(source.files)])
    if (stock.length) {
      const total = stock.reduce((n, i) => n + i.r.stock, 0)
      numbers.push([metric('На складе', num(total) + ' шт.'), stock.length < a.items.length && ' (' + productsCount(stock.length) + ' из ' + a.items.length + ')'])
      const empty = stock.filter(i => !i.r.stock)
      if (empty.length && !catalog) numbers.push(metric('🔴 Нет в наличии', productsCount(empty.length)))
      else if (!empty.length && stock.length === a.items.length) numbers.push('🟢 Все товары в наличии')
    }
  }
  sections.push(section(title, lines(...numbers)))
  if (source?.delta) sections.push(catalogChanges(source, { short: true }))
  if (!catalog && alerts.length) {
    const red = alerts.filter(i => priority(i) === '🔴').length
    const checked = a.items.filter(i => !i.flags.length && (i.days != null || i.ratio != null || i.decline != null)).length
    sections.push(lines(red && metric('🔴 Срочно', red), alerts.length > red && metric('🟠 Проверить', alerts.length - red),
      checked && metric('🟢 Без отклонений', checked)))
  }
  if (catalog) {
    const empty = stock.filter(i => !i.r.stock)
    if (empty.length) sections.push(section('🔴 Нет в наличии' + (empty.length > 1 ? ' (' + empty.length + ')' : ''),
      lines(...empty.slice(0, 4).map(i => displayName(i.card))),
      ['💡 ', bold(recommendation(empty[0], choices))]))
    const low = stock.filter(i => i.r.stock > 0).slice(0, 3)
    if (low.length) sections.push(section('📦 Меньше всего на складе',
      lines(...low.map(i => [bold(num(i.r.stock) + ' шт.'), ' — ', displayName(i.card)]))))
  }
  if (!catalog) for (const item of alerts.slice(0, 4)) {
    const facts = compactFacts(item, a.limits)
    sections.push(lines(bold(displayName(item.card)), bold(statusLabel(item)), facts, quote(recommendation(item, choices))))
  }
  if (!alerts.length && !catalog && a.items.some(i => i.decline != null || i.ratio != null || i.days != null)) {
    sections.push('🟢 По доступным показателям отклонений нет.')
  }
  if (alerts.length > 4) sections.push(italic('Показаны 4 из ' + num(alerts.length) + ' товаров, которые требуют внимания.'))
  if (gaps.length) sections.push(italic('В отчёте за этот день отсутствуют данные по ' + count(gaps.length, 'товару', 'товарам', 'товарам') + '.'))
  const report = rich(blocks(...sections))
  for (const e of highlights(report.text)) {
    if (!report.entities.some(x => e.offset < x.offset + x.length && e.offset + e.length > x.offset)) report.entities.push(e)
  }
  report.entities.sort((a, b) => a.offset - b.offset)
  return report
}
export const digestText = (a, choices) => digest(a, choices).text

export function formula(item, limits = defaults) {
  const { r, ratio, base, decline, rows, daily, days } = item
  const ads = ratio != null ? 'Доля рекламы = ' + rub(r.ads) + ' ÷ ' + rub(r.revenue) +
    ' × 100 = ' + pct(ratio) + '. Порог ' + pct(limits.ads) + '.' : ''
  const stock = daily && r.stock != null ? 'Запас = ' + r.stock + ' шт. ÷ ' + num(daily) +
    ' шт. в день ≈ ' + daysText(days) + ' Предупреждение появится, если запас опустится ниже ' + limits.days + ' дн.' : ''
  const orders = r.orders == null || !r.day ? '' : base == null ?
    'Чтобы сравнить заказы со средним за два предыдущих дня, нужны данные за три дня подряд. В отчёте есть заказы за ' +
      count(rows.filter(x => x.orders != null).length, 'день', 'дня', 'дней') + '.' :
    base < limits.base ? 'Среднее число заказов за два предыдущих дня — ' + num(base) + '. Для сравнения установлен минимум — ' + limits.base + '.' :
    'Изменение заказов = (' + r.orders + ' − ' + num(base) + ') ÷ ' + num(base) + ' × 100 = ' +
    pct(-decline) + '. Порог снижения — ' + pct(limits.drop) + '.'
  const series = rows.map(x => [x.day && date(x.day), line(totals([x])).replaceAll(', ', '\n').replace('ДРР —', 'Доля рекламы —'),
    x.stock != null && 'Остаток — ' + x.stock + ' шт.'].filter(Boolean).join('\n')).join('\n\n')
  return [displayName(item.card), series, ads, stock, orders, stock && rows.some(x => x.estimated)
    ? 'В отчёте нет количества проданных штук. При оценке запаса я считал по одной штуке на заказ.' : ''].filter(Boolean).join('\n\n')
}

export function changes(a, previous) {
  if (!previous) return 'За предыдущий календарный день данных нет. Для сравнения нужны два дня подряд.'
  const parts = ['📊 Сравнение за ' + period(previous.day, a.day)]
  const metrics = [['Выручка', 'revenue', rub], ['Заказы', 'orders', num], ['Реклама', 'ads', rub],
    ['Доля рекламы', 'share', pct]]
  const lines = []
  for (const [label, key, format] of metrics) {
    const before = previous.stats[key], after = a.stats[key]
    if (before == null || after == null) continue
    const diff = before && key !== 'share' ? ' (' + (after > before ? '+' : '') + pct((after - before) * 100 / before) + ')' : ''
    lines.push(label + '\n' + format(before) + ' → ' + format(after) + diff)
  }
  if (lines.length) parts.push(lines.join('\n\n'))
  const old = new Map(previous.items.map(i => [i.sku, i.flags]))
  const groups = [[], [], []]
  const kind = { low: 'stock', critical: 'stock', out: 'stock', ads: 'ads', wasted: 'ads', drop: 'orders' }
  const resolved = { low: 'запаса достаточно', critical: 'запаса достаточно', out: 'снова в наличии',
    ads: 'доля расходов на рекламу в норме', wasted: 'нет расходов на рекламу без выручки', drop: 'число заказов в пределах нормы' }
  for (const item of a.items) {
    const before = old.get(item.sku) ?? []
    const push = (n, flags) => {
      if (flags.length) groups[n].push(displayName(item.card) + ' — ' + flags.map(f => n === 2 ? resolved[f] : signalNames[f]).join(', '))
    }
    const measured = f => f === 'drop' ? item.decline != null : ['wasted', 'ads'].includes(f) ?
      item.r.ads != null && item.r.revenue != null : f === 'out' ? item.r.stock != null : item.days != null
    push(0, item.flags.filter(f => !before.includes(f)))
    push(1, item.flags.filter(f => before.includes(f)))
    // Смена «запас заканчивается» на «нет в наличии» не означает, что проблема решена.
    push(2, before.filter(f => measured(f) && !item.flags.some(current => kind[current] === kind[f])))
  }
  for (const [i, label] of ['⚠️ На что обратить внимание', '🔎 По-прежнему требуют внимания', '✅ Ситуация улучшилась'].entries()) {
    if (groups[i].length) parts.push(label + '\n' + groups[i].join('\n'))
  }
  if (a.gaps.length) parts.push('📅 Нет свежих данных\n' + a.gaps.map(displayName).join('\n'))
  return parts.length === 1 ? parts[0] + '\n\nЗа эти дни нет общих показателей. Проверьте, какие столбцы вошли в обе выгрузки.' : parts.join('\n\n')
}

// Готовим для вопросов проверенные суммы, не передавая исходные строки или коды маркировки.
export function chatFacts(a, focus) {
  const facts = []
  if (a.source) {
    if (!focus && a.source.delta) facts.push(rich(catalogChanges(a.source)).text)
    const sorted = [...a.items].sort((a, b) => (a.r.stock ?? Infinity) - (b.r.stock ?? Infinity))
    const selection = sorted.length <= 60 ? sorted : [...sorted.slice(0, 20), ...sorted.slice(-10)]
    if (focus && !selection.includes(focus)) selection.unshift(focus)
    for (const item of selection) {
      const r = item.r
      const parts = [clip(title(item.card), 100), line(totals([r])), r.stock != null && 'Остаток ' + r.stock + ' шт.',
        productFacts(productInfo(item.card))]
      facts.push(parts.filter(Boolean).join('. '))
    }
    if (a.items.length > selection.length) facts.push('Показана часть товаров. Подробности есть в карточке.')
    return facts
  }
  const rows = a.rows, from = rows[0].day
  for (const item of a.items) {
    if (a.items.length > 30 && item !== focus && !a.alerts.slice(0, 5).includes(item)) continue
    const history = rows.filter(r => r.sku === item.sku)
    const last = item.rows.map(x => date(x.day) + '\n' + line(totals([x])) +
      (x.stock != null ? ', остаток ' + x.stock + ' шт.' : '')).join('\n')
    const previous = item.rows.at(-2)
    const change = previous?.orders != null && item.r.orders != null ? item.r.orders - previous.orders : null
    const comparison = change ? 'Заказов на ' + num(Math.abs(change)) +
      (change > 0 ? ' больше' : ' меньше') + ', чем за предыдущий день.' : ''
    const oldShare = previous?.revenue && previous.ads != null ? previous.ads * 100 / previous.revenue : null
    const factor = oldShare && item.ratio > oldShare ? item.ratio / oldShare : null
    const fields = item === focus ? productFacts(productInfo(item.card)) : ''
    facts.push(clip(title(item.card), 100) + (fields ? '\n' + fields : '') + '\n' + last + (item.days == null ? '' : '\nЗапас — ' + daysText(item.days)) +
      (comparison ? '\n' + comparison : '') +
      (item.decline == null ? '' : '\nИзменение заказов ' + pct(-item.decline)) +
      (factor && factor >= 1.01 ? '\nДРР выросла в ' + timesText(factor) + ' за день.' : '') +
      '\n' + period(history[0].day, a.day) + ', по имеющимся дням — ' + line(totals(history)))
  }
  const dates = [...new Set(rows.map(r => r.day))]
  for (const d of dates) facts.push('Магазин за ' + date(d) + '. ' + line(totals(rows.filter(r => r.day === d))))
  facts.push('Магазин за ' + period(from, a.day) + ', дней с данными ' + dates.length + '. ' + line(totals(rows)))
  if (dates.length === 14) {
    const first = totals(rows.filter(r => r.day < shift(a.day, -6)))
    const second = totals(rows.filter(r => r.day >= shift(a.day, -6)))
    facts.push('За ' + period(from, shift(a.day, -7)) + ' — ' + line(first) + '. За ' +
      period(shift(a.day, -6), a.day) + ' — ' + line(second) +
      (second.revenue != null && first.revenue != null ? '. Разница выручки ' + rub(second.revenue - first.revenue) : '') +
      (second.orders != null && first.orders != null ? '. Разница заказов ' + num(second.orders - first.orders) : ''))
  }
  if (a.items.length > 30) facts.push('Часть товаров скрыта. Для подробностей откройте нужную карточку.')
  return facts
}
