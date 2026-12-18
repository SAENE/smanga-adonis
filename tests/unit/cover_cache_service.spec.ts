import { buffer } from 'node:stream/consumers'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import sharp from 'sharp'
import { setTimeout as delay } from 'node:timers/promises'
import { normalizeCoverCompressionConfig } from '#utils/index'
import { coverMaintenanceStatus, startCoverMaintenance } from '#services/cover_maintenance_service'
import { serveCover } from '#controllers/covers_controller'
import {
  cacheCover,
  cacheMetaImage,
  coverCacheFile,
  openCachedCover,
  coverSettingsVersion,
  coverSpec,
  resolveCoverImage,
  openCoverImage,
  previewCover,
  trimCache,
  clearCoverCache,
} from '#services/cover_cache_service'

test.group('cover cache', () => {
  test('uses a stable, versioned bucket per cover type', ({ assert }) => {
    const first = coverCacheFile('chapter', 123456, 'original')
    assert.equal(path.basename(path.dirname(first)), '123')
    assert.equal(coverCacheFile('chapter', 123456, 'original'), first)
    assert.notEqual(coverCacheFile('chapter', 123456, 'updated'), first)
    assert.notEqual(coverCacheFile('manga', 123456, 'original'), first)
    const artwork = coverCacheFile('meta', 123456, 'original')
    assert.equal(path.basename(path.dirname(path.dirname(artwork))), 'meta')
    assert.equal(path.extname(artwork), '.original')
  })

  test('merges concurrent cache misses and serves the cover after the source disappears', async ({
    assert,
  }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-cover-test-'))
    try {
      const source = path.join(directory, 'source.png')
      const cached = path.join(directory, 'cache', 'cover.webp')
      await sharp({ create: { width: 800, height: 1200, channels: 3, background: 'blue' } })
        .png()
        .toFile(source)
      assert.isNull(await openCachedCover(cached))

      let sourceRequests = 0
      const generate = () =>
        cacheCover(cached, async () => {
          sourceRequests++
          return source
        }).then(buffer)
      const [first, second] = await Promise.all([generate(), generate()])
      assert.equal(sourceRequests, 1)
      assert.isTrue(first.equals(second))
      const { format, width, height } = await sharp(first).metadata()
      assert.equal(format, 'webp')
      assert.equal(width, 600)
      assert.equal(height, 900)

      await fs.unlink(source)
      const hit = await openCachedCover(cached)
      assert.isTrue(!!hit && (await buffer(hit)).equals(first))
      assert.deepEqual(await fs.readdir(path.dirname(cached)), ['cover.webp'])
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('stores a metadata banner without modifying its format, dimensions, or transparency', async ({
    assert,
  }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-meta-image-test-'))
    try {
      const source = path.join(directory, 'banner.png')
      const cached = path.join(directory, 'cache', 'banner.original')
      const png = await sharp({
        create: {
          width: 1800,
          height: 500,
          channels: 4,
          background: { r: 20, g: 50, b: 255, alpha: 0.5 },
        },
      })
        .png()
        .toBuffer()
      await fs.writeFile(source, png)
      const first = await buffer(await cacheMetaImage(cached, async () => source))
      assert.isTrue(first.equals(png))

      await fs.unlink(source)
      const hit = await openCachedCover(cached)
      assert.isTrue(!!hit && (await buffer(hit)).equals(png))
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('encodes every cover size and keeps only the current file for the same ID', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-cover-replace-'))
    try {
      const source = path.join(directory, 'source.png')
      await sharp({ create: { width: 1000, height: 1500, channels: 3, background: 'blue' } }).png().toFile(source)
      const options = {
        kind: 'manga' as const, id: 1001, directory, version: 'source-v1',
        cloud: false, getSource: async () => source,
      }
      const config = normalizeCoverCompressionConfig({ enabled: 1 })
      const presets = [
        ['high', 600, 900, 85], ['balanced', 480, 720, 75], ['compact', 360, 540, 65],
        ['custom', 320, 480, 80],
      ] as const
      let lastFile: string | undefined
      for (const [profile, maxWidth, maxHeight, quality] of presets) {
        const current = { ...config, profile, maxWidth, maxHeight, quality }
        assert.deepEqual(coverSpec(current), { maxWidth, maxHeight, quality })
        const result = await resolveCoverImage({ ...options, config: current, strict: true })
        if (!('file' in result)) throw new Error('Expected a disk cache file')
        assert.notEqual(result.file, lastFile)
        const image = await openCoverImage(result)
        const { width, height } = await sharp(await buffer(image.body)).metadata()
        assert.equal(image.mime, 'image/webp')
        assert.equal(width, maxWidth)
        assert.equal(height, maxHeight)
        assert.deepEqual(await fs.readdir(path.dirname(result.file)), [path.basename(result.file)])
        lastFile = result.file
      }
      const epoch = normalizeCoverCompressionConfig({ enabled: 1, cacheEpoch: 5 })
      assert.notEqual(coverSettingsVersion(epoch), coverSettingsVersion(config))
      const native = await resolveCoverImage({
        ...options, strict: true, config: { ...config, profile: 'original' },
      })
      assert.propertyVal(native, 'file', source)
      assert.deepEqual(await fs.readdir(path.dirname(lastFile!)), [])
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('keeps the original for small and animated covers, and previews without disk writes', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-cover-original-'))
    try {
      const tiny = path.join(directory, 'tiny.webp')
      await sharp({ create: { width: 1, height: 1, channels: 3, background: 'blue' } })
        .webp({ lossless: true }).toFile(tiny)
      const animated = path.join(directory, 'animated.gif')
      const header = Buffer.from('47494638396101000100800000000000ffffff', 'hex')
      const frame = Buffer.from('21f90401000000002c00000000010001000002014400', 'hex')
      const gif = Buffer.concat([header, frame, frame, Buffer.from([0x3b])])
      await fs.writeFile(animated, gif)

      const config = normalizeCoverCompressionConfig({ enabled: 1 })
      const preview = await previewCover(animated, coverSpec(config))
      assert.isTrue(preview?.fallbackOriginal)
      assert.equal(preview?.compressedDataUrl, preview?.originalDataUrl)
      assert.sameMembers(await fs.readdir(directory), ['tiny.webp', 'animated.gif'])

      for (const [id, source] of [tiny, animated].entries()) {
        for (const cloud of [false, true]) {
          const result = await resolveCoverImage({
            kind: 'chapter', id: id + 1, directory, version: source, cloud, config, getSource: async () => source,
          })
          if (!('file' in result)) throw new Error('Expected the original')
          assert.isTrue(result.original)
          assert.equal(cloud ? path.extname(result.file) : result.file, cloud ? '.original' : source)
          const image = await openCoverImage(result, source)
          assert.isTrue((await buffer(image.body)).equals(await fs.readFile(source)))
        }
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('limits final cover bytes, closes refused files, and allows an explicit force request', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-cover-limit-'))
    const originalOpen = fs.open
    try {
      const limit = 2 * 1024 * 1024
      const staticFile = path.join(directory, 'large.png')
      await sharp(randomBytes(1200 * 1400 * 3), { raw: { width: 1200, height: 1400, channels: 3 } })
        .png().toFile(staticFile)
      const animatedFile = path.join(directory, 'large.gif')
      const header = Buffer.from('47494638396101000100800000000000ffffff', 'hex')
      const frame = Buffer.from('21f90401000000002c00000000010001000002014400', 'hex')
      const comment = Buffer.alloc(9_000 * 256, 65)
      for (let offset = 0; offset < comment.length; offset += 256) comment[offset] = 255
      await fs.writeFile(animatedFile, Buffer.concat([
        header, frame, frame, Buffer.from([0x21, 0xfe]), comment, Buffer.from([0, 0x3b]),
      ]))
      assert.isTrue((await sharp(animatedFile).metadata()).pages! > 1)
      const staticSize = (await fs.stat(staticFile)).size
      const animatedSize = (await fs.stat(animatedFile)).size
      assert.isTrue(staticSize > limit && animatedSize > limit)

      async function requestCover(file: string, config: ReturnType<typeof normalizeCoverCompressionConfig>,
        { force = false, kind = 'manga', role = 'admin' }: {
          force?: boolean; kind?: 'manga' | 'chapter' | 'meta'; role?: string
        } = {}) {
        let status = 200
        let image: Buffer | undefined
        let json: unknown
        const headers: Record<string, string> = {}
        const response = {
          header(key: string, value: string) { headers[key] = value },
          status(code: number) { status = code; return response },
          json(value: unknown) { json = value },
          send(body: Buffer) { image = body },
          async stream(body: NodeJS.ReadableStream) { image = await buffer(body) },
        }
        const context = {
          request: { user: { role }, qs: () => force ? { force: '1' } : {} },
          response,
        } as unknown as HttpContext
        await serveCover(context, kind, '1', {
          findCoverRecord: async () => ({
            mediaId: 1, pathId: 1, stored: file, cloud: false, updateTime: new Date(), archive: null, mangaName: 'Fixture',
          }),
          describeCoverSource: async () => ({
            version: file, sourceHint: file, direct: true, getSource: async () => file,
          }),
          currentCoverSettings: () => config,
        })
        return { status, headers, image, json }
      }

      const compressed = normalizeCoverCompressionConfig({ enabled: 1, cacheEnabled: 0 })
      const disabled = normalizeCoverCompressionConfig({ enabled: 0, cacheEnabled: 0 })
      const response = await requestCover(staticFile, compressed)
      assert.equal(response.status, 200)
      assert.equal(response.headers['Content-Type'], 'image/webp')
      assert.isTrue(response.image!.length <= limit)
      assert.equal(response.headers['Content-Length'], String(response.image!.length))

      const handles: Awaited<ReturnType<typeof fs.open>>[] = []
      fs.open = async (...args: Parameters<typeof fs.open>) => {
        const handle = await originalOpen(...args)
        if (args[0] === staticFile || args[0] === animatedFile) handles.push(handle)
        return handle
      }
      const refusals = [
        { file: staticFile, config: disabled, size: staticSize, kind: 'manga' },
        { file: staticFile, config: { ...compressed, profile: 'original' as const }, size: staticSize, kind: 'chapter' },
        { file: staticFile, config: compressed, size: staticSize, kind: 'meta' },
        { file: animatedFile, config: compressed, size: animatedSize, kind: 'manga' },
      ] as const
      for (const { file, config, size, kind } of refusals) {
        const result = await requestCover(file, config, { kind })
        assert.equal(result.status, 413)
        assert.equal(result.headers['X-Cover-Too-Large'], '1')
        assert.equal(result.headers['X-Cover-Size'], String(size))
        assert.equal(result.headers['Cache-Control'], 'private, no-cache')
        assert.deepEqual(result.json, { code: 413, message: '封面图片过大', size, maxBytes: limit })
        assert.isUndefined(result.image)
        const forced = await requestCover(file, config, { kind, force: true })
        assert.equal(forced.status, 200)
        assert.equal(forced.headers['Content-Length'], String(size))
        assert.equal(forced.image!.length, size)
      }
      assert.isTrue(handles.length >= refusals.length)
      assert.isTrue(handles.every(handle => handle.fd === -1))
      const unlimited = await requestCover(animatedFile, { ...compressed, maxCoverMB: 0 })
      assert.equal(unlimited.status, 200)
      assert.equal(unlimited.headers['Content-Length'], String(animatedSize))
      const denied = await requestCover(animatedFile, compressed, { force: true, role: 'user' })
      assert.equal(denied.status, 403)
    } finally {
      fs.open = originalOpen
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('refreshes cloud entries by epoch, serves safe stale data offline, and enforces the disk budget', async ({ assert }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-cover-cloud-'))
    try {
      const file = path.join(directory, 'cloud.png')
      await sharp({ create: { width: 1000, height: 1500, channels: 3, background: 'red' } }).png().toFile(file)
      const config = normalizeCoverCompressionConfig({ enabled: 1 })
      const options = { kind: 'manga' as const, id: 42, cloud: true, directory, version: 'cloud-file-v1', getSource: async () => file }
      const miss = await resolveCoverImage({ ...options, config })
      if (!('file' in miss)) throw new Error('Expected cached file')
      const offline = async () => { throw Object.assign(new Error('offline'), { code: 'ENOENT' }) }
      assert.propertyVal(await resolveCoverImage({ ...options, getSource: offline, config }), 'file', miss.file)
      const next = { ...config, cacheEpoch: config.cacheEpoch + 1 }
      assert.propertyVal(await resolveCoverImage({ ...options, config: next, getSource: offline }), 'stale', true)
      await assert.rejects(() => resolveCoverImage({ ...options, config: next, version: 'other-source', getSource: offline }))
      const replaced = await resolveCoverImage({ ...options, config: next })
      if (!('file' in replaced)) throw new Error('Expected a replacement')
      await assert.rejects(() => fs.stat(miss.file))
      assert.notEqual(replaced.file, miss.file)
      await trimCache(1, directory)
      await assert.rejects(() => fs.stat(replaced.file))
      await resolveCoverImage({ ...options, config: { ...next, profile: 'original' } })
      const progress: Array<number | string> = []
      await clearCoverCache(total => progress.push(total), result => progress.push(result), directory)
      assert.deepEqual(progress, [1, 'replaced'])
      assert.isTrue((await fs.stat(file)).isFile())
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('maintenance starts asynchronously and refuses overlapping updates', async ({ assert }) => {
    let finish: () => void = () => {}
    const task = new Promise<void>(resolve => { finish = resolve })
    const config = normalizeCoverCompressionConfig({ enabled: 1, cacheEpoch: 9 })
    const prepare = async () => config
    assert.isTrue(await startCoverMaintenance('replace', prepare, () => task))
    assert.isFalse(await startCoverMaintenance('clear', prepare, () => task))
    assert.propertyVal(coverMaintenanceStatus(), 'running', true)
    assert.propertyVal(coverMaintenanceStatus(), 'cacheEpoch', 9)
    finish()
    await delay(5)
    assert.propertyVal(coverMaintenanceStatus(), 'running', false)
    assert.isString(coverMaintenanceStatus().finishedAt)
  })
})
