import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import { PrismaClient } from '@prisma/client'
import TagsController from '#controllers/tags_controller'
import CollectsController from '#controllers/collects_controller'
import HistoriesController from '#controllers/histories_controller'
import BookmarksController from '#controllers/bookmarks_controller'
import type { HttpContextWithUserId } from '#type/http'

const migrations = './prisma/sqlite/migrations'
const indexMigration = '20261208090000_tag_and_collect_indexes'
const mangaTime = new Date('2025-01-01')
const chapterTime = new Date('2025-02-01')
const collectTime = new Date('2025-03-01')

function context(userId: number, query: Record<string, unknown> = {}) {
  return {
    request: { userId, qs: () => query },
    response: { json: (body: unknown) => body },
  } as unknown as HttpContext
}

async function applyMigration(db: PrismaClient, dir: string) {
  const sql = await readFile(path.join(migrations, dir, 'migration.sql'), 'utf8')
  const statements = sql.replace(/\/\*[\s\S]*?\*\/|^\s*--[^\n]*/gm, '').split(';')
  for (const text of statements) {
    const statement = text.trim()
    if (!statement) continue
    if (statement === 'PRAGMA foreign_key_check') {
      const violations = await db.$queryRawUnsafe<unknown[]>(statement)
      if (violations.length) throw new Error('Invalid foreign keys after ' + dir)
    } else {
      await db.$executeRawUnsafe(statement)
    }
  }
}

test.group('tag and collection queries on migrated SQLite', (group) => {
  const visibleUser = 101
  const noPermissions = 102
  const admin = 103
  const mangaIds = Array.from({ length: 33 }, (_, i) => 1001 + i)
  let db: PrismaClient
  let tags: TagsController
  let collects: CollectsController

  group.setup(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'smanga-list-tests-'))
    const url = 'file:' + path.join(dir, 'fixture.db').replaceAll('\\', '/') + '?connection_limit=1'
    db = new PrismaClient({ datasourceUrl: url })
    try {
      const entries = await readdir(migrations, { withFileTypes: true })
      for (const entry of entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
        await applyMigration(db, entry)
      }
      tags = new TagsController(db)
      collects = new CollectsController(db)
      await db.user.createMany({
        data: [
          { userId: visibleUser, userName: 'reader-fixture', passWord: '' },
          { userId: noPermissions, userName: 'blocked-fixture', passWord: '' },
          { userId: admin, userName: 'admin-fixture', passWord: '', role: 'admin' },
        ],
      })
      await db.media.createMany({
        data: [
          { mediaId: 101, mediaName: 'Visible', mediaType: 0 },
          { mediaId: 102, mediaName: 'Hidden', mediaType: 0 },
        ],
      })
      await db.path.createMany({
        data: [
          { pathId: 101, mediaId: 101, pathContent: 'visible' },
          { pathId: 102, mediaId: 102, pathContent: 'hidden' },
          { pathId: 103, mediaId: 101, pathContent: 'archived', deleteFlag: 1 },
        ],
      })
      await db.mediaPermisson.create({ data: { userId: visibleUser, mediaId: 101 } })
      await db.manga.createMany({
        data: mangaIds.map((mangaId, i) => ({
          mangaId,
          mangaName: i === 0 ? 'Zulu' : i === 1 ? 'Alpha' : `Title ${mangaId}`,
          mangaPath: String(mangaId),
          mediaId: i === 30 ? 102 : 101,
          pathId: i === 30 ? 102 : i === 32 ? 103 : 101,
          deleteFlag: i === 31 ? 1 : 0,
          updateTime: mangaTime,
          chapterCount: i === 0 ? 2 : 0,
        })),
      })
      await db.tag.createMany({
        data: Array.from({ length: 205 }, (_, i) => ({ tagId: i + 101, tagName: `Tag ${i + 1}` })),
      })
      await db.mangaTag.createMany({
        data: [
          ...mangaIds.map(mangaId => ({ tagId: 101, mangaId })),
          ...mangaIds.slice(10, 20).map(mangaId => ({ tagId: 102, mangaId })),
          { tagId: 103, mangaId: mangaIds[30] },
        ],
      })
      await db.chapter.createMany({
        data: [
          { chapterId: 101, chapterName: 'Second', chapterPath: '2', deleteFlag: 0 },
          { chapterId: 102, chapterName: 'First', chapterPath: '1', deleteFlag: 0 },
          { chapterId: 103, chapterName: 'Deleted', chapterPath: '3', deleteFlag: 1 },
        ].map(chapter => ({ ...chapter, mangaId: mangaIds[0], mediaId: 101, pathId: 101, updateTime: chapterTime })),
      })
      await db.history.createMany({
        data: [101, 101, 103].map(chapterId => ({ chapterId, mangaId: mangaIds[0], userId: visibleUser, mediaId: 101 })),
      })
      const readFixtures = [
        { mangaIndex: 10, reads: 2 },
        { mangaIndex: 30, reads: 5 },
        { mangaIndex: 31, reads: 7 },
        { mangaIndex: 32, reads: 9 },
      ]
      for (const { mangaIndex, reads } of readFixtures) {
        const chapter = await db.chapter.create({
          data: {
            chapterName: 'Read fixture',
            chapterPath: 'fixture',
            mangaId: mangaIds[mangaIndex],
            mediaId: mangaIndex === 30 ? 102 : 101,
            pathId: mangaIndex === 30 ? 102 : mangaIndex === 32 ? 103 : 101,
          },
        })
        const { chapterId, mangaId, mediaId } = chapter
        await db.history.createMany({
          data: Array.from({ length: reads }, () => ({ chapterId, mangaId, mediaId, userId: admin })),
        })
      }
      await db.collect.createMany({
        data: [
          { collectType: 'manga', mangaId: mangaIds[0] },
          { collectType: 'manga', mangaId: mangaIds[1] },
          ...[101, 102, 103].map(chapterId => ({ collectType: 'chapter', mangaId: mangaIds[0], chapterId })),
        ].map(row => ({ ...row, userId: visibleUser, mediaId: 101, updateTime: collectTime })),
      })
      await db.latest.create({ data: { chapterId: 101, mangaId: mangaIds[0], userId: visibleUser, page: 2 } })
    } catch (error) {
      await db.$disconnect()
      await rm(dir, { recursive: true, force: true })
      throw error
    }
    return async () => {
      await db.$disconnect()
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('counts distinct visible manga before slicing overlapping tags into pages', async ({ assert }) => {
    const query = { pageSize: '24', tagIds: '101,102' }
    const first = await tags.tags_manga(context(visibleUser, { ...query, page: '1' }))
    const second = await tags.tags_manga(context(visibleUser, { ...query, page: '2' }))
    assert.equal(first.count, 30)
    assert.equal(second.count, 30)
    assert.lengthOf(first.list, 24)
    assert.lengthOf(second.list, 6)
    assert.deepEqual([...first.list, ...second.list].map(row => row.mangaId), mangaIds.slice(0, 30).reverse())
    assert.isNumber(first.list[0].mangaTagId)
    assert.notProperty(first.list[0], 'mangaTags')
    const ascending = await tags.tags_manga(context(visibleUser, { ...query, order: 'id' }))
    assert.equal(ascending.list[0].mangaId, mangaIds[0])
    const blocked = await tags.tags_manga(context(noPermissions, query))
    assert.deepEqual(blocked, { code: 200, message: '', list: [], count: 0 })
    assert.equal((await tags.tags_manga(context(admin, query))).count, 31)
  })

  test('requires all selected tags in intersection mode before counting and paging', async ({ assert }) => {
    const query = { match: 'intersection', pageSize: '6', tagIds: '101,102,102' }
    const first = await tags.tags_manga(context(visibleUser, query))
    const second = await tags.tags_manga(context(visibleUser, { ...query, page: '2' }))
    assert.equal(first.count, 10)
    assert.equal(second.count, 10)
    assert.lengthOf(first.list, 6)
    assert.lengthOf(second.list, 4)
    assert.deepEqual([...first.list, ...second.list].map(row => row.mangaId), mangaIds.slice(10, 20).reverse())

    const hidden = { match: 'intersection', tagIds: '101,103' }
    assert.equal((await tags.tags_manga(context(visibleUser, hidden))).count, 0)
    assert.equal((await tags.tags_manga(context(admin, hidden))).count, 1)
    assert.equal((await tags.tags_manga(context(admin, { ...hidden, tagIds: '102,103' }))).count, 0)
  })

  test('lists over 200 tags with scoped manga counts and keeps unassigned tags', async ({ assert }) => {
    const unpaged = await tags.index(context(visibleUser, { nopage: 'true', page: 1, pageSize: 24 }))
    assert.equal(unpaged.count, 204)
    assert.lengthOf(unpaged.list, 204)
    assert.deepEqual(unpaged.list.slice(0, 3).map(row => [row.tagId, row.mangaCount]), [[101, 30], [102, 10], [104, 0]])
    assert.notProperty(unpaged.list[0], 'readCount')
    assert.notInclude(unpaged.list.map(row => row.tagId), 103)
    assert.equal((await tags.index(context(admin))).count, 205)
    assert.equal((await tags.index(context(noPermissions))).count, 0)
    const paginated = await tags.index(context(visibleUser, { page: 2, pageSize: 24 }))
    assert.equal(paginated.count, unpaged.count)
    assert.lengthOf(paginated.list, 24)
  })

  test('totals reading records from the manga visible to the current user', async ({ assert }) => {
    const query = { includeReadCount: 'true', nopage: 'true' }
    const reader = await tags.index(context(visibleUser, query))
    assert.deepEqual(reader.list.slice(0, 3).map(row => [row.tagId, row.readCount]), [[101, 5], [102, 2], [104, 0]])
    assert.notInclude(reader.list.map(row => row.tagId), 103)

    const administrator = await tags.index(context(admin, query))
    assert.deepEqual(administrator.list.slice(0, 3).map(row => [row.tagId, row.readCount]), [[101, 10], [102, 2], [103, 5]])

    const paginated = await tags.index(context(visibleUser, { includeReadCount: 'true', page: 2, pageSize: 1 }))
    assert.equal(paginated.count, reader.count)
    assert.deepEqual(paginated.list.map(row => [row.tagId, row.readCount]), [[102, 2]])
  })

  test('orders collections and returns cover versions independently of collection time', async ({ assert }) => {
    const query = { page: 1, pageSize: 2, order: 'name' }
    const mangas = await collects.mangas(context(visibleUser, query))
    assert.deepEqual(mangas.list.map(row => row.mangaName), ['Alpha', 'Zulu'])
    assert.deepEqual(mangas.list.map(row => row.updateTime), [mangaTime, mangaTime])
    assert.deepEqual(mangas.list.map(row => row.collectTime), [collectTime, collectTime])
    assert.equal(mangas.list[1].chapterCount, 2)
    assert.equal(mangas.list[1].unWatched, 1)
    const chapters = await collects.chapters(context(visibleUser, query))
    assert.deepEqual(chapters.list.map(row => row.chapterName), ['First', 'Second'])
    assert.deepEqual(chapters.list.map(row => row.updateTime), [chapterTime, chapterTime])
    assert.deepEqual(chapters.list.map(row => row.collectTime), [collectTime, collectTime])
    assert.equal(chapters.count, 2)
    assert.equal(chapters.list[1].latest.page, 2)
    const first = await collects.chapters(context(visibleUser, { page: 1, pageSize: 1, order: 'id' }))
    assert.equal(first.list[0].chapterId, 101)
    const tied = await collects.chapters(context(visibleUser, { page: 1, pageSize: 1 }))
    assert.equal(tied.list[0].chapterId, 102)
  })

  test('preserves totals on empty pages and offers a compatible summary', async ({ assert }) => {
    const outOfRange = { page: 99, pageSize: 1 }
    for (const result of [
      await collects.mangas(context(visibleUser, outOfRange)),
      await collects.chapters(context(visibleUser, outOfRange)),
    ]) assert.deepEqual(result, { code: 200, message: '', list: [], count: 2 })
    const summary = await collects.index(context(visibleUser, { summary: 'true' }))
    assert.equal(summary.count, 4)
    assert.sameMembers(Object.keys(summary.list[0]), ['collectId', 'collectType', 'mangaId', 'chapterId'])
    const full = await collects.index(context(visibleUser))
    assert.deepEqual(full.list[0].updateTime, collectTime)
  })

  test('can replay the index migration on an already indexed database', async ({ assert }) => {
    await applyMigration(db, indexMigration)
    const historyIndexes = await db.$queryRaw<Array<{ name: string }>>`PRAGMA index_list('history')`
    assert.include(historyIndexes.map(index => index.name), 'idxHistoryUserMangaChapter')
  })

  test('filters all history before counting and paging the current user’s manga', async ({ assert }) => {
    const books = [
      { mangaId: 2101, mangaName: 'Window % old', read: '2025-01-01', userId: visibleUser },
      { mangaId: 2102, mangaName: 'Window % recent', read: '2025-02-01', userId: visibleUser },
      { mangaId: 2103, mangaName: 'Window X decoy', read: '2025-03-01', userId: visibleUser },
      { mangaId: 2104, mangaName: 'Window % another user', read: '2025-04-01', userId: noPermissions },
    ]
    for (const { mangaId, mangaName, read, userId } of books) {
      const library = { mediaId: 101, pathId: 101 }
      await db.manga.create({ data: { ...library, mangaId, mangaName, mangaPath: String(mangaId) } })
      const { chapterId } = await db.chapter.create({ data: { ...library, mangaId, chapterName: 'Chapter', chapterPath: '1' } })
      const record = { mangaId, chapterId, mediaId: library.mediaId, userId, createTime: new Date(read) }
      await db.history.createMany({ data: mangaId === 2102 ? [record, record] : [record] })
    }

    const history = new HistoriesController(db)
    const base = { page: 1, pageSize: 1, keyword: '  window %  ' }
    const first = await history.index(context(visibleUser, base))
    const second = await history.index(context(visibleUser, { ...base, page: 2 }))
    assert.equal(first.count, 2)
    assert.equal(second.count, 2)
    assert.deepEqual(first.list.map((row) => row.mangaId), [2102])
    assert.deepEqual(second.list.map((row) => row.mangaId), [2101])

    const readSince = new Date('2025-02-01').getTime()
    const recent = await history.index(context(visibleUser, { ...base, readSince }))
    assert.equal(recent.count, 1)
    assert.deepEqual(recent.list.map((row) => row.mangaId), [2102])
    const emptyPage = await history.index(context(visibleUser, { ...base, readSince, page: 2 }))
    assert.equal(emptyPage.count, 1)
    assert.deepEqual(emptyPage.list, [])
  })

  test('searches all visible bookmarks before paging without grouping saved pages', async ({ assert }) => {
    const library = { mediaId: 101, pathId: 101 }
    const mangaId = 3101
    await db.manga.create({ data: { ...library, mangaId, mangaName: 'Hidden Orbit', mangaPath: 'orbit' } })
    const { chapterId } = await db.chapter.create({
      data: { ...library, mangaId, chapterName: 'Chapter 1', chapterPath: '1' },
    })
    const deletedChapter = await db.chapter.create({
      data: { ...library, mangaId, chapterName: 'Deleted chapter', chapterPath: '2', deleteFlag: 1 },
    })
    const saved = { userId: visibleUser, mediaId: library.mediaId, mangaId, chapterId, createTime: mangaTime }
    await db.bookmark.createMany({ data: [
      { ...saved, page: 3 },
      { ...saved, page: 8 },
      { ...saved, page: 9, userId: noPermissions },
      { ...saved, page: 10, chapterId: deletedChapter.chapterId },
      { ...saved, page: 11, chapterId: 101, mangaId: mangaIds[0], createTime: collectTime },
    ] })
    await db.latest.create({ data: { chapterId, mangaId, userId: visibleUser, page: 12 } })

    const bookmarks = new BookmarksController(db)
    const withoutFilter = await bookmarks.index(context(visibleUser, { page: 1, pageSize: 1 }))
    assert.equal(withoutFilter.count, 3)
    assert.equal(withoutFilter.list[0].page, 11)

    const query = { pageSize: 1, keyword: '  hidden orbit  ' }
    const first = await bookmarks.index(context(visibleUser, { ...query, page: 1 }))
    const second = await bookmarks.index(context(visibleUser, { ...query, page: 2 }))
    assert.equal(first.count, 2)
    assert.equal(second.count, 2)
    assert.deepEqual([...first.list, ...second.list].map(row => row.page), [8, 3])
    assert.equal(first.list[0].mangaName, 'Hidden Orbit')
    assert.equal(first.list[0].latest.page, 8)
    assert.equal((await bookmarks.index(context(visibleUser, { keyword: query.keyword, chapterId }))).count, 2)
    assert.deepEqual(await bookmarks.index(context(visibleUser, { ...query, page: 99 })), {
      code: 200, message: '', list: [], count: 2,
    })
  })

  test('marks selected chapters and entire manga in batches without duplicating history', async ({ assert }) => {
    const histories = new HistoriesController(db)
    const mark = (userId: number, mediaLimit: number[], target: string, ids: number[]) => histories.read_batch({
      request: { userId, user: { role: 'user', mediaLimit }, all: () => ({ target, ids }) },
      response: { json: (body: unknown) => body },
    } as unknown as HttpContextWithUserId)
    const hidden = await db.chapter.findFirstOrThrow({ where: { mangaId: mangaIds[30] } })
    const first = await mark(visibleUser, [101], 'chapter', [101, 101, 103, hidden.chapterId])
    assert.deepEqual(first.data, { matchedIds: [101], chapterCount: 1 })
    const key = { chapterId: 101, userId: visibleUser }
    const finished = await db.latest.findUniqueOrThrow({ where: { chapterId_userId: key } })
    assert.equal(finished.finish, 1)
    assert.equal(finished.page, 2)
    assert.equal(await db.history.count({ where: key }), 2)
    assert.equal(await db.latest.count({ where: { userId: visibleUser, chapterId: { in: [102, 103, hidden.chapterId] } } }), 0)

    const mangaId = mangaIds[1]
    await db.chapter.createMany({ data: Array.from({ length: 101 }, (_, index) => ({
      mangaId, mediaId: 101, pathId: 101, chapterName: `Batch ${index}`, chapterPath: `batch/${index}`,
    })) })
    const whole = await mark(visibleUser, [101], 'manga', [mangaIds[0], mangaId, mangaIds[30]])
    assert.sameMembers(whole.data.matchedIds, [mangaIds[0], mangaId])
    assert.equal(whole.data.chapterCount, 103)
    assert.equal(await db.latest.count({ where: { userId: visibleUser, mangaId, finish: 1 } }), 101)
    await mark(visibleUser, [101], 'manga', [mangaIds[0], mangaId])
    assert.equal(await db.history.count({ where: { userId: visibleUser, mangaId } }), 101)
    assert.deepEqual(await db.latest.findUnique({ where: { chapterId_userId: key } }), finished)
    assert.deepEqual((await mark(noPermissions, [], 'chapter', [101])).data, { matchedIds: [], chapterCount: 0 })
    assert.equal(await db.latest.count({ where: { userId: noPermissions, chapterId: 101 } }), 0)
  })
})
