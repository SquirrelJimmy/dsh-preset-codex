# 维护准则

本文件对本仓库生效。这是一个 DSH bundle：把 Codex 的提示词适配成 Agent 预设，产物是一份 loader patch。

## 铁律

1. **不手改 `cordis.patch.yml`**。它是构建产物，改完 `src/` 后跑 `node scripts/build.mjs` 覆盖。
2. **提示词只改 `src/persona/prefix.md` 与 `src/persona/suffix.md`**。模板里那两个块标量是注入结果，改它们等于改产物。
3. **保持零依赖**。`scripts/*.mjs` 只用 Node 内置模块，不解析 YAML、不引第三方库——这是产物可逐字节复现、同步脚本无需安装依赖的前提。
4. **`reference/` 是上游快照存档**。只通过 `node scripts/sync-upstream.mjs --write` 更新，不参与构建、不进 npm 包，也不要把上游原文整段粘进 persona：既有版权问题，也会白白撑大每次请求的上下文。
5. **插件行是 `standard` 预设的快照**。dsh 升级后对比 `@deepseek-ai/dsh-web-app/presets/standard.patch.yml`，把新增或改名的行同步进 `src/preset.template.yml`。
6. **manifest 契约别拆**。`dsh.manifestVersion: 1`、`dsh.bundle.patch`、`exports` 里的 `./package.json`、`./icon`、`./locale/*.json` 是 dsh 读元数据的入口，`npm test` 会检查。

## 常见改动

| 想改什么 | 动哪里 |
| --- | --- |
| 人格、工作方式、交付格式 | `src/persona/{prefix,suffix}.md` → 构建 |
| 挂哪些工具、工具参数 | `src/preset.template.yml` 的 `plugins` 列表 |
| 预设卡片文案（不随界面语言切换） | `src/preset.template.yml` 的 `config.description` → 构建，同步 `locale/zh.json` 与 `package.json` |
| 插件卡片文案（随界面语言切换） | `locale/*.json` 的 `meta` |
| 图标 | `icon.svg`（≤256 KiB） |
| 同步上游提示词 | `npm run upstream:check` 看差异，`npm run upstream:sync` 写入 `reference/` |
| 发版 | `package.json` 的 `version` 递增，`npm test` 与 `npm pack --dry-run` 通过 |

插件列表以 `standard` 为基线；差异是产品决策，不追求表面同构。当前插件行差异是五处：`persona` 换成 Codex 文本、`tool-todo` 启用原生 reminder、加入本地 `codex-guard` 插件（节奏、检查点与收尾提醒合成一个，只改下一次请求的 system 消息）、加入本地 `timeline-report-guard` 插件、去掉 `tool-plugin-manager` 与 `tool-plugin-market`；另有一条 Timeline 收尾契约写在 persona 里。CUA 不在本仓库：用官方 `@deepseek-ai/dsh-cua-bundle`。新增差异前先想清楚是否真的需要，并把理由记进 `docs/adaptation.md` 的偏差账本。

## 提交前校验

```bash
node scripts/build.mjs --check    # 产物与源码一致
npm test                          # 产物新鲜度、预设行、文案一致性、manifest 契约
npm pack --dry-run                # 产物应只有 15 个文件（含自动附带的 LICENSE 与 8 个 locale）
```

若默认缓存目录不可写导致 `npm` 报 EACCES，给 `--cache` 指一个可写目录即可。

## 约束

- **bundle 的 patch 只在启动时合成**，改完 YAML 需要重启 dsh，不享受 profile patch 的热加载。安装或卸载会改写 `dsh.profile.bundles`，但这不触发 bundle 层重新合成：实测装完不重启时，预设注册表里仍看不到新预设。
- **Web 端没有预设编辑器**。设置页的预设列表是只读的，创建或覆盖预设走「创造模式」生成新的 bundle；改本预设只能改本仓库源码再重启。
- **默认预设仍是 `standard`**，本预设不抢默认，由用户选择。
- **persona 以 `gpt-6.2-sol` 为唯一蓝本**：来源是提交 `29eb79e9866b3262a777fdf8195c1b9e63684c91`（`rust-v0.170.0`）的 `codex-rs/models-manager/models.json`，其中 `gpt-6.2-sol.model_messages.instructions_template` 与 `gpt-6.2-astra` 完全相同；固定源为 `https://raw.githubusercontent.com/openai/codex/29eb79e9866b3262a777fdf8195c1b9e63684c91/codex-rs/models-manager/models.json`。旧 5.x prompt 只作 DSH 缺口补丁参考，不能反向成为主基线。
- **取舍顺序**：新版蓝本 → DSH 等价载体 → 旧 5.x 做法 → 丢弃；丢弃项必须在 `docs/adaptation.md` 说明理由。
- **persona 不设硬性词数上限**。新增规则时仍优先合并重复项、保留上游好点，不适用载体按上述顺序替换，不要静默丢弃。
- **兼容层优先，不改原生**。Timeline、插件管理器的问题先在本仓库的组件、persona 或配置里解决；不改 `dsh-timeline`、`dsh-client-ui-plugin-manager` 的原生文件，也不等上游发版才修自己的契约。CUA 不重造：用官方 `@deepseek-ai/dsh-cua-bundle`，需要所有预设都拿到原始 `cua` 时在 profile patch 里覆盖 `cua-macos` 的 `agentPreset`。
