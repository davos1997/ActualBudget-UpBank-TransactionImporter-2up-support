// Small timezone-aware cron implementation (standard 5-field syntax).
// Replaces node-cron so that "daily at 6:00" means 6:00 in the user's timezone
// rather than the container's (usually UTC), and so the UI can show next runs.

const FIELDS = [
    { name: 'minute', min: 0, max: 59 },
    { name: 'hour', min: 0, max: 23 },
    { name: 'dayOfMonth', min: 1, max: 31 },
    { name: 'month', min: 1, max: 12, names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
    { name: 'dayOfWeek', min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
];

const MACROS = {
    '@hourly': '0 * * * *',
    '@daily': '0 0 * * *',
    '@midnight': '0 0 * * *',
    '@weekly': '0 0 * * 0',
    '@monthly': '0 0 1 * *',
};

function parseValue(v, field) {
    const lower = v.toLowerCase();
    if (field.names) {
        const idx = field.names.indexOf(lower);
        if (idx >= 0) return idx + (field.name === 'month' ? 1 : 0);
    }
    if (!/^\d+$/.test(v)) throw new Error(`Invalid ${field.name} value "${v}"`);
    return parseInt(v, 10);
}

function parseField(expr, field) {
    const values = new Set();
    for (const part of expr.split(',')) {
        const [rangePart, stepPart] = part.split('/');
        const step = stepPart === undefined ? 1 : parseInt(stepPart, 10);
        if (!step || step < 1 || (stepPart !== undefined && !/^\d+$/.test(stepPart))) {
            throw new Error(`Invalid step in ${field.name}: "${part}"`);
        }
        let start;
        let end;
        if (rangePart === '*') {
            start = field.min;
            end = field.max;
        } else if (rangePart.includes('-')) {
            const [a, b] = rangePart.split('-');
            start = parseValue(a, field);
            end = parseValue(b, field);
        } else {
            start = parseValue(rangePart, field);
            end = stepPart !== undefined ? field.max : start;
        }
        if (start < field.min || end > field.max || start > end) {
            throw new Error(`${field.name} out of range: "${part}" (allowed ${field.min}-${field.max})`);
        }
        for (let i = start; i <= end; i += step) values.add(i);
    }
    if (field.name === 'dayOfWeek' && values.has(7)) values.add(0);
    return values;
}

function parse(expression) {
    const expr = MACROS[expression.trim().toLowerCase()] || expression.trim();
    const parts = expr.split(/\s+/);
    if (parts.length !== 5) throw new Error('Cron expression must have 5 fields: minute hour day month weekday');
    const sets = parts.map((p, i) => parseField(p, FIELDS[i]));
    return {
        minute: sets[0],
        hour: sets[1],
        dayOfMonth: sets[2],
        month: sets[3],
        dayOfWeek: sets[4],
        domRestricted: parts[2] !== '*',
        dowRestricted: parts[4] !== '*',
    };
}

function validate(expression) {
    try {
        parse(expression);
        return null;
    } catch (e) {
        return e.message;
    }
}

const partFormatters = new Map();
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of a Date in a timezone. */
function wallClock(date, timeZone) {
    // No timezone = the container's local time (same as the original node-cron behaviour).
    const tz = timeZone || undefined;
    const key = tz || '__local__';
    let fmt = partFormatters.get(key);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', {
            timeZone: tz, hourCycle: 'h23', weekday: 'short',
            year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
        });
        partFormatters.set(key, fmt);
    }
    const parts = Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
    return {
        minute: parseInt(parts.minute, 10),
        hour: parseInt(parts.hour, 10) % 24,
        dayOfMonth: parseInt(parts.day, 10),
        month: parseInt(parts.month, 10),
        dayOfWeek: WEEKDAYS[parts.weekday],
    };
}

function matches(schedule, date, timeZone) {
    const w = wallClock(date, timeZone);
    if (!schedule.minute.has(w.minute) || !schedule.hour.has(w.hour) || !schedule.month.has(w.month)) return false;
    const domOk = schedule.dayOfMonth.has(w.dayOfMonth);
    const dowOk = schedule.dayOfWeek.has(w.dayOfWeek);
    // Standard cron: if both day fields are restricted, either may match.
    if (schedule.domRestricted && schedule.dowRestricted) return domOk || dowOk;
    return domOk && dowOk;
}

/** Next `count` run times after `from` (searches up to ~1 year ahead). */
function nextRuns(expression, timeZone, count = 1, from = new Date()) {
    const schedule = typeof expression === 'string' ? parse(expression) : expression;
    const runs = [];
    let t = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000);
    const limit = from.getTime() + 370 * 86400000;
    while (runs.length < count && t.getTime() < limit) {
        const w = wallClock(t, timeZone);
        if (!schedule.hour.has(w.hour) || !schedule.month.has(w.month)) {
            // Skip to the next hour boundary (timezones are whole/half/quarter hours, so step 15 min max).
            t = new Date(t.getTime() + (15 - (w.minute % 15)) * 60000);
            continue;
        }
        if (matches(schedule, t, timeZone)) runs.push(new Date(t));
        t = new Date(t.getTime() + 60000);
    }
    return runs;
}

function isValidTimezone(tz) {
    if (!tz) return true;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

module.exports = { parse, validate, matches, nextRuns, isValidTimezone, wallClock };
