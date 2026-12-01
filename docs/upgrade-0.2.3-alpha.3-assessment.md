# DSH 0.2.3-alpha.3 升级评估与同步报告

评估日期：2026-11-30
评估对象：`dsh-preset-codex`（发布版本 `0.5.0`；评估时工作区版本 `0.4.3`，HEAD 为 `431e5c1 chore: release 0.4.2`）
本机运行环境：DSH `0.2.3-alpha.3`，Node `26.13.1`，Web profile `web`（`DSH_HOME=/data/dsh`）

## 1. 结论摘要

1. **升级同步已完成，当前无阻塞发布的兼容性缺口**：`node scripts/build.mjs --check` 通过（23 条插件行），`npm test` 47/47 通过，`npm pack --dry-run` 通过。
2. **上游变更已逐项处理**：Node 运行时要求、macOS CUA 包名、Office→Document 工具改名、`tool-cordis` 新行、`dsh-tool-registry-*` 改名、`tool-fs.applyPatch` 默认值变更均已对齐。
3. **“任务列表很久之后瞬间全部完成”不是 DSH 的 projection 或前端延迟**。本机 Web profile 启用了 `@deepseek-ai/dsh-timeline`，Timeline 默认 `allowTodo: false`，会直接屏蔽 `todo_write`；同时 Timeline 的 `timeline:state` 系统上下文只在 turn 开始时取一次快照，`timeline_tasks` 的模型可见结果只有 `{ tree, progress, priorities }`，不含完整任务状态，默认 `reminderIterations` 是 24 个主 agent 迭代（本机 Web profile 现已覆盖为 8）。模型因此倾向在阶段性检查点一次性批量提交完成状态，UI 收到时就是“同一秒多个任务变 completed”。
4. **本仓库 preset 与 Timeline 的产品级冲突已按“DSH 自带优先”处理**：删除本地 `todo-reminder`，改用 `dsh-tool-todo` 原生 `reminder`（`enabled: true`、`intervalSteps: 8`）；persona 改为 Timeline 可用时优先 `timeline_tree`/`timeline_tasks`，无 Timeline 时回退 `todo_write`。Timeline 开启时仍会屏蔽 `todo_write`，这是 Timeline 的默认策略，preset 不再与之对抗。
5. **上游提示词本身没有变化**：`npm run upstream:check` 显示 `reference/codex` 已是最新；只是 `reference/upstream.json` 还记录 `29eb79e9866b`（当前上游 main 为 `8b2a4a40a9fd`），属于清单提交号落后，不是 prompt 内容差异。

## 2. 上游变更：从 `0.2.2-rc.2` 到 `0.2.3-alpha.3`

已逐档阅读 `docs/upgrade-guide/v0.2.2-rc.2`、`v0.2.2-rc.3`、`v0.2.2-rc.4`、`v0.2.2-rc.5`、`v0.2.3-alpha.1`、`v0.2.3-alpha.2`（`v0.2.3-alpha.3` 目录不存在；指南按“离开该版本”的方式组织）。

### 2.1 必须处理

| 变更 | 指南 | 对 `dsh-preset-codex` 的影响 | 当前状态 |
| --- | --- | --- | --- |
| Node 运行时要求 `^24.22.3` 或 `>=26.13.1` | `v0.2.3-alpha.1/node-24-22-3` | `package.json` 的 `engines.node` 已同步；CI、容器固定版本仍需发布时确认 | **已完成** |
| macOS CUA 包名 `@deepseek-ai/dsh-experimental-cua-macos` → `@deepseek-ai/dsh-cua-macos`，Cordis 插件 `experimental-cua-macos` → `cua-macos`，配置行 `cua` → `cua-macos` | `v0.2.2-rc.2/cua-macos-provider` | `package.json` 的 peer 依赖与 `peerDependenciesMeta`、`plugins/computer-use.js`、两个测试文件均已改 | **已完成** |
| Office 工具包 `@deepseek-ai/dsh-tool-office` → `@deepseek-ai/dsh-tool-document`，行 `tool-office` → `tool-document`，工具 `office_*` → `document_*` | `v0.2.3-alpha.2/office-tools-renamed-document` | `src/preset.template.yml`、`cordis.patch.yml` 和 README 已同步；参数、结果、错误码、激活技能 `office` 不变 | **已完成** |
| `tool-cordis` 是 `standard` 预设新增行 | `v0.2.3-alpha.2` 标准预设快照 | `src/preset.template.yml` 已加入 `@deepseek-ai/dsh-tool-cordis`；该包 `0.2.3-alpha.3` 存在 | **已完成** |
| `dsh-tool-executor-native/-ptc` → `dsh-tool-registry-native/-ptc`，`ToolExecutor` → `ToolRegistry` | `v0.2.3-alpha.2/tool-registry-roots` | 本仓库没有运行时代码调用 Executor；`test/host.test.mjs` 的包名与导入已改 | **已完成** |
| `tool-fs.applyPatch` 未设置时默认取 `edit` 的值（默认 true） | `v0.2.3-alpha.2/apply-patch-default-on` | 已删除模板里的显式 `applyPatch: false`，恢复 `apply_patch`，与 `standard` 一致 | **已完成** |

### 2.2 需要确认但通常不需要改代码

| 变更 | 指南 | 判断 |
| --- | --- | --- |
| `bundle` 的 `dependencies`/`optionalDependencies` 优先于 profile 的 `node_modules` | `v0.2.3-alpha.2/bundle-row-package-selection` | 本 bundle 没有 `dependencies`；插件行由 DSH 解析，当前不受影响。若以后把工具包放进 bundle 依赖，需按此规则验证解析来源 |
| Loader 1.0.0-rc.9 / Include 1.2.0 的 YAML 1.2 与 `group: true` 校验 | `v0.2.2-rc.3/cordis-loader-entry-validation` | 模板的 planning、compaction、delegation group 都带 `config` 列表，静态结构符合；建议在可用环境跑一次 `dsh --profile web --dump-config` 验证 |
| 基础 profile 新增 `upstream-skills` 行 | `v0.2.2-rc.3/upstream-skills-base-row` | 仓库没有禁用 `skill` 行，无需处理 |
| SQLite 会话存储改为每事件一行，旧 schema v1 升级到 v3 且不可回退 | `v0.2.3-alpha.2/sqlite-event-rows` | 属于运行数据迁移，不是 bundle 代码；首次在 alpha.3 打开旧 profile 前应备份 `/data/dsh` |
| `time-context` 的提醒消息改为 `<system-reminder>` 包裹，按 `source.kind` 识别 | `v0.2.3-alpha.2/time-context-reminder` | 本仓库已不使用自定义 todo 提醒插件；原生 `reminder` 使用独立 `source.kind='todo-reminder'`，兼容 |

### 2.3 明确不受本仓库影响

- `client-module-metadata`、`connection-page-peer`、`package-export-cleanup`、`client-packages-dynamic-plugins`、`react-19-client-runtime`：本 bundle 没有客户端 UI 包，只有 Host 插件。
- `cua-agents-without-preset`、`cua-macos-show`、`cua-system-input`、`cua-partial-observations`、`cua-windows-partial-observations`：`plugins/computer-use.js` 不调用这些 API；`agentPreset: false` 的语义仍然成立。
- `deepseek-files-timeout`、`deepseek-file-policy`、`forge-*`、`web-search-*`、`voice-input-*`、`theme-standard-prop`、`slot-class-name-props` 等：本仓库没有对应代码。
- `session-query-inspect-session-removed`、`session-status-package`、`session-panel-entries`、`conversation-focus-kinds`、`general-settings-group-slots` 等：不涉及本 bundle 的插件 API。
- `python-ptc-removal`、`ptc-*`、`working-directory-tool-removed`、`invalid-tool-arguments-code`：本仓库没有 Python PTC 或工作目录工具实现。

## 3. 下游仓库实际修改

### 3.1 插件与包元数据

| 文件 | 修改 | 说明 |
| --- | --- | --- |
| `src/preset.template.yml` | `tool-fs` 删除 `applyPatch: false` 与注释 | 对齐 `standard`，默认启用 `apply_patch` |
| `src/preset.template.yml` | `tool-todo` 改为 `allowParallelInProgress: true`，并加 `reminder: { enabled: true, intervalSteps: 8 }` | `standard` 只开并行；启用原生提醒是本预设的刻意差异 |
| `src/preset.template.yml` | 删除 `todo-reminder` 插件行 | 由原生 `dsh-tool-todo` reminder 接管 |
| `package.json` | `version` → `0.5.0`；`engines.node` → `^24.22.3 || >=26.13.1`；`engines.dsh` → `^0.2.3-alpha.3`；CUA peer 包名改为 `@deepseek-ai/dsh-cua-macos` | 本次发布版本为 `0.5.0` |
| `plugins/computer-use.js` | `PROVIDER_PACKAGE` 改为 `@deepseek-ai/dsh-cua-macos` | 与 alpha.3 的 CUA 包名一致 |
| `plugins/todo-reminder.js` | 删除 | 不再维护第二套 todo 提醒逻辑 |
| `test/todo-reminder.test.mjs` | 删除 | 对应插件已删除 |
| `test/artifact.test.mjs` | 移除 `todo-reminder` 预期，断言 23 条插件行、原生 reminder 配置、CUA 新包名 | 产物契约测试同步 |
| `test/computer-use.test.mjs` | `PROVIDER_PACKAGE` 改为新包名 | fixture 同步 |
| `test/host.test.mjs` | 移除本地 `todoReminder` 导入/挂载；`dsh-tool-todo` 用原生 `reminder` 配置；断言原生 `todo_write` 计数结果 | 集成测试同步 |

### 3.2 文档与 persona

| 文件 | 修改 | 说明 |
| --- | --- | --- |
| `src/persona/prefix.md:46` | 计划段改为 Timeline 优先：`timeline_tree`/`timeline_tasks`；无 Timeline 时 `todo_write`；完成一个任务立即标记 `completed`，并在 meaningful checkpoints 更新 | 与 DSH 的 Timeline 默认启用 `allowTodo: false` 的现实一致 |
| `README.md` | 24→23 条插件行、五处→四处，删除 `todo-reminder`，补充原生 reminder 说明 | 与产物一致 |
| `AGENTS.md` | “只差五处”改为“只差四处”，删除 `todo-reminder` | 维护准则同步 |
| `docs/adaptation.md` | `update_plan` 映射改为 Timeline 优先、`todo_write` 回退；`todo-reminder` 行改为原生 reminder 说明 | 映射表同步 |

## 4. 任务列表问题：根因分析

### 4.1 现象

用户描述：任务列表进度更新不及时，多个任务会在很久之后瞬间被置为完成状态。

在 DSH 中“任务列表”可能指两套东西：

1. **Todo 面板**：`dsh-tool-todo` 的 `todos` 投影，UI 组件 `TodoPanel`，显示 `任务`、`x 已完成 / x 进行中 / x 待处理`。
2. **Timeline 任务树**：`dsh-timeline` 的 `timeline` 投影，UI 组件 `TaskDock`，显示活动树的进度、任务数和状态。

本机 Web profile 的 `package.json` 明确列了 `@deepseek-ai/dsh-timeline`，原先 `cordis.patch.yml` 没有覆盖 Timeline 配置；现已在该 profile patch 中显式设置 `reminderIterations: 8`，其余仍沿用默认值：`allowTodo: false`、`reportsEnabled: true`、`autoOpenSidebar: true`。因此用户看到的“任务列表”大概率是 Timeline 任务树，而不是 Todo 面板。

### 4.2 直接证据

**会话 `session-8e0a0192-1f68-495b-8b35-e3b9fe165b71`（本仓库，标题“适配 DSH 0.2.3-alpha.3”）**

| seq | 时间（UTC） | 事件 |
| --- | --- | --- |
| 285 | `2026-11-29T13:52:50.843Z` | `timeline_tree` 创建树，0 个任务 |
| 295 | `2026-11-29T13:52:56.840Z` | `timeline_tasks` 首次写入 5 个任务：1 done、1 active、3 pending |
| 1221 | `2026-11-29T14:03:44.620Z` | 再次 `timeline_tasks` 后 5 个任务全部 done；其中 4 个的 `updatedAt` 都是 `14:03:44.614Z` |

中间约 **10 分 48 秒**没有任何 Timeline 更新。对应工具调用 step：24 `timeline_tree`、25 `timeline_tasks`、160 `timeline_read`、161 `timeline_tasks`。

**会话 `session-1105e30f-cef1-4481-bb4e-4f14f2a548b5`（标题含“插件改名与仓库重建 / DSH 0.2.3 插件适配”）**

| seq | 时间（UTC） | 事件 |
| --- | --- | --- |
| 1047 | `2026-11-23T11:14:43` | 写入 6 个任务：1 active、5 pending |
| 2048 | `2026-11-23T11:35:56` | 变为 5 done、1 active；5 个任务同一时刻完成 |

间隔约 **21 分钟**，后续 7→9、9→10 等更新也有类似空档。这不是单次偶发。

### 4.3 机制

1. **Timeline 的上下文是 turn-start 快照**
   `dsh-timeline/src/guidance.ts:36-68` 用 `const snapshots = new WeakMap<AbortSignal, string>()`；注释原文：
   `// Harness re-evaluates context at each step. A turn keeps one snapshot; tool results supply later edits.`
   `timeline:state` 系统上下文按 `AbortSignal` 缓存，同一个 turn 内不刷新。模型在同一 turn 里看不到 turn 开始之后新建或修改的任务树，除非主动调用 `timeline_read` / `timeline_pull`。

2. **Timeline 的提示词本身就是“阶段性更新”**
   `dsh-timeline/src/guidance.ts:16-24` 写的是 `Before substantive multi-step work... Use timeline_tasks at meaningful checkpoints to update leaves`，不是“完成一个任务立即更新”。

3. **`timeline_tasks` 的模型可见结果不包含完整任务列表**
   `dsh-timeline/src/tools.ts:185-250`：成功结果的 `content` 是 `JSON.stringify({ tree: edited, progress, priorities })`，其中 `edited` 是树 ID，不是完整任务数组；`taskReceipt` 的变更摘要只通过 `presentationMeta` 给 UI，模型看不到完整任务状态。模型要看到完整状态必须再调用 `timeline_read`。

4. **提醒阈值过长且文案不具体**
   `dsh-timeline/src/reminders.ts:74-118`：`state.stale` 在每个 `agent/request` step 递增，只有成功 `timeline_tasks` 才清零；达到 `reminderIterations`（默认 24）才注入固定文案 `'Task progress checkpoint: Save changes to the current goal’s tree, or start one if this multi-step goal has none. Use timeline_pull when choosing the next task.'`。它不会指出哪些任务已完成，也不会强制立即更新。

5. **Timeline 会屏蔽 `todo_write`**
   `dsh-timeline/src/guidance.ts:153-213`：`allowTodo` 为 false 时对每个 `owns(agent)` 的 Agent 执行 `agent.ctx.tools.restrict({ deny: ['todo_write'] })`；`tools.guard` 对 `todo_write` 返回 `reason: 'Timeline replaces Todo. Use timeline_tree and timeline_tasks.'`。
   旧版 `plugins/todo-reminder.js` 每 4 次 `tools/post-execute` 检查 `todos` 投影并提醒 `todo_write`；如果 Timeline 已 deny `todo_write`，投影永远是 null，提醒链完全失效。该插件已删除。

6. **preset 与 Timeline 曾经互相矛盾**
   旧版 `src/persona/prefix.md:46` 明确要求 `todo_write` 记录 3-7 步并维护 `in_progress`；旧版 `docs/adaptation.md:35` 把 `update_plan` 映射到 `todo_write`。但本机 profile 的 Timeline 会让 `todo_write` 直接报错。新版已改为 Timeline 优先、Todo 回退。

### 4.4 为什么不是 projection / 前端

- `dsh-session-projection/src/index.ts` 的 `advanceCell` 从 `observedSeq+1` 到 `throughSeq` 逐事件 `def.apply`，没有批处理或延迟。
- `dsh-api-session-controller/src/client/sessions/projection-store.ts:1-27` 的客户端投影仓库按更高 `seq` 合并，客户端不做 domain folding。
- `dsh-timeline/src/projection.ts` 的 fold 按 `plugin:timeline/*` 记录逐条执行，没有“延迟完成”的路径。
- `dsh-timeline/src/client/TaskDock.tsx:44` 直接 `const view = useProjection('timeline')`，没有本地缓存层。
- `dsh-timeline/src/storage.ts` 的 `append()` 每次都会 `appendPluginRecord` 到 append-only Session log；只有 P0 通知才额外 `sessions.flush`，普通 UI 投影不依赖 flush。

**结论：延迟出在模型侧调用节奏和 Timeline 的产品设计/提示词，不是 DSH 的投影、存储或前端渲染。**

## 5. 采用的方案

按“DSH 自带优先”执行，不新增第二套预设，也不扩写本地提醒插件：

1. **任务工具**：Timeline 可用时用 `timeline_tree` / `timeline_tasks`；没有 Timeline 时用 `todo_write`。Preset 的 `tool-todo` 保留原生 reminder，`intervalSteps: 8`，比 DSH 默认 64 个 assistant message 更早提醒。
2. **本地 `todo-reminder` 删除**：原生 `dsh-tool-todo` 已带 reminder；继续维护本地插件只会与 Timeline 的 `allowTodo: false` 冲突。
3. **`tool-fs.applyPatch` 对齐 `standard`**：删除显式 `false`，让 `edit` 的默认 true 同时注册 `apply_patch`；不保留旧行为。
4. **发版 `0.5.0`**：`package.json` 的 `version` 从 `0.4.3` 升至 `0.5.0`，`engines.dsh` 声明为 `^0.2.3-alpha.3`。

保留的局限：Timeline 的 `timeline:state` 仍是 turn-start 快照，模型在超长 turn 中仍可能阶段性地批量更新任务；preset 只能通过 persona 和原生 reminder 鼓励“完成即更新”。本机 Web profile 已把 `reminderIterations` 从默认 24 降到 8，缩短了提醒延迟，但要彻底改变仍需上游调整 `timeline_tasks` 的工具描述或返回完整任务树。

## 6. 验证记录

| 检查 | 结果 |
| --- | --- |
| `node scripts/build.mjs --check` | 通过，`cordis.patch.yml 已是最新（23 条插件行）` |
| `npm test` | 47 个测试全部通过（含 installed DSH host、artifact、computer-use、commentary-nudge、upstream） |
| `npm pack --dry-run` | 9 个文件：`LICENSE`、`README`、`cordis.patch.yml`、`icon.svg`、`locale/en.json`、`locale/zh.json`、`package.json`、`plugins/commentary-nudge.js`、`plugins/computer-use.js` |
| `npm run upstream:check` | 上游 `openai/codex@8b2a4a40a9fd (main)`，`reference/codex` 已是最新；`reference/upstream.json` 仍记 `29eb79e9866b` |
| `dsh --profile web --dump-config` | 因 `/data/dsh/profiles/web/cordis.yml` 报 `EACCES` 未完成，属于运行环境权限问题；静态模板 group 结构符合指南 |

## 7. 风险与未验证

1. **macOS CUA 改名无法在 Linux 上运行验证**：本机没有 macOS provider，测试只能覆盖插件加载路径和字符串常量；改名后的真实 macOS 授权、helper 签名与窗口行为需在 macOS 上跑一次 Computer Use 冒烟。
2. **Node engines 改动的兼容性**：本机是 Node `26.13.1`，满足新范围；CI、Docker、用户机器可能仍固定 Node 22，发布前要同步更新说明。
3. **`dsh --dump-config` 未验证**：受 profile 文件权限阻塞；在 macOS 或可写环境中应补跑，重点看 `cua-macos` 行、`tool-document` 行、`tool-cordis` 行和三个 group 的 config。
4. **Timeline 行为属于产品设计，不是单点 bug**：即使按新版 persona 改了提示，模型仍可能因为 `timeline:state` 的 turn-start 快照而延后更新；需要实测长 turn 的任务更新频率。若要彻底解决，建议上游给 `timeline_tasks` 增加“完成即更新”的工具描述，并让工具结果返回完整任务树或至少返回变更后的任务数组。
5. **原生 reminder 的注入频率未单独做长对话测试**：预设和产物契约测试已校验 `enabled: true`、`intervalSteps: 8`；实际长任务中的提醒效果需要在具体会话里观察。原 `test/host.test.mjs` 的 todo 提醒断言已随本地插件删除，现只保留原生 `todo_write` 计数结果与投影断言。

## 附：已阅读的升级指南

| 版本 | 关键条目 |
| --- | --- |
| `v0.2.2-rc.2` | `cua-macos-provider`、`cua-agents-without-preset`、`cua-partial-observations`、`package-export-cleanup`、`python-ptc-removal`、`shell-fs-tool-error-codes` 等 |
| `v0.2.2-rc.3` | `cordis-loader-entry-validation`、`tool-registry-roots`（`tool-executor` 改名）、`upstream-skills-base-row`、`working-directory-tool-removed` 等 |
| `v0.2.2-rc.4` | `workspace-write-boundary-follows-root`、`web-search-deepseek-model-default` 等 |
| `v0.2.2-rc.5` | `office-single-skill`、`cua-system-input`、`session-query-inspect-session-removed`、`system-prompt-integrations` 等 |
| `v0.2.3-alpha.1` | `node-24-22-3` |
| `v0.2.3-alpha.2` | `apply-patch-default-on`、`bundle-row-package-selection`、`client-packages-dynamic-plugins`、`office-tools-renamed-document`、`sqlite-event-rows`、`time-context-reminder`、`tool-registry-roots`（工具注册根）等 |
