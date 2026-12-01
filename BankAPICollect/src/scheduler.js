// Runs incremental syncs on the configured cron schedule. Call apply() after
// settings change - no container restart needed.

const cron = require('./cron');
const config = require('./config');
const { runSync } = require('./sync');

let timer = null;
let active = null; // { expression, timezone, schedule }

function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
    active = null;
}

function tick() {
    if (!active) return;
    const now = new Date();
    if (cron.matches(active.schedule, now, active.timezone)) {
        runSync({ mode: 'incremental', reason: 'schedule' }).catch(e => console.error('Scheduled sync failed:', e));
    }
    scheduleNextTick();
}

function scheduleNextTick() {
    const now = Date.now();
    // Fire 1s after each minute boundary.
    const delay = 60000 - (now % 60000) + 1000;
    timer = setTimeout(tick, delay);
}

function apply(settings = config.load().settings) {
    stop();
    if (!settings.autoSync) {
        console.log('Automatic sync is turned off.');
        return { enabled: false };
    }
    const error = cron.validate(settings.cronSchedule);
    if (error) {
        console.error(`Invalid sync schedule "${settings.cronSchedule}": ${error}`);
        return { enabled: false, error };
    }
    const timezone = cron.isValidTimezone(settings.timezone) ? settings.timezone : undefined;
    active = { expression: settings.cronSchedule, timezone, schedule: cron.parse(settings.cronSchedule) };
    scheduleNextTick();
    const next = nextRun();
    console.log(`Sync scheduled with "${settings.cronSchedule}" (${timezone || 'container time'}). Next run: ${next ? next.toISOString() : 'none in the next year'}`);
    return { enabled: true, next };
}

function nextRun() {
    if (!active) return null;
    return cron.nextRuns(active.schedule, active.timezone, 1)[0] || null;
}

function info() {
    return active
        ? { enabled: true, expression: active.expression, timezone: active.timezone || null, nextRun: nextRun() }
        : { enabled: false };
}

module.exports = { apply, stop, info };
