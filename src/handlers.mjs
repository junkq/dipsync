import { InputFile } from 'grammy'
import { readFileSync } from 'node:fs'
import { defaults } from './db.mjs'
import { Issue, readCSV } from './csv.mjs'
import { previewImport } from './import.mjs'
import { amendImport, beginImport, importError } from './import-ui.mjs'
import { importDialogue } from './import-dialogue.mjs'
import { analyze } from './analytics.mjs'
import { view, button as b, heading, home as menuButton, back, upload, products, rich, section, num, clip } from './format.mjs'
import { catalog, catalogMessage } from './catalog.mjs'
import { currentProduct } from './product.mjs'
import * as ui from './screens.mjs'

const sample = name => readFileSync(new URL('../examples/' + name + '.csv', import.meta.url))
const amend = new Set(['resume', 'map', 'pick', 'column', 'missing', 'recheck', 'attrs', 'link', 'new-product', 'diff', 'choose-year', 'use-year'])
const saves = new Set(['apply', 'replace', 'card-update', 'confirm-diff'])
const discard = s => { s.sheet = s.preview = null }
export function createHandlers({ db, luna, download }) {
  const sessions = new Map()
  function get(uid) {
    if (!sessions.has(uid)) sessions.set(uid, { shop: 'own:' + uid })
    return sessions.get(uid)
  }
  async function report(s, job, day, reason = 'open') {
    const { t, signal } = job
    s.current = db.currentReport(s.shop)
    s.hasCatalog = db.hasCatalog(s.shop)
    s.latest = db.latest(s.shop)
    const a = analyze(db, s.shop, day ?? s.current)
    if (!a) return importDialogue(t, { step: 'empty-history' })
    s.analysis = a
    s.day = a.ref
    s.hasDays = Boolean(a.day) && db.days(s.shop).length > 1
    s.hasPrevious = a.day && Boolean(db.one('SELECT 1 FROM daily WHERE shop=? AND day<? LIMIT 1', s.shop, a.day))
    s.choices = {}
    if (reason === 'saved') await job.summarizing(ui.summary(s, t, { source: 'offline', choices: {} }))
    const result = await luna.choose(a, signal, reason === 'saved' ? undefined : job.preparing)
    signal.throwIfAborted()
    s.choices = result.choices
    return ui.summary(s, t, result)
  }
  function home(job, welcome = false) {
    const s = get(job.userId)
    discard(s)
    s.analysis = s.day = null
    return ui.menu(s, db, job.t, welcome)
  }
  function history(job, page) {
    const s = get(job.userId)
    discard(s)
    s.analysis = s.day = null
    return ui.history(db, s, job.t, page)
  }
  function shortcuts(uid, context, t, rows) {
    const s = get(uid)
    // Сохраняем выбор столбцов, сверку и подтверждение именно текущего файла.
    if (s.sheet) return rows ?? [b('Вернуться к проверке', 'resume'), b(t('btn-cancel'), 'cancel')]
    const active = rows?.flat() ?? []
    const has = action => active.some(btn => btn.action === action)
    if (has('current') && has('settings') && has('format')) return rows
    if (context?.mode === 'store') {
      const focus = context[currentProduct]
      if (focus) return [
        b('К карточке товара', 'item', { sku: focus.card.sku, page: focus.page, listPage: focus.listPage, onlyAlerts: focus.onlyAlerts }),
        products, [back, menuButton],
      ]
      if (has('products') && has('upload') && has('history')) {
        return [...rows.filter(row => row.action !== 'home' && !(Array.isArray(row) && row.some(btn => btn.action === 'summary'))),
          [back, menuButton]]
      }
      return [products, [back, menuButton]]
    }
    return [upload, b(t('btn-format'), 'format'), menuButton]
  }
  async function file(document, job) {
    const s = get(job.userId)
    discard(s)
    try { return await beginImport(db, luna, s, document, download, job) }
    catch (error) { return importError(error, s.sheet) }
  }
  function command(text, job) {
    const cmd = text.split(/[ @\n]/u)[0].toLowerCase()
    const s = get(job.userId)
    if (s.sheet && cmd !== '/cancel') {
      return heading(view('Вы можете вернуться к проверке файла или отменить загрузку. Сохранённые данные пока не изменились.',
        [b('Продолжить проверку', 'resume'), b('Отмена', 'cancel')]), '📄 Файл ещё не сохранён')
    }
    if (cmd === '/cancel' && s.sheet) { discard(s); return importDialogue(job.t, { step: 'cancelled' }) }
    if (cmd === '/summary') return report(s, job)
    if (cmd === '/help') {
      const help = s.analysis?.source?.kind === 'catalog' ? 'chat-capabilities-catalog' :
        s.analysis ? 'chat-capabilities-active' : 'chat-capabilities'
      return heading(view(job.t(help), b(job.t('btn-format'), 'format'), menuButton), '💬 Что можно спросить')
    }
    if (cmd === '/reports') return history(job)
    return home(job, cmd === '/start')
  }
  async function button(input, job) {
    const { t, userId } = job, { action, page, sku } = input
    const s = get(userId)
    if (amend.has(action)) {
      try { return amendImport(db, s, input, t) }
      catch (error) { return importError(error, s.sheet) }
    }
    if (saves.has(action)) {
      const plan = s.preview
      if (!plan || plan.shop !== s.shop || plan.revision !== db.state(s.shop).revision) {
        discard(s)
        return importDialogue(t, { step: 'expired' })
      }
      const ref = job.commit(() => db.apply(s.shop, plan))
      discard(s)
      return report(s, job, plan.snapshot?.kind === 'catalog' ? 'catalog' : ref, 'saved')
    }
    switch (action) {
      case 'current': return report(s, job)
      case 'latest': return report(s, job, db.latest(s.shop))
      case 'catalog': return report(s, job, 'catalog')
      case 'period': return ui.entirePeriod(s, db, t)
      case 'upload':
        discard(s)
        s.analysis = s.day = null
        return importDialogue(t, { step: 'upload' })
      case 'history': return history(job, page)
      case 'days': return ui.salesHistory(s, db, page)
      case 'history-open': return report(s, job, input.day)
      case 'open-report': {
        const day = s.preview?.snapshot?.kind === 'catalog' ? 'catalog' : s.preview?.existing ?? s.preview?.date
        discard(s)
        return report(s, job, day)
      }
      case 'home': return home(job)
      case 'cancel': case 'keep-previous':
        discard(s)
        return importDialogue(t, { step: 'cancelled' })
      case 'format': return importDialogue(t, { step: 'help' })
      case 'back': return s.sheet ? amendImport(db, s, { action: 'map' }, t) : home(job)
      case 'sample':
        await job.replyFile(new InputFile(sample('template'), 'template.csv'), t('sample-caption'))
        return heading(view(t('sample-body'),
          s.sheet ? b('Вернуться к проверке', 'map') : [upload, menuButton]), t('sample-title'))
      case 'summary': return report(s, job, s.day)
      case 'settings': return ui.settings(s, db, t)
      case 'limit': {
        const { key, delta } = input
        if (delta) {
          const { limits } = db.state(s.shop)
          const [, min, max, step] = ui.settingsFields[key]
          if (Math.abs(delta) !== step || limits[key] + delta < min || limits[key] + delta > max) {
            return ui.settings(s, db, t)
          }
          limits[key] += delta
          if (limits.critical < limits.days) db.settings(s.shop, limits)
          s.analysis = null
        }
        return { ...ui.settings(s, db, t, key), ...(delta ? { context: null } : {}) }
      }
      case 'reset-thresholds':
        db.settings(s.shop, defaults)
        s.analysis = null
        return { ...ui.settings(s, db, t), context: null }
      case 'clear':
        return heading(view(t('confirm-clear'), b(t('btn-keep'), 'settings'), b(t('btn-confirm-clear'), 'confirm-clear')), '⚠️ Удалить все данные магазина?')
      case 'confirm-clear':
        db.clear(s.shop)
        sessions.delete(userId)
        return { ...heading(view(t('cleared'), [b(t('btn-upload'), 'upload'), menuButton]), '✅ Данные удалены'), context: null }
    }
    s.analysis ??= analyze(db, s.shop, s.day)
    if (!s.analysis) return importDialogue(t, { step: 'empty-history' })
    switch (action) {
      case 'alerts': case 'products': return { ...ui.listItems(s, page, action === 'alerts'), context: savedContext(userId, t) }
      case 'item': case 'calc': return ui.details(s, t, sku, action === 'calc', page, input.listPage, input.onlyAlerts)
      case 'changes': {
        const screen = ui.changed(s, db, page)
        const context = ui.summary(s, t, { choices: s.choices }).context
        context.facts.push({ id: context.facts.length + 1, text: screen.text })
        return { ...screen, context }
      }
      default: throw new Issue('Эта кнопка больше неактивна. Откройте главное меню командой /menu.')
    }
  }
  function savedContext(uid, t) {
    const s = get(uid)
    if (s.sheet) return null
    // После отмены новой загрузки или смены порога возвращаемся к подтверждённым данным.
    const day = s.day ?? db.currentReport(s.shop)
    if (!day) return null
    s.analysis ??= analyze(db, s.shop, day)
    return s.analysis ? ui.summary(s, t, { choices: {}, source: 'rules' }).context : null
  }
  function localQuestion(question, context, job) {
    const s = get(job.userId)
    const q = question.trim().toLowerCase().replace(/ё/gu, 'е').replace(/[.!? ]+$/u, '').replace(/\s+/gu, ' ')
    if (/^(?:а |покажи |расскажи,? )?(?:что (?:у нас |здесь |в итоге )?(?:изменилось|изменится|поменялось|нового)|какие изменения|сравни (?:загрузки|файлы|дни)|изменения)(?: (?:в (?:файле|каталоге|отчете)|после (?:загрузки|сохранения)|за день|по сравнению с прошлым файлом))?$/u.test(q)) {
      if (s.sheet) {
        const plan = s.preview
        if (!plan) return { text: 'Проверка ещё не завершена. Выберите подходящий вариант под этим сообщением.' }
        if (plan.existing) return { text: 'Вы уже сохранили этот файл. В нём нет новых данных.' }
        if (plan.snapshot?.kind === 'catalog') {
          const preview = catalog(db, s.shop, { incoming: plan.snapshot })
          if (preview.delta) return catalogMessage(preview, { preview: true })
          return rich(section('📦 Первый каталог', 'Пока сравнивать не с чем. Сохраните этот каталог, и при следующей загрузке я покажу изменения в остатках и карточках.'))
        }
        return rich(section('📋 Перед сохранением', context?.facts[0]?.text || 'Проверьте данные перед сохранением.'))
      }
      if (!s.analysis) return { text: job.t('chat-needs-report') }
      const response = ui.changed(s, db, 0, context?.[currentProduct])
      if (context?.[currentProduct]) response.buttons = shortcuts(job.userId, context, job.t)
      return response
    }
    if (!s.sheet && s.analysis && context?.mode === 'store') {
      const match = s.analysis.items.filter(i =>
        [i.sku, i.card.name, ...i.card.aliases].some(v => v && v.toLowerCase().replace(/ё/gu, 'е') === q))
      if (match.length === 1) return ui.details(s, job.t, match[0].sku)
      if (match.length > 1) {
        const choices = match.slice(0, 6).map(i => b(clip(i.card.sku, 30) +
          (i.r.stock == null ? '' : '   │   ' + num(i.r.stock) + ' шт.'), 'item', { sku: i.sku }))
        return { ...rich(section('📦 ' + clip(match[0].card.name || question, 75),
          'В каталоге несколько товаров с таким названием. Выберите код нужного товара или напишите его в чат.')),
          buttons: [...choices, [back, menuButton]] }
      }
    }
  }
  return { file, command, button, savedContext, localQuestion, shortcuts, menu: home,
    pendingFile: uid => get(uid).sheet?.filename }
}
