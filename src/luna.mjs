import OpenAI from 'openai'
import { zodTextFormat } from 'openai/helpers/zod'
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { digest } from './db.mjs'
import { needs, fields, isAttribute, compatible, columnType } from './csv.mjs'

const prompts = Object.fromEntries(['summary', 'columns'].map(key =>
  [key, readFileSync(new URL('../prompts/luna-' + key + '.md', import.meta.url), 'utf8')]))
const formats = {
  columns: zodTextFormat(z.object({ pairs: z.array(z.object({
    field: z.enum(fields), index: z.number().int(),
  })) }), 'columns'),
  summary: zodTextFormat(z.object({ choices: z.array(z.object({
    id: z.number().int(), signals: z.array(z.string()), action: z.string(),
  })) }), 'summary'),
}
export const model = 'gpt-6-luna'
export function secret(key) {
  const env = process.env.BOT_ENV_FILE
  if (env) return parseEnv(readFileSync(env, 'utf8'))[key]?.trim()
  const file = process.env[key + '_FILE']
  return file ? readFileSync(file, 'utf8').trim() : process.env[key]?.trim()
}

export function createLuna(db, client) {
  if (client === undefined) {
    const apiKey = secret('OPENAI_API_KEY')
    client = apiKey ? new OpenAI({ apiKey, maxRetries: 0, timeout: 42000 }) : null
  }
  async function send(purpose, body, options) {
    if (!client) throw new Error('Luna unavailable')
    const start = performance.now()
    const result = await client.responses.parse(body, options)
    db.measure(purpose, performance.now() - start, result.usage)
    return result
  }
  async function structured(purpose, input, signal) {
    const result = await send(purpose, {
      model, instructions: prompts[purpose], input: JSON.stringify(input), store: false,
      reasoning: { effort: 'low' }, max_output_tokens: 1800, text: { format: formats[purpose] },
    }, { signal })
    signal.throwIfAborted()
    if (result.status !== 'completed' || !result.output_parsed) throw new Error('No valid structured answer')
    return result.output_parsed
  }
  async function suggest(sheet, signal) {
    const missing = needs(sheet), used = Object.values(sheet.map)
    if (!client || !missing.length) return
    const columns = sheet.headers.map((name, index) => ({ index, name }))
      .filter(c => !used.includes(c.index) && !sheet.guesses[c.index] && !isAttribute(c.name))
      .map(c => ({ ...c, type: columnType(sheet, c.index) }))
    if (!columns.length) return
    try {
      const { pairs } = await structured('columns', { columns, missing }, signal)
      for (const { field, index } of pairs) {
        if (!missing.includes(field) || !columns.some(c => c.index === index)
          || !compatible(sheet, index, field) || pairs.filter(p => p.index === index || p.field === field).length !== 1) continue
        sheet.map[field] = index
        sheet.suggested.add(field)
      }
    } catch { signal.throwIfAborted() } // Нераспознанные поля останутся характеристиками товара.
  }
  async function choose(a, signal, beforeRequest) {
    if (!a.alerts.length) return { choices: {}, source: 'rules' }
    if (!client) return { choices: {}, source: 'offline' }
    const items = a.alerts.slice(0, 15)
    const input = items.map((item, i) => ({
      id: i + 1, signals: item.flags, facts: item.facts, allowed: item.allowed,
    }))
    const key = digest(JSON.stringify([model, 'rules-1', prompts.summary, a.day, a.revision,
      a.limits, items.map(i => i.sku), input]))
    const cached = db.cached(a.shop, key)
    if (cached) return { choices: cached, source: 'cache' }
    if (beforeRequest) await beforeRequest()
    try {
      const { choices } = await structured('summary', input, signal)
      if (choices.length !== items.length) throw new Error('Count mismatch')
      const resolved = Object.fromEntries(items.map((item, i) => {
        const match = choices.find(x => x.id === i + 1)
        if (!match || !item.allowed.includes(match.action) ||
          JSON.stringify([...match.signals].sort()) !== JSON.stringify([...item.flags].sort())) {
          throw new Error('Unverified recommendation')
        }
        return [item.sku, match.action]
      }))
      if (db.state(a.shop).revision === a.revision) db.cache(a.shop, key, resolved)
      return { choices: resolved, source: 'luna' }
    } catch {
      signal.throwIfAborted()
      return { choices: {}, source: 'offline' }
    }
  }
  return { suggest, choose, available: Boolean(client),
    chat: client ? { responses: { parse: (body, options) => send('chat', body, options) } } : null }
}
