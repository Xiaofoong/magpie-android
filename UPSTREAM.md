# 上游与许可

- 来源：https://github.com/magpie-community/plugins/tree/164f380dc189e8ef252bf68cd5e8c8f610fea5aa/packages/loomy
- 包：`@magpie-community/opencode-loomy-auth`，版本 **0.1.23**。
- 固定提交：`164f380dc189e8ef252bf68cd5e8c8f610fea5aa`。
- `vendor/loomy/index.mjs` SHA-256：`9b42db6a7e756e2d8403b6f7d9f1c88bd50ee6b4677ae4fce0a384e6019b3cc4`。
- 许可：MIT；上游原许可原文保存在 `vendor/loomy/LICENSE`，原包元数据在同目录 `package.json`。

本版打包时 npm registry 对此包返回 404，所以固定并随包携带上游代码，运行时不在线下载代码或依赖。该文件原样保存；手机入口适配在 `index.mjs` 和 `lib/mobile.mjs`。

上游注明请求形态移植自 MIT 项目 aimod-cc/agent2api 的 providers/loomy。
