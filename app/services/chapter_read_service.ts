import { Prisma, type PrismaClient } from '@prisma/client'
import { activeChapter } from './library_visibility.js'

export type ReadTarget = 'manga' | 'chapter'

export async function markChaptersRead(
  db: PrismaClient,
  userId: number,
  target: ReadTarget,
  ids: number[],
  mediaIds?: number[],
) {
  const targetFilter = target === 'manga' ? { mangaId: { in: ids } } : { chapterId: { in: ids } }

  // A concurrent request may mark the same chapter, so retry the transaction if it loses the write race.
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        const matchedIds = new Set<number>()
        let chapterCount = 0
        let afterId = 0

        while (true) {
          const chapters = await tx.chapter.findMany({
            where: {
              ...activeChapter,
              ...(mediaIds && { mediaId: { in: mediaIds } }),
              AND: [targetFilter, { chapterId: { gt: afterId } }],
            },
            select: { chapterId: true, mangaId: true, mediaId: true, chapterName: true },
            orderBy: { chapterId: 'asc' },
            take: 100,
          })
          if (!chapters.length) break

          const where = { userId, chapterId: { in: chapters.map(chapter => chapter.chapterId) } }
          const [history, latest] = await Promise.all([
            tx.history.findMany({ where, select: { chapterId: true }, distinct: ['chapterId'] }),
            tx.latest.findMany({ where, select: { chapterId: true } }),
          ])
          const historyIds = new Set(history.map(row => row.chapterId))
          const latestIds = new Set(latest.map(row => row.chapterId))
          const newHistory = chapters.filter(chapter => !historyIds.has(chapter.chapterId))
          const newLatest = chapters.filter(chapter => !latestIds.has(chapter.chapterId))

          if (newHistory.length) {
            await tx.history.createMany({ data: newHistory.map(chapter => ({ ...chapter, userId })) })
          }
          await tx.latest.updateMany({ where: { ...where, finish: 0 }, data: { finish: 1 } })
          if (newLatest.length) {
            await tx.latest.createMany({
              data: newLatest.map(({ chapterId, mangaId }) => ({ chapterId, mangaId, userId, page: 0, finish: 1 })),
            })
          }

          for (const chapter of chapters) matchedIds.add(target === 'manga' ? chapter.mangaId : chapter.chapterId)
          chapterCount += chapters.length
          if (chapters.length < 100) break
          afterId = chapters[chapters.length - 1].chapterId
        }

        return { matchedIds: [...matchedIds], chapterCount }
      }, { isolationLevel: 'Serializable', timeout: 30_000 })
    } catch (error) {
      if (attempt >= 2 || !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          (error.code !== 'P2034' && error.code !== 'P2002')) throw error
    }
  }
}
