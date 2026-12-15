# ZCode 手机版

你自己的 Magpie 手机适配插件，基于 MIT 开源社区插件 `@magpie-community/opencode-zcode-auth` **0.1.84**。固定依赖版本与 npm 完整性锁定，复用上游的授权、模型、流式请求、套餐与赠送额度逻辑。

## 安装

在 Magpie 的插件安装框填入：

```
github:Xiaofoong/magpie-android#zcode-mobile
```

安装后在供应商里选择 **ZCode 手机版**。供应商 ID 为 `zcode-mobile`，与原来的 `zcode` 分开，不读取或迁移原插件的登录信息。

## 登录

支持 Z.ai 国际账号、Z.ai 国内账号、智谱 BigModel 账号、团队套餐以及 Coding Plan API Key。前三种在官方网页授权，插件轮询确认结果；完成网页授权后返回 Magpie 即可。手机端移除了依赖桌面 ZCode 客户端凭据的导入入口。

登录可能按上游官方流程在你账号的默认项目里创建 Coding Plan 用的 `zcode-api-key`，或者申请短期项目访问令牌。请在自己的账号完成授权。凭据由 Magpie 的插件账号存储管理；本插件不另存 Cookie，不需要向开发者提供验证码或密钥。

## 模型与领取

模型和套餐权限沿用固定版本上游的在线目录及回退策略；回退模型显示不表示账号已经有使用权限。支持订阅套餐、团队套餐和官方实际提供的 Start Plan / Trial 额度。当前没有套餐、体验包或可领取活动时如实提示，不生成虚假额度。

“立即签到/自动签到”沿用上游的赠送套餐领取：它不承诺每日固定送积分。仅有 API Key 无法领取 ZCode 赠送套餐。账号无活动就显示“当前账号没有可领取的 ZCode 赠送套餐”；服务端要求验证码或客户端安全校验时，会保留该结果，需要在官方 ZCode 客户端完成。

## 验证与限制

离线测试验证授权 URL、登录结果、模型和账号命名空间、流式透传以及领取状态。没有使用真实账号测试手机授权、模型调用或赠送套餐到账。手机浏览器完成授权后可能显示未安装 ZCode 的深层链接提示；应返回 Magpie 查看轮询结果，不能把打开网页当成登录成功。

这个适配只增加入口、命名空间和中文提示，协议修复仍来自固定的上游版本；不会自动更新依赖。上游源码与 MIT 许可见 https://github.com/magpie-community/plugins/tree/main/packages/zcode 。

## 开发

```
npm ci --ignore-scripts
npm test
```
