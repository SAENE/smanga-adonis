import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import { copiedPosterPath, extensions, first_image } from '#utils/index'
import { extract_cover } from '#utils/unzip'
import { Unrar } from '#utils/unrar'
import { Un7z } from '#utils/un7z'
import { TaskPriority } from '#type/index'
import { addTask } from '#services/queue_service'
import { isWithinLibraryDirectory, type LibraryPathContext } from '#services/library_path_service'

const archiveExtension = /\.(cbr|cbz|zip|7z|epub|rar|pdf)$/i
const chapterExtensions = ['.png', '.PNG', '.jpg', '.jpeg', '.JPG', '.webp', '.WEBP']

function findCover(basename: string, suffixes: readonly string[]) {
  return suffixes.map(ext => basename + ext).find(file => existsSync(file)) ?? ''
}

export function findScannedMangaCover(dir: string, metadataDir: string, cloud: boolean) {
  const suffixes = cloud ? ['.jpg'] : extensions
  const metadata = metadataDir && findCover(path.join(metadataDir, 'cover'), suffixes)
  if (metadata) return metadata
  const sidecar = findCover(dir.replace(archiveExtension, ''), suffixes)
  if (sidecar) return sidecar
  return cloud || (existsSync(dir) && statSync(dir).isDirectory())
    ? findCover(path.join(dir, 'cover'), suffixes)
    : ''
}

async function extractScannedCover(file: string, type: string, target: string) {
  if (type === 'zip') return extract_cover(file, target)
  if (type === 'rar') return new Unrar(file, target).extract_first_image_order()

  const folder = await mkdtemp(path.join(path.dirname(target), 'smanga_cover_7z_'))
  try {
    const extracted = await new Un7z(file, folder).first_image_7z()
    if (!extracted) return false
    const [root, source] = await Promise.all([realpath(folder), realpath(path.join(folder, extracted))])
    if (!isWithinLibraryDirectory(root, source)) return false
    await rename(source, target)
    return true
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

export async function prepareScannedChapterCover(
  options: {
    dir: string
    metadataDir: string
    cloud: boolean
    chapterType: string
    chapterId: number
    taskName: string
    cacheDirectory: string
    libraryPath: LibraryPathContext
  },
  enqueue: (task: Parameters<typeof addTask>[0]) => Promise<unknown> = addTask
) {
  const { dir, metadataDir, cloud, chapterType, chapterId, taskName, cacheDirectory, libraryPath } = options
  const sidecar = dir.replace(archiveExtension, '')
  const source = cloud
    ? [metadataDir && path.join(metadataDir, 'chapter-cover.jpg'), sidecar + '.jpg', path.join(dir, 'cover.jpg')]
        .find(file => file && existsSync(file))
    : findCover(sidecar, chapterExtensions) || (chapterType === 'img' ? first_image(dir) : '')
  if (source) return { stored: libraryPath.toStoredDataPath(source), file: source }

  if (cloud || !['zip', 'rar', '7z'].includes(chapterType)) return null

  await mkdir(cacheDirectory, { recursive: true })
  const temporary = path.join(cacheDirectory, `smanga_cache_${chapterId}_${randomUUID()}.jpg`)
  let queued = false
  try {
    if (!await extractScannedCover(dir, chapterType, temporary)) return null
    const poster = copiedPosterPath('chapter', chapterId)
    // Archive contents must outlive the temporary extraction; the worker copies the original bytes.
    await enqueue({
      taskName,
      command: 'copyPoster',
      args: { inputPath: temporary, outputPath: poster, maxSizeKB: 0 },
      priority: TaskPriority.copyPoster,
      timeout: 1000 * 6,
    })
    queued = true
    return { stored: poster, file: poster }
  } finally {
    if (!queued) await unlink(temporary).catch(() => {})
  }
}
