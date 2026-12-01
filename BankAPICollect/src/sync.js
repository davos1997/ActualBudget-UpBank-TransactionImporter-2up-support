// The sync engine: pulls transactions for every mapped Up account (across all
// configured Up users, including shared 2Up accounts) and imports them into
// Actual Budget. Actual de-duplicates on imported_id, so re-running is safe.

const config = require('./config');
const up = require('./up');
const actual = require('./actual');
const { toActualTransactions } = require('./transform');

const HISTORY_LIMIT = 25;
const DEFAULT_SYNC_START = '2015-01-01T00:00:00Z';

let current = null; // { mode, reason, startedAt }

function toRfc3339(value) {
    if (!value) return '';
    // Accept a bare date (from the web UI date picker) as start of day UTC.
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00Z`;
    return value;
}

function sinceFor(mode, settings) {
    const syncStart = toRfc3339(settings.syncStart);
    if (mode === 'full') return syncStart || DEFAULT_SYNC_START;
    const lookback = new Date(Date.now() - (settings.lookbackDays || 7) * 86400000).toISOString();
    if (syncStart && new Date(syncStart) > new Date(lookback)) return syncStart;
    return lookback;
}

/** Work out which Actual account each Up account goes to. */
function resolveTarget(upAccount, cfg, actualAccounts) {
    const mapped = cfg.mappings[upAccount.id];
    if (mapped === '') return { skip: true, reason: 'set to "Don\'t sync"' };
    if (mapped) {
        const exists = actualAccounts.find(a => a.id === mapped);
        if (!exists) return { skip: true, reason: `mapped Actual account ${mapped} no longer exists` };
        return { id: mapped, name: exists.name };
    }
    if (cfg.settings.matchByName) {
        const byName = actualAccounts.find(a => a.name.toLowerCase() === upAccount.displayName.toLowerCase());
        if (byName) return { id: byName.id, name: byName.name, byName: true };
    }
    return { skip: true, reason: 'not mapped' };
}

async function runSync({ mode = 'incremental', reason = 'manual' } = {}) {
    if (current) {
        console.warn(`Sync requested (${reason}) but one is already running - skipping.`);
        return { skipped: true, running: current };
    }
    const cfg = config.load();
    if (!config.isConfigured(cfg)) {
        console.warn('Sync skipped: setup is not complete (add an Up token and Actual Budget details in the web UI).');
        return { skipped: true, reason: 'not configured' };
    }

    // The very first sync always goes back to the sync start date, otherwise a
    // new setup would only get the last few days of history.
    if (mode === 'incremental' && !config.loadState().lastFullSyncAt) mode = 'full';

    current = { mode, reason, startedAt: new Date().toISOString() };
    const since = sinceFor(mode, cfg.settings);
    const run = { ...current, since, accounts: [], status: 'running' };
    console.log(`Starting ${mode} sync (${reason}) for transactions since ${since}`);

    try {
        const { accounts: upAccounts, errors } = await up.discoverAccounts(cfg.upProfiles);
        run.upErrors = errors;
        if (upAccounts.length === 0) throw new Error('No Up accounts could be loaded - check your Up tokens.');

        // The effective mapping includes name-matched accounts so that transfers
        // between them are linked too.
        await actual.withBudget(cfg.actual, async api => {
            const actualAccounts = await api.getAccounts();
            const payees = await api.getPayees();

            const targets = upAccounts.map(a => ({ upAccount: a, target: resolveTarget(a, cfg, actualAccounts) }));
            const effectiveMapping = {};
            for (const { upAccount, target } of targets) if (!target.skip) effectiveMapping[upAccount.id] = target.id;

            for (const { upAccount, target } of targets) {
                const label = upAccount.ownershipType === 'JOINT'
                    ? `${upAccount.displayName} (2Up)`
                    : `${upAccount.profiles.map(p => p.name).join(' & ')}: ${upAccount.displayName}`;
                const result = { upAccountId: upAccount.id, name: label, actualAccount: target.name || null };
                run.accounts.push(result);

                if (target.skip) {
                    result.status = 'skipped';
                    result.message = target.reason;
                    if (target.reason !== 'set to "Don\'t sync"') console.warn(`Skipping ${label}: ${target.reason}`);
                    continue;
                }
                try {
                    const transactions = await up.listTransactions(upAccount.id, upAccount.token, since);
                    const formatted = toActualTransactions(transactions, target.id, effectiveMapping, payees, cfg.settings);
                    result.fetched = transactions.length;
                    if (formatted.length === 0) {
                        result.status = 'ok';
                        result.added = 0;
                        result.updated = 0;
                        continue;
                    }
                    const res = await api.importTransactions(target.id, formatted);
                    result.added = res?.added?.length ?? 0;
                    result.updated = res?.updated?.length ?? 0;
                    result.status = res?.errors?.length ? 'error' : 'ok';
                    if (res?.errors?.length) result.message = res.errors.map(e => e.message || e).join('; ');
                    console.log(`${label} → ${target.name}: ${transactions.length} fetched, ${result.added} added, ${result.updated} updated`);
                } catch (e) {
                    result.status = 'error';
                    result.message = e.message;
                    console.error(`Error syncing ${label}:`, e.message);
                }
            }
        });

        const failed = run.accounts.filter(a => a.status === 'error').length + (errors.length ? 1 : 0);
        run.status = failed ? 'partial' : 'ok';
    } catch (e) {
        run.status = 'error';
        run.error = e.message;
        console.error('Sync failed:', e.message);
    } finally {
        run.finishedAt = new Date().toISOString();
        current = null;
        const state = config.loadState();
        state.lastRun = run;
        if (mode === 'full' && run.status !== 'error') state.lastFullSyncAt = run.finishedAt;
        state.history = [summary(run), ...(state.history || [])].slice(0, HISTORY_LIMIT);
        config.saveState(state);
        console.log(`Sync finished: ${run.status}`);
    }
    return run;
}

function summary(run) {
    return {
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        mode: run.mode,
        reason: run.reason,
        status: run.status,
        error: run.error,
        added: run.accounts.reduce((n, a) => n + (a.added || 0), 0),
        updated: run.accounts.reduce((n, a) => n + (a.updated || 0), 0),
    };
}

function status() {
    return { running: current, ...config.loadState() };
}

module.exports = { runSync, status, sinceFor, resolveTarget };
