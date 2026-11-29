import { Prisma } from '@prisma/client'
import prisma from '#start/prisma'
import { sql_parse_json } from '#utils/index'

const recentPathsKey = 'recentDirectoryMigrations'
const recentPathsLimit = 15

export type RecentDirectoryMigration = {
  sourcePath: string
  targetPath: string
  lastUsedAt: string
}

function parseConfig(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {}
}

function readRecentPaths(config: Record<string, unknown>): RecentDirectoryMigration[] {
  const paths = config[recentPathsKey]
  if (!Array.isArray(paths)) return []
  return paths.filter((entry): entry is RecentDirectoryMigration =>
    typeof entry?.sourcePath === 'string' && typeof entry?.targetPath === 'string' &&
    typeof entry?.lastUsedAt === 'string'
  ).slice(0, recentPathsLimit).map(({ sourcePath, targetPath, lastUsedAt }) => ({
    sourcePath, targetPath, lastUsedAt,
  }))
}

export function hideDirectoryMigrationRecents<T extends { userConfig: unknown }>(user: T): T {
  const config = parseConfig(user.userConfig)
  if (!(recentPathsKey in config)) return user
  delete config[recentPathsKey]
  return { ...user, userConfig: sql_parse_json(config) }
}

async function updateConfig<T>(
  userId: number,
  update: (tx: Prisma.TransactionClient, config: Record<string, unknown>) => Promise<T>
) {
  // Serialize history writes with settings saves from any device.
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const user = await tx.user.findUniqueOrThrow({ where: { userId }, select: { userConfig: true } })
        return update(tx, parseConfig(user.userConfig))
      }, { isolationLevel: 'Serializable' })
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034' || attempt >= 2) {
        throw error
      }
    }
  }
}

export function saveUserPreferences(userId: number, value: unknown, data: Prisma.userUpdateInput = {}) {
  return updateConfig(userId, (tx, stored) => {
    const config = parseConfig(value)
    delete config[recentPathsKey]
    if (recentPathsKey in stored) config[recentPathsKey] = stored[recentPathsKey]
    return tx.user.update({ where: { userId }, data: { ...data, userConfig: sql_parse_json(config) as string } })
  })
}

export async function listRecentDirectoryMigrations(userId: number) {
  const user = await prisma.user.findUnique({ where: { userId }, select: { userConfig: true } })
  return readRecentPaths(parseConfig(user?.userConfig))
}

export function rememberDirectoryMigration(userId: number, sourcePath: string, targetPath: string) {
  const pathKey = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  return updateConfig(userId, async (tx, config) => {
    const others = readRecentPaths(config).filter((entry) =>
      pathKey(entry.sourcePath) !== pathKey(sourcePath) || pathKey(entry.targetPath) !== pathKey(targetPath)
    )
    const paths = [{ sourcePath, targetPath, lastUsedAt: new Date().toISOString() }, ...others]
      .slice(0, recentPathsLimit)
    config[recentPathsKey] = paths
    await tx.user.update({ where: { userId }, data: { userConfig: sql_parse_json(config) as string } })
    return paths
  })
}
