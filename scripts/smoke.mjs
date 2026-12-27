import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { ShopDB } from '../src/db.mjs'
import { parseRows, readCSV } from '../src/csv.mjs'
import { previewImport } from '../src/import.mjs'
import { analyze, digestText, totals } from '../src/analytics.mjs'
import { rub } from '../src/format.mjs'

const db = new ShopDB(':memory:')
const rawRows = []
const start = performance.now()
for (const name of ['01-start', '02-update', '02-update']) {
  const csv = readFileSync(new URL('../examples/' + name + '.csv', import.meta.url))
  const sheet = readCSV(csv, name + '.csv')
  if (rawRows.length < 2) rawRows.push(parseRows(sheet).map(r => r.daily))
  const plan = previewImport(db, 'test', sheet)
  db.apply('test', plan)
  console.log(name, 'добавлено', plan.added, 'совпало', plan.repeated, 'в базе', db.rows('test').length)
}
const history = db.rows('test')
const sales = totals(history)
const naive = totals(rawRows.flat())
const result = analyze(db, 'test')
const text = digestText(result)
console.log('Сумма двух выгрузок без сверки —', naive.orders, 'заказов на', rub(naive.revenue))
console.log('После сверки —', sales.orders, 'заказов на', rub(sales.revenue))
console.log('Завышение выручки при простом сложении —', rub(naive.revenue - sales.revenue))
console.log('Локальная обработка, мс', (performance.now() - start).toFixed(1), '\n\n' + text)
assert.equal(history.length, 37)
assert.equal(sales.orders, 377)
assert.equal(sales.revenue, 27456000)
assert.equal(naive.orders, 508)
assert.equal(naive.revenue - sales.revenue, 9634000)
assert.equal(result.items.length, 13)
assert.equal(result.stats.revenue, 8624000)
assert.deepEqual(result.alerts.map(x => x.sku), ['LAMP-01', 'MUG-12', 'TOWEL-03', 'RUG-04'])
db.close()
