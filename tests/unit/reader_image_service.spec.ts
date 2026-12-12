import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { test } from '@japa/runner'
import sharp from 'sharp'
import { compressReaderImage, readerImageCacheFile, readerImageContentType } from '#services/reader_image_service'
import { normalizeImageCompressionConfig } from '#utils/index'
import { imageFileBodyValidator } from '#validators/image'

test.group('reader image compression', () => {
  test('keeps the profile optional and rejects an unknown profile', async ({ assert }) => {
    assert.deepEqual(await imageFileBodyValidator.validate({ file: 'page.png' }), { file: 'page.png' })
    assert.equal((await imageFileBodyValidator.validate({ file: 'page.png', profile: 'compact' })).profile, 'compact')
    await assert.rejects(() => imageFileBodyValidator.validate({ file: 'page.png', profile: 'unknown' }))
  })

  test('isolates cache entries by profile and reuses a cached conversion', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-reader-image-'))
    const cacheFiles: string[] = []
    try {
      const source = path.join(directory, 'page.png')
      await sharp({ create: { width: 1600, height: 1400, channels: 3, background: '#224466' } })
        .png()
        .toFile(source)
      const stat = await fs.stat(source)
      const config = normalizeImageCompressionConfig({ enabled: 1 })

      for (const [profile, width] of [['balanced', 1200], ['compact', 800]] as const) {
        cacheFiles.push(readerImageCacheFile(source, stat, profile))
        const first = await compressReaderImage(source, stat, profile, config)
        const cached = await compressReaderImage(source, stat, profile, config)
        if (!first || !cached || !Buffer.isBuffer(first.body) || Buffer.isBuffer(cached.body)) {
          throw new Error('Expected a new conversion followed by a cached stream')
        }
        const cachedBytes = await buffer(cached.body)
        assert.equal(first.cache, 'miss')
        assert.equal(cached.cache, 'hit')
        assert.isTrue(cachedBytes.equals(first.body))
        assert.isBelow(first.body.length, stat.size)
        const { format, width: actualWidth } = await sharp(first.body).metadata()
        assert.equal(format, 'webp')
        assert.equal(actualWidth, width)
      }
      assert.notEqual(cacheFiles[0], cacheFiles[1])
      await fs.unlink(source)
    } finally {
      for (const file of cacheFiles) await fs.unlink(file).catch(() => {})
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('identifies the original format and bypasses disabled or larger conversions', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-reader-image-'))
    try {
      const source = path.join(directory, 'page.png')
      const tiny = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'blue' } })
        .png()
        .toBuffer()
      assert.equal(readerImageContentType('page.jpg', tiny), 'image/png')
      await fs.writeFile(source, tiny)
      const stat = await fs.stat(source)
      assert.isNull(await compressReaderImage(source, stat, 'compact', normalizeImageCompressionConfig({ enabled: 0 })))

      // The original lossless WebP is smaller than the lossy re-encoding of this pixel.
      const webp = path.join(directory, 'page.webp')
      const lossless = await sharp(tiny).webp({ lossless: true }).toBuffer()
      await fs.writeFile(webp, lossless)
      const config = normalizeImageCompressionConfig({ enabled: 1, cacheEnabled: 0 })
      assert.isNull(await compressReaderImage(webp, await fs.stat(webp), 'compact', config))
      await fs.unlink(webp)
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('uses custom defaults and includes every custom dimension in the cache key', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-reader-custom-'))
    try {
      const file = path.join(directory, 'page.png')
      await sharp({ create: { width: 1600, height: 2300, channels: 3, background: '#336699' } }).png().toFile(file)
      const stat = await fs.stat(file)
      const config = normalizeImageCompressionConfig({ enabled: 1, customWidth: 960, customQuality: 71, cacheEnabled: 0 })
      const base = await compressReaderImage(file, stat, 'custom', config)
      const override = await compressReaderImage(file, stat, 'custom', config, { width: 640, quality: 80 })
      if (!Buffer.isBuffer(base?.body) || !Buffer.isBuffer(override?.body)) throw new Error('Missing custom WebP')
      assert.equal((await sharp(base.body).metadata()).width, 960)
      assert.equal((await sharp(override.body).metadata()).width, 640)
      const keys = [{ width: 960, quality: 71 }, { width: 960, quality: 80 }, { width: 640, quality: 71 }]
        .map(spec => readerImageCacheFile(file, stat, 'custom', spec))
      assert.equal(new Set(keys).size, 3)
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('preserves all frames of an animated GIF by falling back to the source', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-reader-image-'))
    try {
      const source = path.join(directory, 'animated.gif')
      const gifHeader = Buffer.from('47494638396101000100800000000000ffffff', 'hex')
      const frame = Buffer.from('21f90401000000002c00000000010001000002014400', 'hex')
      const comment = Buffer.concat([Buffer.from([0x21, 0xfe, 64]), Buffer.alloc(64, 0x20), Buffer.from([0])])
      const gif = Buffer.concat([gifHeader, comment, frame, frame, Buffer.from([0x3b])])
      assert.equal((await sharp(gif).metadata()).pages, 2)
      await fs.writeFile(source, gif)
      const config = normalizeImageCompressionConfig({ enabled: 1, cacheEnabled: 0 })
      assert.isNull(await compressReaderImage(source, await fs.stat(source), 'compact', config))
      await fs.unlink(source)
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })
})
