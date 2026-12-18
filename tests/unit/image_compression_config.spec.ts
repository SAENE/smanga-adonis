import type { HttpContext } from '@adonisjs/core/http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from '@japa/runner'
import ConfigsController from '#controllers/configs_controller'
import { get_config, imageProfiles, normalizeCoverCompressionConfig, normalizeImageCompressionConfig, path_config } from '#utils/index'
import { imageFileBodyValidator } from '#validators/image'
import CoverAdminController from '#controllers/cover_admin_controller'

function configRequest(role: string, body: Record<string, unknown> = {}) {
  let statusCode = 200
  const response = {
    status(code: number) {
      statusCode = code
      return response
    },
    json<T>(data: T) {
      return data
    },
  }
  return {
    context: { request: { user: { role }, all: () => body }, response } as unknown as HttpContext,
    status: () => statusCode,
  }
}

test.group('reader image compression configuration', () => {
  test('keeps both compression modes disabled until explicitly enabled', ({ assert }) => {
    assert.equal(normalizeImageCompressionConfig().enabled, 0)
    assert.equal(normalizeCoverCompressionConfig().enabled, 0)
    assert.equal(normalizeImageCompressionConfig({ enabled: 1 }).enabled, 1)
    assert.equal(normalizeCoverCompressionConfig({ enabled: true }).enabled, 1)
    assert.equal(normalizeImageCompressionConfig().cacheEnabled, 1)
    assert.equal(normalizeCoverCompressionConfig().cacheEnabled, 1)
  })

  test('normalizes old and invalid defaults and preserves each supported profile', ({ assert }) => {
    assert.equal(normalizeImageCompressionConfig().defaultProfile, 'balanced')
    for (const invalid of ['', null, 5, 'default', 'BALANCED']) {
      assert.equal(normalizeImageCompressionConfig({ defaultProfile: invalid }).defaultProfile, 'balanced')
    }
    for (const profile of imageProfiles) {
      const config = normalizeImageCompressionConfig({ enabled: 0, defaultProfile: profile })
      assert.equal(config.defaultProfile, profile)
      assert.equal(config.enabled, 0)
    }
  })

  test('rejects invalid default profiles and denies updates from non-admins', async ({ assert }) => {
    const controller = new ConfigsController()
    const key = 'imageCompress.defaultProfile'
    for (const value of ['default', 'medium', 1200, { profile: 'high' }]) {
      const admin = configRequest('admin', { key, value })
      await controller.set(admin.context)
      assert.equal(admin.status(), 422)
    }
    const reader = configRequest('user', { key, value: 'high' })
    await controller.set(reader.context)
    assert.equal(reader.status(), 403)
  })

  test('exposes effective options without cache budgets to regular users', async ({ assert }) => {
    const controller = new ConfigsController()
    const expected = normalizeImageCompressionConfig(get_config().imageCompress)
    const reader = await controller.get(configRequest('user').context)
    const admin = await controller.get(configRequest('admin').context)
    assert.deepEqual(reader.data.imageCompress, {
      enabled: expected.enabled,
      defaultProfile: expected.defaultProfile,
      customWidth: expected.customWidth,
      customQuality: expected.customQuality,
    })
    assert.deepEqual(admin.data.imageCompress, expected)
    const { cacheEnabled, cacheMaxMB, ...publicCover } = normalizeCoverCompressionConfig(get_config().coverCompress)
    assert.deepEqual(reader.data.coverCompress, publicCover)
    assert.deepEqual(admin.data.coverCompress, { ...publicCover, cacheEnabled, cacheMaxMB })
  })

  test('normalizes the cover transfer limit and allows only valid administrator updates', async ({ assert }) => {
    const controller = new ConfigsController()
    assert.equal(normalizeCoverCompressionConfig().maxCoverMB, 2)
    for (const value of [-1, 101, 2.5, null, '', ' ', false, 'invalid']) {
      assert.equal(normalizeCoverCompressionConfig({ maxCoverMB: value }).maxCoverMB, 2)
      const admin = configRequest('admin', { key: 'coverCompress.maxCoverMB', value })
      await controller.set(admin.context)
      assert.equal(admin.status(), 422)
    }
    assert.equal(normalizeCoverCompressionConfig({ maxCoverMB: '0' }).maxCoverMB, 0)
    assert.equal(normalizeCoverCompressionConfig({ maxCoverMB: 100 }).maxCoverMB, 100)
    const reader = configRequest('user', { key: 'coverCompress.maxCoverMB', value: 0 })
    await controller.set(reader.context)
    assert.equal(reader.status(), 403)

    const file = path.join(path_config(), 'smanga.json')
    const original = await fs.readFile(file)
    try {
      const admin = configRequest('admin', { key: 'coverCompress', value: { enabled: 0, maxCoverMB: 0 } })
      const updated = await controller.set(admin.context)
      assert.equal(admin.status(), 200)
      assert.equal(updated.data.coverCompress.maxCoverMB, 0)
      assert.equal(get_config().coverCompress.enabled, 0)
      const publicConfig = await controller.get(configRequest('user').context)
      assert.equal(publicConfig.data.coverCompress.maxCoverMB, 0)
      const single = configRequest('admin', { key: 'coverCompress.maxCoverMB', value: 7 })
      await controller.set(single.context)
      assert.equal(single.status(), 200)
      assert.equal(get_config().coverCompress.maxCoverMB, 7)
    } finally {
      await fs.writeFile(file, original)
    }
  })

  test('validates custom fields and reserves the cover epoch for maintenance', async ({ assert }) => {
    const controller = new ConfigsController()
    for (const [key, value] of [
      ['imageCompress.customWidth', 399], ['imageCompress.customQuality', 95.5],
      ['coverCompress.cacheMaxMB', 63], ['coverCompress.maxHeight', 2401],
      ['coverCompress.cacheEpoch', 20], ['coverCompress', { profile: 'custom', maxWidth: 159 }],
    ]) {
      const admin = configRequest('admin', { key, value })
      await controller.set(admin.context)
      assert.equal(admin.status(), 422)
    }
    assert.equal(normalizeImageCompressionConfig({ customWidth: 3200 }).customWidth, 3200)
    assert.equal(normalizeCoverCompressionConfig({ maxHeight: '200' }).maxHeight, 200)
    const valid = await imageFileBodyValidator.validate({ file: 'cover.jpg', profile: 'custom', width: 400, quality: 95 })
    assert.equal(valid.width, 400)
    for (const input of [{ width: 3201 }, { width: 400.5 }, { quality: 39 }, { quality: 96 }]) {
      await assert.rejects(() => imageFileBodyValidator.validate({ file: 'cover.jpg', profile: 'custom', ...input }))
    }
  })

  test('rejects preview, polling and maintenance for non-admins', async ({ assert }) => {
    const controller = new CoverAdminController()
    for (const method of ['preview', 'refresh', 'status'] as const) {
      const reader = configRequest('user', { profile: 'custom' })
      await controller[method](reader.context)
      assert.equal(reader.status(), 403)
    }
  })
})
