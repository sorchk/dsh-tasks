import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply } from '../index.js';

let testHome;
let originalDshHome;
const INTEGRATION_DIR = () => join(testHome, 'integrations', 'dsh-tasks');
const TASKS_FILE = () => join(INTEGRATION_DIR(), 'tasks.json');
const SETTINGS_FILE = () => join(INTEGRATION_DIR(), 'settings.json');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test.before(async () => {
  testHome = await mkdtemp(join(tmpdir(), 'dsh-tasks-auto-'));
  originalDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = testHome;
});

test.after(async () => {
  if (originalDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalDshHome;
  await rm(testHome, { recursive: true, force: true });
});

async function waitFor(predicate, label = 'condition') {
  const deadline = Date.now() + 2000;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await delay(10);
  }
  assert.fail(`timed out waiting for ${label}`);
}

async function readTasks() {
  try {
    const stored = JSON.parse(await readFile(TASKS_FILE(), 'utf8'));
    return Array.isArray(stored.tasks) ? stored.tasks : [];
  } catch {
    return [];
  }
}

function createdSession(id, { header = {}, seq = 0 } = {}) {
  return {
    id,
    seq,
    header: { id, createdAt: Date.now(), cwd: '/ws/a', ...header },
  };
}

async function boot({ settings, tasks, services = {} } = {}) {
  await rm(INTEGRATION_DIR(), { recursive: true, force: true });
  await mkdir(INTEGRATION_DIR(), { recursive: true });
  if (settings !== undefined) {
    await writeFile(SETTINGS_FILE(), JSON.stringify(settings, null, 2));
  }
  if (tasks !== undefined) {
    await writeFile(TASKS_FILE(), JSON.stringify({ version: 1, tasks }, null, 2));
  }

  const listeners = new Map();
  const registrations = [];
  const merged = {
    agentPresets: {
      async list() {
        return { presets: [{ id: 'standard', name: '标准' }] };
      },
    },
    workspaceRegistry: {
      list() {
        return [{ id: 'ws1', title: 'Alpha', path: '/ws/a' }];
      },
      get(id) {
        return id === 'ws1' ? { id: 'ws1', title: 'Alpha', path: '/ws/a' } : undefined;
      },
      async resolveByPath(path) {
        if (path !== '/ws/a') throw new Error(`unknown workspace path ${path}`);
        return { id: 'ws1', title: 'Alpha', path: '/ws/a' };
      },
    },
    ...services,
  };
  const ctx = {
    get(name) {
      return merged[name];
    },
    effect() {
      return () => {};
    },
    inject(names, install) {
      install({ connection: ctx.connection });
    },
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {};
    },
    logger() {
      return { warn() {} };
    },
    connection: {
      fetch: {
        register(route) {
          registrations.push(route);
          return () => {};
        },
      },
    },
  };
  apply(ctx);
  // apply() kicks off the startup recovery with an un-awaited store.mutate.
  await delay(30);

  return {
    async call(method, payload) {
      assert.equal(registrations.length, 1);
      const response = await registrations[0].fetch(new Request('http://localhost/api/dsh-tasks/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: 'test',
          method: 'dsh-tasks/tasks',
          payload: { method, payload },
        }),
      }));
      const json = await response.json();
      return json.result?.value ?? json.result ?? json;
    },
    emit(event, ...args) {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
  };
}

test('settings.get defaults autoCollect to false', async () => {
  const rpc = await boot();
  const result = await rpc.call('settings.get');
  assert.equal(result.settings.autoCollect, false);
});

test('settings.save persists autoCollect', async () => {
  const rpc = await boot();
  const result = await rpc.call('settings.save', { settings: { autoCollect: true } });
  assert.equal(result.settings.autoCollect, true);
  const stored = JSON.parse(await readFile(SETTINGS_FILE(), 'utf8'));
  assert.equal(stored.autoCollect, true);
});

test('auto-collect stays off by default', async () => {
  const rpc = await boot({ settings: { autoCollect: false } });
  rpc.emit('session/created', createdSession('s1'));
  await delay(60);
  assert.equal((await readTasks()).length, 0);
});

test('auto-collect adds a doing task for a new main session', async () => {
  const rpc = await boot({ settings: { autoCollect: true } });
  rpc.emit('session/created', createdSession('s1'));
  const tasks = await waitFor(async () => {
    const current = await readTasks();
    return current.length === 1 ? current : null;
  }, 'auto-collected task');
  assert.equal(tasks[0].sessionId, 's1');
  assert.equal(tasks[0].status, 'doing');
  assert.equal(tasks[0].workspaceId, 'ws1');
  assert.equal(tasks[0].title, '未命名会话');
  assert.equal(tasks[0].description, '');
  assert.equal(tasks[0].importedSession, true);
  assert.equal(tasks[0].executionMode, 'manual');
  assert.equal(tasks[0].errorHandling, 'manual');
});

test('auto-collect mirrors the session title, prompt, model and presets', async () => {
  const live = createdSession('s1', { header: { agentPreset: 'standard' } });
  const state = { title: null, modelSelection: null, prompt: '', permissions: { currentValue: 'danger-full-access' } };
  const rpc = await boot({
    settings: { autoCollect: true },
    services: {
      sessions: {
        get(id) {
          return id === 's1' ? live : undefined;
        },
      },
      sessionProjections: {
        getProjections() {
          return {
            asOfSeq: 0,
            values: {
              title: state.title,
              modelSelection: state.modelSelection,
              permissions: state.permissions,
            },
          };
        },
      },
      sessionTitle: {
        titleInputOf() {
          return { first: state.prompt ? { seq: 8, text: state.prompt } : null, count: 0, lastSeq: -1 };
        },
      },
      permissionPresets: {
        catalog() {
          return { options: [{ value: 'danger-full-access' }] };
        },
        set() {},
      },
    },
  });
  rpc.emit('session/created', live);
  const created = await waitFor(async () => {
    const current = await readTasks();
    return current.length === 1 ? current : null;
  }, 'auto-collected task');
  assert.equal(created[0].title, '未命名会话');
  assert.equal(created[0].agentPreset, 'standard');
  assert.equal(created[0].permissionPreset, 'danger-full-access');

  state.title = '思考强度移到模型下方';
  state.prompt = '如图，思考强度放到模型下面';
  state.modelSelection = { lastUsed: null, next: { provider: 'agi', model: 'DeepSeek-Flash', reasoningEffort: 'high' } };
  rpc.emit('session/event', live, {
    type: 'session/title',
    data: { title: state.title, messageSeqs: [8], source: { kind: 'provider' } },
  });
  const synced = await waitFor(async () => {
    const current = await readTasks();
    return current[0]?.title === '思考强度移到模型下方' ? current : null;
  }, 'mirrored task fields');
  assert.equal(synced[0].description, '如图，思考强度放到模型下面');
  assert.deepEqual(synced[0].model, { provider: 'agi', model: 'DeepSeek-Flash', reasoningEffort: 'high' });
  assert.equal(synced[0].status, 'doing');
});

test('existing session-linked tasks adopt the session title and settings on load', async () => {
  const live = createdSession('s1', { header: { agentPreset: 'standard' } });
  const state = {
    title: '思考强度移到模型下方',
    modelSelection: { lastUsed: null, next: { provider: 'agi', model: 'DeepSeek-Flash', reasoningEffort: 'high' } },
    prompt: '如图，思考强度放到模型下面',
    permissions: { currentValue: 'danger-full-access' },
  };
  const rpc = await boot({
    settings: { autoCollect: false },
    tasks: [{
      id: 't1',
      title: 'Alpha',
      description: '',
      workspaceId: 'ws1',
      status: 'doing',
      priority: 'normal',
      executionMode: 'manual',
      errorHandling: 'manual',
      errorDelaySec: 60,
      errorCron: '',
      files: [],
      importedSession: true,
      sessionId: 's1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
    services: {
      agents: {
        get(id) {
          return id === 's1' ? live : undefined;
        },
      },
      sessions: {
        get(id) {
          return id === 's1' ? live : undefined;
        },
      },
      sessionProjections: {
        getProjections() {
          return {
            asOfSeq: 0,
            values: {
              title: state.title,
              modelSelection: state.modelSelection,
              permissions: state.permissions,
            },
          };
        },
      },
      sessionTitle: {
        titleInputOf() {
          return { first: { seq: 8, text: state.prompt }, count: 0, lastSeq: -1 };
        },
      },
      permissionPresets: {
        catalog() {
          return { options: [{ value: 'danger-full-access' }] };
        },
        set() {},
      },
    },
  });
  const adopted = await waitFor(async () => {
    const current = await readTasks();
    return current[0]?.title === '思考强度移到模型下方' ? current : null;
  }, 'adopted linked task');
  assert.equal(adopted[0].description, '如图，思考强度放到模型下面');
  assert.deepEqual(adopted[0].model, { provider: 'agi', model: 'DeepSeek-Flash', reasoningEffort: 'high' });
  assert.equal(adopted[0].agentPreset, 'standard');
  assert.equal(adopted[0].permissionPreset, 'danger-full-access');
  assert.equal(adopted[0].status, 'doing');
});

test('cold session-linked tasks adopt title, prompt and settings from history', async () => {
  const rpc = await boot({
    settings: { autoCollect: false },
    tasks: [{
      id: 't1',
      title: 'dsh-tasks',
      description: '',
      workspaceId: 'ws1',
      status: 'awaiting',
      priority: 'normal',
      executionMode: 'manual',
      errorHandling: 'manual',
      errorDelaySec: 60,
      errorCron: '',
      files: [],
      importedSession: true,
      sessionId: 'cold1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
    services: {
      sessionController: {
        async projections() {
          return {
            kind: 'sequenced',
            asOfSeq: 20,
            values: {
              title: '思考强度移到模型下方',
              modelSelection: { lastUsed: null, next: { provider: 'agi', model: 'DeepSeek-Flash', reasoningEffort: 'high' } },
              permissions: { currentValue: 'danger-full-access' },
            },
          };
        },
        async events() {
          return {
            records: [
              { type: 'event', event: { type: 'user/message', seq: 2, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '如图，思考强度放到模型下面' }] } } },
              { type: 'event', event: { type: 'user/message', seq: 9, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第二条消息' }] } } },
            ],
            hasMore: false,
          };
        },
      },
      permissionPresets: {
        catalog() {
          return { options: [{ value: 'danger-full-access' }] };
        },
        set() {},
      },
    },
  });
  const adopted = await waitFor(async () => {
    const current = await readTasks();
    return current[0]?.title === '思考强度移到模型下方' ? current : null;
  }, 'cold linked task');
  assert.equal(adopted[0].description, '如图，思考强度放到模型下面');
  assert.deepEqual(adopted[0].model, { provider: 'agi', model: 'DeepSeek-Flash', reasoningEffort: 'high' });
  assert.equal(adopted[0].permissionPreset, 'danger-full-access');
  assert.equal(adopted[0].status, 'awaiting');
});

test('auto-collect ignores subagent, side, and resumed sessions', async () => {
  const rpc = await boot({ settings: { autoCollect: true } });
  rpc.emit('session/created', createdSession('s2', { header: { origin: 'subagent' } }));
  rpc.emit('session/created', createdSession('s3', { header: { origin: 'side' } }));
  rpc.emit('session/created', createdSession('s4', { seq: 1 }));
  rpc.emit('session/created', createdSession('s5', { seq: 3 }));
  await delay(60);
  assert.equal((await readTasks()).length, 0);

  rpc.emit('session/created', createdSession('s6'));
  const tasks = await waitFor(async () => {
    const current = await readTasks();
    return current.length === 1 ? current : null;
  }, 'auto-collected main session');
  assert.equal(tasks[0].sessionId, 's6');
});

test('auto-collect links a session only once', async () => {
  const rpc = await boot({ settings: { autoCollect: true } });
  rpc.emit('session/created', createdSession('s1'));
  rpc.emit('session/created', createdSession('s1'));
  const tasks = await waitFor(async () => {
    const current = await readTasks();
    return current.length === 1 ? current : null;
  }, 'auto-collected task');
  await delay(60);
  assert.equal((await readTasks()).length, 1);
  assert.equal(tasks[0].sessionId, 's1');
});

test('auto-collect does not duplicate the session a task started', async () => {
  const harness = { emit: null };
  const rpc = await boot({
    settings: { autoCollect: true },
    tasks: [{
      id: 't1',
      title: 'Task one',
      description: '',
      workspaceId: 'ws1',
      status: 'todo',
      priority: 'normal',
      executionMode: 'manual',
      errorHandling: 'manual',
      errorDelaySec: 60,
      errorCron: '',
      files: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
    services: {
      sessionController: {
        async create() {
          harness.emit('session/created', createdSession('own1'));
          return { sessionId: 'own1' };
        },
        async rename() {},
        async prompt() {
          return { ok: true };
        },
      },
    },
  });
  harness.emit = rpc.emit;

  await rpc.call('task.start', { id: 't1' });
  await delay(60);
  const tasks = await readTasks();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, 't1');
  assert.equal(tasks[0].sessionId, 'own1');
  assert.equal(tasks[0].status, 'doing');
});
