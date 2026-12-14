import 'reflect-metadata'
import { get_config } from '#utils/index'
import {
  getQueueConfig,
  getWorkerConfig,
  type QueueWorkerGroup,
} from '#services/queue/queue_config'

function parseWorkerGroup(): QueueWorkerGroup {
  const arg = process.argv.find((item) => item.startsWith('--worker='))
  const worker = arg?.split('=')[1]
  if (worker === 'background' || worker === 'p2p' || worker === 'compress') return worker
  return 'background'
}

function sleepForever(reason: string) {
  console.log(`[queue] ${reason}; sleeping`)
  setInterval(() => undefined, 60 * 60 * 1000)
}

async function startWorker() {
  if (!get_config()?.sql?.deploy) {
    return sleepForever('deploy not completed, Prisma not initialized')
  }

  const workerGroup = parseWorkerGroup()
  const config = getQueueConfig()
  const workerConfig = getWorkerConfig(workerGroup)

  if (config.worker.mode !== 'external') {
    return sleepForever(`worker mode is ${config.worker.mode}, expected external`)
  }
  if (!workerConfig.enabled) {
    return sleepForever(`worker ${workerGroup} disabled`)
  }

  const { default: prisma } = await import('#start/prisma')
  if (!prisma?.queue_job) {
    return sleepForever(`worker ${workerGroup} cannot start without the Prisma queue_job model`)
  }

  const { SqlQueueWorkerService } = await import('#services/queue/sql_queue_worker_service')
  const worker = new SqlQueueWorkerService(workerGroup, 'external')
  const shutdown = async () => {
    await worker.stop()
    process.exit(0)
  }

  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)

  await worker.start()
}

startWorker().catch((error) => {
  console.error('[queue] worker failed to start', error)
  process.exit(1)
})
