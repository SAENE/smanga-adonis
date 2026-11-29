import type { HttpContext } from '@adonisjs/core/http'
import prisma from '#start/prisma'
import { TaskPriority } from '#type/index'
import { addTask } from '#services/queue_service'
import { enqueueScopedMetadataRefresh } from '#services/batch_manga_metadata_service'
import { activePath } from '#services/library_visibility'
import { deleteFileRequested } from '#services/physical_delete_service'
import { hideLibraryContainer, restoreLibraryContainer, submitLibraryDeletion } from '#services/library_delete_service'
import { create_scan_cron } from '#services/cron_service'
import ScanDiscoveryService from '#services/scan/scan_discovery_service'
import ScanReportService from '#services/scan/scan_report_service'
import { get_config } from '#utils/index'
import { normalizeScanConfigJson, ScanConfigError } from '#services/scan/scan_config_service'
import fs from 'fs'
import {
  LibraryPathContext,
  LibraryPathError,
  normalizeRelativeLibraryPath,
} from '#services/library_path_service'
import {
  listPathValidator,
  idParamPathValidator,
  createPathValidator,
  updatePathValidator,
  batchIdsParamPathValidator,
  previewPathValidator,
} from '#validators/path'

export default class PathsController {
  private discoveryService = new ScanDiscoveryService()
  private reportService = new ScanReportService()

  private normalizeScanConfigs(data: any, response: any, allowMissingCustom = false) {
    try {
      if (
        data.scanTemplateKey === 'custom' &&
        !allowMissingCustom &&
        !data.scanTemplateConfig?.trim()
      ) {
        throw new ScanConfigError('选择 custom 时不能为空', 'scanTemplateConfig')
      }
      if (data.scanTemplateConfig !== undefined) {
        data.scanTemplateConfig = normalizeScanConfigJson(data.scanTemplateConfig, 'template')
      }
      if (data.metadataProfileConfig !== undefined) {
        data.metadataProfileConfig = normalizeScanConfigJson(data.metadataProfileConfig, 'metadata')
      }
      return data
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      response.status(422).json({ code: 422, message, status: 'validation failed' })
      return null
    }
  }

  private async checkAdmin(request: any, response: any): Promise<boolean> {
    const user = (request as any).user
    if (!user || (user.role !== 'admin' && user.mediaPermit !== 'all')) {
      response.status(403).json({ code: 403, message: '无权限', status: 'no permission' })
      return false
    }
    return true
  }

  public async index({ request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { mediaId, page, pageSize, archived } = await listPathValidator.validate(request.qs())
    if (archived && (request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const queryParams = {
      ...(page && {
        skip: (page - 1) * (pageSize ?? 10),
        take: pageSize ?? 10,
      }),
      where: {
        ...(mediaId && { mediaId }),
        ...(archived ? { deleteFlag: 1 } : { deleteFlag: 0, media: { deleteFlag: 0 } }),
      },
    }

    const [list, count] = await Promise.all([
      prisma.path.findMany({ ...queryParams, include: { storageRoot: true } }),
      prisma.path.count({ where: queryParams.where }),
    ])

    return response.json({ code: 200, message: '', list, count })
  }

  public async show({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { pathId } = await idParamPathValidator.validate(params)
    const pathInfo = await prisma.path.findUnique({
      where: { pathId, deleteFlag: 0, media: { deleteFlag: 0 } },
      include: { storageRoot: true },
    })
    const data = pathInfo
      ? {
          ...pathInfo,
          resolvedPath: pathInfo.storageRootId && pathInfo.storageRoot?.enabled !== 1
            ? null
            : new LibraryPathContext(pathInfo).resolve(pathInfo.pathContent),
        }
      : null
    return response.json({ code: 200, message: '', data })
  }

  private async buildDiscoveryInputFromPath(pathId: number) {
    const pathInfo = await prisma.path.findUnique({
      where: { pathId },
      include: { media: true, storageRoot: true },
    })

    if (!pathInfo || pathInfo.deleteFlag || pathInfo.media.deleteFlag) return null

    return {
      mediaId: pathInfo.mediaId,
      pathId: pathInfo.pathId,
      pathContent: new LibraryPathContext(pathInfo).scanDirectory(pathInfo.pathContent),
      mediaType: pathInfo.media.mediaType,
      directoryFormat: pathInfo.media.directoryFormat,
      scanTemplateKey: pathInfo.scanTemplateKey,
      scanTemplateConfig: pathInfo.scanTemplateConfig,
      metadataProfileKey: pathInfo.metadataProfileKey,
      metadataProfileConfig: pathInfo.metadataProfileConfig,
      include: pathInfo.include,
      exclude: pathInfo.exclude,
      ignoreHiddenFiles: get_config().scan?.ignoreHiddenFiles === 1,
      isCloudMedia: pathInfo.media.isCloudMedia,
    }
  }

  public async preview({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { pathId } = await idParamPathValidator.validate(params)
    let input
    try {
      input = await this.buildDiscoveryInputFromPath(pathId)
    } catch (error) {
      if (!(error instanceof LibraryPathError)) throw error
      return response.status(422).json({ code: 422, message: error.message })
    }
    if (!input) {
      return response.status(404).json({ code: 404, message: '路径或媒体库不存在' })
    }

    const result = this.discoveryService.discoverPath(input)
    return response.json({ code: 200, message: '', data: result })
  }

  public async preview_unsaved({ request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const validatedData = await previewPathValidator.validate(request.all())
    const data = this.normalizeScanConfigs(validatedData, response)
    if (!data) return
    const media = data.mediaId
      ? await prisma.media.findUnique({ where: { mediaId: data.mediaId } })
      : null

    let physicalPath = data.pathContent
    try {
      if (data.storageRootId) {
        const storageRoot = await prisma.storageRoot.findFirst({
          where: { storageRootId: data.storageRootId, deleteFlag: 0 },
        })
        physicalPath = new LibraryPathContext({
          storageRootId: data.storageRootId,
          storageRoot,
        }).scanDirectory(data.pathContent)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '存储根路径无效'
      return response.status(422).json({ code: 422, message, status: 'validation failed' })
    }

    const result = this.discoveryService.discoverPath({
      mediaId: data.mediaId,
      pathContent: physicalPath,
      mediaType: data.mediaType ?? media?.mediaType ?? 0,
      directoryFormat: data.directoryFormat ?? media?.directoryFormat ?? 0,
      scanTemplateKey: data.scanTemplateKey,
      scanTemplateConfig: data.scanTemplateConfig,
      metadataProfileKey: data.metadataProfileKey,
      metadataProfileConfig: data.metadataProfileConfig,
      include: data.include,
      exclude: data.exclude,
      ignoreHiddenFiles: get_config().scan?.ignoreHiddenFiles === 1,
      isCloudMedia: data.isCloudMedia ?? media?.isCloudMedia ?? 0,
    })

    return response.json({ code: 200, message: '', data: result })
  }

  public async create({ request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    let path = null
    const validatedData = await createPathValidator.validate(request.all())
    const insertData = this.normalizeScanConfigs(validatedData, response)
    if (!insertData) return

    const media = await prisma.media.findFirst({ where: { mediaId: insertData.mediaId, deleteFlag: 0 } })
    if (!media) return response.status(404).json({ code: 404, message: '媒体库不存在或已停用' })

    let physicalPath = insertData.pathContent
    try {
      if (insertData.storageRootId) {
        const storageRoot = await prisma.storageRoot.findFirst({
          where: { storageRootId: insertData.storageRootId, deleteFlag: 0 },
        })
        const context = new LibraryPathContext({
          storageRootId: insertData.storageRootId,
          storageRoot,
        })
        insertData.pathContent = normalizeRelativeLibraryPath(insertData.pathContent)
        physicalPath = context.scanDirectory(insertData.pathContent)
      }
    } catch (error) {
      const message = error instanceof LibraryPathError ? error.message : '存储根路径无效'
      return response.status(422).json({ code: 422, message, status: 'validation failed' })
    }

    // 检查最终解析出的服务器目录是否存在
    if (!fs.existsSync(physicalPath)) {
      return response.status(400).json({ code: 400, message: '路径不存在', data: null })
    }

    path = await prisma.path.findFirst({
      where: {
        pathContent: insertData.pathContent,
        mediaId: insertData.mediaId,
        storageRootId: insertData.storageRootId ?? null,
      },
    })

    if (!path) {
      path = await prisma.path.create({
        data: insertData as any,
      })
    } else if (path?.deleteFlag === 1) {
      path = await restoreLibraryContainer('path', path.pathId) as typeof path
    } else {
      return response.status(400).json({ code: 400, message: '路径已存在', data: path })
    }

    // 添加自动扫描任务
    if (path.autoScan == 1) {
      create_scan_cron()
    }

    const scanRun = await this.reportService.createRun({
      runType: 'incremental',
      triggerType: 'createPath',
      mediaId: path.mediaId,
      pathId: path.pathId,
      pathContent: path.pathContent,
    })

    // 扫描路径
    const task = await addTask({
      taskName: `scan_path_${path.pathId}`,
      command: 'taskScanPath',
      args: { pathId: path.pathId, scanRunId: scanRun.scanRunId },
      priority: TaskPriority.scan,
    })

    if (!task) {
      await this.reportService.finishFailed(scanRun.scanRunId, '路径正在被扫描，任务未重复提交')
    }

    return response.json({
      code: 200,
      message: task ? '新增成功,扫描任务已提交' : '新增成功，但路径正在被扫描，未重复提交',
      data: { ...path, scanRunId: scanRun.scanRunId },
    })
  }

  public async update({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { pathId } = await idParamPathValidator.validate(params)
    const validatedData = await updatePathValidator.validate(request.all())
    const modifyData = this.normalizeScanConfigs(validatedData, response, true)
    if (!modifyData) return
    if (
      modifyData.scanTemplateKey === 'custom' &&
      modifyData.scanTemplateConfig !== undefined &&
      !modifyData.scanTemplateConfig?.trim()
    ) {
      return response.status(422).json({
        code: 422,
        message: 'scanTemplateConfig: 选择 custom 时不能为空',
        status: 'validation failed',
      })
    }
    if (modifyData.scanTemplateKey === 'custom' && modifyData.scanTemplateConfig === undefined) {
      const existing = await prisma.path.findUnique({
        where: { pathId },
        select: { scanTemplateConfig: true },
      })
      if (!existing?.scanTemplateConfig) {
        return response.status(422).json({
          code: 422,
          message: 'scanTemplateConfig: 选择 custom 时不能为空',
          status: 'validation failed',
        })
      }
    }
    const path = await prisma.path.update({
      where: { pathId },
      data: modifyData,
    })

    // 如果路径被更新为自动扫描,则添加自动扫描任务
    if (modifyData.autoScan == 1) {
      create_scan_cron()
    }

    return response.json({ code: 200, message: '更新成功', data: path })
  }

  public async destroy({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { pathId } = await idParamPathValidator.validate(params)
    const deleteFile = deleteFileRequested(request.input('deleteFile'))
    if (deleteFile || deleteFileRequested(request.input('purge'))) {
      const jobs = await submitLibraryDeletion('path', [pathId], deleteFile)
      if (!jobs.length) return response.status(404).json({ code: 404, message: '路径不存在' })
      return response.status(202).json({ code: 200, message: '永久清理已加入队列', taskIds: jobs.map(job => job!.id) })
    }
    const { count } = await hideLibraryContainer('path', [pathId])
    if (!count) return response.status(404).json({ code: 404, message: '路径不存在' })
    return response.json({ code: 200, message: '路径已移除' })
  }

  public async destroy_batch({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { pathIds } = await batchIdsParamPathValidator.validate(params)
    const deleteFile = deleteFileRequested(request.input('deleteFile'))
    if (deleteFile || deleteFileRequested(request.input('purge'))) {
      const jobs = await submitLibraryDeletion('path', pathIds, deleteFile)
      return response.status(202).json({ code: 200, message: '永久清理已加入队列', taskIds: jobs.map(job => job!.id) })
    }
    const data = await hideLibraryContainer('path', pathIds)
    return response.json({ code: 200, message: '路径已移除', data })
  }

  public async restore({ params, request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const { pathId } = await idParamPathValidator.validate(params)
    const data = await restoreLibraryContainer('path', pathId)
    return response.json({ code: 200, message: '路径已恢复', data })
  }

  public async scan({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { pathId } = await idParamPathValidator.validate(params)
    const path = await prisma.path.findFirst({ where: { pathId, deleteFlag: 0, media: { deleteFlag: 0 } } })
    if (!path) {
      return response.status(404).json({ code: 404, message: '路径不存在' })
    }

    const scanRun = await this.reportService.createRun({
      runType: 'incremental',
      triggerType: 'manual',
      mediaId: path.mediaId,
      pathId: path.pathId,
      pathContent: path.pathContent,
    })

    const task = await addTask({
      taskName: `scan_path_${pathId}`,
      command: 'taskScanPath',
      args: { pathId, scanRunId: scanRun.scanRunId },
      priority: TaskPriority.scan,
    })

    if (!task) {
      await this.reportService.finishFailed(scanRun.scanRunId, '路径正在被扫描，任务未重复提交')
    }

    return response.json({
      code: 200,
      message: task ? '扫描任务已提交' : '路径正在被扫描，未重复提交',
      data: { pathId, scanRunId: scanRun.scanRunId },
    })
  }

  public async reload_meta({ params, request, response }: HttpContext) {
    if ((request as any).user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限' })
    }
    const { pathId } = await idParamPathValidator.validate(params)
    const record = await prisma.path.findUnique({ where: { pathId, ...activePath }, select: { pathId: true } })
    if (!record) return response.status(404).json({ code: 404, message: '路径不存在或已停用' })

    const task = await enqueueScopedMetadataRefresh({ pathId })
    if (!task) return response.json({ code: 200, message: '该路径已有元数据刷新任务，未重复提交' })

    return response.status(202).json({
      code: 202,
      message: '已加入元数据刷新队列，可在任务管理查看',
      data: { pathId, taskId: task.id },
    })
  }

  public async re_scan({ params, request, response }: HttpContext) {
    if (!(await this.checkAdmin(request, response))) return

    const { pathId } = await idParamPathValidator.validate(params)
    const path = await prisma.path.findFirst({ where: { pathId, deleteFlag: 0, media: { deleteFlag: 0 } } })
    if (!path) {
      return response.status(404).json({ code: 404, message: '路径不存在' })
    }

    const scanRun = await this.reportService.createRun({
      runType: 'rescan',
      triggerType: 'manual',
      mediaId: path.mediaId,
      pathId: path.pathId,
      pathContent: path.pathContent,
      message: '重新扫描会核对目录内容，并保留仍存在的漫画和阅读数据',
    })

    const task = await addTask({
      taskName: `scan_path_${pathId}`,
      command: 'taskRescanPath',
      args: { pathId, scanRunId: scanRun.scanRunId },
      priority: TaskPriority.scan,
    })

    if (!task) {
      await this.reportService.finishFailed(
        scanRun.scanRunId,
        '路径正在被扫描，未执行删除和重新扫描'
      )
    }

    return response.json({
      code: 200,
      message: task ? '重新扫描任务已提交' : '路径正在被扫描，未重复提交',
      data: { pathId, scanRunId: scanRun.scanRunId },
    })
  }
}
