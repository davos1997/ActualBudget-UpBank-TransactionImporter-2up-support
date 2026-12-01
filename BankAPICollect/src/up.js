// Minimal Up Bank API client (uses Node's built-in fetch).
// Supports several access tokens so that two Up customers who share a 2Up
// account can both be synced. Accounts visible to more than one token (e.g. the
// joint 2Up account) are de-duplicated so their transactions are imported once.

const UP_API = (process.env.UP_API_BASE || 'https://api.up.com.au/api/v1').replace(/\/+$/, '');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function upGet(url, token, params = {}, attempt = 1) {
    const u = new URL(url.startsWith('http') ? url : `${UP_API}${url}`);
    for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '' && !u.searchParams.has(k)) u.searchParams.set(k, v);
    }
    const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });

    if (res.status === 429 && attempt <= 5) {
        const wait = (parseInt(res.headers.get('retry-after'), 10) || attempt * 5) * 1000;
        console.warn(`Up API rate limit hit, retrying in ${wait / 1000}s`);
        await sleep(wait);
        return upGet(url, token, params, attempt + 1);
    }
    if (!res.ok) {
        let detail = '';
        try {
            const body = await res.json();
            detail = body.errors?.map(e => e.detail || e.title).join('; ') || '';
        } catch { /* ignore */ }
        const err = new Error(`Up API ${res.status}${detail ? `: ${detail}` : ''}`);
        err.status = res.status;
        throw err;
    }
    return res.json();
}

async function getAllPages(path, token, params) {
    let results = [];
    let next = path;
    let first = true;
    while (next) {
        const page = await upGet(next, token, first ? params : {});
        first = false;
        results = results.concat(page.data);
        next = page.links?.next || null;
    }
    return results;
}

/** Check a token is valid. Resolves to true or throws. */
async function ping(token) {
    await upGet('/util/ping', token);
    return true;
}

async function listAccounts(token) {
    // Paginate: people with 2Up + several Savers can easily exceed one page.
    return getAllPages('/accounts', token, { 'page[size]': 100 });
}

async function listTransactions(accountId, token, since) {
    return getAllPages(`/accounts/${accountId}/transactions`, token, {
        'page[size]': 100,
        'filter[since]': since,
    });
}

function summariseAccount(a) {
    return {
        id: a.id,
        displayName: a.attributes.displayName,
        accountType: a.attributes.accountType,       // TRANSACTIONAL | SAVER | HOME_LOAN
        ownershipType: a.attributes.ownershipType,   // INDIVIDUAL | JOINT (2Up)
        balance: a.attributes.balance?.value,
    };
}

/**
 * Discover every account visible to every configured Up token.
 * Returns { accounts: [{...summary, profiles: [{id,name}], token}], errors: [] }
 * where `token` is the first token that can read the account.
 */
async function discoverAccounts(profiles) {
    const byId = new Map();
    const errors = [];

    for (const profile of profiles) {
        try {
            const accounts = await listAccounts(profile.token);
            for (const a of accounts) {
                const existing = byId.get(a.id);
                if (existing) {
                    existing.profiles.push({ id: profile.id, name: profile.name });
                } else {
                    byId.set(a.id, {
                        ...summariseAccount(a),
                        profiles: [{ id: profile.id, name: profile.name }],
                        token: profile.token,
                    });
                }
            }
        } catch (e) {
            console.error(`Could not load accounts for Up user "${profile.name}": ${e.message}`);
            errors.push({ profile: profile.name, error: e.message });
        }
    }

    return { accounts: [...byId.values()], errors };
}

module.exports = { ping, listAccounts, listTransactions, discoverAccounts, summariseAccount };
