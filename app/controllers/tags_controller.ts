import { activeManga } from '#services/library_visibility'
import type { HttpContext } from '@adonisjs/core/http'
import prisma from '#start/prisma'
import { resolveLibraryFiles } from '#services/library_file_response'
import type { Prisma, PrismaClient } from '@prisma/client'
import { order_params } from '#utils/index'
import {
  listTagValidator,
  idParamTagValidator,
  createTagValidator,
  updateTagValidator,
  batchIdsParamTagValidator,
  mangaIdParamValidator,
  tagsMangaQueryValidator,
} from '#validators/tag'
import { csvToPositiveIds } from '#validators/shared'

export default class TagsController {
  private async checkAdmin(request: any, response: any): Promise<boolean> {
    const user = (request as any).user
    if (!user || (user.role !== 'admin' && user.mediaPermit !== 'all')) {
      response.status(403).json({ code: 403, message: '无权限', status: 'no permission' })
      return false
    }
    return true
  }

  constructor(private readonly db: PrismaClient = prisma) {}

  private async visibleManga(userId: number): Promise<Prisma.mangaWhereInput | null | undefined> {
    const user = await this.db.user.findUnique({
      where: { userId },
      select: { role: true, mediaPermit: true },
    })
    if (!user) return undefined
    if (user.role === 'admin' || user.mediaPermit === 'all') return activeManga

    const permissions = await this.db.mediaPermisson.findMany({
      where: { userId },
      select: { mediaId: true },
    })
    if (!permissions.length) return null
    return { ...activeManga, mediaId: { in: permissions.map(({ mediaId }) => mediaId) } }
  }

  private async tagReadCounts(visible: Prisma.mangaWhereInput, matchingTags: Prisma.mangaTagWhereInput) {
    const mangas = await this.db.manga.findMany({
      where: { ...visible, mangaTags: { some: matchingTags }, historys: { some: {} } },
      select: {
        _count: { select: { historys: true } },
        mangaTags: { where: matchingTags, select: { tagId: true } },
      },
    })
    const counts = new Map<number, number>()
    for (const { _count, mangaTags } of mangas) {
      for (const { tagId } of mangaTags) {
        counts.set(tagId, (counts.get(tagId) ?? 0) + _count.historys)
      }
    }
    return counts
  }

  public async index({ request, response }: HttpContext) {
    const { page, pageSize = 10, nopage, includeReadCount } = await listTagValidator.validate(request.qs())
    const visible = await this.visibleManga((request as any).userId)
    if (visible === undefined) {
      return response.status(401).json({ code: 401, message: '用户不存在', status: 'token error' })
    }
    if (!visible) return response.json({ code: 200, message: '', list: [], count: 0 })

    const eligible = { manga: visible }
    const where: Prisma.tagWhereInput = visible.mediaId
      ? { OR: [{ mangaTags: { none: {} } }, { mangaTags: { some: eligible } }] }
      : {}
    const paginated = page && !nopage
    const query = {
      where,
      orderBy: { tagId: 'asc' } as const,
      include: { _count: { select: { mangaTags: { where: eligible } } } },
    }
    const [rows, count] = await Promise.all([
      this.db.tag.findMany({
        ...query,
        ...(paginated && { skip: (page - 1) * pageSize, take: pageSize }),
      }),
      paginated ? this.db.tag.count({ where }) : undefined,
    ])
    const readCounts = includeReadCount && rows.length
      ? await this.tagReadCounts(visible, paginated ? { tagId: { in: rows.map(row => row.tagId) } } : {})
      : undefined
    const list = rows.map(({ _count, ...tag }) => ({
      ...tag,
      mangaCount: _count.mangaTags,
      ...(readCounts && { readCount: readCounts.get(tag.tagId) ?? 0 }),
    }))
    if (!paginated) list.sort((a, b) => b.mangaCount - a.mangaCount || a.tagId - b.tagId)
    return response.json({ code: 200, message: '', list, count: count ?? list.length })
  }

  public async show({ params, response }: HttpContext) {
    const { tagId } = await idParamTagValidator.validate(params)
    const tag = await prisma.tag.findUnique({ where: { tagId } })
    return response.json({ code: 200, message: '', data: tag })
  }

  public async create({ request, response }: HttpContext) {
    const user = (request as any).user
    if (!user || user.role !== 'admin') {
      return response
        .status(403)
        .json({ code: 403, message: '仅管理员可以新增标签', status: 'no permission' })
    }

    const { userId } = request as any
    const insertData = await createTagValidator.validate(request.all())
    const tag = await prisma.tag.create({
      data: { ...insertData, userId },
    })
    return response.json({ code: 200, message: '新增成功', data: tag })
  }

  public async update({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { tagId } = await idParamTagValidator.validate(params)
    const modifyData = await updateTagValidator.validate(request.all())
    const tag = await prisma.tag.update({
      where: { tagId },
      data: modifyData,
    })
    return response.json({ code: 200, message: '更新成功', data: tag })
  }

  public async destroy({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { tagId } = await idParamTagValidator.validate(params)
    // 删除关联数据
    await prisma.mangaTag.deleteMany({ where: { tagId } })
    const tag = await prisma.tag.delete({ where: { tagId } })
    return response.json({ code: 200, message: '删除成功', data: tag })
  }

  // 批量删除
  public async destroy_batch({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { tagIds } = await batchIdsParamTagValidator.validate(params)
    // 删除关联数据
    await prisma.mangaTag.deleteMany({
      where: { tagId: { in: tagIds } },
    })
    const deleteResponse = await prisma.tag.deleteMany({
      where: { tagId: { in: tagIds } },
    })
    return response.json({ code: 200, message: '删除成功', data: deleteResponse })
  }

  public async manga_tags({ params, response }: HttpContext) {
    const { mangaId } = await mangaIdParamValidator.validate(params)
    const mangaTags = await prisma.mangaTag.findMany({
      where: { mangaId },
      include: {
        tag: true,
      },
    })

    const list = mangaTags.map((item) => Object.assign(item.tag, { mangaTagId: item.mangaTagId }))

    return response.json({ code: 200, message: '', list, count: list.length })
  }

  public async tags_manga({ request, response }: HttpContext) {
    const query = await tagsMangaQueryValidator.validate(request.qs())
    const page = query.page ?? 1
    const pageSize = query.pageSize ?? 10
    const order = query.order

    // tagIds 支持 CSV 字符串或数组,统一走 shared 工具转正整数数组
    const tagIds = csvToPositiveIds(query.tagIds)
    if (!tagIds.length) {
      return response.status(400).json({ code: 400, message: 'tagIds不能为空' })
    }

    const visible = await this.visibleManga((request as any).userId)
    if (visible === undefined) {
      return response.status(401).json({ code: 401, message: '用户不存在', status: 'token error' })
    }
    if (!visible) return response.json({ code: 200, message: '', list: [], count: 0 })

    const matchingTags = { tagId: { in: tagIds } }
    const tagFilter: Prisma.mangaWhereInput = query.match === 'intersection'
      ? { AND: tagIds.map(tagId => ({ mangaTags: { some: { tagId } } })) }
      : { mangaTags: { some: matchingTags } }
    const where: Prisma.mangaWhereInput = { ...visible, ...tagFilter }
    const primaryOrder = order_params(order || '', 'manga') as Prisma.mangaOrderByWithRelationInput
    const orderBy = [Object.keys(primaryOrder).length ? primaryOrder : { updateTime: 'desc' as const }]
    if (!primaryOrder.mangaId) orderBy.push({ mangaId: 'desc' })

    const [rows, count] = await Promise.all([
      this.db.manga.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          mangaTags: {
            where: matchingTags,
            select: { mangaTagId: true },
            orderBy: { mangaTagId: 'asc' },
            take: 1,
          },
        },
      }),
      this.db.manga.count({ where }),
    ])
    const list = rows.map(({ mangaTags, ...manga }) => ({
      ...manga,
      mangaTagId: mangaTags[0]?.mangaTagId,
    }))
    return response.json({ code: 200, message: '', list: await resolveLibraryFiles(list), count })
  }
}
