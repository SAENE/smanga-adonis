import { findScannedMangaCover, prepareScannedChapterCover } from '#services/scanned_cover_service'
import prisma from '#start/prisma'
import fs from 'fs'
import path from 'path'
import { error_log } from '#utils/log'
import {
  is_img,
  get_config,
  path_cache,
  is_directory,
  metaImgKeys,
  find_smanga_meta_folder,
} from '#utils/index'
import { extract_metadata } from '#utils/unzip'
import { metaKeyType } from '../type/index.js'
import { comicinfo_transform } from '#utils/meta'
import { LibraryPathContext, libraryPathContextForPathId } from './library_path_service.js'
import { activeManga } from './library_visibility.js'

export default class ReloadMangaMetaJob {
  private mangaId: number
  private mangaRecord: any
  private chapterRecord: any
  private cachePath: string = ''
  private meta: any
  private tagColor // 默认标签颜色
  private isCloudMedia: boolean = false
  private smangaMetaFolder: string = ''
  private libraryPath = new LibraryPathContext()
  constructor({ mangaId }: { mangaId: number }) {
    this.mangaId = mangaId
    const config = get_config()
    this.tagColor = config.scan?.defaultTagColor || '#a0d911'
  }

  async run() {
    this.cachePath = path_cache()
    this.mangaRecord = await prisma.manga
      .findUnique({ where: { mangaId: this.mangaId, ...activeManga } })
      .catch(async (error) => {
        await error_log(
          '[manga scan]',
          `扫描元数据任务失败,漫画信息不存在 ${this.mangaId} ${error}`
        )
        return null
      })

    if (!this.mangaRecord) {
      return
    }

    this.libraryPath = await libraryPathContextForPathId(this.mangaRecord.pathId)
    this.mangaRecord.mangaPath = this.libraryPath.resolveDataPath(this.mangaRecord.mangaPath)

    const media = await prisma.media
      .findUnique({ where: { mediaId: this.mangaRecord.mediaId } })
      .catch(async (error) => {
        await error_log(
          '[manga scan]',
          `扫描元数据任务失败,云盘库信息不存在 ${this.mangaRecord.mediaId} ${error}`
        )
        return null
      })

    if (!media) throw new Error(`媒体库不存在: ${this.mangaRecord.mediaId}`)
    this.isCloudMedia = Boolean(media.isCloudMedia)

    // 检查漫画是否有 smanga 元数据文件夹
    this.smangaMetaFolder = find_smanga_meta_folder(this.mangaRecord.mangaPath)

    // 扫描漫画元数据
    await this.meta_scan()
    await this.meta_scan_series()
    await this.manga_poster(this.mangaRecord.mangaPath)

    // 更新章节封面
    const sqlChapters = await prisma.chapter.findMany({
      where: { mangaId: this.mangaId },
    })

    for (const chapter of sqlChapters) {
      this.chapterRecord = {
        ...chapter,
        chapterPath: this.libraryPath.resolveDataPath(chapter.chapterPath),
      }
      await this.chapter_poster(this.chapterRecord.chapterPath)
      await this.meta_scan_comicinfo()
    }

    return true
  }

  /**
   *
   * @param recasn 是否重新扫描元数据
   * @returns
   */
  async meta_scan() {
    // 没有元数据文件
    if (!this.smangaMetaFolder) return false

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
      const rawData = fs.readFileSync(targetMetaFile, 'utf-8')
      const info = JSON.parse(rawData)
      // 读到有效的元数据后再替换旧记录。
      const keys = Object.keys(info)
      await this.clear_manga_meta()
      this.meta = info
      // 一般性元数据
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
   * 扫描comicinfo元数据
   * @returns
   */
  async meta_scan_comicinfo() {
    // 漫画为smanga定制格式 不扫描 series.json
    if (this.smangaMetaFolder) return false
    // 云漫画不扫描 series.json
    if (this.isCloudMedia) return
    if (this.chapterRecord.chapterType !== 'zip') {
      return
    }
    const comicinfo = await extract_metadata(this.chapterRecord.chapterPath)

    if (!comicinfo) return

    // 删除原有的元数据
    await this.clear_chapter_meta()

    const metaData = comicinfo_transform(comicinfo)
    await this.insert_meta(metaData)
    await this.tag_insert(metaData.tags)
  }

  /**
   * 扫描漫画封面
   * @param dir 漫画目录
   * @returns 封面路径
   */
  async manga_poster(dir: string) {
    const source = findScannedMangaCover(dir, this.smangaMetaFolder, this.isCloudMedia)
    if (!source) return ''

    const stored = this.libraryPath.toStoredDataPath(source)
    await prisma.manga.update({
      where: { mangaId: this.mangaRecord.mangaId },
      data: { mangaCover: stored },
    })
    this.mangaRecord.mangaCover = stored
    return source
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

  /**
   * 扫描章节封面
   * @param dir 章节目录
   * @returns 封面路径
   */
  async chapter_poster(dir: string) {
    const cover = await prepareScannedChapterCover({
      dir,
      metadataDir: this.smangaMetaFolder,
      cloud: this.isCloudMedia,
      chapterType: this.chapterRecord.chapterType,
      chapterId: this.chapterRecord.chapterId,
      taskName: `reload_manga_meta${this.mangaRecord.mangaId}`,
      cacheDirectory: this.cachePath,
      libraryPath: this.libraryPath,
    })
    if (!cover) return ''

    const previousChapterCover = this.chapterRecord.chapterCover
    await prisma.chapter.update({
      where: { chapterId: this.chapterRecord.chapterId },
      data: { chapterCover: cover.stored },
    })
    this.chapterRecord.chapterCover = cover.stored

    if (!this.mangaRecord.mangaCover ||
      (this.libraryPath.usesStorageRoot && this.mangaRecord.mangaCover === previousChapterCover)) {
      await prisma.manga.update({
        where: { mangaId: this.mangaRecord.mangaId },
        data: { mangaCover: cover.stored },
      })
      this.mangaRecord.mangaCover = cover.stored
    }
    return cover.file
  }

  /**
   * 扫描 series.json 元数据
   * @returns
   */
  async meta_scan_series() {
    // 漫画为smanga定制格式 不扫描 series.json
    if (this.smangaMetaFolder) return false
    // 云漫画不扫描 series.json
    if (this.isCloudMedia) return
    const mangaPath = this.mangaRecord.mangaPath
    if (!is_directory(mangaPath)) return

    const fils = fs.readdirSync(mangaPath)
    const series = fils.find((file) => file === 'series.json')
    if (!series) return

    // 删除原有的元数据
    await this.clear_manga_meta()

    const seriesFile = path.join(mangaPath, series)
    const rawData = fs.readFileSync(seriesFile, 'utf-8')
    const jsonParse = JSON.parse(rawData)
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
   * 标签插入
   * @param tags
   */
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

}
