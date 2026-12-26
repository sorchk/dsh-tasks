import test from 'node:test';
import assert from 'node:assert/strict';

import { computeAutoReplyAt, editScope, validateIncomingFiles, apply } from '../index.js';

// Isolate each test's on-disk store from the real DSH home.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let testHome;
let originalDshHome;

test.before(async () => {
  testHome = await mkdtemp(join(tmpdir(), 'dsh-tasks-test-'));
  originalDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = testHome;
});

test.after(async () => {
  if (originalDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalDshHome;
  await rm(testHome, { recursive: true, force: true });
});

test('editScope follows the status matrix', () => {
  assert.equal(editScope({ status: 'todo' }), 'all');
  assert.equal(editScope({ status: 'doing' }), 'error');
  assert.equal(editScope({ status: 'blocked', blockReason: 'error' }), 'error');
  assert.equal(editScope({ status: 'blocked', blockReason: 'approval' }), 'error');
  assert.equal(editScope({ status: 'awaiting' }), 'none');
  assert.equal(editScope({ status: 'done' }), 'none');
});

test('manual error handling never schedules an auto reply', () => {
  assert.equal(computeAutoReplyAt({ errorHandling: 'manual' }, Date.now()), null);
});

test('delay counts from the error moment', () => {
  const from = Date.now();
  const at = computeAutoReplyAt({ errorHandling: 'delay', errorDelaySec: 90 }, from);
  assert.equal(new Date(at).getTime(), from + 90 * 1000);
});

test('a stale delay rolls forward instead of firing in the past', () => {
  const from = Date.now() - 10 * 60 * 1000;
  const at = computeAutoReplyAt({ errorHandling: 'delay', errorDelaySec: 60 }, from);
  assert.ok(new Date(at).getTime() > Date.now());
});

test('cron picks the first slot strictly after the error moment', () => {
  const from = Date.now();
  const at = computeAutoReplyAt({ errorHandling: 'cron', errorCron: '*/5 * * * *' }, from);
  const expected = new Date(from);
  expected.setSeconds(0, 0);
  expected.setMinutes(expected.getMinutes() + 1);
  while (expected.getMinutes() % 5 !== 0) expected.setMinutes(expected.getMinutes() + 1);
  assert.equal(new Date(at).getTime(), expected.getTime());
});

test('cron without an expression schedules nothing', () => {
  assert.equal(computeAutoReplyAt({ errorHandling: 'cron', errorCron: '' }, Date.now()), null);
  assert.equal(computeAutoReplyAt({ errorHandling: 'cron', errorCron: 'not a cron' }, Date.now()), null);
});

test('the legacy auto mode is read as delay', () => {
  const from = Date.now();
  const at = computeAutoReplyAt({ errorHandling: 'auto', errorDelaySec: 30 }, from);
  assert.equal(new Date(at).getTime(), from + 30 * 1000);
});

test('validateIncomingFiles accepts any media type and strips data URLs', () => {
  const files = validateIncomingFiles([
    { name: 'notes.txt', mediaType: 'text/plain', data: 'data:text/plain;base64,aGVsbG8=' },
    { name: 'report.pdf', mediaType: 'application/pdf', data: 'JVBERi0=' },
  ]);
  assert.equal(files.length, 2);
  assert.deepEqual(files[0].buffer.toString(), 'hello');
  assert.equal(files[1].name, 'report.pdf');
});

test('validateIncomingFiles enforces the 20MB per-file limit', () => {
  const big = Buffer.alloc(20 * 1024 * 1024 + 1).toString('base64');
  assert.throws(
    () => validateIncomingFiles([{ name: 'big.bin', mediaType: 'application/octet-stream', data: big }]),
    (error) => error.code === 'file-too-large',
  );
});

test('validateIncomingFiles enforces the four-file limit', () => {
  const file = { name: 'x.bin', mediaType: 'application/octet-stream', data: 'eA==' };
  assert.throws(
    () => validateIncomingFiles([file, file, file, file, file]),
    (error) => error.code === 'file-too-many',
  );
});

test('validateIncomingFiles rejects malformed base64', () => {
  assert.throws(
    () => validateIncomingFiles([{ name: 'x.bin', mediaType: 'application/octet-stream', data: 'not base64!!' }]),
    (error) => error.code === 'file-invalid',
  );
});

function createRpcContext(services = {}) {
  let handler;
  const registrations = [];
  const ctx = {
    get(name) { return services[name]; },
    effect() { return () => {}; },
    inject(names, install) { install({ connection: ctx.connection }); },
    on() { return () => {}; },
    logger() { return { warn() {} }; },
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
  return {
    async call(method, payload) {
      assert.equal(registrations.length, 1);
      const response = await registrations[0].fetch(new Request('http://localhost/api/dsh-tasks/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'test', method: 'dsh-tasks/tasks', payload: { method, payload } }),
      }));
      const json = await response.json();
      return json.result?.value ?? json.result ?? json;
    },
  };
}

test('context.get exposes agent preset ids from a roster-shaped list', async () => {
  const rpc = createRpcContext({
    agentPresets: {
      async list() {
        return { presets: [
          { id: 'standard', name: '标准' },
          { id: 'broken', broken: 'unavailable' },
        ] };
      },
    },
  });
  const result = await rpc.call('context.get');
  assert.deepEqual(result.presets, [{ id: 'standard', name: '标准' }]);
});

// --- Standard mode defaults (m01832)

test('settings.get defaults unspecified agent preset to standard', async () => {
  const rpc = createRpcContext({
    agentPresets: {
      async list() {
        return { presets: [{ id: 'standard', name: '标准' }] };
      },
    },
  });
  const result = await rpc.call('settings.get');
  assert.equal(result.settings.defaultAgentPreset, 'standard');
});

test('task.save stores standard when agent preset is unspecified', async () => {
  const rpc = createRpcContext({
    agentPresets: {
      async list() {
        return { presets: [{ id: 'standard', name: '标准' }] };
      },
    },
    workspaceRegistry: {
      get() { return { id: 'ws1' }; },
    },
  });
  const result = await rpc.call('task.save', {
    task: {
      title: 'test',
      description: 'test',
      workspaceId: 'ws1',
      agentPreset: '',
    },
  });
  assert.equal(result.task.agentPreset, 'standard');
});

test('settings.get defaults permission preset to follow the DSH default', async () => {
  const rpc = createRpcContext();
  const result = await rpc.call('settings.get');
  assert.equal(result.settings.defaultPermissionPreset, '');
});

test('settings.save stores a default permission that new tasks inherit', async () => {
  const rpc = createRpcContext({
    agentPresets: {
      async list() {
        return { presets: [{ id: 'standard', name: '标准' }] };
      },
    },
    permissionPresets: {
      catalog() {
        return {
          options: [
            { value: 'workspace-write', name: '工作区内修改' },
            { value: 'danger-full-access', name: '完全权限' },
          ],
          defaultOptions: [
            { value: 'workspace-write', name: '工作区内修改' },
            { value: 'danger-full-access', name: '完全权限' },
          ],
          defaultPreset: 'danger-full-access',
        };
      },
    },
    workspaceRegistry: {
      get() { return { id: 'ws1' }; },
    },
  });
  const saved = await rpc.call('settings.save', { settings: { defaultPermissionPreset: 'workspace-write' } });
  assert.equal(saved.settings.defaultPermissionPreset, 'workspace-write');
  const inherited = await rpc.call('task.save', {
    task: { title: 'inherits permission', description: '', workspaceId: 'ws1' },
  });
  assert.equal(inherited.task.permissionPreset, 'workspace-write');
  const explicit = await rpc.call('task.save', {
    task: { title: 'follows DSH default', description: '', workspaceId: 'ws1', permissionPreset: '' },
  });
  assert.equal(explicit.task.permissionPreset, null);
});

test('settings.save rejects an unavailable default permission preset', async () => {
  const rpc = createRpcContext({
    permissionPresets: {
      catalog() {
        return {
          options: [{ value: 'workspace-write', name: '工作区内修改' }],
          defaultOptions: [{ value: 'workspace-write', name: '工作区内修改' }],
          defaultPreset: 'workspace-write',
        };
      },
    },
  });
  const result = await rpc.call('settings.save', { settings: { defaultPermissionPreset: 'not-a-preset' } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'permission-unavailable');
});
