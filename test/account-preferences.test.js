const test = require('node:test');
const assert = require('node:assert/strict');
const BskyAPI = require('../bsky-api.js');
const prefs = require('../account-preferences.js');

const type = name => `app.bsky.actor.defs#${name}`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const feed = (value, pinned = false) => ({ id: `id-${value}`, type: 'feed', value, pinned });
const following = { id: 'f', type: 'timeline', value: 'following', pinned: true };
const list = { id: 'l', type: 'list', value: 'at://list', pinned: true };
const adult = { $type: type('adultContentPref'), enabled: false };

async function setUp(t, preferences) {
    const server = { preferences, token: 'a1', failReads: false, puts: 0 };
    const me = { did: 'did:plc:me', handle: 'me.test', active: true };
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const request = new Request(input, init);
        const name = new URL(request.url).pathname.split('/').pop();
        if (name.endsWith('createSession')) return json({ ...me, accessJwt: 'a1', refreshJwt: 'r1' });
        if (name.endsWith('refreshSession')) return json({ ...me, accessJwt: server.token, refreshJwt: 'r2' });
        if (request.headers.get('authorization') !== `Bearer ${server.token}`) return json({ error: 'ExpiredToken' }, 400);
        if (name.endsWith('getPreferences')) return server.failReads ? json({ error: 'Unavailable' }, 503) : json({ preferences: server.preferences });
        if (name.endsWith('putPreferences')) {
            server.puts++;
            server.preferences = (await request.json()).preferences;
            return json({});
        }
        return json({}, 404);
    });
    const api = new BskyAPI();
    await api.login('me', 'x');
    return { api, server, items: () => server.preferences.find(p => p.$type === type('savedFeedsPrefV2')).items };
}

test('feed changes keep everything else that was changed elsewhere', async t => {
    const { api, server, items } = await setUp(t, [adult, { $type: type('savedFeedsPrefV2'), items: [following, feed('a'), list, feed('b')] }]);
    // Another app changes the settings while Aerune is open
    server.preferences = [{ ...adult, enabled: true }, { $type: type('savedFeedsPrefV2'), items: [following, feed('a'), list, feed('b'), feed('new')] },
        { $type: type('mutedWordsPref'), items: [{ id: '1', value: 'word', targets: ['content'] }] }];
    const others = structuredClone([server.preferences[0], server.preferences[2]]);
    const change = c => api.updatePreferences(p => prefs.changeSavedItems(p, c));

    // Started together, none of them may undo another
    await Promise.all([change(prefs.pinFeed('a', true)), change(prefs.addFeed(feed('c'))), change(prefs.orderFeeds(['b', 'a']))]);
    assert.deepEqual(items(), [following, feed('b'), list, feed('a', true), feed('new'), feed('c')]);
    await change(prefs.removeFeed('new'));
    assert.deepEqual(items(), [following, feed('b'), list, feed('a', true), feed('c')]);
    assert.deepEqual([server.preferences[0], server.preferences[2]], others);
});

test('nothing is written when the settings cannot be read', async t => {
    const { api, server } = await setUp(t, [adult]);
    server.failReads = true;
    await assert.rejects(api.updatePreferences(p => prefs.changeSavedItems(p, prefs.addFeed(feed('a')))));
    await assert.rejects(api.changeMutedWords({ add: [{ value: 'x', targets: ['content'] }] }));
    server.failReads = false;
    server.preferences = undefined;
    await assert.rejects(api.changeMutedWords({ add: [{ value: 'x', targets: ['content'] }] }));
    assert.equal(server.puts, 0);
});

test('an expired token is renewed before saving', async t => {
    const { api, server, items } = await setUp(t, [adult]);
    server.token = 'a2';
    await api.updatePreferences(p => prefs.changeSavedItems(p, prefs.addFeed(feed('a'))));
    assert.deepEqual(items(), [feed('a')]);
});

test('muted word changes keep words from other apps', async t => {
    const old = { id: '1', value: 'Old', targets: ['content', 'tag'], actorTarget: 'all' };
    const { api, server } = await setUp(t, [{ $type: type('mutedWordsPref'), items: [old, { id: '2', value: 'gone', targets: ['content'] }] }]);
    const added = { value: 'new', targets: ['content'], actorTarget: 'all', expiresAt: null };
    const saved = await api.changeMutedWords({ add: [added], remove: [{ value: 'GONE', targets: ['content'] }] }, []);
    assert.deepEqual(saved, [old, { value: 'new', targets: ['content'], actorTarget: 'all' }]);
    // The last word was removed elsewhere: local copies must not come back
    server.preferences[0].items = [];
    assert.deepEqual(await api.getMutedWords(), []);
    assert.equal((await api.changeMutedWords({ add: [added] }, [old])).length, 1);
});

test('words kept only on this device are uploaded the first time', async t => {
    const { api } = await setUp(t, [adult]);
    assert.equal(await api.getMutedWords(), null);
    const word = value => ({ value, targets: ['content'], actorTarget: 'all' });
    assert.deepEqual(await api.changeMutedWords({ add: [word('b')] }, [word('a')]), [word('a'), word('b')]);
});

test('old style feeds are carried over and labelers stay unique', async t => {
    const old = { $type: type('savedFeedsPref'), pinned: ['a'], saved: ['a', 'b'] };
    const { api, server } = await setUp(t, [old]);
    const next = await api.updatePreferences(p => prefs.changeSavedItems(p, prefs.pinFeed('b', true)));
    assert.deepEqual(prefs.savedFeeds(next).map(f => [f.value, f.pinned]), [['a', true], ['b', true]]);
    assert.deepEqual(server.preferences[0], old);
    await api.subscribeLabeler('did:plc:l');
    await api.subscribeLabeler('did:plc:l');
    assert.deepEqual(await api.getSubscribedLabelerDids(), ['did:plc:l']);
    await api.unsubscribeLabeler('did:plc:l');
    assert.deepEqual(await api.getSubscribedLabelerDids(), []);
});
