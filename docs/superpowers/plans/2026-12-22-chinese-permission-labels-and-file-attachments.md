# 中文授权标签与通用文件附件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 授权下拉显示中文内置标签；任务附件从图片扩展到任意文件（20MB/个、4 个），非图片走 DSH 附件引用供模型读取。

**Architecture:** 复用 DSH 官方 `displayPermissionPreset` 的 value→label 规则；宿主端用 `ctx.attachments.admitEncodedFile` + `ctx.fileUploads.stage` 为非图片文件生成 receiptId，图片仍内联 base64；前端统一用 `files` 数组，兼容旧 `images`。

**Tech Stack:** Node ESM、Preact 风格 `h()`、cordis ctx 服务、node:test。

**Spec:** `docs/superpowers/specs/2026-12-22-chinese-permission-labels-and-file-attachments.md`

## Global Constraints

- 单文件大小上限 **20MB**（20 * 1024 * 1024 字节），数量上限 **4**。
- 任意文件类型；不再做 MIME 白名单。
- 非图片文件必须存为 DSH 附件引用并在 prompt 中携带 `receiptId`。
- 图片仍用内联 `{type:'image', data}`（base64 data URL），不做附件引用。
- 旧任务中的 `images` 字段继续可读、可删；新任务数据字段为 `files`。
- 内置预设 value：`read-only` / `workspace-write` / `danger-full-access`；自定义预设保留原名。
- 中文标签逐字：仅可查看 / 工作区内修改 / 完全权限；英文标签：Read Only / Workspace Write / Full access。

## Review Focus

- 非图片文件未 staged 就发送 → prompt 会抛 `FILE_NOT_STAGED`，需确认每个文件都拿到 receiptId。
- 图片 base64 与普通文件 base64 同时存在 → 图片走 image 块、文件走 file 块，互不干扰。
- 单文件 20MB 边界与 4 个数量上限 → 服务端保存和任务执行都要校验。
- 旧 `images` 任务 → 读取、删除、执行均不报错。
- 自定义权限预设 → 不误替换为内置中文名。

---

### Task 1: 文档与测试基础

**Files:**
- Create: `docs/superpowers/specs/2026-12-22-chinese-permission-labels-and-file-attachments.md`
- Modify: `package.json`（无新增依赖，仅确认 scripts）

**Interfaces:**
- Produces: 规格文档，供后续任务引用。

- [ ] **Step 1: 写设计文档**
  记录目标、非目标、数据模型、UI 文案、校验、执行链路、兼容策略、验证。

- [ ] **Step 2: 自检覆盖面**
  对照用户确认的三项选择和上述约束逐条检查。

---

### Task 2: 授权中文标签（client.js）

**Files:**
- Modify: `client.js`（`permissionName` 函数、三处调用点、中英文字典）

**Interfaces:**
- Consumes: context.permissions.options（含 `value`/`name`），context.permissions.defaultPreset。
- Produces: `permissionLabel(value, name, locale)` → 显示字符串。

- [ ] **Step 1: 写标签函数并实现**
  按 Global Constraints 的 value 映射，且仅当 name 为 value 或内置英文名时替换；未知/自定义返回原名（kebab 名转 Title Case 仅在匹配内置 value 时）。

- [ ] **Step 2: 替换三处调用点**
  下拉选项、`permissionDefaultWith` 的默认值显示、任务列表 chip。

- [ ] **Step 3: 加字典键**
  中英文各加 `permissionReadOnly` / `permissionWorkspaceWrite` / `permissionFullAccess`。

- [ ] **Step 4: 验证**
  浏览器刷新页面，查看下拉与任务列表；无需 node 测试。

---

### Task 3: 宿主端通用文件校验与存储（index.js）

**Files:**
- Modify: `index.js`（常量、归一化、保存校验、读图片/写文件、startTask prompt）
- Test: `test/attachments.test.js`

**Interfaces:**
- Consumes: 前端提交的 `files` 数组（元素 `{id?, name, mediaType, data}`）。
- Produces: `normalizeStoredFiles`、`validateIncomingFiles`、`sendAttachments` 供执行链路使用。

- [ ] **Step 1: 写失败测试**
  测试 20MB 边界、4 个数量上限、任意类型接受、旧 `images` 兼容。

- [ ] **Step 2: 运行测试确认失败**

- [ ] **Step 3: 实现常量与归一化**
  `MAX_FILES=4`、`MAX_FILE_BYTES=20*1024*1024`；`IMAGE_TYPES` 保留用于判断是否内联；`normalizeStoredFiles` 接受 `files` 或旧 `images`。

- [ ] **Step 4: 实现保存校验**
  `validateIncomingFiles` 校验数量、大小、base64 data URL 格式；`saveTask` 用它替代旧图片校验。

- [ ] **Step 5: 实现文件存储兼容**
  `writeTaskImages` 重命名为 `writeTaskFiles` 并兼容旧目录；`readTaskImages` → `readTaskFiles`；`removeImageFiles` → `removeFileFiles`（若引用更新同步）。

- [ ] **Step 6: 实现执行链路附件发送**
  `startTask` 中：图片 push `{type:'image', data, mediaType, name}`；非图片用 `ctx.attachments.admitEncodedFile({data,name})` + `ctx.fileUploads.stage(agent, {type:'file', attachment})` → push `{type:'file', receiptId}`。

- [ ] **Step 7: 运行测试确认通过**

---

### Task 4: 前端通用文件 UI（client.js）

**Files:**
- Modify: `client.js`（addFiles、onPaste、removeImage、imageArea、保存映射、字典文案）

**Interfaces:**
- Consumes: Task 2 的 `permissionLabel` 不影响本任务；Task 3 的 `files` 字段结构。
- Produces: 表单 `files` 数组；UI 文案改变。

- [ ] **Step 1: 修改 addFiles**
  去掉类型白名单；上限 4；单文件上限 20MB；用 FileReader 读为 data URL；字段写 `form.files`。

- [ ] **Step 2: 修改 onPaste**
  仍只接图片，但写入 `files`；复用同一校验。

- [ ] **Step 3: 修改 imageArea**
  文案改为附件/添加文件/20MB；`<input type=file>` 去掉 accept；非图片显示文件名 + 图标；图片显示缩略图；移除按钮过滤 `files`。

- [ ] **Step 4: 修改保存映射**
  从 `form.files` 构造 `{id?, name, mediaType, data}`。

- [ ] **Step 5: 字典更新**
  `imagesCount`→`attachmentsCount` 等；中文"附件 {count}/{max}"、"添加文件"、"支持 Ctrl+V 粘贴截图或添加文件（最多 {max} 个，单个不超过 20MB）"。

- [ ] **Step 6: 浏览器验证**
  刷新页面，添加图片、pdf、txt，查看缩略/文件名、计数、保存、任务执行。

---

### Task 5: 集成验证与收尾

**Files:**
- Modify: `docs/DETAIL.md`、`README.md`（同步字段和文案）
- Test: `npm test`

- [ ] **Step 1: 跑全量测试**
  `npm test` 通过。

- [ ] **Step 2: 文档同步**
  描述附件支持任意文件、20MB、4 个、非图片走 DSH 附件。

- [ ] **Step 3: 浏览器与宿主重载**
  刷新浏览器验证 client；重载 DSH 插件配置使 index.js 生效；创建一个含 pdf/txt 的任务并运行，确认模型收到文件路径。

- [ ] **Step 4: 提交**
  `git add` 相关文件并 commit（如用户未要求提交，可跳过或另行确认）。
