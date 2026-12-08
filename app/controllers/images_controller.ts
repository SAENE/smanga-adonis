import { get_config, is_img, normalizeImageCompressionConfig, path_poster } from '#utils/index'
import type { HttpContext } from '@adonisjs/core/http'
import fs from 'fs'
import path from 'path'
import { imageFileBodyValidator, uploadImageBodyValidator } from '#validators/image'
import { compressReaderImage, readerImageContentType } from '#services/reader_image_service'

export default class ImagesController {
  public async index({ request, response }: HttpContext) {
    const { file, profile = 'original', width, quality } = await imageFileBodyValidator.validate(request.all())

    // 由于书签等图片可能为不规则路径,因此不进行路径权限校验
    // 检查文件是否存在
    const stat = await fs.promises.stat(file).catch(() => null)
    if (!stat?.isFile()) {
      return response.status(400).json({
        message: '图片路径错误',
        error: 'image error.',
      })
    }

    response.header('Cache-Control', 'private, no-cache')
    if (profile !== 'original') {
      const config = normalizeImageCompressionConfig(get_config().imageCompress)
      const converted = await compressReaderImage(file, stat, profile, config, { width, quality })
      if (converted) {
        response.header('Content-Type', 'image/webp')
        response.header('X-Content-Type-Options', 'nosniff')
        response.header('X-Image-Compressed', '1')
        response.header('X-Image-Cache', converted.cache)
        return Buffer.isBuffer(converted.body)
          ? response.send(converted.body)
          : response.stream(converted.body)
      }
    }

    const original = await fs.promises.open(file, 'r')
    const signature = Buffer.alloc(16)
    try {
      await original.read(signature, 0, signature.length, 0)
    } catch (error) {
      await original.close()
      throw error
    }
    const fileType = readerImageContentType(file, signature)
    response.header('Content-Type', fileType)
    response.header('X-Content-Type-Options', 'nosniff')
    response.header('X-Image-Compressed', '0')
    response.header('X-Image-Cache', 'bypass')
    if (fileType === 'image/svg+xml' || fileType === 'application/pdf') {
      response.header('Content-Security-Policy', 'sandbox')
    }
    return response.stream(original.createReadStream({ start: 0 }))
  }

  /**
   * 上传海报图片
   * 根据mangaId或chapterId将图片保存在poster目录中
   */
  public async upload({ request, response }: HttpContext) {
    // 权限校验：仅管理员可上传海报
    const user = (request as any).user
    if (!user || (user.role !== 'admin' && user.mediaPermit !== 'all')) {
      return response
        .status(403)
        .json({ code: 403, message: '没有权限操作', status: 'no permission' })
    }

    // 获取请求参数
    const { mangaId, chapterId, mediaId } = await uploadImageBodyValidator.validate(request.all())

    // 获取上传的文件
    const imageFile = request.file('image')
    if (!imageFile) {
      return response
        .status(400)
        .json({ code: 400, message: '未找到上传的图片文件', error: 'No image file uploaded' })
    }

    // 验证文件类型
    if (!is_img(imageFile.clientName)) {
      return response
        .status(400)
        .json({ code: 400, message: '不支持的图片格式', error: 'Unsupported image format' })
    }

    // 获取保存目录
    const posterDir = path_poster()

    // 确保目录存在
    if (!fs.existsSync(posterDir)) {
      fs.mkdirSync(posterDir, { recursive: true })
    }

    // 生成文件名（使用UUID确保唯一性）
    let posterType = ''
    let bindId = 0
    if (mangaId) {
      posterType = 'manga'
      bindId = mangaId
    } else if (chapterId) {
      posterType = 'chapter'
      bindId = chapterId
    } else if (mediaId) {
      posterType = 'media'
      bindId = mediaId
    } else {
      return response
        .status(400)
        .json({ code: 400, message: '必须提供mangaId、chapterId或mediaId', error: 'Missing required parameters' })
    }
    const fileName = `smanga_${posterType}_${bindId}.jpg`
    const filePath = path.join(posterDir, fileName)

    // 保存文件
    await imageFile.move(posterDir, {
      name: fileName,
      overwrite: true,
    })

    // 返回成功响应
    return response.status(200).json({
      code: 200,
      message: '图片上传成功',
      data: { filePath, fileName, mangaId, chapterId, mediaId },
    })
  }
}
