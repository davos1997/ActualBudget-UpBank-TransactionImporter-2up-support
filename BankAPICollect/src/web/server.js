// Browser-based setup and settings UI. Uses only Node's built-in http module.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const config = require('../config');
const logger = require('../logger');
const up = require('../up');
const actual = require('../actual');
const sync = require('../sync');
const scheduler = require('../scheduler');
const cron = require('../cron');

const PUBLIC_DIR = path.join(__dirname, 'public');
const STATIC = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};
const SESSION_TTL = 7 * 86400000;
const sessions = new Map();
const VERSION = require('../../package.json').version;

// ---------- helpers ----------

function send(res, status, body, headers = {}) {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(status, {
        'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', c => {
            size += c.length;
            if (size > 200 * 1024) {
                reject(Object.assign(new Error('Request too large'), { status: 413 }));
                req.destroy();
            } else chunks.push(c);
        });
        req.on('end', () => {
            if (!chunks.length) return resolve({});
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch {
                reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
            }
        });
        req.on('error', reject);
    });
}

function cookies(req) {
    return Object.fromEntries((req.headers.cookie || '').split(';').map(c => {
        const i = c.indexOf('=');
        return i < 0 ? [c.trim(), ''] : [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
    }));
}

function isAuthenticated(req) {
    if (!config.authRequired()) return true;
    const sid = cookies(req).abup_session;
    const expiry = sid && sessions.get(sid);
    if (!expiry) return false;
    if (expiry < Date.now()) { sessions.delete(sid); return false; }
    return true;
}

/** Block cross-site requests to state-changing endpoints. */
function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function stripTokens(accounts) {
    return accounts.map(({ token, ...rest }) => rest);
}

function actualCfgFromBody(body = {}) {
    const stored = config.load().actual;
    return {
        serverUrl: (body.serverUrl || stored.serverUrl || '').trim().replace(/\/+$/, ''),
        syncId: (body.syncId || stored.syncId || '').trim(),
        password: body.password || stored.password,
        encryptionPassword: body.encryptionPassword || stored.encryptionPassword,
    };
}

function friendlyActualError(e) {
    const msg = e?.message || String(e);
    if (/network-failure|ECONNREFUSED|fetch failed|ENOTFOUND/i.test(msg)) {
        return `Couldn't reach the Actual server (${msg}). Check the URL - if Actual runs on the same machine, use http://host.docker.internal:5006 (Docker Desktop on Windows/Mac), the machine's LAN IP, or network_mode: host instead of localhost.`;
    }
    if (/invalid-password|password/i.test(msg)) return `Actual rejected the login (${msg}). Check the server password.`;
    if (/decrypt|encrypt|key/i.test(msg)) return `Couldn't open the budget (${msg}). If end-to-end encryption is on, check the encryption password.`;
    if (/not found|budget/i.test(msg)) return `Couldn't download the budget (${msg}). Check the Sync ID (Settings → Show advanced settings in Actual).`;
    return msg;
}

// ---------- routes ----------

const routes = {
    'GET /api/session': async () => ({
        authRequired: config.authRequired(),
    }),

    'GET /api/status': async () => {
        const cfg = config.load();
        return {
            version: VERSION,
            configured: config.isConfigured(cfg),
            configSource: cfg.source,
            steps: {
                up: cfg.upProfiles.length > 0,
                actual: !!(cfg.actual.serverUrl && cfg.actual.syncId),
                mapping: Object.values(cfg.mappings).some(v => v),
            },
            webPasswordSet: config.authRequired(cfg),
            schedule: scheduler.info(),
            sync: sync.status(),
        };
    },

    'GET /api/config': async () => config.publicView(),

    'PUT /api/config': async (body) => {
        const next = config.applyPatch(body || {});
        const cronError = cron.validate(next.settings.cronSchedule);
        if (cronError) throw Object.assign(new Error(`Sync frequency: ${cronError}`), { status: 400 });
        if (!cron.isValidTimezone(next.settings.timezone)) {
            throw Object.assign(new Error(`Unknown timezone "${next.settings.timezone}"`), { status: 400 });
        }
        if (next.actual.serverUrl && !/^https?:\/\//i.test(next.actual.serverUrl)) {
            throw Object.assign(new Error('Actual server URL must start with http:// or https://'), { status: 400 });
        }
        if (body?.webui?.newPassword && String(body.webui.newPassword).length < 8) {
            throw Object.assign(new Error('Web UI password must be at least 8 characters'), { status: 400 });
        }
        config.save(next);
        logger.registerSecrets(config.allSecrets());
        const schedule = scheduler.apply(next.settings);
        console.log('Settings saved from web UI.');
        return { config: config.publicView(), schedule: scheduler.info(), scheduleError: schedule.error };
    },

    'POST /api/up/test': async (body) => {
        let token = (body.token || '').trim();
        if (!token && body.profileId) token = config.load().upProfiles.find(p => p.id === body.profileId)?.token;
        if (!token) throw Object.assign(new Error('Enter an Up personal access token'), { status: 400 });
        try {
            await up.ping(token);
        } catch (e) {
            const msg = e.status === 401 ? 'Up rejected this token. Make sure you copied the whole thing (it starts with "up:yeah:").' : e.message;
            throw Object.assign(new Error(msg), { status: 400 });
        }
        const accounts = (await up.listAccounts(token)).map(up.summariseAccount);
        return { ok: true, accounts };
    },

    'GET /api/up/accounts': async () => {
        const { accounts, errors } = await up.discoverAccounts(config.load().upProfiles);
        return { accounts: stripTokens(accounts), errors };
    },

    'POST /api/actual/test': async (body) => {
        try {
            const accounts = await actual.listAccounts(actualCfgFromBody(body));
            return { ok: true, accounts };
        } catch (e) {
            throw Object.assign(new Error(friendlyActualError(e)), { status: 400 });
        }
    },

    'GET /api/actual/accounts': async () => {
        try {
            return { accounts: await actual.listAccounts(config.load().actual) };
        } catch (e) {
            throw Object.assign(new Error(friendlyActualError(e)), { status: 502 });
        }
    },

    'POST /api/sync': async (body) => {
        const mode = body.mode === 'full' ? 'full' : 'incremental';
        if (!config.isConfigured()) throw Object.assign(new Error('Finish setup first'), { status: 400 });
        if (sync.status().running) return { started: false, message: 'A sync is already running' };
        sync.runSync({ mode, reason: 'web UI' }).catch(e => console.error(e));
        return { started: true };
    },

    'GET /api/logs': async (_body, url) => ({ lines: logger.recent(parseInt(url.searchParams.get('limit'), 10) || 300) }),

    'POST /api/schedule/preview': async (body) => {
        const expr = String(body.cronSchedule || '');
        const error = cron.validate(expr);
        if (error) return { error };
        const tz = body.timezone || '';
        if (!cron.isValidTimezone(tz)) return { error: `Unknown timezone "${tz}"` };
        return { runs: cron.nextRuns(expr, tz || undefined, 3).map(d => d.toISOString()) };
    },
};

async function handleLogin(req, res) {
    const body = await readJson(req);
    if (!config.authRequired() || config.verifyPassword(body.password || '')) {
        const sid = crypto.randomBytes(32).toString('hex');
        sessions.set(sid, Date.now() + SESSION_TTL);
        const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        return send(res, 200, { ok: true }, {
            'Set-Cookie': `abup_session=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL / 1000}${secure}`,
        });
    }
    await new Promise(r => setTimeout(r, 1000)); // slow down guessing
    return send(res, 401, { error: 'Wrong password' });
}

async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const method = req.method.toUpperCase();

    if (method === 'GET' && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, file)), {
            'Content-Type': type,
            'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
        });
    }
    if (url.pathname === '/healthz') return send(res, 200, 'ok');

    if (!url.pathname.startsWith('/api/')) return send(res, 404, 'Not found');

    if (method !== 'GET') {
        if (!sameOrigin(req)) return send(res, 403, { error: 'Cross-origin request blocked' });
        if (!/application\/json/i.test(req.headers['content-type'] || '')) {
            return send(res, 415, { error: 'Expected application/json' });
        }
    }

    if (url.pathname === '/api/login' && method === 'POST') return handleLogin(req, res);
    if (url.pathname === '/api/logout' && method === 'POST') {
        sessions.delete(cookies(req).abup_session);
        return send(res, 200, { ok: true }, { 'Set-Cookie': 'abup_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }

    const route = routes[`${method} ${url.pathname}`];
    if (!route) return send(res, 404, { error: 'Not found' });
    if (url.pathname !== '/api/session' && !isAuthenticated(req)) return send(res, 401, { error: 'Login required' });

    try {
        const body = method === 'GET' ? {} : await readJson(req);
        const result = await route(body, url);
        return send(res, 200, result);
    } catch (e) {
        const status = e.status || 500;
        if (status >= 500) console.error(`Web UI ${method} ${url.pathname} failed:`, e.message);
        return send(res, status, { error: e.message || 'Something went wrong' });
    }
}

function start(port = parseInt(process.env.WEB_PORT || process.env.PORT || '8080', 10), host = process.env.WEB_HOST || '0.0.0.0') {
    const server = http.createServer((req, res) => {
        handle(req, res).catch(e => {
            console.error('Web UI error:', e);
            if (!res.headersSent) send(res, 500, { error: 'Internal error' });
        });
    });
    server.listen(port, host, () => {
        console.log(`Web UI listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
        if (!config.authRequired()) {
            console.warn('Web UI has no password. Set one in Settings (or WEBUI_PASSWORD) if this port is reachable by anyone else.');
        }
    });
    return server;
}

module.exports = { start };
