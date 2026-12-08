import type { HttpContext } from '@adonisjs/core/http'
import { get_config, isCompressionSetting, normalizeCoverCompressionConfig, normalizeImageCompressionConfig } from '#utils/index'
import { serverConfigWrites, writeServerConfig } from '#services/server_config_file'
import { create_scan_cron } from '#services/cron_service'
import p2pIdentityService from '#services/p2p/p2p_identity_service'
import p2pHeartbeatService from '#services/p2p/p2p_heartbeat_service'
import { setConfigValidator, userConfigValidator } from '#validators/config'
import { hideDirectoryMigrationRecents, saveUserPreferences } from '#services/user_config_service'

/**
 * 将各种语义的真假值统一为布尔型(P2P 配置字段更习惯 true/false)
 */
function to_bool(value: any): boolean {
  return value === true || value === 1 || value === '1' || value === 'true'
}

export default class ConfigsController {
  public async get({ request, response }: HttpContext) {
    const user = (request as any).user
    const config = get_config()
    const { poster: _legacyPoster, ...compress } = config.compress ?? {}
    const imageCompress = normalizeImageCompressionConfig(config.imageCompress)
    const coverCompress = normalizeCoverCompressionConfig(config.coverCompress)
    const { enabled, defaultProfile, customWidth, customQuality } = imageCompress
    const { cacheMaxMB: _budget, cacheEnabled: _cache, ...publicCover } = coverCompress

    // 非管理员只返回基础配置，隐藏敏感信息
    if (user?.role !== 'admin') {
      const safeConfig = {
        compress,
        imageCompress: { enabled, defaultProfile, customWidth, customQuality },
        coverCompress: publicCover,
        scan: { auto: config.scan?.auto, interval: config.scan?.interval },
      }
      return response.json({ code: 200, message: '', data: safeConfig })
    }

    return response.json({
      code: 200,
      message: '',
      data: { ...config, compress, imageCompress, coverCompress },
    })
  }

  public async set({ request, response }: HttpContext) {
    const user = (request as any).user
    if (user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限', status: 'no permission' })
    }
    return serverConfigWrites.runExclusive(() => this.setConfig({ request, response }))
  }

  private async setConfig({ request, response }: Pick<HttpContext, 'request' | 'response'>) {
    const { key, value } = await setConfigValidator.validate(request.all())
    let config = get_config()
    delete config.compress?.poster

    const [scope, field] = key.split('.')
    if (scope === 'imageCompress' || scope === 'coverCompress') {
      const fields = field
        ? (key === `${scope}.${field}` ? { [field]: value } : {})
        : key === scope && value && typeof value === 'object' && !Array.isArray(value) ? value : {}
      const entries = Object.entries(fields)
      if (!entries.length || entries.some(([name, option]) => !isCompressionSetting(scope, name, option))) {
        return response.status(422).json({ code: 422, message: '图片压缩配置无效', status: 'validation failed' })
      }
      if (scope === 'coverCompress') {
        config.coverCompress = normalizeCoverCompressionConfig({ ...config.coverCompress, ...fields })
      } else {
        config.imageCompress = normalizeImageCompressionConfig({ ...config.imageCompress, ...fields })
      }
    }

    if (key === 'scan.interval') {
      config.scan.interval = value
    }

    if (key === 'scan.engine') {
      if (!['legacy', 'template-v1', 'template-v2'].includes(String(value))) {
        return response.status(422).json({
          code: 422,
          message: 'scan.engine 仅支持 legacy、template-v1、template-v2',
          status: 'validation failed',
        })
      }
      config.scan.engine = String(value)
    }

    if (key === 'scan.mediaPosterInterval') {
      config.scan.mediaPosterInterval = value
    }

    if (key === 'sync.interval') {
      config.sync.interval = value
    }

    if (key === 'scan.auto') {
      config.scan.auto = value
    }

    if (key === 'scan.reloadCover') {
      config.scan.reloadCover = value
    }

    if (key === 'scan.doNotCopyCover') {
      config.scan.doNotCopyCover = value
    }

    if (key === 'scan.ignoreHiddenFiles') {
      config.scan.ignoreHiddenFiles = value
    }

    if (key === 'scan.createMediaPoster') {
      config.scan.createMediaPoster = value
    }

    if (key === 'compress.bookmark') {
      config.compress.bookmark = value
    }

    if (key === 'compress.saveDuration') {
      config.compress.saveDuration = value
    }

    if (key === 'compress.sync') {
      config.compress.sync = value
    }

    if (key === 'compress.autoClear') {
      config.compress.autoClear = value
    }

    if (key === 'compress.clearCron') {
      config.compress.clearCron = value
    }

    if (key === 'compress.limit') {
      config.compress.limit = Number(value)
    }

    // OPDS 协议设置
    if (/^opds\./.test(key)) {
      if (!config.opds) {
        config.opds = { enabled: 1, pageSize: 30, baseUrl: '' }
      }
    }

    if (key === 'opds.enabled') {
      // 兼容 0/1 与 true/false
      config.opds.enabled =
        value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0
    }

    if (key === 'opds.pageSize') {
      const n = Number(value)
      config.opds.pageSize = Number.isFinite(n) && n > 0 ? n : 30
    }

    if (key === 'opds.baseUrl') {
      config.opds.baseUrl = String(value || '').trim()
    }

    // ===== P2P 协议设置 =====
    // 是否需要在写入后让节点用新身份/新 trackers 重新注册
    let needIdentityRefresh = false
    // 是否需要在写入后重启心跳服务(开关切换、间隔变更等)
    let needHeartbeatRestart = false

    if (/^p2p\./.test(key)) {
      // 兜底初始化,避免 smanga.json 旧版本里没有 p2p 节点
      if (!config.p2p) {
        config.p2p = {
          enable: false,
          role: { node: false, tracker: false },
          node: {
            nodeName: '',
            publicUrl: '',
            trackers: [],
            heartbeatInterval: 30,
          },
          tracker: {
            publicUrl: '',
            allowPublicRegister: true,
            requireInviteToRegister: false,
          },
        }
      }
      if (!config.p2p.role) config.p2p.role = { node: false, tracker: false }
      if (!config.p2p.node) config.p2p.node = {} as any
      if (!config.p2p.tracker) config.p2p.tracker = {} as any
      if ('listenPort' in config.p2p.node) delete config.p2p.node.listenPort
      if ('listenPort' in config.p2p.tracker) delete config.p2p.tracker.listenPort
    }

    if (key === 'p2p.enable') {
      config.p2p.enable = to_bool(value)
      needHeartbeatRestart = true
      // 重新打开 P2P 时,本地身份可能已过期/被清,触发一次重注册
      if (config.p2p.enable) needIdentityRefresh = true
    }

    if (key === 'p2p.role.node') {
      config.p2p.role.node = to_bool(value)
      needHeartbeatRestart = true
      needIdentityRefresh = true
    }

    if (key === 'p2p.role.tracker') {
      config.p2p.role.tracker = to_bool(value)
      // tracker 角色变更不直接影响节点身份,但会影响一体机自连兜底
      needIdentityRefresh = true
    }

    if (key === 'p2p.node.nodeName') {
      config.p2p.node.nodeName = String(value || '').trim()
      // nodeName 仅作为元数据展示,变更时下次心跳会随 publicUrl 一起上报
    }

    if (key === 'p2p.node.publicUrl') {
      // 允许用户填 "host" / "host:port" / "http(s)://host[:port]"
      // 这里仅去首尾空白和尾部斜杠,规范化工作交给服务层的 normalize_public_url
      const raw = String(value || '')
        .trim()
        .replace(/\/+$/, '')
      config.p2p.node.publicUrl = raw
      needIdentityRefresh = true
    }

    if (key === 'p2p.node.heartbeatInterval') {
      const n = Number(value)
      config.p2p.node.heartbeatInterval = Number.isFinite(n) && n >= 10 ? n : 30
      needHeartbeatRestart = true
    }

    if (key === 'p2p.node.trackers') {
      // 允许传 string[] 或 JSON 字符串,统一规范化
      let list: string[] = []
      if (Array.isArray(value)) {
        list = value as string[]
      } else if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed)
            if (Array.isArray(parsed)) list = parsed as string[]
          } catch {
            list = []
          }
        } else if (trimmed) {
          // 兼容逗号/换行分隔
          list = trimmed.split(/[\s,]+/).filter(Boolean)
        }
      }
      list = list.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))
      config.p2p.node.trackers = list
      needIdentityRefresh = true
    }

    if (key === 'p2p.tracker.publicUrl') {
      config.p2p.tracker.publicUrl = String(value || '').trim()
    }

    if (key === 'p2p.tracker.allowPublicRegister') {
      config.p2p.tracker.allowPublicRegister = to_bool(value)
    }

    if (key === 'p2p.tracker.requireInviteToRegister') {
      config.p2p.tracker.requireInviteToRegister = to_bool(value)
    }

    if (key === 'p2p.tracker.syncKey') {
      config.p2p.tracker.syncKey = String(value || '').trim()
    }

    if (key === 'p2p.tracker.syncIntervalSec') {
      const n = Number(value)
      config.p2p.tracker.syncIntervalSec = Number.isFinite(n) && n >= 30 ? n : 300
    }

    // ===== 队列设置 =====
    if (/^queue\./.test(key)) {
      if (!config.queue) {
        config.queue = {} as any
      }
      if (!config.queue.worker) {
        config.queue.worker = {} as any
      }
      if (!config.queue.workers) {
        config.queue.workers = {} as any
      }
      if (!config.queue.workers.background) {
        config.queue.workers.background = {} as any
      }
      if (!config.queue.workers.compress) {
        config.queue.workers.compress = {} as any
      }
      if (!config.queue.retry) {
        config.queue.retry = {} as any
      }
    }

    if (key === 'queue.worker.mode') {
      const modes = ['embedded', 'external', 'disabled']
      const raw = String(value || '').trim()
      config.queue.worker.mode = modes.includes(raw) ? raw : 'embedded'
    }

    if (key === 'queue.workers.background.concurrency') {
      const n = Number(value)
      config.queue.workers.background.concurrency = Number.isFinite(n) && n > 0 ? n : 1
    }

    if (key === 'queue.workers.compress.concurrency') {
      const n = Number(value)
      config.queue.workers.compress.concurrency = Number.isFinite(n) && n > 0 ? n : 1
    }

    if (key === 'queue.attempts') {
      const n = Number(value)
      config.queue.attempts = Number.isFinite(n) && n > 0 ? n : 3
    }

    if (key === 'queue.timeout') {
      const n = Number(value)
      config.queue.timeout = Number.isFinite(n) && n > 0 ? n : 120000
    }

    if (key === 'queue.pollIntervalMs') {
      const n = Number(value)
      config.queue.pollIntervalMs = Number.isFinite(n) && n > 0 ? n : 1000
    }

    // 检查并创建配置文件
    try {
      await writeServerConfig(config)
    } catch (err: any) {
      return response
        .status(500)
        .json({ code: 500, message: `配置写入失败: ${err?.message || err}`, status: 'error' })
    }

    // 更改扫描相关设置后 重新创建扫描任务
    if (/scan/.test(key)) {
      create_scan_cron()
    }

    // P2P 配置变更后的副作用处理(写文件成功后再触发,避免脏状态)
    if (needIdentityRefresh && config.p2p?.enable && config.p2p?.role?.node) {
      // 异步执行,不阻塞接口返回;失败不影响配置写入
      // 使用 manualRegister: 若本地身份在 tracker 端仍有效,仅推送新配置(publicUrl/端口/nodeName)
      // 而不会生成新 nodeId,避免每次改配置都污染 tracker 节点表
      p2pIdentityService
        .manualRegister()
        .then(({ results, reused }) => {
          const ok = results.filter((r) => r.success).length
          console.log(
            `[p2p] 配置变更,${reused ? '已更新' : '已重新注册'}节点,成功 ${ok}/${results.length}`
          )
        })
        .catch((err: any) => {
          console.warn(`[p2p] 配置变更后同步到 tracker 失败: ${err?.message || err}`)
        })
    }
    if (needHeartbeatRestart) {
      p2pHeartbeatService
        .restart()
        .then(() => {
          console.log('[p2p] 配置变更,心跳服务已重启')
        })
        .catch((err: any) => {
          console.warn(`[p2p] 心跳服务重启失败: ${err?.message || err}`)
        })
    }

    return response.json({ code: 200, message: '设置成功', data: config })
  }

  /**
   * 手动触发节点注册
   * - 校验 admin 权限
   * - 校验 p2p.enable 且 p2p.role.node 为 true
   * - 调用 p2pIdentityService.manualRegister():
   *     若本地身份在 tracker 端仍有效 → 仅推送最新信息(publicUrl/端口/nodeName)到 tracker,不换 nodeId
   *     若身份失效或本地无身份 → 走完整重注册流程
   * - 成功返回 nodeId 和 reused 标志(true=复用旧 id,false=新注册)
   * - 失败返回 tracker 端给出的具体原因
   */
  public async register_node_now({ request, response }: HttpContext) {
    const user = (request as any).user
    if (user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限', status: 'error' })
    }

    const cfg = get_config()?.p2p
    if (!cfg?.enable) {
      return response
        .status(400)
        .json({ code: 400, message: '请先开启 P2P(启用 P2P 开关)', status: 'error' })
    }
    if (!cfg?.role?.node) {
      return response
        .status(400)
        .json({ code: 400, message: '请先开启"作为节点(Node)"角色', status: 'error' })
    }

    try {
      const { results, anySuccess, reused } = await p2pIdentityService.manualRegister()
      const successCount = results.filter((r) => r.success).length
      const failCount = results.filter((r) => !r.success).length
      const nodeName = get_config()?.p2p?.node?.nodeName || ''
      return response.json({
        code: 200,
        message: `已完成注册: ${successCount} 成功, ${failCount} 失败`,
        data: { results, anySuccess, reused, nodeName },
      })
    } catch (err: any) {
      const reason = err?.message || String(err) || '未知错误'
      return response.status(500).json({ code: 500, message: reason, status: 'error' })
    }
  }

  /**
   * 手动触发 Tracker 间数据同步
   * - 校验 admin 权限
   * - 校验 p2p.enable 且 p2p.role.tracker 为 true
   * - 立即从所有 peer tracker 拉取群组/节点/成员数据
   */
  public async trigger_tracker_sync({ request, response }: HttpContext) {
    const user = (request as any).user
    if (user?.role !== 'admin') {
      return response.status(403).json({ code: 403, message: '无权限', status: 'error' })
    }

    const cfg = get_config()?.p2p
    if (!cfg?.enable) {
      return response
        .status(400)
        .json({ code: 400, message: '请先开启 P2P(启用 P2P 开关)', status: 'error' })
    }
    if (!cfg?.role?.tracker) {
      return response
        .status(400)
        .json({ code: 400, message: '请先开启"作为 Tracker"角色', status: 'error' })
    }
    if (!cfg?.tracker?.syncKey) {
      return response.status(400).json({ code: 400, message: '请先配置同步密钥', status: 'error' })
    }

    try {
      const { default: trackerSyncService } = await import('#services/tracker/tracker_sync_service')
      const result = await trackerSyncService.triggerSync()
      return response.json({
        code: result.ok ? 200 : 400,
        message: result.message,
        data: result,
      })
    } catch (err: any) {
      return response
        .status(500)
        .json({ code: 500, message: err?.message || '同步触发失败', status: 'error' })
    }
  }

  public async user_config({ request, response }: HttpContext) {
    const userId = (request as any).userId
    const { userConfig } = await userConfigValidator.validate(request.all())

    try {
      const user = await saveUserPreferences(userId, userConfig)
      return response.json({ code: 200, message: '更新成功', data: hideDirectoryMigrationRecents(user) })
    } catch (_error) {
      return response.status(404).json({ code: 404, message: '更新失败，用户不存在' })
    }
  }
}
