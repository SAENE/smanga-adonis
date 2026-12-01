import { readFile } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'
import { parse } from 'yaml'

const httpMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'TRACE'])

function operationKey(method: string, path: string) {
  return `${method} ${path.replace(/\{[^}]+\}|:[A-Za-z0-9_]+/g, '{}')}`
}

test('documents every registered API operation', async ({ assert }) => {
  router.commit()
  const registered = Object.values(router.toJSON())
    .flat()
    .filter((route) => route.pattern === '/api' || route.pattern.startsWith('/api/'))
    .flatMap((route) =>
      route.methods
        .filter((method) => method !== 'HEAD' || !route.methods.includes('GET'))
        .map((method) => operationKey(method, route.pattern))
    )

  const spec = parse(await readFile(app.makePath('docs/openapi/openapi.yaml'), 'utf8')) as {
    paths: Record<string, Record<string, unknown>>
  }
  const documented = Object.entries(spec.paths).flatMap(([path, operations]) =>
    Object.keys(operations)
      .map((method) => method.toUpperCase())
      .filter((method) => httpMethods.has(method))
      .map((method) => operationKey(method, path))
  )

  assert.deepEqual(documented.sort(), [...new Set(registered)].sort())
})
