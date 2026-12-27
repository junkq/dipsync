import { run } from '@grammyjs/runner'
import { writeFileSync, rmSync } from 'node:fs'
import { ShopDB } from './db.mjs'
import { createApp } from './app.mjs'
import { secret } from './luna.mjs'
import { formatRecommendations } from './telegram.mjs'

async function start() {
  const token = secret('TELEGRAM_BOT_TOKEN')
  if (!token) throw new Error('missing-token')
  const db = new ShopDB()
  const bot = createApp({ token, db })
  bot.api.config.use(formatRecommendations)
  await bot.init()
  await bot.api.setMyCommands([
    { command: 'menu', description: 'Главное меню' },
    { command: 'summary', description: 'Открыть отчёт' },
    { command: 'reports', description: 'История загрузок' },
    { command: 'help', description: 'Что можно спросить и как загрузить файл' },
    { command: 'cancel', description: 'Отменить проверку файла' },
  ])
  const runner = run(bot, { runner: { fetch: { allowed_updates: ['message', 'callback_query'] } } })
  console.log('Бот запущен @' + bot.botInfo.username)
  const stop = () => { if (runner.isRunning()) void runner.stop() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const heartbeat = process.env.HEALTH_FILE
  if (heartbeat) writeFileSync(heartbeat, 'ready')
  const tick = heartbeat && setInterval(() => writeFileSync(heartbeat, 'ready'), 15000)
  try { await runner.task() } finally {
    if (tick) clearInterval(tick)
    if (heartbeat) rmSync(heartbeat, { force: true })
    db.close()
  }
}
start().catch(error => {
  console.error(error.message === 'missing-token' ? 'Нужен TELEGRAM_BOT_TOKEN или TELEGRAM_BOT_TOKEN_FILE.' :
    'Не удалось запустить бота. Проверьте доступ к Telegram, ключи и права на папку данных.')
  process.exitCode = 1
})
