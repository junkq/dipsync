import { parse } from 'csv-parse/sync'
import { digest } from './db.mjs'
import { clip } from './format.mjs'

export const maxBytes = 5 * 1024 * 1024
export const labels = {
  day: 'Дата', sku: 'Код товара', orders: 'Заказы', revenue: 'Выручка', ads: 'Расходы на рекламу',
  stock: 'Остаток', name: 'Название товара', barcode: 'Штрихкод', units: 'Продано штук',
}
export const fields = Object.keys(labels)
export const normalized = value => value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е')
  .replace(/[^\p{L}\d]/gu, '')
const aliases = {
  day: 'дата|день|date|period|day|дата отчета|дата продаж|report date|sale date|order date|date of sale|дата заказа|отчетный день|день продаж|дата отчета мск',
  sku: 'sku|артикул|артикул продавца|vendor code|артикул товара|offer id|seller sku|product sku|код товара|товарный код|код продавца|product_id|item id|article|артикул ozon|код номенклатуры|идентификатор товара',
  orders: 'orders|заказы|заказов|количество заказов|заказано|заказы шт|число заказов|заказы всего|order count|orders count|заказы шт за день|количество заказов шт|оформлено заказов',
  revenue: 'выручка|выручка руб|выручка р|revenue|revenue rub|sales rub|продажи руб|сумма продаж|оборот|оборот руб|выручка за день|sales amount|sales revenue|total revenue',
  ads: 'расходы на рекламу|расходы на рекламу руб|реклама|реклама руб|рекламные расходы|рекламные расходы руб|затраты на рекламу|ads|ad spend|ads spend|ad cost|ad spend rub|advertising cost',
  stock: 'остаток|остатки|остаток шт|остаток на складе|остаток на конец дня|stock|closing stock|остатки шт|stock qty|stock end|inventory|остатки на складе|осталось|складской остаток|на складе|доступно шт|в наличии|остаток на конец дня шт|quantity in stock|stock on hand|available stock',
  name: 'название|товар|название товара|наименование|наименование товара|name|product name|product|title|item|product title|item name|наименование продукции|модель товара|наименование позиции',
  barcode: 'штрихкод|баркод|barcode|ean|ean13|gtin',
  units: 'продано шт|продано штук|штук продано|units|units sold|sold qty|продажи шт|количество проданных товаров',
}
const lookup = new Map(Object.entries(aliases).flatMap(([field, names]) =>
  names.split('|').map(name => [normalized(name), field])))
// Эти столбцы дополняют карточку товара. Цена одной вещи не считается выручкой.
const attributes = {
  price: 'Цена', цена: 'Цена', ценаруб: 'Цена', oldprice: 'Старая цена', стараяцена: 'Старая цена',
  ценадоскидки: 'Старая цена', currency: 'Валюта', валюта: 'Валюта', весг: 'Вес (г)',
  бренд: 'Бренд', категория: 'Категория', описание: 'Описание', материал: 'Материал', цвет: 'Цвет', размер: 'Размер',
  brand: 'Бренд', category: 'Категория', description: 'Описание', weightg: 'Вес (г)',
  categorypath: 'Раздел каталога', discountpercent: 'Скидка', unit: 'Единица измерения',
  supplier: 'Поставщик', section: 'Раздел каталога', discount: 'Скидка', updatedat: 'Дата обновления',
  country: 'Страна', isactive: 'Статус', tags: 'Метки',
  imageurl: 'Ссылка на фото', color: 'Цвет', size: 'Размер', url: 'Ссылка', material: 'Материал',
}
export const attributeName = name => Object.hasOwn(attributes, normalized(name)) ? attributes[normalized(name)] : name
export const isAttribute = name => Object.hasOwn(attributes, normalized(name)) ||
  /^(?:цвет|размер|бренд|стоимостьтовара|ценазаединицу|категория|валюта|вес|кодмаркировки|маркировка|описание|фото|ссылка|материал)$/u.test(normalized(name))
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u

export class Issue extends Error {
  constructor(message) { super(message); this.name = 'Issue' }
}
function decode(buffer) {
  if (!buffer.length) throw new Issue('В файле нет данных. Проверьте, что при выгрузке сохранились заголовки и строки таблицы.')
  if (buffer.length > maxBytes) throw new Issue('Размер файла превышает 5 МБ. Разделите таблицу на несколько CSV-файлов и отправьте их по очереди.')
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
  catch { return new TextDecoder('windows-1251').decode(buffer) }
}
export function readCSV(buffer, filename = 'report.csv') {
  if (!/\.csv$/iu.test(filename)) throw new Issue('Сохраните таблицу в формате CSV и отправьте её в чат как документ.')
  const raw = decode(buffer)
  if (controls.test(raw)) throw new Issue('Не удалось прочитать текст в файле. Сохраните таблицу в формате CSV UTF-8 и повторите загрузку.')
  const first = raw.split(/\r\n?|\n/u, 1)[0].replace(/"(?:[^"]|"")*"/gu, '')
  const count = char => first.split(char).length
  const delimiter = [';', ',', '\t', '|'].sort((a, b) => count(b) - count(a))[0]
  let records
  try {
    records = parse(raw, { delimiter, bom: true, skip_empty_lines: true, trim: true,
      info: true, max_record_size: 32000, to: 20002 })
  } catch (error) {
    throw new Issue('Не удалось прочитать строку ' + (error.lines || 1) +
      '. Проверьте разделители, кавычки и количество столбцов.')
  }
  if (records.length < 2) throw new Issue('В файле есть только заголовки. Проверьте, что в выгрузку попали и строки с данными.')
  if (records.length > 20001) throw new Issue('В файле больше 20 000 строк. Разделите его на несколько частей и сохраните заголовки в каждой.')
  const clean = value => value.replace(/\s+/gu, ' ').trim()
  const headers = records.shift().record.map(clean)
  if (headers.length > 60) throw new Issue('В файле больше 60 столбцов. Оставьте нужные для отчёта и повторите загрузку.')
  const names = headers.map(normalized)
  if (headers.some((x, i) => !names[i] || x.length > 80 || ['__proto__', 'constructor', 'prototype'].includes(x))
    || new Set(names).size !== names.length) throw new Issue('Проверьте заголовки в первой строке. У каждого столбца должно быть своё название длиной до 80 символов.')
  const rows = records.map(({ record, info }) => {
    if (record.some(x => x.length > 300)) throw new Issue('В строке ' + info.lines + ' есть текст длиннее 300 символов. Сократите его и повторите загрузку.')
    return { line: info.lines, cells: record.map(clean) }
  })
  const guesses = names.map(name => lookup.get(name))
  const map = {}
  for (const field of fields) {
    const index = guesses.indexOf(field)
    if (index >= 0 && guesses.lastIndexOf(field) === index) map[field] = index
  }
  return { filename: clip(filename.replace(/[\r\n]/gu, ' '), 96), headers, rows, guesses, map,
    links: new Map(), signature: digest(JSON.stringify(headers)), suggested: new Set() }
}

// Пропущенные поля — кандидаты для сопоставления, а не требования к файлу.
export function needs(sheet) {
  return fields.filter(k => sheet.map[k] == null)
}
export function columnType(sheet, index) {
  const values = sheet.rows.slice(0, 50).map(r => r.cells[index]).filter(Boolean)
  if (!values.length) return 'empty'
  if (values.every(v => /^(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{4})$/u.test(v))) return 'date'
  if (values.every(v => /^\d{1,2}\.\d{1,2}$/u.test(v))) return 'short-or-decimal'
  if (values.every(v => /^\d[\d ]*(?:[.,]\d+)?(?:\s*(?:₽|руб\.?|RUB))?$/iu.test(v))) return 'number'
  return 'text'
}
export function compatible(sheet, index, field) {
  const type = columnType(sheet, index)
  if (type === 'empty') return false
  if (field === 'day') return type === 'date' || type === 'short-or-decimal'
  if (['orders', 'revenue', 'ads', 'stock', 'units'].includes(field)) return ['number', 'short-or-decimal'].includes(type)
  return type !== 'date'
}
export function assign(sheet, field, index) {
  if (!fields.includes(field)) throw new Issue('Выберите поле из списка.')
  if (index != null && !Number.isInteger(index)) throw new Issue('Выберите столбец из списка.')
  for (const [key, prev] of Object.entries(sheet.map)) if (prev === index) delete sheet.map[key]
  if (index == null) delete sheet.map[field]
  else if (sheet.headers[index]) sheet.map[field] = index
  else throw new Issue('В этом файле нет такого столбца. Выберите другой из списка.')
  sheet.suggested.delete(field)
}

export const shortDay = /^\d{1,2}\.\d{1,2}$/u
function asDay(value, line, year) {
  const full = year && shortDay.test(value) ? value + '.' + year : value
  const isoDate = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/u.exec(full)
  const local = /^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/u.exec(full)
  if (isoDate || local) {
    const [y, m, d] = isoDate ? isoDate.slice(1) : local.slice(1).reverse()
    const iso = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
    if (+y >= 1900 && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso)) return iso
  }
  throw new Issue('Строка ' + line + '. Не удалось определить дату «' + clip(value) + '». Укажите день, месяц и год, например 03.10.2026.')
}

function amount(raw, money, line, label) {
  const value = (money ? raw.replace(/\s*(?:₽|руб\.?|RUB)$/iu, '') : raw).trim()
  const matched = /^(\d{1,3}(?: \d{3})+|\d+)(?:[,.](\d{1,2}))?$/u.exec(value)
  if (matched && (money || !matched[2] || +matched[2] === 0)) {
    const n = Number(matched[1].replaceAll(' ', '')) * (money ? 100 : 1)
      + Number((matched[2] ?? '').padEnd(2, '0'))
    if (Number.isSafeInteger(n) && n <= 100_000_000_000) return n
  }
  throw new Issue('Строка ' + line + ', столбец «' + label + '». Проверьте значение «' + clip(raw) +
    '». ' + (money ? 'Укажите сумму в рублях от нуля и выше.' : 'Укажите целое число от нуля и выше.'))
}

export function parseRows(sheet) {
  const { headers, rows, map } = sheet
  const extra = headers.map((_, i) => i).filter(i => !Object.values(map).includes(i))
  const dated = map.day != null && rows.some(r => r.cells[map.day])
  return rows.map(({ line, cells }) => {
    const get = k => cells[map[k]] || ''
    const sku = get('sku') || get('barcode') || get('name')
    if (!sku) throw new Issue('Строка ' + line + '. Чтобы определить товар, нужно его название, код или штрихкод.')
    const attrs = Object.fromEntries(extra.filter(i => cells[i]).map(i => [headers[i], cells[i]]))
    const row = { line, sku, attrs, name: get('name'), barcode: get('barcode'),
      byName: !get('sku') && !get('barcode'), byBarcode: !get('sku') && Boolean(get('barcode')) }
    const n = k => get(k) ? amount(get(k), ['ads', 'revenue'].includes(k), line, headers[map[k]]) : null
    const orders = n('orders'), units = n('units')
    const metrics = { sku, orders, units: units ?? orders, revenue: n('revenue'), ads: n('ads'),
      stock: n('stock'), estimated: Number(units == null && orders != null) }
    if (dated) row.daily = { ...metrics, day: asDay(get('day'), line, sheet.year) }
    else row.snapshot = metrics
    return row
  })
}
