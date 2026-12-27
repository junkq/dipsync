import { Issue, fields, labels, assign, readCSV, shortDay, attributeName } from './csv.mjs'
import { previewImport } from './import.mjs'
import { importDialogue } from './import-dialogue.mjs'
import { catalog, stockMovement } from './catalog.mjs'
import { button as b, view, date, clip, heading, rich, bold, count, productsCount, num, section, metric, lines, blocks, italic, home } from './format.mjs'

const fieldButton = (k, sheet) => labels[k] + ' — ' + (sheet.headers[sheet.map[k]] ?? 'не выбран')
const cancel = b('Отмена', 'cancel')
const pageButtons = (page, length, size, action, extra = {}) => [
  page > 0 && b('‹ Назад', action, { ...extra, page: page - 1 }),
  (page + 1) * size < length && b('Далее ›', action, { ...extra, page: page + 1 }),
]

function mapping(sheet) {
  const hidden = sheet.headers.filter((_, i) => !Object.values(sheet.map).includes(i))
  const extra = hidden.length && section('📋 Дополнительные характеристики', clip(hidden.map(attributeName).join(', '), 360))
  const all = fields.filter(k => sheet.map[k] != null).map(k => fieldButton(k, sheet)).join('\n')
  const labels = ['Дата', 'Код товара', 'Заказы', 'Выручка', 'Реклама', 'Остаток', 'Название', 'Штрихкод', 'Продано, шт.']
  const keys = fields.map((field, i) => b(labels[i], 'pick', { field }))
  return { ...rich(section('🔎 Столбцы файла', all, extra,
    italic('Чтобы исправить соответствие, выберите показатель и укажите нужный столбец.'))),
    buttons: [keys.slice(0, 3), keys.slice(3, 6), keys.slice(6), [b('Готово', 'recheck'), cancel]],
    context: { mode: 'review', facts: [{ id: 1, text: all }] } }
}
function selectColumn(sheet, field, page = 0, t) {
  const columns = sheet.headers.map((label, index) => {
    const owner = fields.find(f => sheet.map[f] === index)
    return { label: (index + 1) + '. ' + clip(label, 30) + (owner ? ' (' + labels[owner] + ')' : ''), index }
  })
  const screen = importDialogue(t, { step: 'choose-column', field: labels[field], metric: field,
    columns: columns.slice(page * 7, page * 7 + 7) })
  screen.buttons = [
    ...screen.buttons.filter(x => x.action === 'column').map(x => ({ ...x, field })),
    ...pageButtons(page, columns.length, 7, 'pick', { field }),
    b('Не учитывать этот показатель', 'missing', { field }),
    [b('К настройке столбцов', 'map'), cancel],
  ].filter(Boolean)
  return heading(screen)
}
const confirm = b('✅ Применить изменения', 'confirm-diff')
const adjust = b('Настроить столбцы', 'map')
const warning = section('⚠️ Перед подтверждением',
  ['Проверьте новые значения. Подтверждение действует на ', bold('весь файл'), '.'])

function changeGroups(rows) {
  const groups = new Map()
  for (const x of rows) {
    const key = x.metric === 'card' ? x.sku : x.name + ', ' + x.date
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(x)
  }
  return [...groups].map(([key, fields]) => {
    const renamed = fields.some(x => x.field === labels.name)
    const title = renamed ? '📦 ' + key : fields[0].metric === 'card' ? fields[0].name : key
    const values = fields.map(x => {
      if (x.field === labels.name) return lines(['Было — ', x.previous], metric('Стало', x.incoming))
      const label = attributeName(x.field)
      const format = value => label === 'Цена' && /^\d{1,12}(?:[.,]\d{1,2})?$/u.test(value) ?
        num(Number(value.replace(',', '.'))) : String(value)
      return [label + ' — ', format(x.previous), ' → ', bold(format(x.incoming))]
    })
    return section(clip(title, 105), lines(...values))
  })
}
function showDiff(p, page = 0) {
  const start = page * 4
  const rows = p.differences.slice(start, start + 4)
  const daily = p.snapshot?.kind !== 'catalog'
  const pages = p.differences.length > 4
  const message = rich(blocks(
    section('🔎 Сравнение значений', lines(italic(clip(p.filename, 56)),
      pages && ('Изменения ' + (start + 1) + '–' + (start + rows.length) + ' из ' + p.differences.length),
      daily && p.added && metric('Новых строк', p.added),
      daily && p.repeated && metric('Без изменений', p.repeated))),
    ...changeGroups(rows), warning))
  return { ...message, buttons: [...pageButtons(page, p.differences.length, 4, 'diff').filter(Boolean),
    !daily && b('К обзору файла', 'resume'), confirm, cancel].filter(Boolean),
    context: { mode: 'preview', period: p.period, facts: [{ id: 1, text: message.text }] } }
}

function snapshotPreview(plan, db) {
  const { snapshot, count: size, filename, existing, differences } = plan
  const { rows, kind, headers } = snapshot
  const changes = differences.length
  const update = kind === 'catalog' && db.hasCatalog(plan.shop) && !existing
  const title = update ? '🔄 Обновление каталога' :
    { catalog: '📦 Каталог товаров', period: '📈 Продажи за период', table: '📄 Обзор таблицы' }[kind]
  const parts = [section(title, italic(clip(filename, 60)))]
  const buttons = []
  if (existing) parts.push('✅ Вы уже сохранили этот файл. В нём нет новых данных.')
  else if (kind === 'table') {
    parts.push(lines(bold(count(size, 'строка', 'строки', 'строк')),
      bold(count(headers.length, 'столбец', 'столбца', 'столбцов'))),
    section('📋 Столбцы файла', clip(headers.join(', '), 350)),
    section('Как создать карточки товаров', 'В настройках столбцов выберите название, код или штрихкод товара. Без них сохранится только обзор таблицы.'))
  } else {
    const withStock = rows.filter(r => r.stock != null)
    parts.push(lines(metric('В файле', productsCount(size)),
      withStock.length && [metric('Остаток по файлу', num(withStock.reduce((sum, r) => sum + r.stock, 0)) + ' шт.'),
        withStock.length < size && ' (' + productsCount(withStock.length) + ' из ' + size + ')']))
    if (update) {
      const merged = catalog(db, plan.shop, { incoming: snapshot })
      const d = merged.delta
      parts.push(section('📦 После сохранения', lines(
        metric('В общем каталоге', productsCount(merged.count)),
        d.totalBefore != null && d.totalAfter != null && stockMovement(d.totalBefore, d.totalAfter),
        d.added && metric('Новых товаров', d.added),
        d.stockChanges && metric('Изменятся остатки', productsCount(d.stockChanges)))))
      if (changes > 3) {
        parts.push(section('🏷 Изменения в карточках', lines(
          d.prices && metric('Цены', d.prices), d.names && metric('Названия', d.names),
          d.barcodes && metric('Штрихкоды', d.barcodes),
          d.changedFields.size && metric('Другие характеристики', clip([...d.changedFields].join(', '), 170)))))
      }
      if (d.omitted) parts.push(section('📌 Нет в новой выгрузке',
        lines(d.omittedItem || bold(productsCount(d.omitted)), italic('Прежние данные сохранятся.'))))
    }
    const attrs = plan.newFields.map(attributeName).filter(k => k !== 'Штрихкод' || !update || !plan.newItems.length)
    if (attrs.length) parts.push(section('📋 Новые сведения о товарах', clip(attrs.join(', '), 240)))
    if (kind === 'period') parts.push('В файле нет дат. Я покажу итоги за весь период без разбивки по дням.')
    if (changes) {
      if (changes <= 3) parts.push(...changeGroups(differences))
      else buttons.push(b('🔎 Сравнить значения (' + changes + ')', 'diff'))
      parts.push(warning)
    }
  }
  const screen = rich(blocks(...parts))
  const save = existing ? b('Открыть отчёт', 'open-report') : changes ? confirm :
    kind === 'catalog' ? b('Сохранить каталог', 'card-update') : b('Сохранить отчёт', 'apply')
  return { ...screen, chatHint: !existing && !changes,
    buttons: [...buttons, save, [adjust, cancel]],
    context: { mode: 'preview', facts: [{ id: 1, text: screen.text }] } }
}

function inferred(screen, sheet) {
  if (!sheet.suggested.size) return screen
  const lines = [...sheet.suggested].map(k => fieldButton(k, sheet))
  const addition = rich('\n\n', bold('🔎 Как определены столбцы'), '\n', lines.join('\n'))
  const offset = screen.text.length
  screen.text += addition.text
  screen.entities.push(...addition.entities.map(e => ({ ...e, offset: offset + e.offset })))
  if (screen.context) screen.context.facts.push({ id: screen.context.facts.length + 1, text: lines.join('\n') })
  return screen
}

function inspect(db, s, t) {
  const sheet = s.sheet
  s.preview = null
  const short = sheet.map.day != null && sheet.rows.some(r => shortDay.test(r.cells[sheet.map.day]))
  if (short && !sheet.year) sheet.year = new Date().getUTCFullYear()
  const plan = previewImport(db, s.shop, sheet)
  if (plan.step === 'match') {
    const screen = importDialogue(t, plan)
    if (plan.byCode) screen.text = 'У «' + clip(plan.newSku) + '» и «' +
      clip(plan.knownSku) + '» совпадает штрихкод. Добавить данные к существующей карточке?'
    screen.buttons = [
      ...plan.options.slice(0, 10).map(sku => b('Обновить «' + clip(sku, 39) + '»', 'link', { key: plan.newSku, sku })),
      ...(!plan.byCode ? [b('Создать новую карточку', 'new-product', { key: plan.newSku })] : []), cancel,
    ]
    screen.context.facts[0].text = screen.text
    return heading(screen, '🔎 Сверка товаров')
  }
  s.preview = plan
  if (plan.snapshot) return inferred(snapshotPreview(plan, db), sheet)
  if (plan.differences.some(x => x.metric === 'card')) return showDiff(plan)
  const screen = importDialogue(t, { ...plan, newItems: plan.hasHistory ? plan.newItems : [],
    newFields: plan.newFields.map(attributeName), date: date(plan.date) })
  if (!plan.writes.length && !plan.cardsChanged && !plan.repeated) {
    return { ...heading(view('Характеристики товаров совпадают с теми, что уже есть в карточках.',
      b('Открыть отчёт', 'open-report'), home), '✅ Изменений нет'), context: null }
  }
  const actions = screen.buttons.filter(btn => !['cancel', 'map'].includes(btn.action))
  const more = [adjust, cancel]
  screen.buttons = [...actions, ...(short ? [b('Изменить год (' + sheet.year + ')', 'choose-year', { year: sheet.year })] : []), more]
  screen.chatHint = !actions.some(btn => btn.action === 'open-report')
  return inferred(heading(screen, '📄 ' + clip(sheet.filename, 50)), sheet)
}

function yearChoice(year) {
  return { ...heading(view('В некоторых датах пропущен год. Выберите год, к которому относятся эти записи.',
    [year - 2, year - 1, year, year + 1].map(n => b(String(n), 'use-year', { year: n })),
    [b('‹ Раньше', 'choose-year', { year: year - 4 }),
    b('Позже ›', 'choose-year', { year: year + 4 })], cancel), '📅 Выберите год'), context: null }
}

export async function beginImport(db, luna, s, document, load, job) {
  const sheet = readCSV(await load(document, job.signal), document.file_name)
  job.signal.throwIfAborted()
  s.sheet = sheet
  const previous = db.mapped(s.shop, sheet.signature)
  if (previous) sheet.map = previous
  if (db.lastReport(s.shop)) await job.comparing()
  if (!previous) await luna.suggest(sheet, job.signal)
  return inspect(db, s, job.t)
}

export function amendImport(db, s, input, t) {
  const { action, field, index, page } = input
  const sheet = s.sheet
  if (!sheet) return importDialogue(t, { step: 'expired' })
  switch (action) {
    case 'resume': break
    case 'choose-year': return yearChoice(input.year)
    case 'use-year': sheet.year = input.year; break
    case 'map': return mapping(sheet)
    case 'pick': return selectColumn(sheet, field, page, t)
    case 'column':
      assign(sheet, field, index)
      if (field === 'day') sheet.year = null
      sheet.links.clear()
      break
    case 'missing':
      assign(sheet, field, null)
      sheet.links.clear()
      return mapping(sheet)
    case 'link': case 'new-product': sheet.links.set(input.key, input.sku || input.key); break
    case 'diff': return showDiff(s.preview, page)
    case 'recheck': sheet.suggested.clear(); break
    default: throw new Error('Unexpected import action')
  }
  return inspect(db, s, t)
}

export function importError(error, sheet) {
  if (!(error instanceof Issue)) throw error
  return { ...heading(view(error.message, sheet && adjust,
    [b('📄 Формат и образец CSV', 'format'), sheet ? cancel : home]), '⚠️ Файл пока не сохранён'), context: null }
}
