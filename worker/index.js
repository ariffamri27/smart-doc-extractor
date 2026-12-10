// Backend: Cloudflare Worker
// - POST /api/extract : terima gambar/PDF, minta AI baca dan pulangkan data berstruktur
// - POST /api/chat    : jawab soalan user berdasarkan dokumen yang dah di-extract
//
// Provider AI (set AI_PROVIDER dalam wrangler.jsonc):
//   "auto"       -> cuba Gemini dulu, kalau gagal/sibuk tukar ke Workers AI (default)
//   "gemini"     -> Gemini sahaja (perlu GEMINI_API_KEY)
//   "workers-ai" -> Cloudflare Workers AI sahaja (tak perlu API key)

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
const MAX_FILE_BYTES = 5 * 1024 * 1024 // 5 MB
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
        return json({ error: err.publicMessage || 'Ralat tidak dijangka. Cuba lagi.' }, status)
      }
    }

    // Selain /api/*, Cloudflare serve fail React (static assets) secara automatik.
    return env.ASSETS.fetch(request)
  },
}

// ---------- Endpoints ----------

async function handleExtract(request, env) {
  const { data, mimeType } = await readJson(request)

  if (typeof data !== 'string' || !data) throw publicError(400, 'Tiada fail dihantar.')
  if (!ALLOWED_TYPES.includes(mimeType)) {
    throw publicError(400, 'Jenis fail tidak disokong. Guna PNG, JPG, WEBP atau PDF.')
  }
  if (Math.floor((data.length * 3) / 4) > MAX_FILE_BYTES) {
    throw publicError(413, 'Fail terlalu besar. Maksimum 5 MB.')
  }

  const { text, provider } = await withProviders(env, {
    gemini: () => geminiExtract(env, data, mimeType),
    workersAi: () => {
      if (mimeType === 'application/pdf') {
        throw publicError(400, 'AI sandaran tak support PDF. Cuba upload gambar (PNG/JPG).')
      }
      return workersAiExtract(env, data, mimeType)
    },
  })

  const parsed = parseJsonLoose(text)
  if (!parsed) {
    throw publicError(502, 'AI tak dapat baca dokumen ni dengan betul. Cuba gambar yang lebih jelas.')
  }
  return json({ document: normaliseDoc(parsed), provider })
}

async function handleChat(request, env) {
  const { document, messages } = await readJson(request)

  if (!document || typeof document !== 'object') throw publicError(400, 'Tiada dokumen.')
  if (!Array.isArray(messages) || messages.length === 0) throw publicError(400, 'Tiada soalan.')

  const history = messages
    .slice(-MAX_HISTORY)
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_QUESTION_CHARS * 4) }))

  const last = history[history.length - 1]
  if (!last || last.role !== 'user') throw publicError(400, 'Mesej terakhir mesti dari user.')
  if (last.content.length > MAX_QUESTION_CHARS) {
    throw publicError(400, `Soalan terlalu panjang (maksimum ${MAX_QUESTION_CHARS} aksara).`)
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
    throw publicError(500, 'Tiada provider AI dikonfigurasi. Set GEMINI_API_KEY atau binding "ai" dalam wrangler.jsonc.')
  }

  let lastErr
  for (const [name, fn] of order) {
    try {
      return { text: await fn(), provider: name }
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

function geminiExtract(env, data, mimeType) {
  return callGemini(env, {
    contents: [
      {
        role: 'user',
        parts: [{ inline_data: { mime_type: mimeType, data } }, { text: EXTRACT_PROMPT }],
      },
    ],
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
          throw publicError(400, 'Dokumen atau soalan ini disekat oleh penapis keselamatan AI.', true)
        }
        throw publicError(502, 'AI tak pulangkan jawapan. Cuba lagi.')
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

  if (lastStatus === 429) throw publicError(429, 'Had penggunaan Gemini dah penuh buat masa ni.')
  if (lastStatus === 400) throw publicError(400, 'Gemini tak dapat proses fail ni.')
  if (lastStatus === 404) throw publicError(500, `Model Gemini "${model}" tidak dijumpai. Semak GEMINI_MODEL.`)
  if (lastStatus === 401 || lastStatus === 403) throw publicError(500, 'API key Gemini tidak sah.')
  if (lastStatus === 0) throw publicError(502, 'Tak dapat hubungi Gemini.')
  throw publicError(503, 'Gemini tengah sibuk sekarang. Cuba lagi dalam seminit.')
}

// ---------- Cloudflare Workers AI ----------

function workersAiModel(env) {
  return env.WORKERS_AI_MODEL || '@cf/qwen/qwen3.8-27b'
}

async function workersAiExtract(env, data, mimeType) {
  return runWorkersAi(env, {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: `${EXTRACT_PROMPT}\n\n${JSON_SHAPE}` },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${data}` } },
        ],
      },
    ],
    temperature: 0.1,
    max_completion_tokens: 4096,
    reasoning_effort: 'low',
  })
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
      throw publicError(429, 'Kuota AI percuma untuk hari ini dah habis. Cuba lagi esok.')
    }
    throw publicError(502, 'Servis AI sedang bermasalah. Cuba lagi.')
  }

  // Model baru pulangkan format OpenAI (choices), model lama pulangkan { response }
  let text = result?.choices?.[0]?.message?.content ?? result?.response ?? ''
  if (Array.isArray(text)) text = text.map((p) => p.text || '').join('')
  text = String(text)
    .replace(/<think>[\s\S]*?<\/think>/g, '') // buang "fikiran" model kalau ada
    .trim()
  if (!text) throw publicError(502, 'AI tak pulangkan jawapan. Cuba lagi.')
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
    throw publicError(400, 'Request tidak sah.')
  }
}

function publicError(status, message, noFallback = false) {
  const err = new Error(message)
  err.status = status
  err.publicMessage = message
  err.noFallback = noFallback || (status === 400 && /tidak disokong|terlalu|Tiada|tidak sah|PDF/.test(message))
  return err
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}