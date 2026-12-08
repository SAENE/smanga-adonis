import type { HttpContext } from '@adonisjs/core/http'
import prisma from '#start/prisma'
import { coverPreviewValidator, coverMaintenanceValidator } from '#validators/image'
import { coverMaintenanceStatus, startCoverMaintenance } from '#services/cover_maintenance_service'
import { coverSpec, isPreviewableCover, previewCover } from '#services/cover_cache_service'
import { describeCoverSource, findCoverRecord, mangaWithCover } from '#services/cover_source_service'
import { normalizeCoverCompressionConfig } from '#utils/index'

let previewRunning = false
const sampleLimit = 24
const sampleScanLimit = 96
let samplePool: { ids: number[]; expiresAt: number } | undefined

async function readSample(id: number) {
  try {
    const record = await findCoverRecord('manga', id)
    const description = record && await describeCoverSource(record)
    if (!record || !description) return null
    const source = await description.getSource()
    return await isPreviewableCover(source) ? { id, source, mangaName: record.mangaName } : null
  } catch {
    return null
  }
}

async function previewSampleIds() {
  if (samplePool && samplePool.expiresAt > Date.now()) return samplePool.ids
  const candidates = await prisma.manga.findMany({
    where: mangaWithCover, orderBy: { mangaId: 'asc' }, take: sampleScanLimit, select: { mangaId: true },
  })
  const ids: number[] = []
  for (let i = 0; i < candidates.length && ids.length < sampleLimit; i += 2) {
    const results = await Promise.all(candidates.slice(i, i + 2).map(row => readSample(row.mangaId)))
    for (const result of results) {
      if (result && ids.length < sampleLimit) ids.push(result.id)
    }
  }
  samplePool = { ids, expiresAt: Date.now() + (ids.length ? 60_000 : 10_000) }
  return ids
}

export default class CoverAdminController {
  private allowed({ request, response }: HttpContext) {
    if ((request as any).user?.role === 'admin') return true
    response.status(403).json({ code: 403, message: '无权限' })
    return false
  }

  async status(ctx: HttpContext) {
    if (!this.allowed(ctx)) return
    return ctx.response.json({ code: 200, data: coverMaintenanceStatus() })
  }

  async refresh(ctx: HttpContext) {
    if (!this.allowed(ctx)) return
    const { mode = 'replace' } = await coverMaintenanceValidator.validate(ctx.request.all())
    try {
      const accepted = await startCoverMaintenance(mode)
      return ctx.response.status(accepted ? 202 : 409).json({
        code: accepted ? 202 : 409,
        data: coverMaintenanceStatus(),
      })
    } catch {
      return ctx.response.status(500).json({ code: 500, data: coverMaintenanceStatus() })
    }
  }

  async preview(ctx: HttpContext) {
    if (!this.allowed(ctx)) return
    const input = await coverPreviewValidator.validate(ctx.request.all())
    if (previewRunning) return ctx.response.status(429).json({ code: 429 })
    previewRunning = true
    try {
      const samples = input.mangaId ? [input.mangaId] : await previewSampleIds()
      const spec = coverSpec(normalizeCoverCompressionConfig(input))
      for (let i = 0; i < samples.length; i++) {
        const sampleOffset = ((input.sampleOffset ?? 0) + i) % samples.length
        const sample = await readSample(samples[sampleOffset])
        if (!sample) continue
        const result = await previewCover(sample.source, spec).catch(() => null)
        if (result) return ctx.response.json({
          code: 200,
          data: { mangaId: sample.id, mangaName: sample.mangaName, sampleOffset, total: samples.length, ...result },
        })
      }
      return ctx.response.status(404).json({ code: 404 })
    } finally {
      previewRunning = false
    }
  }
}
