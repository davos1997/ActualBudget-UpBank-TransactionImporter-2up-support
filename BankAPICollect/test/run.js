// Dependency-free tests: node test/run.js
const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'abup-test-'));

const cron = require('../src/cron');
const { toActualTransactions, formatDate } = require('../src/transform');
const config = require('../src/config');
const { sinceFor, resolveTarget } = require('../src/sync.js');

let passed = 0;
function test(name, fn) {
    try { fn(); passed++; } catch (e) { console.error(`✗ ${name}\n  ${e.message}`); process.exitCode = 1; }
}

// ---------- cron ----------
const from = new Date('2026-12-01T05:07:30Z');
test('hourly', () => assert.deepStrictEqual(
    cron.nextRuns('0 * * * *', 'Australia/Brisbane', 2, from).map(d => d.toISOString()),
    ['2026-12-01T06:00:00.000Z', '2026-12-01T07:00:00.000Z']));
test('daily in local timezone', () => assert.strictEqual(
    cron.nextRuns('30 6 * * *', 'Australia/Brisbane', 1, from)[0].toISOString(), '2026-12-01T20:30:00.000Z'));
test('weekly across DST', () => assert.strictEqual(
    cron.nextRuns('0 9 * * 1', 'Australia/Sydney', 1, from)[0].toISOString(), '2026-12-06T22:00:00.000Z'));
test('half-hour timezone', () => assert.strictEqual(
    cron.nextRuns('0 0 1 * *', 'Asia/Kolkata', 1, from)[0].toISOString(), '2026-12-31T18:30:00.000Z'));
test('dom OR dow', () => assert.deepStrictEqual(
    cron.nextRuns('0 12 13 * 5', 'UTC', 2, from).map(d => d.toISOString().slice(0, 10)), ['2026-12-04', '2026-12-11']));
test('validation', () => {
    assert.ok(cron.validate('61 * * * *'));
    assert.ok(cron.validate('* * *'));
    assert.ok(cron.validate('*/0 * * * *'));
    assert.strictEqual(cron.validate('@daily'), null);
    assert.strictEqual(cron.validate('0 9 * * mon-fri'), null);
    assert.ok(!cron.isValidTimezone('Mars/Base'));
});

// ---------- transform ----------
const tx = (id, value, desc, extra = {}) => ({
    id,
    attributes: {
        status: extra.status || 'SETTLED', description: desc, amount: { value: String(value) },
        createdAt: '2026-11-30T14:30:00Z', settledAt: '2026-11-30T14:30:00Z', cashback: extra.cashback || null,
    },
    relationships: { transferAccount: { data: extra.transfer ? { id: extra.transfer } : null } },
});
const payees = [{ id: 'p-2up', transfer_acct: 'act-2up' }, { id: 'p-spend', transfer_acct: 'act-spend' }];
const mapping = { 'up-spend': 'act-spend', 'up-2up': 'act-2up' };
const settings = { timezone: 'Australia/Brisbane' };

test('dates use configured timezone', () => {
    assert.strictEqual(formatDate({ createdAt: '2026-11-30T14:30:00Z' }, settings), '2026-12-01');
    assert.strictEqual(formatDate({ createdAt: '2026-11-30T14:30:00Z' }, { timezone: '', utcOffset: 0 }), '2026-11-30');
    assert.strictEqual(formatDate({ createdAt: '2026-11-30T14:30:00Z' }, { timezone: '', utcOffset: 10 }), '2026-12-01');
});
test('transfer to mapped 2Up uses transfer payee', () => {
    const [t] = toActualTransactions([tx('t1', -100, 'Transfer to 2Up', { transfer: 'up-2up' })], 'act-spend', mapping, payees, settings);
    assert.strictEqual(t.payee, 'p-2up');
    assert.strictEqual(t.amount, -10000);
});
test('round up gets suffix and note', () => {
    const [t] = toActualTransactions([tx('t2', 0.8, 'Round Up', { transfer: 'up-spend' })], 'act-2up', mapping, payees, settings);
    assert.strictEqual(t.imported_id, 't2-roundup');
    assert.strictEqual(t.notes, 'Round Up');
});
test('unmapped transfer imports as normal', () => {
    const [t] = toActualTransactions([tx('t3', -5, 'Transfer to Natalia', { transfer: 'up-other' })], 'act-spend', mapping, payees, settings);
    assert.strictEqual(t.payee, undefined);
    assert.strictEqual(t.payee_name, 'Transfer to Natalia');
});
test('cashback adds second transaction', () => {
    const out = toActualTransactions([tx('t4', -5.5, 'Coffee', { cashback: { description: 'Perk Up', amount: { value: '5.50' } } })], 'act-spend', mapping, payees, settings);
    assert.strictEqual(out.length, 2);
    assert.strictEqual(out[1].imported_id, 't4-cashback');
    assert.strictEqual(out[1].amount, 550);
});
test('held transactions are uncleared', () => {
    const [t] = toActualTransactions([tx('t5', -1, 'Pending', { status: 'HELD' })], 'act-spend', mapping, payees, settings);
    assert.strictEqual(t.cleared, false);
});

// ---------- config ----------
test('legacy env with extra tokens', () => {
    const cfg = config.fromEnv({
        UP_BANK_ACCESS_TOKEN: 'up:yeah:a', UP_BANK_ACCESS_TOKEN_2: 'up:yeah:b', UP_BANK_PROFILE_NAME_2: 'Natalia',
        UP_BANK_ACCESS_TOKENS: '{"Extra":"up:yeah:c","Dup":"up:yeah:a"}', UP_ACCOUNT_MAPPING: '{"x":"y"}',
        CRON_SCHEDULE: '5 0 * * *', UTC_TIMEZONE_OFFSET: '+10',
    });
    assert.deepStrictEqual(cfg.upProfiles.map(p => p.name), ['Primary', 'Extra', 'Natalia']);
    assert.deepStrictEqual(cfg.mappings, { x: 'y' });
    assert.strictEqual(cfg.settings.utcOffset, 10);
    assert.strictEqual(cfg.settings.timezone, '');
    assert.strictEqual(cfg.settings.fullSyncOnStartup, true);
});
test('patch keeps secrets when blank and hides them publicly', () => {
    config._reset();
    config.save(config.applyPatch({
        upProfiles: [{ name: 'David', token: 'up:yeah:secret1' }],
        actual: { serverUrl: 'http://a:5006/', password: 'pw1', syncId: 's' },
    }));
    const id = config.load().upProfiles[0].id;
    const next = config.applyPatch({ upProfiles: [{ id, name: 'Dave' }], actual: { password: '' } });
    assert.strictEqual(next.upProfiles[0].token, 'up:yeah:secret1');
    assert.strictEqual(next.actual.password, 'pw1');
    assert.strictEqual(next.actual.serverUrl, 'http://a:5006');
    const pub = JSON.stringify(config.publicView(next));
    assert.ok(!pub.includes('secret1') && !pub.includes('pw1'));
    assert.strictEqual(fs.statSync(config.CONFIG_PATH).mode & 0o777, 0o600);
});
test('web password hashing', () => {
    const cfg = config.applyPatch({ webui: { newPassword: 'correct horse' } });
    assert.ok(config.verifyPassword('correct horse', cfg));
    assert.ok(!config.verifyPassword('wrong', cfg));
});

// ---------- sync helpers ----------
test('since: incremental respects sync start', () => {
    const recent = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    assert.strictEqual(sinceFor('incremental', { lookbackDays: 7, syncStart: recent }), `${recent}T00:00:00Z`);
    assert.strictEqual(sinceFor('full', { syncStart: '' }), '2015-01-01T00:00:00Z');
});
test('mapping resolution', () => {
    const actual = [{ id: 'a1', name: 'Spending' }, { id: 'a2', name: '2Up' }];
    const cfg = { mappings: { u2: 'a2', u3: '', u4: 'gone' }, settings: { matchByName: true } };
    assert.strictEqual(resolveTarget({ id: 'u1', displayName: 'spending' }, cfg, actual).id, 'a1');
    assert.strictEqual(resolveTarget({ id: 'u2', displayName: 'x' }, cfg, actual).id, 'a2');
    assert.ok(resolveTarget({ id: 'u3', displayName: 'Spending' }, cfg, actual).skip);
    assert.ok(resolveTarget({ id: 'u4', displayName: 'x' }, cfg, actual).skip);
});

console.log(`${passed} tests passed${process.exitCode ? ' (with failures above)' : ''}`);
