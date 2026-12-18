import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Mutex, Semaphore } from 'async-mutex'
import { get_config, normalizeCoverCompressionConfig, path_poster, posterBucket, type CoverCompressionConfig } from '#utils/index'
import { sharp } from '#utils/sharp'
import { isAnimatedPng, rasterFormats, readerImageContentType } from '#services/image_formats'

const cacheKinds = ['manga', 'chapter', 'meta'] as const
export type CoverKind = (typeof cacheKinds)[number]
type CoverSpec = { maxWidth: number; maxHeight: number; quality: number }

export const coverPresets = {
  high: { maxWidth: 600, maxHeight: 900, quality: 85 },
  balanced: { maxWidth: 480, maxHeight: 720, quality: 75 },
  compact: { maxWidth: 360, maxHeight: 540, quality: 65 },
} satisfies Record<string, CoverSpec>

export function coverSpec(config: CoverCompressionConfig): CoverSpec | undefined {
  if (!config.enabled || config.profile === 'original') return undefined
  if (config.profile === 'custom') {
    const { maxWidth, maxHeight, quality } = config
    return { maxWidth, maxHeight, quality }
  }
  return coverPresets[config.profile]
}

export function coverSettingsVersion(config: CoverCompressionConfig) {
  const spec = coverSpec(config)
  return JSON.stringify([spec ? config.profile : 'original', spec, config.cacheEpoch])
}

const encoders = new Semaphore(2)
const publication = new Mutex()
const latestById = new Map<string, symbol>()
const pending = new Map<string, Promise<CoverResult>>()
const copyPending = new Map<string, Promise<void>>()
let cacheGeneration = 0
let clearing = false
let cleanup: Promise<void> | undefined
let nextCleanup = 0
const maxFiles = 100_000

export const coverCacheDirectory = () => path.join(path.dirname(path_poster()), 'poster-cache')

export function coverCacheFile(
  kind: CoverKind, id: number, version: string, original = kind === 'meta',
  directory = coverCacheDirectory(), sourceVersion?: string
) {
  const versionHash = createHash('sha256').update(version).digest('hex')
  const key = sourceVersion === undefined ? versionHash.slice(0, 24)
    : sourceVersionHash(sourceVersion) + versionHash.slice(0, 12)
  return path.join(directory, kind, posterBucket(id), `${id}-${key}.${original ? 'original' : 'webp'}`)
}

const sourceVersionHash = (version: string) => createHash('sha256').update(version).digest('hex').slice(0, 12)

export class CoverTooLargeError extends Error {
  constructor(readonly size: number, readonly maxBytes: number) {
    super('封面图片过大')
  }
}

export function checkCoverSize(size: number, maxBytes: number) {
  if (maxBytes > 0 && size > maxBytes) throw new CoverTooLargeError(size, maxBytes)
}

async function openFile(file: string, maxBytes = 0) {
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size === 0) throw Object.assign(new Error('图片不可读'), { code: 'ENOENT' })
    checkCoverSize(stat.size, maxBytes)
    return { handle, stat }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function openCoverFile(file: string, maxBytes = 0) {
  const { handle, stat } = await openFile(file, maxBytes)
  return Object.assign(handle.createReadStream({ start: 0, end: stat.size - 1 }), { size: stat.size })
}

export async function openCachedCover(file: string, maxBytes = 0) {
  try {
    const { handle, stat } = await openFile(file, maxBytes)
    if (Date.now() - stat.mtimeMs > 15 * 60_000) {
      const now = new Date()
      await handle.utimes(now, now).catch(() => {})
    }
    return Object.assign(handle.createReadStream({ start: 0, end: stat.size - 1 }), { size: stat.size })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  }
}

async function atomicWrite(file: string, write: (target: string) => Promise<unknown>, accept = () => true) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await write(temporary)
    if (!accept()) return false
    await fs.rename(temporary, file)
    return true
  } finally {
    await fs.unlink(temporary).catch(() => {})
  }
}

async function encodeCover(source: string | Buffer, bytes: number, spec: CoverSpec, sourceFile: string) {
  const image = sharp(source, { limitInputPixels: 40_000_000 })
  try {
    const metadata = await image.metadata()
    if (!metadata.format || !rasterFormats.has(metadata.format) || (metadata.pages ?? 1) > 1) return null
    if (metadata.format === 'png' && await isAnimatedPng(sourceFile, bytes)) return null

    const result = await image.rotate()
      .resize(spec.maxWidth, spec.maxHeight, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: spec.quality })
      .toBuffer({ resolveWithObject: true })
    return result.data.length < bytes ? result : null
  } catch {
    return null
  } finally {
    image.destroy()
  }
}

export interface CoverRequest {
  kind: Exclude<CoverKind, 'meta'>
  id: number
  version: string
  cloud: boolean
  config: CoverCompressionConfig
  getSource: () => Promise<string>
  isCurrent?: () => boolean
  strict?: boolean
  directory?: string
}

type CoverResult = { file: string; original: boolean; replaced?: boolean; stale?: boolean } | { bytes: Buffer }

const cacheFilename = /^\d+-[a-f0-9]{24}\.(webp|original)$/
const missingEntries = async (directory: string) => fs.readdir(directory, { withFileTypes: true }).catch(error => {
  if (error.code === 'ENOENT') return []
  throw error
})

async function removeOldVersions(target: string, id: number, keep?: string) {
  const folder = path.dirname(target)
  const entries = await missingEntries(folder)
  let removed = false
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(`${id}-`) || !cacheFilename.test(entry.name)) continue
    const file = path.join(folder, entry.name)
    if (file !== keep && await removeFile(file)) removed = true
  }
  return removed
}

const removeFile = async (file: string) => fs.unlink(file).then(() => true, (error) => {
  // Windows readers can briefly hold the previous version open.
  if (['ENOENT', 'EPERM', 'EBUSY'].includes(error.code)) return false
  throw error
})

async function exists(file: string) {
  return fs.stat(file).then(stat => stat.isFile() && stat.size > 0, error => {
    if (error.code === 'ENOENT') return false
    throw error
  })
}

export async function resolveCoverImage(request: CoverRequest): Promise<CoverResult> {
  const { kind, id, config, cloud, getSource, directory = coverCacheDirectory() } = request
  const spec = coverSpec(config)
  const version = JSON.stringify([request.version, coverSettingsVersion(config)])
  const webp = coverCacheFile(kind, id, version, false, directory, request.version)
  const original = coverCacheFile(kind, id, version, true, directory, request.version)
  const useCache = config.cacheEnabled === 1 && !clearing
  const slot = path.join(path.dirname(webp), String(id))
  const ticket = Symbol()
  const generation = cacheGeneration
  const canPublish = () => !clearing && generation === cacheGeneration &&
    latestById.get(slot) === ticket && (request.isCurrent?.() ?? true)

  async function publish(file: string, source: string, output?: Buffer) {
    return publication.runExclusive(async () => {
      if (!canPublish()) return false
      const written = await atomicWrite(file, target => output
        ? fs.writeFile(target, output) : fs.copyFile(source, target), canPublish)
      if (!written) return false
      await removeOldVersions(file, id, file)
      return true
    })
  }

  async function generate(): Promise<CoverResult> {
    let source: string
    let stat: Awaited<ReturnType<typeof fs.stat>>
    try {
      source = await getSource()
      stat = await fs.stat(source)
    } catch (error) {
      if (!request.strict && useCache && cloud) {
        // A transient cloud failure can reuse an older encoding of the same source.
        const prefix = `${id}-${sourceVersionHash(request.version)}`
        for (const entry of await missingEntries(path.dirname(webp))) {
          if (!entry.isFile() || !entry.name.startsWith(prefix) || !cacheFilename.test(entry.name)) continue
          const isOriginal = entry.name.endsWith('.original')
          if (spec || isOriginal) return { file: path.join(path.dirname(webp), entry.name), original: isOriginal, stale: true }
        }
      }
      throw error
    }
    if (!stat.isFile() || !stat.size) throw Object.assign(new Error('图片不可读'), { code: 'ENOENT' })
    const output = spec ? (await encodeCover(source, stat.size, spec, source))?.data : undefined
    try {
      if (useCache && output && await publish(webp, source, output)) {
        return { file: webp, original: false, replaced: true }
      }
      if (useCache && cloud && !output && stat.size <= config.cacheMaxMB * 1024 * 1024 && await publish(original, source)) {
        return { file: original, original: true, replaced: true }
      }
      if (!output && !cloud) {
        const removed = await publication.runExclusive(() => canPublish() ? removeOldVersions(webp, id) : false)
        return { file: source, original: true, replaced: removed }
      }
    } catch (error) {
      if (request.strict) throw error
    }
    return output ? { bytes: output } : { file: source, original: true }
  }

  if (useCache) {
    const hit = spec && await exists(webp) ? { file: webp, original: false }
      : cloud && await exists(original) ? { file: original, original: true } : null
    if (hit) {
      scheduleCleanup(config.cacheMaxMB * 1024 * 1024, directory)
      return hit
    }
  }
  if (!spec && !cloud && !request.strict) {
    return { file: await getSource(), original: true }
  }

  const jobKey = `${webp}:${useCache}:${generation}`
  const current = pending.get(jobKey)
  if (current) return current

  latestById.set(slot, ticket)
  const job = encoders.runExclusive(generate).finally(() => {
    pending.delete(jobKey)
    if (latestById.get(slot) === ticket) latestById.delete(slot)
  })
  pending.set(jobKey, job)
  const result = await job
  if (useCache && ('file' in result) && (result.file === original || result.file === webp)) {
    scheduleCleanup(config.cacheMaxMB * 1024 * 1024, directory)
  }
  return result
}

export async function openCoverImage(result: CoverResult, sourceHint = '', maxBytes = 0) {
  if ('bytes' in result) {
    checkCoverSize(result.bytes.length, maxBytes)
    return { body: result.bytes, mime: 'image/webp' }
  }
  if (!result.original) return { body: await openCoverFile(result.file, maxBytes), mime: 'image/webp', stale: result.stale }

  const { handle, stat } = await openFile(result.file, maxBytes)
  const signature = Buffer.alloc(16)
  try {
    await handle.read(signature, 0, signature.length, 0)
  } catch (error) {
    await handle.close()
    throw error
  }
  return {
    body: Object.assign(handle.createReadStream({ start: 0, end: stat.size - 1 }), { size: stat.size }),
    mime: readerImageContentType(sourceHint || result.file, signature),
    stale: result.stale,
  }
}

async function legacyCache(file: string, getSource: () => Promise<string>, toWebp: boolean, maxBytes = 0) {
  let job = copyPending.get(file)
  if (!job) {
    const generation = cacheGeneration
    job = encoders.runExclusive(async () => {
      if (await exists(file)) return
      const source = await getSource()
      const image = toWebp ? sharp(source, { limitInputPixels: 40_000_000 }) : null
      try {
        const output = image ? await image.rotate().resize(600, 900, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 85 }).toBuffer() : null
        await publication.runExclusive(async () => {
          if (clearing || generation !== cacheGeneration) throw Object.assign(new Error('缓存正在清空'), { code: 'ENOENT' })
          await atomicWrite(file, target => output ? fs.writeFile(target, output) : fs.copyFile(source, target))
        })
      } finally {
        image?.destroy()
      }
    }).finally(() => copyPending.delete(file))
    copyPending.set(file, job)
  }
  await job
  const stream = await openCoverFile(file, maxBytes)
  // Production metadata uses the same disk budget; legacy consumers can use arbitrary paths.
  if (file.startsWith(coverCacheDirectory() + path.sep)) {
    scheduleCleanup(normalizeCoverCompressionConfig(get_config().coverCompress).cacheMaxMB * 1024 * 1024)
  }
  return stream
}

export const cacheCover = (file: string, getSource: () => Promise<string>) => legacyCache(file, getSource, true)
export const cacheMetaImage = (file: string, getSource: () => Promise<string>, maxBytes = 0) =>
  legacyCache(file, getSource, false, maxBytes)

async function listCacheFiles(directory: string) {
  const files: string[] = []
  for (const kind of cacheKinds) {
    const root = path.join(directory, kind)
    for (const bucket of await missingEntries(root)) {
      if (!bucket.isDirectory() || !/^\d+$/.test(bucket.name)) continue
      const folder = path.join(root, bucket.name)
      for (const entry of await missingEntries(folder)) {
        if (entry.isFile() && cacheFilename.test(entry.name)) files.push(path.join(folder, entry.name))
      }
    }
  }
  return files
}

let currentBudget = 0
let cleanupTimer: ReturnType<typeof setTimeout> | undefined
function scheduleCleanup(budget: number, directory = coverCacheDirectory()) {
  if (directory !== coverCacheDirectory()) return
  if (budget !== currentBudget) nextCleanup = 0
  currentBudget = budget
  if (cleanup || clearing) return
  const delay = nextCleanup - Date.now()
  if (delay > 0) {
    if (!cleanupTimer) {
      cleanupTimer = setTimeout(() => {
        cleanupTimer = undefined
        scheduleCleanup(currentBudget)
      }, delay)
      cleanupTimer.unref()
    }
    return
  }
  nextCleanup = Date.now() + 5 * 60_000
  cleanup = trimCache(budget).catch(error => console.warn('封面缓存清理失败', error)).finally(() => {
    cleanup = undefined
    if (budget !== currentBudget) scheduleCleanup(currentBudget)
  })
}

export async function trimCache(budget: number, directory = coverCacheDirectory(), limit = maxFiles) {
  const files: Array<{ file: string; size: number; modified: number }> = []
  let bytes = 0
  for (const file of await listCacheFiles(directory)) {
    const stat = await fs.stat(file).catch(() => null)
    if (!stat) continue
    bytes += stat.size
    files.push({ file, size: stat.size, modified: stat.mtimeMs })
  }
  let count = files.length
  if (bytes <= budget && count <= limit) return

  files.sort((left, right) => left.modified - right.modified)
  for (const item of files) {
    if (bytes <= budget && count <= limit) break
    const removed = await publication.runExclusive(async () => {
      const stat = await fs.stat(item.file).catch(() => null)
      return stat?.mtimeMs === item.modified && await removeFile(item.file)
    })
    if (removed) {
      bytes -= item.size
      count--
    }
  }
}

export async function clearCoverCache(
  onTotal: (total: number) => void,
  onResult: (result: 'replaced' | 'skipped' | 'failed') => void,
  directory = coverCacheDirectory()
) {
  clearing = true
  cacheGeneration++
  try {
    await publication.runExclusive(async () => {
      const files = await listCacheFiles(directory)
      onTotal(files.length)
      for (const file of files) {
        try {
          onResult(await removeFile(file) ? 'replaced' : 'skipped')
        } catch {
          onResult('failed')
        }
      }
    })
  } finally {
    clearing = false
  }
}

const maxPreviewBytes = 16 * 1024 * 1024
const previewEncoders = new Semaphore(1)

export async function getPreviewSourceSize(file: string) {
  const stat = await fs.stat(file)
  if (!stat.isFile() || stat.size === 0 || stat.size > maxPreviewBytes) return null
  return stat.size
}

export async function isPreviewableCover(file: string) {
  if (!await getPreviewSourceSize(file)) return false
  const image = sharp(file, { limitInputPixels: 40_000_000 })
  try {
    const { width, height, format } = await image.metadata()
    return Boolean(width && height && width * height <= 40_000_000 && format && rasterFormats.has(format))
  } finally {
    image.destroy()
  }
}

export async function previewCover(file: string, spec?: CoverSpec) {
  return previewEncoders.runExclusive(async () => {
    const initialSize = await getPreviewSourceSize(file)
    if (!initialSize) return null
    const handle = await fs.open(file, 'r')
    const original = Buffer.allocUnsafe(initialSize)
    try {
      const { bytesRead } = await handle.read(original, 0, initialSize, 0)
      if (bytesRead !== initialSize || (await handle.stat()).size !== initialSize) return null
    } finally {
      await handle.close()
    }

    const image = sharp(original, { limitInputPixels: 40_000_000 })
    try {
      const metadata = await image.metadata()
      if (!metadata.format || !metadata.width || !metadata.height || !rasterFormats.has(metadata.format)) return null
      if (metadata.width * metadata.height > 40_000_000) return null
      const output = spec ? await encodeCover(original, initialSize, spec, file) : null
      const originalMime = readerImageContentType(file, original.subarray(0, 16))
      const originalDataUrl = `data:${originalMime};base64,${original.toString('base64')}`
      return {
        originalWidth: metadata.width,
        originalHeight: metadata.pageHeight || metadata.height,
        originalBytes: initialSize,
        originalFormat: metadata.format,
        originalDataUrl,
        compressedWidth: output?.info.width ?? metadata.width,
        compressedHeight: output?.info.height ?? (metadata.pageHeight || metadata.height),
        compressedBytes: output?.data.length ?? initialSize,
        compressedFormat: output ? 'webp' : metadata.format,
        fallbackOriginal: Boolean(spec && !output),
        compressedDataUrl: output ? `data:image/webp;base64,${output.data.toString('base64')}` : originalDataUrl,
      }
    } finally {
      image.destroy()
    }
  })
}

export function currentCoverSettings() {
  return normalizeCoverCompressionConfig(get_config().coverCompress)
}

export function sameCoverSettings(config: ReturnType<typeof currentCoverSettings>) {
  const current = currentCoverSettings()
  return current.cacheEnabled === config.cacheEnabled && coverSettingsVersion(current) === coverSettingsVersion(config)
}
