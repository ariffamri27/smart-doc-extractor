// Tukar beberapa muka surat pertama PDF jadi gambar JPEG (base64) di dalam browser.
// Digunakan untuk PDF hasil scan, supaya model vision boleh "nampak" muka surat tu.
// pdf.js dimuatkan hanya bila perlu, jadi tak lambatkan page utama.

const TARGET_WIDTH = 1600

export async function renderPdfPages(file, maxPages = 3) {
  const pdfjs = await import('pdfjs-dist')
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  const pdf = await task.promise
  const totalPages = pdf.numPages
  const count = Math.min(totalPages, maxPages)
  const pages = []

  for (let i = 1; i <= count; i++) {
    const page = await pdf.getPage(i)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(3, TARGET_WIDTH / base.width) })

    const canvas = document.createElement('canvas')
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(viewport.height)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff' // latar putih supaya PDF lutsinar tak jadi hitam
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas, canvasContext: ctx, viewport }).promise

    const dataUrl = canvas.toDataURL('image/jpeg', 0.85)
    pages.push({ mimeType: 'image/jpeg', data: dataUrl.split(',')[1] })
    page.cleanup?.()
  }

  await task.destroy?.()
  return { pages, totalPages }
}
