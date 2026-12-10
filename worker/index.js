// Backend: Cloudflare Worker
// - POST /api/extract : terima gambar/PDF, minta AI baca dan pulangkan data berstruktur
// - POST /api/chat    : jawab soalan user berdasarkan dokumen yang dah di-extract
//
// Provider AI (set AI_PROVIDER dalam wrangler.jsonc):
//   "auto"       -> cuba Gemini dulu, kalau gagal/sibuk tukar ke Workers AI (default)
//   "gemini"     -> Gemini sahaja (perlu GEMINI_API_KEY)
//   "workers-ai" -> Cloudflare Workers AI sahaja (tak perlu API key)

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const MAX_FILE_BYTES = 5 * 1024 * 1024 // 5 MB
const MAX_PAGES = 3 // muka surat PDF scan yang dihantar sebagai gambar
const MAX_TOTAL_BYTES = 8 * 1024 * 1024
const MIN_PDF_TEXT_CHARS = 80 // kurang dari ni = anggap PDF scan (tiada teks)
const MAX_PDF_TEXT_CHARS = 40000
const MAX_HISTORY = 12
const MAX_QUESTION_CHARS = 1000
const MAX_DOC_TEXT_CHARS = 60000

const EXTRACT_PROMPT = `You are a document understanding engine.
Read the attached document carefully (it may be a photo, scan or PDF, in any language, including Malay).

Return:
- documentType: short type label, e.g. "Receipt", "Invoice", "Letter", "Form", "ID card", "Certificate", "Bank statement", "Other".
- language: main language of the document.
- title: a short human-friendly title for this document.
- summary: 2-4 sentences explaining what the document is and its key points, in English.
- confidence: "high", "medium" or "low" depending on how readable the document is.
- fields: the most important key-value pairs for this type of document (e.g. for a receipt: merchant, date, total, tax, payment method; for a letter: sender, recipient, date, subject). Keep values exactly as written. 3 to 20 fields.
- tables: any tables or line items found, with headers and rows. Empty array if none.
- fullText: the full text of the document in natural reading order, preserving line breaks.

Never invent information that is not in the document. If something is unreadable, leave it out.`

// Untuk model yang tak support JSON schema (Workers AI), kita terangkan bentuk JSON dalam prompt
const JSON_SHAPE = `Respond with ONLY a valid JSON object (no markdown, no code fences) in exactly this shape:
{"documentType":"","language":"","title":"","summary":"","confidence":"high|medium|low","fields":[{"label":"","value":""}],"tables":[{"title":"","headers":[""],"rows":[[""]]}],"fullText":""}`

const EXTRACT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    documentType: { type: 'STRING' },
    language: { type: 'STRING' },
    title: { type: 'STRING' },
    summary: { type: 'STRING' },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
    fields: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { label: { type: 'STRING' }, value: { type: 'STRING' } },
        required: ['label', 'value'],
      },
    },
    tables: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          headers: { type: 'ARRAY', items: { type: 'STRING' } },
          rows: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } } },
        },
        required: ['headers', 'rows'],
      },
    },
    fullText: { type: 'STRING' },
  },
  required: ['documentType', 'title', 'summary', 'confidence', 'fields', 'tables', 'fullText'],
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (url.pathname.startsWith('/api/')) {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
      try {
        if (url.pathname === '/api/extract') return await handleExtract(request, env)
        if (url.pathname === '/api/chat') return await handleChat(request, env)
        return json({ error: 'Not found' }, 404)
      } catch (err) {
        if (!err.publicMessage) console.error(err)
        const status = err.status || 500
        const body = { error: err.publicMessage || 'Unexpected error. Please try again.' }
        if (err.code) body.code = err.code
        return json(body, status)
      }
    }

    // Selain /api/*, Cloudflare serve fail React (static assets) secara automatik.
    return env.ASSETS.fetch(request)
  },
}

// ---------- Endpoints ----------

async function handleExtract(request, env) {
  const input = validateExtractInput(await readJson(request))

  const { text, provider, pdfText } = await withProviders(env, {
    gemini: () => geminiExtract(env, input),
    workersAi: () => workersAiExtract(env, input),
  })

  const parsed = parseJsonLoose(text)
  if (!parsed) {
    throw publicError(502, 'The AI could not read this document properly. Try a clearer image.')
  }
  const doc = normaliseDoc(parsed)
  // Kalau PDF dibaca guna toMarkdown, guna teks asal sebagai fullText bila model tertinggal
  if (!doc.fullText && pdfText) doc.fullText = pdfText
  return json({ document: doc, provider })
}

// Terima sama ada:
//   { data, mimeType }                     -> satu gambar atau satu PDF
//   { pages: [{ data, mimeType }, ...] }   -> muka surat PDF scan yang dah ditukar jadi gambar di browser
function validateExtractInput(body) {
  if (Array.isArray(body.pages)) {
    const pages = body.pages.slice(0, MAX_PAGES)
    if (pages.length === 0) throw publicError(400, 'No pages were sent.')
    let total = 0
    for (const p of pages) {
      if (typeof p?.data !== 'string' || !IMAGE_TYPES.includes(p.mimeType)) {
        throw publicError(400, 'Invalid page format.')
      }
      total += Math.floor((p.data.length * 3) / 4)
    }
    if (total > MAX_TOTAL_BYTES) throw publicError(413, 'Pages are too large.')
    return { kind: 'images', images: pages }
  }

  const { data, mimeType } = body
  if (typeof data !== 'string' || !data) throw publicError(400, 'No file was sent.')
  if (!ALLOWED_TYPES.includes(mimeType)) {
    throw publicError(400, 'File type not supported. Use PNG, JPG, WEBP or PDF.')
  }
  if (Math.floor((data.length * 3) / 4) > MAX_FILE_BYTES) {
    throw publicError(413, 'File is too large. Maximum size is 5 MB.')
  }
  if (mimeType === 'application/pdf') return { kind: 'pdf', data }
  return { kind: 'images', images: [{ data, mimeType }] }
}

function pagesNote(input) {
  return input.kind === 'images' && input.images.length > 1
    ? `\n\nThe ${input.images.length} images are pages 1 to ${input.images.length} of the same document, in order. Treat them as one document.`
    : ''
}

async function handleChat(request, env) {
  const { document, messages } = await readJson(request)

  if (!document || typeof document !== 'object') throw publicError(400, 'No document was provided.')
  if (!Array.isArray(messages) || messages.length === 0) throw publicError(400, 'No question was provided.')

  const history = messages
    .slice(-MAX_HISTORY)
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_QUESTION_CHARS * 4) }))

  const last = history[history.length - 1]
  if (!last || last.role !== 'user') throw publicError(400, 'The last message must come from the user.')
  if (last.content.length > MAX_QUESTION_CHARS) {
    throw publicError(400, `Question is too long (maximum ${MAX_QUESTION_CHARS} characters).`)
  }

  const docForPrompt = {
    documentType: document.documentType,
    title: document.title,
    summary: document.summary,
    fields: document.fields,
    tables: document.tables,
    fullText: String(document.fullText || '').slice(0, MAX_DOC_TEXT_CHARS),
  }

  const system = `You are a helpful assistant that answers questions about ONE document the user uploaded.
Use only the document below. If the answer is not in the document, say so clearly; do not guess.
When you do calculations (totals, differences, dates), show the short working.
Reply in the same language the user writes in (Malay or English). Keep answers concise and use simple markdown (bold, lists) when helpful.

<document>
${JSON.stringify(docForPrompt)}
</document>`

  const { text, provider } = await withProviders(env, {
    gemini: () => geminiChat(env, system, history),
    workersAi: () => workersAiChat(env, system, history),
  })
  return json({ reply: text, provider })
}

// ---------- Pilih provider + fallback ----------

async function withProviders(env, { gemini, workersAi }) {
  const mode = (env.AI_PROVIDER || 'auto').toLowerCase()
  const hasGemini = Boolean(env.GEMINI_API_KEY)
  const hasWorkersAi = Boolean(env.AI)

  const order = []
  if ((mode === 'auto' || mode === 'gemini') && hasGemini) order.push(['gemini', gemini])
  if ((mode === 'auto' || mode === 'workers-ai') && hasWorkersAi) order.push(['workers-ai', workersAi])

  if (order.length === 0) {
    throw publicError(500, 'No AI provider is configured. Set GEMINI_API_KEY or the "ai" binding in wrangler.jsonc.')
  }

  let lastErr
  for (const [name, fn] of order) {
    try {
      const out = await fn()
      return typeof out === 'string' ? { text: out, provider: name } : { ...out, provider: name }
    } catch (err) {
      lastErr = err
      // Ralat sebab input user (fail rosak, disekat) -> jangan cuba provider lain
      if (err.noFallback) throw err
      console.warn(`Provider ${name} gagal, cuba seterusnya:`, err.publicMessage || err.message)
    }
  }
  throw lastErr
}

// ---------- Gemini ----------

function geminiExtract(env, input) {
  const fileParts =
    input.kind === 'pdf'
      ? [{ inline_data: { mime_type: 'application/pdf', data: input.data } }]
      : input.images.map((img) => ({ inline_data: { mime_type: img.mimeType, data: img.data } }))

  return callGemini(env, {
    contents: [{ role: 'user', parts: [...fileParts, { text: EXTRACT_PROMPT + pagesNote(input) }] }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: EXTRACT_SCHEMA,
    },
  })
}

function geminiChat(env, system, history) {
  return callGemini(env, {
    systemInstruction: { parts: [{ text: system }] },
    contents: history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    })),
    generationConfig: { temperature: 0.3 },
  })
}

async function callGemini(env, basePayload) {
  const model = env.GEMINI_MODEL || 'gemini-flash-latest'
  const thinkingLevel = env.GEMINI_THINKING_LEVEL // contoh: "low". Kosong = ikut default model.
  let payload = basePayload
  if (thinkingLevel) {
    payload = {
      ...basePayload,
      generationConfig: { ...basePayload.generationConfig, thinkingConfig: { thinkingLevel } },
    }
  }

  let lastStatus = 0
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(800)

    let res
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: JSON.stringify(payload),
        },
      )
    } catch (err) {
      console.error('Gemini fetch failed', err)
      lastStatus = 0
      continue
    }

    if (res.ok) {
      const data = await res.json()
      const candidate = data.candidates?.[0]
      const text = candidate?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || '').join('') || ''
      if (!text) {
        if (candidate?.finishReason === 'SAFETY' || data.promptFeedback?.blockReason) {
          throw publicError(400, 'This document or question was blocked by the AI safety filter.', true)
        }
        throw publicError(502, 'The AI returned an empty response. Please try again.')
      }
      return text
    }

    const detail = await res.text()
    console.error('Gemini error', model, res.status, detail.slice(0, 300))
    lastStatus = res.status

    // Model tak kenal thinkingLevel -> cuba sekali lagi tanpa setting tu
    if (res.status === 400 && payload !== basePayload && /thinking/i.test(detail)) {
      payload = basePayload
      continue
    }
    if (res.status === 503 || res.status === 500) continue
    break
  }

  if (lastStatus === 429) throw publicError(429, 'Gemini usage limit reached for now.')
  if (lastStatus === 400) throw publicError(400, 'Gemini could not process this file.')
  if (lastStatus === 404) throw publicError(500, `Gemini model "${model}" was not found. Check GEMINI_MODEL.`)
  if (lastStatus === 401 || lastStatus === 403) throw publicError(500, 'Invalid Gemini API key.')
  if (lastStatus === 0) throw publicError(502, 'Could not reach Gemini.')
  throw publicError(503, 'Gemini is busy right now. Please try again in a minute.')
}

// ---------- Cloudflare Workers AI ----------

function workersAiModel(env) {
  return env.WORKERS_AI_MODEL || '@cf/qwen/qwen3.8-27b'
}

async function workersAiExtract(env, input) {
  if (input.kind === 'pdf') return workersAiExtractPdf(env, input.data)

  return runWorkersAi(env, {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: `${EXTRACT_PROMPT}${pagesNote(input)}\n\n${JSON_SHAPE}` },
          ...input.images.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.data}` },
          })),
        ],
      },
    ],
    temperature: 0.1,
    max_completion_tokens: 4096,
    reasoning_effort: 'low',
  })
}

// PDF digital: keluarkan teks guna toMarkdown (percuma), kemudian minta model susun jadi JSON.
// PDF scan (tiada teks): beritahu browser supaya hantar muka surat sebagai gambar.
async function workersAiExtractPdf(env, data) {
  let markdown = ''
  try {
    let res = await env.AI.toMarkdown({
      name: 'document.pdf',
      blob: new Blob([base64ToBytes(data)], { type: 'application/pdf' }),
    })
    if (Array.isArray(res)) res = res[0]
    if (res && res.format !== 'error') markdown = String(res.data || '')
    else if (res?.error) console.warn('toMarkdown error:', res.error)
  } catch (err) {
    console.warn('toMarkdown failed:', err?.message || err)
  }

  const meaningful = markdown.replace(/[#*_`>|\-\s]/g, '').length
  if (meaningful < MIN_PDF_TEXT_CHARS) {
    throw publicError(
      422,
      'This PDF looks scanned. Its pages will be read as images.',
      true,
      'PDF_NEEDS_IMAGES',
    )
  }

  const text = markdown.slice(0, MAX_PDF_TEXT_CHARS)
  const out = await runWorkersAi(env, {
    messages: [
      {
        role: 'user',
        content: `${EXTRACT_PROMPT}

The document is a PDF that was converted to Markdown text below. Table layout may be partly lost; rebuild tables where you can.
<document>
${text}
</document>

${JSON_SHAPE}`,
      },
    ],
    temperature: 0.1,
    max_completion_tokens: 4096,
    reasoning_effort: 'low',
  })
  return { text: out, pdfText: text }
}

function workersAiChat(env, system, history) {
  return runWorkersAi(env, {
    messages: [{ role: 'system', content: system }, ...history],
    temperature: 0.3,
    max_completion_tokens: 1024,
    reasoning_effort: 'low',
  })
}

async function runWorkersAi(env, input) {
  const model = workersAiModel(env)
  let result
  try {
    result = await env.AI.run(model, input)
  } catch (err) {
    const msg = String(err?.message || err)
    console.error('Workers AI error', model, msg.slice(0, 300))
    if (/neuron|limit|quota|429|capacity/i.test(msg)) {
      throw publicError(429, 'The free AI quota for today has been used up. Please try again tomorrow.')
    }
    throw publicError(502, 'The AI service is having problems. Please try again.')
  }

  // Model baru pulangkan format OpenAI (choices), model lama pulangkan { response }
  let text = result?.choices?.[0]?.message?.content ?? result?.response ?? ''
  if (Array.isArray(text)) text = text.map((p) => p.text || '').join('')
  text = String(text)
    .replace(/<think>[\s\S]*?<\/think>/g, '') // buang "fikiran" model kalau ada
    .trim()
  if (!text) throw publicError(502, 'The AI returned an empty response. Please try again.')
  return text
}

// ---------- Helpers ----------

// Baca JSON walaupun model bungkus dengan ```json ... ``` atau tambah ayat lain
function parseJsonLoose(text) {
  try {
    return JSON.parse(text)
  } catch {
    // teruskan
  }
  const cleaned = text.replace(/```(?:json)?/gi, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    return JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    return null
  }
}

// Pastikan bentuk data sentiasa sama untuk frontend, walaupun model tertinggal sesuatu
function normaliseDoc(d) {
  const str = (v) => (v == null ? '' : String(v))
  const confidence = ['high', 'medium', 'low'].includes(d.confidence) ? d.confidence : 'medium'
  return {
    documentType: str(d.documentType) || 'Other',
    language: str(d.language),
    title: str(d.title) || 'Untitled document',
    summary: str(d.summary),
    confidence,
    fields: Array.isArray(d.fields)
      ? d.fields.filter((f) => f && f.label).map((f) => ({ label: str(f.label), value: str(f.value) }))
      : [],
    tables: Array.isArray(d.tables)
      ? d.tables
          .filter((t) => t && Array.isArray(t.rows))
          .map((t) => ({
            title: str(t.title),
            headers: Array.isArray(t.headers) ? t.headers.map(str) : [],
            rows: t.rows.map((r) => (Array.isArray(r) ? r.map(str) : [str(r)])),
          }))
      : [],
    fullText: str(d.fullText),
  }
}

async function readJson(request) {
  try {
    return await request.json()
  } catch {
    throw publicError(400, 'Invalid request.')
  }
}

function publicError(status, message, noFallback = false, code) {
  const err = new Error(message)
  err.status = status
  err.publicMessage = message
  if (code) err.code = code
  err.noFallback = noFallback || status === 413 || (status === 400 && /not supported|too large|too long|No file|No document|No question|No pages|Invalid|must come from/i.test(message))
  return err
}

function base64ToBytes(b64) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}