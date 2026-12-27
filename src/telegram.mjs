const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const tags = { bold: 'b', italic: 'i', code: 'code', blockquote: 'h3' }

// Обычные ответы и статусы остаются текстовыми. В сводке отделяем действия
// от показателей. В разметку попадают только теги, назначенные приложением.
export function reportHTML(text, entities) {
  let html = '', start = 0
  for (const e of entities) {
    const tag = tags[e.type]
    if (!tag || e.offset < start) return
    html += escape(text.slice(start, e.offset))
    start = e.offset + e.length
    html += '<' + tag + '>' + escape(text.slice(e.offset, start)) + '</' + tag + '>'
  }
  html += escape(text.slice(start))
  return html.split(/\n\n|(?=<h3>)|(?<=<\/h3>)/u).map(part => part.trim()).filter(Boolean)
    .map(part => part.startsWith('<h3>') ? part : '<p>' + part.replaceAll('\n', '<br>') + '</p>').join('')
}

// Если сервер Telegram не принимает расширенную разметку, отправляем тот же
// текст с цитатами. После сетевого тайм-аута повторной отправки нет.
export async function formatRecommendations(prev, method, payload, signal) {
  if ((method === 'sendMessage' || method === 'editMessageText') && payload.entities?.some(e => e.type === 'blockquote')) {
    const { text, entities, link_preview_options, ...options } = payload
    const html = reportHTML(text, entities)
    if (html) {
      const result = await prev(method === 'sendMessage' ? 'sendRichMessage' : method, {
        ...options, rich_message: { html, skip_entity_detection: true },
      }, signal)
      if (result.ok || ![400, 404].includes(result.error_code)) return result
    }
  }
  return prev(method, payload, signal)
}
