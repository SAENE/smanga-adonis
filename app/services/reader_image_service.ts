import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Semaphore } from 'async-mutex'
import { openCachedCover } from '#services/cover_cache_service'
import { normalizeImageCompressionConfig, path_poster, type ImageProfile } from '#utils/index'
import { sharp } from '#utils/sharp'
import { rasterFormats, isAnimatedPng } from '#services/image_formats'
export { readerImageContentType } from '#services/image_formats'

const profiles = {
  high: { width: 1600, quality: 85 },
  balanced: { width: 1200, quality: 75 },
  compact: { width: 800, quality: 65 },
}

const pending = new Map<string, Promise<Buffer | null>>()
const encoders = new Semaphore(2)
let encoderConcurrency = 2
let cleanupTimer: ReturnType<typeof setTimeout> | undefined
let cacheBudget = 0

const cacheDirectory = () => path.join(path.dirname(path_poster()), 'image-cache')

type ReaderSpec = { width: number; quality: number }

export function readerImageCacheFile(file: string, stat: Stats, profile: ImageProfile, spec?: ReaderSpec) {
  const version = JSON.stringify([
    1, path.resolve(file), stat.mtimeMs, stat.size, stat.ino, profile,
    ...(profile === 'custom' ? [spec?.width ?? 1200, spec?.quality ?? 75] : []),
  ])
  const key = createHash('sha256').update(version).digest('hex')
  return path.join(cacheDirectory(), `${key}.webp`)
}

async function encode(file: string, stat: Stats, { width, quality }: ReaderSpec) {
  const image = sharp(file, { limitInputPixels: 40_000_000 })
  try {
    const metadata = await image.metadata()
    if (!metadata.format || !rasterFormats.has(metadata.format) || (metadata.pages ?? 1) > 1) {
      return null
    }
    if (metadata.format === 'png' && await isAnimatedPng(file, stat.size)) return null

    const output = await image.rotate().resize({ width, withoutEnlargement: true }).webp({ quality }).toBuffer()
    if (output.length >= stat.size) return null

    const current = await fs.stat(file)
    return current.mtimeMs === stat.mtimeMs && current.size === stat.size && current.ino === stat.ino
      ? output
      : null
  } finally {
    image.destroy()
  }
}

export async function compressReaderImage(
  file: string,
  stat: Stats,
  profile: Exclude<ImageProfile, 'original'>,
  config: ReturnType<typeof normalizeImageCompressionConfig>,
  custom: Partial<ReaderSpec> = {},
) {
  if (!config.enabled || !/\.(?:jpe?g|png|gif|webp|tiff?|avif|heic|heif)$/i.test(file)) return null

  const spec = profile === 'custom'
    ? { width: custom.width ?? config.customWidth, quality: custom.quality ?? config.customQuality }
    : profiles[profile]
  const target = readerImageCacheFile(file, stat, profile, spec)
  const budget = config.cacheEnabled ? config.cacheMaxMB * 1024 * 1024 : 0

  if (budget) {
    const cached = await openCachedCover(target).catch(() => null)
    if (cached) {
      scheduleCleanup(budget)
      return { body: cached, cache: 'hit' }
    }
  }

  const jobKey = `${target}:${budget}`
  let job = pending.get(jobKey)
  if (!job) {
    if (pending.size >= 64) return null
    if (encoderConcurrency !== config.concurrency) {
      encoders.setValue(encoders.getValue() + config.concurrency - encoderConcurrency)
      encoderConcurrency = config.concurrency
    }
    job = encoders.runExclusive(async () => {
      const output = await encode(file, stat, spec)
      if (output && budget >= output.length) {
        try {
          await writeCacheFile(target, output)
          scheduleCleanup(budget)
        } catch {
          // A read-only or full cache volume does not prevent serving the conversion.
        }
      }
      return output
    }).catch(() => null).finally(() => pending.delete(jobKey))
    pending.set(jobKey, job)
  }

  const body = await job
  return body ? { body, cache: budget ? 'miss' : 'bypass' } : null
}

async function writeCacheFile(target: string, output: Buffer) {
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, output, { flag: 'wx' })
    await fs.rename(temporary, target)
  } finally {
    await fs.unlink(temporary).catch(() => {})
  }
}

function scheduleCleanup(budget: number) {
  cacheBudget = budget
  if (cleanupTimer) return
  cleanupTimer = setTimeout(() => {
    cleanupTimer = undefined
    void trimCache(cacheBudget).catch(() => {})
  }, 15_000)
  cleanupTimer.unref()
}

async function trimCache(budget: number) {
  const directory = cacheDirectory()
  const files: Array<{ file: string; stat: Stats }> = []
  let total = 0
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.webp$/.test(entry.name)) continue
    const file = path.join(directory, entry.name)
    const stat = await fs.stat(file).catch(() => null)
    if (!stat) continue
    files.push({ file, stat })
    total += stat.size
  }
  files.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)
  for (const { file, stat } of files) {
    if (total <= budget) break
    if (await fs.unlink(file).then(() => true, () => false)) total -= stat.size
  }
}
