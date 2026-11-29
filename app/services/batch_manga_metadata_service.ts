import { Prisma } from '@prisma/client'
import prisma from '#start/prisma'
import { TaskPriority } from '#type/index'
import { activeManga } from './library_visibility.js'
import { getQueueConfig, getQueueName } from './queue/queue_config.js'
import { queueJobData } from './queue/sql_queue_repository.js'

const taskName = (id: number) => `reload_manga_meta_${id}`

export async function queueBatchMetadataRefresh(ids: number[]) {
  const uniqueIds = [...new Set(ids)]
  const config = getQueueConfig()
  const queueName = getQueueName()

  // 并发提交时重新检查已有任务，避免同一部漫画被重复刷新。
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const queuedIds: number[] = []
        const alreadyQueuedIds: number[] = []
        const skippedIds: number[] = []

        for (let offset = 0; offset < uniqueIds.length; offset += 100) {
          const batch = uniqueIds.slice(offset, offset + 100)
          const mangas = await tx.manga.findMany({
            where: { mangaId: { in: batch }, ...activeManga },
            select: { mangaId: true },
          })
          const available = new Set(mangas.map(({ mangaId }) => mangaId))
          const existing = await tx.queue_job.findMany({
            where: {
              queue_name: queueName,
              task_name: { in: mangas.map(({ mangaId }) => taskName(mangaId)) },
              status: { in: ['pending', 'running'] },
            },
            select: { task_name: true },
          })
          const scheduled = new Set(existing.map(({ task_name }) => task_name))
          const newIds: number[] = []
          for (const id of batch) {
            if (!available.has(id)) skippedIds.push(id)
            else if (scheduled.has(taskName(id))) alreadyQueuedIds.push(id)
            else newIds.push(id)
          }

          if (newIds.length) {
            await tx.queue_job.createMany({
              data: newIds.map((mangaId) => queueJobData({
                taskQueue: 'scan',
                taskName: taskName(mangaId),
                command: 'reloadMangaMeta',
                args: { mangaId },
                priority: TaskPriority.scanManga,
                timeout: 2 * 60 * 60 * 1000,
              }, config)),
            })
            queuedIds.push(...newIds)
          }
        }

        return { queuedIds, alreadyQueuedIds, skippedIds }
      }, { isolationLevel: 'Serializable', timeout: 30_000 })
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034' || attempt >= 2) {
        throw error
      }
    }
  }
}
