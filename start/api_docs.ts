import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { HttpContext } from '@adonisjs/core/http'
import app from '@adonisjs/core/services/app'
import router from '@adonisjs/core/services/router'
import env from '#start/env'
import { parse } from 'yaml'

const sessionPath = '/docs/session'
const sessionCookie = 'smanga_docs_session'

function sessionCookieOptions(request: HttpContext['request']) {
  return {
    path: sessionPath,
    maxAge: '2h',
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: request.secure(),
  }
}

async function activeDocsToken(token: unknown) {
  if (typeof token !== 'string' || !token) return null

  const { default: prisma } = await import('#start/prisma')
  const active = await prisma?.token.findFirst({
    where: { token, user: { is: {} } },
    select: { tokenId: true },
  })
  return active ? token : null
}

if (env.get('API_DOCS_ENABLED', !app.inProduction)) {
  const require = createRequire(import.meta.url)
  const swaggerHtml = app.makePath('docs/openapi/swagger.html')
  const openapiYaml = app.makePath('docs/openapi/openapi.yaml')
  const swaggerCss = require.resolve('swagger-ui-dist/swagger-ui.css')
  const swaggerBundle = require.resolve('swagger-ui-dist/swagger-ui-bundle.js')

  router.get('/docs', ({ response }) => response.download(swaggerHtml))
  router.get('/docs/swagger-ui.css', ({ response }) => response.download(swaggerCss))
  router.get('/docs/swagger-ui-bundle.js', ({ response }) => response.download(swaggerBundle))

  router
    .group(() => {
      router.get(sessionPath, async ({ request, response }) => {
        const savedToken = request.encryptedCookie(sessionCookie)
        const token = await activeDocsToken(savedToken)
        if (token) return response.json({ token })

        if (savedToken) response.clearCookie(sessionCookie, sessionCookieOptions(request))
        return response.noContent()
      })

      router.post(sessionPath, async ({ request, response }) => {
        const token = await activeDocsToken(request.header('token'))
        if (!token) return response.unauthorized()

        response.encryptedCookie(sessionCookie, token, sessionCookieOptions(request))
        return response.noContent()
      })

      router.delete(sessionPath, ({ request, response }) => {
        response.clearCookie(sessionCookie, sessionCookieOptions(request))
        return response.noContent()
      })
    })
    .use(async ({ request, response }, next) => {
      response.header('Cache-Control', 'no-store')
      const origin = request.header('origin')
      if (origin && origin !== `${request.protocol()}://${request.host()}`) {
        return response.forbidden()
      }
      return next()
    })

  router.get('/openapi.json', async ({ response }) => {
    const spec = parse(await readFile(openapiYaml, 'utf8'))
    response.header('Cache-Control', 'no-store')
    return response.json(spec)
  })
}
