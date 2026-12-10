const MAX_DIMENSION = 2000
const MAX_BYTES = 5 * 1024 * 1024

export const ACCEPTED = 'image/png,image/jpeg,image/webp,application/pdf'

// Tukar fail jadi base64. Gambar besar (contoh dari kamera phone) dikecilkan dulu
// supaya cepat dihantar dan tak melebihi had 5 MB.
export async function prepareFile(file) {
  if (file.type === 'application/pdf') {
    if (file.size > MAX_BYTES) throw new Error('PDF terlalu besar. Maksimum 5 MB.')
    return {
      name: file.name,
      mimeType: file.type,
      data: await toBase64(file),
      previewUrl: URL.createObjectURL(file),
      isPdf: true,
    }
  }

  if (!file.type.startsWith('image/')) {
    throw new Error('Jenis fail tidak disokong. Guna PNG, JPG, WEBP atau PDF.')
  }

  const blob = await shrinkImage(file)
  if (blob.size > MAX_BYTES) throw new Error('Gambar terlalu besar walaupun selepas dikecilkan.')
  return {
    name: file.name,
    mimeType: blob.type,
    data: await toBase64(blob),
    previewUrl: URL.createObjectURL(blob),
    isPdf: false,
  }
}

async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height))
  if (scale === 1 && file.size <= MAX_BYTES && file.type !== 'image/webp') {
    bitmap.close?.()
    return file
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close?.()
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Gagal proses gambar.'))), 'image/jpeg', 0.88),
  )
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('Gagal baca fail.'))
    reader.readAsDataURL(blob)
  })
}
