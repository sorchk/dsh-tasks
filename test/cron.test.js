import test from 'node:test';
import assert from 'node:assert/strict';

import { inspectCron, nextCronTime, parseCron } from '../cron.js';

const at = (year, month, day, hour = 0, minute = 0) => new Date(year, month - 1, day, hour, minute, 0, 0).getTime();

test('parseCron accepts the five standard fields', () => {
  const parsed = parseCron('30 9 * * *');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.sets[0], [30]);
  assert.deepEqual(parsed.sets[1], [9]);
  assert.deepEqual(parsed.restricted, [true, true, false, false, false]);
});

test('parseCron expands lists, ranges and steps', () => {
  const parsed = parseCron('0,30 9-17/4 * * *');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.sets[0], [0, 30]);
  assert.deepEqual(parsed.sets[1], [9, 13, 17]);
});

test('parseCron maps day-of-week 7 to Sunday', () => {
  const parsed = parseCron('0 0 * * 7');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.sets[4], [0]);
});

test('parseCron rejects malformed expressions', () => {
  assert.equal(parseCron('').ok, false);
  assert.equal(parseCron('* * * *').ok, false);
  assert.equal(parseCron('* * * * * *').ok, false);
  assert.equal(parseCron('60 * * * *').ok, false);
  assert.equal(parseCron('5-1 * * * *').ok, false);
  assert.equal(parseCron('*/0 * * * *').ok, false);
  assert.equal(parseCron('a * * * *').ok, false);
});

test('nextCronTime finds the next minute slot', () => {
  const next = nextCronTime('*/5 * * * *', at(2026, 12, 22, 10, 3));
  assert.equal(next, at(2026, 12, 22, 10, 5));
});

test('nextCronTime is strictly after the given moment', () => {
  const next = nextCronTime('*/5 * * * *', at(2026, 12, 22, 10, 5));
  assert.equal(next, at(2026, 12, 22, 10, 10));
});

test('nextCronTime rolls over to the next day', () => {
  const next = nextCronTime('0 9 * * *', at(2026, 12, 22, 10, 0));
  assert.equal(next, at(2026, 12, 23, 9, 0));
});

test('nextCronTime rolls over to the next week', () => {
  // 2026-12-22 is a Tuesday; the next Monday is 2026-12-28.
  const next = nextCronTime('0 9 * * 1', at(2026, 12, 22, 10, 0));
  assert.equal(next, at(2026, 12, 28, 9, 0));
});

test('nextCronTime intersects day-of-month and day-of-week', () => {
  // The 25th is a Friday in 2026; both the 25th and Friday must match.
  const next = nextCronTime('0 9 25 * 5', at(2026, 12, 22, 10, 0));
  assert.equal(next, at(2026, 12, 25, 9, 0));
});

test('nextCronTime honours the month field', () => {
  const next = nextCronTime('0 0 1 1 *', at(2026, 12, 22, 10, 0));
  assert.equal(next, at(2027, 1, 1, 0, 0));
});

test('nextCronTime returns null for an invalid expression', () => {
  assert.equal(nextCronTime('not a cron', at(2026, 12, 22, 10, 0)), null);
});

test('inspectCron reports the next fire time', () => {
  const checked = inspectCron('*/5 * * * *', at(2026, 12, 22, 10, 3));
  assert.equal(checked.ok, true);
  assert.equal(checked.next, at(2026, 12, 22, 10, 5));
});

test('inspectCron reports why an expression is invalid', () => {
  const checked = inspectCron('99 * * * *');
  assert.equal(checked.ok, false);
  assert.match(checked.message, /minute/);
});

test('inspectCron rejects an empty expression', () => {
  const checked = inspectCron('   ');
  assert.equal(checked.ok, false);
  assert.ok(checked.message);
});
