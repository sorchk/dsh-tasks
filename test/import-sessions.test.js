import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
  testHome = await mkdtemp(join(tmpdir(), 'dsh-tasks-import-'));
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

function session(overrides = {}) {
  return {
    sessionId: 's1',
    updatedAt: 1,
    running: true,
    blank: false,
    agentAvailable: true,
    cwd: '/ws/a',
    projections: { values: { title: 'Session title' } },
    ...overrides,
  };
}

function sessionState(running = true, pendingInput = []) {
  return { cursor: 0, active: running, running, queue: [], pendingInput };
}

function makeServices({
  items = [],
  states = {},
  workspaces = [{ id: 'ws1', title: 'Alpha', path: '/ws/a' }],
  archived = [],
  live = [],
} = {}) {
  const calls = {
    list: 0,
    state: [],
    create: [],
    rename: [],
    prompt: [],
    cancel: [],
  };
  const sessionController = {
    async list(_input, signal) {
      signal?.throwIfAborted?.();
      calls.list += 1;
      return { items };
    },
    async state(input, signal) {
      signal.throwIfAborted();
      calls.state.push(input?.sessionId);
      if (!(input?.sessionId in states)) throw new Error(`unknown session ${input?.sessionId}`);
      return states[input.sessionId];
    },
    async create(input) {
      calls.create.push(input);
      throw new Error('session.import must not create sessions');
    },
    async rename(input) {
      calls.rename.push(input);
      throw new Error('session.import must not rename sessions');
    },
    async prompt(input) {
      calls.prompt.push(input);
      return { ok: true };
    },
    async cancel(input) {
      calls.cancel.push(input);
      return { ok: true };
    },
  };
  const workspaceRegistry = {
    list() {
      return workspaces;
    },
    get(id) {
      return workspaces.find((workspace) => workspace.id === id);
    },
    async resolveByPath(path) {
      const workspace = workspaces.find((item) => item.path === path);
      if (!workspace) throw new Error(`unknown workspace path ${path}`);
      return workspace;
    },
    archivedSessionIds: archived,
  };
  const agents = {
    get(id) {
      return live.includes(id) ? { id } : undefined;
    },
  };
  return {
    services: { sessionController, workspaceRegistry, agents },
    calls,
  };
}

async function boot({ services = {}, tasks, settings } = {}) {
  await rm(INTEGRATION_DIR(), { recursive: true, force: true });
  await mkdir(INTEGRATION_DIR(), { recursive: true });
  if (tasks !== undefined) {
    await writeFile(TASKS_FILE(), JSON.stringify({ version: 1, tasks }, null, 2));
  }
  if (settings !== undefined) {
    await writeFile(SETTINGS_FILE(), JSON.stringify(settings, null, 2));
  }

  let handler;
  const registrations = [];
  const listeners = new Map();
  const ctx = {
    get(name) {
      return services[name];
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

function taskBySession(result, sessionId) {
  return result.tasks.find((task) => task.sessionId === sessionId);
}

test('session.listRunning filters ordinary live sessions and marks disabled rows', async () => {
  const items = [
    session({ sessionId: 's1', projections: { values: { title: 'Fix bug' } } }),
    session({ sessionId: 's2', projections: { values: {} } }),
    session({ sessionId: 's3' }),
    session({ sessionId: 's4', running: false }),
    session({ sessionId: 's5', parentSessionId: 'parent' }),
    session({ sessionId: 's6', origin: 'subagent' }),
    session({ sessionId: 's7', blank: true }),
    session({ sessionId: 's8' }),
    session({ sessionId: 's9', cwd: '/ws/missing' }),
    session({ sessionId: 's10' }),
    session({ sessionId: 's11' }),
  ];
  const states = {
    s1: sessionState(true, ['approval']),
    s2: sessionState(true, ['question']),
    s3: sessionState(true, ['question', 'approval']),
    s4: sessionState(false, []),
    s5: sessionState(true, []),
    s6: sessionState(true, []),
    s7: sessionState(true, []),
    s8: sessionState(true, []),
    s9: sessionState(true, []),
    s10: sessionState(true, []),
    s11: sessionState(false, []),
  };
  const { services, calls } = makeServices({
    items,
    states,
    archived: ['s8'],
    live: ['s1', 's2', 's3', 's8', 's9', 's10'],
  });
  const rpc = await boot({
    services,
    tasks: [{ id: 't1', title: 'already tracked', workspaceId: 'ws1', status: 'done', sessionId: 's10' }],
  });

  const result = await rpc.call('session.listRunning');
  const byId = new Map(result.sessions.map((item) => [item.sessionId, item]));

  assert.deepEqual([...byId.keys()].sort(), ['s1', 's10', 's2', 's3', 's9']);
  assert.equal(byId.get('s1').title, 'Fix bug');
  assert.equal(byId.get('s1').workspaceId, 'ws1');
  assert.equal(byId.get('s1').workspaceName, 'Alpha');
  assert.equal(byId.get('s1').pending, 'approval');
  assert.equal(byId.get('s1').disabledReason, null);
  assert.equal(byId.get('s2').title, 'a');
  assert.equal(byId.get('s2').pending, 'question');
  assert.equal(byId.get('s3').pending, 'approval');
  assert.equal(byId.get('s9').workspaceId, null);
  assert.equal(byId.get('s9').disabledReason, 'workspace-not-found');
  assert.equal(byId.get('s10').existingTaskId, 't1');
  assert.equal(byId.get('s10').disabledReason, 'already-imported');
  assert.equal(calls.list, 1);
  assert.equal(calls.create.length + calls.rename.length + calls.prompt.length + calls.cancel.length, 0);
});

test('session.import creates task records with defaults and never writes the source session', async () => {
  const items = [
    session({ sessionId: 's1', projections: { values: { title: 'Approve deploy' } } }),
    session({ sessionId: 's2', projections: { values: { title: 'Just run' } } }),
  ];
  const states = {
    s1: sessionState(true, ['approval']),
    s2: sessionState(true, []),
  };
  const { services, calls } = makeServices({ items, states, live: ['s1', 's2'] });
  const rpc = await boot({
    services,
    settings: {
      defaultAgentPreset: 'standard',
      defaultModel: { provider: 'p', model: 'm' },
      defaultReasoningEffort: 'high',
      defaultErrorHandling: 'delay',
      defaultErrorDelaySec: 45,
      defaultErrorCron: '',
      defaultView: 'list',
    },
  });

  const result = await rpc.call('session.import', { sessionIds: ['s1', 's2'] });
  assert.equal(result.created.length, 2);
  assert.deepEqual(result.skipped, []);

  const state = await rpc.call('state.get');
  const approvalTask = taskBySession(state, 's1');
  const doingTask = taskBySession(state, 's2');

  assert.equal(approvalTask.status, 'blocked');
  assert.equal(approvalTask.blockReason, 'approval');
  assert.equal(approvalTask.blockedDetail, '等待授权');
  assert.equal(doingTask.status, 'doing');
  assert.equal(doingTask.blockReason, null);

  for (const task of [approvalTask, doingTask]) {
    assert.equal(task.importedSession, true);
    assert.equal(task.workspaceId, 'ws1');
    assert.equal(task.executionMode, 'manual');
    assert.equal(task.errorHandling, 'delay');
    assert.equal(task.errorDelaySec, 45);
    assert.equal(task.model, null);
    assert.equal(task.agentPreset, null);
    assert.equal(task.permissionPreset, null);
    assert.equal(task.description, '');
    assert.equal(task.fileCount, 0);
    assert.ok(Number.isFinite(Date.parse(task.startedAt)));
    assert.equal(task.autoReplyAt, null);
  }
  assert.equal(approvalTask.title, 'Approve deploy');
  assert.equal(doingTask.title, 'Just run');
  assert.equal(calls.create.length, 0);
  assert.equal(calls.rename.length, 0);
  assert.equal(calls.prompt.length, 0);
  assert.equal(calls.cancel.length, 0);
});

test('session.import skips invalid, archived, linked, duplicate, and missing sessions', async () => {
  const items = [
    session({ sessionId: 's1' }),
    session({ sessionId: 's2', running: false }),
    session({ sessionId: 's3' }),
    session({ sessionId: 's4', cwd: '/ws/missing' }),
    session({ sessionId: 's5' }),
    session({ sessionId: 's6', parentSessionId: 'parent' }),
    session({ sessionId: 's7', origin: 'side' }),
    session({ sessionId: 's8', blank: true }),
  ];
  const states = {
    s1: sessionState(true, []),
    s2: sessionState(false, []),
    s3: sessionState(true, []),
    s4: sessionState(true, []),
    s5: sessionState(true, []),
    s6: sessionState(true, []),
    s7: sessionState(true, []),
    s8: sessionState(true, []),
  };
  const { services, calls } = makeServices({
    items,
    states,
    archived: ['s3'],
    live: ['s1', 's3', 's4', 's5', 's6', 's7', 's8'],
  });
  const rpc = await boot({
    services,
    tasks: [{ id: 't1', title: 'already tracked', workspaceId: 'ws1', status: 'done', sessionId: 's5' }],
  });

  const result = await rpc.call('session.import', {
    sessionIds: ['s1', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 'missing'],
  });
  assert.equal(result.created.length, 1);
  assert.equal(result.created[0].sessionId, 's1');
  const skips = new Map();
  for (const item of result.skipped) {
    const list = skips.get(item.sessionId) ?? [];
    list.push(item.reason);
    skips.set(item.sessionId, list);
  }
  assert.deepEqual(skips.get('s1'), ['already-imported']);
  assert.deepEqual(skips.get('s2'), ['not-running']);
  assert.deepEqual(skips.get('s3'), ['archived']);
  assert.deepEqual(skips.get('s4'), ['workspace-not-found']);
  assert.deepEqual(skips.get('s5'), ['already-imported']);
  assert.deepEqual(skips.get('s6'), ['not-eligible']);
  assert.deepEqual(skips.get('s7'), ['not-eligible']);
  assert.deepEqual(skips.get('s8'), ['not-eligible']);
  assert.deepEqual(skips.get('missing'), ['not-found']);
  assert.equal(calls.create.length + calls.rename.length + calls.prompt.length + calls.cancel.length, 0);
});

test('concurrent imports link a session only once', async () => {
  const { services } = makeServices({
    items: [session({ sessionId: 's1' })],
    states: { s1: sessionState(true, []) },
    live: ['s1'],
  });
  const rpc = await boot({ services });

  const [first, second] = await Promise.all([
    rpc.call('session.import', { sessionIds: ['s1'] }),
    rpc.call('session.import', { sessionIds: ['s1'] }),
  ]);
  const created = [...first.created, ...second.created];
  const skipped = [...first.skipped, ...second.skipped];
  assert.equal(created.length, 1);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, 'already-imported');

  const state = await rpc.call('state.get');
  assert.equal(state.tasks.filter((task) => task.sessionId === 's1').length, 1);
});

test('an imported task follows existing turn completion and confirmation', async () => {
  const { services } = makeServices({
    items: [session({ sessionId: 's1' })],
    states: { s1: sessionState(true, []) },
    live: ['s1'],
  });
  const rpc = await boot({ services });

  const imported = await rpc.call('session.import', { sessionIds: ['s1'] });
  const taskId = imported.created[0].id;
  rpc.emit('session/event', { id: 's1' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await waitFor(async () => {
    const state = await rpc.call('state.get');
    return state.tasks.find((task) => task.id === taskId)?.status === 'awaiting';
  }, 'imported task awaiting');

  const confirmed = await rpc.call('task.confirm', { id: taskId });
  assert.equal(confirmed.task.status, 'done');
});

test('an imported task resumes an error on the original session and stops it', async () => {
  const { services, calls } = makeServices({
    items: [session({ sessionId: 's1' })],
    states: { s1: sessionState(true, []) },
    live: ['s1'],
  });
  const rpc = await boot({ services });

  const imported = await rpc.call('session.import', { sessionIds: ['s1'] });
  const taskId = imported.created[0].id;
  rpc.emit('session/event', { id: 's1' }, {
    type: 'turn/end',
    data: { reason: { kind: 'error', error: { message: 'boom' } } },
  });
  await waitFor(async () => {
    const state = await rpc.call('state.get');
    return state.tasks.find((task) => task.id === taskId)?.status === 'blocked';
  }, 'imported task blocked on error');

  const resumed = await rpc.call('task.resume', { id: taskId });
  assert.equal(resumed.task.status, 'doing');
  assert.equal(calls.prompt.length, 1);
  assert.equal(calls.prompt[0].sessionId, 's1');
  assert.equal(calls.prompt[0].content[0].text, '继续');
  assert.equal(calls.create.length, 0);
  assert.equal(calls.rename.length, 0);

  const stopped = await rpc.call('task.stop', { id: taskId });
  assert.equal(stopped.task.status, 'todo');
  assert.equal(calls.cancel.length, 1);
  assert.equal(calls.cancel[0].sessionId, 's1');
});

test('an imported approval-blocked task returns to doing when the approval resolves', async () => {
  const { services } = makeServices({
    items: [session({ sessionId: 's1' })],
    states: { s1: sessionState(true, ['approval']) },
    live: ['s1'],
  });
  const rpc = await boot({ services });

  const imported = await rpc.call('session.import', { sessionIds: ['s1'] });
  const taskId = imported.created[0].id;
  assert.equal(imported.created[0].status, 'blocked');

  rpc.emit('session/event', { id: 's1' }, { type: 'approval/decided', data: { id: 'approval-1' } });
  await waitFor(async () => {
    const state = await rpc.call('state.get');
    return state.tasks.find((task) => task.id === taskId)?.status === 'doing';
  }, 'imported approval task doing');
});

test('startup recovery blocks interrupted imported tasks but preserves their session', async () => {
  const { services } = makeServices({ live: ['s2', 's6'] });
  const rpc = await boot({
    services,
    tasks: [
      {
        id: 't1',
        title: 'imported doing',
        workspaceId: 'ws1',
        status: 'doing',
        sessionId: 's1',
        importedSession: true,
        errorHandling: 'delay',
        errorDelaySec: 5,
      },
      {
        id: 't2',
        title: 'imported live',
        workspaceId: 'ws1',
        status: 'doing',
        sessionId: 's2',
        importedSession: true,
      },
      {
        id: 't3',
        title: 'ordinary doing',
        workspaceId: 'ws1',
        status: 'doing',
        sessionId: 's3',
      },
      {
        id: 't4',
        title: 'imported waiting',
        workspaceId: 'ws1',
        status: 'blocked',
        blockReason: 'approval',
        sessionId: 's4',
        importedSession: true,
      },
      {
        id: 't5',
        title: 'imported manual error',
        workspaceId: 'ws1',
        status: 'blocked',
        blockReason: 'error',
        sessionId: 's5',
        importedSession: true,
        errorHandling: 'manual',
      },
      {
        id: 't6',
        title: 'imported live waiting',
        workspaceId: 'ws1',
        status: 'blocked',
        blockReason: 'approval',
        sessionId: 's6',
        importedSession: true,
      },
    ],
  });

  const state = await waitFor(async () => {
    const current = await rpc.call('state.get');
    const t1 = current.tasks.find((task) => task.id === 't1');
    const t3 = current.tasks.find((task) => task.id === 't3');
    return t1?.status === 'blocked' && t3?.status === 'todo' ? current : null;
  }, 'startup recovery');

  const t1 = state.tasks.find((task) => task.id === 't1');
  assert.equal(t1.blockReason, 'error');
  assert.equal(t1.sessionId, 's1');
  assert.match(t1.blockedDetail, /中断/);
  assert.ok(t1.autoReplyAt);

  const t2 = state.tasks.find((task) => task.id === 't2');
  assert.equal(t2.status, 'doing');
  const t3 = state.tasks.find((task) => task.id === 't3');
  assert.equal(t3.status, 'todo');
  const t4 = state.tasks.find((task) => task.id === 't4');
  assert.equal(t4.blockReason, 'error');
  assert.equal(t4.sessionId, 's4');
  const t5 = state.tasks.find((task) => task.id === 't5');
  assert.equal(t5.autoReplyAt, null);
  const t6 = state.tasks.find((task) => task.id === 't6');
  assert.equal(t6.status, 'blocked');
  assert.equal(t6.blockReason, 'approval');
});
