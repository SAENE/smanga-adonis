import { activeManga, activeChapter } from '#services/library_visibility'
import type { HttpContext } from '@adonisjs/core/http'
import prisma from '#start/prisma'
import type { Prisma, PrismaClient } from '@prisma/client'
import { order_params } from '#utils/index'
import { resolveLibraryFiles } from '#services/library_file_response'
import {
  listCollectValidator,
  batchCollectValidator,
  idParamCollectValidator,
  mangaParamCollectValidator,
  collectMangaBodyValidator,
  chapterParamCollectValidator,
  collectChapterBodyValidator,
  createCollectValidator,
  updateCollectValidator,
  isCollectMangaParamValidator,
  isCollectChapterParamValidator,
} from '#validators/collect'

function collectionOrder(order: string | undefined, kind: 'manga' | 'chapter'): Prisma.collectOrderByWithRelationInput[] {
  const primary = order_params(order || '', kind)
  return [
    Object.keys(primary).length ? { [kind]: primary } : { updateTime: 'desc' },
    { collectId: 'desc' },
  ]
}

export default class CollectsController {
  constructor(private readonly db: PrismaClient = prisma) {}

  public async index({ request, response }: HttpContext) {
    const { userId } = request as any
    const { summary } = request.qs()
    const collect = await this.db.collect.findMany({
      where: {
        userId,
        manga: activeManga,
        OR: [{ chapterId: null }, { chapter: activeChapter }],
      },
      ...(summary === 'true' || summary === true
        ? { select: { collectId: true, collectType: true, mangaId: true, chapterId: true } as const }
        : {}),
    })
    return response.json({ code: 200, message: '', list: collect, count: collect.length })
  }

  public async mangas({ request, response }: HttpContext) {
    const { userId } = request as any
    const { page, pageSize, order } = await listCollectValidator.validate(request.qs())

    const where = { userId, collectType: 'manga', manga: activeManga }
    const pagination = page && pageSize ? { skip: (page - 1) * pageSize, take: pageSize } : undefined
    const [list, total] = await Promise.all([
      this.db.collect.findMany({
        where,
        ...pagination,
        orderBy: collectionOrder(order, 'manga'),
        include: {
          manga: {
            select: {
              mangaId: true,
              mangaName: true,
              mangaCover: true,
              pathId: true,
              mediaId: true,
              browseType: true,
              removeFirst: true,
              describe: true,
              updateTime: true,
              chapterCount: true,
            },
          },
        },
      }),
      pagination ? this.db.collect.count({ where }) : undefined,
    ])
    const count = total ?? list.length
    if (!list.length) return response.json({ code: 200, message: '', list, count })

    const mangaIds = [...new Set(list.map(({ mangaId }) => mangaId))]
    const [chapterCounts, historyCounts, mangas] = await Promise.all([
      this.db.chapter.groupBy({
        by: ['mangaId'],
        where: { mangaId: { in: mangaIds }, deleteFlag: 0 },
        _count: { chapterId: true },
      }),
      this.db.history.groupBy({
        by: ['mangaId', 'chapterId'],
        where: { mangaId: { in: mangaIds }, userId, chapter: { deleteFlag: 0 } },
      }),
      resolveLibraryFiles(list.map(({ manga }) => manga)),
    ])

    const chapterCountMap = new Map(chapterCounts.map(item => [item.mangaId, item._count.chapterId]))
    const historyCountMap = new Map<number, number>()
    for (const { mangaId } of historyCounts) {
      historyCountMap.set(mangaId, (historyCountMap.get(mangaId) ?? 0) + 1)
    }

    return response.json({
      code: 200,
      message: '',
      list: list.map((item, index) => ({
        ...item,
        manga: mangas[index],
        ...mangas[index],
        collectTime: item.updateTime,
        unWatched: Math.max(0, (chapterCountMap.get(item.mangaId) ?? 0) - (historyCountMap.get(item.mangaId) ?? 0)),
      })),
      count,
    })
  }

  public async chapters({ request, response }: HttpContext) {
    const { userId } = request as any
    const { page, pageSize, order } = await listCollectValidator.validate(request.qs())

    const where = { userId, collectType: 'chapter', chapter: activeChapter }
    const pagination = page && pageSize ? { skip: (page - 1) * pageSize, take: pageSize } : undefined
    const [list, total] = await Promise.all([
      this.db.collect.findMany({
        where,
        ...pagination,
        orderBy: collectionOrder(order, 'chapter'),
        include: {
          chapter: {
            select: {
              chapterId: true,
              chapterName: true,
              chapterCover: true,
              pathId: true,
              updateTime: true,
            },
          },
          manga: {
            select: {
              mediaId: true,
              mangaId: true,
              browseType: true,
              removeFirst: true,
              describe: true,
            },
          },
        },
      }),
      pagination ? this.db.collect.count({ where }) : undefined,
    ])
    const count = total ?? list.length
    if (!list.length) return response.json({ code: 200, message: '', list, count })

    const chapterIds = list.flatMap(({ chapterId }) => chapterId === null ? [] : [chapterId])
    const [latests, chapters] = await Promise.all([
      chapterIds.length ? this.db.latest.findMany({ where: { userId, chapterId: { in: chapterIds } } }) : [],
      resolveLibraryFiles(list.map(({ chapter }) => chapter)),
    ])
    const latestMap = new Map(latests.map(latest => [latest.chapterId, latest]))

    return response.json({
      code: 200,
      message: '',
      list: list.map((item, index) => ({
        ...item,
        chapter: chapters[index],
        ...chapters[index],
        ...item.manga,
        latest: item.chapterId ? latestMap.get(item.chapterId) ?? null : null,
        collectTime: item.updateTime,
      })),
      count,
    })
  }

  public async collect_manga({ params, request, response }: HttpContext) {
    const { userId } = request as any
    const { mangaId } = await mangaParamCollectValidator.validate(params)
    const { mangaName, mediaId } = await collectMangaBodyValidator.validate(request.all())

    const existing = await prisma.collect.findFirst({
      where: { userId, mangaId, collectType: 'manga' },
    })

    if (existing) {
      const deleted = await prisma.collect.delete({ where: { collectId: existing.collectId } })
      return response.json({ code: 200, message: '取消收藏成功', data: deleted })
    } else {
      const collect = await prisma.collect.create({
        data: {
          collectType: 'manga',
          userId,
          mediaId,
          mangaId,
          mangaName,
        } as any,
      })

      return response.json({ code: 200, message: '收藏成功', data: collect })
    }
  }

  public async collect_chapter({ params, request, response }: HttpContext) {
    const { userId } = request as any
    const { chapterId } = await chapterParamCollectValidator.validate(params)
    const { chapterName, mediaId, mangaId, mangaName } = await collectChapterBodyValidator.validate(
      request.all()
    )

    const existing = await prisma.collect.findFirst({
      where: { userId, chapterId, collectType: 'chapter' },
    })

    if (existing) {
      const deleted = await prisma.collect.delete({ where: { collectId: existing.collectId } })
      return response.json({ code: 200, message: '取消收藏成功', data: deleted })
    } else {
      const collect = await prisma.collect.create({
        data: {
          collectType: 'chapter',
          userId,
          mediaId,
          mangaId,
          mangaName,
          chapterId,
          chapterName,
        } as any,
      })

      return response.json({ code: 200, message: '收藏成功', data: collect })
    }
  }

  public async create({ request, response }: HttpContext) {
    const { userId } = request as any
    const data = await createCollectValidator.validate(request.all())
    const collect = await prisma.collect.create({ data: { ...data, userId } as any })

    return response.json({ code: 200, message: '新增成功', data: collect })
  }

  public async show({ params, request, response }: HttpContext) {
    const { userId } = request as any
    const { collectId } = await idParamCollectValidator.validate(params)
    const collect = await prisma.collect.findFirst({ where: { collectId, userId } })
    if (!collect) {
      return response.status(404).json({ code: 404, message: '收藏不存在' })
    }
    return response.json({ code: 200, message: '', data: collect })
  }

  public async update({ params, request, response }: HttpContext) {
    const { userId } = request as any
    const { collectId } = await idParamCollectValidator.validate(params)

    const existing = await prisma.collect.findFirst({ where: { collectId, userId } })
    if (!existing) {
      return response.status(404).json({ code: 404, message: '收藏不存在' })
    }

    const data = await updateCollectValidator.validate(request.all())
    const collect = await prisma.collect.update({
      where: { collectId },
      data,
    })
    return response.json({ code: 200, message: '更新成功', data: collect })
  }

  public async is_collect({ request, params, response }: HttpContext) {
    const { userId } = request as any

    // 路由上 mangaId 和 chapterId 互斥, 根据存在的字段分别走不同校验
    if (params.mangaId !== undefined) {
      const { mangaId } = await isCollectMangaParamValidator.validate(params)
      const collect = await prisma.collect.findFirst({
        where: { mangaId, chapterId: null, userId },
      })
      return response.json({ code: 200, message: '', data: !!collect })
    }

    if (params.chapterId !== undefined) {
      const { chapterId } = await isCollectChapterParamValidator.validate(params)
      const collect = await prisma.collect.findFirst({
        where: { chapterId, userId },
      })
      return response.json({ code: 200, message: '', data: !!collect })
    }

    return response.json({ code: 200, message: '', data: false })
  }

  public async destroy({ params, request, response }: HttpContext) {
    const { userId } = request as any
    const { collectId } = await idParamCollectValidator.validate(params)

    const existing = await prisma.collect.findFirst({ where: { collectId, userId } })
    if (!existing) {
      return response.status(404).json({ code: 404, message: '收藏不存在' })
    }

    const collect = await prisma.collect.delete({ where: { collectId } })
    return response.json({ code: 200, message: '删除成功', data: collect })
  }

  public async destroy_batch({ request, response }: HttpContext) {
    const { userId } = request as any
    const { collectIds } = await batchCollectValidator.validate(request.all())
    const data = await prisma.collect.deleteMany({
      where: { userId, collectId: { in: collectIds } },
    })
    return response.json({ code: 200, data })
  }
}
