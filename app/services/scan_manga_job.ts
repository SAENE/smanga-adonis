import * as fs from 'fs'
import * as path from 'path'
import prisma from '#start/prisma'
import { purgeChapter } from '#services/library_delete_service'
import { Prisma } from '@prisma/client'
import {
  copiedPosterPath,
  path_cache,
  is_img,
  get_config,
  first_image,
  is_directory,
  extensions,
  metaImgKeys,
  find_smanga_meta_folder,
} from '#utils/index'
import { S } from '../utils/convertText.js'
import { extract_cover, extract_metadata } from '#utils/unzip'
import { Unrar } from '#utils/unrar'
import { Un7z } from '#utils/un7z'
import { TaskPriority } from '../type/index.js'
import { addTask } from '#services/queue_service'
import { error_log, insert_manga_scan_log } from '#utils/log'
import { path as sqlPathType, media as sqlMediaType } from '@prisma/client'
import { metaKeyType } from '../type/index.js'
import { comicinfo_transform } from '#utils/meta'
import type { DiscoveredChapter } from './scan/scan_types.js'
import { normalizeMetadataProfile } from './scan/scan_template_service.js'
import { parseMetadataProfileConfig, resolveScanEngine } from './scan/scan_config_service.js'
import type { MetadataProfileConfig, MetadataSource } from './scan/scan_types.js'
import ScanReportService from './scan/scan_report_service.js'
import ScanDiscoveryService from './scan/scan_discovery_service.js'
import { mangaScanInput, scanConfigKey, sourceFingerprint, type MangaScanSnapshot } from './scan/scan_incremental_service.js'
import { LibraryPathContext, type StorageRootLike } from './library_path_service.js'
type PathRecord = sqlPathType & { media: sqlMediaType; storageRoot: StorageRootLike | null }
const logModule = '[manga scan]'

export default class ScanMangaJob {
  private pathId: number
  private pathInfo: PathRecord | null | void = null
  private mediaRecord: sqlMediaType | null | void = null
  private mangaRecord: any
  private chapterRecord: any
  private mangaPath: string
  private storedMangaPath: string
  private mangaName: string
  private parentPath: string
  private cachePath: string = ''
  private nonNumericChapterCounter: number | null = null
  private meta: any = null
  // @ts-ignore - 保留以便后续扫描忽略隐藏文件特性使用
  private ignoreHiddenFiles: boolean
  private tagColor: string
  private isCloudMedia: boolean = false
  private smangaMetaFolder: string = ''
  private alreadyExistManga: boolean = false
  private shouldSmangaMetaUpdate: boolean = true
  private shouldChapterUpdate: boolean = true
  private discoveredChapters: DiscoveredChapter[] = []
  private parsedMetadataConfig: MetadataProfileConfig | null = null
  private scanRunId?: number
  private forceChapterScan: boolean
  private scanState?: MangaScanSnapshot
  private reportService = new ScanReportService()
  private libraryPath = new LibraryPathContext()

  constructor({
    pathId,
    mangaPath,
    mangaName,
    parentPath,
    isCloudMedia,
    chapters,
    scanRunId,
    forceChapterScan = false,
    scanState,
  }: {
    pathId: number
    pathInfo: any
    mediaRecord: any
    mangaPath: string
    mangaName: string
    parentPath: string
    isCloudMedia: boolean
    chapters?: DiscoveredChapter[]
    scanRunId?: number
    forceChapterScan?: boolean
    scanState?: MangaScanSnapshot
  }) {
    this.pathId = pathId
    this.mangaPath = mangaPath
    this.storedMangaPath = mangaPath
    this.mangaName = mangaName
    this.parentPath = parentPath || path.dirname(mangaPath)
    this.isCloudMedia = isCloudMedia
    this.discoveredChapters = Array.isArray(chapters) ? chapters : []
    this.scanRunId = scanRunId
    this.forceChapterScan = forceChapterScan
    this.scanState = scanState

    const config = get_config()
    this.ignoreHiddenFiles = config.scan?.ignoreHiddenFiles === 1
    this.tagColor = config.scan?.defaultTagColor || '#a0d911'
  }

  private normalize_scan_path(filePath: string | null | undefined) {
    return filePath ? path.normalize(filePath) : ''
  }

  private metadata_profile() {
    return normalizeMetadataProfile((this.pathInfo as any)?.metadataProfileKey)
  }

  private metadata_config() {
    if (!this.parsedMetadataConfig) {
      this.parsedMetadataConfig = parseMetadataProfileConfig(
        (this.pathInfo as any)?.metadataProfileConfig,
        this.metadata_profile()
      )
    }
    return this.parsedMetadataConfig
  }

  private metadata_source_enabled(source: MetadataSource) {
    return this.metadata_config().sources.includes(source)
  }

  private metadata_file_within_limit(filePath: string) {
    return fs.statSync(filePath).size <= this.metadata_config().maxFileBytes
  }

  private has_series_metadata() {
    return is_directory(this.mangaPath) && fs.existsSync(path.join(this.mangaPath, 'series.json'))
  }

  private preferred_manga_metadata_source(): 'smanga' | 'series-json' | null {
    const available = {
      'smanga': Boolean(this.smangaMetaFolder) && this.metadata_source_enabled('smanga'),
      'series-json': this.has_series_metadata() && this.metadata_source_enabled('series-json'),
    }
    for (const source of this.metadata_config().precedence) {
      if ((source === 'smanga' || source === 'series-json') && available[source]) return source
    }
    return available.smanga ? 'smanga' : available['series-json'] ? 'series-json' : null
  }

  private should_scan_smanga_meta() {
    return this.metadata_source_enabled('smanga')
  }

  private should_scan_series_meta() {
    return this.metadata_source_enabled('series-json')
  }

  private should_scan_comicinfo_meta() {
    return this.metadata_source_enabled('comicinfo')
  }

  private async scan_discovered_chapters(
    mangaInsert: Prisma.mangaCreateInput,
    subTitle: string,
    reloadCover: number
  ) {
    const pathId = this.pathId
    const mangaPath = this.mangaPath

    if (!this.mangaRecord) {
      mangaInsert.chapterCount = this.discoveredChapters.length || 1
      this.mangaRecord = await prisma.manga.create({ data: mangaInsert })
    }

    await this.meta_scan()
    await this.meta_scan_series()

    if (!this.mangaRecord.mangaCover || this.shouldSmangaMetaUpdate || reloadCover) {
      await this.manga_poster(mangaPath)
    }

    if (!this.shouldChapterUpdate) {
      return
    }

    const chapterList = this.discoveredChapters
    const chapterListSql: any = await prisma.chapter.findMany({
      where: { mangaId: this.mangaRecord.mangaId },
    })

    const newChapterList = chapterList.filter((item: any) => {
      return !chapterListSql.some(
        (sqlItem: any) =>
          this.normalize_scan_path(sqlItem.chapterPath) ===
          this.normalize_scan_path(this.libraryPath.toStored(item.chapterPath))
      )
    })
    const delChapterList = chapterListSql.filter((item: any) => {
      return !chapterList.some(
        (scanItem: any) =>
          this.normalize_scan_path(this.libraryPath.toStored(scanItem.chapterPath)) ===
          this.normalize_scan_path(item.chapterPath)
      )
    })

    for (let index = 0; index < newChapterList.length; index++) {
      const item = newChapterList[index]
      let chapterSubTitle = item.chapterName || subTitle
      if (/[\u4e00-\u9fa5]/.test(item.chapterName)) {
        const sName = S.t2s(item.chapterName)
        const tName = S.s2t(item.chapterName)
        chapterSubTitle = `${sName}/${tName}`
      }

      const chapterInsert: Prisma.chapterCreateInput = {
        manga: {
          connect: {
            mangaId: this.mangaRecord.mangaId,
          },
        },
        media: {
          connect: {
            mediaId: this.mediaRecord!.mediaId,
          },
        },
        pathId,
        chapterName: item.chapterName,
        chapterPath: this.libraryPath.toStored(item.chapterPath),
        browseType: this.mediaRecord!.browseType,
        subTitle: chapterSubTitle,
        chapterType: item.chapterType,
        chapterNumber: this.chapter_index(item.chapterName),
      }

      try {
        this.chapterRecord = await prisma.chapter.create({ data: chapterInsert })
      } catch (e) {
        throw new Error(`章节插入失败: ${item.chapterName}`, { cause: e })
      }

      if (!this.chapterRecord.chapterCover || reloadCover) {
        await this.chapter_poster(item.chapterPath)
      }

      await this.meta_scan_comicinfo()
    }

    for (let index = 0; index < delChapterList.length; index++) {
      const element = delChapterList[index]
      await purgeChapter(element.chapterId, false, pathId)
    }

    if (newChapterList.length || delChapterList.length) {
      await prisma.manga.update({
        data: {
          updateTime: new Date(),
          chapterCount: chapterList.length,
        },
        where: { mangaId: this.mangaRecord.mangaId },
      })
    }

    await insert_manga_scan_log({
      mangaId: this.mangaRecord.mangaId,
      mangaName: this.mangaRecord.mangaName,
      newChapters: newChapterList.length,
    })
  }

  async run() {
    await this.runInternal()
    await this.recordScanState()
    await this.reportService.recordMangaCompleted(this.scanRunId, this.mangaName, this.storedMangaPath)
  }

  private async recordScanState() {
    if (!this.mangaRecord || this.mangaRecord.pathId !== this.pathId) return
    const mangaId: number = this.mangaRecord.mangaId
    const snapshot = this.scanState
    if (!snapshot) {
      if (this.forceChapterScan) await prisma.mangaScanState.deleteMany({ where: { mangaId } })
      return
    }

    const stat = await fs.promises.stat(this.mangaPath)
    if (sourceFingerprint(stat) !== snapshot.fingerprint) return
    const chapterCount = this.discoveredChapters.length || await prisma.chapter.count({
      where: { mangaId, deleteFlag: 0 },
    })
    const checkedAt = new Date(snapshot.checkedAt)
    const data = { ...snapshot, chapterCount, checkedAt }
    const where = { mangaId, checkedAt: { lte: checkedAt } }
    const updated = await prisma.mangaScanState.updateMany({ where, data })
    if (updated.count) return
    try {
      await prisma.mangaScanState.create({ data: { ...data, mangaId } })
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
      await prisma.mangaScanState.updateMany({ where, data })
    }
  }

  private async runInternal() {
    const pathId = this.pathId
    this.pathInfo = await prisma.path
      .findUnique({ where: { pathId }, include: { media: true, storageRoot: true } })
      .catch(async (e) => {
        await error_log(logModule, e.message)
      })
    this.mediaRecord = this.pathInfo?.media
    const mangaName = this.mangaName
    const reloadCover = get_config()?.scan?.reloadCover ?? 0

    if (!this.pathInfo || this.pathInfo.deleteFlag === 1) {
      await error_log(logModule, `pathId ${pathId}路径不存在`)
      throw new Error(`pathId ${pathId} 路径不存在`)
    }

    if (!this.mediaRecord || this.mediaRecord.deleteFlag) {
      error_log(logModule, `pathId ${pathId}媒体库不存在`)
      throw new Error(`pathId ${pathId} 媒体库不存在`)
    }

    this.libraryPath = new LibraryPathContext(this.pathInfo)
    const storedMangaPath = this.storedMangaPath
    const parentPath = this.parentPath
    const mangaPath = this.libraryPath.resolve(storedMangaPath)
    this.mangaPath = mangaPath
    this.parentPath = this.libraryPath.resolve(parentPath)
    this.discoveredChapters = this.discoveredChapters.map(chapter => ({
      ...chapter,
      chapterPath: this.libraryPath.resolve(chapter.chapterPath),
    }))
    if (this.libraryPath.usesStorageRoot && !fs.existsSync(mangaPath)) {
      throw new Error('漫画文件不存在或挂载尚未就绪')
    }

    if (this.scanState || this.forceChapterScan) {
      const engine = resolveScanEngine()
      const input = mangaScanInput(
        this.libraryPath.resolve(this.pathInfo.pathContent),
        this.pathInfo, this.mediaRecord, engine, this.ignoreHiddenFiles
      )
      if (this.scanState) {
        const currentKey = scanConfigKey([input, this.pathInfo.storageRootId])
        const stat = await fs.promises.stat(mangaPath)
        if (currentKey !== this.scanState.scanKey || sourceFingerprint(stat) !== this.scanState.fingerprint) {
          throw new Error('排队期间漫画或扫描配置发生变化，请重新扫描')
        }
      } else if (engine !== 'legacy' || this.mediaRecord.mediaType === 1) {
        const discovery = new ScanDiscoveryService().discoverPath({
          ...input,
          scanTemplateKey: engine === 'legacy' ? 'legacy' : input.scanTemplateKey,
          mangaTarget: mangaPath,
        })
        const manga = discovery.mangas[0]
        if (!discovery.ok || !discovery.filesystemComplete || !manga) {
          throw new Error('未能完整识别这部漫画的章节，请检查漫画目录和扫描模板')
        }
        this.discoveredChapters = manga.chapters
      }
    }

    this.cachePath = path_cache()

    // 检查漫画是否有 smanga 元数据文件夹
    this.smangaMetaFolder = find_smanga_meta_folder(this.mangaPath)

    // 更新路径扫描时间
    if (!this.scanState) {
      await prisma.path
        .update({ where: { pathId }, data: { lastScanTime: new Date() } })
        .catch(async (e) => {
          await error_log(logModule, e.message)
        })
    }

    let mangaInsert: Prisma.mangaCreateInput

    // 判断名称是否有中文 将标题繁简体转换后写入副标题,用于检索
    let subTitle = mangaName
    if (/[\u4e00-\u9fa5]/.test(mangaName)) {
      const sName = S.t2s(mangaName)
      const tName = S.s2t(mangaName)
      subTitle = `${sName}/${tName}`
    }

    // 漫画插入数据
    mangaInsert = {
      media: {
        connect: {
          mediaId: this.mediaRecord.mediaId,
        },
      },
      path: {
        connect: {
          pathId,
        },
      },
      mangaName,
      subTitle,
      parentPath,
      mangaPath: storedMangaPath,
      mangaCover: '',
      browseType: this.mediaRecord.browseType,
      direction: this.mediaRecord.direction,
      chapterCount: 1,
      mangaNumber: this.manga_number(mangaName),
    }

    // 检查库中是否存在此漫画
    this.mangaRecord = await prisma.manga.findFirst({
      where: {
        mangaPath: storedMangaPath,
        ...(this.libraryPath.usesStorageRoot ? { pathId } : { mediaId: this.pathInfo.mediaId }),
      },
    })

    if (this.mangaRecord?.deleteFlag) return
    if (this.mangaRecord) {
      this.alreadyExistManga = true
      this.shouldSmangaMetaUpdate = await this.should_smanga_meta_update()
      this.shouldChapterUpdate = this.forceChapterScan || await this.should_chapter_update()
    }

    if (this.discoveredChapters.length) {
      await this.scan_discovered_chapters(mangaInsert, subTitle, reloadCover)
      return
    }

    if (this.mediaRecord.mediaType == 1) {
      /**
       * 当漫画类型为单本漫画
       */

      // 漫画已存在 跳过此漫画
      if (this.mangaRecord) {
        return
      }

      mangaInsert.chapterCount = 1

      this.mangaRecord = await prisma.manga.create({ data: mangaInsert })

      // 扫描元数据
      await this.meta_scan()
      await this.meta_scan_series()

      // 更新漫画封面
      if (!this.mangaRecord.mangaCover || this.shouldSmangaMetaUpdate || reloadCover) {
        await this.manga_poster(mangaPath)
      }

      const chapterInsert: Prisma.chapterCreateInput = {
        manga: {
          connect: {
            mangaId: this.mangaRecord.mangaId,
          },
        },
        media: {
          connect: {
            mediaId: this.mediaRecord.mediaId,
          },
        },
        pathId,
        chapterName: mangaName,
        chapterPath: storedMangaPath,
        browseType: this.mediaRecord.browseType,
        subTitle: subTitle,
        chapterType: this.compress_type(mangaPath),
      }

      this.chapterRecord = await prisma.chapter.create({ data: chapterInsert })
      if (!this.chapterRecord) {
        console.log('章节插入失败', mangaName)
        return
      }

      // 获取封面图
      if (!this.chapterRecord.chapterCover || reloadCover) {
        await this.chapter_poster(mangaPath)
      }

      // 扫描元数据
      await this.meta_scan_comicinfo()

      // 讲漫画扫描成果写入日志
      await insert_manga_scan_log({
        mangaId: this.mangaRecord.mangaId,
        mangaName: this.mangaRecord.mangaName,
        newChapters: 1,
      })
    } else {
      /**
       * 当漫画类型为连载漫画
       */

      // 库中不存在则新增
      if (!this.mangaRecord) {
        this.mangaRecord = await prisma.manga.create({ data: mangaInsert })
      }

      // 扫描元数据
      await this.meta_scan()
      await this.meta_scan_series()

      if (!this.mangaRecord.mangaCover || this.shouldSmangaMetaUpdate || reloadCover) {
        await this.manga_poster(mangaPath)
      }

      // 漫画未更新
      if (!this.shouldChapterUpdate) {
        return
      }

      // 扫描目录结构获取章节列表
      let chapterList = await this.scan_path(mangaPath)
      let chapterListSql: any = await prisma.chapter.findMany({
        where: { mangaId: this.mangaRecord.mangaId },
      })

      const newChapterList = chapterList.filter((item: any) => {
        return !chapterListSql.some(
          (sqlItem: any) =>
            this.normalize_scan_path(sqlItem.chapterPath) ===
            this.normalize_scan_path(this.libraryPath.toStored(item.chapterPath))
        )
      })
      const delChapterList = chapterListSql.filter((item: any) => {
        return !chapterList.some(
          (scanItem: any) =>
            this.normalize_scan_path(this.libraryPath.toStored(scanItem.chapterPath)) ===
            this.normalize_scan_path(item.chapterPath)
        )
      })

      for (let index = 0; index < newChapterList.length; index++) {
        const item = newChapterList[index]
        // 检测有无中文 将标题繁简体转换后写入副标题,用于检索
        let subTitle = item.chapterName
        if (/[\u4e00-\u9fa5]/.test(item.chapterName)) {
          const sName = S.t2s(item.chapterName)
          const tName = S.s2t(item.chapterName)
          subTitle = `${sName}/${tName}`
        }

        const chapterInsert: Prisma.chapterCreateInput = {
          manga: {
            connect: {
              mangaId: this.mangaRecord.mangaId,
            },
          },
          media: {
            connect: {
              mediaId: this.mediaRecord.mediaId,
            },
          },
          pathId,
          chapterName: item.chapterName,
          chapterPath: this.libraryPath.toStored(item.chapterPath),
          browseType: this.mediaRecord.browseType,
          subTitle: subTitle,
          chapterType: this.compress_type(item.chapterPath),
          chapterNumber: this.chapter_index(item.chapterName),
        }

        try {
          this.chapterRecord = await prisma.chapter.create({ data: chapterInsert })
        } catch (e) {
          throw new Error(`章节插入失败: ${item.chapterName}`, { cause: e })
        }

        // 获取封面图
        if (!this.chapterRecord.chapterCover || reloadCover) {
          await this.chapter_poster(item.chapterPath)
        }

        // 扫描元数据
        await this.meta_scan_comicinfo()
      }

      for (let index = 0; index < delChapterList.length; index++) {
        const element = delChapterList[index]
        await purgeChapter(element.chapterId, false, pathId)
      }

      if (newChapterList.length || delChapterList.length) {
        // 更新漫画更新时间
        await prisma.manga.update({
          data: { updateTime: new Date() },
          where: { mangaId: this.mangaRecord.mangaId },
        })
      }

      // 讲漫画扫描成果写入日志
      if (newChapterList.length) {
        await insert_manga_scan_log({
          mangaId: this.mangaRecord.mangaId,
          mangaName: this.mangaRecord.mangaName,
          newChapters: newChapterList.length,
        })
      }

      if (delChapterList.length) {
        await insert_manga_scan_log({
          mangaId: this.mangaRecord.mangaId,
          mangaName: this.mangaRecord.mangaName,
          newChapters: delChapterList.length * -1,
        })
      }

      if (!newChapterList.length && !delChapterList.length) {
        await insert_manga_scan_log({
          mangaId: this.mangaRecord.mangaId,
          mangaName: this.mangaRecord.mangaName,
          newChapters: 0,
        })
      }
      // 更新章节数量
      await prisma.manga.update({
        where: { mangaId: this.mangaRecord.mangaId },
        data: { chapterCount: chapterList.length },
      })

      // 更新漫画更新时间 当且仅当章节数量增加时
      if (this.mangaRecord?.chapterCount && chapterList.length > this.mangaRecord.chapterCount) {
        await prisma.manga.update({
          where: { mangaId: this.mangaRecord.mangaId },
          data: { chapterUpdate: new Date() },
        })
      }
    }
  }

  /**
   * 判断是否需要更新元数据
   * @returns 是否需要更新元数据
   */
  async should_smanga_meta_update() {
    // 没有元数据文件夹 则不需要更新元数据
    if (!this.smangaMetaFolder) return false

    // 获取最新meta的更新时间
    const latestMeta = await prisma.meta.findFirst({
      where: {
        mangaId: this.mangaRecord.mangaId,
      },
      orderBy: {
        updateTime: 'desc',
      },
    })

    // 没有最新meta 则需要重新扫描
    if (!latestMeta) return true

    // 如果最新meta的更新时间 大于 meta文件夹更新时间 则不需要重新扫描
    if (latestMeta) {
      const latestMetaUpdateTime = latestMeta.updateTime
      const smangaMetaFolderUpdateTime = fs.statSync(this.smangaMetaFolder).mtime
      return smangaMetaFolderUpdateTime > latestMetaUpdateTime
    }

    // 没有最新meta 则需要重新扫描
    return true
  }

  /**
   * 判断是否需要更新章节
   * @returns 是否需要更新章节
   */
  async should_chapter_update() {
    // 获取最新章节的更新时间
    const latestChapter = await prisma.chapter.findFirst({
      where: {
        mangaId: this.mangaRecord.mangaId,
      },
      orderBy: {
        updateTime: 'desc',
      },
    })

    // 如果最新章节的更新时间 大于 章节文件夹更新时间 则不需要重新扫描
    if (latestChapter) {
      const latestChapterUpdateTime = latestChapter.updateTime
      if (!fs.existsSync(this.mangaPath)) {
        throw new Error('漫画路径不存在')
      }
      const mangaFolderUpdateTime = fs.statSync(this.mangaPath).mtime
      return mangaFolderUpdateTime > latestChapterUpdateTime
    }

    // 没有最新章节 则需要重新扫描
    return true
  }

  /**
   *
   * @param recasn 是否重新扫描元数据
   * @returns
   */
  async meta_scan() {
    if (!this.should_scan_smanga_meta()) return false
    if (this.preferred_manga_metadata_source() !== 'smanga') return false
    if (this.alreadyExistManga && !this.metadata_config().overwriteExisting) return false

    // 没有元数据文件
    if (!this.smangaMetaFolder) return false

    // 判断是否需要更新元数据
    if (!this.shouldSmangaMetaUpdate) return false

    const dirMeta = this.smangaMetaFolder

    const infoFile = path.join(dirMeta, 'info.json')
    const metaFile = path.join(dirMeta, 'meta.json')
    // 为兼容老的元数据文件 允许文件名为info
    let targetMetaFile = ''
    if (fs.existsSync(infoFile)) {
      targetMetaFile = infoFile
    } else if (fs.existsSync(metaFile)) {
      targetMetaFile = metaFile
    }

    if (fs.existsSync(targetMetaFile)) {
      if (!this.metadata_file_within_limit(targetMetaFile)) {
        await error_log(logModule, `元数据文件超过大小限制: ${targetMetaFile}`)
        return false
      }
      const rawData = fs.readFileSync(targetMetaFile, 'utf-8')
      const info = JSON.parse(rawData)
      // 新元数据读取并解析成功后再清理旧记录，避免损坏文件导致既有元数据丢失。
      await this.clear_manga_meta()
      this.meta = info
      // 一般性元数据
      const keys = Object.keys(info)
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index]
        const value = info[key]
        if (Object.keys(metaKeyType).includes(key)) {
          try {
            await prisma.meta.create({
              data: {
                manga: {
                  connect: {
                    mangaId: this.mangaRecord.mangaId,
                  },
                },
                metaName: key,
                metaContent: String(value),
              },
            })
          } catch (e) {
            console.log(e)
          }
        }
      }

      // 插入标签
      const tags: string[] = info?.tags || []
      await this.tag_insert(tags)

      // banner,thumbnail,character
      const metaFiles = fs.readdirSync(dirMeta)
      const characters = info?.character || []

      for (let index = 0; index < metaFiles.length; index++) {
        const file = metaFiles[index]
        const filePath = path.join(dirMeta, file)
        if (!is_img(file)) continue

        // 获取不带扩展名的基础名称
        const baseName = path.basename(file, path.extname(file))
        let metaName = baseName.replace(/\d/g, '')
        let metaContent = null
        let description = null
        if (!metaImgKeys.includes(metaName)) {
          const char = characters.find((char: any) => char.name === file)
          if (!char) continue
          metaName = 'character'
          metaContent = char.name
          description = char.description || ''
        }

        await prisma.meta.create({
          data: {
            manga: {
              connect: {
                mangaId: this.mangaRecord.mangaId,
              },
            },
            metaName,
            metaContent,
            description,
            metaFile: this.libraryPath.toStoredDataPath(filePath),
          },
        })
      }

      // 更新章节顺序
      const chapters = info?.chapters || []
      for (let index = 0; index < chapters.length; index++) {
        const chapter: any = chapters[index]
        const title = chapter.title || chapter.name
        await prisma.chapter.updateMany({
          where: {
            mangaId: this.mangaRecord.mangaId,
            chapterName: title,
          },
          data: {
            chapterNumber: index.toString().padStart(5, '0'),
          },
        })
      }
    }
  }

  /**
   * 扫描 series.json 元数据
   * @returns
   */
  async meta_scan_series() {
    if (!this.should_scan_series_meta()) return false
    if (this.preferred_manga_metadata_source() !== 'series-json') return false
    if (this.alreadyExistManga && !this.metadata_config().overwriteExisting) return false

    // 云漫画不扫描 series.json
    if (this.isCloudMedia) return
    const mangaPath = this.mangaPath
    if (!is_directory(mangaPath)) return

    const fils = fs.readdirSync(mangaPath)
    const series = fils.find((file) => file === 'series.json')
    if (!series) return

    const seriesFile = path.join(mangaPath, series)
    if (!this.metadata_file_within_limit(seriesFile)) {
      await error_log(logModule, `元数据文件超过大小限制: ${seriesFile}`)
      return false
    }
    const rawData = fs.readFileSync(seriesFile, 'utf-8')
    const jsonParse = JSON.parse(rawData)
    await this.clear_manga_meta()
    this.meta = jsonParse?.metadata ? jsonParse.metadata : jsonParse

    if (this.meta?.tags) {
      const tags: string[] =
        typeof this.meta.tags === 'string' ? this.meta.tags.split(',') : this.meta.tags
      await this.tag_insert(tags)
    }

    if (this.meta?.authors) {
      await this.prisma_meta_insert('author', this.meta.authors)
    }

    if (this.meta?.name) {
      await this.prisma_meta_insert('title', this.meta.name)
    }

    if (this.meta?.alias) {
      await this.prisma_meta_insert('subTitle', this.meta.alias)
    }

    if (this.meta?.description_text) {
      await this.prisma_meta_insert('describe', this.meta.description_text)
    }

    if (this.meta?.year) {
      await this.prisma_meta_insert(metaKeyType.publishDate, String(this.meta.year))
    }

    if (this.meta?.publisher) {
      await this.prisma_meta_insert(metaKeyType.publisher, this.meta.publisher)
    }

    if (this.meta?.status) {
      await this.prisma_meta_insert(metaKeyType.status, this.meta.status)
    }
  }

  /**
   * 清除漫画元数据
   */
  async clear_manga_meta() {
    await prisma.meta.deleteMany({
      where: {
        mangaId: this.mangaRecord.mangaId,
        chapterId: null,
      },
    })
  }

  /**
   * 清除章节元数据
   */
  async clear_chapter_meta() {
    await prisma.meta.deleteMany({
      where: {
        mangaId: this.mangaRecord.mangaId,
        chapterId: this.chapterRecord.chapterId,
      },
    })
  }

  async tag_insert(tags: any[]) {
    for (let tag of tags) {
      // 系统标签保持唯一性,用户标签不做唯一性限制
      // 扫描时确认没有同名系统标签,没有则创建
      const tagName = typeof tag === 'object' ? tag.name : tag
      let tagRecord = await prisma.tag.findFirst({
        where: { tagName: tagName, userId: 0 },
      })
      if (!tagRecord) {
        tagRecord = await prisma.tag.create({
          data: {
            tagName: tagName,
            tagColor: this.tagColor,
            userId: 0,
          },
        })
      }

      const mangaTagRecord = await prisma.mangaTag.findFirst({
        where: {
          mangaId: this.mangaRecord.mangaId,
          tagId: tagRecord.tagId,
        },
      })

      if (!mangaTagRecord) {
        await prisma.mangaTag
          .create({
            data: {
              mangaId: this.mangaRecord.mangaId,
              tagId: tagRecord.tagId,
            },
          })
          .catch((e) => {
            console.log('标签插入失败', e)
          })
      }
    }
  }

  /**
   * 向数据库中插入元数据
   * @param key 元数据名称
   * @param value 元数据值
   */
  async prisma_meta_insert(key: string, value: string) {
    await prisma.meta.create({
      data: {
        manga: {
          connect: {
            mangaId: this.mangaRecord.mangaId,
          },
        },
        metaName: key,
        metaContent: value,
      },
    })
  }

  /**
   * 扫描目录获取章节列表
   * @param dir 目录路径
   * @returns 章节列表
   */
  async scan_path(dir: string) {
    // 检查是否为文件夹
    if (!fs.statSync(dir).isDirectory()) {
      console.log('指定非目录文件,请检查 媒体库类型 设置')
      return []
    }

    let folderList = fs.readdirSync(dir)
    let chapterList: any = []

    folderList = folderList.filter((item) => {
      // 排除. .. 文件夹
      if (item === '.' || item === '..') {
        return false
      }

      // 排除隐藏文件
      if (this.ignoreHiddenFiles && /^\./.test(item)) {
        return false
      }

      return true
    })

    folderList.forEach((item) => {
      const itemPath = path.join(dir, item)
      const fileName = item
      // 文件夹章节 全名作为章节名
      let chapterName = fileName
      const chapterPath = itemPath

      // 如果不是目录
      let type = 'img'
      if (!fs.statSync(itemPath).isDirectory()) {
        // 文件章节 获取其基础名称作为章节名
        chapterName = path.basename(item, path.extname(item))
        if (/(.cbr|.cbz|.zip|.epub)$/.test(itemPath)) {
          type = 'zip'
        } else if (/.7z$/i.test(itemPath)) {
          type = '7z'
        } else if (/.rar$/i.test(itemPath)) {
          type = 'rar'
        } else if (/.pdf$/i.test(itemPath)) {
          type = 'pdf'
        } else {
          return
        }
      }

      chapterList.push({ chapterName, chapterPath, fileName, chapterType: type })
    })

    return chapterList
  }

  /**
   * 扫描章节封面
   * @param dir 章节目录
   * @returns 封面路径
   */
  async chapter_poster(dir: string) {
    const posterName = copiedPosterPath('chapter', this.chapterRecord.chapterId)
    // 压缩目标图片大小
    const maxSizeKB = get_config()?.compress?.poster || 300
    // 是否在压缩包内找到封面
    let hasPosterInZip = false
    // 源封面
    let sourcePoster = ''
    // 检索平级目录封面图片
    const dirOutExt = dir.replace(/(.cbr|.cbz|.zip|.7z|.epub|.rar|.pdf)$/i, '')

    if (this.isCloudMedia) {
      const metaChapterCover = this.smangaMetaFolder && path.join(this.smangaMetaFolder, 'chapter-cover.jpg')
      // 同级别目录封面
      const sidePoster = dirOutExt + '.jpg'
      // 漫画文件夹内部封面
      const picPath = path.join(dir, 'cover.jpg')

      if (fs.existsSync(metaChapterCover)) {
        sourcePoster = metaChapterCover
      } else if (fs.existsSync(sidePoster)) {
        sourcePoster = sidePoster
      } else if (fs.existsSync(picPath)) {
        sourcePoster = picPath
      } else {
        // 这几种都没有,网盘库不再检测其他封面
        return ''
      }
    }

    if (!this.isCloudMedia && !sourcePoster) {
      const extensions = ['.png', '.PNG', '.jpg', '.jpeg', '.JPG', '.webp', '.WEBP']
      extensions.some((ext) => {
        const picPath = dirOutExt + ext
        if (fs.existsSync(picPath)) {
          sourcePoster = picPath
          return true
        }
      })
    }

    // 都没有找到返回空
    if (!this.isCloudMedia && !sourcePoster && this.chapterRecord.chapterType === 'img') {
      sourcePoster = first_image(dir)
    }

    if (
      !this.isCloudMedia &&
      !sourcePoster &&
      ['zip', 'rar', '7z'].includes(this.chapterRecord.chapterType)
    ) {
      // 解压缩获取封面
      const cachePoster = `${this.cachePath}/smanga_cache_${this.chapterRecord.chapterId}.jpg`

      if (this.chapterRecord.chapterType === 'zip') {
        hasPosterInZip = await extract_cover(dir, cachePoster)
        if (hasPosterInZip) {
          sourcePoster = cachePoster
        }
      } else if (this.chapterRecord.chapterType === 'rar') {
        const unrar = new Unrar(dir, cachePoster)
        hasPosterInZip = await unrar.extract_first_image_order(dir, cachePoster)
        if (hasPosterInZip) {
          sourcePoster = cachePoster
        }
      } else if (this.chapterRecord.chapterType === '7z') {
        const un7z = new Un7z(dir, cachePoster)
        const image = await un7z.first_image_7z(dir, this.cachePath)
        if (image) {
          hasPosterInZip = true
          sourcePoster = `${this.cachePath}/${image}`
        }
        // 7z
      }
    }

    // 未找到封面
    if (!sourcePoster) return ''

    // 网盘封面只登记来源，由读图请求生成本地缩略图。
    const copyPoster =
      !this.isCloudMedia && (hasPosterInZip || fs.statSync(sourcePoster).size > maxSizeKB * 1024)

    // 写入漫画与章节封面
    const storedSourcePoster = this.libraryPath.toStoredDataPath(sourcePoster)
    await prisma.chapter.update({
      where: { chapterId: this.chapterRecord.chapterId },
      data: { chapterCover: copyPoster ? posterName : storedSourcePoster },
    })
    this.chapterRecord.chapterCover = copyPoster ? posterName : storedSourcePoster

    if (!this.mangaRecord.mangaCover) {
      // 直接使用update的返回值会丢失id 才用补充赋值的形式补全数据
      await prisma.manga.update({
        where: { mangaId: this.mangaRecord.mangaId },
        data: { mangaCover: copyPoster ? posterName : storedSourcePoster },
      })
      this.mangaRecord.mangaCover = copyPoster ? posterName : storedSourcePoster
    }

    // 复制封面到poster目录 使用单独任务队列
    if (copyPoster) {
      await this.copy_poster(sourcePoster, posterName, maxSizeKB)
    }

    return copyPoster ? posterName : sourcePoster
  }

  /**
   * 扫描漫画封面
   * @param dir 漫画目录
   * @returns 封面路径
   */
  async manga_poster(dir: string) {
    const posterName = copiedPosterPath('manga', this.mangaRecord.mangaId)
    // 压缩目标图片大小
    const maxSizeKB = get_config()?.compress?.poster ?? 300
    // 源封面
    let sourcePoster = ''
    const dirOutExt = dir.replace(/(.cbr|.cbz|.zip|.7z|.epub|.rar|.pdf)$/i, '')

    // 如果是网盘库 简化封面检索逻辑
    if (this.isCloudMedia) {
      // 元数据封面
      const metaMangaCover = this.smangaMetaFolder && path.join(this.smangaMetaFolder, 'cover.jpg')
      // 同级别目录封面
      const sidePoster = dirOutExt + '.jpg'
      // 漫画文件夹内部封面
      const picPath = path.join(dir, 'cover.jpg')
      if (fs.existsSync(metaMangaCover)) {
        sourcePoster = metaMangaCover
      } else if (fs.existsSync(sidePoster)) {
        sourcePoster = sidePoster
      } else if (fs.existsSync(picPath)) {
        // 漫画文件夹内部封面
        sourcePoster = picPath
      } else {
        // 这几样都没有 网盘库不再检测其他类型的封面
        return ''
      }
    }

    // 检索元数据目录封面图片
    if (!sourcePoster && fs.existsSync(this.smangaMetaFolder)) {
      extensions.some((ext) => {
        const picPath = path.join(this.smangaMetaFolder, 'cover' + ext)
        if (fs.existsSync(picPath)) {
          sourcePoster = picPath
          return true
        }
      })
    }

    // 检索平级目录封面图片
    if (!sourcePoster) {
      extensions.some((ext) => {
        const picPath = dirOutExt + ext
        if (fs.existsSync(picPath)) {
          sourcePoster = picPath
          return true
        }
      })
    }

    // 检索漫画文件夹内的封面图片
    if (!sourcePoster && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      extensions.some((ext) => {
        const picPath = path.join(dir, 'cover' + ext)
        if (fs.existsSync(picPath)) {
          sourcePoster = picPath
          return true
        }
      })
    }

    if (!sourcePoster) return ''

    const copyPoster = !this.isCloudMedia && fs.statSync(sourcePoster).size > maxSizeKB * 1024

    const storedSourcePoster = this.libraryPath.toStoredDataPath(sourcePoster)
    await prisma.manga.update({
      where: { mangaId: this.mangaRecord.mangaId },
      data: { mangaCover: copyPoster ? posterName : storedSourcePoster },
    })
    this.mangaRecord.mangaCover = copyPoster ? posterName : storedSourcePoster

    // 复制封面到poster目录 使用单独任务队列
    if (copyPoster) {
      await this.copy_poster(sourcePoster, posterName, maxSizeKB)
    }

    return copyPoster ? posterName : sourcePoster
  }

  /**
   * 复制封面到poster目录 使用单独任务队列
   * @param inputPath 源封面路径
   * @param outputPath 目标封面路径
   * @param maxSizeKB 压缩目标图片大小
   */
  copy_poster(inputPath: string, outputPath: string, maxSizeKB: number) {
    return addTask({
      taskName: `scan_path_${this.pathId}`,
      command: 'copyPoster',
      args: {
        inputPath: this.libraryPath.toStoredDataPath(inputPath),
        pathId: this.libraryPath.usesStorageRoot ? this.pathId : undefined,
        outputPath,
        maxSizeKB,
      },
      priority: TaskPriority.copyPoster,
      timeout: 1000 * 6,
    })
  }

  /**
   * 扫描comicinfo元数据
   * @returns
   */
  async meta_scan_comicinfo() {
    if (!this.should_scan_comicinfo_meta()) return false
    if (this.alreadyExistManga && !this.metadata_config().overwriteExisting) return false

    // 漫画为smanga定制格式 不扫描 comicinfo
    if (this.smangaMetaFolder) return false
    // 云漫画不扫描 comicinfo
    if (this.isCloudMedia) return
    if (this.chapterRecord.chapterType !== 'zip') {
      return
    }

    const comicinfo = await extract_metadata(
      this.libraryPath.resolveDataPath(this.chapterRecord.chapterPath),
      this.metadata_config().maxFileBytes
    )

    if (!comicinfo) return

    // 删除原有的元数据
    await this.clear_chapter_meta()

    const metaData = comicinfo_transform(comicinfo)
    await this.insert_meta(metaData)
    await this.tag_insert(metaData.tags)
  }

  /**
   * 插入元数据
   * @param meta
   * @param insertChapter
   */
  async insert_meta(meta: any) {
    const insertData = []

    for (const key in meta) {
      const value = meta[key]
      insertData.push({
        mangaId: this.mangaRecord.mangaId,
        chapterId: this.chapterRecord.chapterId,
        metaName: key,
        metaContent: String(value),
      })
    }

    await prisma.meta.createMany({
      data: insertData,
    })
  }

  compress_type(filePath: string) {
    // 检查是否为目录
    if (fs.statSync(filePath).isDirectory()) return 'img'

    // 获取小写的文件扩展名
    const ext = path.extname(filePath).toLowerCase()

    // 使用对象映射扩展名到类型
    const typeMapping: any = {
      '.cbr': 'zip',
      '.cbz': 'zip',
      '.zip': 'zip',
      '.epub': 'zip',
      '.rar': 'rar',
      '.7z': '7z',
      '.pdf': 'pdf',
    }

    // 返回对应类型，如果没有匹配，默认返回 'img'
    return typeMapping[ext] || 'img'
  }

  chapter_number(chapterName: string, width: number = 5) {
    // 使用正则表达式匹配数字部分及其后面可能的符号 (., -, _)
    const match = chapterName.match(/(\d+[\.\-_]*\d*)/)

    if (!match) {
      // 如果没有匹配到数字部分，为非数字章节分配一个递增的值
      if (this.nonNumericChapterCounter === null) {
        // 生成初始值 (90, 900, 9000, ...)
        this.nonNumericChapterCounter = parseInt('9'.padEnd(width, '0'))
      }
      const nonNumericValue = (this.nonNumericChapterCounter++).toString()

      return nonNumericValue.padStart(width, '0')
    }

    const [_, numPart] = match

    // 将数字部分进行补位，保留符号部分
    const paddedNumPart = numPart.replace(/^(\d+)/, (match) => match.padStart(width, '0'))

    return paddedNumPart
  }

  manga_number(mangaName: string, width: number = 3) {
    // 使用正则表达式匹配数字部分及其后面可能的符号 (., -, _)
    const match = mangaName.match(/(\d+[\.\-_]*\d*)/)

    if (!match) {
      return ''
    }

    const [_, numPart] = match

    // 将数字部分进行补位，保留符号部分
    const paddedNumPart = numPart.replace(/^(\d+)/, (match) => match.padStart(width, '0'))

    return paddedNumPart
  }

  isDirectory(filePath: string) {
    try {
      const stats = fs.statSync(filePath)
      return stats.isDirectory()
    } catch (err) {
      // 如果路径不存在或其他错误，返回 false
      // console.error('Error:', err)
      return false
    }
  }

  chapter_index(chapterName: string) {
    if (!this.meta?.chapters) return this.chapter_number(chapterName)

    const chapterIndex = this.meta.chapters.findIndex((chapter: any) =>
      [chapter?.chapterName, chapter?.name, chapter.title].includes(chapterName)
    )

    return chapterIndex === -1
      ? this.chapter_number(chapterName)
      : chapterIndex.toString().padStart(5, '0')
  }
}
