/**
 * Zero-dependency cron parser and scheduler used by the task error handler.
 *
 * Supported syntax (standard 5-field cron, evaluated in the server's local
 * timezone):
 *
 *   minute hour day-of-month month day-of-week
 *
 * Each field accepts `*`, a single value, a range `a-b`, a step (an asterisk
 * divided by n), a range with step `a-b/n`, or a comma separated list of
 * those. Day-of-week
 * accepts 0-7 (both 0 and 7 mean Sunday).
 *
 * When both day-of-month and day-of-week are restricted the day matches only
 * when both match (intersection).
 */

export const CRON_FIELD_SPECS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dayOfMonth', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dayOfWeek', min: 0, max: 7 },
];

const SEARCH_YEARS = 5;

function cronError(message) {
  return Object.assign(new Error(message), { code: 'cron-invalid' });
}

function parseNumber(value, spec) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) throw cronError(`${spec.name} 字段无效：「${value}」`);
  const number = Number.parseInt(text, 10);
  if (number < spec.min || number > spec.max) {
    throw cronError(`${spec.name} 字段超出范围 ${spec.min}-${spec.max}：「${value}」`);
  }
  return number;
}

function parseField(raw, spec) {
  const text = String(raw ?? '').trim();
  if (!text) throw cronError(`${spec.name} 字段不能为空`);
  const values = new Set();
  for (const part of text.split(',')) {
    const piece = part.trim();
    if (!piece) throw cronError(`${spec.name} 字段格式无效：「${raw}」`);
    const [rangePart, stepPart, ...extra] = piece.split('/');
    if (extra.length) throw cronError(`${spec.name} 字段格式无效：「${raw}」`);
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart.trim())) throw cronError(`${spec.name} 步长无效：「${piece}」`);
      step = Number.parseInt(stepPart.trim(), 10);
      if (step < 1) throw cronError(`${spec.name} 步长必须大于 0：「${piece}」`);
    }
    let start;
    let end;
    if (rangePart.trim() === '*') {
      start = spec.min;
      end = spec.max;
    } else if (rangePart.includes('-')) {
      const [from, to] = rangePart.split('-');
      start = parseNumber(from, spec);
      end = parseNumber(to, spec);
      if (start > end) throw cronError(`${spec.name} 区间起始大于结束：「${piece}」`);
    } else {
      start = parseNumber(rangePart, spec);
      end = stepPart !== undefined ? spec.max : start;
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  if (!values.size) throw cronError(`${spec.name} 字段没有可用取值：「${raw}」`);
  return values;
}

/**
 * Parse a cron expression.
 *
 * @returns {{ ok: true, sets: number[][], restricted: boolean[] }}
 *          | { ok: false, message: string }
 */
export function parseCron(expression) {
  const text = String(expression ?? '').trim();
  if (!text) return { ok: false, message: 'cron 表达式不能为空' };
  const parts = text.split(/\s+/);
  if (parts.length !== CRON_FIELD_SPECS.length) {
    return { ok: false, message: `cron 表达式需要 5 段（分 时 日 月 周），当前为 ${parts.length} 段` };
  }
  const sets = [];
  const restricted = [];
  try {
    for (let index = 0; index < CRON_FIELD_SPECS.length; index += 1) {
      const spec = CRON_FIELD_SPECS[index];
      const values = parseField(parts[index], spec);
      if (spec.name === 'dayOfWeek' && values.has(7)) {
        values.delete(7);
        values.add(0);
      }
      sets.push([...values].sort((a, b) => a - b));
      restricted.push(parts[index].trim() !== '*');
    }
  } catch (error) {
    return { ok: false, message: error?.message ?? 'cron 表达式无效' };
  }
  return { ok: true, sets, restricted };
}

function dayMatches(parsed, date) {
  const [, , dayOfMonth, , dayOfWeek] = parsed.sets;
  const domRestricted = parsed.restricted[2];
  const dowRestricted = parsed.restricted[4];
  const domHit = dayOfMonth.includes(date.getDate());
  const dowHit = dayOfWeek.includes(date.getDay());
  if (domRestricted && dowRestricted) return domHit && dowHit;
  if (domRestricted) return domHit;
  if (dowRestricted) return dowHit;
  return true;
}

/**
 * Next time the expression fires, strictly after `fromMs`.
 *
 * @returns {number|null} epoch milliseconds, or null when nothing matches.
 */
export function nextCronTime(expression, fromMs) {
  const parsed = parseCron(expression);
  if (!parsed.ok) return null;
  const [minutes, hours, , months] = parsed.sets;
  const start = new Date(fromMs);
  const limit = new Date(start.getFullYear() + SEARCH_YEARS, start.getMonth(), start.getDate());
  for (let day = new Date(start.getFullYear(), start.getMonth(), start.getDate()); day <= limit; day.setDate(day.getDate() + 1)) {
    if (!months.includes(day.getMonth() + 1)) continue;
    if (!dayMatches(parsed, day)) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0);
        if (candidate.getTime() > fromMs) return candidate.getTime();
      }
    }
  }
  return null;
}

/**
 * Validate an expression and report when it next fires.
 *
 * @returns {{ ok: boolean, message?: string, next?: number|null }}
 */
export function inspectCron(expression, fromMs = Date.now()) {
  const parsed = parseCron(expression);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const next = nextCronTime(expression, fromMs);
  if (next === null) return { ok: false, message: '该 cron 表达式在未来五年内不会触发' };
  return { ok: true, next };
}
