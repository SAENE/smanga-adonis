import fs from 'node:fs/promises'
import path from 'node:path'
import prisma from '#start/prisma'
import { activeManga, activeChapter } from '#services/library_visibility'
import { first_archive_cover_or_image, is_img, path_cache, path_compress, path_poster } from '#utils/index'
import { LibraryPathContext, LibraryPathError, isWithinLibraryDirectory } from '#services/library_path_service'
import type { CoverKind } from '#services/cover_cache_service'

async function checkedFile(file: string, root: string) {
  const [realFile, realRoot] = await Promise.all([fs.realpath(file), fs.realpath(root)])
  if (!isWithinLibraryDirectory(realRoot, realFile))
    throw new LibraryPathError('封面路径超出存储目录')
  return realFile
}

async function firstExtractedImage(root: string) {
  const files: string[] = []
  async function collect(dir: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) await collect(file)
      else if (entry.isFile() && is_img(entry.name)) files.push(path.relative(root, file))
    }
  }
  await collect(root)
  const chosen = first_archive_cover_or_image(files)
  return chosen ? path.join(root, chosen) : ''
}

export const mangaWithCover = { ...activeManga, mangaCover: { not: null } } as const
export const chapterWithCover = {
  ...activeChapter,
  OR: [
    { chapterCover: { not: null } },
    { chapterType: { in: ['zip', 'rar', '7z'] }, media: { isCloudMedia: 1 } },
  ],
}

const media = { select: { isCloudMedia: true, deleteFlag: true } } as const

export async function findCoverRecord(kind: CoverKind, id: number) {
  const manga = kind === 'manga' ? await prisma.manga.findUnique({
    where: { mangaId: id, ...activeManga }, include: { media },
  }) : null
  const chapter = kind === 'chapter' ? await prisma.chapter.findUnique({
    where: { chapterId: id, ...activeChapter }, include: { media },
  }) : null
  const meta = kind === 'meta' ? await prisma.meta.findUnique({
    where: { metaId: id, manga: activeManga },
    include: { manga: { include: { media } }, chapter: { select: { deleteFlag: true } } },
  }) : null
  const item = manga ?? chapter ?? meta?.manga
  if (!item || meta?.chapter?.deleteFlag) return null
  return {
    mediaId: item.mediaId,
    pathId: item.pathId,
    mangaName: manga?.mangaName,
    stored: manga?.mangaCover ?? chapter?.chapterCover ?? meta?.metaFile,
    cloud: item.media.isCloudMedia === 1,
    updateTime: meta?.updateTime ?? item.updateTime,
    archive: chapter && ['zip', 'rar', '7z'].includes(chapter.chapterType)
      ? { id: chapter.chapterId, path: chapter.chapterPath }
      : null,
  }
}

export async function describeCoverSource(record: NonNullable<Awaited<ReturnType<typeof findCoverRecord>>>) {
  const { stored, cloud, archive } = record
  if (stored && !is_img(stored)) return null
  if (stored && path.isAbsolute(stored)) {
    const managed = [path_poster(), path_cache()].find(root => isWithinLibraryDirectory(root, stored))
    if (managed) {
      return {
        sourceHint: stored,
        version: JSON.stringify([record.pathId, stored, record.updateTime]),
        getSource: () => checkedFile(stored, managed),
        direct: true,
      }
    }
  }
  if (!stored && (!cloud || !archive)) return null

  const scanPath = await prisma.path.findUnique({
    where: { pathId: record.pathId },
    include: { storageRoot: true },
  })
  if (!scanPath || scanPath.deleteFlag || scanPath.mediaId !== record.mediaId) return null
  const library = new LibraryPathContext(scanPath)
  const version = [
    record.pathId, library.storageRootId, library.rootPath, scanPath.pathContent, stored, record.updateTime,
  ]

  if (stored) {
    const source = path.resolve(library.resolveDataPath(stored))
    const base = library.rootPath ?? path.resolve(library.resolve(scanPath.pathContent))
    if (!isWithinLibraryDirectory(base, source)) throw new LibraryPathError('封面路径超出存储目录')
    return { sourceHint: stored, version: JSON.stringify(version), getSource: () => checkedFile(source, base), direct: false }
  }

  const compress = await prisma.compress.findUnique({ where: { chapterId: archive!.id } })
  if (!compress || compress.compressStatus !== 'compressed' ||
    !isWithinLibraryDirectory(path_compress(), compress.compressPath)) return null
  return {
    sourceHint: '',
    version: JSON.stringify([...version, archive!.path, compress.updateTime, 'extracted']),
    direct: false,
    getSource: async () => {
      const folder = await checkedFile(compress.compressPath, path_compress())
      const source = await firstExtractedImage(folder)
      if (!source) throw Object.assign(new Error('解压目录中没有图片'), { code: 'ENOENT' })
      return checkedFile(source, folder)
    },
  }
}
