import fs from 'node:fs/promises'
import path from 'node:path'

export const rasterFormats = new Set(['jpeg', 'png', 'gif', 'webp', 'tiff', 'heif', 'avif'])

const mimeTypes: Record<string, string> = {
  '.apng': 'image/apng',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.jxl': 'image/jxl',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp',
}

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const jpegSignature = Buffer.from([0xff, 0xd8, 0xff])

export function readerImageContentType(file: string, signature: Buffer) {
  const type = signature.toString('latin1')
  if (signature.subarray(0, jpegSignature.length).equals(jpegSignature)) return 'image/jpeg'
  if (signature.subarray(0, pngSignature.length).equals(pngSignature)) {
    return path.extname(file).toLowerCase() === '.apng' ? 'image/apng' : 'image/png'
  }
  if (/^GIF8[79]a/.test(type)) return 'image/gif'
  if (type.startsWith('RIFF') && type.slice(8, 12) === 'WEBP') return 'image/webp'
  if (type.startsWith('%PDF-')) return 'application/pdf'
  return mimeTypes[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

// An APNG's animation control chunk precedes the first image data chunk.
export async function isAnimatedPng(file: string, size: number) {
  const handle = await fs.open(file, 'r')
  try {
    const header = Buffer.alloc(8)
    let position = 8
    for (let chunk = 0; chunk < 64 && position + header.length <= size; chunk++) {
      const { bytesRead } = await handle.read(header, 0, header.length, position)
      if (bytesRead !== header.length) break
      const type = header.toString('ascii', 4)
      if (type === 'acTL') return true
      if (type === 'IDAT') return false
      position += 12 + header.readUInt32BE(0)
    }
    return true
  } finally {
    await handle.close()
  }
}
