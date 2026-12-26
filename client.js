/**
 * dsh-tasks client half — the Tasks panel and its sidebar entry.
 *
 * The panel is a full-window workspace-scoped task list: smart lists on the
 * left, the task list with inline actions in the middle, and a create/edit
 * drawer on the right. All persistence and session control live on the host
 * (index.js) behind the `dsh-tasks/tasks` RPC endpoint.
 */

/**
 * 浏览器端模块 id 必须与宿主下发的 bundle id 完全一致，否则宿主会拒绝这次注册，
 * 并报 “loaded without registering "<id>" via __ModuleLoader__.load”。
 *
 * 宿主的 bundle id 是入口包名：profile 里以 “dsh-tasks” 依赖它时 id 是
 * “dsh-tasks”，以 “@local/dsh-tasks” 这种别名依赖时 id 就是那个别名。宿主不会
 * 因为包名变了就改用新 id 下发——仍在运行的旧实例继续按旧 id 下发，所以两种 id
 * 都要注册，同一份工厂注册多次即可（模块系统按 id 分别登记工厂）。
 *
 * id 从脚本地址里取：宿主按批次下发插件，地址形如
 * /plugins/??<包A>/client.js,@local/dsh-tasks/client.js&rev=...，同一批里的多个包
 * 共用一个脚本地址，分不出是哪个包，但地址里列出了这一批的全部包名，从中挑出
 * 与本包 basename 相同的即可；再补上 package.json 的 name，兼容宿主重启后改用
 * 新包名的情况。
 */
(() => {
  const PACKAGE_NAME = 'dsh-tasks';

  /** 列出脚本地址里出现的全部插件 id（批次地址用逗号分隔）。 */
  const bundleIdsOf = (src) => {
    const marker = '/plugins/';
    const at = src.indexOf(marker);
    if (at < 0) return [];
    const rest = src.slice(at + marker.length)
      .replace(/^\?+/, '')
      .split('&')[0]
      .split('?')[0];
    return rest
      .split(',')
      .map(part => part.replace(/\/client\.js(\.map)?$/, ''))
      .filter(id => id.length > 0);
  };

  /** 本包要注册的模块 id：先用地址里 basename 相同的 id，再补 package.json 的 name。 */
  const MODULE_IDS = (() => {
    const ids = [];
    const src = document.currentScript?.src ?? '';
    for (const id of bundleIdsOf(src)) {
      const base = id.slice(id.lastIndexOf('/') + 1);
      if (base === PACKAGE_NAME && !ids.includes(id)) ids.push(id);
    }
    if (!ids.includes(PACKAGE_NAME)) ids.push(PACKAGE_NAME);
    return [...ids];
  })();

  /** 同一份工厂只激活一次，避免两个 id 都命中时重复挂载面板。 */
  let activated = false;

  const factory = (require) => {
    const React = require('react');
    const h = React.createElement;

    const PANEL_ID = 'dsh-tasks';
    const NS = 'dsh-tasks-ui';
    const ENDPOINT = 'dsh-tasks/tasks';
    const STYLE_ID = 'dsh-tasks-style';
    const MAX_FILES = 4;
    const MAX_FILE_BYTES = 20 * 1024 * 1024;
    const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    const PRIORITY_ORDER = ['low', 'normal', 'high', 'urgent'];
    const STATUS_ORDER = ['todo', 'doing', 'blocked', 'awaiting', 'done'];
    const VIEW_TABS = ['all', 'todo', 'doing', 'blocked', 'awaiting', 'done'];
    const EXEC_MODES = ['manual', 'schedule', 'dependency'];
    const ERROR_HANDLING = ['manual', 'delay', 'cron'];
    const SMART_VIEWS = ['today', 'week', 'overdue', 'nodue'];
    const VIEW_MODES = ['list', 'board'];
    const VIEW_STORAGE_KEY = 'dsh-tasks:view-mode';

    /* ---------------------------------------------------------------- copy */

    const DICT_ZH = {
      'panel': '待办任务',
      'navLabel': '待办任务',
      'newTask': '新建任务',
      'editTask': '编辑任务',
      'edit': '编辑',
      'close': '关闭',
      'refresh': '刷新',
      'save': '保存',
      'saving': '保存中…',
      'delete': '删除',
      'deleting': '删除中…',
      'deleteConfirm': '确认删除该任务？',
      'cancel': '取消',
      'searchPlaceholder': '搜索任务…',
      'view.all': '全部任务',
      'view.todo': '待办',
      'view.doing': '进行中',
      'view.blocked': '阻塞',
      'view.awaiting': '待确认',
      'view.done': '已完成',
      'view.today': '今天到期',
      'view.week': '未来 7 天',
      'view.overdue': '已逾期',
      'view.nodue': '无截止日期',
      'status.todo': '待办',
      'status.doing': '进行中',
      'status.blocked': '阻塞',
      'status.awaiting': '待确认',
      'status.done': '已完成',
      'priority.low': '低',
      'priority.normal': '普通',
      'priority.high': '高',
      'priority.urgent': '紧急',
      'field.title': '标题',
      'field.description': '说明',
      'field.workspace': '工作区',
      'field.model': '模型',
      'field.mode': '模式',
      'field.reasoning': '推理强度',
      'field.permission': '授权',
      'field.due': '截止日期',
      'field.priority': '优先级',
      'field.execution': '执行方式',
      'field.scheduledAt': '定时时间',
      'field.dependencyTask': '依赖任务',
      'field.dependencyStatus': '触发状态',
      'field.errorHandling': '错误处理',
      'field.errorDelay': '自动回复延迟（秒）',
      'field.errorCron': 'cron 表达式（分 时 日 月 周）',
      'preset.standard.name': '标准模式',
      'preset.standard.description': '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
      'preset.chat.name': '聊天模式',
      'preset.chat.description': '接近 DeepSeek 网页端的对话体验：按需联网搜索、阅读链接后作答。不读写文件，也不运行命令。',
      'preset.ptc.name': 'PTC 模式',
      'preset.ptc.description': '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
      'preset.minimal.name': '极简模式',
      'preset.minimal.description': 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
      'preset.cordis.name': '创造模式',
      'preset.cordis.description': '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
      'mode.default': '不指定（默认标准模式）',
      'mode.unavailable': '（模式不可用：{value}）',
      'execution.manual': '手动执行',
      'execution.schedule': '定时执行（仅一次）',
      'execution.dependency': '依赖触发',
      'errorHandling.manual': '手动继续',
      'errorHandling.delay': '延迟后自动继续',
      'errorHandling.cron': '按 cron 定时自动继续',
      'blockReason.error': '执行出错',
      'blockReason.approval': '等待授权',
      'blockReason.question': '等待回答',
      'titlePlaceholder': '任务标题',
      'descriptionPlaceholder': '描述任务要做什么…',
      'descriptionHint': '支持 Ctrl+V 粘贴截图或添加文件（最多 4 个，单个不超过 20MB）',
      'workspacePlaceholder': '选择工作区…',
      'workspaceHint': '开始执行时会在这个工作区新建对话',
      'workspaceMissingOption': '（工作区已不存在）',
      'noWorkspaces': '还没有工作区，请先在 DSH 中创建工作区。',
      'modelDefault': '默认模型',
      'modelUnavailable': '当前模型不可用：{name}',
      'reasoningDefault': '默认',
      'reasoningDefaultWith': '默认（{name}）',
      'permissionDefault': '默认',
      'permissionDefaultWith': '默认（{name}）',
      'permissionReadOnly': '仅可查看',
      'permissionWorkspaceWrite': '工作区内修改',
      'permissionFullAccess': '完全权限',
      'unavailableValue': '不可用：{value}',
      'filesCount': '附件 {count}/{max}',
      'addFile': '添加文件',
      'removeFile': '移除附件',
      'start': '开始执行',
      'starting': '启动中…',
      'stop': '停止',
      'stopping': '停止中…',
      'confirm': '确认完成',
      'confirming': '确认中…',
      'openSession': '查看会话',
      'resume': '继续',
      'resuming': '继续中…',
      'loading': '加载中…',
      'emptyAll': '还没有任务，点击「新建任务」创建第一个任务。',
      'emptyFiltered': '没有符合条件的任务。',
      'dueChip': '截止 {date}',
      'fileChip': '附件 ×{count}',
      'toast.created': '任务已创建',
      'toast.updated': '任务已保存',
      'toast.deleted': '任务已删除',
      'toast.started': '任务已开始执行',
      'toast.stopped': '任务已停止',
      'toast.confirmed': '任务已完成',
      'toast.resumed': '任务已继续执行',
      'error.titleRequired': '请填写任务标题',
      'error.workspaceRequired': '请选择一个工作区',
      'error.saveFailed': '保存失败：{message}',
      'error.startFailed': '开始执行失败：{message}',
      'error.stopFailed': '停止失败：{message}',
      'error.confirmFailed': '确认失败：{message}',
      'error.resumeFailed': '继续失败：{message}',
      'error.deleteFailed': '删除失败：{message}',
      'error.loadFailed': '任务加载失败：{message}',
      'error.loadTaskFailed': '任务详情加载失败：{message}',
      'error.contextFailed': '工作区 / 模型 / 授权信息加载失败：{message}',
      'error.openSessionUnavailable': '无法打开会话：会话界面不可用',
      'error.tooManyFiles': '最多添加 {max} 个附件',
      'error.fileTooLarge': '附件过大（单个不超过 20MB）',
      'error.fileRead': '附件读取失败',
      'error.scheduleRequired': '请选择定时执行时间',
      'error.dependencyRequired': '请选择依赖的任务',
      'error.dependencyStatusRequired': '请选择触发状态',
      'error.cronRequired': '请填写 cron 表达式',
      'error.cronInvalid': 'cron 表达式无效：{message}',
      'execHint.schedule': '到达设定时间后自动开始一次；一旦触发不会重复。',
      'execHint.dependency': '当依赖任务进入所选状态后自动开始一次；一旦触发不会重复。',
      'execHint.errorManual': '任务出错进入阻塞后不会自动回复，需要你手动点「继续」。',
      'execHint.errorDelay': '任务出错进入阻塞后，等待指定秒数自动回复「继续」恢复执行；等待授权/回答时不会自动回复。',
      'execHint.errorCron': '任务出错进入阻塞后，在下一个 cron 时间点自动回复「继续」恢复执行；等待授权/回答时不会自动回复。',
      'cronNext': '下次自动继续：{time}',
      'edit.scopeError': '任务进行中或因出错阻塞：只能修改错误处理方式，其余字段保持不变。',
      'edit.scopeNone': '该任务当前状态不可编辑。',
      'dependencyPlaceholder': '选择依赖的任务…',
      'dependencyMissingOption': '（任务已不存在）',
      'dependencyChip': '依赖 {task} → {status}',
      'scheduleChip': '定时 {time}',
      'blockedChip': '{reason}',
      'blockedDetail': '{detail}',
      'view.list': '列表视图',
      'view.board': '看板视图',
      'settings': '设置',
      'settings.title': '默认设置',
      'settings.hint': '新建任务时会自动使用以下默认值。',
      'settings.model': '默认模型',
      'settings.modelNone': '不指定（跟随 DSH 当前默认）',
      'settings.mode': '默认模式',
      'settings.modeNone': '不指定（默认标准模式）',
      'settings.permission': '默认授权',
      'settings.permissionNone': '不指定（跟随 DSH 当前默认）',
      'settings.reasoning': '默认思考强度',
      'settings.reasoningNone': '不指定（跟随模型默认）',
      'settings.errorHandling': '默认错误处理方式',
      'settings.errorDelay': '默认自动回复延迟（秒）',
      'settings.errorCron': '默认 cron 表达式',
      'settings.view': '默认视图',
      'settings.view.list': '列表',
      'settings.view.board': '看板',
      'settings.autoCollect': '自动收录新会话',
      'settings.autoCollectHint': '开启后，DSH 主会话创建时会自动添加一条进行中的任务（不含子 Agent 会话）。',
      'settings.autoCollectOn': '已开启',
      'settings.autoCollectOff': '已关闭',
      'settings.saved': '设置已保存',
      'settings.saveFailed': '设置保存失败：{message}',
      'settings.loadFailed': '设置加载失败：{message}',
      'board.empty': '暂无任务',
      'import.action': '添加进行中会话',
      'import.title': '添加进行中会话',
      'import.hint': '勾选一个或多个运行中的会话，把它们作为任务加入待办列表。',
      'import.loading': '正在加载会话…',
      'import.empty': '没有可添加的进行中会话。',
      'import.workspace': '工作区：{workspace}',
      'import.statusRunning': '进行中',
      'import.statusApproval': '等待授权',
      'import.statusQuestion': '等待回答',
      'import.reason.already-imported': '已关联任务',
      'import.reason.workspace-not-found': '找不到工作区',
      'import.submit': '添加所选会话',
      'import.submitting': '添加中…',
      'import.selected': '已选 {count} 个',
      'import.loadFailed': '会话列表加载失败：{message}',
      'import.failed': '添加会话失败：{message}',
      'import.created': '已添加 {count} 个会话任务',
      'import.createdSkipped': '已添加 {count} 个会话任务，跳过 {skipped} 个',
      'import.noneCreated': '没有添加会话（跳过 {skipped} 个）',
    };

    const DICT_EN = {
      'panel': 'Tasks',
      'navLabel': 'Tasks',
      'newTask': 'New task',
      'editTask': 'Edit task',
      'edit': 'Edit',
      'close': 'Close',
      'refresh': 'Refresh',
      'save': 'Save',
      'saving': 'Saving…',
      'delete': 'Delete',
      'deleting': 'Deleting…',
      'deleteConfirm': 'Delete this task?',
      'cancel': 'Cancel',
      'searchPlaceholder': 'Search tasks…',
      'view.all': 'All tasks',
      'view.todo': 'To do',
      'view.doing': 'In progress',
      'view.blocked': 'Blocked',
      'view.awaiting': 'Awaiting confirmation',
      'view.done': 'Done',
      'view.today': 'Due today',
      'view.week': 'Due in 7 days',
      'view.overdue': 'Overdue',
      'view.nodue': 'No due date',
      'status.todo': 'To do',
      'status.doing': 'In progress',
      'status.blocked': 'Blocked',
      'status.awaiting': 'Awaiting confirmation',
      'status.done': 'Done',
      'priority.low': 'Low',
      'priority.normal': 'Normal',
      'priority.high': 'High',
      'priority.urgent': 'Urgent',
      'field.title': 'Title',
      'field.description': 'Description',
      'field.workspace': 'Workspace',
      'field.model': 'Model',
      'field.mode': 'Mode',
      'field.reasoning': 'Reasoning effort',
      'field.permission': 'Permissions',
      'field.due': 'Due date',
      'field.priority': 'Priority',
      'field.execution': 'Execution',
      'field.scheduledAt': 'Scheduled time',
      'field.dependencyTask': 'Dependency task',
      'field.dependencyStatus': 'Trigger status',
      'field.errorHandling': 'On error',
      'field.errorDelay': 'Auto-reply delay (seconds)',
      'field.errorCron': 'Cron expression (min hour dom month dow)',
      'preset.standard.name': 'Standard mode',
      'preset.standard.description': 'Work with code, files, and information. Suitable for most tasks, with search, editing, terminal commands, and other tools available as needed.',
      'preset.chat.name': 'Chat mode',
      'preset.chat.description': 'A conversation close to DeepSeek Chat on the web. It searches the web and reads links as needed, and does not read or change files or run commands.',
      'preset.ptc.name': 'PTC mode',
      'preset.ptc.description': 'Includes all Standard mode capabilities. Better suited to tasks that call tools in batches and then filter, organize, deduplicate, count, or summarize the results.',
      'preset.minimal.name': 'Minimal mode',
      'preset.minimal.description': 'The agent uses a terminal and image reading, with context compaction. Useful for testing and comparing its basic performance.',
      'preset.cordis.name': 'Creator mode',
      'preset.cordis.description': 'Customize DSH through conversation. Let the agent write plugins that add features or UI, or combine tools and prompts to create your own mode.',
      'mode.default': 'Unspecified (default: Standard mode)',
      'mode.unavailable': '(mode unavailable: {value})',
      'execution.manual': 'Manual',
      'execution.schedule': 'Schedule (once)',
      'execution.dependency': 'Dependency trigger',
      'errorHandling.manual': 'Continue manually',
      'errorHandling.delay': 'Auto-continue after a delay',
      'errorHandling.cron': 'Auto-continue on a cron schedule',
      'blockReason.error': 'Execution error',
      'blockReason.approval': 'Waiting for approval',
      'blockReason.question': 'Waiting for answer',
      'titlePlaceholder': 'Task title',
      'descriptionPlaceholder': 'What should the task do?',
      'descriptionHint': 'Paste screenshots with Ctrl+V or add files (up to 4 files, 20MB each)',
      'workspacePlaceholder': 'Select a workspace…',
      'workspaceHint': 'The conversation starts in this workspace.',
      'workspaceMissingOption': '(workspace no longer exists)',
      'noWorkspaces': 'No workspaces yet. Create one in DSH first.',
      'modelDefault': 'Default model',
      'modelUnavailable': 'Current model is unavailable: {name}',
      'reasoningDefault': 'Default',
      'reasoningDefaultWith': 'Default ({name})',
      'permissionDefault': 'Default',
      'permissionDefaultWith': 'Default ({name})',
      'permissionReadOnly': 'Read Only',
      'permissionWorkspaceWrite': 'Workspace Write',
      'permissionFullAccess': 'Full access',
      'unavailableValue': 'Unavailable: {value}',
      'filesCount': 'Attachments {count}/{max}',
      'addFile': 'Add file',
      'removeFile': 'Remove attachment',
      'start': 'Start',
      'starting': 'Starting…',
      'stop': 'Stop',
      'stopping': 'Stopping…',
      'confirm': 'Confirm done',
      'confirming': 'Confirming…',
      'openSession': 'Open session',
      'resume': 'Continue',
      'resuming': 'Continuing…',
      'loading': 'Loading…',
      'emptyAll': 'No tasks yet. Click “New task” to create the first one.',
      'emptyFiltered': 'No tasks match the current filter.',
      'dueChip': 'Due {date}',
      'fileChip': 'Attachments ×{count}',
      'toast.created': 'Task created',
      'toast.updated': 'Task saved',
      'toast.deleted': 'Task deleted',
      'toast.started': 'Task started',
      'toast.stopped': 'Task stopped',
      'toast.confirmed': 'Task marked done',
      'toast.resumed': 'Task resumed',
      'error.titleRequired': 'Enter a task title',
      'error.workspaceRequired': 'Select a workspace',
      'error.saveFailed': 'Save failed: {message}',
      'error.startFailed': 'Could not start the task: {message}',
      'error.stopFailed': 'Could not stop the task: {message}',
      'error.confirmFailed': 'Could not confirm the task: {message}',
      'error.resumeFailed': 'Could not continue the task: {message}',
      'error.deleteFailed': 'Could not delete the task: {message}',
      'error.loadFailed': 'Could not load tasks: {message}',
      'error.loadTaskFailed': 'Could not load the task: {message}',
      'error.contextFailed': 'Could not load workspaces, models or permissions: {message}',
      'error.openSessionUnavailable': 'Cannot open the conversation: the session view is unavailable',
      'error.tooManyFiles': 'You can add up to {max} files',
      'error.fileTooLarge': 'File too large (20MB maximum each)',
      'error.fileRead': 'Could not read the file',
      'error.scheduleRequired': 'Choose a scheduled time',
      'error.dependencyRequired': 'Choose a dependency task',
      'error.dependencyStatusRequired': 'Choose a trigger status',
      'error.cronRequired': 'Enter a cron expression',
      'error.cronInvalid': 'Invalid cron expression: {message}',
      'execHint.schedule': 'Starts once at the scheduled time; it will not repeat.',
      'execHint.dependency': 'Starts once when the dependency task enters the selected status; it will not repeat.',
      'execHint.errorManual': 'When a run errors and blocks, nothing is auto-replied — continue the task yourself.',
      'execHint.errorDelay': 'When a run errors and blocks, reply “继续” automatically after the delay; waiting for approval or an answer is never auto-replied.',
      'execHint.errorCron': 'When a run errors and blocks, reply “继续” automatically at the next cron time; waiting for approval or an answer is never auto-replied.',
      'cronNext': 'Next auto-continue: {time}',
      'edit.scopeError': 'The task is running or blocked by an error: only the error handling can be changed, every other field stays as it is.',
      'edit.scopeNone': 'This task cannot be edited in its current status.',
      'dependencyPlaceholder': 'Select a dependency task…',
      'dependencyMissingOption': '(task no longer exists)',
      'dependencyChip': 'Depends on {task} → {status}',
      'scheduleChip': 'Scheduled {time}',
      'blockedChip': '{reason}',
      'blockedDetail': '{detail}',
      'view.list': 'List view',
      'view.board': 'Board view',
      'settings': 'Settings',
      'settings.title': 'Default settings',
      'settings.hint': 'New tasks use these defaults.',
      'settings.model': 'Default model',
      'settings.modelNone': 'None (follow the current DSH default)',
      'settings.mode': 'Default mode',
      'settings.modeNone': 'Unspecified (default: Standard mode)',
      'settings.permission': 'Default permission',
      'settings.permissionNone': 'None (follow the current DSH default)',
      'settings.reasoning': 'Default reasoning effort',
      'settings.reasoningNone': 'None (follow the model default)',
      'settings.errorHandling': 'Default error handling',
      'settings.errorDelay': 'Default auto-reply delay (seconds)',
      'settings.errorCron': 'Default cron expression',
      'settings.view': 'Default view',
      'settings.view.list': 'List',
      'settings.view.board': 'Board',
      'settings.autoCollect': 'Auto-collect new conversations',
      'settings.autoCollectHint': 'When on, creating a main DSH conversation automatically adds a task in progress (subagent conversations are excluded).',
      'settings.autoCollectOn': 'On',
      'settings.autoCollectOff': 'Off',
      'settings.saved': 'Settings saved',
      'settings.saveFailed': 'Could not save settings: {message}',
      'settings.loadFailed': 'Could not load settings: {message}',
      'board.empty': 'No tasks',
      'import.action': 'Add running conversation',
      'import.title': 'Add running conversation',
      'import.hint': 'Select one or more running conversations to add them to your task list.',
      'import.loading': 'Loading conversations…',
      'import.empty': 'No running conversations to add.',
      'import.workspace': 'Workspace: {workspace}',
      'import.statusRunning': 'In progress',
      'import.statusApproval': 'Waiting for approval',
      'import.statusQuestion': 'Waiting for answer',
      'import.reason.already-imported': 'Already linked to a task',
      'import.reason.workspace-not-found': 'Workspace not found',
      'import.submit': 'Add selected',
      'import.submitting': 'Adding…',
      'import.selected': '{count} selected',
      'import.loadFailed': 'Could not load conversations: {message}',
      'import.failed': 'Could not add conversations: {message}',
      'import.created': 'Added {count} conversation tasks',
      'import.createdSkipped': 'Added {count} conversation tasks; skipped {skipped}',
      'import.noneCreated': 'No conversations added ({skipped} skipped)',
    };

    /* ----------------------------------------------------------------- css */

    const CSS = `
.dt-root{color-scheme:light;display:flex;height:100%;min-height:0;position:relative;container-type:inline-size;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1d1e22);font-size:13px}
body[data-ds-dark-theme] .dt-root{color-scheme:dark}
.dt-side{width:200px;flex:0 0 200px;min-width:150px;border-right:1px solid var(--dsw-alias-border-l2,#e8e9ee);padding:12px 8px;display:flex;flex-direction:column;gap:2px;overflow:auto}
.dt-side-section{display:flex;flex-direction:column;gap:2px}
.dt-side-divider{height:1px;flex:0 0 1px;background:var(--dsw-alias-border-l2,#e8e9ee);margin:12px 4px 10px}
.dt-nav{display:flex;align-items:center;gap:8px;padding:7px 9px;border:0;border-radius:8px;cursor:pointer;user-select:none;background:transparent;color:inherit;font:inherit;text-align:left;width:100%}
.dt-nav:hover{background:var(--dsw-alias-interactive-bg-hover,#f2f3f7)}
.dt-nav.on{background:var(--dsw-alias-interactive-bg-active,#e8eaf1);font-weight:600}
.dt-nav-dot{width:8px;height:8px;border-radius:50%;flex:0 0 8px;background:var(--dsw-alias-label-quaternary,#c3c7d4)}
.dt-nav-dot.all{background:var(--dsw-alias-brand-primary,#2f6bff)}
.dt-nav-dot.doing{background:var(--dsw-alias-state-business-primary,#2f6bff)}
.dt-nav-dot.blocked{background:var(--dsw-alias-state-error-primary,#d9382b)}
.dt-nav-dot.awaiting{background:var(--dsw-alias-state-warn-primary,#e8933a)}
.dt-nav-dot.done{background:var(--dsw-alias-state-success-primary,#1f8a4c)}
.dt-nav-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dt-nav-count{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary,#8b8fa3)}
.dt-main{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
.dt-bar{display:flex;align-items:center;gap:8px;row-gap:8px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ee)}
.dt-title{font-size:15px;font-weight:650;margin:0 auto 0 0;white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dt-search{flex:0 1 220px;min-width:120px;border:1px solid var(--dsw-alias-border-l2,#e0e2ea);background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;border-radius:8px;padding:6px 10px;font:inherit;font-size:12px;outline:none}
.dt-search:focus{border-color:var(--dsw-alias-brand-primary,#2f6bff)}
.dt-tabs{display:flex;align-items:center;gap:2px;padding:2px;border-radius:9px;background:var(--dsw-alias-interactive-bg-hover,#f2f3f7)}
.dt-tab{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#555);font:inherit;font-size:12px;padding:5px 10px;border-radius:7px;cursor:pointer;white-space:nowrap}
.dt-tab:hover{color:var(--dsw-alias-label-primary,#1d1e22)}
.dt-tab.on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1d1e22);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.dt-btn{border:1px solid var(--dsw-alias-border-l2,#e0e2ea);background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;border-radius:8px;padding:6px 11px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;line-height:1.2}
.dt-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f2f3f7)}
.dt-btn:disabled{opacity:.55;cursor:default}
.dt-btn.pri{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#2f6bff));border-color:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#2f6bff));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dt-btn.pri:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary,#2f6bff))}
.dt-btn.ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-tertiary,#8b8fa3)}
.dt-btn.ghost:hover:not(:disabled){color:var(--dsw-alias-label-primary,#1d1e22)}
.dt-btn.danger{color:var(--dsw-alias-state-error-primary,#d9382b);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d9382b) 32%,transparent)}
.dt-btn.danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,#fdecea)}
.dt-banner{display:flex;align-items:flex-start;gap:8px;margin:10px 16px 0;padding:8px 10px;border-radius:8px;font-size:12px;line-height:1.5}
.dt-banner.error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d9382b) 10%,transparent);color:var(--dsw-alias-state-error-primary,#d9382b)}
.dt-banner.info{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f6bff) 10%,transparent);color:var(--dsw-alias-brand-primary,#2f6bff)}
.dt-banner.ok{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1f8a4c) 12%,transparent);color:var(--dsw-alias-state-success-primary,#1f8a4c)}
.dt-banner-x{margin-left:auto;border:0;background:transparent;color:inherit;cursor:pointer;font-size:14px;line-height:1;padding:0 2px}
.dt-list{flex:1;min-height:0;overflow:auto;padding:10px 16px 16px;display:flex;flex-direction:column;gap:8px}
.dt-empty{padding:36px 16px;text-align:center;color:var(--dsw-alias-label-tertiary,#8b8fa3);font-size:13px}
.dt-row{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,#e8e9ee);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff)}
.dt-row:hover{border-color:var(--dsw-alias-border-l3,#c3c7d4)}
.dt-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;cursor:pointer;border-radius:6px;outline:none}
.dt-row-main:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-brand-primary,#2f6bff)}
.dt-row-top{display:flex;align-items:center;gap:8px;min-width:0}
.dt-row-title{font-weight:600;font-size:13px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dt-row-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dt-chip{font-size:11px;color:var(--dsw-alias-label-secondary,#666);background:var(--dsw-alias-interactive-bg-hover,#f2f3f7);border-radius:6px;padding:2px 7px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dt-chip-overdue{color:var(--dsw-alias-state-error-primary,#d9382b);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d9382b) 10%,transparent)}
.dt-chip-block{color:var(--dsw-alias-state-error-primary,#d9382b);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d9382b) 10%,transparent)}
.dt-row-error{font-size:11px;color:var(--dsw-alias-state-error-primary,#d9382b);line-height:1.45;word-break:break-word}
.dt-row-note{font-size:11px;color:var(--dsw-alias-label-secondary,#666);line-height:1.45;word-break:break-word}
.dt-row-actions{display:flex;align-items:center;gap:6px;flex:0 0 auto;padding-top:1px;flex-wrap:wrap;justify-content:flex-end}
.dt-pill{display:inline-flex;align-items:center;font-size:11px;border-radius:999px;padding:1px 8px;white-space:nowrap;flex:0 0 auto;font-weight:500}
.dt-pill-todo{background:var(--dsw-alias-interactive-bg-active,#e8eaf1);color:var(--dsw-alias-label-secondary,#555)}
.dt-pill-doing{background:var(--dsw-alias-state-business-tertiary,#e8f0ff);color:var(--dsw-alias-state-business-primary,#2f6bff)}
.dt-pill-blocked{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d9382b) 10%,transparent);color:var(--dsw-alias-state-error-primary,#d9382b)}
.dt-pill-awaiting{background:var(--dsw-alias-state-warn-tertiary,#fdf1df);color:var(--dsw-alias-state-warn-label,#b06f1f)}
.dt-pill-done{background:var(--dsw-alias-state-success-tertiary,#e4f6ec);color:var(--dsw-alias-state-success-primary,#1f8a4c)}
.dt-drawer{width:390px;flex:0 0 390px;min-width:0;display:flex;flex-direction:column;border-left:1px solid var(--dsw-alias-border-l2,#e8e9ee);background:var(--dsw-alias-bg-layer-1,#fff)}
.dt-drawer-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ee)}
.dt-drawer-title{margin:0 auto 0 0;font-size:14px;font-weight:650}
.dt-drawer-body{flex:1;min-height:0;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:12px}
.dt-drawer-body .dt-banner{margin:0}
.dt-drawer-foot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid var(--dsw-alias-border-l2,#e8e9ee);flex-wrap:wrap}
.dt-foot-spacer{flex:1}
.dt-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.dt-field-label{font-size:12px;color:var(--dsw-alias-label-secondary,#555);font-weight:500}
.dt-field-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b8fa3);line-height:1.45;word-break:break-all}
.dt-switch{position:relative;display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:12px;color:inherit;user-select:none}
.dt-switch input{position:absolute;opacity:0;width:0;height:0;pointer-events:none}
.dt-switch-track{position:relative;width:34px;height:20px;border-radius:10px;background:var(--dsw-alias-border-l2,#d5d8e0);transition:background .15s;flex:0 0 34px}
.dt-switch-track::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .15s}
.dt-switch input:checked+.dt-switch-track{background:var(--dsw-alias-brand-primary,#2f6bff)}
.dt-switch input:checked+.dt-switch-track::after{transform:translateX(14px)}
.dt-switch input:focus-visible+.dt-switch-track{outline:2px solid var(--dsw-alias-brand-primary,#2f6bff);outline-offset:2px}
.dt-switch input:disabled+.dt-switch-track{opacity:.6}
.dt-switch input:disabled~.dt-switch-text{opacity:.6}
.dt-field-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;align-items:start}
.dt-input,.dt-select,.dt-textarea{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,#e0e2ea);background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;border-radius:8px;padding:7px 9px;font:inherit;font-size:12px;outline:none}
.dt-input:focus,.dt-select:focus,.dt-textarea:focus{border-color:var(--dsw-alias-brand-primary,#2f6bff)}
.dt-textarea{resize:vertical;min-height:120px;line-height:1.55}
.dt-inline{display:flex;align-items:center;gap:8px}
.dt-inline .dt-select,.dt-inline .dt-input{flex:1;min-width:0}
.dt-images{display:flex;flex-direction:column;gap:6px;margin-top:2px}
.dt-images-head{display:flex;align-items:center;gap:8px}
.dt-images-label{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b8fa3);margin-right:auto}
.dt-thumbs{display:flex;flex-wrap:wrap;gap:8px}
.dt-thumb-wrap{position:relative;width:64px;height:64px;border-radius:8px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,#e8e9ee);background:var(--dsw-alias-interactive-bg-hover,#f2f3f7);flex:0 0 auto}
.dt-thumb{width:100%;height:100%;object-fit:cover;display:block}
.dt-thumb-x{position:absolute;top:2px;right:2px;width:18px;height:18px;border:0;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;font-size:12px;line-height:18px;padding:0;cursor:pointer}
.dt-file-entries{display:flex;flex-direction:column;gap:4px}
.dt-file-entry{display:flex;align-items:center;gap:6px;font-size:11px;color:inherit;background:var(--dsw-alias-interactive-bg-hover,#f2f3f7);border-radius:6px;padding:4px 6px}
.dt-file-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dt-file-x{border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8b8fa3);cursor:pointer;font-size:14px;line-height:1;padding:0 2px}
.dt-confirm{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-state-error-primary,#d9382b)}
.dt-icon-wrap{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px}
.dt-views{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:9px;background:var(--dsw-alias-interactive-bg-hover,#f2f3f7);flex:0 0 auto}
.dt-view{width:27px;height:22px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-tertiary,#8b8fa3);cursor:pointer;padding:0}
.dt-view:hover{color:var(--dsw-alias-label-primary,#1d1e22)}
.dt-view.on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1d1e22);box-shadow:0 1px 2px rgba(0,0,0,.1)}
.dt-board{flex:1;min-height:0;overflow:auto;padding:12px 16px 16px;display:flex;align-items:flex-start;gap:10px}
.dt-kcol{flex:1 1 0;min-width:180px;background:var(--dsw-alias-interactive-bg-hover,#f2f3f7);border:2px solid transparent;border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:8px;align-self:stretch}
.dt-kcol.on{border-color:var(--dsw-alias-brand-primary,#2f6bff)}
.dt-khead{display:flex;align-items:center;gap:6px;padding:2px 4px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#555)}
.dt-kcount{margin-left:auto;font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary,#8b8fa3)}
.dt-kdot{width:7px;height:7px;border-radius:50%;flex:0 0 7px;background:var(--dsw-alias-label-quaternary,#c3c7d4)}
.dt-kdot.todo{background:var(--dsw-alias-label-quaternary,#c3c7d4)}
.dt-kdot.doing{background:var(--dsw-alias-state-business-primary,#2f6bff)}
.dt-kdot.blocked{background:var(--dsw-alias-state-error-primary,#d9382b)}
.dt-kdot.awaiting{background:var(--dsw-alias-state-warn-primary,#e8933a)}
.dt-kdot.done{background:var(--dsw-alias-state-success-primary,#1f8a4c)}
.dt-kbody{display:flex;flex-direction:column;gap:8px;flex:1;min-height:0}
.dt-kempty{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b8fa3);padding:4px 6px;text-align:center}
.dt-card{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,#e8e9ee);border-radius:9px;padding:8px 9px;display:flex;flex-direction:column;gap:6px;cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,.05);outline:none}
.dt-card:hover{border-color:var(--dsw-alias-border-l3,#c3c7d4)}
.dt-card:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-brand-primary,#2f6bff)}
.dt-card-title{font-size:13px;font-weight:600;line-height:1.45;word-break:break-word}
.dt-card-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dt-card-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.dt-card-actions .dt-btn{padding:4px 8px;font-size:11px}
.dt-modal-mask{position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(12,14,20,.3)}
.dt-modal{width:min(440px,100%);max-height:100%;overflow:auto;background:var(--dsw-alias-bg-layer-1,#fff);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.28);display:flex;flex-direction:column}
.dt-modal-head{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ee)}
.dt-modal-title{margin:0 auto 0 0;font-size:14px;font-weight:650}
.dt-modal-body{padding:14px 16px;display:flex;flex-direction:column;gap:12px}
.dt-modal-foot{display:flex;align-items:center;gap:8px;padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l2,#e8e9ee)}
.dt-modal .dt-banner{margin:0}
.dt-modal.dt-import-modal{width:min(520px,100%)}
.dt-import-list{display:flex;flex-direction:column;gap:6px;max-height:320px;overflow:auto}
.dt-import-row{display:flex;align-items:flex-start;gap:8px;border:1px solid var(--dsw-alias-border-l2,#e8e9ee);border-radius:8px;padding:8px 9px;cursor:pointer}
.dt-import-row:hover:not(.disabled){border-color:var(--dsw-alias-border-l3,#c3c7d4)}
.dt-import-row.disabled{opacity:.6;cursor:default}
.dt-import-row input{margin:2px 0 0;flex:0 0 auto}
.dt-import-main{display:flex;flex-direction:column;gap:3px;min-width:0}
.dt-import-title{font-size:13px;font-weight:600;word-break:break-word}
.dt-import-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b8fa3);word-break:break-word}
.dt-import-reason{font-size:11px;color:var(--dsw-alias-state-error-primary,#d9382b)}
.dt-import-empty{font-size:12px;color:var(--dsw-alias-label-tertiary,#8b8fa3);padding:8px 0}
@container (max-width: 820px){
  .dt-side{display:none}
  .dt-drawer{position:absolute;top:0;right:0;bottom:0;width:min(420px,100%);box-shadow:-8px 0 24px rgba(0,0,0,.12);z-index:5}
}
`;

    /* -------------------------------------------------------------- helpers */

    function ensureStyle() {
      const existing = document.getElementById(STYLE_ID);
      if (existing) {
        if (existing.textContent !== CSS) existing.textContent = CSS;
        return;
      }
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }

    function fmt(template, params) {
      if (!params) return String(template);
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (key in params ? String(params[key]) : match));
    }

    function createTranslator(ctx) {
      const dicts = { en: DICT_EN, zh: DICT_ZH };
      let bound = null;
      try {
        if (ctx.locale?.register) {
          const register = () => {
            try {
              const dispose = ctx.locale.register(NS, dicts);
              return typeof dispose === 'function' ? dispose : undefined;
            } catch {
              return undefined;
            }
          };
          if (typeof ctx.effect === 'function') ctx.effect(register);
          else register();
        }
        bound = ctx.locale?.bind?.(NS) ?? null;
      } catch {
        bound = null;
      }
      return (key, params) => {
        try {
          const value = bound?.(key, params);
          if (typeof value === 'string' && value !== key && value !== '') return value;
        } catch {
          /* fall through to the built-in dictionary */
        }
        return fmt(DICT_ZH[key] ?? key, params);
      };
    }

    function createClient(connection) {
      return async function rpc(method, payload) {
        const result = await connection.rpc.call('/api', ENDPOINT, { method, payload: payload ?? {} });
        if (!result || result.ok !== true) {
          const error = new Error(result?.error?.message ?? '任务接口调用失败');
          error.code = result?.error?.code;
          throw error;
        }
        return result.value;
      };
    }

    function normalizePresetRows(list) {
      const rows = Array.isArray(list) ? list : Array.isArray(list?.presets) ? list.presets : null;
      if (!rows) return null;
      return rows
        .filter((preset) => preset && typeof preset.id === 'string' && preset.id && preset.broken === undefined)
        .map((preset) => ({
          id: preset.id,
          ...(typeof preset.name === 'string' && preset.name ? { name: preset.name } : {}),
          ...(typeof preset.description === 'string' && preset.description ? { description: preset.description } : {}),
        }));
    }

    async function fetchAgentPresets(connection, rpc) {
      // The Host's agent-preset service is projected to Clients through the
      // Remote gateway, not through this plugin's own RPC endpoint. Prefer the
      // same typed path DSH's built-in preset UI uses; keep the context.get
      // roster only as a fallback for Hosts that expose it directly.
      if (connection?.rpc?.call) {
        try {
          const result = await connection.rpc.call('/api', 'agentPresets/list', { args: {} });
          if (result?.ok === true) {
            const presets = normalizePresetRows(result.value);
            if (presets) return presets;
          }
        } catch {
          // Fall back to the roster carried by context.get.
        }
      }
      try {
        const value = await rpc('context.get');
        return normalizePresetRows(value?.presets) ?? [];
      } catch {
        return [];
      }
    }

    function pad2(value) {
      return String(value).padStart(2, '0');
    }

    function dateStr(date) {
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    }

    function todayStr() {
      return dateStr(new Date());
    }

    function addDaysStr(base, days) {
      const date = new Date(`${base}T00:00:00`);
      date.setDate(date.getDate() + days);
      return dateStr(date);
    }

    function isoToLocalInput(iso) {
      if (!iso) return '';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '';
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    }

    function localInputToIso(value) {
      if (!value) return null;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }

    function formatDateTime(iso) {
      const local = isoToLocalInput(iso);
      return local ? local.replace('T', ' ') : String(iso ?? '');
    }

    function encodeModel(model) {
      return model && model.provider && model.model ? JSON.stringify([model.provider, model.model]) : '';
    }

    function decodeModelKey(key) {
      if (!key) return null;
      try {
        const parts = JSON.parse(key);
        if (Array.isArray(parts) && typeof parts[0] === 'string' && typeof parts[1] === 'string') {
          return { provider: parts[0], model: parts[1] };
        }
      } catch {
        /* not an encoded model key */
      }
      return null;
    }

    function findModel(groups, provider, modelId) {
      for (const group of groups ?? []) {
        if (group.id !== provider) continue;
        for (const model of group.models ?? []) {
          if (model.id === modelId) return { group, model };
        }
      }
      return null;
    }

    function modelLabel(model) {
      return `${model.provider}/${model.model}`;
    }

    const BUILTIN_PERMISSION_LABELS = new Map([
      ['read-only', { key: 'permissionReadOnly', en: 'Read Only' }],
      ['workspace-write', { key: 'permissionWorkspaceWrite', en: 'Workspace Write' }],
      ['danger-full-access', { key: 'permissionFullAccess', en: 'Full access' }],
    ]);

    function permissionLabel(value, name, t) {
      const builtin = BUILTIN_PERMISSION_LABELS.get(value);
      if (builtin && (name === value || name === builtin.en)) {
        return t?.(builtin.key) ?? builtin.en;
      }
      return name || value;
    }

    function permissionName(context, value, t) {
      const option = (context?.permissions?.options ?? []).find((item) => item.value === value);
      return permissionLabel(value, option?.name ?? value, t);
    }

    const BUILT_IN_PRESET_IDS = new Set(['standard', 'chat', 'ptc', 'minimal', 'cordis']);

    function presetText(preset, t) {
      if (preset && preset.name === undefined && BUILT_IN_PRESET_IDS.has(preset.id)) {
        return {
          name: t(`preset.${preset.id}.name`),
          description: t(`preset.${preset.id}.description`),
        };
      }
      return { name: preset?.name ?? preset?.id ?? '', description: preset?.description ?? '' };
    }

    function workspaceOf(context, id) {
      return (context?.workspaces ?? []).find((item) => item.id === id) ?? null;
    }

    function matchesView(task, view, today) {
      switch (view) {
        case 'all': return true;
        case 'todo':
        case 'doing':
        case 'blocked':
        case 'awaiting':
        case 'done': return task.status === view;
        case 'today': return task.status !== 'done' && task.due === today;
        case 'week': return task.status !== 'done' && Boolean(task.due) && task.due > today && task.due <= addDaysStr(today, 6);
        case 'overdue': return task.status !== 'done' && Boolean(task.due) && task.due < today;
        case 'nodue': return task.status !== 'done' && !task.due;
        default: return true;
      }
    }

    function matchesSearch(task, query) {
      const keyword = query.trim().toLowerCase();
      if (!keyword) return true;
      return String(task.title ?? '').toLowerCase().includes(keyword)
        || String(task.description ?? '').toLowerCase().includes(keyword);
    }

    /**
     * Which fields a task still accepts in its current status.
     * `all` — everything editable; `error` — only the error handling fields;
     * `none` — nothing editable.
     */
    function editScopeOf(status) {
      if (status === 'todo') return 'all';
      if (status === 'doing' || status === 'blocked') return 'error';
      return 'none';
    }

    /** Render a cron fire time in the browser's local time. */
    function formatLocalTime(iso) {
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return String(iso ?? '');
      const date = new Date(ms);
      const pad = (value) => String(value).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    function imageSrc(image) {
      return typeof image.data === 'string' && image.data.startsWith('data:')
        ? image.data
        : `data:${image.mediaType};base64,${image.data ?? ''}`;
    }

    function readAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error('read failed'));
        reader.readAsDataURL(file);
      });
    }

    function emptySettings() {
      return {
        defaultModel: null,
        defaultReasoningEffort: '',
        defaultAgentPreset: '',
        defaultPermissionPreset: '',
        defaultErrorHandling: 'manual',
        defaultErrorDelaySec: 60,
        defaultErrorCron: '',
        defaultView: 'list',
        autoCollect: false,
      };
    }

    function readStoredView() {
      try {
        const value = window.localStorage?.getItem(VIEW_STORAGE_KEY);
        return VIEW_MODES.includes(value) ? value : null;
      } catch {
        return null;
      }
    }

    function writeStoredView(mode) {
      try {
        window.localStorage?.setItem(VIEW_STORAGE_KEY, mode);
      } catch {
        /* storage unavailable — the host setting still persists the choice */
      }
    }

    function viewIcon(kind) {
      const common = {
        width: 15,
        height: 15,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      };
      if (kind === 'list') {
        return h('svg', common,
          h('path', { d: 'M9 6h11M9 12h11M9 18h11' }),
          h('path', { d: 'M4 6h.01M4 12h.01M4 18h.01' }));
      }
      return h('svg', common,
        h('rect', { x: 3, y: 4, width: 4.5, height: 16, rx: 1 }),
        h('rect', { x: 9.75, y: 4, width: 4.5, height: 11, rx: 1 }),
        h('rect', { x: 16.5, y: 4, width: 4.5, height: 7.5, rx: 1 }));
    }

    function gearIcon() {
      return h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 12, cy: 12, r: 3 }),
        h('path', {
          d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
        }));
    }

    /* ------------------------------------------------------------ components */

    function StatusPill({ t, status }) {
      return h('span', { className: `dt-pill dt-pill-${status}` }, t(`status.${status}`));
    }

    function SideNavItem({ active, label, count, dot, onClick }) {
      return h('button', {
        type: 'button',
        className: `dt-nav${active ? ' on' : ''}`,
        onClick,
        'aria-current': active ? 'true' : undefined,
      },
        h('span', { className: `dt-nav-dot ${dot ?? ''}`, 'aria-hidden': 'true' }),
        h('span', { className: 'dt-nav-label' }, label),
        h('span', { className: 'dt-nav-count' }, String(count)));
    }

    function Field({ label, hint, children }) {
      return h('label', { className: 'dt-field' },
        h('span', { className: 'dt-field-label' }, label),
        children,
        hint ? h('span', { className: 'dt-field-hint' }, hint) : null);
    }

    function taskChips(task, tasks, t, context, today) {
      const workspace = workspaceOf(context, task.workspaceId);
      const overdue = Boolean(task.due) && task.status !== 'done' && task.due < today;
      const modelInfo = task.model ? findModel(context?.models?.groups, task.model.provider, task.model.model) : null;
      const chips = [];
      chips.push(h('span', {
        key: 'ws',
        className: 'dt-chip',
        title: workspace?.path ?? task.workspaceId,
      }, workspace ? (workspace.title || workspace.path) : task.workspaceId));
      if (task.model) {
        chips.push(h('span', {
          key: 'model',
          className: 'dt-chip',
          title: modelLabel(task.model) + (task.model.reasoningEffort ? ` (${task.model.reasoningEffort})` : ''),
        }, modelInfo?.model?.name ?? modelLabel(task.model)));
      }
      if (task.agentPreset) {
        const preset = (context?.presets ?? []).find((item) => item.id === task.agentPreset);
        const text = preset ? presetText(preset, t) : { name: task.agentPreset, description: '' };
        chips.push(h('span', {
          key: 'mode',
          className: 'dt-chip',
          title: text.description || text.name,
        }, text.name));
      }
      if (task.permissionPreset) {
        chips.push(h('span', { key: 'perm', className: 'dt-chip' }, permissionName(context, task.permissionPreset, t)));
      }
      if (task.executionMode === 'schedule') {
        chips.push(h('span', { key: 'exec', className: 'dt-chip', title: task.scheduledAt ?? '' },
          t('scheduleChip', { time: formatDateTime(task.scheduledAt) })));
      } else if (task.executionMode === 'dependency') {
        const dependency = (tasks ?? []).find((item) => item.id === task.dependencyTaskId);
        chips.push(h('span', { key: 'exec', className: 'dt-chip', title: task.dependencyTaskId ?? '' },
          t('dependencyChip', {
            task: dependency ? dependency.title : (task.dependencyTaskId ?? '').slice(0, 8),
            status: t(`view.${task.dependencyStatus ?? 'awaiting'}`),
          })));
      }
      if (task.status === 'blocked') {
        const reason = task.blockReason === 'approval' || task.blockReason === 'question' ? task.blockReason : 'error';
        chips.push(h('span', { key: 'block', className: 'dt-chip dt-chip-block' }, t(`blockReason.${reason}`)));
      }
      if (task.due) {
        chips.push(h('span', { key: 'due', className: `dt-chip${overdue ? ' dt-chip-overdue' : ''}` }, t('dueChip', { date: task.due })));
      }
      chips.push(h('span', { key: 'pri', className: 'dt-chip' }, t(`priority.${task.priority ?? 'normal'}`)));
      if (task.fileCount > 0) {
        chips.push(h('span', { key: 'file', className: 'dt-chip' }, t('fileChip', { count: task.fileCount })));
      }
      return chips;
    }

    function TaskRow({ task, tasks, t, context, action, onStart, onStop, onResume, onConfirm, onEdit, onOpenSession }) {
      const today = todayStr();
      const busy = action !== undefined;
      const chips = taskChips(task, tasks, t, context, today);

      return h('div', { className: 'dt-row' },
        h('div', {
          className: 'dt-row-main',
          role: 'button',
          tabIndex: 0,
          onClick: () => onEdit(task.id),
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onEdit(task.id);
            }
          },
        },
          h('div', { className: 'dt-row-top' },
            h(StatusPill, { t, status: task.status }),
            h('span', { className: 'dt-row-title', title: task.title }, task.title)),
          h('div', { className: 'dt-row-meta' }, chips),
          task.lastError ? h('div', { className: 'dt-row-error' }, task.lastError) : null,
          task.status === 'blocked' && task.blockReason !== 'error' && task.blockedDetail
            ? h('div', { className: 'dt-row-note' }, task.blockedDetail)
            : null),
        h('div', { className: 'dt-row-actions' },
          task.status === 'todo'
            ? h('button', { type: 'button', className: 'dt-btn pri', disabled: busy, onClick: () => onStart(task.id) }, action === 'start' ? t('starting') : t('start'))
            : null,
          task.status === 'doing'
            ? h('button', { type: 'button', className: 'dt-btn', disabled: busy, onClick: () => onStop(task.id) }, action === 'stop' ? t('stopping') : t('stop'))
            : null,
          task.status === 'blocked' && task.blockReason === 'error'
            ? h('button', { type: 'button', className: 'dt-btn pri', disabled: busy || !task.sessionId, onClick: () => onResume(task.id) }, action === 'resume' ? t('resuming') : t('resume'))
            : null,
          task.status === 'blocked'
            ? h('button', { type: 'button', className: 'dt-btn', disabled: busy, onClick: () => onStop(task.id) }, action === 'stop' ? t('stopping') : t('stop'))
            : null,
          task.status === 'awaiting'
            ? h('button', { type: 'button', className: 'dt-btn pri', disabled: busy, onClick: () => onConfirm(task.id) }, action === 'confirm' ? t('confirming') : t('confirm'))
            : null,
          h('button', {
            type: 'button',
            className: 'dt-btn',
            disabled: !task.sessionId,
            onClick: () => { if (task.sessionId) onOpenSession(task.sessionId); },
          }, t('openSession'))));
    }

    function TaskCard({ task, tasks, t, context, action, onStart, onStop, onResume, onConfirm, onEdit, onOpenSession }) {
      const today = todayStr();
      const busy = action !== undefined;
      const chips = taskChips(task, tasks, t, context, today);
      const stop = (event) => event.stopPropagation();

      const actions = [];
      if (task.status === 'todo') {
        actions.push(h('button', {
          type: 'button',
          className: 'dt-btn pri',
          disabled: busy,
          onClick: (event) => { stop(event); onStart(task.id); },
        }, action === 'start' ? t('starting') : t('start')));
      }
      if (task.status === 'doing') {
        actions.push(h('button', {
          type: 'button',
          className: 'dt-btn',
          disabled: busy,
          onClick: (event) => { stop(event); onStop(task.id); },
        }, action === 'stop' ? t('stopping') : t('stop')));
      }
      if (task.status === 'blocked' && task.blockReason === 'error') {
        actions.push(h('button', {
          type: 'button',
          className: 'dt-btn pri',
          disabled: busy || !task.sessionId,
          onClick: (event) => { stop(event); onResume(task.id); },
        }, action === 'resume' ? t('resuming') : t('resume')));
      }
      if (task.status === 'blocked') {
        actions.push(h('button', {
          type: 'button',
          className: 'dt-btn',
          disabled: busy,
          onClick: (event) => { stop(event); onStop(task.id); },
        }, action === 'stop' ? t('stopping') : t('stop')));
      }
      if (task.status === 'awaiting') {
        actions.push(h('button', {
          type: 'button',
          className: 'dt-btn pri',
          disabled: busy,
          onClick: (event) => { stop(event); onConfirm(task.id); },
        }, action === 'confirm' ? t('confirming') : t('confirm')));
      }
      actions.push(h('button', {
        type: 'button',
        className: 'dt-btn',
        disabled: !task.sessionId,
        onClick: (event) => { stop(event); if (task.sessionId) onOpenSession(task.sessionId); },
      }, t('openSession')));

      return h('article', {
        className: 'dt-card',
        role: 'button',
        tabIndex: 0,
        title: task.title,
        onClick: () => onEdit(task.id),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onEdit(task.id);
          }
        },
      },
        h('div', { className: 'dt-card-title' }, task.title),
        h('div', { className: 'dt-card-meta' }, chips),
        task.lastError ? h('div', { className: 'dt-row-error' }, task.lastError) : null,
        task.status === 'blocked' && task.blockReason !== 'error' && task.blockedDetail
          ? h('div', { className: 'dt-row-note' }, task.blockedDetail)
          : null,
        h('div', { className: 'dt-card-actions' }, actions));
    }

    function emptyForm(settings) {
      const defaults = settings ?? emptySettings();
      return {
        id: null,
        title: '',
        description: '',
        workspaceId: '',
        modelKey: encodeModel(defaults.defaultModel),
        reasoningEffort: defaults.defaultReasoningEffort ?? '',
        agentPreset: defaults.defaultAgentPreset ?? '',
        permissionPreset: defaults.defaultPermissionPreset ?? '',
        due: '',
        priority: 'normal',
        executionMode: 'manual',
        scheduledAtLocal: '',
        dependencyTaskId: '',
        dependencyStatus: 'awaiting',
        errorHandling: ERROR_HANDLING.includes(defaults.defaultErrorHandling) ? defaults.defaultErrorHandling : 'manual',
        errorDelaySec: String(defaults.defaultErrorDelaySec ?? 60),
        errorCron: defaults.defaultErrorCron ?? '',
        status: 'todo',
        files: [],
      };
    }

    function TaskDrawer({ mode, taskId, tasks, context, contextLoaded, contextLoading, contextError, settings, t, rpc, onClose, onSaved, onDeleted }) {
      const [form, setForm] = React.useState(() => emptyForm(settings));
      const [loaded, setLoaded] = React.useState(mode === 'create');
      const [loadError, setLoadError] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);
      const [fileError, setFileError] = React.useState(null);
      const [confirmDelete, setConfirmDelete] = React.useState(false);
      const [deleting, setDeleting] = React.useState(false);
      const [cronCheck, setCronCheck] = React.useState({ state: 'idle', message: '', nextIso: null });
      const formRef = React.useRef(form);
      formRef.current = form;
      const cronCheckRef = React.useRef(cronCheck);
      cronCheckRef.current = cronCheck;
      const titleRef = React.useRef(null);
      const fileInputRef = React.useRef(null);
      const aliveRef = React.useRef(true);
      const touchedRef = React.useRef(false);

      React.useEffect(() => {
        aliveRef.current = true;
        if (mode !== 'edit' || !taskId) return undefined;
        setLoaded(false);
        setLoadError(null);
        rpc('task.get', { id: taskId }).then((value) => {
          if (!aliveRef.current) return;
          const task = value.task;
          setForm({
            id: task.id,
            title: task.title ?? '',
            description: task.description ?? '',
            workspaceId: task.workspaceId ?? '',
            modelKey: encodeModel(task.model),
            reasoningEffort: task.model?.reasoningEffort ?? '',
            agentPreset: task.agentPreset ?? '',
            permissionPreset: task.permissionPreset ?? '',
            due: task.due ?? '',
            priority: task.priority ?? 'normal',
            executionMode: task.executionMode ?? 'manual',
            scheduledAtLocal: isoToLocalInput(task.scheduledAt),
            dependencyTaskId: task.dependencyTaskId ?? '',
            dependencyStatus: task.dependencyStatus ?? 'awaiting',
            errorHandling: task.errorHandling ?? 'manual',
            errorDelaySec: String(task.errorDelaySec ?? 60),
            errorCron: task.errorCron ?? '',
            status: task.status ?? 'todo',
            files: (task.files ?? []).map((file) => ({
              id: file.id,
              name: file.name,
              mediaType: file.mediaType,
              data: file.data,
            })),
          });
          setLoaded(true);
        }).catch((cause) => {
          if (!aliveRef.current) return;
          setLoadError(cause?.message ?? String(cause));
          setLoaded(true);
        });
        return () => { aliveRef.current = false; };
      }, [mode, taskId, rpc]);

      React.useEffect(() => {
        if (mode === 'create' && titleRef.current) titleRef.current.focus();
      }, [mode]);

      // The default settings may arrive after the drawer opened: apply them to a
      // fresh create form, but never overwrite what the user already typed.
      React.useEffect(() => {
        if (mode !== 'create' || touchedRef.current || !settings) return;
        setForm((current) => ({
          ...current,
          modelKey: encodeModel(settings.defaultModel),
          reasoningEffort: settings.defaultReasoningEffort ?? '',
          agentPreset: settings.defaultAgentPreset ?? '',
          permissionPreset: settings.defaultPermissionPreset ?? '',
          errorHandling: ERROR_HANDLING.includes(settings.defaultErrorHandling) ? settings.defaultErrorHandling : 'manual',
          errorDelaySec: String(settings.defaultErrorDelaySec ?? 60),
          errorCron: settings.defaultErrorCron ?? '',
        }));
      }, [mode, settings]);

      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy && !deleting) onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [busy, deleting, onClose]);

      const update = (patch) => {
        touchedRef.current = true;
        setForm((current) => ({ ...current, ...patch }));
      };

      // Validate the cron expression on the host so the browser and the
      // scheduler always agree on what "next fire" means.
      React.useEffect(() => {
        if (form.errorHandling !== 'cron') {
          setCronCheck({ state: 'idle', message: '', nextIso: null });
          return undefined;
        }
        const expression = String(form.errorCron ?? '').trim();
        if (!expression) {
          setCronCheck({ state: 'empty', message: '', nextIso: null });
          return undefined;
        }
        let alive = true;
        rpc('cron.inspect', { expression }).then((value) => {
          if (!alive) return;
          if (value?.ok) setCronCheck({ state: 'ok', message: '', nextIso: value.nextIso ?? null });
          else setCronCheck({ state: 'invalid', message: value?.message ?? '', nextIso: null });
        }).catch((cause) => {
          if (!alive) return;
          setCronCheck({ state: 'invalid', message: cause?.message ?? String(cause), nextIso: null });
        });
        return () => { alive = false; };
      }, [form.errorHandling, form.errorCron, rpc]);

      const addFiles = async (input) => {
        const files = Array.from(input ?? []);
        if (!files.length) return;
        const remaining = MAX_FILES - formRef.current.files.length;
        if (remaining <= 0) {
          setFileError(t('error.tooManyFiles', { max: MAX_FILES }));
          return;
        }
        setFileError(files.length > remaining ? t('error.tooManyFiles', { max: MAX_FILES }) : null);
        const added = [];
        for (const file of files.slice(0, remaining)) {
          if (file.size > MAX_FILE_BYTES) {
            setFileError(t('error.fileTooLarge'));
            continue;
          }
          try {
            const data = await readAsDataUrl(file);
            added.push({ id: null, name: file.name || 'file', mediaType: String(file.type || '').toLowerCase(), data });
          } catch {
            setFileError(t('error.fileRead'));
          }
        }
        if (added.length) {
          setForm((current) => ({ ...current, files: [...current.files, ...added].slice(0, MAX_FILES) }));
        }
      };

      const onPaste = (event) => {
        const clipboard = event.clipboardData;
        if (!clipboard) return;
        const files = [];
        for (const item of Array.from(clipboard.items ?? [])) {
          if (item.kind !== 'file' || !String(item.type || '').startsWith('image/')) continue;
          const file = item.getAsFile();
          if (file) files.push(file);
        }
        if (!files.length) return;
        event.preventDefault();
        void addFiles(files);
      };

      const removeFile = (index) => {
        setForm((current) => ({ ...current, files: current.files.filter((_, i) => i !== index) }));
      };

      const save = async () => {
        if (busy) return;
        const current = formRef.current;
        const scope = current.id ? editScopeOf(current.status) : 'all';
        if (scope === 'none') {
          setError(t('edit.scopeNone'));
          return;
        }
        const errorHandling = ERROR_HANDLING.includes(current.errorHandling) ? current.errorHandling : 'manual';
        const parsedDelay = Number.parseInt(current.errorDelaySec, 10);
        const errorDelaySec = Number.isFinite(parsedDelay)
          ? Math.min(86400, Math.max(1, parsedDelay))
          : 60;
        const errorCron = String(current.errorCron ?? '').trim();
        if (errorHandling === 'cron') {
          const check = cronCheckRef.current;
          if (check.state === 'empty') {
            setError(t('error.cronRequired'));
            return;
          }
          if (check.state === 'invalid') {
            setError(t('error.cronInvalid', { message: check.message }));
            return;
          }
          if (check.state !== 'ok') {
            setError(t('error.cronInvalid', { message: t('error.cronRequired') }));
            return;
          }
        }
        if (scope === 'error') {
          // Only the error handling may change; the host keeps every other
          // field at its current value.
          setBusy(true);
          setError(null);
          try {
            const result = await rpc('task.save', {
              task: { id: current.id, errorHandling, errorDelaySec, errorCron },
            });
            onSaved(result.task, 'updated');
          } catch (cause) {
            setError(t('error.saveFailed', { message: cause?.message ?? String(cause) }));
            setBusy(false);
          }
          return;
        }
        const title = current.title.trim();
        if (!title) {
          setError(t('error.titleRequired'));
          titleRef.current?.focus();
          return;
        }
        if (!current.workspaceId) {
          setError(t('error.workspaceRequired'));
          return;
        }
        const executionMode = EXEC_MODES.includes(current.executionMode) ? current.executionMode : 'manual';
        const scheduledAt = executionMode === 'schedule' ? localInputToIso(current.scheduledAtLocal) : null;
        if (executionMode === 'schedule' && !scheduledAt) {
          setError(t('error.scheduleRequired'));
          return;
        }
        if (executionMode === 'dependency' && !current.dependencyTaskId) {
          setError(t('error.dependencyRequired'));
          return;
        }
        if (executionMode === 'dependency' && !current.dependencyStatus) {
          setError(t('error.dependencyStatusRequired'));
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const model = decodeModelKey(current.modelKey);
          const task = {
            ...(current.id ? { id: current.id } : {}),
            title,
            description: current.description,
            workspaceId: current.workspaceId,
            model: model
              ? { ...model, ...(current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}) }
              : null,
            agentPreset: current.agentPreset || null,
            permissionPreset: current.permissionPreset || null,
            due: current.due || null,
            priority: current.priority,
            executionMode,
            scheduledAt,
            dependencyTaskId: executionMode === 'dependency' ? current.dependencyTaskId : null,
            dependencyStatus: executionMode === 'dependency' ? current.dependencyStatus : null,
            errorHandling,
            errorDelaySec,
            errorCron,
            files: current.files.map((file) => ({
              ...(file.id ? { id: file.id } : {}),
              name: file.name,
              mediaType: file.mediaType,
              data: file.data,
            })),
          };
          const result = await rpc('task.save', { task });
          onSaved(result.task, current.id ? 'updated' : 'created');
        } catch (cause) {
          setError(t('error.saveFailed', { message: cause?.message ?? String(cause) }));
          setBusy(false);
        }
      };

      const removeTask = async () => {
        if (deleting) return;
        const id = formRef.current.id;
        if (!id) return;
        setDeleting(true);
        setError(null);
        try {
          await rpc('task.delete', { id });
          onDeleted(id);
        } catch (cause) {
          setError(t('error.deleteFailed', { message: cause?.message ?? String(cause) }));
          setDeleting(false);
          setConfirmDelete(false);
        }
      };

      const workspaces = context?.workspaces ?? [];
      const groups = context?.models?.groups ?? [];
      const selectedModel = decodeModelKey(form.modelKey);
      const foundModel = selectedModel ? findModel(groups, selectedModel.provider, selectedModel.model) : null;
      const efforts = foundModel?.model?.reasoning?.efforts ?? [];
      const defaultEffort = foundModel?.model?.reasoning?.defaultEffort ?? '';
      const permissions = context?.permissions?.options ?? [];
      const defaultPermissionOption = permissions.find((option) => option.value === context?.permissions?.defaultPreset);
      const defaultPermission = defaultPermissionOption
        ? permissionLabel(defaultPermissionOption.value, defaultPermissionOption.name, t)
        : '';
      const selectedWorkspace = workspaces.find((item) => item.id === form.workspaceId) ?? null;
      const workspaceKnown = !form.workspaceId || Boolean(selectedWorkspace);
      const modelMissing = Boolean(selectedModel) && !foundModel;
      const permissionKnown = !form.permissionPreset || permissions.some((option) => option.value === form.permissionPreset);
      const presets = context?.presets ?? [];
      const selectedPreset = presets.find((item) => item.id === form.agentPreset) ?? null;
      const presetKnown = !form.agentPreset || Boolean(selectedPreset);
      const presetDescription = selectedPreset ? presetText(selectedPreset, t).description : '';
      const disabled = busy || deleting;
      // A running or blocked task only accepts the error handling fields; a
      // finished or awaiting-confirmation task accepts nothing at all.
      const scope = form.id ? editScopeOf(form.status) : 'all';
      const fieldDisabled = disabled || scope !== 'all';
      const errorHintKey = form.errorHandling === 'cron'
        ? 'execHint.errorCron'
        : (form.errorHandling === 'delay' ? 'execHint.errorDelay' : 'execHint.errorManual');
      const cronHint = form.errorHandling !== 'cron'
        ? undefined
        : (cronCheck.state === 'empty'
          ? t('error.cronRequired')
          : (cronCheck.state === 'invalid'
            ? t('error.cronInvalid', { message: cronCheck.message })
            : (cronCheck.state === 'ok' && cronCheck.nextIso
              ? t('cronNext', { time: formatLocalTime(cronCheck.nextIso) })
              : undefined)));

      const effortName = (id) => (efforts.find((effort) => effort.id === id)?.name ?? id);
      const dependencyCandidates = (tasks ?? []).filter((item) => item.id !== form.id);
      const dependencyKnown = !form.dependencyTaskId
        || dependencyCandidates.some((item) => item.id === form.dependencyTaskId);

      const imageArea = h('div', { className: 'dt-images' },
        h('div', { className: 'dt-images-head' },
          h('span', { className: 'dt-images-label' }, t('filesCount', { count: form.files.length, max: MAX_FILES })),
          h('button', {
            type: 'button',
            className: 'dt-btn',
            onClick: () => fileInputRef.current?.click(),
            disabled: fieldDisabled || form.files.length >= MAX_FILES,
          }, t('addFile')),
          h('input', {
            ref: fileInputRef,
            type: 'file',
            multiple: true,
            style: { display: 'none' },
            onChange: (event) => {
              void addFiles(event.target.files);
              event.target.value = '';
            },
          })),
        fileError ? h('div', { className: 'dt-banner error', role: 'alert' }, fileError) : null,
        form.files.length
          ? h('div', { className: 'dt-file-entries' },
            form.files.map((file, index) => {
              const isImage = IMAGE_TYPES.includes(file.mediaType);
              return h('div', { key: `${file.id ?? 'new'}-${index}`, className: 'dt-file-entry' },
                isImage
                  ? h('img', { className: 'dt-thumb', src: imageSrc(file), alt: file.name, title: file.name, style: { width: 28, height: 28, flex: '0 0 auto', borderRadius: 4 } })
                  : h('span', { className: 'dt-file-icon', title: file.mediaType }, '📎'),
                h('span', { className: 'dt-file-name', title: file.name }, file.name),
                h('button', {
                  type: 'button',
                  className: 'dt-file-x',
                  onClick: () => removeFile(index),
                  disabled: fieldDisabled,
                  'aria-label': t('removeFile'),
                  title: t('removeFile'),
                }, '×'));
            }))
          : null);

      const body = !loaded
        ? h('div', { className: 'dt-empty' }, t('loading'))
        : loadError
          ? h('div', { className: 'dt-banner error', role: 'alert' }, t('error.loadTaskFailed', { message: loadError }))
          : h(React.Fragment, null,
            contextError ? h('div', { className: 'dt-banner error', role: 'alert' }, t('error.contextFailed', { message: contextError })) : null,
            error ? h('div', { className: 'dt-banner error', role: 'alert' }, error) : null,
            scope === 'error' ? h('div', { className: 'dt-banner info' }, t('edit.scopeError')) : null,
            scope === 'none' ? h('div', { className: 'dt-banner error', role: 'alert' }, t('edit.scopeNone')) : null,
            h(Field, { label: t('field.title') },
              h('input', {
                ref: titleRef,
                className: 'dt-input',
                type: 'text',
                value: form.title,
                maxLength: 200,
                placeholder: t('titlePlaceholder'),
                disabled: fieldDisabled,
                onChange: (event) => update({ title: event.target.value }),
              })),
            h('div', { className: 'dt-field' },
              h('span', { className: 'dt-field-label' }, t('field.description')),
              h('textarea', {
                className: 'dt-textarea',
                rows: 7,
                value: form.description,
                placeholder: t('descriptionPlaceholder'),
                maxLength: 20000,
                disabled: fieldDisabled,
                onChange: (event) => update({ description: event.target.value }),
                onPaste,
                onKeyDown: (event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    void save();
                  }
                },
              }),
              h('span', { className: 'dt-field-hint' }, t('descriptionHint')),
              imageArea),
            h(Field, {
              label: t('field.workspace'),
              hint: !contextLoaded && contextLoading ? t('loading') : (workspaces.length ? t('workspaceHint') : (contextLoaded ? t('noWorkspaces') : '')),
            },
              h('select', {
                className: 'dt-select',
                value: form.workspaceId,
                disabled: fieldDisabled,
                onChange: (event) => update({ workspaceId: event.target.value }),
              },
                h('option', { value: '' }, t('workspacePlaceholder')),
                workspaces.map((workspace) => h('option', { key: workspace.id, value: workspace.id },
                  workspace.title || workspace.path)),
                !workspaceKnown ? h('option', { value: form.workspaceId }, t('workspaceMissingOption')) : null)),
            h(Field, { label: t('field.mode'), hint: presetDescription },
              h('select', {
                className: 'dt-select',
                value: form.agentPreset,
                disabled: fieldDisabled,
                onChange: (event) => update({ agentPreset: event.target.value }),
              },
                h('option', { value: '' }, t('mode.default')),
                presets.map((preset) => {
                  const text = presetText(preset, t);
                  return h('option', { key: preset.id, value: preset.id, title: text.description }, text.name);
                }),
                !presetKnown ? h('option', { value: form.agentPreset }, t('mode.unavailable', { value: form.agentPreset })) : null)),
            h('div', { className: 'dt-field-row' },
              h(Field, { label: t('field.model') },
                h('select', {
                  className: 'dt-select',
                  value: form.modelKey,
                  disabled: fieldDisabled,
                  onChange: (event) => update({ modelKey: event.target.value, reasoningEffort: '' }),
                },
                  h('option', { value: '' }, t('modelDefault')),
                  modelMissing ? h('option', { value: form.modelKey }, t('modelUnavailable', { name: modelLabel(selectedModel) })) : null,
                  groups.map((group) => h('optgroup', { key: group.id, label: group.name ?? group.id },
                    (group.models ?? []).map((model) => h('option', {
                      key: model.id,
                      value: encodeModel({ provider: group.id, model: model.id }),
                    }, model.name ?? model.id)))))),
              efforts.length
                ? h(Field, { label: t('field.reasoning') },
                  h('select', {
                    className: 'dt-select',
                    value: form.reasoningEffort,
                    disabled: fieldDisabled,
                    onChange: (event) => update({ reasoningEffort: event.target.value }),
                  },
                    h('option', { value: '' }, defaultEffort ? t('reasoningDefaultWith', { name: effortName(defaultEffort) }) : t('reasoningDefault')),
                    efforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name ?? effort.id))))
                : null),
            h('div', { className: 'dt-field-row' },
              h(Field, { label: t('field.permission') },
                h('select', {
                  className: 'dt-select',
                  value: form.permissionPreset,
                  disabled: fieldDisabled,
                  onChange: (event) => update({ permissionPreset: event.target.value }),
                },
                  h('option', { value: '' }, defaultPermission ? t('permissionDefaultWith', { name: defaultPermission }) : t('permissionDefault')),
                  permissions.map((option) => h('option', {
                    key: option.value,
                    value: option.value,
                    title: option.description ?? '',
                  }, permissionLabel(option.value, option.name ?? option.value, t))),
                  !permissionKnown ? h('option', { value: form.permissionPreset }, t('unavailableValue', { value: form.permissionPreset })) : null)),
              h(Field, { label: t('field.due') },
                h('input', {
                  className: 'dt-input',
                  type: 'date',
                  value: form.due,
                  disabled: fieldDisabled,
                  onChange: (event) => update({ due: event.target.value }),
                })),
              h(Field, { label: t('field.priority') },
                h('select', {
                  className: 'dt-select',
                  value: form.priority,
                  disabled: fieldDisabled,
                  onChange: (event) => update({ priority: event.target.value }),
                }, PRIORITY_ORDER.map((priority) => h('option', { key: priority, value: priority }, t(`priority.${priority}`)))))),
            h('div', { className: 'dt-field-row' },
              h(Field, { label: t('field.execution') },
                h('select', {
                  className: 'dt-select',
                  value: form.executionMode,
                  disabled: fieldDisabled,
                  onChange: (event) => update({ executionMode: event.target.value }),
                }, EXEC_MODES.map((mode) => h('option', { key: mode, value: mode }, t(`execution.${mode}`))))),
              form.executionMode === 'schedule'
                ? h(Field, { label: t('field.scheduledAt'), hint: t('execHint.schedule') },
                  h('input', {
                    className: 'dt-input',
                    type: 'datetime-local',
                    value: form.scheduledAtLocal,
                    disabled: fieldDisabled,
                    onChange: (event) => update({ scheduledAtLocal: event.target.value }),
                  }))
                : null,
              form.executionMode === 'dependency'
                ? h(Field, { label: t('field.dependencyTask') },
                  h('select', {
                    className: 'dt-select',
                    value: form.dependencyTaskId,
                    disabled: fieldDisabled,
                    onChange: (event) => update({ dependencyTaskId: event.target.value }),
                  },
                    h('option', { value: '' }, t('dependencyPlaceholder')),
                    dependencyCandidates.map((item) => h('option', { key: item.id, value: item.id }, item.title)),
                    !dependencyKnown ? h('option', { value: form.dependencyTaskId }, t('dependencyMissingOption')) : null))
                : null),
            form.executionMode === 'dependency'
              ? h(Field, { label: t('field.dependencyStatus'), hint: t('execHint.dependency') },
                h('select', {
                  className: 'dt-select',
                  value: form.dependencyStatus,
                  disabled: fieldDisabled,
                  onChange: (event) => update({ dependencyStatus: event.target.value }),
                }, STATUS_ORDER.map((status) => h('option', { key: status, value: status }, t(`view.${status}`)))))
              : null,
            h('div', { className: 'dt-field-row' },
              h(Field, {
                label: t('field.errorHandling'),
                hint: t(errorHintKey),
              },
                h('select', {
                  className: 'dt-select',
                  value: form.errorHandling,
                  disabled,
                  onChange: (event) => update({ errorHandling: event.target.value }),
                }, ERROR_HANDLING.map((value) => h('option', { key: value, value }, t(`errorHandling.${value}`))))),
              form.errorHandling === 'delay'
                ? h(Field, { label: t('field.errorDelay') },
                  h('input', {
                    className: 'dt-input',
                    type: 'number',
                    min: 1,
                    max: 86400,
                    step: 1,
                    value: form.errorDelaySec,
                    disabled,
                    onChange: (event) => update({ errorDelaySec: event.target.value }),
                  }))
                : null,
              form.errorHandling === 'cron'
                ? h(Field, { label: t('field.errorCron'), hint: cronHint },
                  h('input', {
                    className: 'dt-input',
                    type: 'text',
                    value: form.errorCron,
                    placeholder: '*/5 * * * *',
                    disabled,
                    onChange: (event) => update({ errorCron: event.target.value }),
                  }))
                : null));

      return h('aside', { className: 'dt-drawer', 'aria-label': mode === 'edit' ? t('editTask') : t('newTask') },
        h('header', { className: 'dt-drawer-head' },
          h('h3', { className: 'dt-drawer-title' }, mode === 'edit' ? t('editTask') : t('newTask')),
          h('button', { type: 'button', className: 'dt-btn ghost', onClick: onClose, disabled }, t('close'))),
        h('div', { className: 'dt-drawer-body' }, body),
        h('footer', { className: 'dt-drawer-foot' },
          scope === 'none'
            ? null
            : h('button', {
              type: 'button',
              className: 'dt-btn pri',
              onClick: () => { void save(); },
              disabled: disabled || !loaded || Boolean(loadError),
            }, busy ? t('saving') : t('save')),
          mode === 'edit'
            ? (confirmDelete
              ? h('span', { className: 'dt-confirm' },
                t('deleteConfirm'),
                h('button', {
                  type: 'button',
                  className: 'dt-btn danger',
                  onClick: () => { void removeTask(); },
                  disabled: disabled,
                }, deleting ? t('deleting') : t('delete')),
                h('button', {
                  type: 'button',
                  className: 'dt-btn',
                  onClick: () => setConfirmDelete(false),
                  disabled: deleting,
                }, t('cancel')))
              : h('button', {
                type: 'button',
                className: 'dt-btn danger',
                onClick: () => setConfirmDelete(true),
                disabled: disabled,
              }, t('delete')))
            : null,
          h('span', { className: 'dt-foot-spacer' }),
          h('button', { type: 'button', className: 'dt-btn', onClick: onClose, disabled }, t('close'))));
    }

    function SettingsDialog({ settings, context, t, rpc, onClose, onSaved }) {
      const defaults = settings ?? emptySettings();
      const [form, setForm] = React.useState(() => ({
        modelKey: encodeModel(defaults.defaultModel),
        reasoningEffort: defaults.defaultReasoningEffort ?? '',
        agentPreset: defaults.defaultAgentPreset ?? '',
        permissionPreset: defaults.defaultPermissionPreset ?? '',
        errorHandling: ERROR_HANDLING.includes(defaults.defaultErrorHandling) ? defaults.defaultErrorHandling : 'manual',
        errorDelaySec: String(defaults.defaultErrorDelaySec ?? 60),
        errorCron: defaults.defaultErrorCron ?? '',
        view: VIEW_MODES.includes(defaults.defaultView) ? defaults.defaultView : 'list',
        autoCollect: defaults.autoCollect === true,
      }));
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);
      const [cronCheck, setCronCheck] = React.useState({ state: 'idle', message: '', nextIso: null });

      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy) onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [busy, onClose]);

      const update = (patch) => setForm((current) => ({ ...current, ...patch }));

      React.useEffect(() => {
        if (form.errorHandling !== 'cron') {
          setCronCheck({ state: 'idle', message: '', nextIso: null });
          return undefined;
        }
        const expression = String(form.errorCron ?? '').trim();
        if (!expression) {
          setCronCheck({ state: 'empty', message: '', nextIso: null });
          return undefined;
        }
        let alive = true;
        rpc('cron.inspect', { expression }).then((value) => {
          if (!alive) return;
          if (value?.ok) setCronCheck({ state: 'ok', message: '', nextIso: value.nextIso ?? null });
          else setCronCheck({ state: 'invalid', message: value?.message ?? '', nextIso: null });
        }).catch((cause) => {
          if (!alive) return;
          setCronCheck({ state: 'invalid', message: cause?.message ?? String(cause), nextIso: null });
        });
        return () => { alive = false; };
      }, [form.errorHandling, form.errorCron, rpc]);

      const groups = context?.models?.groups ?? [];
      const selectedModel = decodeModelKey(form.modelKey);
      const foundModel = selectedModel ? findModel(groups, selectedModel.provider, selectedModel.model) : null;
      const efforts = foundModel?.model?.reasoning?.efforts ?? [];
      const defaultEffort = foundModel?.model?.reasoning?.defaultEffort ?? '';
      const effortName = (id) => (efforts.find((effort) => effort.id === id)?.name ?? id);
      const presets = context?.presets ?? [];
      const selectedPreset = presets.find((item) => item.id === form.agentPreset) ?? null;
      const presetKnown = !form.agentPreset || Boolean(selectedPreset);
      const presetDescription = selectedPreset ? presetText(selectedPreset, t).description : '';
      const permissionOptions = context?.permissions?.defaultOptions ?? context?.permissions?.options ?? [];
      const permissionKnown = !form.permissionPreset || permissionOptions.some((option) => option.value === form.permissionPreset);

      const save = async () => {
        if (busy) return;
        if (form.errorHandling === 'cron') {
          if (cronCheck.state === 'empty') {
            setError(t('error.cronRequired'));
            return;
          }
          if (cronCheck.state !== 'ok') {
            setError(t('error.cronInvalid', { message: cronCheck.message || t('error.cronRequired') }));
            return;
          }
        }
        setBusy(true);
        setError(null);
        try {
          const model = decodeModelKey(form.modelKey);
          const parsedDelay = Number.parseInt(form.errorDelaySec, 10);
          const value = await rpc('settings.save', {
            settings: {
              defaultModel: model ? { provider: model.provider, model: model.model } : null,
              defaultReasoningEffort: model ? (form.reasoningEffort ?? '') : '',
              defaultAgentPreset: form.agentPreset || '',
              defaultPermissionPreset: form.permissionPreset || '',
              defaultErrorHandling: form.errorHandling,
              defaultErrorDelaySec: Number.isFinite(parsedDelay)
                ? Math.min(86400, Math.max(1, parsedDelay))
                : 60,
              defaultErrorCron: String(form.errorCron ?? '').trim(),
              defaultView: form.view,
              autoCollect: form.autoCollect === true,
            },
          });
          onSaved(value.settings);
        } catch (cause) {
          setError(t('settings.saveFailed', { message: cause?.message ?? String(cause) }));
          setBusy(false);
        }
      };

      const body = h(React.Fragment, null,
        error ? h('div', { className: 'dt-banner error', role: 'alert' }, error) : null,
        h('p', { className: 'dt-field-hint', style: { margin: '0' } }, t('settings.hint')),
        h(Field, { label: t('settings.model') },
          h('select', {
            className: 'dt-select',
            value: form.modelKey,
            disabled: busy,
            onChange: (event) => update({ modelKey: event.target.value, reasoningEffort: '' }),
          },
            h('option', { value: '' }, t('settings.modelNone')),
            groups.map((group) => h('optgroup', { key: group.id, label: group.name ?? group.id },
              (group.models ?? []).map((model) => h('option', {
                key: model.id,
                value: encodeModel({ provider: group.id, model: model.id }),
              }, model.name ?? model.id)))))),
        efforts.length
          ? h(Field, { label: t('settings.reasoning') },
            h('select', {
              className: 'dt-select',
              value: form.reasoningEffort,
              disabled: busy,
              onChange: (event) => update({ reasoningEffort: event.target.value }),
            },
              h('option', { value: '' }, defaultEffort
                ? t('reasoningDefaultWith', { name: effortName(defaultEffort) })
                : t('settings.reasoningNone')),
              efforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name ?? effort.id))))
          : h(Field, { label: t('settings.reasoning') },
            h('select', {
              className: 'dt-select',
              value: '',
              disabled: true,
            }, h('option', { value: '' }, t('settings.reasoningNone')))),
        h(Field, { label: t('settings.mode'), hint: presetDescription },
          h('select', {
            className: 'dt-select',
            value: form.agentPreset,
            disabled: busy,
            onChange: (event) => update({ agentPreset: event.target.value }),
          },
            h('option', { value: '' }, t('settings.modeNone')),
            presets.map((preset) => {
              const text = presetText(preset, t);
              return h('option', { key: preset.id, value: preset.id, title: text.description }, text.name);
            }),
            !presetKnown ? h('option', { value: form.agentPreset }, t('mode.unavailable', { value: form.agentPreset })) : null)),
        h(Field, { label: t('settings.permission') },
          h('select', {
            className: 'dt-select',
            value: form.permissionPreset,
            disabled: busy,
            onChange: (event) => update({ permissionPreset: event.target.value }),
          },
            h('option', { value: '' }, t('settings.permissionNone')),
            permissionOptions.map((option) => h('option', {
              key: option.value,
              value: option.value,
              title: option.description ?? '',
            }, permissionLabel(option.value, option.name ?? option.value, t))),
            !permissionKnown ? h('option', { value: form.permissionPreset }, t('unavailableValue', { value: form.permissionPreset })) : null)),
        h(Field, { label: t('settings.errorHandling') },
          h('select', {
            className: 'dt-select',
            value: form.errorHandling,
            disabled: busy,
            onChange: (event) => update({ errorHandling: event.target.value }),
          }, ERROR_HANDLING.map((value) => h('option', { key: value, value }, t(`errorHandling.${value}`))))),
        form.errorHandling === 'delay'
          ? h(Field, { label: t('settings.errorDelay') },
            h('input', {
              className: 'dt-input',
              type: 'number',
              min: 1,
              max: 86400,
              step: 1,
              value: form.errorDelaySec,
              disabled: busy,
              onChange: (event) => update({ errorDelaySec: event.target.value }),
            }))
          : null,
        form.errorHandling === 'cron'
          ? h(Field, {
            label: t('settings.errorCron'),
            hint: cronCheck.state === 'empty'
              ? t('error.cronRequired')
              : (cronCheck.state === 'invalid'
                ? t('error.cronInvalid', { message: cronCheck.message })
                : (cronCheck.state === 'ok' && cronCheck.nextIso
                  ? t('cronNext', { time: formatLocalTime(cronCheck.nextIso) })
                  : undefined)),
          },
            h('input', {
              className: 'dt-input',
              type: 'text',
              value: form.errorCron,
              placeholder: '*/5 * * * *',
              disabled: busy,
              onChange: (event) => update({ errorCron: event.target.value }),
            }))
          : null,
        h(Field, { label: t('settings.view') },
          h('select', {
            className: 'dt-select',
            value: form.view,
            disabled: busy,
            onChange: (event) => update({ view: event.target.value }),
          }, VIEW_MODES.map((mode) => h('option', { key: mode, value: mode }, t(`settings.view.${mode}`))))),
        h('div', { className: 'dt-field' },
          h('span', { className: 'dt-field-label' }, t('settings.autoCollect')),
          h('label', { className: 'dt-switch' },
            h('input', {
              type: 'checkbox',
              checked: form.autoCollect,
              disabled: busy,
              onChange: (event) => update({ autoCollect: event.target.checked }),
            }),
            h('span', { className: 'dt-switch-track', 'aria-hidden': 'true' }),
            h('span', { className: 'dt-switch-text' },
              form.autoCollect ? t('settings.autoCollectOn') : t('settings.autoCollectOff'))),
          h('span', { className: 'dt-field-hint' }, t('settings.autoCollectHint'))));

      return h('div', {
        className: 'dt-modal-mask',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('settings.title'),
        onClick: (event) => {
          if (event.target === event.currentTarget && !busy) onClose();
        },
      },
        h('div', { className: 'dt-modal' },
          h('header', { className: 'dt-modal-head' },
            h('h3', { className: 'dt-modal-title' }, t('settings.title')),
            h('button', {
              type: 'button',
              className: 'dt-btn ghost',
              onClick: onClose,
              disabled: busy,
            }, t('close'))),
          h('div', { className: 'dt-modal-body' }, body),
          h('footer', { className: 'dt-modal-foot' },
            h('button', {
              type: 'button',
              className: 'dt-btn pri',
              onClick: () => { void save(); },
              disabled: busy,
            }, busy ? t('saving') : t('save')),
            h('span', { className: 'dt-foot-spacer' }),
            h('button', { type: 'button', className: 'dt-btn', onClick: onClose, disabled: busy }, t('cancel')))));
    }

    function ImportSessionDialog({ t, rpc, onClose, onImported }) {
      const [sessions, setSessions] = React.useState([]);
      const [loading, setLoading] = React.useState(true);
      const [loadError, setLoadError] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [selected, setSelected] = React.useState(() => new Set());
      const aliveRef = React.useRef(true);

      React.useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
      }, []);

      const load = React.useCallback(async () => {
        setLoading(true);
        setLoadError(null);
        try {
          const value = await rpc('session.listRunning');
          if (!aliveRef.current) return;
          const rows = Array.isArray(value?.sessions) ? value.sessions : [];
          setSessions(rows);
          setSelected((current) => {
            const next = new Set();
            for (const sessionId of current) {
              const row = rows.find((item) => item.sessionId === sessionId);
              if (row && !row.disabledReason) next.add(sessionId);
            }
            return next;
          });
        } catch (cause) {
          if (aliveRef.current) setLoadError(cause?.message ?? String(cause));
        } finally {
          if (aliveRef.current) setLoading(false);
        }
      }, [rpc]);

      React.useEffect(() => {
        void load();
      }, [load]);

      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy) onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [busy, onClose]);

      const toggle = (sessionId) => {
        setSelected((current) => {
          const next = new Set(current);
          if (next.has(sessionId)) next.delete(sessionId);
          else next.add(sessionId);
          return next;
        });
      };

      const submit = async () => {
        if (busy || selected.size === 0) return;
        setBusy(true);
        setError(null);
        try {
          const value = await rpc('session.import', { sessionIds: [...selected] });
          onImported(value ?? { created: [], skipped: [] });
        } catch (cause) {
          if (aliveRef.current) {
            setError(t('import.failed', { message: cause?.message ?? String(cause) }));
            setBusy(false);
          }
        }
      };

      const statusText = (row) => {
        if (row.pending === 'approval') return t('import.statusApproval');
        if (row.pending === 'question') return t('import.statusQuestion');
        return t('import.statusRunning');
      };
      const reasonText = (reason) => {
        if (reason === 'already-imported') return t('import.reason.already-imported');
        if (reason === 'workspace-not-found') return t('import.reason.workspace-not-found');
        return String(reason ?? '');
      };

      const body = h(React.Fragment, null,
        error ? h('div', { className: 'dt-banner error', role: 'alert' }, error) : null,
        loadError
          ? h('div', { className: 'dt-banner error', role: 'alert' }, t('import.loadFailed', { message: loadError }))
          : null,
        h('p', { className: 'dt-field-hint', style: { margin: '0' } }, t('import.hint')),
        loading
          ? h('div', { className: 'dt-import-empty' }, t('import.loading'))
          : (!loadError && sessions.length === 0
            ? h('div', { className: 'dt-import-empty' }, t('import.empty'))
            : h('div', { className: 'dt-import-list' },
              sessions.map((row) => {
                const disabled = Boolean(row.disabledReason);
                const workspace = row.workspaceName || row.cwd || '—';
                return h('label', {
                  key: row.sessionId,
                  className: `dt-import-row${disabled ? ' disabled' : ''}`,
                },
                  h('input', {
                    type: 'checkbox',
                    checked: selected.has(row.sessionId),
                    disabled: busy || disabled,
                    onChange: () => toggle(row.sessionId),
                  }),
                  h('span', { className: 'dt-import-main' },
                    h('span', { className: 'dt-import-title' }, row.title || row.sessionId),
                    h('span', { className: 'dt-import-meta' },
                      `${t('import.workspace', { workspace })} · ${statusText(row)}`),
                    disabled
                      ? h('span', { className: 'dt-import-reason' }, reasonText(row.disabledReason))
                      : null));
              }))));

      return h('div', {
        className: 'dt-modal-mask',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('import.title'),
        onClick: (event) => {
          if (event.target === event.currentTarget && !busy) onClose();
        },
      },
        h('div', { className: 'dt-modal dt-import-modal' },
          h('header', { className: 'dt-modal-head' },
            h('h3', { className: 'dt-modal-title' }, t('import.title')),
            h('button', {
              type: 'button',
              className: 'dt-btn ghost',
              onClick: () => { void load(); },
              disabled: busy || loading,
            }, t('refresh')),
            h('button', {
              type: 'button',
              className: 'dt-btn ghost',
              onClick: onClose,
              disabled: busy,
            }, t('close'))),
          h('div', { className: 'dt-modal-body' }, body),
          h('footer', { className: 'dt-modal-foot' },
            h('button', {
              type: 'button',
              className: 'dt-btn pri',
              onClick: () => { void submit(); },
              disabled: busy || loading || selected.size === 0,
            }, busy ? t('import.submitting') : t('import.submit')),
            h('span', { className: 'dt-field-hint' }, t('import.selected', { count: selected.size })),
            h('span', { className: 'dt-foot-spacer' }),
            h('button', { type: 'button', className: 'dt-btn', onClick: onClose, disabled: busy }, t('cancel')))));
    }

    function TaskPage({ connection, t, openSession }) {
      ensureStyle();
      const rpc = React.useMemo(() => createClient(connection), [connection]);
      const [tasks, setTasks] = React.useState([]);
      const [loaded, setLoaded] = React.useState(false);
      const [loadError, setLoadError] = React.useState(null);
      const [context, setContext] = React.useState({ workspaces: [], models: { groups: [], failures: [] }, permissions: { options: [], defaultPreset: '' }, presets: [] });
      const [contextLoaded, setContextLoaded] = React.useState(false);
      const [contextLoading, setContextLoading] = React.useState(false);
      const [contextError, setContextError] = React.useState(null);
      const [view, setView] = React.useState('all');
      const [search, setSearch] = React.useState('');
      const [drawer, setDrawer] = React.useState(null);
      const [settings, setSettings] = React.useState(emptySettings);
      const [settingsOpen, setSettingsOpen] = React.useState(false);
      const [importOpen, setImportOpen] = React.useState(false);
      const [mode, setMode] = React.useState(() => readStoredView());
      const [pending, setPending] = React.useState({});
      const [banner, setBanner] = React.useState(null);
      const aliveRef = React.useRef(true);
      const pollingRef = React.useRef(false);

      const refresh = React.useCallback(async () => {
        if (pollingRef.current) return;
        pollingRef.current = true;
        try {
          const value = await rpc('state.get');
          if (!aliveRef.current) return;
          setTasks(Array.isArray(value?.tasks) ? value.tasks : []);
          setLoaded(true);
          setLoadError(null);
        } catch (cause) {
          if (aliveRef.current) setLoadError(cause?.message ?? String(cause));
        } finally {
          pollingRef.current = false;
        }
      }, [rpc]);

      const loadContext = React.useCallback(async () => {
        setContextLoading(true);
        try {
          const [value, presets] = await Promise.all([
            rpc('context.get'),
            fetchAgentPresets(connection, rpc),
          ]);
          if (!aliveRef.current) return;
          if (value) setContext({ ...value, presets });
          setContextLoaded(true);
          setContextError(null);
        } catch (cause) {
          if (aliveRef.current) setContextError(cause?.message ?? String(cause));
        } finally {
          if (aliveRef.current) setContextLoading(false);
        }
      }, [rpc]);

      const loadSettings = React.useCallback(async () => {
        try {
          const value = await rpc('settings.get');
          if (!aliveRef.current) return;
          if (value?.settings) setSettings({ ...emptySettings(), ...value.settings });
        } catch (cause) {
          if (aliveRef.current) {
            setBanner({ kind: 'error', text: t('settings.loadFailed', { message: cause?.message ?? String(cause) }) });
          }
        }
      }, [rpc, t]);

      React.useEffect(() => {
        aliveRef.current = true;
        void refresh();
        void loadContext();
        void loadSettings();
        const timer = setInterval(() => {
          if (document.visibilityState !== 'hidden') void refresh();
        }, 4000);
        const onVisible = () => {
          if (document.visibilityState !== 'hidden') void refresh();
        };
        const onChanged = () => { void refresh(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onVisible);
        window.addEventListener('dsh-tasks:changed', onChanged);
        return () => {
          aliveRef.current = false;
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
          window.removeEventListener('focus', onVisible);
          window.removeEventListener('dsh-tasks:changed', onChanged);
        };
      }, [refresh, loadContext, loadSettings]);

      React.useEffect(() => {
        if (!banner || banner.kind !== 'ok') return undefined;
        const timer = setTimeout(() => {
          if (aliveRef.current) setBanner((current) => (current === banner ? null : current));
        }, 2500);
        return () => clearTimeout(timer);
      }, [banner]);

      const notify = (kind, text) => setBanner({ kind, text });
      const openCreate = () => { setDrawer({ mode: 'create' }); void loadContext(); };
      const openEdit = (id) => { setDrawer({ mode: 'edit', id }); void loadContext(); };
      const closeDrawer = React.useCallback(() => setDrawer(null), []);

      const effectiveMode = mode ?? settings.defaultView ?? 'list';

      const setViewMode = (next) => {
        if (!VIEW_MODES.includes(next)) return;
        setMode(next);
        writeStoredView(next);
        const nextSettings = { ...settings, defaultView: next };
        setSettings(nextSettings);
        void rpc('settings.save', { settings: nextSettings }).catch(() => undefined);
      };

      const onSettingsSaved = (saved) => {
        const next = { ...emptySettings(), ...(saved ?? {}) };
        setSettings(next);
        setSettingsOpen(false);
        setMode(next.defaultView);
        writeStoredView(next.defaultView);
        notify('ok', t('settings.saved'));
      };

      const onSaved = (task, kind) => {
        setDrawer(null);
        notify('ok', kind === 'updated' ? t('toast.updated') : t('toast.created'));
        void refresh();
      };

      const onDeleted = () => {
        setDrawer(null);
        notify('ok', t('toast.deleted'));
        void refresh();
      };

      const onImported = (result) => {
        const created = Array.isArray(result?.created) ? result.created.length : 0;
        const skipped = Array.isArray(result?.skipped) ? result.skipped.length : 0;
        setImportOpen(false);
        if (created > 0 && skipped > 0) notify('ok', t('import.createdSkipped', { count: created, skipped }));
        else if (created > 0) notify('ok', t('import.created', { count: created }));
        else notify('ok', t('import.noneCreated', { skipped }));
        void refresh();
      };

      const runAction = async (id, action, call, okText, failText) => {
        setPending((current) => ({ ...current, [id]: action }));
        setBanner(null);
        try {
          await call();
          if (aliveRef.current) notify('ok', okText);
        } catch (cause) {
          if (aliveRef.current) notify('error', failText(cause?.message ?? String(cause)));
        } finally {
          if (aliveRef.current) {
            setPending((current) => {
              const next = { ...current };
              delete next[id];
              return next;
            });
          }
          void refresh();
        }
      };

      const startTask = (id) => runAction(id, 'start', () => rpc('task.start', { id }), t('toast.started'), (message) => t('error.startFailed', { message }));
      const stopTask = (id) => runAction(id, 'stop', () => rpc('task.stop', { id }), t('toast.stopped'), (message) => t('error.stopFailed', { message }));
      const resumeTask = (id) => runAction(id, 'resume', () => rpc('task.resume', { id }), t('toast.resumed'), (message) => t('error.resumeFailed', { message }));
      const confirmTask = (id) => runAction(id, 'confirm', () => rpc('task.confirm', { id }), t('toast.confirmed'), (message) => t('error.confirmFailed', { message }));

      const handleOpenSession = (sessionId) => {
        if (!openSession || !openSession(sessionId)) notify('error', t('error.openSessionUnavailable'));
      };

      const today = todayStr();
      const visible = tasks.filter((task) => matchesView(task, view, today) && matchesSearch(task, search));
      const countFor = (key) => tasks.filter((task) => matchesView(task, key, today)).length;
      const smartActive = SMART_VIEWS.includes(view);
      const boardTasks = tasks.filter((task) => (!smartActive || matchesView(task, view, today)) && matchesSearch(task, search));
      const boardMode = effectiveMode === 'board';

      return h('div', { className: 'dt-root' },
        h('aside', { className: 'dt-side' },
          h('div', { className: 'dt-side-section' },
            h(SideNavItem, { active: view === 'all', label: t('view.all'), count: tasks.length, dot: 'all', onClick: () => setView('all') }),
            STATUS_ORDER.map((status) => h(SideNavItem, {
              key: status,
              active: view === status,
              label: t(`view.${status}`),
              count: countFor(status),
              dot: status,
              onClick: () => setView(status),
            }))),
          h('div', { className: 'dt-side-section' },
            h('div', { className: 'dt-side-divider', role: 'separator' }),
            SMART_VIEWS.map((smart) => h(SideNavItem, {
              key: smart,
              active: view === smart,
              label: t(`view.${smart}`),
              count: countFor(smart),
              dot: '',
              onClick: () => setView(smart),
            })))),
        h('section', { className: 'dt-main' },
          h('header', { className: 'dt-bar' },
            h('h2', { className: 'dt-title' }, t('panel')),
            h('input', {
              className: 'dt-search',
              type: 'search',
              value: search,
              placeholder: t('searchPlaceholder'),
              'aria-label': t('searchPlaceholder'),
              onChange: (event) => setSearch(event.target.value),
            }),
            h('div', { className: 'dt-views', role: 'group', 'aria-label': t('settings.view') },
              VIEW_MODES.map((value) => h('button', {
                key: value,
                type: 'button',
                className: `dt-view${effectiveMode === value ? ' on' : ''}`,
                title: t(`view.${value}`),
                'aria-label': t(`view.${value}`),
                'aria-pressed': effectiveMode === value ? 'true' : 'false',
                onClick: () => setViewMode(value),
              }, viewIcon(value)))),
            boardMode
              ? null
              : h('div', { className: 'dt-tabs', role: 'tablist' },
                VIEW_TABS.map((key) => h('button', {
                  key,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': view === key,
                  className: `dt-tab${view === key ? ' on' : ''}`,
                  onClick: () => setView(key),
                }, t(`view.${key}`)))),
            h('button', {
              type: 'button',
              className: 'dt-btn',
              onClick: () => setImportOpen(true),
            }, t('import.action')),
            h('button', { type: 'button', className: 'dt-btn pri', onClick: openCreate }, t('newTask')),
            h('button', {
              type: 'button',
              className: 'dt-btn ghost',
              title: t('settings.title'),
              'aria-label': t('settings.title'),
              onClick: () => setSettingsOpen(true),
            }, gearIcon()),
            h('button', {
              type: 'button',
              className: 'dt-btn',
              title: t('refresh'),
              onClick: () => { void refresh(); void loadContext(); },
            }, t('refresh'))),
          banner
            ? h('div', { className: `dt-banner ${banner.kind}`, role: banner.kind === 'error' ? 'alert' : 'status' },
              h('span', null, banner.text),
              h('button', { type: 'button', className: 'dt-banner-x', onClick: () => setBanner(null), 'aria-label': t('close') }, '×'))
            : null,
          loadError ? h('div', { className: 'dt-banner error', role: 'alert' }, t('error.loadFailed', { message: loadError })) : null,
          boardMode
            ? !loaded
              ? h('div', { className: 'dt-list' }, h('div', { className: 'dt-empty' }, t('loading')))
              : h('div', { className: 'dt-board' },
              STATUS_ORDER.map((status) => {
                const column = boardTasks.filter((task) => task.status === status);
                return h('section', {
                  key: status,
                  className: `dt-kcol${view === status ? ' on' : ''}`,
                  'aria-label': t(`status.${status}`),
                },
                  h('header', { className: 'dt-khead' },
                    h('span', { className: `dt-kdot ${status}`, 'aria-hidden': 'true' }),
                    h('span', null, t(`status.${status}`)),
                    h('span', { className: 'dt-kcount' }, String(column.length))),
                  h('div', { className: 'dt-kbody' },
                    column.length
                      ? column.map((task) => h(TaskCard, {
                        key: task.id,
                        task,
                        tasks,
                        t,
                        context,
                        action: pending[task.id],
                        onStart: startTask,
                        onStop: stopTask,
                        onResume: resumeTask,
                        onConfirm: confirmTask,
                        onEdit: openEdit,
                        onOpenSession: handleOpenSession,
                      }))
                      : h('div', { className: 'dt-kempty' }, t('board.empty'))));
              }))
            : h('div', { className: 'dt-list' },
              !loaded
                ? h('div', { className: 'dt-empty' }, t('loading'))
                : visible.length === 0
                  ? h('div', { className: 'dt-empty' }, search.trim() || view !== 'all' ? t('emptyFiltered') : t('emptyAll'))
                  : visible.map((task) => h(TaskRow, {
                    key: task.id,
                    task,
                    tasks,
                    t,
                    context,
                    action: pending[task.id],
                    onStart: startTask,
                    onStop: stopTask,
                    onResume: resumeTask,
                    onConfirm: confirmTask,
                    onEdit: openEdit,
                    onOpenSession: handleOpenSession,
                  })))),
        drawer
          ? h(TaskDrawer, {
            key: drawer.mode === 'create' ? 'create' : drawer.id,
            mode: drawer.mode,
            taskId: drawer.id ?? null,
            tasks,
            context,
            contextLoaded,
            contextLoading,
            contextError,
            settings,
            t,
            rpc,
            onClose: closeDrawer,
            onSaved,
            onDeleted,
          })
          : null,
        importOpen
          ? h(ImportSessionDialog, {
            t,
            rpc,
            onClose: () => setImportOpen(false),
            onImported,
          })
          : null,
        settingsOpen
          ? h(SettingsDialog, {
            settings,
            context,
            t,
            rpc,
            onClose: () => setSettingsOpen(false),
            onSaved: onSettingsSaved,
          })
          : null);
    }

    function SidebarIcon() {
      ensureStyle();
      return h('span', { className: 'dt-icon-wrap' },
        h('svg', {
          width: 20,
          height: 20,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
          h('rect', { x: 3.5, y: 4.5, width: 17, height: 15, rx: 3 }),
          h('path', { d: 'M7.5 9.2h.01' }),
          h('path', { d: 'M10.5 9.2h6' }),
          h('path', { d: 'M7.5 12.8h.01' }),
          h('path', { d: 'M10.5 12.8h6' }),
          h('path', { d: 'M7.5 16.4h.01' }),
          h('path', { d: 'M10.5 16.4h4' })));
    }

    /* ----------------------------------------------------------------- boot */

    return {
      name: 'dsh-tasks',
      inject: ['slots', 'connection', 'locale'],
      apply(ctx) {
        if (activated) return;
        const connection = ctx.connection;
        if (!connection?.rpc?.call) return;
        activated = true;
        ensureStyle();
        const t = createTranslator(ctx);

        const openSession = (sessionId) => {
          const ui = ctx.get?.('uiWorkspace');
          if (!ui || typeof ui.openSession !== 'function') return false;
          ui.openSession(sessionId);
          return true;
        };

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ connection, t, openSession }),
        }, TaskPage));

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 41,
          locale: NS,
          inject: () => ({ connection }),
          label: () => t('navLabel'),
        }, SidebarIcon));
      },
    };
  };

  for (const id of MODULE_IDS) {
    try {
      window.__ModuleLoader__.load({ id, factory });
    } catch (error) {
      // 同一个 id 已被别的包占用时跳过这一项，其余 id 继续注册。
      console.warn(`[dsh-tasks] 模块 id "${id}" 注册失败`, error);
    }
  }
})();
