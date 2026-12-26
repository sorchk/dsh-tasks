# dsh-tasks

待办任务插件 / Workspace-scoped todo tasks for DeepSeek Harness.

把「待办」变成「可执行」：每条任务绑定一个工作区，点一下就在该工作区新建 DSH 对话把任务跑起来，跑完再回来确认。

## 功能

- 每个任务必须属于一个工作区（没有「项目」概念）。
- 新建任务默认状态为「待办」，描述支持 Ctrl+V 粘贴截图（最多 4 张，单张 ≤ 5MB）。
- 可设置模型、推理强度、模式（标准 / 聊天 / PTC / 极简 / 创造，来自 DSH 已注册的 Agent 预设）、授权方式、截止日期与优先级。
- 执行方式：默认「手动」，也可设置「定时（仅一次）」或「依赖触发」（等待另一任务进入指定状态后自动启动）。
- 任务状态：待办 / 进行中 / 待确认 / 已完成 / 阻塞。等待授权、等待回答问题或执行出错时任务进入「阻塞」，并在列表中显示原因。
- 出错处理方式支持三种：「手动继续」、「延迟后自动继续」（可设置延迟秒数，默认 60 秒）与「按 cron 定时自动继续」（5 段 cron 表达式，按服务器本地时区求值）；阻塞中的任务可手动「继续」或「停止」。一次出错只自动继续一次。
- 编辑权限随状态变化：「待办」可全字段编辑；「进行中」与出错阻塞的任务仅能改错误处理方式，其余字段保持原值；「待确认」与「已完成」只读。删除任务不受此限制。
- 支持「列表」与「看板」两种视图：工具栏右侧的图标按钮可随时切换，看板按待办 / 进行中 / 阻塞 / 待确认 / 已完成分列展示，切换结果保存在浏览器本地。
- 工具栏的齿轮按钮打开「默认设置」：可设定默认模型、默认思考强度、默认模式、默认授权、默认错误处理方式（手动 / 延迟秒数 / cron 表达式）与默认视图；新建任务时自动套用这些默认值，开始执行时按任务的授权设置会话权限。
- 「默认设置」中还有「自动收录新会话」开关（默认关闭）：开启后，每当 DSH 创建一个主会话，就自动添加一条「进行中」任务并关联该会话（不含子 Agent 与会话分叉）；已关联任务的会话不会重复添加。任务的标题、描述（首条用户消息）、模型与思考强度、模式及授权方式会跟随该会话的实际设置更新，任务被停止或删除后不再同步；此前已关联会话的任务会在插件加载时按会话历史补全一次。
- 点击「开始执行」后，在任务所属工作区新建 DSH 会话并发送任务内容；任务变为「进行中」。
- 支持把 DSH 中正在运行的普通会话手动加入待办列表：工具栏「添加进行中会话」列出候选会话，显示工作区、待处理类型以及不可选原因（已关联任务 / 找不到工作区），确认后作为任务加入。导入不会创建新会话或改写原会话；等待授权 / 回答的会话导入后直接进入「阻塞」，其余进入「进行中」，并沿用错误处理、确认、停止与继续流程。
- 会话本轮结束后任务变为「待确认」，用户确认后变为「已完成」。普通任务执行中断时回到「待办」并显示原因；导入任务执行中断时进入「阻塞」并保留原会话，可继续或重新开始。
- 数据保存在 `$DSH_HOME/integrations/dsh-tasks/`（任务为 `tasks.json`，默认设置为 `settings.json`），粘贴的截图存在同目录 `images/`。

侧栏入口显示为「待办任务」（英文 `Tasks`），与面板标题一致。若与参考插件 `@gorwayne/dsh-gor-tasks` 的「待办任务」入口重名，可将该旧插件在「插件」页面禁用。

## 安装

插件是一个 Cordis bundle，同时包含宿主端（`index.js`）与浏览器端（`client.js`）。

### 从 GitHub 仓库安装

`dsh plugin` 命令会把参数原样转给 pnpm，实际是在 `~/.dsh/profiles/<profile>/` 里执行 `pnpm add`：

```bash
# 默认分支（main）的最新提交
dsh plugin --profile web add github:sorchk/dsh-tasks

# 固定到某个 tag
dsh plugin --profile web add github:sorchk/dsh-tasks#v1.0.0

# 固定到某个 commit
dsh plugin --profile web add github:sorchk/dsh-tasks#<commit-sha>

# 也可以用完整地址
dsh plugin --profile web add https://github.com/sorchk/dsh-tasks.git
```

| 项 | 说明 |
| --- | --- |
| `--profile web` | 装到哪个 profile。`web` 是网页版，其它取值见 `dsh --help`（如 `tui`、`headless`）；各 profile 的插件互不相通 |
| 安装位置 | `~/.dsh/profiles/<profile>/`，装完后插件会写进该 profile 的 `package.json` 依赖里 |
| 自动启用 | 安装成功后 DSH 会自动把插件追加到同一份 `package.json` 的 `dsh.profile.bundles` 列表，不用手动加 |
| 生效时机 | 需要**重启**该 profile 的 DSH 进程（网页界面）才会加载新插件 |
| 卸载 | `dsh plugin --profile web remove dsh-tasks` |
| 更新 | `dsh plugin --profile web update dsh-tasks` |

### 本地开发

```bash
# 在仓库目录下
dsh plugin --profile web add link:/绝对路径/dsh-tasks
```

本地链接安装时，改动 `index.js` / `client.js` 后重启 profile 即可生效。

## 环境要求

- DeepSeek Harness web profile。
- DSH `^0.3.0-rc.2`。

## 开发与实现细节

见 [docs/DETAIL.md](docs/DETAIL.md)。

## 许可证

本项目采用 [MIT 许可证](./LICENSE)，版权所有者：sorchk。
