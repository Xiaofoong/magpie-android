# 上游与许可

- 来源：https://github.com/magpie-community/plugins/tree/164f380dc189e8ef252bf68cd5e8c8f610fea5aa/packages/loomy
- 包：`@magpie-community/opencode-loomy-auth`，版本 **0.1.23**。
- 固定提交：`164f380dc189e8ef252bf68cd5e8c8f610fea5aa`。
- `vendor/loomy/index.mjs` SHA-256：`9b42db6a7e756e2d8403b6f7d9f1c88bd50ee6b4677ae4fce0a384e6019b3cc4`。
- 许可：MIT；上游原许可原文保存在 `vendor/loomy/LICENSE`，原包元数据在同目录 `package.json`。

本版打包时 npm registry 对此包返回 404，所以固定并随包携带上游代码，运行时不在线下载代码或依赖。该文件原样保存；手机入口适配在 `index.mjs` 和 `lib/mobile.mjs`。

上游注明请求形态移植自 MIT 项目 aimod-cc/agent2api 的 providers/loomy。

## 0.1.1 网页登录同步

`lib/web-session.mjs` 是本项目独立编写的官网 API 适配，依据 2026-12-20 官网公开前端的请求形态：

- 来源页面：https://loomy.xunfei.cn/
- 当时页面引用的脚本：`/_next/static/chunks/8841-8d51ba5ff82f5311.js`（不随本插件分发）。
- 官网正常流程：创建短信验证会话、打开官网验证页、轮询验证状态、验证通过才发送短信、使用短信登录取得服务器设置的 Cookie，并请求 `/api/auth/me` 核对账号。
- 官网路径转换器会把这些逻辑 `/api/auth/*` 地址映射成实际的 `/api/workspace/auth/*` 地址（包含验证页）；插件按该实际地址发送请求，不使用返回 404 的旧路径。

没有复制官网界面实现；服务端会话与验证码由官方接口产生，插件不生成或绕过验证。网页会话保存在 Magpie 已有的该账号字段里，没有新建开发者服务器或公网回调。

0.1.2 的 `lib/accounts.mjs` 兼容未在同步入口传入 `ctx.account` 的宿主：只记录正常 loader/usage/checkin 调用收到的本供应商账号 getter；在官网核对身份后按精确用户编号重新读取当前账号。它不扫描登录文件、不跨供应商读取账号，也不直接写登录存储。

0.1.3 根据同一官网公开前端的 `70_000` 发码超时修正本地请求预算，并在验证结束时结束验证计时，给短信发送独立的预算。短信响应被受理与实际手机收到分开描述；新增只读状态展示，仍不自动重试发码。
