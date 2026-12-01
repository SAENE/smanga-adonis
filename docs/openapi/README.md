# Smanga API 文档

在 `smanga-adonis` 中运行 `npm install` 和 `npm run dev`，然后打开 `/docs`。示例配置的端口为 `9797`，本地地址是 `http://localhost:9797/docs`。

- `/docs` 是 Swagger UI，可查看接口和在线试调。
- `/openapi.json` 是供 Swagger UI 或其他工具读取的 OpenAPI 规范。
- `openapi.yaml` 是文档源文件。接口参数、响应或鉴权变更时，同步更新这里。开发中保存 YAML 后刷新 `/docs` 即可看到更新。

## 在线试调鉴权

1. 点击页面右上角的 **登录**，填写当前 Smanga 实例的用户名和密码。
2. 登录成功后，Swagger UI 会自动填入 `UserToken`，并用有效期为 2 小时的加密 Cookie 保存授权。有效期内刷新或重新打开 `/docs` 会恢复授权。
3. 在 **Authorize** 中点击 **Logout** 会清除保存的授权。如果返回 `401 用户信息失效`，可以重新登录。已有 token 也可通过 **Authorize** 手动填入，手动填入的 token 用于当前页面。

开发环境默认启用文档。生产环境需要在环境变量中设置 `API_DOCS_ENABLED=true`。`npm run build` 会把规范和页面复制到构建目录，部署新版文档时随应用一起发布。
