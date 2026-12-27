import { attributeName, normalized } from './csv.mjs'
import { num, pct, rich, section, metric, lines, code } from './format.mjs'

// В базе остаются исходные значения. Единицы подставляем только из названия поля или валюты файла.
function number(value) {
  const clean = value.replace(/[\s\u00a0]/gu, '').replace(',', '.')
  if (/^\d{1,12}(?:\.\d{1,2})?$/u.test(clean)) return Number(clean)
}
function price(value, currency) {
  const n = number(value)
  if (n == null) return value
  const unit = /^(руб\.?|RUB|RUR|₽)$/iu.test(currency) ? '₽' : currency
  return [num(n), unit].filter(Boolean).join(' ')
}

export function productInfo(card) {
  const fields = Object.entries(card.attrs).map(([key, value]) => ({ key, label: attributeName(key), value }))
  const currency = fields.find(f => f.label === 'Валюта')?.value
  const prices = [], specs = [], links = []
  let description, discount
  for (const { key, label, value } of fields) {
    if (label === 'Цена' || label === 'Старая цена') {
      const unit = currency || (normalized(key).endsWith('руб') ? '₽' : '')
      prices.push({ label, value: price(value, unit), amount: number(value) })
    } else if (label === 'Вес (г)' && number(value) != null) {
      specs.push({ label: 'Вес', value: num(number(value)) + ' г' })
    } else if (label === 'Скидка' && number(value) != null) {
      discount = normalized(key) === 'discountpercent' ? pct(number(value)) : num(number(value))
    } else if (label === 'Статус' && /^(?:true|false|1|0|да|нет)$/iu.test(value)) {
      specs.push({ label, value: /^(?:true|1|да)$/iu.test(value) ? 'Активен' : 'Неактивен' })
    } else if (label === 'Дата обновления' && /^\d{4}-\d{2}-\d{2}(?:[ T]\d\d:\d\d(?::\d\d)?)?$/u.test(value)) {
      specs.push({ label, value: value.slice(0, 10).split('-').reverse().join('.') + value.slice(10).replace('T', ' ') })
    } else if (label === 'Описание') description = value
    else if (/^https?:\/\//iu.test(value)) links.push({ label, value })
    else if (label !== 'Валюта') specs.push({ label, value })
  }
  const category = specs.find(f => f.label === 'Категория')
  const redundant = category ? specs.findIndex(f => f.label === 'Раздел каталога' && f.value === category.value) : -1
  if (redundant >= 0) specs.splice(redundant, 1)
  if (currency && !prices.some(p => p.amount != null)) specs.push({ label: 'Валюта', value: currency })
  prices.sort((a, b) => Number(a.label === 'Старая цена') - Number(b.label === 'Старая цена'))
  const now = prices.find(p => p.label === 'Цена')?.amount
  const old = prices.find(p => p.label === 'Старая цена')?.amount
  if (!discount && old > now) discount = pct((old - now) * 100 / old)
  return { prices, specs, description, links, discount }
}

// Вопросы о карточке остаются доступны без передачи штрихкода, ссылок и произвольных полей в модель.
export const currentProduct = Symbol('currentProduct')
const known = new Set(['Бренд', 'Категория', 'Цвет', 'Размер', 'Материал', 'Вес'])
export function productFacts(info) {
  const fields = [...info.prices.filter(p => p.amount != null), ...info.specs.filter(p => known.has(p.label))]
  const parts = fields.filter(f => f.value.length <= 60 && !/[:/@\n]/u.test(f.value))
    .map(f => f.label + ' — ' + f.value)
  if (info.discount) parts.push('Скидка — ' + info.discount)
  // Из описания берём только численные параметры с единицами измерения.
  const power = info.description?.match(/(\d+(?:[.,]\d+)?)\s*Вт(?!\p{L})/iu)
  if (power) parts.push('Мощность — ' + power[1] + ' Вт')
  return parts.join('. ')
}

export function productAnswer(question, context) {
  const focus = context?.[currentProduct]
  if (!focus) return
  const { card, info, stock } = focus
  const q = question.toLowerCase().replace(/ё/gu, 'е').trim().replace(/[?!. ]+$/u, '').replace(/\s+/gu, ' ')
  const name = card.name || card.sku
  const show = (...parts) => rich(section('📦 ' + name, ...parts))
  if (/^(?:(?:покажи|пришли|дай) )?(?:описание|характеристики|параметры)(?: (?:этого )?товара)?$/u.test(q)) {
    if (q.includes('описание')) return show(info.description || 'В карточке пока нет описания. Его можно добавить при следующей загрузке каталога.')
    const specs = info.specs.map(f => metric(f.label, f.value))
    const end = specs.length > 5 && 'Все характеристики доступны в карточке товара.'
    return show(specs.length && lines(...specs.slice(0, 5)), end, info.description ||
      (!specs.length && 'Для этого товара в файле указаны только основные сведения.'))
  }
  if (/^(?:сколько (?:он[ао]? |этот товар )?весит|какой (?:у него |у нее )?вес|вес)(?: (?:товара|у него|у нее))?$/u.test(q)) {
    const weight = info.specs.find(f => f.label === 'Вес')
    return show(weight ? metric(weight.label, weight.value) : 'В карточке не указан вес товара.')
  }
  if (/^(?:сколько (?:он[ао]? |это |товар )?стоит|(?:какая )?цена(?: товара)?)$/u.test(q)) {
    if (!info.prices.some(p => p.label === 'Цена')) return show('В карточке не указана цена.')
    return show(lines(...info.prices.map(f => metric(f.label, f.value)), info.discount && metric('Скидка', info.discount)))
  }
  if (/^(?:сколько (?:штук |его |ее |их )?(?:осталось|есть)(?: на складе)?|сколько на складе|остаток)$/u.test(q)) {
    return show(stock == null ? 'В этом отчёте нет данных об остатке товара.' : metric('На складе', num(stock) + ' шт.'))
  }
  if (/^(?:(?:покажи|пришли|какой) )?(?:код товара|штрихкод|артикул)$/u.test(q)) {
    const barcode = q.includes('штрихкод')
    const value = barcode ? card.barcode : card.sku !== name && card.sku
    if (value) return show([barcode ? 'Штрихкод — ' : 'Код товара — ', code(value)])
    return show(barcode ? 'В карточке не указан штрихкод.' : 'Для этого товара отдельный код не указан.')
  }
  // Точное совпадение также позволяет спросить о новом столбце, например «Какая гарантия?».
  const key = normalized(q.replace(/^(?:покажи|како[йе]|какая|какие) (?:у него |у нее )?/u, ''))
  const field = info.specs.find(f => normalized(f.label) === key)
  if (field) return show(metric(field.label, field.value))
}
