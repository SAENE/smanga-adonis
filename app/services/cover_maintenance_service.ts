import prisma from '#start/prisma'
import { get_config, normalizeCoverCompressionConfig, type CoverCompressionConfig } from '#utils/index'
import { clearCoverCache, resolveCoverImage, sameCoverSettings, trimCache } from '#services/cover_cache_service'
import { chapterWithCover, describeCoverSource, findCoverRecord, mangaWithCover } from '#services/cover_source_service'
import { serverConfigWrites, writeServerConfig } from '#services/server_config_file'
import { LibraryPathError } from '#services/library_path_service'

type Mode = 'replace' | 'clear'
type Outcome = 'replaced' | 'skipped' | 'failed'
const status = {
  running: false,
  mode: null as Mode | null,
  total: 0,
  processed: 0,
  replaced: 0,
  skipped: 0,
  failed: 0,
  startedAt: null as string | null,
  finishedAt: null as string | null,
  cacheEpoch: null as number | null,
  error: null as string | null,
}

export const coverMaintenanceStatus = () => ({ ...status })
const setTotal = (total: number) => { status.total = total }
const addResult = (result: Outcome) => { status[result]++; status.processed++ }

async function advanceEpoch() {
  return serverConfigWrites.runExclusive(async () => {
    const config = get_config()
    const cover = normalizeCoverCompressionConfig(config.coverCompress)
    cover.cacheEpoch = cover.cacheEpoch === Number.MAX_SAFE_INTEGER ? 1 : cover.cacheEpoch + 1
    config.coverCompress = cover
    await writeServerConfig(config)
    return cover
  })
}

async function replaceCover(kind: 'manga' | 'chapter', id: number, config: CoverCompressionConfig): Promise<Outcome> {
  try {
    const record = await findCoverRecord(kind, id)
    const source = record && await describeCoverSource(record)
    if (!record || !source) return 'skipped'
    const result = await resolveCoverImage({
      ...source, kind, id, config, cloud: record.cloud, strict: true,
      isCurrent: () => sameCoverSettings(config),
    })
    return 'file' in result && result.replaced ? 'replaced' : 'skipped'
  } catch (error) {
    if (error instanceof LibraryPathError || ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return 'skipped'
    }
    return 'failed'
  }
}

async function refresh(mode: Mode, config: CoverCompressionConfig) {
  if (mode === 'clear') {
    await clearCoverCache(setTotal, addResult)
    return
  }
  const [mangas, chapters] = await Promise.all([
    prisma.manga.count({ where: mangaWithCover }),
    prisma.chapter.count({ where: chapterWithCover }),
  ])
  setTotal(mangas + chapters)
  for (const kind of ['manga', 'chapter'] as const) {
    let cursor = 0
    while (true) {
      const ids = kind === 'manga'
        ? (await prisma.manga.findMany({
            where: { ...mangaWithCover, mangaId: { gt: cursor } }, orderBy: { mangaId: 'asc' },
            select: { mangaId: true }, take: 100,
          })).map(row => row.mangaId)
        : (await prisma.chapter.findMany({
            where: { ...chapterWithCover, chapterId: { gt: cursor } }, orderBy: { chapterId: 'asc' },
            select: { chapterId: true }, take: 100,
          })).map(row => row.chapterId)
      if (!ids.length) break
      for (let i = 0; i < ids.length; i += 2) {
        if (!sameCoverSettings(config)) throw new Error('封面配置已变更')
        const results = await Promise.all(ids.slice(i, i + 2).map(id => replaceCover(kind, id, config)))
        results.forEach(addResult)
      }
      cursor = ids[ids.length - 1]
    }
    // The library may change while the task walks it.
  }
  setTotal(status.processed)
  if (config.cacheEnabled) await trimCache(config.cacheMaxMB * 1024 * 1024)
}

export async function startCoverMaintenance(mode: Mode, prepare = advanceEpoch, run = refresh) {
  if (status.running) return false
  Object.assign(status, {
    running: true, mode, total: 0, processed: 0, replaced: 0, skipped: 0, failed: 0,
    startedAt: new Date().toISOString(), finishedAt: null, cacheEpoch: null, error: null,
  })
  const finish = () => {
    status.running = false
    status.finishedAt = new Date().toISOString()
  }
  try {
    const config = await prepare()
    status.cacheEpoch = config.cacheEpoch
    void Promise.resolve().then(() => run(mode, config)).catch(error => {
      status.error = error instanceof Error && error.message === '封面配置已变更'
        ? error.message
        : '封面缓存操作未完成'
      console.warn('封面缓存操作失败', error)
    }).finally(finish)
    return true
  } catch (error) {
    status.error = '无法更新封面缓存版本'
    finish()
    throw error
  }
}
