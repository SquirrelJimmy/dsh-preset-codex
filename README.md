# dsh-preset-codex

把 Codex 的提示词适配成 DeepSeek Harness 的 Agent 预设，以 bundle 分发。安装后在「设置 → Agent 预设 → 自定义」里出现 **Codex**，新建任务时可直接选用。

## 产品定位

这是把 Codex 的提示词适配成 DSH Agent 预设，不是 DSH 分支，也不是把 Codex 的运行时能力整体搬过来。三条基线：

- 提示词：pinned `gpt-6.2-sol` 的 `instructions_template` 是唯一蓝本；DSH 没有的载体按「新版蓝本 → DSH 等价载体 → 旧 5.x 做法 → 丢弃」替换，丢弃项必须进 `docs/adaptation.md`。
- 工具面：以 `standard` 预设为快照，保留五处产品差异；节奏守卫与 Timeline 预算契约是本地兼容层，不是新工具，也不改原生包。CUA 不在本仓库，用官方 `@deepseek-ai/dsh-cua-bundle`。
- 修复边界：本地只补 DSH 当前缺口；每个修复在源码 `@remove-when` 和 `docs/adaptation.md` 的退出条件表里写明官方修复信号与移除动作。官方修好后应删掉本地补丁，不长期分叉。

默认预设仍是 `standard`，本预设不抢默认；Web 端预设列表只读，改本预设只能改源码再重启。

## 升级基线

| 层 | 当前基线 | 核对方式 |
| --- | --- | --- |
| DSH | `0.3.0-rc.1` | 与 `standard.patch.yml` 对齐；`npm test` 比对 `engines.dsh` |
| Codex 提示词 | `29eb79e9866b3262a777fdf8195c1b9e63684c91` 的 `gpt-6.2-sol` | `npm run upstream:check` |
| 工具面 | `standard` 24 行 + 五处产品差异（24 行产物） | `test/artifact.test.mjs` |
| 本地兼容 | 2 个本地插件 + Timeline 契约（CUA 交给官方组合包） | `docs/adaptation.md` 退出条件表 |

## 安装

需要 DeepSeek Harness `0.3.0-rc.1` 或更新版本；办公工具从 `0.2.3-alpha.3` 起改名为 `tool-document`，预设同时使用新增的 `tool-cordis`。

bundle 装在 profile 里，Web 与 Desktop 是两套 profile，要各装一次。命令都走 pnpm，`pnpm` 不在 `PATH` 上会直接退出（127）。

按包名安装要求这个包已经发布到 npm；还没发布时用下面「本地开发」那节的路径写法。

**Web**

```bash
dsh plugin --profile web add dsh-preset-codex
```

**Desktop**

Desktop 的 profile 由 Desktop 自己创建，先打开一次让它初始化，再**完全退出**（官方要求：运行中的 Desktop 会占着 profile，装完再打开），然后：

```bash
dsh plugin --profile desktop add dsh-preset-codex
```

装完重新打开 Desktop。没打开过就执行会报 `Open DeepSeek Harness Desktop once to initialize its profile, then fully quit it before running dsh plugin --profile desktop.`

**本地开发**：直接把路径给 pnpm，用绝对路径（相对路径按当前目录解析）：

```bash
dsh plugin --profile web add /path/to/dsh-preset-codex
dsh plugin --profile desktop add /path/to/dsh-preset-codex
```

**其他 profile**：`--profile` 取 `$DSH_HOME/profiles` 下的名字，`dsh web`、`dsh headless` 对应的就是 `web`、`headless`。名字不存在时 dsh 会新建，但只带 `@deepseek-ai/dsh-base` 一层，app bundle 要自己补。

**卸载**：

```bash
dsh plugin --profile web remove dsh-preset-codex
dsh plugin --profile desktop remove dsh-preset-codex
```

bundle 的 patch 只在启动时合成为入口列表：新装、改 bundle 里的 YAML、升级版本，都要重启 dsh（Desktop 重新打开）才生效。`dsh plugin add` 会改写 profile 的 `dsh.profile.bundles`，但这不会触发 bundle 层的重新合成。

## Computer Use（交给官方组合包，本仓库不再内置）

DSH 0.3.0-rc.1 起，官方 `@deepseek-ai/dsh-cua-bundle` 已经具备平台门控和真实开关，本仓库因此删掉了原来的本地组件 `plugins/computer-use.js`、预设里的 `computer-use` 行和两个 optional peer 依赖：同样的能力不再需要自己维护，也不再依赖 loader 的私有字段。

1. 打开 **设置 → 插件 → 实验性插件**，开启 **自动电脑操作**（`@deepseek-ai/dsh-cua-bundle`）。
2. macOS / Windows 首次使用按系统提示完成辅助功能与屏幕录制授权；权限页、设置向导和签名 helper 都由官方包提供。
3. 官方默认 `agentPreset: ptc`：只有 PTC 预设拿到原始 `cua`，其它预设（含 Codex）拿到 `cua_run_code`。

要让**所有预设**都用原始 `cua`，在 profile 的 `cordis.patch.yml` 里按 id 覆盖那一行的 config（patch 层按 id 替换整个 config）：

```yaml
- id: cua-macos
  config:
    agentPreset: false
```

`agentPreset: false` 的语义是「全局注册原始 `cua`」，出自 `dsh-cua-macos` 的 README。组合包没启用时这条 patch 是被静默忽略还是报错，本仓库尚未实测，建议先开启组合包再加。

Linux 等不支持平台的机器上，官方组合包声明了 `platforms: ["darwin","win32"]`，启动器直接不合成，这段配置不会生效，也不影响其它功能。

## Timeline 报告 guard（可关闭）

本预设内置 `dsh-preset-codex/plugins/timeline-report-guard.js`，只处理 Timeline 的 `timeline-report` side request，不改 `dsh-timeline` 本体，也不替换 Timeline 工具。它按当前模型的 `contextWindow` 计算字符预算，保留 system 消息和最近的完整 turn，tool call 与 tool result 不拆开；被省略的早期消息会以一条 notice 告知模型。

`config.enabled: false` 或从 `src/preset.template.yml` 删除这一行即可关闭，Timeline 恢复原生行为。官方修复 side request 超限后，直接关闭或删除这一行即可，不需要改 `dsh-timeline`。预算可用 `budgetRatio`、`reserveTokens`、`charsPerToken`、`maxChars` 调整；默认按 1.5 字符/token 保守估算，中文/代码会话保持 1.5–2，英文为主可调到 3–4。

## Codex 守卫（节奏与进度）

本预设内置 `dsh-preset-codex/plugins/codex-guard.js`，把原来两个本地插件（`commentary-nudge`、`timeline-close-guard`）的职责合成一个。它不要求宿主开启原生 Timeline：Timeline 关闭时插件照常启动，进度检查点改用始终可用的 `todo_write` 承接，播报与收尾提醒不受影响。

六个职责共享每会话一份状态：

1. **节奏**：一轮里连续两个工具批次没有可见正文，或距轮次开始/最近正文满 60 秒，就在下一次请求里提醒模型交代现状；每段沉默每轮最多一次短提醒。
2. **检查点**：每 `reminderSteps`（默认 3）次非 Timeline 工具调用后提醒一次。Timeline 开启时点名未完成叶子，要求先调用 `timeline_tasks`；树为空则在下一次请求立即提醒补叶子，全 `pending` 的树也算。Timeline 关闭时点名未完成的 `todo_write` 项并提醒提交完整清单。投递提醒不会清掉计数。
3. **超期门禁**：继续忽略到 `gateAfterSteps`（默认 16，至少比提醒间隔多 1）后，守卫在下一步用 `agent.ctx.tools.restrict({ allow: [...] })` 隐藏继承来的普通工具，只留进度工具：Timeline 模式为 `timeline_tasks`，关闭 Timeline 时为 `todo_write`。它只收紧工具 schema 可见性（PTC 下 `run_code` 根入口保留、该入口内的 SDK 绑定同样被过滤），不经过 `tools/pre-execute`，不产生工具失败或红色错误卡片。`restrict` 无法隐藏 agent 自己注册的工具（例如 CUA 的 `cua_run_code`），所以当进度工具本身在本次请求的 `tools` schema 列表里时，守卫还会在 outbound 请求里过滤掉其他直连 schema（例如 `cua_run_code`）；PTC 只有程序根入口时保留根入口，由 `restrict` 过滤其绑定。门禁说明要求模型不要调用旧指令里的任何其他工具、立即调用进度工具；受限期间仍调用可见的绕过工具时，下一次请求重复门禁说明。只有有效进展才解除门禁：Timeline 回执要有 `after > before` 或叶子状态变为 `done`/`blocked`/`paused`（仅改 note/details 不算；空树写入第一批叶子算）；`todo_write` 的清单内容或状态必须变化。失败或无效的更新不会解除。PTC 程序内的嵌套工作工具逐个计数（外层 `run_code` 不重复计数），嵌套进度更新会清零计数并算整个 `run_code` 的进展。有效进展、新一轮开始、轮次结束、agent 释放或插件卸载都会解除限制；进度工具被原生隐藏或 `restrict` 失败时只记 warn，不会装出无工具可用的死锁。默认阈值从 8 提到 16：实测长会话里每次门禁都会隐藏/恢复 70 多个工具并生成大量工具增删更新，提高阈值保留每 3 次软提醒和硬门禁，同时减少工具目录抖动。
4. **收尾**：轮次结束时记住仍处于 `pending`/`active`/`paused`/`blocked` 的叶子，下一轮第一次请求再提醒一次；不重复、不跨会话，也不自动修改计划或关闭叶子。
5. **投递**：提醒只作为额外文本块追加到该会话下一次主请求的**最后一条** system 消息（没有 system 消息时在末尾补一条 system 消息）里；不落库、不进聊天记录、不是工具失败，也不产生 `user` 角色消息。长会话里 DSH 会不断插入新的工具更新 system 消息（“earlier instructions ... no longer apply”），只改第一条旧 system 消息会被后续更新淹没，因此必须选最后一条。代价是只能在下一次请求时出现，模型正在推理或卡在阻塞工具里时插不进去；提醒出现的那次请求会改变 system 内容，可能影响前缀缓存。
6. **陈旧快照纠正**：DSH 在轮内重投影 `runtime-context` 时可能继续携带轮次开始时缓存的 `timeline:state`（会漏掉本轮新建的树）。守卫读取 outbound 请求里的最新 `runtime-context` 快照，和实时 Timeline view 对比；发现所选树或叶子状态过期时，在同一处以 `Live Timeline state` 追加权威的当前 active tree，避免模型继续按旧快照操作。未开启 Timeline 或快照与实时状态一致时不追加。

配置：`enabled: false` 关闭；`reminderSteps` 调检查点间隔；`gateAfterSteps` 调超期门禁阈值；`commentaryMs` 调沉默阈值；`turnStartReminder: false` 关掉跨轮收尾提醒。

与旧版的区别：不 `steer` 产生用户可见消息，不自动关闭叶子、不写回 Timeline，也不通过 `tools/pre-execute` 拒绝工具或返回协议错误。首批只建计划、关闭叶子一次一个、不一次从 0% 跳到 100% 这些节奏要求写在 persona 里；门禁只负责在持续忽略提醒后隐藏普通工具、给进度工具留出唯一通道。进度仍按 `done[0]/done[1]` 计算，叶子有多个可验证单元时用 partial `done` 逐步推进，单一长交付物拆成更小的叶子。

## 预设说明

Codex 模式把一套工程纪律压进系统提示词，改变的是行为而不是能力：动手前先读仓库的布局、约定和构建测试命令；过程中用短句说明在做什么、发现了什么，闷头连调工具时用户也跟得上；出问题追到根因，不用重试或兜底掩盖；改动贴着周边代码，不做顺手重构；交付时说清改了什么、怎么验证的、哪条路还没验。提示词以 pinned `gpt-6.2-sol` 的 `instructions_template` 为唯一蓝本，`gpt-6.2-astra` 使用完全相同的模板；旧 5.x prompt 只作 DSH 缺口补丁参考。工具面以 `standard` 为基线，插件行只差五处（见下节，其中四处改变运行行为）；另有一个本地节奏守卫，所以它的不同几乎全部来自提示词、本地插件和这条产品契约。

**适合**：在真实仓库里做多文件改动、排查缺陷、补测试、做代码审查，以及需要连续跑很多步的长任务。

**不适合**：需要边跑边改 DSH 自身插件与配置的任务——那类工作用「创造模式」，本预设刻意不带 `tool-plugin-manager` 与 `tool-plugin-market`。

## 如何使用

1. 装完并重启 dsh，打开 **设置 → Agent 预设**，在「自定义」分组里找到 **Codex** 卡片：卡片上就是它的名字和一句话说明。
2. **想让它成为默认**：点这张卡片，状态变成「新任务默认」，之后新建的任务都用它。点回「标准模式」即可恢复。
3. **只想这一次用它**：新建任务时，在预设选择器里选 Codex，这个任务用它，不改默认值。
4. 预设随任务确定：卡片和选择器都只作用于「接下来创建的任务」，已经在跑的会话不受影响；会话跑起来之后也不能中途换，要换只能新建任务。

## 预设内容

24 条插件行以 dsh 自带的 `standard` 预设为基线，插件行只改五处（CUA 已交给官方组合包）：

- `persona`：Codex 风格的身份、工作方式与交付格式
- `tool-todo`：保留 `allowParallelInProgress: true`，并启用原生提醒 `reminder: { enabled: true, intervalSteps: 8 }`；`standard` 只开并行，不开提醒
- `codex-guard`：本地插件，节奏、检查点、超期工具可见性门禁、收尾提醒与陈旧快照纠正合成一个；Timeline 可选，关闭时用 `todo_write` 降级；超期后用 `agent.ctx.tools.restrict` 只暴露进度工具而不产生工具错误卡片；提醒只追加到下一次请求的 system 消息块，不 `steer`、不写 Timeline、不产生 `user` 角色消息；`enabled`、`reminderSteps`、`gateAfterSteps`、`commentaryMs`、`turnStartReminder` 可调
- 去掉 `tool-plugin-manager` 与 `tool-plugin-market`：编码 Agent 不该顺手改自己的运行时
- Timeline 收尾：persona 要求交付物出现即关闭叶子，不建 `final-plan` 叶子

前四条是插件行差异；其中最后一条（去掉两行）是能力裁剪，其余三条改变运行行为。Timeline 收尾是 persona 契约，不占插件行。

播报要能被看见，还依赖 Web 端的一个设置：**设置 → 通用设置 → 收起后显示的回复** 保持默认的「全部回复」。选「仅最终回答」时，过程里的回复会随工具调用一起折进「已完成，用时 …」，提示词和插件都在正常工作，但界面上看不到。

### 守卫提醒的已知限制

提醒只能挂在「下一次模型请求」上：模型正在推理、等待用户回答，或卡在一个阻塞工具里时，提醒插不进去，只能等这次请求结束。它也不会唤醒已经结束的轮次，所以真正卡住的会话不会被它救回来。DSH 若提供原生 commentary 通道或轮内提示注入，这个插件就可以整行删除。

## 目录结构

```
.
├─ cordis.patch.yml         # 产物：bundle 加载的 patch，勿手改
├─ package.json             # dsh.manifestVersion / dsh.bundle.patch / exports / files / engines
├─ AGENTS.md                # 维护准则：改这个仓库之前先读
├─ LICENSE
├─ icon.svg
├─ locale/{de,en,es,fr,ja,pt,ru,zh}.json # 插件卡片的 meta.title / meta.description
├─ plugins/codex-guard.js # 本地插件：节奏、检查点、进度工具可见性门禁与收尾提醒；Timeline 可选，关闭时降级到 todo_write
├─ plugins/timeline-report-guard.js # 本地插件：Timeline side request 预算；可关闭，不改原生 Timeline
├─ src/
│  ├─ preset.template.yml   # 源码：预设骨架 + 两个 persona 占位符
│  └─ persona/{prefix,suffix}.md
├─ test/{artifact,codex-guard,host,timeline-report-guard,upstream}.test.mjs # 零依赖测试：产物新鲜度、预设行、元数据契约、插件行为、同步映射
├─ reference/codex/         # 上游提示词存档（不参与构建、不进包）
├─ reference/upstream.json  # 上次同步的上游提交与文件清单
├─ docs/adaptation.md       # 与上游的逐条映射
└─ scripts/{build,sync-upstream}.mjs # 零依赖构建 / 上游提示词同步
```

## 构建

```bash
node scripts/build.mjs           # 由 src/ 生成 cordis.patch.yml
node scripts/build.mjs --check   # 只比对，不一致退出码 1
npm test                         # 产物新鲜度 + 预设行 + 元数据契约
```

构建只做占位符替换：读 `src/persona/*.md`，以 YAML 块标量（`|`）写进模板。不解析 YAML、无第三方依赖，产物可逐字节复现。

**改提示词只改 `src/persona/*.md`，然后重新构建。**

## 跟踪上游

`reference/codex/` 是从 `openai/codex` 按需拉取的提示词快照，不参与构建，也不进 npm 包。同步脚本只用 Node 内置模块和系统 `git`，首次会把目录树缓存到 `.cache/codex-upstream/`（已 gitignore）。

```bash
npm run upstream:check              # 拉取上游最新提交，只报告差异；有差异退出码 1
npm run upstream:sync               # 把差异写入 reference/codex/，并更新 reference/upstream.json
npm run upstream:sync -- --ref <sha> # 指定分支、标签或提交
```

需要删除上游已移除、且上次同步过的旧文件时，给同步命令加 `--prune`。

## 本地化

`locale/*.json` 只作用于插件页那张 bundle 卡片。Agent 预设卡片上的名字与描述取自 `cordis.patch.yml`，而 dsh 对非内置预设**不做翻译**（`presetDisplayText` 直接返回声明文本），所以那里只能写一种语言。

本仓库让三处文案保持同一句话——产物里的 `description`、`locale/zh.json`、`package.json`；其余七种语言各写自己的 `locale/<lang>.json`，语言清单与官方组合包对齐（de/en/es/fr/ja/pt/ru/zh）。改文案时这三处一起改，`npm test` 会盯着它们是否一致，并检查八个语言文件的 `meta.title` 与 `meta.description` 都不为空。

## 升级

`src/preset.template.yml` 里的插件行是 `standard` 预设的快照。dsh 升级后对比 `@deepseek-ai/dsh-web-app/presets/standard.patch.yml`，把新增或改名的行同步进模板。

## 与上游的差异

见 [docs/adaptation.md](docs/adaptation.md)。一句话：工具名与 harness 描述全部换成 DSH 实际提供的工具，沙箱与审批说明交给运行时上下文，前端审美与 review 纪律保留。

## License

MIT，全文见 [LICENSE](LICENSE)。`reference/` 下的上游文本版权归原作者，不随本包分发。
