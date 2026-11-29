import type { HttpContext } from '@adonisjs/core/http'
import prisma from '#start/prisma'
import { mediaAvailability } from '#services/library_availability_service'
import { TaskPriority } from '#type/index'
import { addTask } from '#services/queue_service'
import { enqueueScopedMetadataRefresh } from '#services/batch_manga_metadata_service'
import { activePath } from '#services/library_visibility'
import { deleteFileRequested } from '#services/physical_delete_service'
import {
  hideLibraryContainer,
  restoreLibraryContainer,
  submitLibraryDeletion,
} from '#services/library_delete_service'
import CreateMediaPosterJob from '#services/create_media_poster_job'
import ScanReportService from '#services/scan/scan_report_service'
import {
  listMediaValidator,
  idParamMediaValidator,
  createMediaValidator,
  updateMediaValidator,
  batchIdsMediaValidator,
} from '#validators/media'

export default class MediaController {
  private reportService = new ScanReportService()

  private async checkAdmin(request: any, response: any): Promise<boolean> {
    const user = (request as any).user
    if (!user || (user.role !== 'admin' && user.mediaPermit !== 'all')) {
      response.status(403).json({ code: 403, message: '无权限', status: 'no permission' })
      return false
    }
    return true
  }

  public async index({ request, response }: HttpContext) {
    const userId = (request as any).userId
    const user = await prisma.user.findUnique({ where: { userId } })
    if (!user) {
      return response.status(401).json({ code: 401, message: '用户不存在', status: 'token error' })
    }
    const isAdmin = user.role === 'admin' || user.mediaPermit === 'all'
    const mediaPermissons =
      (await prisma.mediaPermisson.findMany({
        where: { userId },
        select: { mediaId: true },
      })) || []

    const { page, pageSize, archived } = await listMediaValidator.validate(request.qs())
    if (archived && user.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const where = {
      deleteFlag: archived ? 1 : 0,
      ...(!isAdmin && { mediaId: { in: mediaPermissons.map((item) => item.mediaId) } }),
    }
    const queryParams = {
      ...(page && pageSize && { skip: (page - 1) * pageSize, take: pageSize }),
      where,
    }

    const [list, count] = await Promise.all([
      prisma.media.findMany({
        ...queryParams,
        orderBy: { mediaId: 'desc' },
        include: {
          _count: {
            select: { mangas: { where: { deleteFlag: 0, path: { deleteFlag: 0 } } } },
          },
        },
      }),
      prisma.media.count({ where }),
    ])

    // 将 Prisma 的 _count 映射为 mangaCount 字段
    const availability = await mediaAvailability(list.map(media => media.mediaId))
    const mappedList = list.map((m) => ({
      ...m,
      mangaCount: m._count?.mangas ?? 0,
      availability: availability.get(m.mediaId),
    }))

    return response.json({ code: 200, message: '', list: mappedList, count })
  }

  public async show({ request, params, response }: HttpContext) {
    const userId = (request as any).userId
    const user = await prisma.user.findUnique({ where: { userId } })
    if (!user) {
      return response.status(401).json({ code: 401, message: '用户不存在', status: 'token error' })
    }
    const isAdmin = user.role === 'admin' || user.mediaPermit === 'all'
    const mediaPermissons =
      (await prisma.mediaPermisson.findMany({
        where: { userId },
        select: { mediaId: true },
      })) || []

    const { mediaId } = await idParamMediaValidator.validate(params)

    // 判断是否有权限查看该媒体库
    if (!isAdmin && !mediaPermissons.some((item) => item.mediaId === mediaId)) {
      return response
        .status(403)
        .json({ code: 403, message: '无权限查看', status: 'no permission' })
    }
    const media = await prisma.media.findFirst({ where: { mediaId, deleteFlag: 0 } })
    if (!media) return response.json({ code: 200, message: '', data: null })
    const availability = await mediaAvailability([mediaId])
    return response.json({
      code: 200, message: '', data: { ...media, availability: availability.get(mediaId) },
    })
  }

  public async create({ request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const insertData = await createMediaValidator.validate(request.all())

    let media = null
    media = await prisma.media.findFirst({
      where: { mediaName: insertData.mediaName },
    })

    // 如果存在媒体库则取消删除标识
    if (media) {
      if (media.deleteFlag) {
        media = await restoreLibraryContainer('media', media.mediaId) as typeof media
      }
    } else {
      media = await prisma.media.create({
        data: insertData as any,
      })
    }

    return response.json({ code: 200, message: '新增成功', data: media })
  }

  public async update({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { mediaId } = await idParamMediaValidator.validate(params)
    const modifyData = await updateMediaValidator.validate(request.all())
    const media = await prisma.media.update({
      where: { mediaId },
      data: modifyData as any,
    })
    return response.json({ code: 200, message: '更新成功', data: media })
  }

  public async destroy({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { mediaId } = await idParamMediaValidator.validate(params)
    const deleteFile = deleteFileRequested(request.input('deleteFile'))
    if (deleteFile || deleteFileRequested(request.input('purge'))) {
      const jobs = await submitLibraryDeletion('media', [mediaId], deleteFile)
      if (!jobs.length) return response.status(404).json({ code: 404, message: '媒体库不存在' })
      return response.status(202).json({ code: 200, message: '永久清理已加入队列', taskIds: jobs.map(job => job!.id) })
    }
    const { count } = await hideLibraryContainer('media', [mediaId])
    if (!count) return response.status(404).json({ code: 404, message: '媒体库不存在' })
    return response.json({ code: 200, message: '媒体库已停用' })
  }

  public async destroy_batch({ request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { mediaIds, deleteFile = false, purge = false } = await batchIdsMediaValidator.validate(request.all())
    if (deleteFile || purge) {
      const jobs = await submitLibraryDeletion('media', mediaIds, deleteFile)
      return response.status(202).json({ code: 200, message: '永久清理已加入队列', taskIds: jobs.map(job => job!.id) })
    }
    const data = await hideLibraryContainer('media', mediaIds)
    return response.json({ code: 200, message: '媒体库已停用', data })
  }

  public async restore({ params, request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const { mediaId } = await idParamMediaValidator.validate(params)
    const data = await restoreLibraryContainer('media', mediaId)
    return response.json({ code: 200, message: '媒体库已恢复', data })
  }

  public async poster({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { mediaId } = await idParamMediaValidator.validate(params)
    const posterFile = await new CreateMediaPosterJob({ mediaId }).run()
    if (posterFile) return response.json({ code: 200, message: '生成成功', data: posterFile })
    return response.status(500).json({ code: 500, message: '生成封面失败' })
  }

  public async scan({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { mediaId } = await idParamMediaValidator.validate(params)
    const paths = await prisma.path.findMany({
      where: { mediaId, ...activePath },
    })

    const scanRunIds: number[] = []
    let submitted = 0
    for (const p of paths) {
      const scanRun = await this.reportService.createRun({
        runType: 'media',
        triggerType: 'manual',
        mediaId,
        pathId: p.pathId,
        pathContent: p.pathContent,
      })
      if (scanRun.scanRunId) scanRunIds.push(scanRun.scanRunId)

      const task = await addTask({
        taskName: `scan_path_${p.pathId}`,
        command: 'taskScanPath',
        args: { pathId: p.pathId, scanRunId: scanRun.scanRunId },
        priority: TaskPriority.scan,
      })

      if (!task) {
        await this.reportService.finishFailed(scanRun.scanRunId, '路径正在被扫描，任务未重复提交')
      } else {
        submitted++
      }
    }

    const message = !paths.length
      ? '该媒体库没有在用路径'
      : !submitted ? '该媒体库的路径已有扫描任务，未重复提交' : `已提交 ${submitted} 条路径的扫描任务`
    return response.json({ code: 200, message, data: { scanRunIds } })
  }

  public async reload_meta({ params, request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const { mediaId } = await idParamMediaValidator.validate(params)
    const record = await prisma.media.findUnique({ where: { mediaId, deleteFlag: 0 }, select: { mediaId: true } })
    if (!record) return response.status(404).json({ code: 404, message: '媒体库不存在或已停用' })

    const task = await enqueueScopedMetadataRefresh({ mediaId })
    if (!task) return response.json({ code: 200, message: '该媒体库已有元数据刷新任务，未重复提交' })

    return response.status(202).json({
      code: 202,
      message: '媒体库元数据刷新已加入队列，可在任务管理查看',
      data: { mediaId, taskId: task.id },
    })
  }
}
