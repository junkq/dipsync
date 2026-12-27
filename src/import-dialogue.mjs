import { heading, rich, section, blocks, italic, bold, current, files, upload, clip } from './format.mjs'

// Вход — проверенное состояние импорта из приложения. t — функция ctx.t из grammY.
// Действия привязывает к владельцу и текущему файлу обработчик Telegram.
export function importDialogue(t, state) {
  const screen = renderScreen(t, state)
  // Вопросы в чате видят только открытый экран и подготовленные расчёты.
  // Никогда не сериализуем исходный объект импорта или произвольные поля CSV.
  if (['welcome', 'menu', 'upload', 'empty-history', 'cancelled', 'expired', 'invalid'].includes(state.step)) {
    return { ...screen, context: null }
  }
  if (!['summary', 'preview', 'choose-column', 'match'].includes(state.step)) return screen
  const mode = state.step === 'summary' ? 'store'
    : state.step === 'preview' ? 'preview' : 'review'
  const facts = new Set([state.step === 'summary' ? state.text : screen.text])
  if (mode === 'preview') {
    facts.add(t('upload-diff-counts', state))
    for (const name of state.newItems ?? []) facts.add(t('upload-new-item', { name }))
  }
  if (state.step === 'choose-column') {
    for (const column of state.columns) facts.add(column.label)
  }
  // facts содержит только относящиеся к открытому экрану расчёты приложения.
  if (Array.isArray(state.facts)) {
    for (const fact of state.facts) if (typeof fact === 'string' && fact.trim()) facts.add(fact)
  }
  return {
    ...screen,
    context: {
      mode, period: state.period ?? state.date, item: state.name, topic: state.topic ?? state.metric,
      facts: [...facts].map((text, i) => ({ id: i + 1, text })),
    },
  }
}

function renderScreen(t, state) {
  const button = action => ({ action, label: t('btn-' + action) })
  const view = (text, ...actions) => ({ text, buttons: actions.map(button) })
  const message = (key, ...actions) => view(t(key, state), ...actions)

  switch (state.step) {
    case 'welcome': case 'menu': {
      if (state.hasHistory) return {
        ...rich(blocks(bold(t('greeting')), state.overview)), chatHint: true,
        buttons: [current, upload, files, button('format'), button('settings')],
      }
      const welcome = state.step === 'welcome'
      return { ...rich(blocks(
        welcome ? section(t('welcome'), t('intro')) : bold(t('greeting')),
        section(t('first-title'), t('first-upload'), welcome && t('first-update')),
        section(t('chat-title'), t('write-here')))),
        buttons: [{ ...upload, style: 'primary' }, button('format')] }
    }
    case 'upload':
      return heading(message('upload-screen', 'format', 'home'))
    case 'empty-history':
      return heading(message('no-report', 'upload', 'home'), '📁 История загрузок')
    case 'help': {
      const chunks = t('upload-guide').split('\n\n').map(p => {
        const [title, ...body] = p.split('\n')
        return body.length ? section(title, body.join('\n')) : italic(title)
      })
      return { ...rich(blocks(...chunks)), buttons: [button('sample'), button('back')] }
    }
    case 'checking':
      return message(state.hasHistory ? 'upload-busy-history' : 'upload-busy')
    case 'choose-column': {
      const key = state.metric === 'stock' ? 'upload-choose-stock'
        : state.metric === 'ads' ? 'upload-choose-ads' : 'upload-choose'
      const choices = state.columns.map(({ index, label }) => ({ action: 'column', index, label }))
      return { text: t(key, state), buttons: [...choices, button('missing'), button('cancel')] }
    }
    case 'match':
      return message('upload-match', 'link', 'new-product', 'cancel')
    case 'invalid':
      if (!['no-file', 'empty', 'number', 'date', 'collision', 'missing'].includes(state.reason)) {
        throw new Error('Unknown import issue')
      }
      return message('upload-' + state.reason, 'format', 'cancel')
    case 'cancelled':
      return heading(message('upload-cancelled', 'upload', 'home'), '↩️ Загрузка отменена')
    case 'expired':
      return heading(message('upload-review-expired', 'history', 'home'), '📄 Проверка файла')
    case 'preview':
      return preview(t, state, view)
    case 'summary': {
      const text = state.aiUnavailable ? state.text + '\n\n' + t('ai-unavailable') : state.text
      return { ...view(text, 'products'), chatHint: true }
    }
    default:
      throw new Error('Unknown import step')
  }
}

// Счётчики относятся к дневным показателям. Изменения карточек учитываются отдельно.
function preview(t, plan, view) {
  const { added, changed, repeated, newItems = [], newFields = [] } = plan
  if (![added, changed, repeated].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Missing import counts')
  }
  const profileUpdates = plan.cardsChanged || newItems.length > 0 || newFields.length > 0
  const details = []
  if (newItems.length === 1) details.push(t('upload-new-item', { name: newItems[0] }))
  if (newItems.length > 1) details.push(t('upload-new-items', { total: newItems.length, items: clip(newItems.join(', '), 350) }))
  if (newFields.length === 1) details.push(t('upload-new-field', { field: newFields[0] }))
  if (newFields.length > 1) details.push(t('upload-new-fields', { total: newFields.length, fields: clip(newFields.join(', '), 260) }))
  const withDetails = text => details.length ? text + '\n\n' + details.join('\n') : text

  if (changed > 0) {
    if (changed === 1 && plan.singleDifference && !added && !profileUpdates) {
      const diff = plan.singleDifference
      if (diff.metric === 'orders' && Number.isInteger(diff.previous)) {
        const values = { ...diff, orders: diff.previous }
        return {
          text: t('upload-orders-diff', values),
          buttons: [
            { action: 'keep-previous', label: t('btn-keep-orders', values) },
            { action: 'replace', label: t('btn-replace-orders', values) },
          ],
        }
      }
      return view(t('upload-diff', diff), 'replace', 'keep-previous')
    }
    const text = t('upload-diffs', plan) + '\n\n' + t('upload-diff-counts', plan)
    return view(withDetails(text), 'diff', 'cancel')
  }

  if (!added) {
    if (profileUpdates) {
      return view(withDetails(t('upload-attributes')), 'card-update', 'cancel')
    }
    if (repeated) return view(t('upload-duplicates', plan), 'open-report')
    return view(t('upload-empty', plan), 'format', 'cancel')
  }

  let key
  if (repeated) {
    // Эти два периода задаются только при совпадении целых дней.
    key = plan.samePeriod && plan.newPeriod ? 'upload-overlap' : 'upload-mixed'
  } else if (plan.hasHistory) {
    key = 'upload-next'
  } else {
    key = plan.multipleDays ? 'upload-first-period' : 'upload-first'
  }
  return view(withDetails(t(key, plan)), 'apply', 'map', 'cancel')
}
