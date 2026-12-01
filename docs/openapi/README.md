# Smanga API 文档

在 `smanga-adonis` 中运行 `npm install` 和 `npm run dev`，然后打开 `/docs`。示例配置的端口为 `9797`，本地地址是 `http://localhost:9797/docs`。

- `/docs` 是 Swagger UI，可查看接口和在线试调。
- `/openapi.json` 是供 Swagger UI 或其他工具读取的 OpenAPI 规范。
- `openapi.yaml` 是文档源文件。接口参数、响应或鉴权变更时，同步更新这里。开发中保存 YAML 后刷新 `/docs` 即可看到更新。

文档覆盖已注册的 `/api` 路径和请求方法，按功能分组，包括书签、收藏、解压缓存、阅读历史、阅读进度、任务、共享、同步、Tracker 和 P2P。在 `/docs` 中可按分组名称筛选。Adonis 随 `GET` 注册的 `HEAD` 合并计入对应 `GET` 操作。

运行 `node ace test unit --files openapi_routes` 可检查文档与路由表是否一致。`/history/{id}`、`/latest/{id}` 和 `/manga-tag/{id}` 的 ID 含义由请求方法决定，见各操作的路径参数说明。

## 在线试调鉴权

1. 点击页面右上角的 **登录**，填写当前 Smanga 实例的用户名和密码。
2. 登录成功后，Swagger UI 会自动填入 `UserToken`，并用有效期为 2 小时的加密 Cookie 保存授权。有效期内刷新或重新打开 `/docs` 会恢复授权。
3. 在 **Authorize** 中点击 **Logout** 会清除保存的授权。如果返回 `401 用户信息失效`，可以重新登录。已有 token 也可通过 **Authorize** 手动填入，手动填入的 token 用于当前页面。

开发环境默认启用文档。生产环境需要在环境变量中设置 `API_DOCS_ENABLED=true`。`npm run build` 会把规范和页面复制到构建目录，部署新版文档时随应用一起发布。

## OPDS 阅读器接入

在阅读器中添加 `https://你的服务地址/api/opds`，使用 Smanga 用户名和密码进行 HTTP Basic Auth。Swagger 中通过 **Authorize → OpdsBasic** 填写同一组凭证。目录使用 Atom XML，搜索入口由 OpenSearch 描述文件提供。 [OPDS 1.2 规范](https://specs.opds.io/opds-1.2.html)

以下路径均相对于 `/api/opds`，请求方法均为 `GET`。

| 用途 | 路径 |
| --- | --- |
| 根目录与媒体库 | 根路径、`/libraries`、`/libraries/{mediaId}` |
| 搜索、更新与收藏 | `/opensearch.xml`、`/search?q=关键词`、`/latest`、`/collects` |
| 漫画与章节 | `/manga/{mangaId}`、`/chapter/{chapterId}` |
| 封面 | `/manga/{mangaId}/cover`、`/chapter/{chapterId}/cover` |
| 下载与逐页阅读 | `/chapter/{chapterId}/download`、`/chapter/{chapterId}/page/{page}` |

- `smanga.json` 中的 `opds.enabled` 默认为启用，设为 `0` 或 `false` 时接口返回 `404`。分页目录使用 `page`，每页数量由 `opds.pageSize` 控制，默认 30。
- OPDS 目录和搜索描述中的链接由 `opds.baseUrl` 拼接生成。当前实现留空时只推断协议和主机，生成的链接会缺少 `/api`。配置为外部服务地址加 `/api`，例如 `https://manga.example.com/api`，可让阅读器跟随正确的目录和下载链接。
- 图片目录下载时会打包为 CBZ。逐页阅读的页码在 Smanga 中从 `1` 开始，传 `0` 会返回 `400`。ZIP 可在首次读取时解压，RAR 和 7z 使用已有解压缓存，PDF 可整章下载。PSE 扩展规范的页码从 `0` 开始，阅读器对第一页的处理可能不同。 [OPDS-PSE 规范](https://vaemendis.net/opds-pse/)
