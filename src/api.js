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
  if (!res.ok) throw new Error(data.error || `Ralat ${res.status}`)
  return data
}

export const extractDocument = (file) =>
  post('/api/extract', { data: file.data, mimeType: file.mimeType }).then((r) => r.document)

export const askDocument = (document, messages) =>
  post('/api/chat', { document, messages }).then((r) => r.reply)
