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

## Codex 守卫（节奏与收尾）

本预设内置 `dsh-preset-codex/plugins/codex-guard.js`，把原来两个本地插件（`commentary-nudge`、`timeline-close-guard`）合成一个。它只提醒，不拦截：不 `deny` 工具、不 `steer`、不写 Timeline，也不创建任何 `user` 角色消息。

三个职责共享每会话一份状态：

1. **节奏**：一轮里连续两个工具批次没有可见正文，或距轮次开始/最近正文满 60 秒，就在下一次请求里提醒模型交代现状；每段沉默每轮最多一次短提醒。
2. **检查点**：每 `reminderSteps`（默认 2）次非 Timeline 工具调用后，点名当前未完成的叶子，要求先更新 `timeline_tasks`；树是空的则在下一次请求立即提醒补叶子。检查点按「有未完成叶子」触发，全 `pending` 的树也算，不再因为 `active` 为 0 而静默。
3. **收尾**：轮次结束时记住仍处于 `pending`/`active`/`paused`/`blocked` 的叶子，下一轮第一次请求再提醒一次；不重复、不跨会话。

提醒只追加到该会话下一次模型请求的 system 消息里：不落库、不进聊天记录、不是工具失败，也不会被当成用户消息。代价是只能在下一次请求时出现，模型正在推理或卡在阻塞工具里时插不进去。

配置：`enabled: false` 关闭；`reminderSteps` 调检查点间隔；`commentaryMs` 调沉默阈值；`turnStartReminder: false` 关掉跨轮收尾提醒。

旧版 `timeline-close-guard` 的 `tools/pre-execute` 节奏校验（空树首批不能 done、不能 0% 直接跳 100%）已移除：它返回真实协议错误，用户会看到错误卡片，与本插件「只提醒、不报错」的定位冲突。进度仍按 `done[0]/done[1]` 计算，叶子有多个可验证单元时用 partial `done` 逐步推进，单一长交付物拆成更小的叶子。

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
- `codex-guard`：本地插件，节奏、检查点与收尾提醒合成一个；只在下一次请求的 system 消息里提醒，不 `deny`、不 `steer`、不写 Timeline、不产生用户消息；`enabled`、`reminderSteps`、`commentaryMs`、`turnStartReminder` 可调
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
├─ plugins/codex-guard.js # 本地插件：节奏、检查点与收尾提醒；只改下一次请求的 system 消息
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
