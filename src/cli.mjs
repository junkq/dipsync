import { Api } from 'grammy'
import { ShopDB } from './db.mjs'
import { secret } from './luna.mjs'

const [command, arg, daysArg, name] = process.argv.slice(2)
async function cli() {
  const db = new ShopDB()
  try {
    if (command === 'invite') {
      const count = Number(arg ?? 3), days = Number(daysArg ?? 5)
      if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isInteger(days) || days < 1) {
        throw new Error('invalid')
      }
      const username = name ?? (await new Api(secret('TELEGRAM_BOT_TOKEN')).getMe()).username
      if (!/^[\w]{5,32}$/u.test(username)) throw new Error('invalid')
      const expires = Date.now() + days * 86_400_000
      console.log('Ссылки до ' + new Date(expires).toISOString() + '. Каждую отправьте отдельно.')
      for (let i = 0; i < count; i++) console.log('https://t.me/' + username + '?start=' + db.invite(expires))
    } else if (command === 'revoke') {
      if (!/^[1-9]\d*$/u.test(arg ?? '')) throw new Error('invalid')
      const result = db.run('UPDATE invites SET revoked=1 WHERE rowid=?', Number(arg))
      console.log('Отозвано — ' + result.changes)
    } else if (command === 'access') {
      console.table(db.all(`SELECT rowid AS id,owner IS NOT NULL AS used,revoked,
        datetime(expires/1000,'unixepoch') AS expires_utc FROM invites`))
    } else if (command === 'stats') {
      const usage = db.all('SELECT * FROM usage')
      console.table(usage.map(r => ({ ...r, averageMs: Math.round(r.ms / r.calls),
        estimateUSD: ((Math.max(0, r.input - r.cached - r.writes) * 0.1 + r.cached * 0.01 +
          r.writes * 0.125 + r.output * 0.5) / 1e6).toFixed(7) })))
      if (!usage.length) console.log('Пока нет завершённых запросов к Luna.')
    } else throw new Error('invalid')
  } finally { db.close() }
}
cli().catch(() => {
  console.error('Проверьте параметры, доступ к Telegram и папку данных. Команды — invite [количество] [дни], access, revoke <id>, stats.')
  process.exitCode = 1
})
