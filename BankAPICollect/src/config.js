// Configuration store.
//
// Settings live in DATA_DIR/config.json (written by the web UI, file mode 0600).
// If that file doesn't exist yet, configuration is built from the legacy
// environment variables, so existing .env / docker-compose setups keep working
// unchanged. Once the settings are saved from the web UI, config.json wins.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');

const SECRET_FIELDS = ['password', 'encryptionPassword'];

function ensureDataDir() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

function newId() {
    return crypto.randomBytes(6).toString('hex');
}

function defaults() {
    return {
        version: 2,
        upProfiles: [],            // [{ id, name, token }]
        actual: {
            serverUrl: '',
            password: '',
            syncId: '',
            encryptionPassword: '',
        },
        mappings: {},              // { upAccountId: actualAccountId | "" (skip) }
        settings: {
            autoSync: true,
            cronSchedule: '0 * * * *',
            timezone: process.env.TZ || 'UTC',
            utcOffset: 0,          // legacy fallback used only if timezone is empty
            lookbackDays: 7,
            syncStart: '',
            fullSyncOnStartup: false,
            matchByName: true,
        },
        webui: {
            passwordHash: '',
        },
    };
}

/** Parse the legacy single token plus any extra tokens for additional Up users. */
function profilesFromEnv(env) {
    const profiles = [];
    const add = (name, token) => {
        token = (token || '').trim();
        if (!token || profiles.some(p => p.token === token)) return;
        profiles.push({ id: newId(), name: name || `Up user ${profiles.length + 1}`, token });
    };

    add('Primary', env.UP_BANK_ACCESS_TOKEN);

    // UP_BANK_ACCESS_TOKENS can be JSON ({"David":"up:yeah:..."} or ["up:yeah:..."])
    // or a comma-separated list.
    const multi = (env.UP_BANK_ACCESS_TOKENS || '').trim();
    if (multi) {
        try {
            const parsed = JSON.parse(multi);
            if (Array.isArray(parsed)) parsed.forEach(t => add(null, t));
            else Object.entries(parsed).forEach(([name, t]) => add(name, t));
        } catch {
            multi.split(',').forEach(t => add(null, t));
        }
    }

    // Numbered variants: UP_BANK_ACCESS_TOKEN_2, UP_BANK_ACCESS_TOKEN_3, ...
    Object.keys(env)
        .filter(k => /^UP_BANK_ACCESS_TOKEN_\d+$/.test(k))
        .sort()
        .forEach(k => add(env[k.replace('UP_BANK_ACCESS_TOKEN_', 'UP_BANK_PROFILE_NAME_')] || null, env[k]));

    return profiles;
}

function fromEnv(env = process.env) {
    const cfg = defaults();
    cfg.upProfiles = profilesFromEnv(env);
    cfg.actual.serverUrl = env.ACTUAL_BUDGET_SERVER_URL || '';
    cfg.actual.password = env.ACTUAL_BUDGET_PASSWORD || '';
    cfg.actual.syncId = env.ACTUAL_BUDGET_ID || '';
    cfg.actual.encryptionPassword = env.ACTUAL_BUDGET_ENCRYPTION_PASSWORD || '';
    try {
        cfg.mappings = JSON.parse(env.UP_ACCOUNT_MAPPING || '{}');
    } catch (e) {
        console.error('UP_ACCOUNT_MAPPING is not valid JSON - ignoring it.');
    }
    if (env.CRON_SCHEDULE) cfg.settings.cronSchedule = env.CRON_SCHEDULE.trim();
    if (env.UP_BANK_SYNC_START) cfg.settings.syncStart = env.UP_BANK_SYNC_START.trim();
    if (env.UTC_TIMEZONE_OFFSET) {
        cfg.settings.utcOffset = parseInt(env.UTC_TIMEZONE_OFFSET, 10) || 0;
        // Legacy behaviour: an explicit offset without TZ means "use the offset".
        if (!env.TZ) cfg.settings.timezone = '';
    }
    if (env.LOOKBACK_DAYS) cfg.settings.lookbackDays = parseInt(env.LOOKBACK_DAYS, 10) || 7;
    // The original image always did a full sync when the container started.
    // Keep that for existing env-var setups; new web-UI setups default to off.
    cfg.settings.fullSyncOnStartup = env.FULL_SYNC_ON_STARTUP
        ? env.FULL_SYNC_ON_STARTUP === 'true'
        : !!env.UP_BANK_ACCESS_TOKEN;
    return cfg;
}

function merge(base, extra) {
    const out = { ...base };
    for (const [k, v] of Object.entries(extra || {})) {
        if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
            out[k] = merge(base[k], v);
        } else {
            out[k] = v;
        }
    }
    return out;
}

let cache = null;

function load() {
    if (cache) return cache;
    ensureDataDir();
    if (fs.existsSync(CONFIG_PATH)) {
        const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        cache = merge(defaults(), raw);
        cache.source = 'file';
    } else {
        cache = fromEnv();
        cache.source = 'env';
    }
    return cache;
}

function save(cfg) {
    ensureDataDir();
    const { source, ...toWrite } = cfg;
    const tmp = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(toWrite, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, CONFIG_PATH);
    cache = { ...toWrite, source: 'file' };
    return cache;
}

function mask(value) {
    if (!value) return '';
    return `••••${String(value).slice(-4)}`;
}

/** Config safe to send to the browser: no tokens or passwords. */
function publicView(cfg = load()) {
    return {
        source: cfg.source,
        upProfiles: cfg.upProfiles.map(p => ({ id: p.id, name: p.name, tokenHint: mask(p.token) })),
        actual: {
            serverUrl: cfg.actual.serverUrl,
            syncId: cfg.actual.syncId,
            passwordSet: !!cfg.actual.password,
            encryptionPasswordSet: !!cfg.actual.encryptionPassword,
        },
        mappings: cfg.mappings,
        settings: cfg.settings,
        webui: {
            passwordSet: !!cfg.webui.passwordHash || !!process.env.WEBUI_PASSWORD,
            passwordFromEnv: !!process.env.WEBUI_PASSWORD,
        },
    };
}

/**
 * Apply a patch from the web UI. Blank secret fields keep the stored value,
 * so the browser never needs to know the real token/password.
 */
function applyPatch(patch) {
    const cfg = JSON.parse(JSON.stringify(load()));

    if (Array.isArray(patch.upProfiles)) {
        cfg.upProfiles = patch.upProfiles.map(p => {
            const existing = cfg.upProfiles.find(e => e.id === p.id);
            const token = (p.token || '').trim() || existing?.token || '';
            return { id: existing?.id || newId(), name: (p.name || '').trim() || 'Up user', token };
        }).filter(p => p.token);
    }

    if (patch.actual) {
        for (const key of ['serverUrl', 'syncId']) {
            if (typeof patch.actual[key] === 'string') cfg.actual[key] = patch.actual[key].trim();
        }
        for (const key of SECRET_FIELDS) {
            if (patch.actual[`clear_${key}`]) cfg.actual[key] = '';
            else if (patch.actual[key]) cfg.actual[key] = patch.actual[key];
        }
        cfg.actual.serverUrl = cfg.actual.serverUrl.replace(/\/+$/, '');
    }

    if (patch.mappings && typeof patch.mappings === 'object') {
        cfg.mappings = {};
        for (const [up, actual] of Object.entries(patch.mappings)) {
            if (typeof actual === 'string') cfg.mappings[up] = actual;
        }
    }

    if (patch.settings) {
        const s = patch.settings;
        const t = cfg.settings;
        if (typeof s.autoSync === 'boolean') t.autoSync = s.autoSync;
        if (typeof s.cronSchedule === 'string') t.cronSchedule = s.cronSchedule.trim();
        if (typeof s.timezone === 'string') t.timezone = s.timezone.trim();
        if (s.utcOffset !== undefined) t.utcOffset = parseInt(s.utcOffset, 10) || 0;
        if (s.lookbackDays !== undefined) t.lookbackDays = Math.min(Math.max(parseInt(s.lookbackDays, 10) || 7, 1), 90);
        if (typeof s.syncStart === 'string') t.syncStart = s.syncStart.trim();
        if (typeof s.fullSyncOnStartup === 'boolean') t.fullSyncOnStartup = s.fullSyncOnStartup;
        if (typeof s.matchByName === 'boolean') t.matchByName = s.matchByName;
    }

    if (patch.webui) {
        if (patch.webui.clearPassword) cfg.webui.passwordHash = '';
        else if (patch.webui.newPassword) cfg.webui.passwordHash = hashPassword(patch.webui.newPassword);
    }

    return cfg;
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 32);
    return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, cfg = load()) {
    if (process.env.WEBUI_PASSWORD) {
        const a = Buffer.from(String(password));
        const b = Buffer.from(process.env.WEBUI_PASSWORD);
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    const stored = cfg.webui.passwordHash;
    if (!stored) return true;
    const [, saltHex, hashHex] = stored.split('$');
    const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 32);
    return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

function authRequired(cfg = load()) {
    return !!process.env.WEBUI_PASSWORD || !!cfg.webui.passwordHash;
}

function isConfigured(cfg = load()) {
    return cfg.upProfiles.length > 0 && !!cfg.actual.serverUrl && !!cfg.actual.syncId;
}

function allSecrets(cfg = load()) {
    return [
        ...cfg.upProfiles.map(p => p.token),
        cfg.actual.password,
        cfg.actual.encryptionPassword,
        process.env.WEBUI_PASSWORD,
    ];
}

// ---- runtime state (last sync results etc.) ----

function loadState() {
    try {
        return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    } catch {
        return { history: [] };
    }
}

function saveState(state) {
    ensureDataDir();
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

module.exports = {
    DATA_DIR,
    CONFIG_PATH,
    load,
    save,
    fromEnv,
    publicView,
    applyPatch,
    verifyPassword,
    authRequired,
    isConfigured,
    allSecrets,
    loadState,
    saveState,
    _reset: () => { cache = null; },
};
