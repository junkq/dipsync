import { readFileSync } from 'node:fs'
import { zodTextFormat } from 'openai/helpers/zod'
import { z } from 'zod'
import { productAnswer, currentProduct } from './product.mjs'
import { importDialogue } from './import-dialogue.mjs'
import { heading, view } from './format.mjs'

const instructions = ['luna-style', 'luna-chat']
  .map(name => readFileSync(new URL('../prompts/' + name + '.md', import.meta.url), 'utf8'))
  .join('\n\n')
const format = zodTextFormat(z.object({
  kind: z.enum(['general', 'store', 'missing', 'clarify', 'format', 'off_topic', 'description']),
  answer: z.string(),
  evidence: z.array(z.number().int()),
}), 'store_answer')

function localHelp(question, context) {
  const q = question.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/gu, ' ').replace(/[?!. ]+$/u, '')
  if (context?.mode === 'preview' && /^(?:да,? )?(?:сохрани|сохраняй|подтверждаю|применяй)(?: изменения| отчет)?$/u.test(q)) {
    return 'confirm-by-button'
  }
  if (/^(?:что (?:ты|вы) уме(?:ешь|ете)|что умеет бот|что (?:ты |вы )?мож(?:ешь|ете)|что можно (?:у (?:тебя|вас) )?(?:спросить|узнать)|на какие вопросы (?:ты |вы )?отвеча(?:ешь|ете)|чем (?:ты |вы )?мож(?:ешь|ете) помочь|помощь)$/u.test(q)) {
    return 'capabilities'
  }
  if (/^(?:какой (?:файл|отчет|csv) (?:нужен|подойдет)|какие (?:данные|файлы) можно загрузить|какие столбцы нужны|формат(?: и образец)? csv|как загрузить (?:файл|csv))$/u.test(q)) {
    return 'format'
  }
  if (/^(?:что такое дрр|как (?:по|рас)?считать дрр|что означает дрр)$/u.test(q)) return 'ad-share'
  if (context?.topic === 'catalog' &&
    /^(?:а )?(?:на сколько (?:дней )?(?:хватит|осталось)(?: (?:этого )?запаса| (?:этого )?товара| (?:его|ее|их))?|когда закончится (?:запас|товар))$/u.test(q)) {
    return 'catalog-cover'
  }
  if (/^(?:как работает анализ остатков|как (?:ты |вы )?(?:считаешь|считаете|оценить) запас)$/u.test(q)) {
    return 'stock'
  }
}

function canned(kind, t, context) {
  switch (kind) {
    case 'capabilities':
      return heading(view(t(context?.topic === 'catalog' ? 'chat-capabilities-catalog' :
        context?.mode === 'store' ? 'chat-capabilities-active' : context ? 'chat-capabilities-file' : 'chat-capabilities')), '💬 Что можно спросить')
    case 'format': {
      const guide = importDialogue(t, { step: 'help' })
      // На этапе проверки сохраняем кнопки текущего файла.
      if (['preview', 'review'].includes(context?.mode)) guide.buttons = []
      return guide
    }
    case 'catalog-cover': return heading(view(t('chat-cover-missing')), '📦 На сколько дней хватит запаса')
    case 'confirm-by-button': return { text: t('chat-confirm-by-button') }
    case 'ad-share': return { ...heading(view(t('chat-ad-share')), '📊 Доля рекламных расходов'), remember: true }
    case 'stock': return { ...heading(view(t('chat-stock-cover')), '📦 На сколько дней хватит запаса'), remember: true }
    case 'off_topic': return { text: t(context?.topic === 'catalog' ? 'chat-unsupported-catalog' : 'chat-off-topic') }
  }
}

// «3 октября» и «03.10.2026» относятся к одной дате. Не превращаем день или год в сумму.
const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
// В «1 и 2 октября» или «с 1 по 3 октября» месяц относится ко всем указанным дням.
const dayList = String.raw`\b(\d{1,2}(?:(?:\s+(?:и|по|на|до)\s+|\s*[–—-]\s*|,\s+)\d{1,2})*)`
const writtenDate = new RegExp(dayList + '\\s+(' + months.join('|') + ')(?:\\s+(\\d{4})(?!\\d))?', 'giu')
function numbers(text) {
  const tagged = []
  const mark = (day, month, year) => {
    const key = 'date-' + Number(day) + '-' + Number(month)
    tagged.push(key)
    if (year) tagged.push(key + '-' + year)
    return ' '
  }
  const rest = text.replace(/\b(\d{1,2})\.(\d{2})\.(\d{4})\b/gu, (_, d, m, y) => mark(d, m, y))
    .replace(writtenDate, (_, days, month, year) => {
      const m = months.indexOf(month.toLowerCase()) + 1
      for (const day of days.match(/\d+/gu)) mark(day, m, year)
      return ' '
    })
    .replace(/в\s+(\d+(?:[.,]\d+)?)\s+раз(?:а)?(?!\p{L})/giu, (_, factor) => {
      tagged.push('factor-' + factor.replace(',', '.'))
      return ' '
    })
    .replace(/на\s+([0-9]+(?:[ \u00a0\u202f]\d{3})*)\s+(?:заказ(?:а|ов)?\s+)?(больше|меньше)/giu, (_, amount, direction) => {
      tagged.push(direction.toLowerCase() + '-' + amount.replace(/\s/gu, ''))
      return ' '
    })
  const values = (rest.match(/[-−]?\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?(?:\s*%)?/gu) ?? [])
    .map(value => value.replace(/\s/gu, '').replace(',', '.').replace('−', '-'))
  return tagged.concat(values)
}

function validatedReply(reply, context, t, question) {
  const { kind, answer, evidence } = reply
  const unverified = () => ({ text: t(context?.mode === 'preview' || context?.mode === 'review'
    ? 'chat-unverified-file' : context?.[currentProduct] ? 'chat-unverified-item'
    : context?.topic === 'catalog' ? 'chat-unverified-catalog' : 'chat-unverified') })
  if (kind === 'description') {
    if (context?.[currentProduct]) return productAnswer('Покажи описание', context)
    return { text: t('chat-open-card') }
  }
  // Справку о возможностях показываем только по прямому запросу пользователя.
  if (kind === 'capabilities') return { text: t('chat-clarify') }
  const fixed = canned(kind, t, context)
  if (fixed) return fixed
  if (!context && (kind === 'store' || kind === 'missing')) return { text: t('chat-needs-report') }

  const text = answer.trim()
    .replace(/^(?:здравствуйте|добрый (?:день|вечер)|доброе утро|привет)[!. ,\n]+/iu, '')
    .replace(/^я (?:ваш )?(?:ai[- ]?)?(?:ассистент|помощник)[^.!?\n]*[.!?\n]+\s*/iu, '')
    .trim()
  if (!text && (kind === 'clarify' || kind === 'missing')) return { text: t('chat-clarify') }
  if (!text || text.length > 3600) return { text: t('chat-unavailable') }
  if (/^(?:я )?могу (?:пояснить расч[её]т|помочь (?:с|разобраться)|сравнить показатели по товарам)/iu.test(text)) {
    return { text: t('chat-clarify') }
  }
  if (kind !== 'general' || evidence.length) {
    const sources = evidence.map(id => context?.facts.find(f => f.id === id))
    if ((kind === 'store' && !sources.length) || sources.some(f => !f)) return unverified()
    const values = [context?.period, context?.item, ...sources.map(f => f.text)]
    // Уточнение может повторять период из вопроса. В самом выводе он требует подтверждения.
    if (kind === 'clarify' || kind === 'missing') values.push(question)
    const allowed = new Set(values.filter(x => typeof x === 'string').flatMap(numbers))
    if (numbers(text).some(n => !allowed.has(n))) return unverified()
  }
  return { text, remember: true }
}

function continuation(question, turns) {
  if (!turns.length || !/^а\s+(?:по|у|для|с)\s+.{1,60}[?!.]?$/iu.test(question)) return
  for (const turn of [...turns].reverse()) {
    if (/^а\s+(?:по|у|для|с)\s+/iu.test(turn.question)) continue
    const matches = Object.entries({ orders: /заказ/iu, revenue: /выруч|оборот/iu,
      ads: /реклам|дрр/iu, stock: /остат|остал|склад/iu }).filter(([, pattern]) => pattern.test(turn.question))
    if (matches.length === 1) return { metric: matches[0][0], previousQuestion: turn.question }
    return
  }
}

// Сетевой клиент с учётом токенов передаёт приложение. Справка работает и без ключа.
export function createStoreChat({ openai } = {}) {
  return async function answer(question, { t, signal, context, turns }) {
    const fixed = canned(localHelp(question, context), t, context)
    if (fixed) return fixed
    const local = productAnswer(question, context)
    if (local) return local
    if (!openai) return { text: t('chat-unavailable') }

    const result = await openai.responses.parse({
      model: 'gpt-6-luna',
      instructions,
      input: JSON.stringify({ context: context ?? { mode: 'empty', facts: [] }, turns, question,
        continuation: continuation(question, turns) }),
      store: false,
      reasoning: { effort: 'low' },
      max_output_tokens: 1200,
      text: { format },
    }, { signal })
    signal.throwIfAborted()
    if (result.status !== 'completed' || !result.output_parsed) return { text: t('chat-unavailable') }
    return validatedReply(result.output_parsed, context, t, question)
  }
}
