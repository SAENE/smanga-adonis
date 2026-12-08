import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { Mutex } from 'async-mutex'
import { path_config } from '#utils/index'

export const serverConfigWrites = new Mutex()

export async function writeServerConfig(config: object) {
  const file = join(path_config(), 'smanga.json')
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temp, JSON.stringify(config, null, 2), { flag: 'wx' })
    await fs.rename(temp, file)
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}
