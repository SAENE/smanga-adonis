import { activeManga, activeChapter } from '#services/library_visibility'
import type { HttpContext } from '@adonisjs/core/http'
import prisma from '#start/prisma'
import { TaskPriority } from '#type/index'
import { addTask } from '#services/queue_service'
import { deleteFileRequested } from '#services/physical_delete_service'
import { submitLibraryDeletion } from '#services/library_delete_service'
import { BatchTagsError, batchMangaTags } from '#services/batch_manga_tags_service'
import ReloadMangaMetaJob from '#services/reload_manga_meta_job'
import { queueBatchMetadataRefresh } from '#services/batch_manga_metadata_service'
import { resolveLibraryFileRecord, resolveLibraryFiles } from '#services/library_file_response'
import { resolveReadableSource } from '#services/library_availability_service'
import {
  LibraryPathContext,
  LibraryPathError,
  libraryPathContextForPathId,
  normalizeRelativeLibraryPath,
} from '#services/library_path_service'
import fs from 'fs'
import { is_img, order_params, path_compress, read_json, s_delete } from '#utils/index'
import path from 'path'
import {
  listMangaValidator,
  idParamMangaValidator,
  createMangaValidator,
  updateMangaValidator,
  batchIdsMangaValidator,
  batchTagsMangaValidator,
  batchReloadMetaValidator,
  editMetaMangaValidator,
  addTagsMangaValidator,
} from '#validators/manga'

export default class MangaController {
  // 校验用户是否有权访问指定 mediaId 的媒体库
  private async checkMediaPermission(userId: number, mediaId: number): Promise<boolean> {
    const user = await prisma.user.findUnique({ where: { userId } })
    if (!user) return false
    if (user.role === 'admin' || user.mediaPermit === 'all') return true
    const perm = await prisma.mediaPermisson.findFirst({ where: { userId, mediaId } })
    return !!perm
  }

  public async index({ request, response }: HttpContext) {
    const { mediaId, page, pageSize, keyWord, order } = await listMangaValidator.validate(
      request.qs()
    )

    const userId = (request as any).userId
    const user = await prisma.user.findUnique({ where: { userId } })
    if (!user) {
      return response
        .status(401)
        .json({ code: 401, message: '用户不存在', status: 'token error' })
    }
    const isAdmin = user.role === 'admin' || user.mediaPermit === 'all'
    const mediaPermissons = await prisma.mediaPermisson.findMany({
      where: { userId },
      select: { mediaId: true },
    })

    if (!isAdmin) {
      // 非管理员权限
      const mediaIds = mediaPermissons.map((item: any) => item.mediaId)
      if (mediaId !== undefined && !mediaIds.includes(mediaId)) {
        return response
          .status(403)
          .json({ code: 403, message: '无权限操作', status: 'no permission' })
      }
    }

    let listResponse = null
    if (page) {
      listResponse = await this.paginate({ mediaId, page, pageSize, keyWord, userId, order })
    } else {
      listResponse = await this.no_paginate({ mediaId, order })
    }

    return response.json({ ...listResponse, list: await resolveLibraryFiles(listResponse.list) })
  }

  // 不分页
  private async no_paginate({ mediaId, order }: any) {
    const queryParams = {
      where: {
        ...(mediaId && { mediaId }),
        ...activeManga,
      },
      orderBy: order_params(order, 'manga'),
    }

    const list = await prisma.manga.findMany(queryParams)

    return { code: 200, message: '', list, count: list.length }
  }

  // 分页
  private async paginate({ mediaId, page, pageSize, keyWord, userId, order }: any) {
    const queryParams = {
      ...(page && {
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      where: {
        ...(mediaId && { mediaId }),
        ...(keyWord && { subTitle: { contains: keyWord } }),
        ...activeManga,
      },
      orderBy: order_params(order, 'manga'),
    }

    const [list, count] = await Promise.all([
      prisma.manga.findMany(queryParams),
      prisma.manga.count({ where: queryParams.where }),
    ])

    // 批量统计未观看章节数
    const mangaIds = list.map((m: any) => m.mangaId)
    const [chapterCounts, historyCounts] = await Promise.all([
      prisma.chapter.groupBy({
        by: ['mangaId'],
        where: { ...activeChapter, mangaId: { in: mangaIds } },
        _count: { chapterId: true },
      }),
      prisma.history.groupBy({
        by: ['mangaId', 'chapterId'],
        where: { mangaId: { in: mangaIds }, userId },
      }),
    ])

    const chapterCountMap = new Map(
      chapterCounts.map((item: any) => [item.mangaId, item._count.chapterId])
    )
    // 按 mangaId 统计已观看的不同章节数
    const historyCountMap = new Map<number, number>()
    for (const item of historyCounts) {
      historyCountMap.set(item.mangaId, (historyCountMap.get(item.mangaId) || 0) + 1)
    }

    list.forEach((manga: any) => {
      const total = chapterCountMap.get(manga.mangaId) || 0
      const watched = historyCountMap.get(manga.mangaId) || 0
      manga.unWatched = total - watched
    })

    return { code: 200, message: '', list, count }
  }

  public async show({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)
    const manga = await prisma.manga.findUnique({
      where: { mangaId, ...activeManga },
      include: {
        metas: true,
        path: { include: { storageRoot: true } },
        mangaTags: {
          include: { tag: true },
        },
        media: {
          select: {
            sourceWebsite: true,
            mediaName: true,
            mediaId: true,
          },
        },
      },
    })

    if (!manga) {
      return response
        .status(404)
        .json({ code: 404, message: '漫画不存在', status: 'not found' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, manga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    const { path: scanPath, ...data } = manga
    const source = scanPath.storageRootId
      ? await resolveReadableSource(scanPath, manga.mangaPath, '漫画')
      : null
    const canRead = source === null || source.path !== null
    const result = await resolveLibraryFileRecord({
      ...data,
      availability: source?.availability,
      mangaCover: canRead ? manga.mangaCover : null,
      metas: manga.metas.map(meta => ({
        ...meta,
        hasImageFile: Boolean(meta.metaFile && is_img(meta.metaFile)),
        metaFile: canRead ? meta.metaFile : null,
      })),
      tags: manga.mangaTags.map((mangaTag) => mangaTag.tag),
      mangaTags: undefined,
    })
    return response.json({ code: 200, message: '', data: result })
  }

  public async create({ request, response }: HttpContext) {
    const insertData = await createMangaValidator.validate(request.all())
    const manga = await prisma.manga.create({
      data: insertData as any,
    })
    return response.json({ code: 200, message: '新增成功', data: await resolveLibraryFileRecord(manga) })
  }

  public async update({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)
    const existManga = await prisma.manga.findUnique({
      where: { mangaId },
      include: { path: { include: { storageRoot: true } } },
    })
    if (!existManga) {
      return response.status(404).json({ code: 404, message: '漫画不存在' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, existManga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    const modifyData = await updateMangaValidator.validate(request.all())
    if (existManga.path.storageRootId) {
      try {
        if (modifyData.mangaPath !== undefined) {
          modifyData.mangaPath = normalizeRelativeLibraryPath(modifyData.mangaPath)
        }
        if (modifyData.mangaCover) {
          const libraryPath = new LibraryPathContext(existManga.path)
          modifyData.mangaCover = libraryPath.toStoredCoverPath(modifyData.mangaCover)
        }
      } catch (error) {
        if (!(error instanceof LibraryPathError)) throw error
        return response.status(422).json({ code: 422, message: error.message })
      }
    }
    const manga = await prisma.manga.update({
      where: { mangaId },
      data: modifyData,
    })
    return response.json({ code: 200, message: '更新成功', data: await resolveLibraryFileRecord(manga) })
  }

  public async destroy({ params, request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }

    const { mangaId } = await idParamMangaValidator.validate(params)
    const deleteFile = deleteFileRequested(request.input('deleteFile'))
    const jobs = await submitLibraryDeletion('manga', [mangaId], deleteFile)
    if (!jobs.length) return response.status(404).json({ code: 404, message: '漫画不存在' })
    return response.status(202).json({ code: 200, message: '永久清理已加入队列', taskIds: jobs.map(job => job!.id) })
  }

  public async destroy_batch({ request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }

    const { mangaIds, deleteFile = false } = await batchIdsMangaValidator.validate(request.all())
    const jobs = await submitLibraryDeletion('manga', mangaIds, deleteFile)
    return response.status(202).json({ code: 200, message: '永久清理已加入队列', taskIds: jobs.map(job => job!.id) })
  }

  public async scan({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)
    const manga = await prisma.manga.findUnique({ where: { mangaId, ...activeManga } })
    if (!manga) {
      return response
        .status(404)
        .json({ code: 404, message: '漫画不存在', status: 'not found' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, manga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    const pathInfo = await prisma.path.findUnique({
      where: { pathId: manga.pathId },
      include: {
        media: {
          select: {
            isCloudMedia: true,
          },
        },
      },
    })

    if (!pathInfo) {
      return response
        .status(404)
        .json({ code: 404, message: '路径不存在', status: 'not found' })
    }

    await addTask({
      taskName: `scan_manga_${manga.mangaId}`,
      command: 'taskScanManga',
      args: {
        pathId: pathInfo.pathId,
        mangaPath: manga.mangaPath,
        parentPath: manga.parentPath,
        mangaName: manga.mangaName,
        mangaId: manga.mangaId,
        isCloudMedia: pathInfo.media?.isCloudMedia,
        forceChapterScan: true,
      },
      priority: TaskPriority.scanManga,
      timeout: 1000 * 60 * 60 * 2,
    })

    return response.json({
      code: 200,
      message: '扫描任务添加成功',
      data: await resolveLibraryFileRecord(manga),
    })
  }

  public async edit_meta({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)

    const manga = await prisma.manga.findUnique({ where: { mangaId, ...activeManga } })
    if (!manga) {
      return response.status(404).json({ code: 404, message: '漫画不存在' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, manga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    const { title, author, publishDate, mangaCover, star, describe, tags, wirteMetaJson } =
      await editMetaMangaValidator.validate(request.all())

    let storedCover = mangaCover
    let libraryPath: LibraryPathContext | undefined
    if (mangaCover || wirteMetaJson) {
      try {
        libraryPath = await libraryPathContextForPathId(manga.pathId)
        if (mangaCover) storedCover = libraryPath.toStoredCoverPath(mangaCover)
      } catch (error) {
        if (!(error instanceof LibraryPathError)) throw error
        return response.status(422).json({ code: 422, message: error.message })
      }
    }

    // 修改或新增元数据
    const res = await Promise.all([
      this.meta_update(mangaId, 'title', title),
      this.meta_update(mangaId, 'author', author),
      this.meta_update(mangaId, 'publishDate', publishDate),
      this.meta_update(mangaId, 'mangaCover', storedCover),
      this.meta_update(mangaId, 'star', star),
      this.meta_update(mangaId, 'describe', describe),
    ])

    if (wirteMetaJson && libraryPath) {
      const mangaPath = libraryPath.resolveDataPath(manga.mangaPath)
      if (mangaPath) {
        try {
          const metaPath = path.join(mangaPath, '.smanga')
          const metaFile = path.join(metaPath, 'meta.json')
          let metaData: any = {}
          if (!fs.existsSync(metaPath)) fs.mkdirSync(metaPath, { recursive: true })
          if (fs.existsSync(metaFile)) metaData = read_json(metaFile)
          if (author) metaData['author'] = author
          if (publishDate) metaData['publishDate'] = publishDate
          if (storedCover) metaData['mangaCover'] = storedCover
          if (star) metaData['star'] = star
          if (describe) metaData['describe'] = describe
          if (tags) metaData['tags'] = tags

          fs.writeFileSync(metaFile, JSON.stringify(metaData, null, 2), 'utf-8')
        } catch (_error) {
          // 文件系统操作失败，忽略写入错误
        }
      }
    }

    return response.json({ code: 200, message: '更新成功', data: res })
  }

  private async meta_update(mangaId: number, metaName: string, metaContent: any) {
    if (!metaContent) return
    const content = String(metaContent)
    const meta = await prisma.meta.findFirst({
      where: { mangaId, metaName },
    })

    if (meta) {
      await prisma.meta.update({
        where: { metaId: meta.metaId },
        data: { metaContent: content },
      })
    } else {
      await prisma.meta.create({
        data: {
          mangaId,
          metaName,
          metaContent: content,
        },
      })
    }
  }

  /**
   * 重新扫描漫画元数据
   */
  public async reload_meta({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)

    const manga = await prisma.manga.findUnique({ where: { mangaId, ...activeManga } })
    if (!manga) {
      return response.status(404).json({ code: 404, message: '漫画不存在' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, manga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    const res = await new ReloadMangaMetaJob({ mangaId }).run()

    return response.json({ code: 200, message: '元数据更新成功', data: res })
  }

  public async queue_reload_meta({ request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const { ids } = await batchReloadMetaValidator.validate(request.all())
    const data = await queueBatchMetadataRefresh(ids)
    return response.status(202).json({ code: 202, data })
  }

  public async add_tags({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)

    const manga = await prisma.manga.findUnique({ where: { mangaId, ...activeManga } })
    if (!manga) {
      return response.status(404).json({ code: 404, message: '漫画不存在' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, manga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    const { tags, metaWriteJson } = await addTagsMangaValidator.validate(request.all())

    const mangaTags = (tags as any[]).map((tag: any) => ({
      mangaId,
      tagId: tag.tagId,
    }))
    const [, createdTags] = await prisma.$transaction([
      prisma.mangaTag.deleteMany({ where: { mangaId } }),
      prisma.mangaTag.createMany({ data: mangaTags }),
    ])

    if (metaWriteJson) {
      const libraryPath = await libraryPathContextForPathId(manga.pathId)
      const mangaPath = libraryPath.resolveDataPath(manga.mangaPath)
      if (mangaPath) {
        try {
          const metaPath = mangaPath + '-smanga-info'
          const metaFile = `${metaPath}/meta.json`
          let metaData: any = {}
          if (!fs.existsSync(metaPath)) fs.mkdirSync(metaPath, { recursive: true })
          if (fs.existsSync(metaFile)) metaData = read_json(metaFile)

          metaData['tags'] = (tags as any[]).map((tag: any) => tag.tagName)

          fs.writeFileSync(metaFile, JSON.stringify(metaData, null, 2), 'utf-8')
        } catch (_error) {
          // 文件系统操作失败，忽略写入错误
        }
      }
    }

    return response.json({ code: 200, message: '标签添加成功', data: createdTags })
  }

  public async batch_tags({ request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const input = await batchTagsMangaValidator.validate(request.all())
    try {
      const data = await batchMangaTags(input)
      return response.json({ code: 200, data })
    } catch (error) {
      if (!(error instanceof BatchTagsError)) throw error
      return response.status(422).json({ code: 422, message: error.message })
    }
  }

  public async compress_all({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)

    const manga = await prisma.manga.findUnique({ where: { mangaId, ...activeManga } })
    if (!manga) {
      return response.status(404).json({ code: 404, message: '漫画不存在' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, manga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    // 获取漫画所有章节
    const chapters = await prisma.chapter.findMany({
      where: { mangaId },
    })

    // 获取所有章节的压缩记录
    const compresses = await prisma.compress.findMany({
      where: { mangaId },
    })

    // 过滤出未压缩的章节
    const haveNotCompressChapters = chapters.filter(
      (chapter) => !compresses.find((compress) => compress.chapterId === chapter.chapterId)
    )

    if (!haveNotCompressChapters.length) {
      return response.json({ code: 200, message: '此漫画章节已全部压缩' })
    }

    for (const chapter of haveNotCompressChapters) {
      await addTask({
        taskName: `compress_chapter_${chapter.chapterId}`,
        command: 'compressChapter',
        args: {
          chapterType: chapter.chapterType,
          chapterPath: chapter.chapterPath,
          chapterInfo: chapter,
          compressPath: path.join(path_compress(), `smanga_chapter_${chapter.chapterId}`),
          chapterId: chapter.chapterId,
        },
        priority: TaskPriority.compress,
        timeout: 1000 * 60 * 10,
      })
    }

    return response.json({ code: 200, message: '压缩任务已添加' })
  }

  public async compress_delete({ params, request, response }: HttpContext) {
    const { mangaId } = await idParamMangaValidator.validate(params)

    const manga = await prisma.manga.findUnique({ where: { mangaId, ...activeManga } })
    if (!manga) {
      return response.status(404).json({ code: 404, message: '漫画不存在' })
    }

    const userId = (request as any).userId
    if (!(await this.checkMediaPermission(userId, manga.mediaId))) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限访问', status: 'no permission' })
    }

    // 获取漫画所有章节的压缩记录
    const compresses = await prisma.compress.findMany({
      where: { mangaId },
    })

    // 删除压缩文件
    compresses.forEach((compress) => {
      try {
        s_delete(compress.compressPath)
      } catch (_error) {
        // 目录可能已不存在，忽略删除错误
      }
    })

    // 删除漫画所有章节的压缩记录
    await prisma.compress.deleteMany({ where: { mangaId } })

    return response.json({ code: 200, message: '压缩记录删除成功' })
  }
}
