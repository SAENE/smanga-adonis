CREATE INDEX IF NOT EXISTS "idxHistoryUserMangaChapter" ON "history"("userId", "mangaId", "chapterId");
CREATE INDEX IF NOT EXISTS "idxCollectUserTypeUpdate" ON "collect"("userId", "collectType", "updateTime");
CREATE INDEX IF NOT EXISTS "idxCollectMangaId" ON "collect"("mangaId");
CREATE INDEX IF NOT EXISTS "idxCollectChapterId" ON "collect"("chapterId");
CREATE INDEX IF NOT EXISTS "idxChapterMangaActive" ON "chapter"("mangaId", "deleteFlag");
CREATE INDEX IF NOT EXISTS "idxMangaTagTagManga" ON "mangaTag"("tagId", "mangaId");
