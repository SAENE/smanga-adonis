/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { createReadStream } from 'node:fs'
import router from '@adonisjs/core/services/router'
import { frontendEnabled, frontendIndexPath, resolveFrontendFile } from '#utils/frontend_assets'
import '#start/api_docs'

const MIME_TYPES: Record<string, string> = {
  html: 'text/html',
  js: 'application/javascript',
  mjs: 'application/javascript',
  css: 'text/css',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  txt: 'text/plain',
  xml: 'application/xml',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
}
const UsersController = () => import('#controllers/users_controller')
const CollectsController = () => import('#controllers/collects_controller')
const CompressesController = () => import('#controllers/compresses_controller')
const HistoriesController = () => import('#controllers/histories_controller')
const LatestsController = () => import('#controllers/latests_controller')
const LogsController = () => import('#controllers/logs_controller')
const LoginController = () => import('#controllers/login_controller')
const TasksController = () => import('#controllers/tasks_controller')
const ScanRunsController = () => import('#controllers/scan_runs_controller')
const ScanTemplatesController = () => import('#controllers/scan_templates_controller')
const MediaController = () => import('#controllers/media_controller')
const PathsController = () => import('#controllers/paths_controller')
const StorageRootsController = () => import('#controllers/storage_roots_controller')
const BookmarksController = () => import('#controllers/bookmarks_controller')
const TagsController = () => import('#controllers/tags_controller')
const MangaController = () => import('#controllers/manga_controller')
const chaptersController = () => import('#controllers/chapters_controller')
const ImagesController = () => import('#controllers/images_controller')
const CoverAdminController = () => import('#controllers/cover_admin_controller')
const MangaTagController = () => import('#controllers/manga_tags_controller')
const ChartsController = () => import('#controllers/charts_controller')
const SearchesController = () => import('#controllers/searches_controller')
const ConfigsController = () => import('#controllers/configs_controller')
const TestsController = () => import('#controllers/tests_controller')
const DeploysController = () => import('#controllers/deploys_controller')
const FilesController = () => import('#controllers/files_controller')
const SharesController = () => import('#controllers/shares_controller')
const SyncsController = () => import('#controllers/syncs_controller')
const HomepageController = () => import('#controllers/homepage_controller')
const OpdsController = () => import('#controllers/opds_controller')
const TrackerNodesController = () => import('#controllers/tracker/tracker_nodes_controller')
const TrackerGroupsController = () => import('#controllers/tracker/tracker_groups_controller')
const TrackerSharesController = () => import('#controllers/tracker/tracker_shares_controller')
const TrackerSyncController = () => import('#controllers/tracker/tracker_sync_controller')
const TrackerAdminGroupsController = () => import('#controllers/tracker/tracker_admin_groups_controller')
const TrackerAdminNodesController = () => import('#controllers/tracker/tracker_admin_nodes_controller')
const P2PGroupsController = () => import('#controllers/p2p/p2p_groups_controller')
const P2PSharesController = () => import('#controllers/p2p/p2p_shares_controller')
const P2PPeersController = () => import('#controllers/p2p/p2p_peers_controller')
const P2PServeController = () => import('#controllers/p2p/p2p_serve_controller')
const P2PVerifyController = () => import('#controllers/p2p/p2p_verify_controller')
const P2PTransfersController = () => import('#controllers/p2p/p2p_transfers_controller')
const SystemToolsController = () => import('#controllers/system_tools_controller')

router.group(() => {
router.get('/', async () => {
  return {
    hello: 'world',
  }
})

router.get('/test', async ({ request }) => {
  request
})
router.get('/test1', [TestsController, 'index'])
router.get('/test/unrar', [TestsController, 'unrar2'])
router.get('/test/7z', [TestsController, 'un7z'])
router.get('/test/7z1', [TestsController, 'zzz'])
router.get('/test/7z2', [TestsController, 'zzz'])
router.get('/test/log', [TestsController, 'log'])
router.get('/test/zip', [TestsController, 'zip'])
router.get('/test/m', [TestsController, 'test'])
router.get('/test/zip2', [TestsController, 'zip2'])


router.any('/image', [ImagesController, 'index'])
router.post('/image/upload', [ImagesController, 'upload'])
router.post('/image/cover-preview', [CoverAdminController, 'preview'])
router.post('/image/cover/:kind/:id', [() => import('#controllers/covers_controller'), 'show'])
router.get('/image/cover/:kind/:id', [() => import('#controllers/covers_controller'), 'show'])

// 部署
router.get('/deploy/status', [DeploysController, 'status'])
router.post('/deploy/test-connection', [DeploysController, 'testConnection'])
router.get('/deploy/database-get', [DeploysController, 'database_get'])
router.get('/deploy/database-test', [DeploysController, 'database_test'])
router.get('/deploy/database-check', [DeploysController, 'database_check'])
// 首次部署初始化（无鉴权）
router.post('/deploy/init', [DeploysController, 'init'])
router.post('/deploy/init-account', [DeploysController, 'initAccount'])

// 收藏模块 collect
router.get('/collect', [CollectsController, 'index'])
router.get('/collect-manga', [CollectsController, 'mangas'])
router.get('/collect-chapter', [CollectsController, 'chapters'])
router.get('/collect/:collectId', [CollectsController, 'show'])
router.post('/collect', [CollectsController, 'create'])
router.put('/collect/:collectId', [CollectsController, 'update'])
router.delete('/collect/:collectId', [CollectsController, 'destroy'])
router.post('/collect/batch-delete', [CollectsController, 'destroy_batch'])
router.post('/collect-manga/:mangaId', [CollectsController, 'collect_manga'])
router.get('/manga-iscollect/:mangaId', [CollectsController, 'is_collect'])
router.post('/collect-chapter/:chapterId', [CollectsController, 'collect_chapter'])
router.get('/chapter-iscollect/:chapterId', [CollectsController, 'is_collect'])

// 书签
router.get('/bookmark', [BookmarksController, 'index'])
router.get('/bookmark/:bookmarkId', [BookmarksController, 'show'])
router.post('/bookmark', [BookmarksController, 'create'])
router.put('/bookmark/:bookmarkId', [BookmarksController, 'update'])
router.delete('/bookmark/:bookmarkId', [BookmarksController, 'destroy'])
router.delete('/bookmark/:bookmarkIds/batch', [BookmarksController, 'destroy_batch'])

// 压缩模块 compress
router.get('/compress', [CompressesController, 'index'])
router.get('/compress/:compressId', [CompressesController, 'show'])
router.post('/compress', [CompressesController, 'create'])
router.put('/compress/:compressId', [CompressesController, 'update'])
router.delete('/compress/:compressId', [CompressesController, 'destroy'])
router.delete('/compress/:compressIds/batch', [CompressesController, 'destroy_batch'])
router.delete('/compress-clear', [CompressesController, 'clear'])



// 历史记录模块 history
router.get('/history', [HistoriesController, 'index'])
router.get('/history/:historyId', [HistoriesController, 'show'])
router.post('/history', [HistoriesController, 'create'])
router.put('/history/:chapterId', [HistoriesController, 'update'])
router.delete('/history/:chapterId', [HistoriesController, 'destroy'])
router.post('/history/batch-delete', [HistoriesController, 'destroy_batch'])
router.post('/history/batch-read', [HistoriesController, 'read_batch'])
router.put('/read-all-chapters/:mangaId', [HistoriesController, 'read_all_chapters'])
router.put('/unread-all-chapters/:mangaId', [HistoriesController, 'unread_all_chapters'])
router.get('/chapter-is-read/:chapterId', [HistoriesController, 'chapter_is_read'])

// 最后阅读记录 latest
router.get('/latest', [LatestsController, 'index'])
router.get('/latest/progress', [LatestsController, 'progress'])
router.get('/latest/:mangaId', [LatestsController, 'show'])
router.post('/latest', [LatestsController, 'create'])
router.put('/latest/:chapterId', [LatestsController, 'update'])
router.delete('/latest/:chapterId', [LatestsController, 'destroy'])

// 日志模块 log
router.get('/log', [LogsController, 'index'])
router.get('/log/:logId', [LogsController, 'show'])
router.post('/log', [LogsController, 'create'])
router.put('/log/:logId', [LogsController, 'update'])
router.delete('/log/:logId', [LogsController, 'destroy'])

// 登录记录 login
router.get('/login', [LoginController, 'index'])
router.get('/login/:loginId', [LoginController, 'show'])
router.post('/login', [LoginController, 'create'])
router.put('/login/:loginId', [LoginController, 'update'])
router.delete('/login/:loginId', [LoginController, 'destroy'])

// 任务
router.get('/task', [TasksController, 'select'])
router.get('/task/failed', [TasksController, 'failed'])
router.post('/task/failed/:taskId/retry', [TasksController, 'retry'])
router.get('/task/:taskId', [TasksController, 'show'])
router.delete('/task/:taskId', [TasksController, 'destroy'])
router.delete('/task', [TasksController, 'destroy_all'])
router.delete('/task/:taskIds/batch', [TasksController, 'destroy_batch'])

// 系统工具
router.post('/system-tools/directory-migration/check', [SystemToolsController, 'checkDirectoryMigration'])
router.get('/system-tools/directory-migration/recent', [SystemToolsController, 'recentDirectoryMigrations'])
router.post('/system-tools/directory-migration/target', [SystemToolsController, 'createDirectoryMigrationTarget'])
router.post('/system-tools/directory-migration', [SystemToolsController, 'createDirectoryMigration'])

// 扫描报告
router.get('/scan-run', [ScanRunsController, 'index'])
router.get('/scan-run/:scanRunId', [ScanRunsController, 'show'])
router.get('/scan-run/:scanRunId/items', [ScanRunsController, 'items'])
router.get('/scan-template', [ScanTemplatesController, 'index'])

// 媒体库
router.get('/media', [MediaController, 'index'])
router.get('/media/:mediaId', [MediaController, 'show'])
router.post('/media', [MediaController, 'create'])
router.put('/media/:mediaId', [MediaController, 'update'])
router.post('/media/:mediaId/restore', [MediaController, 'restore'])
router.delete('/media/:mediaId', [MediaController, 'destroy'])
router.delete('/media/:mediaIds/batch', [MediaController, 'destroy_batch'])
router.put('/media-cover/:mediaId', [MediaController, 'poster'])
router.put('/media/:mediaId/scan', [MediaController, 'scan'])
router.post('/media/:mediaId/reload-meta', [MediaController, 'reload_meta'])

// 存储根
router.get('/storage-root', [StorageRootsController, 'index'])
router.post('/storage-root/check', [StorageRootsController, 'checkPath'])
router.get('/storage-root/:storageRootId', [StorageRootsController, 'show'])
router.post('/storage-root', [StorageRootsController, 'create'])
router.put('/storage-root/:storageRootId', [StorageRootsController, 'update'])
router.post('/storage-root/:storageRootId/check', [StorageRootsController, 'check'])
router.delete('/storage-root/:storageRootId', [StorageRootsController, 'destroy'])

// 路径
router.get('/path', [PathsController, 'index'])
router.post('/path/scan-preview', [PathsController, 'preview_unsaved'])
router.get('/path/:pathId/scan-preview', [PathsController, 'preview'])
router.get('/path/:pathId', [PathsController, 'show'])
router.post('/path', [PathsController, 'create'])
router.put('/path/:pathId', [PathsController, 'update'])
router.post('/path/:pathId/restore', [PathsController, 'restore'])
router.delete('/path/:pathId', [PathsController, 'destroy'])
router.delete('/path/:pathIds/batch', [PathsController, 'destroy_batch'])
router.put('/path/scan/:pathId', [PathsController, 'scan'])
router.put('/path/:pathId/rescan', [PathsController, 're_scan'])
router.post('/path/:pathId/reload-meta', [PathsController, 'reload_meta'])

// 标签
router.get('/tag', [TagsController, 'index'])
router.get('/tag/:tagId', [TagsController, 'show'])
router.post('/tag', [TagsController, 'create'])
router.put('/tag/:tagId', [TagsController, 'update'])
router.delete('/tag/:tagId', [TagsController, 'destroy'])
router.delete('/tag/:tagIds/batch', [TagsController, 'destroy_batch'])


router.get('/manga-tag/:mangaId', [TagsController, 'manga_tags'])
router.post('/manga-tag', [MangaTagController, 'create'])
router.delete('/manga-tag/:mangaTagId', [MangaTagController, 'destroy'])

router.get('/tags-manga', [TagsController, 'tags_manga'])

// 漫画
router.get('/manga', [MangaController, 'index'])
router.get('/manga/:mangaId', [MangaController, 'show'])
router.post('/manga', [MangaController, 'create'])
router.put('/manga/:mangaId', [MangaController, 'update'])
router.delete('/manga/:mangaId', [MangaController, 'destroy'])
router.delete('/manga/:mangaIds/batch', [MangaController, 'destroy_batch'])
router.put('/manga/:mangaId/scan', [MangaController, 'scan'])
router.put('/manga/:mangaId/reload-meta', [MangaController, 'reload_meta'])
router.post('/manga/batch/reload-meta', [MangaController, 'queue_reload_meta'])
router.put('/manga/:mangaId/meta', [MangaController, 'edit_meta'])
router.put('/manga/batch/tags', [MangaController, 'batch_tags'])
router.put('/manga/:mangaId/tags', [MangaController, 'add_tags'])
router.put('/manga/:mangaId/compress', [MangaController, 'compress_all'])
router.delete('/manga/:mangaId/compress', [MangaController, 'compress_delete'])

// 章节
router.get('/chapter', [chaptersController, 'index'])
router.get('/chapter/:chapterId', [chaptersController, 'show'])
router.post('/chapter', [chaptersController, 'create'])
router.put('/chapter/:chapterId', [chaptersController, 'update'])
router.delete('/chapter/:chapterId', [chaptersController, 'destroy'])
router.delete('/chapter/:chapterIds/batch', [chaptersController, 'destroy_batch'])
router.get('/chapter-images/:chapterId', [chaptersController, 'images'])
router.get('/chapter-first', [chaptersController, 'first'])
router.delete('/chapter/:chapterId/compress', [chaptersController, 'compress_delete'])

// 用户
router.get('/user', [UsersController, 'index'])
router.get('/user/me', [UsersController, 'me'])
router.get('/user/avatar/:userId', [UsersController, 'avatar'])
router.get('/user/:userId', [UsersController, 'show'])
router.post('/user', [UsersController, 'create'])
router.post('/user/avatar', [UsersController, 'uploadAvatar'])
router.put('/user/:userId', [UsersController, 'update'])
router.delete('/user/:userId', [UsersController, 'destroy'])

// 图表
router.get('chart-count', [ChartsController, 'count'])
router.get('chart-browse', [ChartsController, 'browse'])
router.get('chart-tag', [ChartsController, 'tag'])
router.get('chart-ranking', [ChartsController, 'ranking'])
router.get('chart-frequency', [ChartsController, 'frequency'])

// 搜索
router.get('/search-mangas', [SearchesController, 'mangas'])
router.get('/search-chapters', [SearchesController, 'chapters'])

// 分享
router.get('/share', [SharesController, 'index'])
router.get('/share/:shareId', [SharesController, 'show'])
router.post('/share', [SharesController, 'create'])
router.put('/share/:shareId', [SharesController, 'update'])
router.delete('/share/:shareId', [SharesController, 'destroy'])
router.delete('/share/:shareIds/batch', [SharesController, 'destroy_batch'])
router.get('/analysis', [SharesController, 'analysis'])
router.get('/analysis/chapters', [SharesController, 'analysis_chapters'])
router.get('/analysis/mangas', [SharesController, 'analysis_mangas'])
router.get('/analysis/images', [SharesController, 'analysis_images'])

// 同步
router.get('/sync', [SyncsController, 'select'])
router.post('/sync', [SyncsController, 'create'])
router.put('/sync/:syncId', [SyncsController, 'update'])
router.delete('/sync/:syncId', [SyncsController, 'destroy'])
router.delete('/sync/:syncIds/batch', [SyncsController, 'destroy_batch'])
router.post('/sync/execute/:syncId', [SyncsController, 'execute'])

// ============================================================
// Tracker 角色路由 - 由 TrackerAuthMiddleware 统一鉴权
// 仅当 smanga.json 里 p2p.enable=true 且 p2p.role.tracker=true 时生效
// ============================================================

// 节点生命周期
router.post('/tracker/node/register', [TrackerNodesController, 'register'])
router.post('/tracker/node/import', [TrackerNodesController, 'importNode'])
router.post('/tracker/node/heartbeat', [TrackerNodesController, 'heartbeat'])
router.patch('/tracker/node/me', [TrackerNodesController, 'update'])
router.delete('/tracker/node/me', [TrackerNodesController, 'deregister'])
// 网络可达性诊断(公开):返回 tracker 视角下的客户端真实 IP / 公私网分类
router.get('/tracker/node/whoami', [TrackerNodesController, 'whoami'])

// 群组管理
router.get('/tracker/group', [TrackerGroupsController, 'index'])
router.post('/tracker/group', [TrackerGroupsController, 'create'])
router.post('/tracker/group/join', [TrackerGroupsController, 'join'])
router.post('/tracker/group/:groupNo/leave', [TrackerGroupsController, 'leave'])
router.get('/tracker/group/:groupNo/members', [TrackerGroupsController, 'members'])
router.delete('/tracker/group/:groupNo/member/:nodeId', [TrackerGroupsController, 'kick'])
router.delete('/tracker/group/:groupNo', [TrackerGroupsController, 'dismiss'])
router.post('/tracker/group/:groupNo/invite', [TrackerGroupsController, 'invite'])

// 共享索引
router.post('/tracker/group/:groupNo/announce', [TrackerSharesController, 'announce'])
router.get('/tracker/group/:groupNo/shares', [TrackerSharesController, 'index'])
router.get('/tracker/group/:groupNo/seeds', [TrackerSharesController, 'seeds'])
// 共享清单(manifest)
router.get('/tracker/group/:groupNo/manifests', [TrackerSharesController, 'manifests'])
router.get('/tracker/group/:groupNo/manifest', [TrackerSharesController, 'manifest'])

// ============================================================
// Tracker 间同步接口 (/tracker/sync/*)
// 鉴权: X-Sync-Key 头(不走节点鉴权中间件)
// 供其他 tracker 定时拉取数据进行对账同步
// ============================================================
router.get('/tracker/sync/groups', [TrackerSyncController, 'groups'])
router.get('/tracker/sync/nodes', [TrackerSyncController, 'nodes'])
router.get('/tracker/sync/peers', [TrackerSyncController, 'peers'])
router.get('/tracker/sync/group/:groupNo/members', [TrackerSyncController, 'groupMembers'])
router.get('/tracker/sync/group/:groupNo/shares', [TrackerSyncController, 'groupShares'])
router.get('/tracker/sync/group/:groupNo/manifests', [TrackerSyncController, 'groupManifests'])

// ============================================================
// Tracker 管理员路由 (/tracker-admin/*)
// 走 auth_middleware (用户 token + admin 角色),不走节点鉴权
// 仅当本机开启 tracker 角色时控制器内部会再次校验
// 注意:故意使用 "tracker-admin" 而不是 "tracker/admin",
//      避免被 tracker_auth_middleware 当成节点接口拦截
// ============================================================
router.get('/tracker-admin/group', [TrackerAdminGroupsController, 'index'])
router.get('/tracker-admin/group/:groupNo', [TrackerAdminGroupsController, 'show'])
router.get('/tracker-admin/group/:groupNo/members', [TrackerAdminGroupsController, 'members'])
router.delete('/tracker-admin/group/:groupNo/member/:nodeId', [TrackerAdminGroupsController, 'kick'])
router.delete('/tracker-admin/group/:groupNo', [TrackerAdminGroupsController, 'destroy'])
router.get('/tracker-admin/node', [TrackerAdminNodesController, 'index'])
router.put('/tracker-admin/node/:nodeId/ban', [TrackerAdminNodesController, 'ban'])
router.get('/tracker-admin/node/:nodeId', [TrackerAdminNodesController, 'show'])
router.delete('/tracker-admin/node/:nodeId', [TrackerAdminNodesController, 'destroy'])

// 配置信息
router.get('client-user-config', [UsersController, 'config'])
router.get('serve-config', [ConfigsController, 'get'])
router.put('serve-config', [ConfigsController, 'set'])
router.post('serve-config/cover-cache/refresh', [CoverAdminController, 'refresh'])
router.get('serve-config/cover-cache/status', [CoverAdminController, 'status'])
router.put('user-config', [ConfigsController, 'user_config'])
// 手动触发节点向 Tracker 重新注册 (管理员)
router.post('/p2p/node/register-now', [ConfigsController, 'register_node_now'])
// 手动触发 Tracker 间数据同步 (管理员)
router.post('/p2p/tracker/sync-now', [ConfigsController, 'trigger_tracker_sync'])

// 资源文件
router.get('/file/apk', [FilesController, 'apk'])
router.get('/file', [FilesController, 'index'])
router.post('/file', [FilesController, 'index'])

// HomePage (gethomepage.dev) customapi 适配
// 通过 apikey 鉴权，不走 token 中间件; 详见 homepage_controller.ts
router.get('/homepage/statistic', [HomepageController, 'statistic'])

// ============================================================================
// OPDS 1.2 协议 (供 可达漫画 / Panels / Chunky 等第三方阅读器订阅)
// 鉴权方式: HTTP Basic Auth, 详见 auth_middleware.ts
// ============================================================================
router.get('/opds', [OpdsController, 'root'])
router.get('/opds/opensearch.xml', [OpdsController, 'opensearch'])
router.get('/opds/search', [OpdsController, 'search'])
router.get('/opds/latest', [OpdsController, 'latest'])
router.get('/opds/collects', [OpdsController, 'collects'])
router.get('/opds/libraries', [OpdsController, 'libraries'])
router.get('/opds/libraries/:mediaId', [OpdsController, 'library_mangas'])
router.get('/opds/manga/:mangaId', [OpdsController, 'manga_chapters'])
router.get('/opds/manga/:mangaId/cover', [OpdsController, 'manga_cover'])
router.get('/opds/chapter/:chapterId', [OpdsController, 'chapter_entry'])
router.get('/opds/chapter/:chapterId/cover', [OpdsController, 'chapter_cover'])
router.get('/opds/chapter/:chapterId/download', [OpdsController, 'chapter_download'])
router.get('/opds/chapter/:chapterId/page/:page', [OpdsController, 'chapter_page'])

// ============================================================================
// P2P 用户/管理接口 (/p2p/*)
// 鉴权: auth_middleware(用户 token)
// 注意: 与对等节点接口 /p2p/serve/* 通过子前缀隔离, 便于中间件按前缀区分
// ============================================================================
router.get('/p2p/group', [P2PGroupsController, 'index'])
router.get('/p2p/group/whoami', [P2PGroupsController, 'whoami'])
router.get('/p2p/group/by-no/:groupNo/detail', [P2PGroupsController, 'detail'])
router.get('/p2p/group/:id', [P2PGroupsController, 'show'])
router.post('/p2p/group/create', [P2PGroupsController, 'create'])
router.post('/p2p/group/join', [P2PGroupsController, 'join'])
router.post('/p2p/group/leave', [P2PGroupsController, 'leave'])
router.post('/p2p/group/kick', [P2PGroupsController, 'kick'])
router.post('/p2p/group/dismiss', [P2PGroupsController, 'dismiss'])
router.post('/p2p/group/refresh', [P2PGroupsController, 'refresh'])

router.get('/p2p/share', [P2PSharesController, 'index'])
router.post('/p2p/share/create', [P2PSharesController, 'create'])
router.put('/p2p/share/:id', [P2PSharesController, 'update'])
router.delete('/p2p/share/:id', [P2PSharesController, 'destroy'])
router.post('/p2p/share/announce', [P2PSharesController, 'announce'])

router.get('/p2p/peer/members/:groupNo', [P2PPeersController, 'members'])
router.get('/p2p/peer/shares/:groupNo', [P2PPeersController, 'shares'])
router.get('/p2p/peer/cache/:groupNo', [P2PPeersController, 'cache'])
// P2P 共享清单(manifest)
router.get('/p2p/peer/manifests/:groupNo', [P2PPeersController, 'manifests'])
router.get('/p2p/peer/manifest/:groupNo', [P2PPeersController, 'manifest'])
router.get('/p2p/peer/manifest/:groupNo/manga-tree', [P2PPeersController, 'mangaTree'])
router.get('/p2p/peer/manifest/:groupNo/chapter-tree', [P2PPeersController, 'chapterTree'])

// P2P 传输任务
router.get('/p2p/transfer', [P2PTransfersController, 'index'])
router.get('/p2p/transfer/:id', [P2PTransfersController, 'show'])
router.post('/p2p/transfer/pull', [P2PTransfersController, 'pull'])
router.post('/p2p/transfer/clear', [P2PTransfersController, 'clear'])
router.post('/p2p/transfer/:id/cancel', [P2PTransfersController, 'cancel'])
router.post('/p2p/transfer/:id/retry', [P2PTransfersController, 'retry'])
router.delete('/p2p/transfer/:id', [P2PTransfersController, 'destroy'])

// ============================================================================
// P2P 对等节点接口 (/p2p/serve/*)
// 鉴权: p2p_peer_auth_middleware(X-Node-Id + X-Group-No)
// 节点间直连(不经 nginx/反向代理),所以路径需与 adonis 实际监听一致
// ============================================================================
router.get('/p2p/serve/ping', [P2PServeController, 'ping'])
router.get('/p2p/serve/shares', [P2PServeController, 'shares'])
router.get('/p2p/serve/media/:mediaId/mangas', [P2PServeController, 'mangas'])
router.get('/p2p/serve/manga/:mangaId/chapters', [P2PServeController, 'chapters'])
router.get('/p2p/serve/manga/:mangaId/tree', [P2PServeController, 'tree'])
router.get('/p2p/serve/chapter/:chapterId/tree', [P2PServeController, 'chapter_tree'])
router.get('/p2p/serve/chapter/:chapterId/images', [P2PServeController, 'images'])
router.post('/p2p/serve/file', [P2PServeController, 'file'])
router.get('/p2p/serve/file', [P2PServeController, 'file'])
router.post('/p2p/serve/file/stat', [P2PServeController, 'file_stat'])

// ============================================================================
// P2P 节点公网可达性反向验证接口 (/p2p/verify/*)
// 公开访问(不走 P2PPeerAuthMiddleware,因为注册阶段调用方还没有群组上下文)
// ============================================================================
router.get('/p2p/verify/echo', [P2PVerifyController, 'echo'])
}).prefix('/api')

router.get('*', async ({ request, response }) => {
  const path = request.url().split('?')[0] || '/'
  if (path === '/api' || path.startsWith('/api/')) {
    return response.status(404).json({ code: 404, message: 'not found' })
  }

  if (request.method() !== 'GET') {
    return response.status(404).json({ code: 404, message: 'not found' })
  }

  const staticFile = resolveFrontendFile(path)
  if (staticFile) {
    const ext = path.split('.').pop()?.toLowerCase() || ''
    response.header('Content-Type', MIME_TYPES[ext] || 'application/octet-stream')
    return response.stream(createReadStream(staticFile))
  }

  const accept = request.header('accept') || ''
  if (accept && !accept.includes('text/html') && !accept.includes('*/*')) {
    return response.status(404).json({ code: 404, message: 'not found' })
  }

  if (!frontendEnabled()) {
    return response.status(404).json({ code: 404, message: 'frontend not found' })
  }

  response.header('Content-Type', 'text/html')
  return response.stream(createReadStream(frontendIndexPath()))
})
