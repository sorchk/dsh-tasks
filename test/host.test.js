import test from 'node:test';
import assert from 'node:assert/strict';

import { computeAutoReplyAt, editScope, validateIncomingFiles } from '../index.js';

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
