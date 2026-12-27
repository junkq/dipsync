import { importDialogue } from './import-dialogue.mjs'
import { analyze, recommendation, digest, chatFacts, formula, changes, statusLabel, compactFacts, displayName, priority, totals } from './analytics.mjs'
import { catalog, catalogMessage, fileCount } from './catalog.mjs'
import { currentProduct, productInfo } from './product.mjs'
import { button as b, view, date, title, rub, num, clip, rich, bold, italic, code, heading, pct,
  quote, count, home, back, files, current, upload, products, blocks, lines, section, metric, period, productsCount } from './format.mjs'

const nav = (t, key, props) => b(t('btn-' + key), key, props)
const historyButton = b('📅 История продаж', 'days')
const catalogButton = b('📦 Общий каталог', 'catalog')
const periodButton = b('📊 За весь период', 'period')

export function summary(s, t, result) {
  const a = s.analysis
  const report = digest(a, result.choices)
  const isCatalog = a.source?.kind === 'catalog'
  const topic = isCatalog ? 'catalog' : a.alerts.some(x => x.flags.some(f => ['out', 'critical', 'low'].includes(f))) ? 'stock' :
    a.alerts.some(x => x.flags.includes('ads')) ? 'ads' : 'orders'
  const screen = importDialogue(t, {
    step: 'summary', period: a.day ? date(a.day) : undefined,
    topic, text: report.text, aiUnavailable: result.source === 'offline', facts: chatFacts(a),
  })
  const compare = a.day && s.hasPrevious
  const buttons = []
  if (a.alerts.length > 4) {
    buttons.push(b('Требуют внимания (' + a.alerts.length + ')', 'alerts', { style: 'primary' }))
  }
  if (a.items.length) buttons.push(compare ? [products, b('Сравнить дни', 'changes')] : products)
  if (a.source?.delta) buttons.push(b('🔎 Что изменилось?', 'changes'))
  if (!a.source?.combined && s.hasCatalog) buttons.push(catalogButton)
  if (!a.day && s.latest) buttons.push(b('📈 Продажи за ' + date(s.latest), 'latest'))
  if (a.day && s.hasDays) buttons.push([periodButton, historyButton])
  if (a.ref !== s.current && a.ref !== s.latest && !a.source?.combined) buttons.push(current)
  buttons.push([files, upload], home)
  return { ...screen, entities: report.entities, buttons }
}

export function menu(s, db, t, welcome = false) {
  const currentRef = db.currentReport(s.shop)
  const sales = db.salesPeriod(s.shop)
  const stock = db.hasCatalog(s.shop) && catalog(db, s.shop)
  const known = stock && stock.rows.filter(r => r.stock != null)
  const overview = blocks(
    stock && section('📦 Общий каталог', lines([bold(productsCount(stock.count)), '   │   ', fileCount(stock.files)],
      known.length === stock.count && metric('На складе', num(known.reduce((n, r) => n + r.stock, 0)) + ' шт.'))),
    sales.days && section('📈 Продажи', lines(period(sales.start, sales.end),
      sales.revenue != null && metric('Выручка за период', rub(sales.revenue)),
      sales.orders != null && metric('Заказы за период', num(sales.orders)))),
    !stock && !sales.days && currentRef && 'Откройте сохранённый отчёт или загрузите новый файл.')
  const screen = importDialogue(t, { step: welcome ? 'welcome' : 'menu', hasHistory: Boolean(currentRef), overview })
  if (stock && sales.days) screen.buttons.splice(1, 0, currentRef === 'catalog' ?
    b('📈 Продажи за ' + date(sales.end), 'latest') : catalogButton)
  return screen
}

export function entirePeriod(s, db, t) {
  const r = db.salesPeriod(s.shop)
  const message = rich(blocks(section('📊 Продажи за весь период', lines(
    period(r.start, r.end), count(r.days, 'день', 'дня', 'дней') + ' с данными, ' + productsCount(r.products))),
    lines(r.revenue != null && metric('Выручка', rub(r.revenue)),
      r.orders != null && metric('Заказы', num(r.orders)),
      r.units != null && metric('Продано', num(r.units) + ' шт.'),
      r.ads != null && metric('Расходы на рекламу', rub(r.ads)),
      r.revenue && r.ads != null && metric('Доля расходов на рекламу', pct(r.ads * 100 / r.revenue))),
    italic('В расчёт вошли все дни с данными о продажах. Совпадающие записи учтены один раз.')))
  const { context } = importDialogue(t, { step: 'summary', period: period(r.start, r.end),
    topic: 'period', text: message.text, facts: [] })
  return { ...message, context, chatHint: true, buttons: [historyButton, [back, home]] }
}

export function salesHistory(s, db, page = 0) {
  const rows = db.days(s.shop, page * 7)
  const buttons = rows.slice(0, 7).map(({ day, orders, revenue }) => {
    const stats = orders != null ? count(orders, 'заказ', 'заказа', 'заказов') : revenue != null ? rub(revenue) : ''
    return b(date(day) + (stats ? '   │   ' + stats : ''), 'history-open', { day })
  })
  return { ...rich(section('📅 История продаж', 'Выберите дату, чтобы открыть отчёт за день.')),
    buttons: [...buttons, ...neighbors(page, page * 7 + rows.length, 7, 'days'), [back, home]] }
}

function neighbors(page, count, size, action, props = {}) {
  const row = [page > 0 && b('‹ Назад', action, { ...props, page: page - 1 }),
    (page + 1) * size < count && b('Далее ›', action, { ...props, page: page + 1 })].filter(Boolean)
  return row.length ? [row] : []
}
export function listItems(s, page = 0, onlyAlerts = false) {
  const a = s.analysis
  const list = onlyAlerts ? [...a.alerts] : [...a.alerts, ...a.items.filter(i => !i.flags.length)]
  const catalog = a.source?.kind === 'catalog'
  if (catalog) list.sort((a, b) => (a.r.stock ?? Infinity) - (b.r.stock ?? Infinity))
  const start = page * 6
  const items = list.slice(start, start + 6)
  const buttons = items.map(i => {
    const name = displayName(i.card)
    const stock = a.source && i.r.stock != null ? '   │   ' + num(i.r.stock) + ' шт.' : ''
    const label = clip(name, stock ? 28 : 36)
    const duplicate = items.some(x => x !== i && clip(displayName(x.card), stock ? 28 : 36) === label)
    const icon = priority(i)
    return b((icon ? icon + ' ' : '') + (duplicate ? clip(i.card.sku, 14) + '   ' + clip(name, 16) : label) + stock,
      'item', { sku: i.sku, listPage: page, onlyAlerts })
  })
  const position = list.length > 6 && italic('Товары ' + (start + 1) + '–' + (start + items.length) + ' из ' + list.length)
  return { ...rich(section(onlyAlerts ? 'Требуют внимания' : '📦 Выбрать товар', position,
    catalog && a.items.some(i => i.r.stock != null) ? 'Сверху — товары с наименьшим остатком. Нажмите на название, чтобы открыть карточку.' :
      'Нажмите на название, чтобы открыть карточку.',
    italic('💬 Можно также написать код или точное название товара в чат.'))),
    buttons: [...buttons, ...neighbors(page, list.length, 6, onlyAlerts ? 'alerts' : 'products'), [back, home]] }
}

export function details(s, t, sku, calc = false, page = 0, listPage = 0, onlyAlerts = false) {
  const a = s.analysis, item = a.items.find(i => i.sku === sku)
  if (!item) return view('В этом отчёте нет данных по выбранному товару. Выберите другой товар из списка.', products, [back, home])
  const { card, r } = item, info = productInfo(card)
  const note = recommendation(item, s.choices)
  const data = [
    r.stock != null && metric(item.flags[0] === 'out' ? 'На складе' :
      ['low', 'critical'].includes(item.flags[0]) ? priority(item) + ' На складе' : '🟢 На складе', num(r.stock) + ' шт.'),
    ...info.prices.map(p => metric(p.label === 'Цена' ? '🏷️ Цена' : p.label, p.value)),
    info.discount && metric('Скидка', info.discount),
    r.orders != null && metric('Заказы', num(r.orders)),
    r.units != null && !r.estimated && metric('Продано', num(r.units) + ' шт.'),
    r.revenue != null && metric('Выручка', rub(r.revenue)),
    r.ads != null && metric('Расходы на рекламу', rub(r.ads)),
    item.ratio != null && metric('Доля расходов на рекламу', pct(item.ratio)),
  ].filter(Boolean)
  const extra = [
    card.barcode && card.barcode !== card.sku && ['Штрихкод — ', code(card.barcode)],
    card.aliases.length > 0 && ['Другие коды — ', code(clip(card.aliases.join(', '), 160))],
    ...info.specs.map(f => metric(f.label, f.value)),
  ].filter(Boolean)
  const stats = blocks(
    section('📦 ' + (card.name || card.sku),
      lines(card.name && card.name !== card.sku && ['Код товара — ', code(card.sku)], a.day && 'Отчёт за ' + date(a.day))),
    data.length && lines(...data),
    note && lines(bold(statusLabel(item)), compactFacts(item, a.limits),
      a.source?.kind === 'catalog' ? ['💡 ', bold(note)] : quote(note)))
  const pageSize = extra.length <= 10 && rich(extra).text.length <= 1100 ? 10 : 5
  const pages = Math.max(1, Math.ceil(extra.length / pageSize))
  const selected = extra.slice(page * pageSize, (page + 1) * pageSize)
  const more = pages > 1 ? ' (' + (page + 1) + ' из ' + pages + ')' : ''
  const links = info.links.map(f => [f.label, ' — ', code(f.value)])
  const profile = [
    selected.length && section('📋 Характеристики' + more, lines(...selected)),
    page === 0 && info.description && section('📝 Описание', info.description),
    page >= pages && links.length && section('🔗 Ссылки из файла', lines(...links.slice((page - pages) * 4, (page - pages + 1) * 4))),
  ].filter(Boolean)
  const report = calc ? calculation(item, a.limits) : rich(blocks(stats, ...profile))
  const pageCount = pages + Math.ceil(links.length / 4)
  const pageButton = (label, page) => b(label, 'item', { sku, page, listPage, onlyAlerts })
  const buttons = [
    !calc && page > 0 && pageButton(page >= pages ? 'К характеристикам' : '‹ Предыдущие характеристики', page >= pages ? 0 : page - 1),
    !calc && page + 1 < pageCount && pageButton(page + 1 < pages ? 'Ещё характеристики ›' : '🔗 Ссылки из файла', page + 1),
    calc ? pageButton('К карточке товара', page) :
      (item.ratio != null || item.days != null || (a.day && r.orders != null)) &&
        b('Как это рассчитано?', 'calc', { sku, page, listPage, onlyAlerts }),
    onlyAlerts ? b('К списку товаров', 'alerts', { page: listPage }) : { ...products, page: listPage }, [back, home],
  ].filter(Boolean)
  const { context } = importDialogue(t, { step: 'summary', name: title(card), period: a.day ? date(a.day) : undefined,
    topic: a.source?.kind === 'catalog' ? 'catalog' : 'item',
    text: calc ? report.text : rich(stats).text, facts: chatFacts(a, item) })
  context[currentProduct] = { card, info, stock: r.stock, listPage, page, onlyAlerts }
  return { ...report, buttons, context, chatHint: true }
}

function calculation(item, limits) {
  const [name, ...blocks] = formula(item, limits).split('\n\n')
  const parts = [bold('🧮 ' + name)]
  for (const block of blocks) {
    const [day, ...values] = block.split('\n')
    if (/^\d{2}\.\d{2}\.\d{4}$/u.test(day)) parts.push('\n\n', bold(day), '\n', values.join('\n'))
    else if (values.length) parts.push('\n\n', block)
    else {
      const metric = block.match(/^(Доля рекламы|Запас|Изменение заказов) = /u)
      if (metric) parts.push('\n\n', bold(metric[1]), '\n', block.slice(metric[0].length))
      else parts.push('\n\n', italic(block))
    }
  }
  return rich(parts)
}

export function changed(s, db, page = 0, focus) {
  const a = s.analysis
  const opts = { focus: Boolean(focus) }
  const sku = focus?.card.sku
  const buttons = [products, [back, home]]
  if (a.source?.kind === 'catalog') {
    const source = !sku && a.source.combined ? a.source : catalog(db, s.shop, {
      until: typeof a.ref === 'number' ? a.ref : undefined, sku })
    return { ...catalogMessage(source, opts), buttons, chatHint: true }
  }
  if (!a.day) return { ...rich(section('🔎 Что изменилось',
    'В этом файле нет дат. Чтобы сравнить продажи по дням, загрузите отчёт с датами хотя бы за два дня.')), buttons }
  const prev = db.one('SELECT max(day) day FROM daily WHERE shop=? AND day<?', s.shop, a.day).day
  const previous = prev && analyze(db, s.shop, prev)
  const filter = analysis => {
    if (!sku) return analysis
    const items = analysis.items.filter(x => x.sku === sku)
    return { ...analysis, items, gaps: [], stats: totals(items.map(x => x.r)) }
  }
  if (!previous || (sku && !previous.items.some(i => i.sku === sku))) {
    return { ...rich(section('🔎 Что изменилось', 'В отчёте за ' + date(a.day) + ' есть данные' + (sku ? ' по этому товару' : '') +
      '. Для сравнения загрузите отчёт за более раннюю дату.')), buttons }
  }
  const all = changes(filter(a), filter(previous))
  const pages = ['']
  for (const line of all.split('\n')) {
    if (pages.at(-1).length + line.length > 3300) pages.push('')
    pages[pages.length - 1] += line + '\n'
  }
  const text = (page ? '📊 Сравнение за ' + date(previous.day) + ' – ' + date(s.analysis.day) + '\n\n' : '') + pages[page].trim()
  const labels = /^(?:📊 Сравнение за [^\n]+|⚠️ На что обратить внимание|🔎 По-прежнему требуют внимания|✅ Ситуация улучшилась|📅 Нет свежих данных|Выручка|Заказы|Реклама|Доля рекламы)$/gmu
  const entities = Array.from(text.matchAll(labels), m => ({ type: 'bold', offset: m.index, length: m[0].length }))
  return { ...view(text, ...neighbors(page, pages.length, 1, 'changes'), products, [back, home]), entities, chatHint: true }
}

export function history(db, s, t, page = 0) {
  const rows = db.history(s.shop, page * 5), recent = rows.slice(0, 5)
  if (!rows.length) return importDialogue(t, { step: 'empty-history' })
  const buttons = recent.map(r => {
    const caption = r.kind ? { catalog: 'Каталог', table: 'Таблица', period: 'Продажи' }[r.kind] : date(r.date)
    return b(caption + '   │   ' + clip(r.filename, 22), 'history-open', { day: r.kind ? r.id : r.date })
  })
  if (db.days(s.shop).length > 1) buttons.push(historyButton)
  return { ...rich(section(files.label, 'Нажмите «Открыть отчёт», чтобы увидеть текущие показатели магазина. Для просмотра отдельной выгрузки выберите её по названию.')),
    buttons: [current, ...buttons, ...neighbors(page, page * 5 + rows.length, 5, 'history'), upload,
      [nav(t, 'settings'), home]], context: null }
}

export const settingsFields = {
  critical: ['Критический запас, дней', 1, 21, 1], days: ['Пополнение запаса, дней', 2, 60, 1],
  ads: ['Доля рекламных расходов, %', 1, 100, 1], drop: ['Снижение заказов, %', 5, 100, 5],
  base: ['Минимум заказов в день', 1, 100, 1],
}
export function settings(s, db, t, key) {
  const limits = db.state(s.shop).limits
  if (key) {
    const [label, min, max, step] = settingsFields[key]
    const value = limits[key]
    return heading(view('⚙️ ' + label + ' — ' + value + '\n\n' + t('limit-' + key),
      [value > min && (key !== 'days' || value > limits.critical + 1) &&
        b('− ' + step, 'limit', { key, delta: -step }),
      value < max && (key !== 'critical' || value + 1 < limits.days) &&
        b('+ ' + step, 'limit', { key, delta: step })].filter(Boolean),
      b('⚙️ Настройки', 'settings'), [back, home]))
  }
  return heading(view('⚙️ Настройки отчёта\n\n' + t('thresholds-note'),
    ...Object.entries(settingsFields).map(([key, [label]]) => b(label + ' — ' + limits[key], 'limit', { key })),
    nav(t, 'reset-thresholds'), nav(t, 'clear'), [files, home]))
}
