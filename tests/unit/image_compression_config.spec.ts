import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import ConfigsController from '#controllers/configs_controller'
import { get_config, imageProfiles, normalizeImageCompressionConfig } from '#utils/index'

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

  test('exposes only the compression switch and the default profile to regular users', async ({ assert }) => {
    const controller = new ConfigsController()
    const expected = normalizeImageCompressionConfig(get_config().imageCompress)
    const reader = await controller.get(configRequest('user').context)
    const admin = await controller.get(configRequest('admin').context)
    assert.deepEqual(reader.data.imageCompress, {
      enabled: expected.enabled,
      defaultProfile: expected.defaultProfile,
    })
    assert.deepEqual(admin.data.imageCompress, expected)
  })
})
