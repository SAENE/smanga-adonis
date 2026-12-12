import type { HttpContext } from '@adonisjs/core/http'
import { Prisma, type PrismaClient } from '@prisma/client'
import prisma from '#start/prisma'
import { resolveLibraryFiles } from '#services/library_file_response'
import { get_config } from '#utils/index'
import {
  listHistoryValidator,
  batchHistoryValidator,
  idParamHistoryValidator,
  chapterParamHistoryValidator,
  mangaParamHistoryValidator,
  createHistoryValidator,
  updateHistoryValidator,
} from '#validators/history'

const isPgsql = ['pgsql', 'postgresql'].includes(get_config().sql.client)

type HistoryPageQuery = {
  userId: number
  page: number
  pageSize: number
  namePattern?: string
  readSince?: Date
}

export default class HistoriesController {
  constructor(private readonly db: PrismaClient = prisma) {}

  public async index({ request, response }: HttpContext) {
    const { userId } = request as any
    const { page, pageSize, keyword, readSince } = await listHistoryValidator.validate(request.qs())
    const query: HistoryPageQuery = {
      userId,
      page,
      pageSize,
      namePattern: keyword ? `%${keyword.replace(/[!%_]/g, '!$&')}%` : undefined,
      readSince: readSince === undefined ? undefined : new Date(readSince),
    }
    const [list, distinct]: any = isPgsql
      ? await this.raw_sql_select_postgres(query)
      : await this.raw_sql_select_mysql(query)

    // 批量查询 latest 记录
    const chapterIds = list.map((item: any) => Number(item.chapterId)).filter(Boolean)
    const latests = chapterIds.length
      ? await this.db.latest.findMany({
          where: { userId, chapterId: { in: chapterIds } },
        })
      : []
    const latestMap = new Map(latests.map((l: any) => [l.chapterId, l]))

    // 将 $queryRaw 返回的时间字段(BigInt/Date/字符串等)统一转成 ISO 字符串
    // 保持与 Prisma ORM 序列化 (prisma.latest.findMany) 的输出格式一致
    const toIso = (v: any): string | null => {
      if (v === null || v === undefined || v === '') return null
      if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString()
      if (typeof v === 'bigint') {
        const d = new Date(Number(v))
        return isNaN(d.getTime()) ? null : d.toISOString()
      }
      if (typeof v === 'number') {
        const d = new Date(v)
        return isNaN(d.getTime()) ? null : d.toISOString()
      }
      if (typeof v === 'string') {
        const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v)
        const d = new Date(n)
        return isNaN(d.getTime()) ? null : d.toISOString()
      }
      return null
    }

    list.forEach((chapter: any) => {
      const chapterId = Number(chapter.chapterId)
      chapter.latest = chapterId ? latestMap.get(chapterId) || null : null
      if ('createTime' in chapter) chapter.createTime = toIso(chapter.createTime)
      if ('updateTime' in chapter) chapter.updateTime = toIso(chapter.updateTime)
    })

    return response.json({
      code: 200,
      message: '',
      list: (await resolveLibraryFiles(list)).map(item => {
        const { pathId: _pathId, ...history } = item ?? {}
        return history
      }),
      count: Number((distinct as any)[0].count),
    })
  }

  private async raw_sql_select_postgres({ userId, page, pageSize, namePattern, readSince }: HistoryPageQuery) {
    const matchingHistory = Prisma.sql`
      FROM "history"
      JOIN "manga" ON "history"."mangaId" = "manga"."mangaId"
      JOIN "chapter" ON "history"."chapterId" = "chapter"."chapterId"
      JOIN "media" ON "manga"."mediaId" = "media"."mediaId"
      JOIN "path" ON "manga"."pathId" = "path"."pathId"
      WHERE "history"."userId" = ${userId} AND "manga"."deleteFlag" = 0 AND "chapter"."deleteFlag" = 0
        AND "media"."deleteFlag" = 0 AND "path"."deleteFlag" = 0
        ${namePattern ? Prisma.sql`AND LOWER("manga"."mangaName") LIKE LOWER(${namePattern}) ESCAPE '!'` : Prisma.empty}
        ${readSince ? Prisma.sql`AND "history"."createTime" >= ${readSince}` : Prisma.empty}
    `
    return await Promise.all([
      // 使用MAX函数是为了在GROUP BY时选择非聚合列
      this.db.$queryRaw`SELECT
          "history"."mangaId",
          MAX("history"."chapterId") AS "chapterId",
          MAX("history"."mediaId") AS "mediaId",
          MAX("history"."userId") AS "userId",
          MAX("chapter"."chapterName") AS "chapterName",
          MAX("manga"."mangaName") AS "mangaName",
          MAX("manga"."mangaCover") AS "chapterCover",
          MAX("manga"."pathId") AS "pathId",
          MAX("manga"."browseType") AS "browseType",
          MAX("history"."createTime") AS "createTime"
      ${matchingHistory}
      GROUP BY "history"."mangaId"
      ORDER BY MAX("history"."createTime") DESC, "history"."mangaId" DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
      `,
      this.db.$queryRaw`SELECT COUNT(DISTINCT "history"."mangaId") AS "count" ${matchingHistory}`,
    ])
  }

  private async raw_sql_select_mysql({ userId, page, pageSize, namePattern, readSince }: HistoryPageQuery) {
    const matchingHistory = Prisma.sql`
      FROM history
      JOIN manga ON history.mangaId = manga.mangaId
      JOIN chapter ON history.chapterId = chapter.chapterId
      JOIN media ON manga.mediaId = media.mediaId
      JOIN path ON manga.pathId = path.pathId
      WHERE history.userId = ${userId} AND manga.deleteFlag = 0 AND chapter.deleteFlag = 0
        AND media.deleteFlag = 0 AND path.deleteFlag = 0
        ${namePattern ? Prisma.sql`AND LOWER(manga.mangaName) LIKE LOWER(${namePattern}) ESCAPE '!'` : Prisma.empty}
        ${readSince ? Prisma.sql`AND history.createTime >= ${readSince}` : Prisma.empty}
    `
    return await Promise.all([
      this.db.$queryRaw`SELECT
          history.mangaId,
          MAX(history.chapterId) AS chapterId,
          MAX(history.mediaId) AS mediaId,
          MAX(history.userId) AS userId,
          MAX(chapter.chapterName) AS chapterName,
          MAX(manga.mangaName) AS mangaName,
          MAX(manga.mangaCover) AS chapterCover,
          MAX(manga.pathId) AS pathId,
          MAX(manga.browseType) AS browseType,
          MAX(history.createTime) AS createTime
      ${matchingHistory}
      GROUP BY history.mangaId
      ORDER BY MAX(history.createTime) DESC, history.mangaId DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
      `,
      this.db.$queryRaw`SELECT COUNT(DISTINCT history.mangaId) AS count ${matchingHistory}`,
    ])
  }

  public async create({ request, response }: HttpContext) {
    const { userId } = request as any
    const payload = await createHistoryValidator.validate(request.all())
    const { mediaId, mangaId, chapterId, chapterName, mangaName } = payload

    const history = await prisma.history.create({
      data: {
        manga: { connect: { mangaId } },
        chapter: { connect: { chapterId } },
        user: { connect: { userId } },
        mediaId,
        chapterName: chapterName as any,
        mangaName: mangaName as any,
      },
    })
    return response.json({ code: 200, message: '', data: history })
  }

  public async show({ params, request, response }: HttpContext) {
    const { userId } = request as any
    const { historyId } = await idParamHistoryValidator.validate(params)
    const history = await prisma.history.findFirst({ where: { historyId, userId } })
    if (!history) {
      return response.status(404).json({ code: 404, message: '记录不存在' })
    }
    return response.json({ code: 200, message: '', data: history })
  }

  public async update({ params, request, response }: HttpContext) {
    const { userId } = request as any
    const { chapterId } = await chapterParamHistoryValidator.validate(params)
    const modifyData = await updateHistoryValidator.validate(request.all())
    const history = await prisma.history.updateMany({
      where: { chapterId, userId },
      data: modifyData,
    })
    return response.json({ code: 200, message: '更新成功', data: history })
  }

  public async destroy({ request, params, response }: HttpContext) {
    const { userId } = request as any
    const { chapterId } = await chapterParamHistoryValidator.validate(params)
    const data = await prisma.history.deleteMany({ where: { chapterId, userId } })
    return response.json({ code: 200, message: '', data })
  }

  public async destroy_batch({ request, response }: HttpContext) {
    const { userId } = request as any
    const { chapterIds } = await batchHistoryValidator.validate(request.all())
    const data = await prisma.history.deleteMany({ where: { userId, chapterId: { in: chapterIds } } })
    return response.json({ code: 200, data })
  }

  public async read_all_chapters({ request, params, response }: HttpContext) {
    const { userId } = request as any
    const { mangaId } = await mangaParamHistoryValidator.validate(params)
    const chapters = await prisma.chapter.findMany({ where: { mangaId } })

    for (const chapter of chapters) {
      await prisma.history.create({
        data: {
          manga: { connect: { mangaId: chapter.mangaId } },
          chapter: { connect: { chapterId: chapter.chapterId } },
          user: { connect: { userId } },
          mediaId: chapter.mediaId,
          chapterName: chapter.chapterName,
        },
      })

      await prisma.latest.upsert({
        where: {
          chapterId_userId: {
            chapterId: chapter.chapterId,
            userId,
          },
        },
        update: {
          chapterId: chapter.chapterId,
          finish: 1,
        },
        create: {
          page: 0,
          finish: 1,
          mangaId: chapter.mangaId,
          chapterId: chapter.chapterId,
          userId,
        },
      })
    }

    return response.json({ code: 200, message: '操作成功', data: null })
  }

  public async unread_all_chapters({ request, params, response }: HttpContext) {
    const { userId } = request as any
    const { mangaId } = await mangaParamHistoryValidator.validate(params)
    await prisma.history.deleteMany({ where: { mangaId, userId } })
    await prisma.latest.deleteMany({ where: { mangaId, userId } })

    return response.json({ code: 200, message: '操作成功', data: null })
  }

  /**
   * 判断章节是否已阅读
   */
  public async chapter_is_read({ request, params, response }: HttpContext) {
    const { userId } = request as any
    const { chapterId } = await chapterParamHistoryValidator.validate(params)
    const history = await prisma.history.findFirst({
      where: { userId, chapterId },
    })
    return response.json({ code: 200, message: '', data: !!history })
  }
}
