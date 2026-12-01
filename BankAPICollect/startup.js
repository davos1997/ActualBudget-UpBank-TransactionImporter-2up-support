// One-off full sync without the web UI or scheduler (used by autorun.sh / cron).
try { require('dotenv').config(); } catch { /* optional */ }

const logger = require('./src/logger');
logger.install();
const config = require('./src/config');
const { runSync } = require('./src/sync');

logger.registerSecrets(config.allSecrets());
runSync({ mode: process.argv.includes('--incremental') ? 'incremental' : 'full', reason: 'cli' })
    .then(run => process.exit(run.status === 'error' ? 1 : 0))
    .catch(e => { console.error(e); process.exit(1); });
