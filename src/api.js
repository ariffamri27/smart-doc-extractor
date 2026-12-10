import { renderPdfPages } from './pdfPages'

class ApiError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  let data = {}
  try {
    data = await res.json()
  } catch {
    // respons bukan JSON
  }
  if (!res.ok) throw new ApiError(data.error || `Error ${res.status}`, data.code)
  return data
}

// onStatus(text) dipanggil untuk tunjuk progres kepada user
export async function extractDocument(file, onStatus = () => {}) {
  try {
    return await post('/api/extract', { data: file.data, mimeType: file.mimeType })
  } catch (err) {
    // Server kata PDF ni hasil scan -> tukar muka surat jadi gambar dan cuba semula
    if (err.code === 'PDF_NEEDS_IMAGES' && file.isPdf && file.raw) {
      onStatus('Scanned PDF detected. Converting pages to images…')
      const { pages, totalPages } = await renderPdfPages(file.raw, 3)
      onStatus(
        totalPages > pages.length
          ? `Reading the first ${pages.length} of ${totalPages} pages…`
          : `Reading ${pages.length} page${pages.length > 1 ? 's' : ''}…`,
      )
      return post('/api/extract', { pages })
    }
    throw err
  }
}

export const askDocument = (document, messages) =>
  post('/api/chat', { document, messages }).then((r) => r.reply)