// Captures console output into an in-memory ring buffer so the web UI can show
// recent logs. Up tokens and passwords are redacted before being stored.

const MAX_LINES = 1000;
const lines = [];
const secrets = new Set();

function redact(text) {
    let out = text.replace(/up:yeah:[A-Za-z0-9]+/g, 'up:yeah:••••');
    for (const s of secrets) {
        if (s && s.length >= 4) out = out.split(s).join('••••');
    }
    return out;
}

function stringify(arg) {
    if (arg instanceof Error) return arg.stack || arg.message;
    if (typeof arg === 'string') return arg;
    try { return JSON.stringify(arg); } catch { return String(arg); }
}

function push(level, args) {
    const message = redact(args.map(stringify).join(' '));
    lines.push({ time: new Date().toISOString(), level, message });
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    return message;
}

let installed = false;
function install() {
    if (installed) return;
    installed = true;
    for (const level of ['log', 'info', 'warn', 'error']) {
        const original = console[level].bind(console);
        console[level] = (...args) => {
            const message = push(level === 'log' ? 'info' : level, args);
            original(`[${new Date().toISOString()}] ${message}`);
        };
    }
}

/** Register values (tokens, passwords) that must never appear in logs. */
function registerSecrets(values) {
    secrets.clear();
    for (const v of values) if (v) secrets.add(String(v));
}

function recent(limit = 300) {
    return lines.slice(-limit);
}

module.exports = { install, registerSecrets, recent, redact };
