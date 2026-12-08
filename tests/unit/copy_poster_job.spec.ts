import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from '@japa/runner'
import sharp from 'sharp'
import AdmZip from 'adm-zip'
import CopyPosterJob from '#services/copy_poster_job'
import { isManagedCover, LibraryPathContext } from '#services/library_path_service'
import { findScannedMangaCover, prepareScannedChapterCover } from '#services/scanned_cover_service'
import { copiedPosterPath, path_poster } from '#utils/index'

test.group('copied posters', () => {
  test('groups new copies by kind and ID while keeping both layouts deletable', ({ assert }) => {
    const manga = copiedPosterPath('manga', 999)
    const chapter = copiedPosterPath('chapter', 1000)
    assert.equal(manga, path.join(path_poster(), 'manga', '0', 'smanga_manga_999.jpg'))
    assert.equal(chapter, path.join(path_poster(), 'chapter', '1', 'smanga_chapter_1000.jpg'))
    assert.isTrue(isManagedCover(manga, 'manga', 999))
    assert.isTrue(isManagedCover(chapter, 'chapter', 1000))
    assert.isTrue(
      isManagedCover(path.join(path_poster(), 'smanga_chapter_1000.jpg'), 'chapter', 1000)
    )
    assert.isFalse(isManagedCover(chapter, 'chapter', 1001))
  })

  test('creates the bucket on the first copy and honors an already queued flat target', async ({
    assert,
  }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-copy-poster-test-'))
    try {
      const inputPath = path.join(directory, 'source.jpg')
      const jpeg = await sharp({
        create: { width: 16, height: 16, channels: 3, background: 'blue' },
      })
        .jpeg()
        .toBuffer()
      await fs.writeFile(inputPath, jpeg)

      const poster = path.join(directory, 'poster')
      const bucketed = path.join(
        poster,
        path.relative(path_poster(), copiedPosterPath('chapter', 1000))
      )
      const flat = path.join(poster, 'smanga_chapter_1001.jpg')
      for (const outputPath of [bucketed, flat]) {
        await new CopyPosterJob({ inputPath, outputPath, maxSizeKB: 300 }).run()
        assert.isTrue((await fs.readFile(outputPath)).equals(jpeg))
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test('keeps large ordinary source covers as library-relative paths', async ({ assert }) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-source-cover-'))
    try {
      const library = new LibraryPathContext({
        storageRootId: 1, storageRoot: { storageRootId: 1, rootPath: root, enabled: 1, deleteFlag: 0 },
      })
      const manga = path.join(root, 'manga')
      const chapter = path.join(manga, 'chapter')
      await fs.mkdir(chapter, { recursive: true })
      await fs.writeFile(path.join(manga, 'cover.png'), Buffer.alloc(500_000))
      await fs.writeFile(path.join(chapter, '001.png'), Buffer.alloc(500_000))
      const options = {
        dir: chapter, metadataDir: '', cloud: false, chapterType: 'img', chapterId: 3,
        taskName: 'scan_fixture', cacheDirectory: path.join(root, 'cache'), libraryPath: library,
      }
      const noCopy = async () => { assert.fail('ordinary covers must not enqueue a copy') }
      assert.equal(library.toStoredDataPath(findScannedMangaCover(manga, '', false)), 'manga/cover.png')
      assert.equal((await prepareScannedChapterCover(options, noCopy))?.stored, 'manga/chapter/001.png')
      await fs.writeFile(chapter + '.webp', Buffer.alloc(500_000))
      assert.equal((await prepareScannedChapterCover(options, noCopy))?.stored, 'manga/chapter.webp')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  test('queues an untouched archive cover and replaces the poster atomically', async ({ assert }) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'smanga-archive-cover-'))
    try {
      const png = await sharp({
        create: { width: 900, height: 1300, channels: 4, background: 'rebeccapurple' },
      }).png().toBuffer()
      const archive = path.join(root, 'chapter.cbz')
      const zip = new AdmZip()
      zip.addFile('nested/cover.png', png)
      zip.writeZip(archive)
      const poster = path.join(root, 'poster', 'cover.jpg')
      await fs.mkdir(path.dirname(poster), { recursive: true })
      await fs.writeFile(poster, 'old poster')
      const cover = await prepareScannedChapterCover({
        dir: archive, metadataDir: '', cloud: false, chapterType: 'zip', chapterId: 123,
        taskName: 'reload_fixture', cacheDirectory: path.join(root, 'cache'), libraryPath: new LibraryPathContext(),
      }, async task => {
        assert.equal(task.command, 'copyPoster')
        assert.equal(task.args.maxSizeKB, 0)
        assert.equal(task.args.outputPath, copiedPosterPath('chapter', 123))
        assert.isTrue((await fs.readFile(task.args.inputPath)).equals(png))
        await new CopyPosterJob({ ...task.args, outputPath: poster }).run()
      })
      assert.equal(cover?.stored, copiedPosterPath('chapter', 123))
      assert.isTrue((await fs.readFile(poster)).equals(png))
      assert.deepEqual(await fs.readdir(path.dirname(poster)), ['cover.jpg'])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
