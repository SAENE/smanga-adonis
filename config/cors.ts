import { defineConfig } from '@adonisjs/cors'

/**
 * Configuration options to tweak the CORS policy. The following
 * options are documented on the official documentation website.
 *
 * https://docs.adonisjs.com/guides/security/cors
 */
const corsConfig = defineConfig({
  enabled: true,
  origin: true,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'],
  headers: true,
  exposeHeaders: ['X-Image-Compressed', 'X-Image-Cache', 'X-Cover-Cache', 'X-Cover-Too-Large', 'X-Cover-Size'],
  credentials: true,
  maxAge: 90,
})

export default corsConfig
