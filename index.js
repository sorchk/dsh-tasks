/**
 * dsh-tasks host half.
 *
 * Owns the task store (a single JSON document under $DSH_HOME/integrations),
 * exposes a small RPC channel to the browser panel, and drives the task
 * lifecycle by creating a conversation in the task's workspace and sending the
 * task description (plus pasted screenshots and file attachments) to it.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { inspectCron, nextCronTime } from './cron.js';

export const name = 'dsh-tasks';

const RPC_PATH = '/api/dsh-tasks/tasks';
const RPC_METHOD = 'dsh-tasks/tasks';
const STORE_VERSION = 1;
const MAX_FILES = 4;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 20000;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const STATUSES = ['todo', 'doing', 'awaiting', 'blocked', 'done'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const EXEC_MODES = ['manual', 'schedule', 'dependency'];
const ERROR_HANDLING = ['manual', 'delay', 'cron'];
const LEGACY_ERROR_HANDLING = { auto: 'delay' };
const BLOCK_REASONS = ['error', 'approval', 'question'];
const DEFAULT_ERROR_DELAY_SEC = 60;
const MAX_ERROR_CRON = 120;
const DEFAULT_VIEW = 'list';
const VIEW_MODES = ['list', 'board'];
const DEFAULT_AGENT_PRESET = 'standard';
const AUTO_REPLY_TEXT = '继续';
const TICK_MS = 1000;

/* --------------------------------------------------------------- helpers */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function codeError(code, message) {
  return Object.assign(new Error(message), { code });
}

function nowIso() {
  return new Date().toISOString();
}

function integrationDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'integrations', 'dsh-tasks');
}

function storePath() {
  return join(integrationDir(), 'tasks.json');
}

function settingsPath() {
  return join(integrationDir(), 'settings.json');
}

function imagesDir() {
  return join(integrationDir(), 'images');
}

function imagePath(id) {
  return join(imagesDir(), id);
}

function newTaskId() {
  return `t_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
}

function newImageId() {
  return `img_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
}

function cleanString(value, max) {
  return String(value ?? '').slice(0, max);
}

function validDue(value) {
  if (value === null || value === undefined || value === '') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value) : null;
}

function validIso(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function validErrorDelay(value, fallback = DEFAULT_ERROR_DELAY_SEC) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) return fallback;
  return Math.min(86400, Math.floor(number));
}

function validErrorHandling(value, fallback = 'manual') {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fallback;
  if (LEGACY_ERROR_HANDLING[text]) return LEGACY_ERROR_HANDLING[text];
  return ERROR_HANDLING.includes(text) ? text : fallback;
}

function validErrorCron(value) {
  return cleanString(value, MAX_ERROR_CRON).trim();
}

/**
 * The moment the automatic continue should fire for the given error.
 *
 * - manual: never
 * - delay: the error moment plus the configured delay
 * - cron: the first matching cron time strictly after the error moment
 *
 * @returns {string|null} ISO timestamp, or null when nothing is scheduled.
 */
export function computeAutoReplyAt(task, fromMs = null) {
  const base = fromMs ?? errorMomentMs(task);
  const handling = validErrorHandling(task?.errorHandling);
  if (handling === 'manual') return null;
  let next = null;
  if (handling === 'delay') {
    const seconds = validErrorDelay(task?.errorDelaySec);
    next = base + seconds * 1000;
    // A stale blocked task waits a fresh window instead of resuming on the
    // spot; the delay always runs at least the configured seconds.
    const now = Date.now();
    if (next <= now) next = now + seconds * 1000;
  } else if (handling === 'cron') {
    const expression = validErrorCron(task?.errorCron);
    if (!expression) return null;
    next = nextCronTime(expression, base);
    // The matching slot may already have passed while the task stayed
    // blocked; roll forward so an edit never resumes the task on the spot.
    if (next !== null && next <= Date.now()) next = nextCronTime(expression, Date.now());
  }
  return next === null ? null : new Date(next).toISOString();
}

/**
 * The moment the current error happened: the block timestamp when known,
 * otherwise now. Delays are counted from the error, not from the moment the
 * user edits the setting.
 */
function errorMomentMs(task) {
  const blockedAt = typeof task?.blockedAt === 'string' ? Date.parse(task.blockedAt) : NaN;
  return Number.isFinite(blockedAt) ? blockedAt : Date.now();
}

function normalizeModel(input) {
  if (!isRecord(input)) return null;
  const provider = cleanString(input.provider, 200).trim();
  const model = cleanString(input.model, 200).trim();
  if (!provider || !model) return null;
  const reasoningEffort = cleanString(input.reasoningEffort, 100).trim();
  return {
    provider,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

function normalizeAgentPreset(input) {
  return typeof input === 'string' && input.trim() ? cleanString(input, 120).trim() : null;
}

function normalizeStoredFile(input) {
  if (!isRecord(input)) return null;
  const id = cleanString(input.id, 120).trim();
  if (!/^img_[a-z0-9]+$/i.test(id)) return null;
  const name = cleanString(input.name, 200).trim() || 'file';
  const mediaType = cleanString(input.mediaType, 40);
  return { id, name, mediaType };
}

function normalizeTask(input) {
  const now = nowIso();
  const sourceFiles = Array.isArray(input.files) ? input.files : input.images;
  const files = Array.isArray(sourceFiles)
    ? sourceFiles.map(normalizeStoredFile).filter(Boolean).slice(0, MAX_FILES)
    : [];
  const executionMode = EXEC_MODES.includes(input.executionMode) ? input.executionMode : 'manual';
  const errorHandling = validErrorHandling(input.errorHandling);
  return {
    id: typeof input.id === 'string' && input.id ? input.id : newTaskId(),
    title: cleanString(input.title, MAX_TITLE).trim(),
    description: cleanString(input.description, MAX_DESCRIPTION),
    workspaceId: cleanString(input.workspaceId, 200).trim(),
    model: normalizeModel(input.model),
    agentPreset: normalizeAgentPreset(input.agentPreset),
    permissionPreset: typeof input.permissionPreset === 'string' && input.permissionPreset.trim()
      ? cleanString(input.permissionPreset, 120).trim()
      : null,
    status: STATUSES.includes(input.status) ? input.status : 'todo',
    due: validDue(input.due),
    priority: PRIORITIES.includes(input.priority) ? input.priority : 'normal',
    executionMode,
    scheduledAt: executionMode === 'schedule' ? validIso(input.scheduledAt) : null,
    scheduleFiredAt: validIso(input.scheduleFiredAt),
    dependencyTaskId: executionMode === 'dependency'
      ? (cleanString(input.dependencyTaskId, 120).trim() || null)
      : null,
    dependencyStatus: executionMode === 'dependency' && STATUSES.includes(input.dependencyStatus)
      ? input.dependencyStatus
      : null,
    dependencyFiredAt: validIso(input.dependencyFiredAt),
    errorHandling,
    errorDelaySec: validErrorDelay(input.errorDelaySec),
    errorCron: validErrorCron(input.errorCron),
    blockReason: BLOCK_REASONS.includes(input.blockReason) ? input.blockReason : null,
    blockedDetail: typeof input.blockedDetail === 'string' && input.blockedDetail
      ? cleanString(input.blockedDetail, 2000)
      : null,
    blockedAt: validIso(input.blockedAt),
    autoReplyAt: validIso(input.autoReplyAt),
    files,
    sessionId: typeof input.sessionId === 'string' && input.sessionId ? input.sessionId : null,
    importedSession: input.importedSession === true,
    lastError: typeof input.lastError === 'string' && input.lastError ? cleanString(input.lastError, 2000) : null,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : now,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : now,
    startedAt: typeof input.startedAt === 'string' ? input.startedAt : null,
    awaitingAt: typeof input.awaitingAt === 'string' ? input.awaitingAt : null,
    confirmedAt: typeof input.confirmedAt === 'string' ? input.confirmedAt : null,
    completedAt: typeof input.completedAt === 'string' ? input.completedAt : null,
  };
}

function emptyStore() {
  return { version: STORE_VERSION, tasks: [] };
}

/* ----------------------------------------------------------------- store */

const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS = 2000;
const LOCK_STALE_MS = 15000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createStore(warn = () => {}) {
  let cached = null;
  let stamp = null;
  let writing = Promise.resolve();
  let lockUnavailable = false;

  const lockPath = () => `${storePath()}.lock`;

  async function readStamp() {
    try {
      const info = await stat(storePath());
      return { mtimeMs: info.mtimeMs, size: info.size };
    } catch {
      return null;
    }
  }

  async function load() {
    const disk = await readStamp();
    const unchanged = Boolean(cached && stamp && disk && disk.mtimeMs === stamp.mtimeMs && disk.size === stamp.size);
    if (cached && (unchanged || (!stamp && !disk))) return cached;
    try {
      const raw = await readFile(storePath(), 'utf8');
      const parsed = JSON.parse(raw);
      cached = {
        version: STORE_VERSION,
        tasks: Array.isArray(parsed?.tasks) ? parsed.tasks.map(normalizeTask) : [],
      };
      stamp = disk;
    } catch {
      cached = emptyStore();
      stamp = null;
    }
    return cached;
  }

  async function flush() {
    const snapshot = JSON.stringify(cached ?? emptyStore(), null, 2);
    const target = storePath();
    const tmp = `${target}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    const job = writing.then(async () => {
      try {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(tmp, snapshot, 'utf8');
        await rename(tmp, target);
        stamp = await readStamp();
      } catch (cause) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw codeError('store-write-failed', `任务数据写入失败：${cause?.message ?? cause}`);
      }
    });
    writing = job.catch(() => undefined);
    await job;
  }

  async function acquireLock() {
    const target = lockPath();
    try {
      await mkdir(dirname(target), { recursive: true });
    } catch (error) {
      warn(`[dsh-tasks] 数据目录不可写：${error?.message ?? error}`);
    }
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const handle = await open(target, 'wx');
        await handle.writeFile(`${process.pid} ${nowIso()}`, 'utf8').catch(() => undefined);
        await handle.close().catch(() => undefined);
        return async () => { await rm(target, { force: true }).catch(() => undefined); };
      } catch (error) {
        if (error?.code !== 'EEXIST') {
          if (!lockUnavailable) {
            lockUnavailable = true;
            warn(`[dsh-tasks] 数据锁不可用（${error?.code ?? error?.message}），降级为无锁写入`);
          }
          return async () => {};
        }
        try {
          const info = await stat(target);
          if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
            await rm(target, { force: true }).catch(() => undefined);
            continue;
          }
        } catch {
          continue;
        }
        await sleep(LOCK_RETRY_MS);
      }
    }
    throw codeError('store-busy', '任务数据正在被另一个窗口写入，请稍后重试');
  }

  async function mutate(change) {
    const release = await acquireLock();
    const snapshot = cached ? JSON.parse(JSON.stringify(cached)) : null;
    try {
      const store = await load();
      const result = await change(store);
      await flush();
      return result;
    } catch (error) {
      if (snapshot) cached = snapshot;
      throw error;
    } finally {
      await release();
    }
  }

  return {
    async list() {
      const store = await load();
      return store.tasks.map((task) => ({ ...task, files: task.files.map((file) => ({ ...file })) }));
    },
    async get(id) {
      const tasks = await this.list();
      return tasks.find((task) => task.id === id) ?? null;
    },
    mutate,
  };
}

/* -------------------------------------------------------------- settings */

function defaultSettings() {
  return {
    defaultModel: null,
    defaultReasoningEffort: '',
    defaultAgentPreset: DEFAULT_AGENT_PRESET,
    defaultPermissionPreset: '',
    defaultErrorHandling: 'manual',
    defaultErrorDelaySec: DEFAULT_ERROR_DELAY_SEC,
    defaultErrorCron: '',
    defaultView: DEFAULT_VIEW,
    autoCollect: false,
  };
}

function normalizeSettings(input) {
  const model = normalizeModel(input?.defaultModel);
  return {
    defaultModel: model ? { provider: model.provider, model: model.model } : null,
    defaultReasoningEffort: cleanString(input?.defaultReasoningEffort, 100).trim(),
    defaultAgentPreset: normalizeAgentPreset(input?.defaultAgentPreset) ?? DEFAULT_AGENT_PRESET,
    defaultPermissionPreset: cleanString(input?.defaultPermissionPreset, 120).trim(),
    defaultErrorHandling: validErrorHandling(input?.defaultErrorHandling),
    defaultErrorDelaySec: validErrorDelay(input?.defaultErrorDelaySec, DEFAULT_ERROR_DELAY_SEC),
    defaultErrorCron: validErrorCron(input?.defaultErrorCron),
    defaultView: VIEW_MODES.includes(input?.defaultView) ? input.defaultView : DEFAULT_VIEW,
    autoCollect: input?.autoCollect === true,
  };
}

function defaultModelFor(settings) {
  const model = settings?.defaultModel;
  if (!model) return null;
  const effort = settings.defaultReasoningEffort;
  return effort ? { provider: model.provider, model: model.model, reasoningEffort: effort } : { ...model };
}

function createSettingsStore() {
  let cached = null;
  let writing = Promise.resolve();

  async function load() {
    if (cached) return cached;
    try {
      const raw = await readFile(settingsPath(), 'utf8');
      cached = normalizeSettings(JSON.parse(raw));
    } catch {
      cached = defaultSettings();
    }
    return cached;
  }

  async function save(input) {
    const next = normalizeSettings(input);
    const target = settingsPath();
    const tmp = `${target}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    const job = writing.then(async () => {
      try {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
        await rename(tmp, target);
      } catch (cause) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw codeError('settings-write-failed', `设置保存失败：${cause?.message ?? cause}`);
      }
    });
    writing = job.catch(() => undefined);
    await job;
    cached = next;
    return next;
  }

  return { get: load, save };
}

/* ---------------------------------------------------------------- files */

function decodeFileData(input) {
  let data = typeof input?.data === 'string' ? input.data : '';
  const comma = data.indexOf(',');
  if (data.startsWith('data:') && comma !== -1) data = data.slice(comma + 1);
  data = data.replace(/\s+/g, '');
  if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) {
    throw codeError('file-invalid', '附件数据格式无效');
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((data.length * 3) / 4) - padding;
  if (bytes > MAX_FILE_BYTES) throw codeError('file-too-large', '附件过大（单个不超过 20MB）');
  return Buffer.from(data, 'base64');
}

export function validateIncomingFiles(input) {
  const raw = Array.isArray(input) ? input : [];
  if (raw.length > MAX_FILES) throw codeError('file-too-many', `最多添加 ${MAX_FILES} 个附件`);
  return raw.map((file) => {
    if (!isRecord(file)) throw codeError('file-invalid', '附件数据格式无效');
    const buffer = decodeFileData(file);
    const name = cleanString(file.name, 200).trim() || 'file';
    const mediaType = cleanString(file.mediaType, 40) || 'application/octet-stream';
    return { buffer, name, mediaType };
  });
}

async function writeTaskFiles(files) {
  const entries = [];
  const written = [];
  try {
    await mkdir(imagesDir(), { recursive: true });
    for (const file of files) {
      const { buffer, name, mediaType } = file;
      const id = newImageId();
      const target = imagePath(id);
      await writeFile(target, buffer);
      written.push(target);
      entries.push({ id, name, mediaType });
    }
  } catch (error) {
    await Promise.all(written.map((file) => rm(file, { force: true }).catch(() => undefined)));
    throw error;
  }
  return { entries, written };
}

async function readTaskFiles(files) {
  const out = [];
  for (const file of files) {
    try {
      const raw = await readFile(imagePath(file.id));
      out.push({ ...file, data: raw.toString('base64') });
    } catch {
      warnImage(`[dsh-tasks] 任务附件文件缺失：${file.id}`);
    }
  }
  return out;
}

/**
 * Base64 bytes from a task attachment file, as an async iterable of Uint8Array
 * chunks for the fileUploads.uploadStream host service.
 */
async function* fileChunks(base64) {
  const buffer = Buffer.from(base64, 'base64');
  // Yield in bounded chunks so very large files don't become one huge buffer.
  const chunkSize = 64 * 1024;
  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    const slice = buffer.subarray(offset, offset + chunkSize);
    yield new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength);
  }
}

/**
 * Persist a non-image attachment in the DSH attachment store and stage it for
 * the freshly created session, returning the receipt id the session controller
 * resolves when the prompt is admitted.
 *
 * Uses the host-side `uploadStream` (not the Remote-decorated `upload`), which
 * resolves the receiving Agent from the plain sessionId itself.
 */
async function stageFileAttachment(ctx, sessionId, file, signal) {
  const fileUploads = requireService(ctx, 'fileUploads');
  const result = await fileUploads.uploadStream({
    sessionId,
    data: fileChunks(file.data),
    name: file.name,
    signal,
  });
  return result.receiptId;
}

let warnImage = () => {};

async function removeFileFiles(files) {
  await Promise.all((files ?? []).map((file) => rm(imagePath(file.id), { force: true }).catch(() => undefined)));
}

/* --------------------------------------------------------------- summary */

function summarize(task) {
  const { files, ...rest } = task;
  return { ...rest, fileCount: files.length };
}

const STATUS_RANK = { doing: 0, blocked: 1, awaiting: 2, todo: 3, done: 4 };

function sortTasks(tasks) {
  return tasks.sort((a, b) => {
    const rank = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
    if (rank !== 0) return rank;
    if (a.status === 'done') {
      return (b.completedAt || b.updatedAt).localeCompare(a.completedAt || a.updatedAt);
    }
    const due = (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99');
    if (due !== 0) return due;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

/* ------------------------------------------------------------------ start */

function requireService(ctx, serviceName, label) {
  const service = ctx.get?.(serviceName);
  if (service === undefined || service === null) {
    throw codeError('service-unavailable', `DSH 服务不可用：${label ?? serviceName}`);
  }
  return service;
}

async function applyModelSelection(ctx, sessionId, model) {
  const selection = {
    provider: model.provider,
    model: model.model,
    ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
  };
  const llm = ctx.get?.('llm');
  try {
    if (llm?.resolveCallConfig) await llm.resolveCallConfig(selection);
  } catch (error) {
    throw codeError('model-unavailable', `所选模型不可用：${error?.message ?? error}`);
  }
  const agent = ctx.get?.('agents')?.get?.(sessionId);
  if (agent?.model?.select) {
    agent.model.select(selection);
    return;
  }
  const sessionController = requireService(ctx, 'sessionController');
  await sessionController.selectModel({ sessionId, ...selection });
}

function applyPermissionPreset(ctx, sessionId, preset) {
  const permissionPresets = ctx.get?.('permissionPresets');
  if (!permissionPresets?.catalog || !permissionPresets?.set) {
    throw codeError('service-unavailable', 'DSH 服务不可用：permissionPresets');
  }
  const catalog = permissionPresets.catalog();
  const options = Array.isArray(catalog?.options) ? catalog.options : [];
  if (!options.some((option) => option.value === preset)) {
    throw codeError('permission-unavailable', `授权方式不可用：${preset}`);
  }
  const session = ctx.get?.('sessions')?.get?.(sessionId);
  if (!session) throw codeError('session-unavailable', '新会话尚未就绪，无法设置授权方式');
  permissionPresets.set(session, preset);
}

function buildPromptText(task) {
  const lines = [`# ${task.title}`];
  const description = String(task.description ?? '').trim();
  if (description) lines.push('', description);
  lines.push('', '请完成上面的任务。');
  return lines.join('\n');
}

function describeTurnFailure(reason) {
  const kind = reason?.kind;
  switch (kind) {
    case 'error':
      return `执行失败：${reason?.error?.message ?? '模型调用出错'}`;
    case 'aborted':
      return '执行已中止';
    case 'blocked':
      return '执行被阻止';
    case 'max-tokens':
      return '已达到输出上限，任务未完成';
    case 'interrupted':
      return '执行被中断';
    case 'forked':
      return '会话已分叉，请重新开始执行';
    default:
      return '执行未正常完成';
  }
}

function parseQuestionLabel(args) {
  try {
    const parsed = typeof args === 'string' ? JSON.parse(args) : args;
    const questions = Array.isArray(parsed?.questions) ? parsed.questions : [];
    return cleanString(questions[0]?.question ?? '', 240).trim();
  } catch {
    return '';
  }
}

function validExecutionFields(input, existing, settings = defaultSettings(), isNew = false) {
  const executionMode = EXEC_MODES.includes(input.executionMode) ? input.executionMode : 'manual';
  let scheduledAt = null;
  let scheduleFiredAt = null;
  let dependencyTaskId = null;
  let dependencyStatus = null;
  let dependencyFiredAt = null;
  if (executionMode === 'schedule') {
    scheduledAt = validIso(input.scheduledAt);
    if (!scheduledAt) throw codeError('schedule-required', '请选择定时执行时间');
    const same = existing && existing.executionMode === 'schedule' && existing.scheduledAt === scheduledAt;
    scheduleFiredAt = same ? existing.scheduleFiredAt ?? null : null;
  } else if (executionMode === 'dependency') {
    dependencyTaskId = cleanString(input.dependencyTaskId, 120).trim();
    if (!dependencyTaskId) throw codeError('dependency-required', '请选择依赖的任务');
    dependencyStatus = STATUSES.includes(input.dependencyStatus) ? input.dependencyStatus : null;
    if (!dependencyStatus) throw codeError('dependency-status-required', '请选择触发状态');
    const same = existing
      && existing.executionMode === 'dependency'
      && existing.dependencyTaskId === dependencyTaskId
      && existing.dependencyStatus === dependencyStatus;
    dependencyFiredAt = same ? existing.dependencyFiredAt ?? null : null;
  }
  return {
    executionMode,
    scheduledAt,
    scheduleFiredAt,
    dependencyTaskId,
    dependencyStatus,
    dependencyFiredAt,
  };
}

/**
 * The three error-handling fields, normalized and validated.
 * @returns {{errorHandling: string, errorDelaySec: number, errorCron: string}}
 */
function validErrorFields(input, existing, settings = defaultSettings(), isNew = false) {
  const fallbackHandling = validErrorHandling(isNew
    ? settings.defaultErrorHandling
    : (existing?.errorHandling ?? settings.defaultErrorHandling));
  const fallbackDelay = isNew
    ? settings.defaultErrorDelaySec
    : (existing?.errorDelaySec ?? settings.defaultErrorDelaySec);
  const fallbackCron = isNew
    ? settings.defaultErrorCron
    : (existing?.errorCron ?? settings.defaultErrorCron);
  const errorHandling = validErrorHandling(input.errorHandling, fallbackHandling);
  const hasCron = Object.prototype.hasOwnProperty.call(input, 'errorCron');
  const errorCron = hasCron ? validErrorCron(input.errorCron) : fallbackCron;
  if (errorHandling === 'cron') {
    const checked = inspectCron(errorCron);
    if (!checked.ok) throw codeError('cron-invalid', checked.message);
  }
  return {
    errorHandling,
    errorDelaySec: validErrorDelay(input.errorDelaySec, fallbackDelay),
    errorCron,
  };
}

/**
 * Which parts of a task may be edited in its current status.
 *
 * - `all`   : every field is editable (todo)
 * - `error` : only the three error-handling fields (doing / blocked)
 * - `none`  : nothing is editable (awaiting / done)
 */
export function editScope(task) {
  const status = task?.status;
  if (status === 'todo') return 'all';
  if (status === 'doing') return 'error';
  if (status === 'blocked') return 'error';
  return 'none';
}

/* ------------------------------------------------------------------ rpc */

function reply(rpcId, result) {
  const value = result?.ok === false
    ? { ...result, error: { ...result.error, details: result.error?.details ?? {} } }
    : result;
  return Response.json({ type: 'server-response', rpcId, result: value });
}

function registerRpc(connection, handler) {
  const registry = connection?.fetch;
  if (typeof registry?.register !== 'function') return null;
  return registry.register({
    path: RPC_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
      const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (contentType !== 'application/json') {
        return new Response('content type must be application/json', { status: 415 });
      }
      let message;
      try { message = await request.json(); } catch { return new Response('body is not JSON', { status: 400 }); }
      const rpcId = typeof message?.rpcId === 'string' ? message.rpcId : 'invalid-request';
      const call = message?.payload;
      if (!isRecord(message) || message.type !== 'client-request' || typeof message.rpcId !== 'string'
        || message.method !== RPC_METHOD || !isRecord(call) || typeof call.method !== 'string') {
        return reply(rpcId, { ok: false, error: { code: 'bad-request', message: 'Invalid task request.' } });
      }
      try {
        return reply(rpcId, await handler(call.method, call.payload ?? {}));
      } catch (error) {
        return reply(rpcId, {
          ok: false,
          error: { code: error?.code ?? 'task-failed', message: error?.message ?? '任务操作失败' },
        });
      }
    },
  });
}

/* ---------------------------------------------------------------- handler */

function createHandler(store, ctx, settingsStore) {
  const logger = typeof ctx?.logger === 'function' ? ctx.logger(name) : (ctx?.logger ?? console);
  warnImage = (message) => logger?.warn?.(message);
  const starting = new Set();
  const resuming = new Set();
  const states = new Map();
  const reconciling = new Set();
  const reconcilePending = new Set();
  // Sessions created by startTask, which already have a task of their own.
  const ownSessions = new Set();
  // Sessions auto-collected as tasks; their task fields mirror the session.
  const autoCollected = new Set();
  const autoSyncPending = new Set();
  let autoSyncTimer = null;
  let ownCreating = 0;
  let questionSeq = 0;
  let disposed = false;
  let tickBusy = false;

  function ensureState(sessionId) {
    let state = states.get(sessionId);
    if (!state) {
      state = {
        turnOpen: false,
        endReason: null,
        approvals: new Map(),
        toolQuestions: new Map(),
        waveQuestions: new Map(),
      };
      states.set(sessionId, state);
    }
    return state;
  }

  function approvalDetail(state) {
    let label = '';
    for (const item of state.approvals.values()) {
      label = item.reason ? `${item.toolName}（${item.reason}）` : item.toolName;
      break;
    }
    if (!label) {
      for (const item of state.waveQuestions.values()) {
        if (!item.approval) continue;
        label = item.label;
        break;
      }
    }
    return label ? `等待授权：${label}` : '等待授权';
  }

  function questionDetail(state) {
    let label = '';
    for (const value of state.toolQuestions.values()) {
      if (value) { label = value; break; }
    }
    if (!label) {
      for (const item of state.waveQuestions.values()) {
        if (item.approval || !item.label) continue;
        label = item.label;
        break;
      }
    }
    return label ? `等待回答：${label}` : '等待回答';
  }

  function ingestStateEvent(state, event) {
    const data = event?.data ?? {};
    switch (event?.type) {
      case 'turn/start':
        state.turnOpen = true;
        state.endReason = null;
        break;
      case 'turn/end':
        state.turnOpen = false;
        state.endReason = data.reason ?? { kind: 'error', error: { message: '未知原因' } };
        state.approvals.clear();
        state.toolQuestions.clear();
        state.waveQuestions.clear();
        break;
      case 'approval/asked':
        state.turnOpen = true;
        state.approvals.set(String(data.id ?? 'approval'), {
          toolName: cleanString(data.toolName ?? '未知工具', 120),
          reason: cleanString(data.reason ?? '', 300),
        });
        break;
      case 'approval/decided':
        state.turnOpen = true;
        state.approvals.delete(String(data.id ?? ''));
        break;
      case 'tool/call': {
        state.turnOpen = true;
        const toolName = String(data.name ?? '');
        if (toolName === 'ask_user_question' || toolName.endsWith('/ask_user_question')) {
          state.toolQuestions.set(String(data.callId ?? 'question'), parseQuestionLabel(data.arguments));
        }
        break;
      }
      case 'tool/result': {
        state.turnOpen = true;
        const callId = data.message?.toolCallId;
        if (callId) state.toolQuestions.delete(String(callId));
        break;
      }
      default:
        break;
    }
  }

  function enqueueReconcile(sessionId) {
    if (disposed) return;
    if (reconciling.has(sessionId)) {
      reconcilePending.add(sessionId);
      return;
    }
    reconciling.add(sessionId);
    void (async () => {
      try {
        await reconcileSession(sessionId);
      } catch (error) {
        logger?.warn?.(`[dsh-tasks] reconcile failed: ${String(error?.message ?? error)}`);
      } finally {
        reconciling.delete(sessionId);
        if (reconcilePending.delete(sessionId) && !disposed) enqueueReconcile(sessionId);
      }
    })();
  }

  async function tasksById() {
    return store.list();
  }

  async function availableAgentPresets() {
    const registry = ctx.get?.('agentPresets');
    if (!registry?.list) return null;
    // The Host service's list() returns an array; the remote/client projection
    // exposes the same roster as `{ presets: [...] }`. Accept both shapes.
    const list = await registry.list();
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

  async function assertAgentPresetAvailable(id) {
    if (!id) return;
    let presets;
    try {
      presets = await availableAgentPresets();
    } catch (error) {
      logger?.warn?.(`[dsh-tasks] agent preset list failed: ${String(error?.message ?? error)}`);
      return;
    }
    if (presets === null) return;
    if (!presets.some((preset) => preset.id === id)) {
      throw codeError('agent-preset-unavailable', `所选模式不可用：${id}`);
    }
  }

  function assertPermissionPresetAvailable(id) {
    if (!id) return;
    const service = ctx.get?.('permissionPresets');
    if (!service?.catalog) return;
    let catalog;
    try {
      catalog = service.catalog();
    } catch (error) {
      logger?.warn?.(`[dsh-tasks] permission catalog failed: ${String(error?.message ?? error)}`);
      return;
    }
    const options = Array.isArray(catalog?.defaultOptions)
      ? catalog.defaultOptions
      : (Array.isArray(catalog?.options) ? catalog.options : null);
    if (!options) return;
    if (!options.some((option) => option?.value === id)) {
      throw codeError('permission-unavailable', `所选授权方式不可用：${id}`);
    }
  }

  async function contextGet() {
    const workspaces = [];
    const workspaceRegistry = ctx.get?.('workspaceRegistry');
    if (workspaceRegistry?.list) {
      for (const workspace of workspaceRegistry.list()) {
        workspaces.push({ id: workspace.id, title: workspace.title, path: workspace.path });
      }
    }
    let models = { default: null, groups: [], failures: [] };
    const modelController = ctx.get?.('modelController');
    if (modelController?.catalog) {
      try {
        models = await modelController.catalog();
      } catch (error) {
        models = { default: null, groups: [], failures: [{ id: 'model-controller', name: '模型目录', message: String(error?.message ?? error) }] };
      }
    }
    let permissions = { options: [], defaultOptions: [], defaultPreset: '' };
    const permissionPresets = ctx.get?.('permissionPresets');
    if (permissionPresets?.catalog) {
      try {
        const catalog = permissionPresets.catalog();
        permissions = {
          options: Array.isArray(catalog?.options) ? catalog.options : [],
          defaultOptions: Array.isArray(catalog?.defaultOptions)
            ? catalog.defaultOptions
            : (Array.isArray(catalog?.options) ? catalog.options : []),
          defaultPreset: typeof catalog?.defaultPreset === 'string' ? catalog.defaultPreset : '',
        };
      } catch (error) {
        logger?.warn?.(`[dsh-tasks] permission catalog failed: ${String(error)}`);
      }
    }
    let presets = [];
    try {
      presets = (await availableAgentPresets()) ?? [];
    } catch (error) {
      logger?.warn?.(`[dsh-tasks] agent preset list failed: ${String(error?.message ?? error)}`);
    }
    return { workspaces, models, permissions, presets, limits: { maxFiles: MAX_FILES, maxFileBytes: MAX_FILE_BYTES } };
  }

  function isOrdinarySession(summary) {
    return isRecord(summary)
      && typeof summary.sessionId === 'string'
      && summary.sessionId.length > 0
      && !summary.parentSessionId
      && !summary.origin
      && summary.blank !== true;
  }

  function pendingSessionKind(pendingInput) {
    const values = Array.isArray(pendingInput) ? pendingInput : [];
    if (values.includes('approval')) return 'approval';
    if (values.includes('question')) return 'question';
    return null;
  }

  function importedTitle(summary, workspace, cwd) {
    const projected = summary?.projections?.values?.title;
    if (typeof projected === 'string' && projected.trim()) {
      return cleanString(projected, MAX_TITLE).trim();
    }
    const directory = typeof cwd === 'string' && cwd ? basename(cwd) : '';
    if (directory) return cleanString(directory, MAX_TITLE);
    if (typeof workspace?.path === 'string' && workspace.path) {
      const workspaceDirectory = basename(workspace.path);
      if (workspaceDirectory) return cleanString(workspaceDirectory, MAX_TITLE);
    }
    return '未命名会话';
  }

  async function loadImportContext() {
    const sessionController = requireService(ctx, 'sessionController');
    const workspaceRegistry = requireService(ctx, 'workspaceRegistry');
    const signal = new AbortController().signal;
    const listed = await sessionController.list({}, signal);
    const items = Array.isArray(listed) ? listed : (Array.isArray(listed?.items) ? listed.items : []);
    const archived = new Set(
      Array.isArray(workspaceRegistry.archivedSessionIds) ? workspaceRegistry.archivedSessionIds : [],
    );
    const tasks = await tasksById();
    const bySession = new Map();
    for (const task of tasks) {
      if (task.sessionId && !bySession.has(task.sessionId)) bySession.set(task.sessionId, task);
    }
    return { sessionController, workspaceRegistry, items, archived, bySession, signal };
  }

  async function sessionWorkspace(workspaceRegistry, cwd) {
    if (typeof cwd !== 'string' || !cwd) return null;
    try {
      return (await workspaceRegistry.resolveByPath(cwd)) ?? null;
    } catch {
      return null;
    }
  }

  async function listRunningSessions() {
    const context = await loadImportContext();
    const sessions = [];
    for (const summary of context.items) {
      if (!isOrdinarySession(summary) || context.archived.has(summary.sessionId)) continue;
      if (summary.running !== true) continue;
      let state;
      try {
        state = await context.sessionController.state({ sessionId: summary.sessionId }, context.signal);
      } catch {
        continue;
      }
      if (state?.running !== true) continue;
      const cwd = typeof summary.cwd === 'string' && summary.cwd ? summary.cwd : null;
      const workspace = await sessionWorkspace(context.workspaceRegistry, cwd);
      const existing = context.bySession.get(summary.sessionId) ?? null;
      const disabledReason = existing ? 'already-imported' : workspace ? null : 'workspace-not-found';
      sessions.push({
        sessionId: summary.sessionId,
        title: importedTitle(summary, workspace, cwd),
        workspaceId: workspace?.id ?? null,
        workspaceName: workspace?.title ?? null,
        cwd,
        pending: pendingSessionKind(state?.pendingInput),
        existingTaskId: existing?.id ?? null,
        disabledReason,
      });
    }
    return sessions;
  }

  async function importSessions(payload) {
    if (!Array.isArray(payload?.sessionIds)) throw codeError('bad-request', '无效的会话列表');
    const rawIds = payload.sessionIds;
    if (rawIds.length === 0) return { created: [], skipped: [] };

    const context = await loadImportContext();
    const summaries = new Map();
    for (const summary of context.items) {
      if (isRecord(summary) && typeof summary.sessionId === 'string') {
        summaries.set(summary.sessionId, summary);
      }
    }
    const settings = await settingsStore.get();
    const errorFields = validErrorFields({}, null, settings, true);
    const created = [];
    const skipped = [];

    for (const rawId of rawIds) {
      const sessionId = cleanString(rawId, 200).trim();
      if (!sessionId) {
        skipped.push({ sessionId: cleanString(rawId, 200), reason: 'not-found' });
        continue;
      }
      const summary = summaries.get(sessionId);
      if (!summary) {
        skipped.push({ sessionId, reason: 'not-found' });
        continue;
      }
      if (!isOrdinarySession(summary)) {
        skipped.push({ sessionId, reason: 'not-eligible' });
        continue;
      }
      if (context.archived.has(sessionId)) {
        skipped.push({ sessionId, reason: 'archived' });
        continue;
      }
      if (summary.running !== true) {
        skipped.push({ sessionId, reason: 'not-running' });
        continue;
      }
      if (context.bySession.has(sessionId)) {
        skipped.push({ sessionId, reason: 'already-imported' });
        continue;
      }

      let state;
      try {
        state = await context.sessionController.state({ sessionId }, context.signal);
      } catch {
        skipped.push({ sessionId, reason: 'not-running' });
        continue;
      }
      if (state?.running !== true) {
        skipped.push({ sessionId, reason: 'not-running' });
        continue;
      }

      const cwd = typeof summary.cwd === 'string' && summary.cwd ? summary.cwd : null;
      const workspace = await sessionWorkspace(context.workspaceRegistry, cwd);
      if (!workspace) {
        skipped.push({ sessionId, reason: 'workspace-not-found' });
        continue;
      }

      const now = nowIso();
      const pending = pendingSessionKind(state.pendingInput);
      const liveSession = ctx.get?.('sessions')?.get?.(sessionId);
      const mirror = liveSession ? sessionMirrorFields(liveSession, liveSession.header) : null;
      const title = mirror?.title || importedTitle(summary, workspace, cwd);
      const fields = {
        title,
        description: mirror?.description ?? '',
        workspaceId: workspace.id,
        model: mirror?.model ?? null,
        agentPreset: mirror?.agentPreset ?? null,
        permissionPreset: mirror?.permissionPreset ?? null,
        status: pending ? 'blocked' : 'doing',
        due: null,
        priority: 'normal',
        executionMode: 'manual',
        ...errorFields,
        blockReason: pending,
        blockedDetail: pending === 'approval' ? '等待授权' : pending === 'question' ? '等待回答' : null,
        blockedAt: pending ? now : null,
        autoReplyAt: null,
        files: [],
        sessionId,
        importedSession: true,
        lastError: null,
        startedAt: now,
        awaitingAt: null,
        confirmedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      const outcome = await store.mutate((data) => {
        if (data.tasks.some((task) => task.sessionId === sessionId)) {
          return { created: false, reason: 'already-imported' };
        }
        const task = normalizeTask(fields);
        data.tasks.push(task);
        return { created: true, task: summarize(task) };
      });
      if (outcome.created) {
        created.push(outcome.task);
        autoCollected.add(sessionId);
      }
      else skipped.push({ sessionId, reason: outcome.reason });
    }

    return { created, skipped };
  }

  async function saveTask(payload) {
    const input = isRecord(payload?.task) ? payload.task : payload;
    if (!isRecord(input)) throw codeError('bad-request', '无效的任务数据');
    const existing = typeof input.id === 'string' && input.id ? await store.get(input.id) : null;
    const scope = existing ? editScope(existing) : 'all';
    if (scope === 'none') {
      throw codeError('task-not-editable', '当前状态的任务不可编辑');
    }
    const settings = await settingsStore.get();
    const isNew = !existing;
    const error = validErrorFields(input, existing, settings, isNew);

    // A task that is running or blocked by an error only accepts the three
    // error-handling fields; every other field keeps its current value.
    if (scope === 'error') {
      let saved;
      saved = await store.mutate((data) => {
        const now = nowIso();
        const target = data.tasks.find((task) => task.id === existing.id);
        if (!target) throw codeError('task-not-found', '任务不存在或已被删除');
        const liveScope = editScope(target);
        if (liveScope === 'none') throw codeError('task-not-editable', '当前状态的任务不可编辑');
        Object.assign(target, error, { updatedAt: now });
        if (target.status === 'blocked' && target.blockReason === 'error') {
          target.autoReplyAt = computeAutoReplyAt(target);
        }
        saved = { ...target, files: target.files.map((file) => ({ ...file })) };
        return saved;
      });
      return { task: saved };
    }

    const title = cleanString(input.title, MAX_TITLE).trim();
    if (!title) throw codeError('title-required', '请填写任务标题');
    const workspaceId = cleanString(input.workspaceId, 200).trim();
    if (!workspaceId) throw codeError('workspace-required', '请选择一个工作区');
    const workspaceRegistry = ctx.get?.('workspaceRegistry');
    if (workspaceRegistry?.get && !workspaceRegistry.get(workspaceId)) {
      throw codeError('workspace-not-found', '所选工作区不存在，请重新选择');
    }
    const exec = validExecutionFields(input, existing, settings, isNew);
    if (exec.executionMode === 'dependency') {
      if (existing && exec.dependencyTaskId === existing.id) {
        throw codeError('dependency-self', '任务不能依赖自己');
      }
      const target = await store.get(exec.dependencyTaskId);
      if (!target) throw codeError('dependency-not-found', '依赖的任务不存在，请重新选择');
    }
    const rawFiles = Array.isArray(input.files) ? input.files : input.images;
    const validFiles = validateIncomingFiles(rawFiles);
    const { entries: files, written } = await writeTaskFiles(validFiles);
    const hasModel = Object.prototype.hasOwnProperty.call(input, 'model');
    const model = hasModel
      ? normalizeModel(input.model)
      : (isNew ? defaultModelFor(settings) : (existing?.model ?? null));
    const hasAgentPreset = Object.prototype.hasOwnProperty.call(input, 'agentPreset');
    const agentPreset = hasAgentPreset
      ? (normalizeAgentPreset(input.agentPreset) ?? DEFAULT_AGENT_PRESET)
      : (isNew
          ? (normalizeAgentPreset(settings.defaultAgentPreset) ?? DEFAULT_AGENT_PRESET)
          : (existing?.agentPreset ?? DEFAULT_AGENT_PRESET));
    if (isNew || !existing || agentPreset !== existing.agentPreset) {
      await assertAgentPresetAvailable(agentPreset);
    }
    const hasPermissionPreset = Object.prototype.hasOwnProperty.call(input, 'permissionPreset');
    const explicitPermissionPreset = typeof input.permissionPreset === 'string' && input.permissionPreset.trim()
      ? cleanString(input.permissionPreset, 120).trim()
      : null;
    const permissionPreset = hasPermissionPreset
      ? explicitPermissionPreset
      : (isNew
          ? (cleanString(settings.defaultPermissionPreset, 120).trim() || null)
          : (existing?.permissionPreset ?? null));
    const fields = {
      title,
      description: cleanString(input.description, MAX_DESCRIPTION),
      workspaceId,
      model,
      agentPreset,
      permissionPreset,
      due: validDue(input.due),
      priority: PRIORITIES.includes(input.priority) ? input.priority : 'normal',
      ...exec,
      ...error,
      files,
    };
    let saved;
    try {
      saved = await store.mutate((data) => {
        const now = nowIso();
        if (existing) {
          const target = data.tasks.find((task) => task.id === existing.id);
          if (!target) throw codeError('task-not-found', '任务不存在或已被删除');
          const liveScope = editScope(target);
          if (liveScope === 'none') throw codeError('task-not-editable', '当前状态的任务不可编辑');
          Object.assign(target, fields, { updatedAt: now });
          if (target.status === 'blocked' && target.blockReason === 'error') {
            target.autoReplyAt = computeAutoReplyAt(target);
          }
          saved = { ...target, files: target.files.map((file) => ({ ...file })) };
          return saved;
        }
        const task = normalizeTask({ ...fields, id: newTaskId(), status: 'todo', createdAt: now, updatedAt: now });
        data.tasks.push(task);
        saved = { ...task, files: task.files.map((file) => ({ ...file })) };
        return saved;
      });
    } catch (error) {
      await Promise.all(written.map((file) => rm(file, { force: true }).catch(() => undefined)));
      throw error;
    }
    if (existing) {
      const keep = new Set(files.map((file) => file.id));
      await removeFileFiles(existing.files.filter((file) => !keep.has(file.id)));
    }
    return { task: saved };
  }

  async function startTask(payload) {
    const id = cleanString(payload?.id, 120);
    if (!id) throw codeError('bad-request', '缺少任务 id');
    if (starting.has(id)) throw codeError('task-starting', '任务正在启动中');
    const task = await store.get(id);
    if (!task) throw codeError('task-not-found', '任务不存在或已被删除');
    if (task.status !== 'todo') throw codeError('task-not-todo', '只有待办状态的任务可以开始执行');
    // Re-check after the await: two concurrent clicks both pass the first
    // check before either reaches this point, and each would create a Session.
    if (starting.has(id)) throw codeError('task-starting', '任务正在启动中');
    const workspaceRegistry = requireService(ctx, 'workspaceRegistry');
    const workspace = workspaceRegistry.get?.(task.workspaceId);
    if (!workspace) throw codeError('workspace-not-found', '任务所属工作区不存在，请重新选择工作区');
    const sessionController = requireService(ctx, 'sessionController');
    starting.add(id);
    let sessionId = null;
    try {
      await assertAgentPresetAvailable(task.agentPreset);
      // Any session created while this counter is raised belongs to this task;
      // auto-collect must not add a second task for it.
      ownCreating += 1;
      let created;
      try {
        created = await sessionController.create({
          workspaceId: task.workspaceId,
          ...(task.agentPreset ? { agentPreset: task.agentPreset } : {}),
        });
      } finally {
        ownCreating -= 1;
      }
      sessionId = created.sessionId;
      ownSessions.add(sessionId);
      const claimed = await store.mutate((data) => {
        const target = data.tasks.find((item) => item.id === id);
        if (!target) throw codeError('task-not-found', '任务不存在或已被删除');
        if (target.status !== 'todo') throw codeError('task-not-todo', '任务状态已变化，请刷新后重试');
        const now = nowIso();
        Object.assign(target, {
          status: 'doing',
          sessionId,
          startedAt: now,
          updatedAt: now,
          awaitingAt: null,
          confirmedAt: null,
          completedAt: null,
          lastError: null,
          blockReason: null,
          blockedDetail: null,
          blockedAt: null,
          autoReplyAt: null,
          scheduleFiredAt: target.executionMode === 'schedule' ? (target.scheduleFiredAt ?? now) : target.scheduleFiredAt,
          dependencyFiredAt: target.executionMode === 'dependency' ? (target.dependencyFiredAt ?? now) : target.dependencyFiredAt,
        });
        return { ...target, files: target.files.map((file) => ({ ...file })) };
      });
      try {
        if (claimed.model) await applyModelSelection(ctx, sessionId, claimed.model);
        if (claimed.permissionPreset) applyPermissionPreset(ctx, sessionId, claimed.permissionPreset);
        try {
          await sessionController.rename({ sessionId, title: claimed.title.slice(0, 120) });
        } catch (error) {
          logger?.warn?.(`[dsh-tasks] rename failed: ${String(error?.message ?? error)}`);
        }
        const files = await readTaskFiles(claimed.files);
        if (files.length !== claimed.files.length) {
          throw codeError('file-missing', '任务附件文件缺失，请编辑任务重新上传附件');
        }
        const abort = new AbortController();
        const content = [{ type: 'text', text: buildPromptText(claimed) }];
        for (const file of files) {
          if (IMAGE_TYPES.has(file.mediaType)) {
            content.push({ type: 'image', mediaType: file.mediaType, data: file.data, name: file.name });
          } else {
            const receiptId = await stageFileAttachment(ctx, sessionId, file, abort.signal);
            content.push({ type: 'file', receiptId });
          }
        }
        await sessionController.prompt({
          requestId: `task-${randomUUID()}`,
          sessionId,
          mode: 'queue',
          content,
        }, abort.signal);
      } catch (error) {
        const message = error?.message ?? String(error);
        const reverted = await store.mutate((data) => {
          const target = data.tasks.find((item) => item.id === id);
          if (!target || target.sessionId !== sessionId || target.status !== 'doing') return null;
          Object.assign(target, {
            status: 'todo',
            lastError: message,
            blockReason: null,
            blockedDetail: null,
            blockedAt: null,
            autoReplyAt: null,
            updatedAt: nowIso(),
          });
          return true;
        }).catch((cause) => {
          logger?.warn?.(`[dsh-tasks] revert failed: ${String(cause)}`);
          return null;
        });
        if (reverted) void triggerDependents(id, 'todo');
        throw error;
      }
      void triggerDependents(id, 'doing');
      const fresh = await store.get(id);
      return { task: fresh ? summarize(fresh) : null };
    } finally {
      starting.delete(id);
    }
  }

  async function stopTask(payload) {
    const id = cleanString(payload?.id, 120);
    const task = await store.get(id);
    if (!task) throw codeError('task-not-found', '任务不存在或已被删除');
    if (task.status !== 'doing' && task.status !== 'blocked') {
      throw codeError('task-not-running', '任务当前不在进行中或阻塞中');
    }
    const sessionId = task.sessionId;
    const result = await store.mutate((data) => {
      const target = data.tasks.find((item) => item.id === id);
      if (!target || (target.status !== 'doing' && target.status !== 'blocked') || target.sessionId !== sessionId) {
        return null;
      }
      const previous = target.status;
      Object.assign(target, {
        status: 'todo',
        lastError: null,
        blockReason: null,
        blockedDetail: null,
        blockedAt: null,
        autoReplyAt: null,
        updatedAt: nowIso(),
      });
      return { previous, task: { ...target, files: target.files.map((file) => ({ ...file })) } };
    });
    if (result) {
      if (sessionId) {
        try {
          const sessionController = ctx.get?.('sessionController');
          if (sessionController?.cancel) await sessionController.cancel({ sessionId });
        } catch (error) {
          if (error?.code !== 'session/not-found') {
            logger?.warn?.(`[dsh-tasks] session cancel failed: ${String(error?.message ?? error)}`);
          }
        }
      }
      if (result.previous !== 'todo') void triggerDependents(id, 'todo');
    }
    return { task: result ? summarize(result.task) : null };
  }

  async function resumeTask(payload) {
    const id = cleanString(payload?.id, 120);
    if (!id) throw codeError('bad-request', '缺少任务 id');
    if (resuming.has(id)) throw codeError('task-resuming', '任务正在继续中');
    const task = await store.get(id);
    if (!task) throw codeError('task-not-found', '任务不存在或已被删除');
    if (task.status !== 'blocked') throw codeError('task-not-blocked', '只有阻塞状态的任务可以继续');
    if (task.blockReason !== 'error') {
      throw codeError('task-waiting-input', '任务正在等待授权或回答，请在会话中处理');
    }
    if (!task.sessionId) throw codeError('session-missing', '任务没有可继续的会话，请重新开始执行');
    const sessionController = requireService(ctx, 'sessionController');
    resuming.add(id);
    try {
      const claimed = await store.mutate((data) => {
        const target = data.tasks.find((item) => item.id === id);
        if (!target) throw codeError('task-not-found', '任务不存在或已被删除');
        if (target.status !== 'blocked') throw codeError('task-not-blocked', '任务状态已变化，请刷新后重试');
        if (target.blockReason !== 'error') {
          throw codeError('task-waiting-input', '任务正在等待授权或回答，请在会话中处理');
        }
        if (!target.sessionId) throw codeError('session-missing', '任务没有可继续的会话，请重新开始执行');
        Object.assign(target, {
          status: 'doing',
          blockReason: null,
          blockedDetail: null,
          blockedAt: null,
          autoReplyAt: null,
          lastError: null,
          updatedAt: nowIso(),
        });
        return true;
      });
      if (!claimed) throw codeError('task-not-blocked', '任务状态已变化，请刷新后重试');
      try {
        const abort = new AbortController();
        await sessionController.prompt({
          requestId: `task-resume-${randomUUID()}`,
          sessionId: task.sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: AUTO_REPLY_TEXT }],
        }, abort.signal);
      } catch (error) {
        const message = error?.message ?? String(error);
        await store.mutate((data) => {
          const target = data.tasks.find((item) => item.id === id);
          if (!target || target.sessionId !== task.sessionId || target.status !== 'doing') return;
          const now = nowIso();
          Object.assign(target, {
            status: 'blocked',
            blockReason: 'error',
            blockedDetail: message,
            lastError: message,
            blockedAt: now,
            autoReplyAt: computeAutoReplyAt(target, Date.now()),
            updatedAt: now,
          });
        }).catch((cause) => logger?.warn?.(`[dsh-tasks] resume revert failed: ${String(cause)}`));
        throw error;
      }
      void triggerDependents(id, 'doing');
      const fresh = await store.get(id);
      return { task: fresh ? summarize(fresh) : null };
    } finally {
      resuming.delete(id);
    }
  }

  async function confirmTask(payload) {
    const id = cleanString(payload?.id, 120);
    const result = await store.mutate((data) => {
      const target = data.tasks.find((item) => item.id === id);
      if (!target) throw codeError('task-not-found', '任务不存在或已被删除');
      if (target.status !== 'awaiting') throw codeError('task-not-awaiting', '只有待确认状态的任务可以确认完成');
      const now = nowIso();
      Object.assign(target, {
        status: 'done',
        confirmedAt: now,
        completedAt: now,
        updatedAt: now,
        lastError: null,
        blockReason: null,
        blockedDetail: null,
        blockedAt: null,
        autoReplyAt: null,
      });
      return { ...target, files: target.files.map((file) => ({ ...file })) };
    });
    void triggerDependents(id, 'done');
    return { task: summarize(result) };
  }

  async function deleteTask(payload) {
    const id = cleanString(payload?.id, 120);
    const removed = await store.mutate((data) => {
      const target = data.tasks.find((item) => item.id === id);
      if (!target) return null;
      if (target.status === 'doing' || target.status === 'blocked') {
        throw codeError('task-locked', '任务正在执行或阻塞中，请先停止执行再删除');
      }
      data.tasks = data.tasks.filter((item) => item.id !== id);
      return { ...target, files: target.files.map((file) => ({ ...file })) };
    });
    if (removed) await removeFileFiles(removed.files);
    return { deleted: Boolean(removed) };
  }

  async function reconcileSession(sessionId) {
    const state = states.get(sessionId);
    if (!state) return;
    const task = (await store.list()).find((item) => item.sessionId === sessionId);
    if (!task) {
      states.delete(sessionId);
      return;
    }
    if (task.status !== 'doing' && task.status !== 'blocked') {
      state.endReason = null;
      return;
    }
    let patch = null;
    const pendingApproval = state.approvals.size > 0
      || [...state.waveQuestions.values()].some((item) => item.approval);
    const pendingAny = state.approvals.size > 0
      || state.toolQuestions.size > 0
      || state.waveQuestions.size > 0;
    if (state.turnOpen) {
      if (pendingAny) {
        const reason = pendingApproval ? 'approval' : 'question';
        const detail = pendingApproval ? approvalDetail(state) : questionDetail(state);
        if (task.status !== 'blocked' || task.blockReason !== reason || task.blockedDetail !== detail) {
          patch = {
            status: 'blocked',
            blockReason: reason,
            blockedDetail: detail,
            blockedAt: task.status === 'blocked' && task.blockReason === reason && task.blockedAt
              ? task.blockedAt
              : nowIso(),
            autoReplyAt: null,
            lastError: null,
          };
        }
      } else if (task.status === 'blocked') {
        patch = {
          status: 'doing',
          blockReason: null,
          blockedDetail: null,
          blockedAt: null,
          autoReplyAt: null,
          lastError: null,
        };
      }
      state.endReason = null;
    } else if (state.endReason) {
      const reason = state.endReason;
      state.endReason = null;
      if (reason.kind === 'completed') {
        patch = {
          status: 'awaiting',
          awaitingAt: nowIso(),
          blockReason: null,
          blockedDetail: null,
          blockedAt: null,
          autoReplyAt: null,
          lastError: null,
        };
      } else {
        const message = describeTurnFailure(reason);
        patch = {
          status: 'blocked',
          blockReason: 'error',
          blockedDetail: message,
          blockedAt: nowIso(),
          lastError: message,
          autoReplyAt: computeAutoReplyAt(task, Date.now()),
        };
      }
    }
    if (!patch) return;
    const transition = await store.mutate((data) => {
      const target = data.tasks.find((item) => item.id === task.id);
      if (!target || target.sessionId !== sessionId) return null;
      if (target.status !== 'doing' && target.status !== 'blocked') return null;
      const previous = target.status;
      Object.assign(target, patch, { updatedAt: nowIso() });
      return { id: target.id, previous, status: target.status };
    });
    if (transition && transition.status !== transition.previous) {
      void triggerDependents(transition.id, transition.status);
    }
  }

  async function markAutoStartFailed(taskId, error) {
    const message = error?.message ?? String(error);
    await store.mutate((data) => {
      const target = data.tasks.find((item) => item.id === taskId);
      if (!target || target.status !== 'todo') return;
      target.lastError = message;
      target.updatedAt = nowIso();
    }).catch(() => undefined);
    logger?.warn?.(`[dsh-tasks] automatic start failed: ${message}`);
  }

  async function triggerDependents(taskId, status) {
    try {
      const tasks = await store.list();
      for (const task of tasks) {
        if (task.status !== 'todo' || task.executionMode !== 'dependency') continue;
        if (task.dependencyTaskId !== taskId || task.dependencyStatus !== status || task.dependencyFiredAt) continue;
        const claimed = await store.mutate((data) => {
          const target = data.tasks.find((item) => item.id === task.id);
          if (!target || target.status !== 'todo' || target.executionMode !== 'dependency') return false;
          if (target.dependencyTaskId !== taskId || target.dependencyStatus !== status || target.dependencyFiredAt) {
            return false;
          }
          const now = nowIso();
          target.dependencyFiredAt = now;
          target.updatedAt = now;
          return true;
        });
        if (!claimed) continue;
        try {
          await startTask({ id: task.id });
        } catch (error) {
          await markAutoStartFailed(task.id, error);
        }
      }
    } catch (error) {
      logger?.warn?.(`[dsh-tasks] dependency trigger failed: ${String(error?.message ?? error)}`);
    }
  }

  async function tick() {
    if (disposed || tickBusy) return;
    tickBusy = true;
    try {
      const nowMs = Date.now();
      const tasks = await store.list();
      for (const task of tasks) {
        if (disposed) return;
        if (
          task.status === 'blocked'
          && task.blockReason === 'error'
          && task.autoReplyAt
          && Date.parse(task.autoReplyAt) <= nowMs
        ) {
          if (!task.sessionId || resuming.has(task.id) || starting.has(task.id)) continue;
          try {
            await resumeTask({ id: task.id });
          } catch (error) {
            logger?.warn?.(`[dsh-tasks] automatic resume failed: ${String(error?.message ?? error)}`);
          }
          continue;
        }
        if (
          task.status !== 'todo'
          || task.executionMode !== 'schedule'
          || !task.scheduledAt
          || task.scheduleFiredAt
        ) continue;
        const due = Date.parse(task.scheduledAt);
        if (!Number.isFinite(due) || due > nowMs) continue;
        if (starting.has(task.id)) continue;
        const fired = await store.mutate((data) => {
          const target = data.tasks.find((item) => item.id === task.id);
          if (
            !target
            || target.status !== 'todo'
            || target.executionMode !== 'schedule'
            || !target.scheduledAt
            || target.scheduleFiredAt
          ) return false;
          const now = nowIso();
          target.scheduleFiredAt = now;
          target.updatedAt = now;
          return true;
        });
        if (!fired) continue;
        try {
          await startTask({ id: task.id });
        } catch (error) {
          await markAutoStartFailed(task.id, error);
        }
      }
    } catch (error) {
      logger?.warn?.(`[dsh-tasks] scheduler tick failed: ${String(error?.message ?? error)}`);
    } finally {
      tickBusy = false;
    }
  }

  async function handle(method, payload) {
    switch (method) {
      case 'state.get': {
        const tasks = sortTasks(await tasksById()).map(summarize);
        return { ok: true, value: { tasks } };
      }
      case 'context.get': {
        return { ok: true, value: await contextGet() };
      }
      case 'settings.get': {
        return { ok: true, value: { settings: await settingsStore.get() } };
      }
      case 'settings.save': {
        const input = isRecord(payload?.settings) ? payload.settings : payload;
        const candidate = normalizeSettings(input);
        await assertAgentPresetAvailable(candidate.defaultAgentPreset);
        assertPermissionPresetAvailable(candidate.defaultPermissionPreset);
        const saved = await settingsStore.save(input);
        return { ok: true, value: { settings: saved } };
      }
      case 'task.get': {
        const task = await store.get(cleanString(payload?.id, 120));
        if (!task) throw codeError('task-not-found', '任务不存在或已被删除');
        return { ok: true, value: { task: { ...task, files: await readTaskFiles(task.files) } } };
      }
      case 'task.save':
        return { ok: true, value: await saveTask(payload) };
      case 'task.start':
        return { ok: true, value: await startTask(payload) };
      case 'task.stop':
        return { ok: true, value: await stopTask(payload) };
      case 'task.resume':
        return { ok: true, value: await resumeTask(payload) };
      case 'task.confirm':
        return { ok: true, value: await confirmTask(payload) };
      case 'task.delete':
        return { ok: true, value: await deleteTask(payload) };
      case 'session.listRunning': {
        return { ok: true, value: { sessions: await listRunningSessions() } };
      }
      case 'session.import':
        return { ok: true, value: await importSessions(payload) };
      case 'cron.inspect': {
        const expression = cleanString(payload?.expression, 120).trim();
        const checked = inspectCron(expression);
        if (!checked.ok) {
          return { ok: true, value: { ok: false, message: checked.message } };
        }
        return {
          ok: true,
          value: { ok: true, next: checked.next, nextIso: new Date(checked.next).toISOString() },
        };
      }
      default:
        return { ok: false, error: { code: 'unknown-endpoint', message: `Unknown endpoint: ${method}` } };
    }
  }

  function onSessionEventHandler() {
    const relevant = new Set(['turn/start', 'turn/end', 'approval/asked', 'approval/decided', 'tool/call', 'tool/result']);
    const mirrorRelevant = new Set([
      'session/title', 'user/message', 'model/selection', 'request/header',
      'permission/preset', 'sandbox/mode', 'approval/policy',
    ]);
    return (session, event) => {
      if (!event?.type) return;
      const sessionId = session?.id;
      if (typeof sessionId !== 'string') return;
      if (autoCollected.has(sessionId) && mirrorRelevant.has(event.type)) scheduleAutoSync(sessionId);
      if (!relevant.has(event.type)) return;
      const state = ensureState(sessionId);
      ingestStateEvent(state, event);
      enqueueReconcile(sessionId);
    };
  }

  function onUserQuestionRequest() {
    return (request, next) => {
      const sessionId = request?.agent?.session?.id ?? request?.session?.id;
      if (typeof sessionId !== 'string') return next();
      const questions = Array.isArray(request?.questions) ? request.questions : [];
      const isApproval = questions.some((question) => question?.intent?.kind === 'approval');
      const label = cleanString(questions[0]?.question ?? '', 240).trim();
      const state = ensureState(sessionId);
      const key = `q${++questionSeq}`;
      state.waveQuestions.set(key, { approval: isApproval, label });
      enqueueReconcile(sessionId);
      const finish = () => {
        const current = states.get(sessionId);
        if (!current) return;
        current.waveQuestions.delete(key);
        enqueueReconcile(sessionId);
      };
      return Promise.resolve().then(() => next()).then(
        (value) => { finish(); return value; },
        (error) => { finish(); throw error; },
      );
    };
  }

  /**
   * Read the live session's title, model, permission and preset so an
   * auto-collected task describes the real session instead of blank defaults.
   */
  function sessionMirrorFields(session, header) {
    let values = {};
    try {
      const snapshot = ctx.get?.('sessionProjections')?.getProjections?.(session, ['title', 'modelSelection', 'permissions']);
      if (isRecord(snapshot?.values)) values = snapshot.values;
    } catch {
      values = {};
    }
    const fields = mirrorFieldsFromValues(values);
    let description = '';
    try {
      const input = ctx.get?.('sessionTitle')?.titleInputOf?.(session);
      const text = input?.first?.text;
      if (typeof text === 'string') description = cleanString(text, MAX_DESCRIPTION);
    } catch {
      description = '';
    }
    return {
      ...fields,
      description,
      agentPreset: normalizeAgentPreset(header?.agentPreset),
    };
  }

  function mirrorFieldsFromValues(values) {
    const title = typeof values.title === 'string' ? cleanString(values.title, MAX_TITLE).trim() : '';
    const selection = values.modelSelection?.next ?? values.modelSelection?.lastUsed ?? null;
    const permission = typeof values.permissions?.currentValue === 'string' ? values.permissions.currentValue : '';
    let permissionPreset = null;
    if (permission) {
      try {
        const catalog = ctx.get?.('permissionPresets')?.catalog?.();
        const options = Array.isArray(catalog?.defaultOptions) ? catalog.defaultOptions : catalog?.options;
        if (Array.isArray(options) && options.some((option) => option?.value === permission)) {
          permissionPreset = permission;
        }
      } catch {
        permissionPreset = null;
      }
    }
    return {
      title,
      description: '',
      model: normalizeModel(selection),
      agentPreset: null,
      permissionPreset,
    };
  }

  function userMessageText(content) {
    if (!Array.isArray(content)) return '';
    return content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
  }

  /**
   * Mirror fields for a session that is not live (e.g. an auto-collected task
   * from a previous DSH run). Uses the cold-safe projection and history reads.
   */
  async function coldSessionMirrorFields(sessionId) {
    const controller = ctx.get?.('sessionController');
    if (!controller?.projections) return null;
    const signal = new AbortController().signal;
    let baseline;
    try {
      baseline = await controller.projections({ sessionId }, signal);
    } catch {
      return null;
    }
    const values = isRecord(baseline?.values) ? baseline.values : {};
    const fields = mirrorFieldsFromValues(values);
    if (typeof controller.events !== 'function') return fields;
    try {
      let beforeSeq;
      let first = null;
      for (let page = 0; page < 20; page++) {
        const result = await controller.events({
          address: { kind: 'session', sessionId },
          ...(beforeSeq === undefined ? {} : { beforeSeq }),
          maxMessages: 200,
        }, signal);
        const records = Array.isArray(result?.records) ? result.records : [];
        for (const record of records) {
          const event = record?.event;
          if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue;
          if (typeof event.seq !== 'number') continue;
          const text = userMessageText(event.data?.content);
          if (text && (!first || event.seq < first.seq)) first = { seq: event.seq, text };
        }
        if (!result?.hasMore || records.length === 0) break;
        const earliest = records[0]?.event?.seq;
        if (typeof earliest !== 'number' || earliest === beforeSeq) break;
        beforeSeq = earliest;
      }
      if (first) fields.description = cleanString(first.text, MAX_DESCRIPTION);
    } catch {
      // Description is best-effort; title/model/presets still apply.
    }
    return fields;
  }

  function sameModel(left, right) {
    return Boolean(left) && Boolean(right)
      && left.provider === right.provider
      && left.model === right.model
      && (left.reasoningEffort ?? '') === (right.reasoningEffort ?? '');
  }

  function mirrorPatch(task, fields) {
    const patch = {};
    if (fields.title && fields.title !== task.title) patch.title = fields.title;
    // Description is filled once and never overwrites a user edit.
    if (fields.description && !task.description) patch.description = fields.description;
    if (fields.model && !sameModel(task.model, fields.model)) patch.model = fields.model;
    if (fields.agentPreset && fields.agentPreset !== task.agentPreset) patch.agentPreset = fields.agentPreset;
    if (fields.permissionPreset && fields.permissionPreset !== task.permissionPreset) {
      patch.permissionPreset = fields.permissionPreset;
    }
    return patch;
  }

  function scheduleAutoSync(sessionId) {
    if (disposed) return;
    autoSyncPending.add(sessionId);
    if (autoSyncTimer) return;
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      const ids = [...autoSyncPending];
      autoSyncPending.clear();
      for (const id of ids) void syncAutoCollectedTask(id);
    }, 0);
  }

  async function syncAutoCollectedTask(sessionId) {
    if (disposed || !autoCollected.has(sessionId)) return;
    const session = ctx.get?.('sessions')?.get?.(sessionId);
    if (!session) return;
    const tasks = await store.list();
    const task = tasks.find((item) => item.sessionId === sessionId);
    if (!task) {
      autoCollected.delete(sessionId);
      return;
    }
    // Once the user stops/completes the task it is theirs to edit, not a mirror.
    if (task.status === 'todo' || task.status === 'done') {
      autoCollected.delete(sessionId);
      return;
    }
    const fields = sessionMirrorFields(session, session.header);
    const patch = mirrorPatch(task, fields);
    if (Object.keys(patch).length === 0) return;
    try {
      await store.mutate((data) => {
        const target = data.tasks.find((item) => item.sessionId === sessionId);
        if (!target || target.status === 'todo' || target.status === 'done') return;
        Object.assign(target, patch, { updatedAt: nowIso() });
      });
    } catch (error) {
      warn(`[dsh-tasks] auto-collect sync failed for session ${sessionId}: ${String(error)}`);
    }
  }

  /**
   * Session-linked tasks created before this version (or by session.import)
   * start with blank fields. Fill them from the live session once on load and
   * keep them in the mirror set so later title/model changes follow along.
   */
  async function adoptLinkedTasks() {
    if (disposed) return;
    let tasks;
    try {
      tasks = await store.list();
    } catch {
      return;
    }
    const sessions = ctx.get?.('sessions');
    const patches = new Map();
    for (const task of tasks) {
      if (!task.importedSession || !task.sessionId) continue;
      if (task.status === 'todo' || task.status === 'done') continue;
      if (patches.has(task.sessionId)) continue;
      const live = sessions?.get?.(task.sessionId);
      const fields = live
        ? sessionMirrorFields(live, live.header)
        : await coldSessionMirrorFields(task.sessionId);
      if (!fields) continue;
      autoCollected.add(task.sessionId);
      const patch = mirrorPatch(task, fields);
      if (Object.keys(patch).length > 0) patches.set(task.sessionId, patch);
    }
    if (patches.size === 0) return;
    try {
      await store.mutate((data) => {
        for (const task of data.tasks) {
          const patch = task.sessionId ? patches.get(task.sessionId) : null;
          if (!patch) continue;
          if (task.status === 'todo' || task.status === 'done') continue;
          Object.assign(task, patch, { updatedAt: nowIso() });
        }
      });
    } catch (error) {
      warn(`[dsh-tasks] linked task sync failed: ${String(error)}`);
    }
  }

  /**
   * Auto-collect a freshly created main session as a task in "doing" status.
   * The setting is read when the session appears, so turning it on only
   * affects sessions created afterwards.
   */
  async function autoCollectSession(session, header) {
    if (disposed) return;
    const sessionId = session?.id;
    if (typeof sessionId !== 'string' || !sessionId) return;
    if (ownSessions.has(sessionId)) return;
    let settings;
    try {
      settings = await settingsStore.get();
    } catch (error) {
      warn(`[dsh-tasks] auto-collect could not read settings: ${String(error)}`);
      return;
    }
    if (settings?.autoCollect !== true) return;
    const existing = await store.list();
    if (existing.some((task) => task.sessionId === sessionId)) return;
    const workspaceRegistry = ctx.get?.('workspaceRegistry');
    if (!workspaceRegistry) return;
    const cwd = typeof header?.cwd === 'string' && header.cwd ? header.cwd : null;
    let workspace = null;
    try {
      workspace = await sessionWorkspace(workspaceRegistry, cwd);
    } catch (error) {
      warn(`[dsh-tasks] auto-collect could not resolve workspace for session ${sessionId}: ${String(error)}`);
      return;
    }
    if (!workspace) {
      warn(`[dsh-tasks] auto-collect skipped session ${sessionId}: workspace not found`);
      return;
    }
    const now = nowIso();
    const errorFields = validErrorFields({}, null, settings, true);
    const mirror = sessionMirrorFields(session, header);
    const fields = {
      title: mirror.title || '未命名会话',
      description: mirror.description,
      workspaceId: workspace.id,
      model: mirror.model,
      agentPreset: mirror.agentPreset,
      permissionPreset: mirror.permissionPreset,
      status: 'doing',
      due: null,
      priority: 'normal',
      executionMode: 'manual',
      ...errorFields,
      blockReason: null,
      blockedDetail: null,
      blockedAt: null,
      autoReplyAt: null,
      files: [],
      sessionId,
      importedSession: true,
      lastError: null,
      startedAt: now,
      awaitingAt: null,
      confirmedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    try {
      let created = false;
      await store.mutate((data) => {
        if (data.tasks.some((task) => task.sessionId === sessionId)) return;
        data.tasks.push(normalizeTask(fields));
        created = true;
      });
      if (created) {
        autoCollected.add(sessionId);
        scheduleAutoSync(sessionId);
      }
    } catch (error) {
      warn(`[dsh-tasks] auto-collect failed for session ${sessionId}: ${String(error)}`);
    }
  }

  function onSessionCreatedHandler() {
    return (session) => {
      const sessionId = session?.id;
      if (typeof sessionId !== 'string' || !sessionId) return;
      if (ownCreating > 0) {
        ownSessions.add(sessionId);
        return;
      }
      const header = session?.header;
      if (!isRecord(header)) return;
      // Subagent and side conversations are not main sessions.
      if (header.origin === 'subagent' || header.origin === 'side') return;
      // Resuming a stored session also emits session/created; only a session
      // with no events yet is a newly created one.
      if (typeof session.seq === 'number' && session.seq > 0) return;
      setTimeout(() => {
        if (disposed) return;
        void autoCollectSession(session, header);
      }, 0);
    };
  }

  function dispose() {
    disposed = true;
    states.clear();
    reconciling.clear();
    reconcilePending.clear();
    ownSessions.clear();
    autoCollected.clear();
    autoSyncPending.clear();
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
  }

  return { handle, onSessionEventHandler, onSessionCreatedHandler, onUserQuestionRequest, adoptLinkedTasks, tick, dispose };
}

/* ------------------------------------------------------------------- boot */

export function apply(ctx) {
  const logger = typeof ctx?.logger === 'function' ? ctx.logger(name) : (ctx?.logger ?? console);
  const warn = (message) => logger?.warn?.(message);
  const store = createStore(warn);
  const settingsStore = createSettingsStore();

  // A task left in "doing" from a previous process can never receive its
  // turn/end event, so return it to "todo" with a note when the plugin loads.
  // Tasks whose live Agent survived (e.g. the plugin was reloaded in-place)
  // are left alone so their turn/end still completes them.
  const recovery = store.mutate((data) => {
    const agents = ctx.get?.('agents');
    const now = nowIso();
    for (const task of data.tasks) {
      const live = task.sessionId && agents?.get?.(task.sessionId);
      if (task.status === 'doing') {
        if (live) continue;
        if (task.importedSession) {
          const message = '上次执行被 DSH 重启中断，可继续或重新开始。';
          task.status = 'blocked';
          task.blockReason = 'error';
          task.blockedDetail = message;
          task.lastError = message;
          task.blockedAt = now;
          task.autoReplyAt = computeAutoReplyAt(task);
          task.updatedAt = now;
          continue;
        }
        task.status = 'todo';
        task.lastError = '上次执行被 DSH 重启中断，可重新开始。';
        task.updatedAt = now;
      } else if (task.status === 'blocked' && (task.blockReason === 'approval' || task.blockReason === 'question')) {
        if (live) continue;
        const message = '上次等待授权或回答时被中断，可继续或重新开始。';
        task.blockReason = 'error';
        task.blockedDetail = message;
        task.lastError = message;
        task.blockedAt = now;
        task.autoReplyAt = computeAutoReplyAt(task);
        task.updatedAt = now;
      } else if (task.status === 'blocked' && task.blockReason === 'error' && !task.autoReplyAt) {
        task.autoReplyAt = computeAutoReplyAt(task);
        task.updatedAt = now;
      }
    }
  }).catch((error) => warn(`[dsh-tasks] recover interrupted tasks failed: ${String(error)}`));

  const handler = createHandler(store, ctx, settingsStore);
  recovery.then(() => handler.adoptLinkedTasks()).catch(() => {});

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => {
      const timer = setInterval(() => { void handler.tick(); }, TICK_MS);
      return () => {
        clearInterval(timer);
        handler.dispose();
      };
    });
  }
  const install = (scope) => {
    if (!scope.connection) {
      warn('[dsh-tasks] no connection service; panel RPC disabled');
      return;
    }
    const handle = registerRpc(scope.connection, handler.handle);
    if (!handle) warn('[dsh-tasks] connection.fetch registry unavailable; panel RPC disabled');
  };

  // Wait for the connection service, then register the RPC route. The returned
  // disposer is owned by the connection registry's scope and runs on disposal.
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['connection'], install);
  } else {
    install(ctx);
  }

  ctx.on('session/event', handler.onSessionEventHandler());
  ctx.on('session/created', handler.onSessionCreatedHandler());
  ctx.on('user-questions/request', handler.onUserQuestionRequest(), { prepend: true });
}
