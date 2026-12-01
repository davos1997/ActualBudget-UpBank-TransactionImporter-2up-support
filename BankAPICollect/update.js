// Entry point: starts the web UI, applies the sync schedule and (optionally)
// runs a sync when the container starts.

try { require('dotenv').config(); } catch { /* dotenv is optional */ }

const logger = require('./src/logger');
logger.install();

const config = require('./src/config');
const scheduler = require('./src/scheduler');
const { runSync } = require('./src/sync');
const web = require('./src/web/server');

async function main() {
    const cfg = config.load();
    logger.registerSecrets(config.allSecrets(cfg));
    console.log(`Up → Actual Budget importer starting (config from ${cfg.source === 'file' ? config.CONFIG_PATH : 'environment variables'})`);

    if (process.env.DISABLE_WEB_UI !== 'true') web.start();

    if (!config.isConfigured(cfg)) {
        console.log('Setup not complete yet - open the web UI to add your Up and Actual Budget details.');
    }

    scheduler.apply(cfg.settings);

    if (config.isConfigured(cfg)) {
        const state = config.loadState();
        const needsFull = cfg.settings.fullSyncOnStartup || !state.lastFullSyncAt;
        await runSync({ mode: needsFull ? 'full' : 'incremental', reason: 'startup' });
    }
}

process.on('unhandledRejection', e => console.error('Unhandled error:', e));
process.on('SIGTERM', () => { console.log('Shutting down'); process.exit(0); });
process.on('SIGINT', () => process.exit(0));

main().catch(e => {
    console.error('Fatal error during startup:', e);
});
