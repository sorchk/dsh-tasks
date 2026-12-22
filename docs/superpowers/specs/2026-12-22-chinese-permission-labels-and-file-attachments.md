# 中文授权标签与通用文件附件设计

日期：2026-12-22

## 目标

1. 授权下拉使用 DSH 官方中文标签：仅可查看 / 工作区内修改 / 完全权限。
2. 任务附件从「仅图片」扩展到任意文件；单文件上限 20MB，最多 4 个；非图片文件以 DSH 附件引用提供给会话模型。

## 非目标

- 不引入分片上传、断点续传或服务端全局大文件限制（DSH 默认 body 上限 300MB）。
- 不改变任务生命周期、权限矩阵、cron 逻辑。
- 不改变图片发送方式（继续内联 base64）。

## 用户已确认选择

- 文件类型：任意文件（不做 MIME 白名单）。
- 大小：放宽到单文件 20MB。
- 非图片交付：存为 DSH 附件引用，模型收到可读文件路径。

## 数据模型

- 新任务字段 `files: Array<{id?: string, name: string, mediaType: string, data: string}>`；`data` 为 base64 data URL。
- 旧任务 `images` 字段继续兼容读取、展示、删除、执行。
- 内置权限预设 value → 中文标签：
  - `read-only` → 仅可查看
  - `workspace-write` → 工作区内修改
  - `danger-full-access` → 完全权限
- 仅当服务端返回的 `name` 等于 value 或内置英文名时才替换为中文；自定义预设保留原名。

## 执行链路

- 图片：`{type:'image', mediaType, data, name}` 内联进入 prompt content。
- 非图片：
  1. `ctx.attachments.admitEncodedFile({data, name})` 得到 `attachment` 引用；
  2. `ctx.fileUploads.stage(agent, {type:'file', attachment})` 得到 `receiptId`；
  3. prompt content push `{type:'file', receiptId}`；
  4. DSH 会话控制器自动把 receipt 解析为附件引用，模型侧得到只读文件路径。

## UI 文案

- 计数：`附件 {count}/{max}`
- 按钮：`添加文件`
- 提示：`支持 Ctrl+V 粘贴截图或添加文件（最多 {max} 个，单个不超过 20MB）`
- 非图片条目：显示文件名 + 文件图标 + 删除按钮；图片仍显示缩略图。

## 验证

1. `npm test` 通过。
2. 浏览器刷新后：下拉显示中文；添加图片/pdf/txt 正常，计数/删除/保存正常。
3. 重载 DSH 插件配置使宿主端生效；运行含非图片附件的任务，确认模型收到文件路径。
