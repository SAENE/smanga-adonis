import type { HttpContext } from '@adonisjs/core/http'
import { image_mime } from '#utils/opds'
import { LibraryPathError } from '#services/library_path_service'
import { describeCoverSource, findCoverRecord } from '#services/cover_source_service'
import {
  cacheMetaImage,
  coverCacheFile,
  currentCoverSettings,
  sameCoverSettings,
  openCachedCover,
  openCoverFile,
  openCoverImage,
  resolveCoverImage,
  type CoverKind,
  type CoverRequest,
} from '#services/cover_cache_service'
import type { HttpContextWithUserId } from '#type/http'

export default class CoversController {
  async show(ctx: HttpContext) {
    return serveCover(ctx, ctx.params.kind, ctx.params.id)
  }
}

export async function serveCover({ request, response }: HttpContext, kind: CoverKind | string, rawId: string) {
  const id = Number(rawId)
  if ((kind !== 'manga' && kind !== 'chapter' && kind !== 'meta') ||
      !/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id <= 0) {
    return response.status(400).json({ message: '图片标识无效' })
  }

  const user = (request as HttpContextWithUserId['request']).user
  if (!user) return response.status(401).json({ message: '请先登录' })
  const missing = () => response.status(404).json({ message: '图片不存在' })
  const send = (body: Buffer | Awaited<ReturnType<typeof openCoverFile>>, mime: string, stale = false) => {
    response.header('Content-Type', mime)
    response.header('X-Content-Type-Options', 'nosniff')
    response.header('Cache-Control', 'private, no-cache')
    if (stale) response.header('X-Cover-Cache', 'stale')
    if (mime === 'image/svg+xml') response.header('Content-Security-Policy', 'sandbox')
    return Buffer.isBuffer(body) ? response.send(body) : response.stream(body)
  }

  try {
    const record = await findCoverRecord(kind, id)
    if (!record) return missing()
    if (user.role !== 'admin' && user.mediaPermit !== 'all' &&
        !user.mediaPermissons?.some((entry: { mediaId: number }) => entry.mediaId === record.mediaId)) {
      return response.status(403).json({ message: '没有权限访问图片' })
    }

    const source = await describeCoverSource(record)
    if (!source) return missing()

    if (kind === 'meta') {
      const mime = image_mime(source.sourceHint)
      const cacheOnly = request.qs().cacheOnly === '1'
      if (source.direct) return send(await openCoverFile(await source.getSource()), mime)
      if (!record.cloud) return cacheOnly ? missing() : send(await openCoverFile(await source.getSource()), mime)

      // Preserve the existing cache key for full-width metadata images.
      const [pathId, storageRootId, , , stored, updateTime] = JSON.parse(source.version)
      const file = coverCacheFile(kind, id, JSON.stringify([1, pathId, storageRootId, stored, updateTime]))
      const cached = await openCachedCover(file)
      if (cached) return send(cached, mime)
      return cacheOnly ? missing() : send(await cacheMetaImage(file, source.getSource), mime)
    }

    const config = currentCoverSettings()
    const options: CoverRequest = { kind, id, config, cloud: record.cloud, ...source, isCurrent: () => sameCoverSettings(config) }
    let result = await resolveCoverImage(options)
    try {
      const image = await openCoverImage(result, source.sourceHint)
      return send(image.body, image.mime, image.stale)
    } catch (error) {
      // Another settings generation or a cache trim may win between lookup and open.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      result = await resolveCoverImage(options)
      const image = await openCoverImage(result, source.sourceHint)
      return send(image.body, image.mime, image.stale)
    }
  } catch (error) {
    if (error instanceof LibraryPathError) return missing()
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return missing()
    return response.status(503).json({ message: '图片暂时无法读取' })
  }
}
