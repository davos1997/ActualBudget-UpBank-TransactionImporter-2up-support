// Thin wrapper around @actual-app/api. The API is a process-wide singleton, so
// every use goes through a queue: a sync and a "list accounts" request from the
// web UI can never overlap.

const path = require('path');
const fs = require('fs');
const api = require('@actual-app/api');
const { DATA_DIR } = require('./config');

const CACHE_DIR = path.join(DATA_DIR, 'actual-cache');

let queue = Promise.resolve();

function exclusive(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
}

/** Open the budget, run fn(api), always shut down afterwards. */
function withBudget(actualCfg, fn) {
    return exclusive(async () => {
        const { serverUrl, password, syncId, encryptionPassword } = actualCfg;
        if (!serverUrl || !syncId) throw new Error('Actual Budget server URL and Sync ID are required');
        fs.mkdirSync(CACHE_DIR, { recursive: true });

        let initialised = false;
        try {
            await api.init({ dataDir: CACHE_DIR, serverURL: serverUrl, password });
            initialised = true;
            if (encryptionPassword) {
                await api.downloadBudget(syncId, { password: encryptionPassword });
            } else {
                await api.downloadBudget(syncId);
            }
            return await fn(api);
        } finally {
            if (initialised) {
                try { await api.shutdown(); } catch (e) { console.warn('Actual shutdown failed:', e.message); }
            }
        }
    });
}

async function listAccounts(actualCfg) {
    return withBudget(actualCfg, async a => {
        const accounts = await a.getAccounts();
        return accounts.map(acc => ({
            id: acc.id,
            name: acc.name,
            offbudget: !!acc.offbudget,
            closed: !!acc.closed,
        }));
    });
}

module.exports = { withBudget, listAccounts, exclusive };
