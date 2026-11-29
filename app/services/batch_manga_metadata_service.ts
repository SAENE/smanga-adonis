import { Prisma } from '@prisma/client'
import prisma from '#start/prisma'
import { TaskPriority } from '#type/index'
import { sql_parse_json } from '#utils/index'
import { activeManga } from './library_visibility.js'
import { getQueueConfig, getQueueName } from './queue/queue_config.js'
import { enqueueNamedJobIfIdle, queueJobData, runningAttempt, type QueueJobAttempt } from './queue/sql_queue_repository.js'

const taskName = (id: number) => `reload_manga_meta_${id}`
const batchSize = 100

type MetadataRefreshScope = { pathId: number } | { mediaId: number }

export function enqueueScopedMetadataRefresh(scope: MetadataRefreshScope) {
  const isPath = 'pathId' in scope
  return enqueueNamedJobIfIdle({
    taskQueue: 'scan',
    taskName: isPath ? `reload_path_meta_${scope.pathId}` : `reload_media_meta_${scope.mediaId}`,
    command: isPath ? 'reloadPathMeta' : 'reloadMediaMeta',
    args: scope,
    priority: TaskPriority.scan,
    timeout: 2 * 60 * 60 * 1000,
  })
}

async function enqueueMetadataRefreshes(
  tx: Prisma.TransactionClient,
  ids: number[],
  config: ReturnType<typeof getQueueConfig>,
  queueName: string
) {
  const existing = await tx.queue_job.findMany({
    where: {
      queue_name: queueName,
      task_name: { in: ids.map(taskName) },
      status: { in: ['pending', 'running'] },
    },
    select: { task_name: true },
  })
  const scheduled = new Set(existing.map(({ task_name }) => task_name))
  const alreadyQueuedIds: number[] = []
  const queuedIds: number[] = []
  for (const id of ids) {
    (scheduled.has(taskName(id)) ? alreadyQueuedIds : queuedIds).push(id)
  }
  if (queuedIds.length) {
    await tx.queue_job.createMany({
      data: queuedIds.map((mangaId) => queueJobData({
        taskQueue: 'scan',
        taskName: taskName(mangaId),
        command: 'reloadMangaMeta',
        args: { mangaId },
        priority: TaskPriority.scanManga,
        timeout: 2 * 60 * 60 * 1000,
      }, config)),
    })
  }
  return { queuedIds, alreadyQueuedIds }
}

async function metadataQueueTransaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>) {
  // 并发提交时重新检查已有任务，避免同一部漫画被重复刷新。
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(run, { isolationLevel: 'Serializable', timeout: 30_000 })
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034' || attempt >= 2) {
        throw error
      }
    }
  }
}

export async function queueBatchMetadataRefresh(ids: number[]) {
  const uniqueIds = [...new Set(ids)]
  const config = getQueueConfig()
  const queueName = getQueueName()

  return metadataQueueTransaction(async (tx) => {
    const queuedIds: number[] = []
    const alreadyQueuedIds: number[] = []
    const skippedIds: number[] = []
    for (let offset = 0; offset < uniqueIds.length; offset += batchSize) {
      const batch = uniqueIds.slice(offset, offset + batchSize)
      const mangas = await tx.manga.findMany({
        where: { mangaId: { in: batch }, ...activeManga },
        select: { mangaId: true },
      })
      const available = new Set(mangas.map(({ mangaId }) => mangaId))
      skippedIds.push(...batch.filter(id => !available.has(id)))
      const result = await enqueueMetadataRefreshes(tx, batch.filter(id => available.has(id)), config, queueName)
      queuedIds.push(...result.queuedIds)
      alreadyQueuedIds.push(...result.alreadyQueuedIds)
    }
    return { queuedIds, alreadyQueuedIds, skippedIds }
  })
}

export async function expandScopedMetadataRefresh(
  scope: MetadataRefreshScope,
  job: QueueJobAttempt,
  afterMangaId = 0
) {
  const scopeId = 'pathId' in scope ? scope.pathId : scope.mediaId
  if (!Number.isSafeInteger(scopeId) || scopeId <= 0) throw new Error('元数据刷新范围无效')
  const config = getQueueConfig()
  const queueName = getQueueName()
  while (true) {
    const nextId = await metadataQueueTransaction(async (tx) => {
      const mangas = await tx.manga.findMany({
        where: { ...scope, mangaId: { gt: afterMangaId }, ...activeManga },
        orderBy: { mangaId: 'asc' },
        take: batchSize,
        select: { mangaId: true },
      })
      if (!mangas.length) return null

      const ids = mangas.map(({ mangaId }) => mangaId)
      await enqueueMetadataRefreshes(tx, ids, config, queueName)
      const lastId = ids[ids.length - 1]
      // 子任务与进度同时提交。任务重试时只处理尚未提交的漫画。
      const checkpoint = await tx.queue_job.updateMany({
        where: { ...runningAttempt(job), locked_until: { gt: new Date() } },
        data: { args: sql_parse_json({ ...scope, afterMangaId: lastId }) as Prisma.queue_jobCreateManyInput['args'] },
      })
      if (checkpoint.count !== 1) throw new Error('元数据刷新任务已失去队列锁')
      return lastId
    })
    if (nextId === null) return
    afterMangaId = nextId
  }
}
