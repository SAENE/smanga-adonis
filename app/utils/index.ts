import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'
// import { SortOrder } from
const platform = os.platform()
// 获取当前运行路径作为根目录
const rootDir = process.cwd()

export function get_os() {
  const platform = os.platform()
  if (platform === 'win32') {
    return 'Windows'
  } else if (platform === 'linux') {
    return 'Linux'
  } else if (platform === 'darwin') {
    return 'MacOS'
  } else {
    return 'Other'
  }
}
/**
 * 判断图片是否为图片格式
 * @param {string} file 文件路径
 * @returns
 */
export function is_img(file: string) {
  return /(.bmp|.jpg|.jpeg|.png|.tif|.gif|.pcx|.tga|.exif|.fpx|.svg|.psd|.cdr|.pcd|.dxf|.ufo|.eps|.ai|.raw|.WMF|.webp|.avif|.apng)$/i.test(
    file
  )
}

const imagePathCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
})

export function normalize_archive_entry_path(filePath: string) {
  return filePath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '')
}

export function is_archive_image(filePath: string) {
  const normalizedPath = normalize_archive_entry_path(filePath)
  const parts = normalizedPath.split('/')
  const fileName = parts[parts.length - 1] || ''

  return (
    is_img(normalizedPath) &&
    !parts.some((part) => part === '__MACOSX' || part.startsWith('.')) &&
    !fileName.startsWith('._')
  )
}

export function compare_archive_entry_paths(a: string, b: string) {
  return imagePathCollator.compare(normalize_archive_entry_path(a), normalize_archive_entry_path(b))
}

export function sorted_archive_images(filePaths: string[]) {
  return filePaths.filter(is_archive_image).sort(compare_archive_entry_paths)
}

export function first_archive_image(filePaths: string[]) {
  return sorted_archive_images(filePaths)[0] || ''
}

export function first_archive_cover_or_image(filePaths: string[]) {
  const images = sorted_archive_images(filePaths)
  const coverImage = images.find((filePath) =>
    /cover/i.test(normalize_archive_entry_path(filePath))
  )

  return coverImage || images[0] || ''
}

export function get_env() {
  return process.env.NODE_ENV
}

export function path_poster(): string {
  if (platform === 'win32' || platform === 'darwin') {
    return path.join(rootDir, 'data', 'poster')
  } else if (platform === 'linux') {
    return '/data/poster'
  } else {
    return '/data/poster'
  }
}

export function posterBucket(id: number): string {
  return String(Math.floor(id / 1000))
}

export function copiedPosterPath(kind: 'manga' | 'chapter', id: number): string {
  return path.join(path_poster(), kind, posterBucket(id), `smanga_${kind}_${id}.jpg`)
}

export function path_bookmark() {
  if (platform === 'win32' || platform === 'darwin') {
    return path.join(rootDir, 'data', 'bookmark')
  } else if (platform === 'linux') {
    return '/data/bookmark'
  } else {
    return '/data/bookmark'
  }
}

export function path_cache() {
  if (platform === 'win32' || platform === 'darwin') {
    return path.join(rootDir, 'data', 'cache')
  } else if (platform === 'linux') {
    return '/data/cache'
  } else {
    return '/data/cache'
  }
}

export function path_compress() {
  if (platform === 'win32' || platform === 'darwin') {
    return path.join(rootDir, 'data', 'compress')
  } else if (platform === 'linux') {
    return '/data/compress'
  } else {
    return '/data/compress'
  }
}

export function path_avatars() {
  if (platform === 'win32' || platform === 'darwin') {
    return path.join(rootDir, 'data', 'avatars')
  } else if (platform === 'linux') {
    return '/data/avatars'
  } else {
    return '/data/avatars'
  }
}

export function path_config() {
  if (platform === 'win32' || platform === 'darwin') {
    return path.join(rootDir, 'data', 'config')
  } else if (platform === 'linux') {
    return path.join('/', 'data', 'config')
  } else {
    return path.join('/', 'data', 'config')
  }
}

export function get_config() {
  let rawData = ''
  if (platform === 'win32' || platform === 'darwin') {
    rawData = fs.readFileSync(path.join(rootDir, 'data', 'config', 'smanga.json'), 'utf-8')
  } else if (platform === 'linux') {
    rawData = fs.readFileSync('/data/config/smanga.json', 'utf-8')
  } else {
    rawData = fs.readFileSync('/data/config/smanga.json', 'utf-8')
  }
  const config = JSON.parse(rawData)
  return config
}

export const imageProfiles = ['original', 'high', 'balanced', 'compact', 'custom'] as const
export type ImageProfile = (typeof imageProfiles)[number]
export const coverProfiles = imageProfiles
export type CoverProfile = (typeof coverProfiles)[number]

export function isImageProfile(value: unknown): value is ImageProfile {
  return imageProfiles.some(profile => profile === value)
}

const numberFields = {
  customWidth: [400, 3200, 1200],
  customQuality: [40, 95, 75],
  maxWidth: [160, 1600, 480],
  maxHeight: [200, 2400, 720],
  quality: [40, 95, 75],
  cacheMaxMB: [1, 1048576, 1024],
  maxCoverMB: [0, 100, 2],
  concurrency: [1, 32, 2],
  cacheEpoch: [1, Number.MAX_SAFE_INTEGER, 1],
} as const

const switchValues = [true, false, 1, 0, '1', '0', 'true', 'false']

function toConfigNumber(value: unknown) {
  return typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN
}

function validConfigNumber(value: unknown, bounds: readonly [number, number, number]) {
  const n = toConfigNumber(value)
  return Number.isSafeInteger(n) && n >= bounds[0] && n <= bounds[1]
}

function configNumber(value: unknown, bounds: readonly [number, number, number]) {
  return validConfigNumber(value, bounds) ? toConfigNumber(value) : bounds[2]
}

const coverCacheBudget = [64, 1048576, 1024] as const

export function isCompressionSetting(scope: 'coverCompress' | 'imageCompress', field: string, value: unknown) {
  if (field === 'enabled' || field === 'cacheEnabled') return switchValues.includes(value as never)
  if (scope === 'coverCompress') {
    if (field === 'profile') return isImageProfile(value)
    if (field === 'cacheMaxMB') return validConfigNumber(value, coverCacheBudget)
    if (field === 'maxWidth' || field === 'maxHeight' || field === 'quality' || field === 'maxCoverMB') {
      return validConfigNumber(value, numberFields[field])
    }
  } else {
    if (field === 'defaultProfile') return isImageProfile(value)
    if (field === 'cacheMaxMB' || field === 'concurrency' || field === 'customWidth' || field === 'customQuality') {
      return validConfigNumber(value, numberFields[field])
    }
  }
  return false
}

function enabledFlag(value: unknown) {
  return Number(![false, 0, '0', 'false'].includes(value as never))
}

export function normalizeImageCompressionConfig(config?: Record<string, unknown>) {
  return {
    enabled: enabledFlag(config?.enabled ?? 0),
    defaultProfile: isImageProfile(config?.defaultProfile) ? config.defaultProfile : 'balanced' as const,
    customWidth: configNumber(config?.customWidth, numberFields.customWidth),
    customQuality: configNumber(config?.customQuality, numberFields.customQuality),
    cacheEnabled: enabledFlag(config?.cacheEnabled),
    cacheMaxMB: configNumber(config?.cacheMaxMB, numberFields.cacheMaxMB),
    concurrency: configNumber(config?.concurrency, numberFields.concurrency),
  }
}

export function normalizeCoverCompressionConfig(config?: Record<string, unknown>) {
  return {
    enabled: enabledFlag(config?.enabled ?? 0),
    profile: isImageProfile(config?.profile) ? config.profile : 'balanced' as const,
    maxWidth: configNumber(config?.maxWidth, numberFields.maxWidth),
    maxHeight: configNumber(config?.maxHeight, numberFields.maxHeight),
    quality: configNumber(config?.quality, numberFields.quality),
    maxCoverMB: configNumber(config?.maxCoverMB, numberFields.maxCoverMB),
    cacheEnabled: enabledFlag(config?.cacheEnabled),
    cacheMaxMB: configNumber(config?.cacheMaxMB, coverCacheBudget),
    cacheEpoch: configNumber(config?.cacheEpoch, numberFields.cacheEpoch),
  }
}

export type CoverCompressionConfig = ReturnType<typeof normalizeCoverCompressionConfig>

export function set_config(config: object) {
  if (platform === 'win32' || platform === 'darwin') {
    fs.writeFileSync(
      path.join(rootDir, 'data', 'config', 'smanga.json'),
      JSON.stringify(config, null, 2),
      'utf-8'
    )
  } else if (platform === 'linux') {
    fs.writeFileSync('/data/config/smanga.json', JSON.stringify(config, null, 2), 'utf-8')
  } else {
    fs.writeFileSync('/data/config/smanga.json', JSON.stringify(config, null, 2), 'utf-8')
  }
}

export function order_params(order: string = 'asc', model: string = 'chapter'): object {
  const sort = /desc/i.test(order) ? 'desc' : 'asc'

  let field: string | null = null

  if (/id/.test(order)) {
    field = model === 'chapter' ? 'chapterId' : 'mangaId'
  } else if (/number/i.test(order)) {
    field = model === 'chapter' ? 'chapterNumber' : 'mangaNumber'
  } else if (/name/i.test(order)) {
    field = model === 'chapter' ? 'chapterName' : 'mangaName'
  } else if (/createTime/i.test(order)) {
    field = 'createTime'
  } else if (/updateTime/i.test(order)) {
    field = 'updateTime'
  } else if (/chapterUpdate/i.test(order)) {
    field = model === 'manga' ? 'chapterUpdate' : 'updateTime'
  }

  if (!field) return {}
  return { [field]: sort }
}

/**
 * 将值转为可以使用的json
 * 因为sqlite不能直接存储json，所以需要转化为字符串
 * 当然，如果是mysql等数据库，可以直接存储json
 * @param jsonVal 目标json值
 * @returns
 */
export function sql_parse_json(jsonVal: string | object | number | true) {
  const config = get_config()
  let parseVal = jsonVal
  let jsonStr = jsonVal
  if (typeof jsonVal === 'string') {
    parseVal = JSON.parse(jsonVal)
  }
  if (typeof jsonVal === 'object') {
    jsonStr = JSON.stringify(jsonVal)
  }

  if (config.sql.client === 'sqlite') {
    return jsonStr
  } else {
    return parseVal
  }
}

export function s_delete(file: string) {
  try {
    fs.rmSync(file, { force: true, recursive: true })
  } catch (err) {
    console.error(err.message)
  }
}

export function write_log(logMessage: string) {
  const logFile = path.join(rootDir, 'data', 'logs', 'smanga.log')

  // 将日志内容同步写入文件，使用 '\n' 换行符
  try {
    fs.appendFileSync(logFile, logMessage + '\n')
    console.log('日志已成功写入')
  } catch (err) {
    console.error('写入日志时发生错误:', err)
  }
}

/**
 *
 * @param ms 延迟的时间，单位为毫秒
 * @description: 延迟函数，使用Promise实现
 * @returns
 * @example
 * await delay(1000 * 5)
 * @remark 该函数会阻塞当前线程，慎用
 */
export async function delay(ms: number) {
  return new Promise((resolve) => {
    const now = new Date().getTime()
    const target = now + ms

    while (new Date().getTime() < target) {
      continue
    }

    resolve(true) // 延时结束，返回结果
  })
}

export function read_json(file: string) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'))
}

export function extract_numbers(str: string) {
  const numbers = str.match(/\d+/g)
  const joinedNumbersString = numbers?.join('')
  return joinedNumbersString ? parseInt(joinedNumbersString, 10) : 0
}

// 定义支持的图片文件扩展名
const imageExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.svg', '.webp']
export function image_files(dirPath: string, exclude: string | null | undefined = ''): string[] {
  let imagePaths: string[] = []

  // 读取目录下的所有文件和子目录
  const files: string[] = fs.readdirSync(dirPath)

  files.forEach((file: string) => {
    const filePath: string = path.join(dirPath, file)
    const stat: fs.Stats = fs.statSync(filePath)

    if (stat.isDirectory()) {
      // 如果是目录, 递归处理
      imagePaths = imagePaths.concat(image_files(filePath, exclude))
    } else if (imageExtensions.includes(path.extname(file).toLowerCase())) {
      // 如果是图片文件, 添加绝对路径到数组
      imagePaths.push(filePath)
    }
  })

  // 如果有排除规则，则过滤掉不符合规则的图片
  if (exclude) {
    imagePaths = imagePaths.filter((image: string) => !new RegExp(exclude).test(image))
  }

  return imagePaths
}

export function first_image(dir: string): string {
  if (!is_directory(dir)) return ''
  const files = fs.readdirSync(dir, { withFileTypes: true })

  // 优先查找文件名包含 cover 的图片
  const coverNameImg = files.find((file) => {
    return /cover/i.test(file.name) && is_img(file.name)
  })

  if (coverNameImg) {
    return path.join(dir, coverNameImg.name)
  }

  for (const file of files) {
    const fullPath = path.join(dir, file.name)

    if (file.isDirectory()) {
      // 递归遍历子目录
      const found = first_image(fullPath)
      if (found) return found
    } else if (file.isFile() && is_img(file.name)) {
      // 如果找到图片，返回路径
      return fullPath
    }
  }

  // 没有找到图片
  return ''
}

export function is_directory(filePath: string) {
  try {
    const stats = fs.statSync(filePath)
    return stats.isDirectory()
  } catch (err) {
    // 如果路径不存在或其他错误，返回 false
    // console.error('Error:', err)
    return false
  }
}

export function find_smanga_meta_folder(mangaPath: string): string {
  const hidden = path.join(mangaPath, '.smanga')
  if (is_directory(hidden)) return hidden

  const sidecar = mangaPath.replace(/\.(cbr|cbz|zip|7z|epub|rar|pdf)$/i, '') + '-smanga-info'
  return is_directory(sidecar) ? sidecar : ''
}

export const extensions = ['.png', '.PNG', '.jpg', '.jpeg', '.JPG', '.webp', '.WEBP']

export const metaImgKeys = [
  'banner',
  'thumbnail',
  'cover',
  'bannerBackground',
  'banner-background',
  'other',
]
