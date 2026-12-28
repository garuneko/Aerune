const test = require('node:test');
const assert = require('node:assert/strict');
const BskyAPI = require('../bsky-api.js');
const { isLoginRejected, withUpdatedSession } = require('../saved-accounts.js');

const HOUR = 3600e3;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// 更新すると、古いほうは2時間で使えなくなるサーバー（Bluesky と同じ決まり）
function fakeServer(t) {
    const server = { now: 0, online: true };
    const me = { did: 'did:plc:me', handle: 'me.test', active: true };
    const validUntil = {};
    let count = 0;
    const issue = () => {
        count++;
        validUntil[`r${count}`] = server.now + 90 * 24 * HOUR;
        validUntil[`a${count}`] = server.now + 2 * HOUR;
        return { ...me, accessJwt: `a${count}`, refreshJwt: `r${count}` };
    };
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        if (!server.online) throw new TypeError('fetch failed');
        const request = new Request(input, init);
        const name = new URL(request.url).pathname.split('/').pop();
        if (name.endsWith('createSession')) return json(issue());
        const token = (request.headers.get('authorization') || '').slice(7);
        if (!(validUntil[token] > server.now)) return json({ error: 'ExpiredToken', message: 'expired' }, 400);
        if (name.endsWith('refreshSession')) {
            validUntil[token] = Math.min(validUntil[token], server.now + 2 * HOUR);
            return json(issue());
        }
        return json(me);
    });
    return server;
}

// アプリと同じつなぎ方で、保存したものから起動する
function launch(disk) {
    let accounts = JSON.parse(disk.text);
    const api = new BskyAPI((event, session) => {
        if (event !== 'update') return;
        accounts = withUpdatedSession(accounts, session) || accounts;
        disk.text = JSON.stringify(accounts);
    });
    return { api, start: () => api.resumeSession(accounts[0]) };
}

test('restarting on later days stays logged in', async t => {
    const server = fakeServer(t);
    const login = await new BskyAPI().login('me', 'x');
    const disk = { text: JSON.stringify([login.data]) };
    for (const hours of [1, 24, 48, 72, 24 * 30]) {
        server.now = hours * HOUR;
        await launch(disk).start();
    }
});

test('tokens refreshed while the app keeps running are saved', async t => {
    const server = fakeServer(t);
    const login = await new BskyAPI().login('me', 'x');
    const disk = { text: JSON.stringify([login.data]) };
    const { api, start } = launch(disk);
    await start();
    for (let hours = 3; hours <= 48; hours += 3) {
        server.now = hours * HOUR;
        await api.agent.getProfile({ actor: 'me.test' });
        assert.equal(JSON.parse(disk.text)[0].refreshJwt, api.session.refreshJwt);
    }
    server.now += 24 * HOUR;
    await launch(disk).start();
});

test('being offline is not a rejected login', async t => {
    const server = fakeServer(t);
    const login = await new BskyAPI().login('me', 'x');
    const disk = { text: JSON.stringify([login.data]) };
    server.online = false;
    await assert.rejects(launch(disk).start(), error => !isLoginRejected(error));
    server.online = true;
    await launch(disk).start();
    server.now = 200 * 24 * HOUR;
    await assert.rejects(launch(disk).start(), isLoginRejected);
});

test('only the same saved account is updated', () => {
    const accounts = [{ did: 'a', refreshJwt: '1', note: 'x' }, { did: 'b', refreshJwt: '2' }];
    assert.deepEqual(withUpdatedSession(accounts, { did: 'a', refreshJwt: '3' }), [{ did: 'a', refreshJwt: '3', note: 'x' }, accounts[1]]);
    assert.equal(withUpdatedSession(accounts, { did: 'gone', refreshJwt: '3' }), null);
    assert.equal(accounts[0].refreshJwt, '1');
});

test('failing to switch keeps the current account usable', async t => {
    const server = fakeServer(t);
    const events = [];
    const api = new BskyAPI(event => events.push(event));
    await api.login('me', 'x');
    const agent = api.agent;
    const other = { did: 'did:plc:other', handle: 'other.test', accessJwt: 'gone', refreshJwt: 'gone', active: true };
    await assert.rejects(api.resumeSession(other), error => isLoginRejected(error));
    assert.equal(api.agent, agent);
    assert.equal(api.session.did, 'did:plc:me');
    assert.ok(!events.includes('expired'));
});

test('losing the connection while renewing is not an expired login', async t => {
    fakeServer(t);
    const api = new BskyAPI();
    const saved = { did: 'did:plc:me', handle: 'me.test', accessJwt: 'old', refreshJwt: 'r', active: true };
    for (const answer of [() => { throw new TypeError('fetch failed'); }, () => json({ error: 'UpstreamFailure' }, 502), () => json({ error: 'RateLimitExceeded' }, 429)]) {
        t.mock.method(globalThis, 'fetch', async (input, init) => (
            new Request(input, init).url.endsWith('refreshSession') ? answer() : json({ error: 'ExpiredToken' }, 400)
        ));
        await assert.rejects(api.resumeSession({ ...saved }), error => !isLoginRejected(error));
    }
});
