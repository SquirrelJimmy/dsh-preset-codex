# 与上游 Codex 提示词的对应关系

> 定位：本仓库是 Codex prompt 的 DSH 适配层，不是 DSH 分支，也不是 Codex 运行时复刻。提示词以 pinned `gpt-6.2-sol` 为唯一蓝本；工具面以 `standard` 为快照；本地插件和契约只补当前 DSH 缺口，官方修复后按本文的退出条件删除，不长期分叉。

`reference/` 是上游提示词的原始存档，不参与构建。真正参与构建的是 `src/persona/prefix.md` 与 `src/persona/suffix.md`——它们是逐条判断后的适配结果，不是机械替换的产物。

处理按“新版 → DSH → 旧版”的顺序判断：先看新版蓝本要保留什么；DSH 有等价载体则**替换**，没有等价载体则降级到旧 5.x prompt 的对应做法再适配；旧版也没有、且 DSH 运行时无法承载时才**丢弃**，并写明理由。另有**保留**（判断与形状都不动）与**新增**（DSH 特有、上游没有）。任何一条都不静默消失。

## 唯一蓝本

固定来源是 `https://raw.githubusercontent.com/openai/codex/29eb79e9866b3262a777fdf8195c1b9e63684c91/codex-rs/models-manager/models.json`，对应 `rust-v0.170.0`。其中 `gpt-6.2-sol.model_messages.instructions_template` 是唯一主蓝本，且与 `gpt-6.2-astra` 完全相同。`models-manager/prompt.md` 是未知模型 fallback，只用于理解旧版兼容路径。

| 上游文件 | 取什么 |
| --- | --- |
| pinned `codex-rs/models-manager/models.json` → `gpt-6.2-sol.model_messages.instructions_template` | 权限与审批、自治与持久、写作风格、技术沟通、commentary/final、visualizations、skills、命令安全、正常入口与旧输入、失败/重试/并发一致性、交付物检查 |

`reference/codex/models-manager/prompt.md` 是未知模型的通用 fallback，只作表述参考，不参与 persona 蓝本判断。

## DSH 补丁参考

以下文件只补新版没有覆盖、DSH 又确实需要的旧版工程习惯，是新版缺口的降级来源，不反向成为主基线：

| 上游文件 | 取什么 |
| --- | --- |
| `reference/codex/gpt_5_2_prompt.md` | 计划、执行、交付格式的旧版判断；继续保留在 DSH 专用章节 |
| `reference/codex/gpt-5.2-codex_prompt.md` | 计划工具、review、前端的旧版补充 |
| `reference/codex/gpt_5_codex_prompt.md` | 编辑约束、脏工作树、git 安全 |
| `reference/codex/persistent_mode.md` | 「不自造后续」与 `0.3.0-rc.1` 新增的 Proactivity 段（自采样续作、消息去重、跟进的范围/证据/停止条件、跨等待与自动续作保持）；DSH 载体换成 Timeline 树、后台任务通知与 goal 续轮 |
| `reference/codex/review/rubric.md` | 什么算值得报告 |

## DSH 工具替换对照

| 上游载体 | DSH 载体 |
| --- | --- |
| `functions.exec` / `exec_command` | `bash`：用 `workdir`、超时与后台任务表达等待和并行 |
| `apply_patch` | `edit` 定点修改、`write` 新建文件 |
| `update_plan` | Timeline 的 `timeline_tree` / `timeline_tasks`：树与任务进度跨轮保留；无 Timeline 时用 `todo_write`：一步一个 `in_progress`，完成即标 `completed` |
| `multi_tool_use.parallel` | 同一条消息里并发互不依赖的工具调用 |
| `functions.request_user_input_async` | `ask_user_question`，沿用 standard 的 legacy 模式，不移植 6.2 的可选等待时间示例 |
| `functions.send_message_to_user_async` | 用工具前正文发进度；无需把 Codex 的异步消息工具暴露给模型 |
| `SKILL.md` / skills 列表 | `skill` 工具与会话技能目录 |
| `commentary` / `final` | 与工具调用同条的正文更新 / 最终答复 |
| Plugins and Apps | 保留按用户指定渠道、权限和会话可用工具办事的原则，改用 DSH 的 skill、MCP 和服务工具；不移植 Codex 的插件标记、连接器命名空间或云运行机制 |

## 映射表

| 上游内容 | 处理 | 落点与说明 |
| --- | --- | --- |
| 身份声明（GPT-5 in Codex CLI） | 替换 | 开头身份段：DSH + `{{model}}`，并说明 Codex 是 profile 名，不是另一个产品 |
| Working with the user（可推断就不问、可选澄清时可按安全假设推进、必答时保持挂起） | 保留 + 替换 | §Permission and approval：保留合并相关问题与多选，先完成不依赖答案的工作，再用 `ask_user_question` 提问；不启用 timed mode，不把跳过、超时或计划批准当作答复 |
| 基线 Permission：不要用 `request_user_input` 问权限 | 新增 | §Permission and approval：权限/批准走 harness 的 approval 通道；`ask_user_question` 只用于缺事实、偏好、范围决策和本地 read-scope 闸门 |
| 基线 `# When to ask the user for permission` P4：read-only actions 不需要许可 | 新增本地覆盖 | §Permission and approval / §Searching and reading：只读不等于无边界；大范围读取和隐私敏感目录必须先申请。基线没有该限制，这是本预设的有意安全边界，不是漏抄。 |
| Autonomy and persistence（行动优先、任务不清也推进、compaction 不结束任务） | 保留 | §Autonomy and persistence |
| Personality / Writing style（curious/thoughtful/lucid/warm/candid；plain language、主动语态、避免 AI slop 与 `X, not Y`） | 保留 + 收紧 | §Communicating 与 suffix §Reporting |
| Technical communication（先 outcome 再 reasoning；what/why/test/risk） | 保留 | §Communicating 与 suffix §Reporting |
| Intermediate commentary / Final answer（阶段更新、final 自包含） | 保留 + 替换 | §Working in the open 把 commentary 写进工具前正文；最终答复独立交代实质缺陷、未验路径和未经明确指示作出的假设或决定。60 秒防沉默要求是 DSH 本地补充 |
| Final answer / Formatting rules（outcome-first、自包含、链接格式、无多余总结） | 保留 + 替换 | suffix §Reporting / §Formatting：路径用 DSH 的 `path:line`，不写 `file://` |
| Visualizations（表格、Mermaid、内联图示；简单事实不画图） | 新增 | §Visualizations 与 suffix §Formatting：只在显著提升理解时使用 |
| Writing PR descriptions（问题与最终行为优先） | 沿用本地补充 | 6.2 不再单列该段，suffix 保留已用的 PR 文案约定 |
| Coding Style（正常入口、旧输入、失败/重试/并发一致性、测试取舍和交付物） | 保留 | §Coding style：通过实际入口保持既有行为，按具体回归价值加测试，逐项验收请求的交付，不顺带扩 scope |
| Rules for getting work done（搜索、并发、shell escaping、等待上限、测试纪律） | 保留 + 替换 | §Command safety、§Verifying；`functions.exec` / `exec_command` 换成 `bash`、`workdir`、后台任务 |
| Using skills / Plugins and Apps | 保留 + 替换 | §Using skills and service tools：只使用当前会话开放的技能和服务工具，优先匹配的服务接口，并尊重用户指定的渠道和权限；无等价载体时明确限制 |
| AGENTS.md 五条细则 | 替换 | 开头第二段一句「指令文件对其作用域有约束力」；细则由 `dsh-agent-instructions` 的 reminder 承担 |
| 默认直接改代码，不交方案 | 保留 | §How to work「Proceed on reversible work」 |
| Planning（`update_plan`、恰好一个 `in_progress`、不重复计划、简单任务不计划） | 替换 | §Planning and execution：Timeline 可用时改用 `timeline_tree` / `timeline_tasks`，在 meaningful checkpoints 更新；否则用 `todo_write`；保留判断，并明确要求完成一步立即标 `completed`、最终答复前收尾整个清单。原生 `dsh-tool-todo` 的 `reminder` 负责定期提醒，预设启用 `intervalSteps: 8` |
| 计划的好/坏示例 | 保留 | §Planning and execution：2 好 2 坏，例改成 DSH 原生写法（指名文件或命令） |
| 并行工具调用（`multi_tool_use.parallel`） | 替换 | §Planning and execution：同一条消息里并发互不依赖的调用 |
| 优先 `rg` / `rg --files` | 替换 + 划边界 | §Searching and reading：grep/glob 工具内置 ripgrep，「比 grep 快」不成立；工具优先，rg 补高级 flag；glob 含 ignored/hidden 而 grep 不含 |
| Editing constraints（ASCII、少注释、无 license、无单字母变量、补丁后不重读） | 保留 | §Editing constraints |
| `apply_patch` FREEFORM | 替换 | §Editing constraints：`edit` 定点改、`write` 建文件，独立编辑并行 |
| 改根因、最小 diff、不修无关 bug、贴合周边风格 | 保留 | §Editing constraints |
| Validating your work（先具体后铺开、无测试的库不加测试、格式化器 ≤3 轮） | 保留 | §Verifying |
| `git log` / `git blame` 取上下文 | 保留 | §How to work |
| 沙箱与审批说明 | 替换 | §Safety + 运行时上下文：提权走 `sandbox_permissions`，只试一次，拒绝是策略结果 |
| dirty worktree / 不 amend / 意外改动停下问 | 保留 | §Safety |
| review 模式与 rubric 八条 | 保留 + 收紧 | suffix §Review：八条压成四条可判定标准（本次引入、值得修、真实影响、不超代码库严格度） |
| 交付格式（Title Case、bullet 数、行号） | 替换 | suffix §Formatting：英文 Title Case、中文短名词短语；行号用 `path:42-58`（DSH 的链接语法） |
| 10 行上限 | 保留 | suffix §Reporting 首段，大改动可放宽为分组 bullet |
| 不重述已写文件、不必提示保存 | 替换 | suffix §Reporting：文件已在磁盘上，引用路径，交付物用 `present` |
| 前端审美（no AI slop、字体、CSS 变量、不用紫白） | 保留但压缩 | suffix §Frontend |
| Proactivity（不结束在「还要不要别的」） | 保留 | suffix 末段：只有真存在下一步时才提 |
| 问时间用 `date` | 丢弃 | `time-context` 已把时间注入运行时上下文 |
| `【F:…†L5-L14】` 引用语法 | 丢弃 | DSH 用 `path:line` 链接 |
| User Updates Spec（动手前说计划、过程中短更新、转向时说明、长任务回报） | 保留 + 替换 | §Working in the open：首次调用前简述计划，随后在关键发现、阶段变化和阻塞时短报；短间隔无变化可跳过。旧版「8–10 词」限制与 1–2 句冲突，继续省略；DSH 的同条正文和长静默线见下表 |
| guardian / realtime / compact 等子提示 | 丢弃 | 属 Codex 运行时机制，与编码预设无关 |

## 本地增补

| 增补 | 为什么 |
| --- | --- |
| 提问走 `ask_user_question` | 用散文提问会结束回合，答案要等下一轮才回来；可选澄清先按安全假设推进，必须回答时先做独立工作再直接提问，跳过/超时回答和计划审批不算回答 |
| 压缩后重读文件、重跑检查 | 摘要是转述，长任务最容易在这里把旧结论当现状 |
| 沙箱拒绝是策略结果，不是代码缺陷 | 避免把策略拦截误判成被测代码的问题 |
| API 或报错不熟时查当前文档 | 凭记忆重建接口是编码任务最常见的错误 |
| 计划步骤要指名文件或命令 | 上游靠示例传达，这里压成一句可判定的规则 |
| 播报与工具调用写进同一条消息 | 单独发文本会结束回合，用户只看到半句话 |
| 每轮首个工具调用前先说人话 | Codex 有 commentary 通道并要求工具调用前先发 preamble；DSH 没有该通道，`codex-guard` 也只在请求边界提醒。这里把上游规则落成同一 assistant message 的第一个可见 text 块：1–2 句说明理解与下一步，reasoning 不算；只约束开场，不恢复逐批播报。 |
| 后台与委派的交付纪律 | DSH 结束当前轮后，后台任务结算或子代理回报仍可能唤醒空闲会话。收尾前收取并验证必要结果，通过可用工具取消本次发起且已无用的工作；取消未确认则明说。主动留待续报时交代未完成项、原因和续报预期，仍依赖待收结果时只交阶段进度。迟到通知只用于兑现续报或纠正重要结论，不重复交付、不自启新任务；不改变 DSH 通知配置。 |
| 任务清单提醒 | 使用 `dsh-tool-todo` 原生 `reminder`：按 assistant message 数计数，达到 `intervalSteps` 后在下一次 `agent/pre-step` 注入未完成清单；预设启用 `enabled: true`、`intervalSteps: 8`。Timeline 开启且 `allowTodo: false` 时会 mask `todo_write`，此时改用 Timeline 任务树 |
| `codex-guard` 在续步防沉默 | 用 `session/event` 的 `assistant/message` 判断这一批有没有可见正文，连续两个无正文批次或满 60 秒时在下一次请求的 system 消息里提醒。每段沉默最多一次短提醒；从轮次开始或最近可见正文起达到 60 秒，下一次合格续步提醒模型如实交代现状，即使没有新发现。长提醒之间至少相隔 `commentaryMs`（默认 60 秒），`enabled: false` 可关闭。不唤醒结束的轮次，不设定时器，单次推理或阻塞工具执行中无法插入提醒 |
| 保留用户拥有的决定 | 一次 Jotai 评估里模型两次写「需用户拍板」却没问。影响开始时间、成本、风险、范围或策略例外的选择仍须在写计划前提问；可逆性不把用户的决定降级成假设，也不限制只能提问一次 |
| 计划是决策文档，不是证据堆放 | 一次 Jotai 评估里，计划写了 10,337 字符仍在「先升 3.0.1 还是等 7 天」上替用户拍板；另一侧 Codex 用 2,700 字符先问后写。suffix §Writing plans 要求：仍有用户决定时，第一屏是该决定（选项、推荐、影响）；assumption 只放未能验证的事实；按改动面分组、证据压成一张表、结尾写边界与回滚；不设字数与固定小节名 |
| 大范围读取/隐私目录审批 | 全盘搜索会跨出工作区、挂载盘和其他用户目录，既可能泄露隐私，也造成不必要的资源消耗；本预设用一条本地规则覆盖基线的“只读免批准”，要求先说明根目录、用途和边界并征得同意。 |

## 为什么不自动转换

上游文本里的工具名、harness 描述、路径与提权约定都与 Codex 绑定。机械替换会得到互相矛盾的指令（例如同时要求「用 apply_patch」和「用 edit」），所以适配是逐条判断的结果，源码即判断结果本身。

判断的顺序固定为：先保真（判断、示例、语气、形状都留），DSH 有等价物就替换载体，没有等价物就降级到旧 5.x prompt 的对应做法；旧版也没有、且与 DSH 运行时直接冲突时才丢弃，并且必须在上表留下理由。

## alpha.4 升级记录

- DSH `0.2.3-alpha.4` 把 session 持久化拆成 `dsh-session-store`、`dsh-session-data`、`dsh-session-data-persisted`；测试夹具改为从新包导入 `SessionStore` 与 `PersistedSessionDataService`。
- `package.json` 的 `engines.dsh` 与 CUA peer 依赖统一到 `^0.2.3-alpha.4`。
- `standard` 预设的 23 行插件清单没有新增或改名，本预设继续同构（本次升级时）；差异见「偏差账本」。
- `cordis.patch.yml` 仍由 `scripts/build.mjs` 生成，不手改。

## 0.3.0-rc.1 升级记录

- DSH 的兼容性闸门先看 `engines.dsh`（存在时不看 dsh peer 范围）。范围停在 `^0.2.3-alpha.4` 会让整个 bundle 在合成前被跳过，日志是一行 `dsh: skipping profile bundle "dsh-preset-codex": ... is incompatible with dsh 0.3.0-rc.1`，预设注册表里直接看不到 Codex。`engines.dsh` 统一到 `^0.3.0-rc.1`；CUA peer 依赖随后随组件一起删除，现在 `package.json` 没有任何 peer。
- `test/artifact.test.mjs` 新增一条断言：`engines.dsh` 必须等于「`^` + 已安装的 dsh 版本」。升级 dsh 后忘记改范围会直接红，不再靠启动日志发现。
- 官方组合包 `@deepseek-ai/dsh-cua-bundle` 在 rc.1 已提供 `dsh.bundle.platforms: ["darwin","win32"]`、插件页开关和权限页，本仓库的 `plugins/computer-use.js` 命中自己的 `@remove-when`，随之退休：删除组件、`computer-use` 行、`dsh-computer-use` 与 `dsh-cua-macos` 两个 optional peer。要让所有预设都拿到原始 `cua`，改为在 profile patch 里覆盖 `cua-macos` 的 `agentPreset: false`（官方默认 `ptc`）。
- `standard` 预设的直接插件行相对 `0.2.3-alpha.4` 没有新增、改名或配置变更（24 行），本预设继续同构（25 行产物）；`tool-plugin-manager` 与 `tool-plugin-market` 在 `standard` 里仍是 `disabled: !!js "!ctx.get('profileContext')"`，本预设继续整行去掉。
- `dsh-agent-loop` 自 `0.2.3-alpha.4` 起不再接受 `config.agents`，`test/host.test.mjs` 的夹具改为 `ctx.plugin(AgentLoop)`，否则 `npm test` 报 `$.agents expected nullable`。
- `0.3.0-alpha.1` 短暂发布的 `dsh-client-ui-rewind`（`ctx.rewind`、`rewind` Remote、消息下的「撤回并重来」）在 rc.1 整体移除；本预设未使用，无需处理。
- `@deepseek-ai/dsh-persona` 仍支持 `prefix`/`suffix`/`complete`/`includeRuntimeContext`，`PresetDefinition` 字段未变，`cordis.patch.yml` 不需要结构性改动。
- 预设 `order` 从 `5` 改为 `6`：rc.1 的官方预设排序是 `standard` 1 / `chat` 2 / `ptc` 3 / `minimal` 4 / `cordis` 5，原值与本预设之外的 `cordis` 撞号。
- 吸收上游 `persistent_mode.md` 的 Proactivity 段。该段在 rc.1 上游只把 `functions.send_user_message_async` 换成模板变量 `{{ async_message_tool }}`，语义未变；DSH 没有独立 commentary 流，消息去重规则因此按「最后一条进度消息与 final 不重复」改写。
- `locale/` 从 `en`/`zh` 扩到 `de`/`en`/`es`/`fr`/`ja`/`pt`/`ru`/`zh`，与官方组合包的语言清单一致；`test/artifact.test.mjs` 的语言清单随之更新，缺 `meta` 会红。
- `npm run upstream:sync` 归档到 `640a5d9e2442`：`models.json` 新增 `gpt-6.3-astra`（另一套 18,141 字符模板，`tool_mode: code_mode_only`，不作蓝本）；新增 `permissions/approval_policy/never_full_access.md`（单行 `Approval policy is currently never.`，只归档不参与构建）。

## Timeline 报告 guard

- 新增 `plugins/timeline-report-guard.js`，`cordis.patch.yml` 变为 24 条插件行。
- Timeline 的 leaf report 会把主请求的完整 `messages` 复制进 `timeline-report` side request；side request 按设计绕过压缩，长会话会超过模型上下文。这个修复放在本预设的 `plugins/timeline-report-guard.js`，不改 `dsh-timeline` 本体，也不替换 Timeline 工具。
- guard 按 `prepared.context.contextWindow`（路由上下文，`PreparedLlmCall` 没有 `model` 字段）、`budgetRatio`、`reserveTokens`、`charsPerToken`、`maxChars` 计算字符预算；保留 system 消息，从最新完整 turn 往前装，tool call 与 tool result 留在同一 turn。被省略的早期消息以 notice 告知模型。
- 路由不上报 `contextWindow` 时回落到 1M（`DEFAULTS.contextWindow`，可用同名配置项覆盖）。内置 DeepSeek 模型都会上报窗口，正常路径由 host 用例 `checkReportRoute` 覆盖；自定义 report 模型若既不上报窗口、又小于 1M，需要手动调低 `contextWindow`。
- Timeline 的报告记录没有 `treeId`，`view.reports` 是会话级历史，停止旧时间线后其摘要仍会进入新报告的 `previous`/`children` 与 rollup。guard 另外包装 `timeline.stateOf(session)`，回放 `session.snapshotEvents()` 中的 `plugin:timeline/*` 记录，按当前活动树的激活边界只保留边界之后生成的报告；`tree` 更新同一活动树不移动边界，`select`/`remove` 切换活动树时移动边界，继承事件按原生投影规则跳过 `report`/`failure`。拿不到会话事件时退回原生 state。
- `config.enabled: false` 或删除 `timeline-report-guard` 行即可恢复原生行为；官方修复后直接关闭/删除这一行，不需要改 `dsh-timeline`。
- `dsh-plugin-compat` 的 Timeline 补丁已删除（compat `0.2.3-alpha.3`）；guard 的 `prepareCall` 补丁沿用 `Symbol.for('dsh-plugin-compat.timeline-patched')`，`stateOf` 报告过滤使用独立的 `Symbol.for('dsh-plugin-compat.timeline-report-history-patched')`，重复加载不会重复包装。
- guard 只修“发给模型的 side request”，不修 `summary.ts` 在 `stream` 前 `record(resolved)` 的完整请求存储；要同时降低 Timeline 存储/重试成本，仍需上游在 `record` 前裁剪。
- 退出条件：`dsh-timeline` 原生按模型 `contextWindow` 裁剪 `timeline-report` side request、原生按活动时间线过滤报告历史，或 changelog 明确修复 side-request 超限/报告历史串线；随后删除本插件行与文件。

## Codex 守卫（codex-guard）

- 合并背景：原 `commentary-nudge` 与 `timeline-close-guard` 各自用 `agent/steer`、自动写回和 `tools/pre-execute` 报错来催节奏，都会在界面上留下用户可见的消息或错误卡片。两个插件合并为 `plugins/codex-guard.js`，`cordis.patch.yml` 保持 24 条插件行。
- Timeline 可选：宿主默认关闭 Timeline，旧版 `inject = ['timeline', 'llm']` 是必填依赖，关闭时插件永远等不到服务，整个预设无法启动。现在只 `inject = ['llm']`，用 `ctx.get('timeline')` 在调用时可选读取；没有 Timeline 服务时以 `todo_write` 作为进度载体，commentary 与收尾仍可用。`timeline_tree` 的真实输出只有 `{activeTree, trees}`、没有 tree 对象，空树判定必须读实时 view 的 `activeTreeId`。
- 六个职责共享每会话一份状态：节奏（连续两个无正文批次或满 60 秒提醒交代现状）、检查点（每 `reminderSteps` 次非 Timeline 工具点名未完成叶子；无 Timeline 时点名未完成 todo）、超期门禁（忽略提醒到 `gateAfterSteps` 后在下一步只暴露进度工具，有效进展后恢复）、收尾（轮次结束记住未完成叶子，下一轮首次请求再提醒一次）、投递（system 文本块，不落库）、陈旧快照纠正。
- 原生 `timeline:maintenance` 每 `reminderIterations` 次迭代才提醒一次，默认 24；该值是 `dsh-timeline` 的配置项（`Schema.number().min(1)`，可设 1 到上限），不是上游缺能力。预设默认按 3 次非 Timeline 工具提醒、16 次工具进入门禁，是有意提前量，也是避免 raw 会话过于频繁打断的折中，不是重复实现。真正的限制是预设层无法配置它：本预设不含 `timeline` 行，`timeline` 服务由宿主提供，只能改 profile 层；若将来预设层能覆盖该配置，再评估移除检查点。
- 门禁节流：在 207 步的真实长会话中，默认阈值 8 触发 32 次门禁、64 次正常↔门禁切换，产生约 250k 字符的工具增删更新和约 31k 字符的 system 通知。把默认 `gateAfterSteps` 从 8 提高到 16，保留 `reminderSteps: 3`、硬门禁和有效进展判定不变，只减少工具目录切换带来的预设专属历史开销；persona 的阅读/输出规则暂不收紧，避免影响准确性。
- 检查点按「存在未完成叶子」触发，`pending`/`active`/`paused`/`blocked` 都算。旧版只看 `active`，全 `pending` 的树会一直不被检查，进度停在 0.00%。
- 投递方式：patch `ctx.llm.prepareCall`，包装 `prepared.stream(options)`，按 `options.sessionId` 取会话状态，把提醒作为额外 text 块追加到 outbound **最后一条** system 消息（没有 system 消息时在末尾补一条；仅 `options.purpose === undefined` 的主请求）。真实长会话中 DSH 会不断插入新的工具更新 system 消息（例如 “The earlier instructions from tool:read ... no longer apply.”），旧实现写到第一条 system 消息会被后面的更新覆盖/淹没，实测触发门禁后模型完全没看见 `Progress gate active` 并继续调用已隐藏的 read/grep/bash，产生 `Error: unknown tool` 红色错误卡片。改到最新一条 system 消息后提醒才稳定可见。不持久化、不进聊天记录、不是工具失败、不产生 `user` 角色消息。代价是提醒出现的那次请求会改变 system 内容，可能影响提示缓存；这是不伪造用户发言、不引入 visible notice 的取舍。
- 绕过工具与重复门禁：`tools.restrict` 只过滤 inherited 工具，agent own registration（例如 `cua_run_code`）仍可见，所以门禁说明不再声称“唯一可用工具”，而是明确要求忽略旧指令里仍出现的其他工具、立即调用进度工具；此外 outbound stream 包装器在门禁期间检查 `options.tools`：若进度工具本身就是直连 schema，就只保留该进度 schema（把 `cua_run_code` 等 own tool 从模型可见 schema 中移除，交给 DSH 的 tool-update 投影生成正常的工具移除说明）；PTC 只有 `run_code` 根入口时保留根入口，因为进度工具位于被 restrict 过滤的 SDK 绑定中。受限期间每执行一个工作/绕过工具就重置 `gateAnnounced`，下一次请求重复附上门禁说明，直到出现有效进展或轮次结束。
- 陈旧快照纠正（DSH 兼容层）：`dsh-timeline` 的 `timeline:state` 是 `systemPrompt.context` provider，按 turn `signal` 缓存在 `WeakMap` 中，语义是 turn-start 快照。当轮内 `runtime-context` 因其他 section 变化而重投影时，DSH 会复用这份旧快照，新增的树或刚更新的叶子可能缺席。`codex-guard` 在包装 `prepared.stream` 时读取最新一条 `runtime-context` 的 `timeline:state`，与实时 `ctx.get('timeline').stateOf(session).view` 比较 `activeTreeId`、未完成叶数量及叶子状态；不一致时在同一个 system 额外文本块最前面追加 `Live Timeline state (authoritative; overrides ...)` 及当前 active tree / 未完成叶子。它只改 outbound 请求，不写会话记录，也不依赖第三方插件。上游修复 `timeline:state` 缓存语义后可删除这段兼容逻辑。
- 不能用 `systemPrompt.context`：它的 `AssembleContext` 只有 `session/scope/signal`（没有 `agent`），且 `refreshContext` 只刷新已准入的运行时事实，轮内新增的 context 不会补进系统提示（实测第 3 次请求的系统提示仍是空的 identity）。
- 实测陷阱：patch 到原型时不能 `prepareCall.bind(instance)`，否则第二个 Context 的请求会走第一个实例的 `prepareCall`（PTC 用例 `results` 变空），要用 `original.call(this, ...)`；`tools/result` 的 `content` 只有 `text` 块，判断「这一批有没有工具调用」只能读 `session/event` 的 `assistant/message`；LLM patch 按服务对象只安装一次，闭包不能依赖安装它的那个 `ctx`，检查点分支要读状态里保存的 `state.ctx`，否则多 Context 测试里无 Timeline 的会话会误用前一个 Context 的假 Timeline 服务。
- 与旧版的取舍：bb0fd54 曾用于避免 `agent/steer`、自动写回和真实错误卡片而移除硬校验；用户随后反馈关闭 Timeline 后预设卡住、进度长时间不更新后一次性批量完成。中途试过在 `tools/pre-execute` 做协议校验与超期 deny，但 deny 会被 DSH 物化成红色错误卡片，违反用户“不能产生假错误”的硬约束。最终改为：删掉全部 `tools/pre-execute` 处理器与协议拒绝；超期后用 `agent.ctx.tools.restrict({ allow: [progressTool] })` 隐藏继承来的普通工具 schema（Timeline 模式为 `timeline_tasks`，Todo 模式为 `todo_write`），PTC 下 `run_code` 根入口保留但 SDK 绑定同样被过滤；agent 自己注册的 `cua_run_code` 无法用 restrict 隐藏，所以 outbound wrapper 在进度工具为直连 schema 时额外过滤掉其他直连 schema，并用最新 system 消息上的明确门禁说明 + 绕过调用后重复提醒兜底，而不是声称唯一工具。有效进展才解除限制：Timeline 回执需 `after > before` 或叶子进入 `done`/`blocked`/`paused`（note-only 不算，空树首批写入算），todo 列表需内容或状态变化；失败/无效写入不解除。PTC 程序内的工作工具逐个计数（嵌套调用的 parent token 记入集合），外层 `run_code` 不重复计为工作工具；嵌套进度写入用独立的 token 集合记录并清零计数。失败的 `timeline_read`/`timeline_pull`/`timeline_reply` 不再重置提醒计数，只有失败的 `timeline_tasks`/`timeline_tree`/`todo_write` 会保留提醒。安装前用 `tools.getAll(agent)` 检查进度工具可见性（PTC 根只列 `run_code` 时视为可装，由 `restrict` 自己校验名字）；失败仅 warn，避免死锁；有效进展、新一轮、轮次结束、agent/disposed、插件卸载都会清理限制。仍不 `steer`、不自动关闭叶子、不写回 Timeline 或 todo、不产生 `user` 角色消息。首批只建计划、一次关一个叶子等仍由 persona 引导，但不再硬拒绝。
- Todo 降级与原生语义对齐：`dsh-tool-todo` 的 `todos` 投影在每次 `turn/start` 都会清空（下一轮需要模型重新 `todo_write` 建立清单），守卫同步在轮次开始清空 `state.todos`；新一轮首次 `todo_write` 之前不按旧清单提醒，这不是遗漏。
- 退出条件：DSH 原生提供 commentary 通道或轮内提示注入，或 Timeline 原生做 checkpoint 与收尾；随后删除本插件行与文件，persona 的收尾规则降为普通使用习惯或删除。

## 本地修复的退出条件

| 本地修复 | 现在为什么存在 | 官方修复信号 | 移除动作 |
| --- | --- | --- | --- |
| `codex-guard` | DSH 没有 commentary 通道，Timeline 可选且只在显式 `timeline_tasks` 改叶子，turn stop 可留未完成叶子；预设需要进度推进而不产生虚假消息或工具错误卡片 | DSH 原生提供 commentary 通道或轮内提示注入；Timeline 原生做 checkpoint 与收尾 | 删除插件行与 `plugins/codex-guard.js`；persona 的收尾规则改为普通习惯 |
| `computer-use`（0.3.0-rc.1 已退休） | 当时官方 CUA bundle 没有平台门控和可用的本地开关，本组件按平台挂 provider | 官方 `dsh-cua-bundle` 提供 `dsh.bundle.platforms` 门控、插件页开关与权限页 | 已删除组件、`computer-use` 行和两个 optional CUA peer deps；改用官方组合包，需要全局 `cua` 时在 profile patch 覆盖 `agentPreset` |
| `timeline-report-guard` | `dsh-timeline` 的 `timeline-report` side request 绕过压缩，长会话 413 | `dsh-timeline` 按模型 `contextWindow` 裁剪 side request，或 changelog 修复 | 删除插件行与文件；不改 `dsh-timeline` |
| `tool-todo` reminder | 产品选择：保留 todo 原生提醒，Timeline 下 mask `todo_write` | 不是上游缺陷，无官方修复信号 | 用户要求回 standard 时改回 `enabled: false` |
| 去掉 `tool-plugin-manager` / `tool-plugin-market` | 产品选择：预设不暴露插件管理与市场 | 不是上游缺陷，无官方修复信号 | 用户要求恢复时加回两行 |
| `test/host.test.mjs` 的 session 夹具 | alpha.4 拆分 `dsh-session-store` / `dsh-session-data-persisted` | 上游再改 session 包导出时按新 API 更新 | 不删除；跟随上游迁移 |
| `dsh-plugin-compat` 的 Timeline 补丁 | 外部 profile 兼容层，不在本仓库 | `dsh-web` 直接给 Timeline 正确的 `purpose`，旧插件不再需要改写 | 在 profile 侧删除/停用 compat；本仓库只保留 guard |

## CUA 契约（0.3.0-rc.1 起交给官方组合包）

- 本仓库不再提供 CUA 组件、`computer-use` 行或 CUA peer 依赖；`plugins/computer-use.js` 已删除，它的 `@remove-when` 条件（官方组合包按平台门控 + 真开关）在 rc.1 达成。
- 用官方 `@deepseek-ai/dsh-cua-bundle`：`dsh.bundle.platforms` 是 `["darwin","win32"]`，插件页「实验性插件 → 自动电脑操作」就是总开关，关掉时不注册 CUA 工具、不加模型指引。
- 官方默认 `agentPreset: ptc`（只有 PTC 预设拿原始 `cua`，其它预设拿 `cua_run_code`）。要让所有预设都用原始 `cua`，在 profile 的 `cordis.patch.yml` 加 `- id: cua-macos` + `config: { agentPreset: false }`；patch 层按 id 替换整个 config。
- 组合包未启用时这条按 id 的 patch 是静默忽略还是报错尚未实测，文档里要求先开组合包再加 patch。
- 不改 `dsh-cua`、`dsh-cua-macos` 或 `dsh-client-ui-plugin-manager` 的原生文件。

## Timeline 收尾契约

- 叶子的完成标准是交付物存在，不是最终答复发出；文件、报告、验证结果出现即用 `timeline_tasks` 标 `completed`。
- 不建 `final-plan` / `final-answer` 型叶子；最终答复不是交付物，写之前所有叶子应已关闭。
- 被阻塞的叶子标 `blocked` 并写具体条件，不留在 `active`。
- 叶子权重保持 1，除非用户明确要求加权；UI 的「n/m 项任务」按叶子数，百分比按权重，权重 2 会让 5/6 显示成 85.71%。
- 等待外部动作（重启、用户确认）的叶子标 `paused` 或 `blocked` 并在 note 写条件；不要用 `active` 跨轮挂起。
- Timeline 的 0.00% 与蓝色段是两套度量：前者按叶子完成度，后者按 active/pending/blocked 的加权段；不要为了数字好看改 UI。叶子有多个可验证单元时，用 partial `done` 让完成度真实前进。

## 偏差账本

| 偏差 | 为什么 | 上游变化时怎么处理 |
| --- | --- | --- |
| `persona` 换成 Codex 文本 | 产品核心 | 只跟固定蓝本 `gpt-6.2-sol`；`upstream:check` 内容一致即可 |
| `tool-todo` 开原生 reminder | 长任务需要可见进度 | 跟 `standard` 的 reminder 字段；字段改名时同步 |
| 本地 `codex-guard` | DSH 没有 commentary 通道，Timeline 不会自己催检查点和收尾，且宿主可关闭 Timeline | 依赖 `session/event`、`tools/post-execute`、`agent/turn-stopping`、`agent/disposed`、`tools.restrict`/`tools.getAll` 与 `llm.prepareCall`，可选读取 `ctx.get('timeline')`；API 变更时先修 guard |
| 本地 `timeline-report-guard` | Timeline side request 绕过压缩，长会话会 413 | 只依赖 `llm.prepareCall` 与 `purpose`；DSH 改 API 时先修 guard，官方修复后关闭 |
| 去掉 `tool-plugin-manager` / `tool-plugin-market` | 编码 Agent 不改自己的运行时 | `standard` 仍保留时继续去掉；新增同类工具时单独评估 |
| CUA 交给官方组合包 | 官方 `dsh-cua-bundle` 已带平台门控、开关与权限页；自建组件反而要停用官方行并依赖 loader 私有字段 | 用官方组合包；要全局 `cua` 时在 profile patch 覆盖 `cua-macos` 的 `agentPreset: false`，不改原生 |
| Timeline 收尾契约 | 防止叶子常驻、进度停在 0% | 跟 `timeline_tasks` 的叶子语义；UI 算法不跟 |
| 预设 `order: 6` | 官方 `cordis` 预设已占 `5`，撞号会让排序不确定 | 官方再增预设时继续往后排；内置预设的 `order` 变了就重新对齐 |
| `locale/` 八种语言 | 插件卡片跟随界面语言，官方组合包也是这八种 | 官方增删语言时同步 `locale/` 与 `test/artifact.test.mjs` 的清单 |

## Codex 固定蓝本

`reference/upstream.json` 固定 `29eb79e9866b...`（`rust-v0.170.0`）。`npm run upstream:check` 默认抓 `main`；内容与固定蓝本一致时只说明清单 commit 是来源记录，不是提示词差异。需要更新来源记录时再跑 `npm run upstream:sync`；不要为了消掉提示把蓝本换成 `main`。

## Codex 预设隐藏控制器

- 新增顶层插件行 `codex-preset-controls`（`name: dsh-preset-codex`，`main: plugins/preset-controls.js`），并新增客户端入口 `plugins/preset-controls-client.js`。设置页「Codex 控制器」是以后所有 Codex 预设隐藏配置项的总入口。
- 控制器当前暴露两个 volatile 字段：`reportReasoningEffort`（`inherit`/`off`/`low`/`medium`/`high`/`max`，默认 `inherit`）与 `reportMaxTokens`（0..32768，0 表示继承 Timeline 默认 4096）。字段在 `dsh-settings` 命名空间 `codex-preset-controls` 中持久化，写入的是 profile 覆盖层，不改 Timeline 的 `timeline-experimental` 条目。
- `plugins/timeline-report-guard.js` 在 `llm.prepareCall` 的 `configure` 阶段读取控制器值，仅对 Timeline 报告调用（`{provider, model}` 且带 `configure`）覆盖 `reasoningEffort` 与 `maxTokens`；模型不支持所选推理档位时回退到不高于该档位的受支持档位，避免报告请求直接报错。覆盖值随 `prepared.config` 固化，满足 `prepared.stream` 的一致性校验。
- 控制器通过手写 schema 对象暴露 volatile 字段，不引入 `@deepseek-ai/schemastery` 运行时依赖；`dsh-settings` 的 `volatileForm` 仍可生成表单。客户端模块用 `window.__ModuleLoader__.load` 包装，只依赖宿主提供的 `react` 与 `configForms`/`slots` 服务。
- 模板、包清单和客户端元数据（`main`、`exports['.']`、`exports['./client']`、`dsh.client.platform: web`）已同步；新增测试覆盖 schema 校验、volatile 热更新、guard 覆盖/回退、客户端注册与 manifest 入口。
