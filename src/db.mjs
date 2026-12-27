import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'

export const defaults = { critical: 3, days: 7, ads: 15, drop: 30, base: 10 }
export const digest = value => createHash('sha256').update(value).digest('hex')
export const dbPath = () => process.env.DB_PATH || 'data/shop.sqlite'
export const decode = row => row && JSON.parse(row.data)

export class ShopDB {
  constructor(file = dbPath()) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const db = this.db = new DatabaseSync(file)
    db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS invites (
        hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, owner INTEGER, revoked INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS shops (
        shop TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, limits TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cards (
        shop TEXT, sku TEXT, data TEXT NOT NULL, PRIMARY KEY(shop,sku)
      );
      CREATE TABLE IF NOT EXISTS daily (
        shop TEXT, day TEXT, sku TEXT, orders INTEGER, units INTEGER, revenue INTEGER,
        ads INTEGER, stock INTEGER, estimated INTEGER, PRIMARY KEY(shop,day,sku),
        FOREIGN KEY(shop,sku) REFERENCES cards(shop,sku)
      );
      CREATE TABLE IF NOT EXISTS uploads (
        id INTEGER PRIMARY KEY AUTOINCREMENT, shop TEXT, filename TEXT, stamp INTEGER, data TEXT
      );
      CREATE INDEX IF NOT EXISTS upload_idx ON uploads(shop,id);
      CREATE TABLE IF NOT EXISTS snapshots (
        upload INTEGER PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
        shop TEXT NOT NULL, fingerprint TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS snapshot_idx ON snapshots(shop,fingerprint);
      CREATE TABLE IF NOT EXISTS mappings (
        shop TEXT, signature TEXT, data TEXT, PRIMARY KEY(shop,signature)
      );
      CREATE TABLE IF NOT EXISTS cache (
        shop TEXT, key TEXT, data TEXT, PRIMARY KEY(shop,key)
      );
      CREATE TABLE IF NOT EXISTS usage (
        purpose TEXT PRIMARY KEY, calls INTEGER DEFAULT 0, ms INTEGER DEFAULT 0, input INTEGER DEFAULT 0,
        cached INTEGER DEFAULT 0, output INTEGER DEFAULT 0, writes INTEGER DEFAULT 0
      );
    `)
  }
  close() { this.db.close() }
  one(sql, ...params) { return this.db.prepare(sql).get(...params) }
  all(sql, ...params) { return this.db.prepare(sql).all(...params) }
  run(sql, ...params) { return this.db.prepare(sql).run(...params) }
  atomic(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  invite(expires) {
    const code = randomBytes(24).toString('base64url')
    this.run('INSERT INTO invites(hash,expires) VALUES(?,?)', digest(code), expires)
    return code
  }
  access(uid, code, now = Date.now()) {
    if (this.one('SELECT 1 FROM invites WHERE owner=? AND expires>? AND revoked=0', uid, now)) return 'ok'
    if (code && /^[\w-]{32}$/u.test(code)) {
      const hash = digest(code)
      const attached = this.run(`UPDATE invites SET owner=? WHERE hash=? AND owner IS NULL
        AND expires>? AND revoked=0`, uid, hash, now)
      if (attached.changes) return 'joined'
      const key = this.one('SELECT expires,revoked,owner FROM invites WHERE hash=?', hash)
      if (key) return key.revoked || key.expires <= now ? 'access-expired' : 'invite-used'
    }
    return this.one('SELECT 1 FROM invites WHERE owner=?', uid) ? 'access-expired' : 'invite-required'
  }

  state(shop) {
    const row = this.one('SELECT * FROM shops WHERE shop=?', shop)
    return { revision: row?.revision ?? 0, limits: row ? JSON.parse(row.limits) : { ...defaults } }
  }
  bump(shop, limits = this.state(shop).limits) {
    this.run(`INSERT INTO shops VALUES(?,1,?) ON CONFLICT(shop)
      DO UPDATE SET revision=revision+1,limits=excluded.limits`, shop, JSON.stringify(limits))
    this.run('DELETE FROM cache WHERE shop=?', shop)
  }
  settings(shop, limits) { this.atomic(() => this.bump(shop, limits)) }
  clear(shop) {
    this.atomic(() => {
      for (const table of ['daily', 'cards', 'uploads', 'mappings']) this.run('DELETE FROM ' + table + ' WHERE shop=?', shop)
      this.bump(shop, defaults)
    })
  }
  cards(shop) {
    return new Map(this.all('SELECT sku,data FROM cards WHERE shop=? ORDER BY sku', shop)
      .map(row => [row.sku, decode(row)]))
  }
  rows(shop, start = '', end = '9999-12-31') {
    return this.all(`SELECT day,sku,orders,units,revenue,ads,stock,estimated FROM daily
      WHERE shop=? AND day BETWEEN ? AND ? ORDER BY day,sku`, shop, start, end)
  }
  latest(shop) { return this.one('SELECT max(day) AS day FROM daily WHERE shop=?', shop).day }
  days(shop, offset = 0) {
    return this.all(`SELECT day,
      CASE WHEN count(orders)=count(*) THEN sum(orders) END AS orders,
      CASE WHEN count(revenue)=count(*) THEN sum(revenue) END AS revenue
      FROM daily WHERE shop=? GROUP BY day ORDER BY day DESC LIMIT 8 OFFSET ?`, shop, offset)
  }
  lastReport(shop) {
    const last = this.history(shop)[0]
    return last?.kind ? last.id : this.latest(shop)
  }
  currentReport(shop) {
    const last = this.history(shop)[0]
    if (last?.kind === 'catalog') return 'catalog'
    if (last?.kind === 'period') return last.id
    // Загрузка таблицы без распознанных товаров не должна закрывать доступ к отчёту.
    if (last?.kind === 'table') {
      const recent = this.one("SELECT id,json_extract(data,'$.kind') kind FROM uploads WHERE shop=? AND coalesce(json_extract(data,'$.kind'),'daily')!='table' ORDER BY id DESC LIMIT 1", shop)
      if (!recent) return last.id
      if (recent.kind) return recent.kind === 'catalog' ? 'catalog' : recent.id
    }
    return this.latest(shop)
  }
  hasCatalog(shop) {
    return Boolean(this.one("SELECT 1 FROM uploads WHERE shop=? AND json_extract(data,'$.kind')='catalog' LIMIT 1", shop))
  }
  *catalogs(shop, until = Number.MAX_SAFE_INTEGER) {
    const query = this.db.prepare(`SELECT s.data FROM snapshots s JOIN uploads u ON u.id=s.upload
      WHERE s.shop=? AND s.upload<=? AND json_extract(u.data,'$.kind')='catalog' ORDER BY s.upload`)
    for (const row of query.iterate(shop, until)) yield decode(row)
  }
  salesPeriod(shop) {
    return this.one(`SELECT min(day) start, max(day) end, count(distinct day) days, count(distinct sku) products,
      CASE WHEN count(orders)=count(*) THEN sum(orders) END orders,
      CASE WHEN count(revenue)=count(*) THEN sum(revenue) END revenue,
      CASE WHEN count(ads)=count(*) THEN sum(ads) END ads,
      CASE WHEN count(units)=count(*) AND max(estimated)=0 THEN sum(units) END units
      FROM daily WHERE shop=?`, shop)
  }
  snapshot(shop, id) {
    return decode(this.one('SELECT data FROM snapshots WHERE shop=? AND upload=?', shop, id))
  }
  existing(shop, fingerprint) {
    return this.one('SELECT upload FROM snapshots WHERE shop=? AND fingerprint=? ORDER BY upload DESC LIMIT 1',
      shop, fingerprint)?.upload
  }
  history(shop, offset = 0) {
    return this.all('SELECT * FROM uploads WHERE shop=? ORDER BY id DESC LIMIT 6 OFFSET ?', shop, offset)
      .map(row => ({ id: row.id, filename: row.filename, stamp: row.stamp, ...decode(row) }))
  }
  mapped(shop, key) { return decode(this.one('SELECT data FROM mappings WHERE shop=? AND signature=?', shop, key)) }
  cached(shop, key) { return decode(this.one('SELECT data FROM cache WHERE shop=? AND key=?', shop, key)) }
  cache(shop, key, data) {
    this.run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', shop, key, JSON.stringify(data))
  }
  apply(shop, plan) {
    return this.atomic(() => {
      if (this.state(shop).revision !== plan.revision || shop !== plan.shop) throw new Error('Stale preview')
      const upsert = this.db.prepare('INSERT OR REPLACE INTO cards VALUES(?,?,?)')
      for (const [sku, card] of plan.cards) upsert.run(shop, sku, JSON.stringify(card))
      const add = this.db.prepare('INSERT OR REPLACE INTO daily VALUES(?,?,?,?,?,?,?,?,?)')
      for (const r of plan.writes) add.run(shop, r.day, r.sku, r.orders, r.units, r.revenue, r.ads, r.stock, r.estimated)
      this.run('INSERT OR REPLACE INTO mappings VALUES(?,?,?)', shop, plan.signature, JSON.stringify(plan.map))
      const { added, changed, repeated, period, date, cardsChanged } = plan
      if (plan.writes.length || cardsChanged || (plan.snapshot && !plan.existing)) {
        const info = { added, changed, repeated, period, date, cardsChanged, kind: plan.snapshot?.kind, count: plan.count }
        const row = this.run('INSERT INTO uploads(shop,filename,stamp,data) VALUES(?,?,?,?)',
          shop, plan.filename, Date.now(), JSON.stringify(info))
        if (plan.snapshot) this.run('INSERT INTO snapshots(upload,shop,fingerprint,data) VALUES(?,?,?,?)',
          row.lastInsertRowid, shop, plan.fingerprint, JSON.stringify(plan.snapshot))
        this.bump(shop)
        if (plan.snapshot) return row.lastInsertRowid
      }
      return plan.existing ?? plan.date
    })
  }
  measure(purpose, elapsed, usage = {}) {
    const details = usage.input_tokens_details ?? {}
    this.run(`INSERT INTO usage VALUES(?,1,?,?,?,?,?) ON CONFLICT(purpose) DO UPDATE SET
      calls=calls+1,ms=ms+excluded.ms,input=input+excluded.input,cached=cached+excluded.cached,
      output=output+excluded.output,writes=writes+excluded.writes`,
    purpose, Math.round(elapsed), usage.input_tokens ?? 0, details.cached_tokens ?? 0,
    usage.output_tokens ?? 0, details.cache_write_tokens ?? 0)
  }
}
