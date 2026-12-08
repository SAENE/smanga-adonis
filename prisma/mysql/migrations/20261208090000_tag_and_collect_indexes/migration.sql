-- MySQL has no CREATE INDEX IF NOT EXISTS. Guard each index for migration retries.
SET @ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'history' AND index_name = 'idxHistoryUserMangaChapter'),
  'SELECT 1',
  'CREATE INDEX `idxHistoryUserMangaChapter` ON `history`(`userId`, `mangaId`, `chapterId`)'
);
PREPARE add_index FROM @ddl;
EXECUTE add_index;
DEALLOCATE PREPARE add_index;

SET @ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'collect' AND index_name = 'idxCollectUserTypeUpdate'),
  'SELECT 1',
  'CREATE INDEX `idxCollectUserTypeUpdate` ON `collect`(`userId`, `collectType`, `updateTime`)'
);
PREPARE add_index FROM @ddl;
EXECUTE add_index;
DEALLOCATE PREPARE add_index;

SET @ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'collect' AND index_name = 'idxCollectMangaId'),
  'SELECT 1',
  'CREATE INDEX `idxCollectMangaId` ON `collect`(`mangaId`)'
);
PREPARE add_index FROM @ddl;
EXECUTE add_index;
DEALLOCATE PREPARE add_index;

SET @ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'collect' AND index_name = 'idxCollectChapterId'),
  'SELECT 1',
  'CREATE INDEX `idxCollectChapterId` ON `collect`(`chapterId`)'
);
PREPARE add_index FROM @ddl;
EXECUTE add_index;
DEALLOCATE PREPARE add_index;

SET @ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'chapter' AND index_name = 'idxChapterMangaActive'),
  'SELECT 1',
  'CREATE INDEX `idxChapterMangaActive` ON `chapter`(`mangaId`, `deleteFlag`)'
);
PREPARE add_index FROM @ddl;
EXECUTE add_index;
DEALLOCATE PREPARE add_index;

SET @ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'mangaTag' AND index_name = 'idxMangaTagTagManga'),
  'SELECT 1',
  'CREATE INDEX `idxMangaTagTagManga` ON `mangaTag`(`tagId`, `mangaId`)'
);
PREPARE add_index FROM @ddl;
EXECUTE add_index;
DEALLOCATE PREPARE add_index;
