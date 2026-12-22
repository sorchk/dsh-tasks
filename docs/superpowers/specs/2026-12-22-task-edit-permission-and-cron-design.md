# 任务编辑权限与错误处理定时（cron）设计

日期：2026-12-22

## 目标

1. 侧栏「智能列表」文字标题改为一条分割线。
2. 按任务状态限制编辑：待办全字段可编辑；进行中仅可改错误处理；因报错阻塞时仅可改错误处理；待确认 / 已完成只读。
3. 错误处理支持三种方式：**手动继续**、**固定延迟**（秒）、**定时**（cron 表达式）。每种方式对一次错误只触发一次自动继续。

## 非目标

- 秒级 cron、日历 / 节假日规则、真实配额查询接口（仍由用户手填表达式）。
- 不改动任务生命周期（待办 → 进行中 → 待确认 → 已完成）与执行模式（手动 / 定时 / 依赖触发）。

## 数据模型

`index.js` 任务字段新增 / 变更：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `errorHandling` | `manual` \| `delay` \| `cron` | 旧的 `auto` 读入时映射为 `delay` |
| `errorDelaySec` | 1..86400 | 仅 `delay` 使用 |
| `errorCron` | 字符串 | 仅 `cron` 使用，5 段标准 cron（分 时 日 月 周） |

全局默认设置同样增加 `defaultErrorHandling`（三项）、`defaultErrorDelaySec`、`defaultErrorCron`。

## 编辑权限矩阵

服务端 `saveTask` 为唯一权威；前端按同一矩阵置灰控件。

| 状态 | 标题/描述/工作区/模型/权限/截止/优先级/执行模式/图片 | 错误处理三项 |
| --- | --- | --- |
| `todo` 待办 | 可改 | 可改 |
| `doing` 进行中 | 忽略客户端传入，沿用现值 | 可改 |
| `blocked`（`blockReason === 'error'`） | 忽略客户端传入，沿用现值 | 可改 |
| `awaiting` 待确认 | 整次保存拒绝（`task-not-editable`） | 拒绝 |
| `done` 已完成 | 整次保存拒绝（`task-not-editable`） | 拒绝 |

- 「忽略客户端传入」= 服务端只从 payload 取错误处理三项，其余字段一律取任务现值。
- 删除任务不受该矩阵限制。

前端呈现：抽屉照常可打开；不可编辑的输入框 `disabled`；`awaiting`/`done` 不显示保存按钮，底部只留「关闭」；`doing` / `blocked(error)` 显示提示「任务进行中，仅可修改错误处理方式」。

## cron 语义

- 表达式：5 段（分 时 日 月 周），按**服务器本地时区**（Asia/Shanghai）求值，与面板显示的时间一致。
- 解析：零依赖自研，支持 `*`、列表 `a,b`、区间 `a-b`、步长 `*/n` 与 `a-b/n`；日与周同时被限定时取交集（cron 标准语义）。
- 出错瞬间（任务进入 `blocked` + `blockReason === 'error'`）计算下一次：
  - `manual`：不自动触发，`autoReplyAt = null`。
  - `delay`：`autoReplyAt = 出错时刻 + errorDelaySec`。
  - `cron`：`autoReplyAt = 严格晚于出错时刻的下一个命中时刻`。
- 触发一次：`tick()` 发现 `blocked + error + autoReplyAt <= now` 时调用一次 `resumeTask`，成功后 `autoReplyAt` 置空；任务再次出错则重新按上述规则计算下一次（延迟从新的出错时刻起算，cron 取新的下一个命中时刻）。
- 非法 cron：客户端输入时即时提示，服务端保存时再次校验并拒绝（`cron-invalid`）。

## 统一计算入口

`index.js` 中现有的多处 `autoReplyAt` 赋值（保存、恢复、阻塞判定等）统一收敛到一个函数 `computeAutoReplyAt(task, fromMs)`，避免各处重复实现导致行为不一致。

## 文件改动

| 文件 | 改动 |
| --- | --- |
| `index.js` | 常量与归一化、`saveTask` 权限矩阵、cron 解析器与求下一次、`computeAutoReplyAt`、默认设置归一化 |
| `client.js` | 错误处理三项选项、cron 输入与校验、按状态只读渲染、i18n 文案（中/英） |
| `test/cron.test.js` | `node --test`：解析、求下一次、边界（跨天 / 跨周 / 非法表达式） |
| `docs/DETAIL.md` | 同步文档：编辑权限与三种错误处理 |

## 验证

1. `node --test test/` 通过。
2. 手工：待办任务改标题保存成功；进行中任务抽屉只有错误处理可改，改标题无效；待确认 / 已完成无保存按钮。
3. 手工：cron 任务出错后停在阻塞，`autoReplyAt` 等于下一个命中时刻；到点自动继续一次；再次出错重新计时。
