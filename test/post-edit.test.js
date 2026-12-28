const test = require('node:test');
const assert = require('node:assert/strict');
const { RichText } = require('@atproto/api');
const {
    PostEditError, buildEditedRecord, canEditPost, daysUntilEditable, editTimeRemaining,
    formatTimeRemaining, imageAlts, moveFacets, savePostEdit
} = require('../post-edit.js');

const ME = 'did:plc:me';
const now = Date.parse('2026-12-27T00:00:00Z');
const ago = ms => new Date(now - ms).toISOString();
const makePost = (extra = {}) => ({
    uri: `at://${ME}/app.bsky.feed.post/abc`, cid: 'old', author: { did: ME },
    record: { text: 'hello' }, indexedAt: new Date().toISOString(), ...extra
});
const makeRecord = text => {
    const rt = new RichText({ text });
    rt.detectFacetsWithoutResolution();
    return { $type: 'app.bsky.feed.post', text, facets: rt.facets, createdAt: ago(0) };
};
const labels = (text, facets) => facets.map(f => Buffer.from(text).subarray(f.index.byteStart, f.index.byteEnd).toString());

test('only my own unedited post can be edited, for five minutes after indexing', () => {
    const post = makePost({ indexedAt: ago(60_000) });
    assert.equal(canEditPost(post, ME, now), true);
    assert.equal(canEditPost(post, 'did:plc:other', now), false);
    assert.equal(canEditPost(post, undefined, now), false);
    assert.equal(canEditPost({ ...post, editedAt: ago(0) }, ME, now), false);
    assert.equal(canEditPost({ ...post, indexedAt: ago(300_000) }, ME, now), false);
    assert.equal(canEditPost({ ...post, indexedAt: undefined }, ME, now), false);
    assert.equal(editTimeRemaining({ indexedAt: ago(-60_000) }, now), 300_000);
    assert.equal(formatTimeRemaining(61_001), '1:02');
});

test('new accounts wait until they are seven days old', () => {
    const day = 86_400_000;
    assert.equal(daysUntilEditable(ago(8 * day), now), 0);
    assert.equal(daysUntilEditable(ago(5.5 * day), now), 2);
    assert.equal(daysUntilEditable(undefined, now), 0);
});

test('links, mentions and tags follow the text around them', () => {
    const record = makeRecord('誤字 #タグ と https://example.com/a 👍 @me.test');
    const next = '直した長い文 #タグ と https://example.com/a 👨‍👩‍👧 @me.test です';
    const moved = moveFacets(record, next);
    assert.deepEqual(labels(next, moved), ['#タグ', 'https://example.com/a', '@me.test']);
    assert.deepEqual(moved.map(f => f.features), record.facets.map(f => f.features));
    assert.equal(record.facets[0].index.byteStart, 7, 'original is not modified');
});

test('changing, adding, removing or reordering a link, mention or tag is refused', () => {
    const record = makeRecord('see #aa and #bb');
    for (const next of ['see #aab and #bb', 'see #aa', 'see #bb and #aa', 'see #aa and #bb #cc', 'see #aa and #bb https://example.com']) {
        assert.equal(moveFacets(record, next), null, next);
    }
    assert.throws(() => buildEditedRecord(record, { text: 'none' }), e => e instanceof PostEditError && e.code === 'facets-changed');
});

test('shortened links and text that was never a link are kept as they are', () => {
    const text = 'read example.com/long... or #plain';
    const record = { text, facets: [{ index: { byteStart: 5, byteEnd: 24 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/long/path' }] }] };
    const next = 'please read example.com/long... or #plain';
    const moved = moveFacets(record, next);
    assert.deepEqual(labels(next, moved), ['example.com/long...']);
    assert.equal(moved[0].features[0].uri, 'https://example.com/long/path');
});

test('a link stays on its own words when the same words appear elsewhere', () => {
    const link = (text, label, nth, uri) => {
        let at = -1;
        for (let i = 0; i < nth; i++) at = text.indexOf(label, at + 1);
        const byteStart = Buffer.byteLength(text.slice(0, at));
        return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(label) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] };
    };
    const cases = [
        // [元の本文, 語, リンクのある番号, 編集後の本文, 編集後の番号（決められなければ null）]
        ['example.com example.com', 'example.com', [2], 'x example.com example.com', [2]],
        ['example.com example.com', 'example.com', [1], 'example.com example.com x', [1]],
        ['春 案内、詳しくは案内', '案内', [2], '🌸 春 案内、詳しくは案内', [2]],
        ['春 案内、詳しくは案内', '案内', [1], '🌸 春 案内、詳しくは案内', [1]],
        ['春 案内、詳しくは案内', '案内', [2], '🌸 春 案内、詳しくは案内です👍', [2]],
        ['春 案内、詳しくは案内', '案内', [2], '詳しくは案内', [1]],
        ['春 案内、詳しくは案内', '案内', [2], '春の案内と案内、詳しくは案内', [3]],
        ['春 案内、詳しくは案内', '案内', [1, 2], '🌸 春 案内、詳しくは案内です', [1, 2]],
        ['春 案内、詳しくは案内', '案内', [2], '🌸 案内 案内、くわしくは案内です', null],
        ['案内 案内', '案内', [2], '案内 案内 案内', null],
        ['案内 案内', '案内', [1, 2], '案内', null]
    ];
    for (const [text, label, from, next, to] of cases) {
        const facets = from.map(nth => link(text, label, nth, `https://example.com/${nth}`));
        const expected = to && to.map((nth, i) => link(next, label, nth, `https://example.com/${from[i]}`));
        assert.deepEqual(moveFacets({ text, facets }, next), expected, next);
    }
});

test('only text and ALT change in the saved record', () => {
    const blob = { $type: 'blob', ref: 'x' };
    const images = { $type: 'app.bsky.embed.images', images: [{ image: blob, alt: '' }, { image: blob, alt: 'b' }] };
    const quote = { $type: 'app.bsky.embed.record', record: { uri: 'u', cid: 'c' } };
    const original = { text: 'a', langs: ['ja'], reply: { x: 1 }, embed: { $type: 'app.bsky.embed.recordWithMedia', media: images, record: quote } };
    const before = structuredClone(original);
    const edited = buildEditedRecord(original, { text: 'b', alts: ['new', 'b'] });
    assert.deepEqual(imageAlts(edited.embed), ['new', 'b']);
    assert.deepEqual(original, before);
    edited.text = 'a';
    edited.embed.media.images[0].alt = '';
    assert.deepEqual(edited, before);

    const gallery = { embed: { $type: 'app.bsky.embed.gallery', items: [{ image: blob, alt: 'x' }, { other: 1 }] }, text: '' };
    assert.deepEqual(buildEditedRecord(gallery, { text: '', alts: ['y'] }).embed.items, [{ image: blob, alt: 'y' }, { other: 1 }]);
    const video = { text: 'a', embed: { $type: 'app.bsky.embed.video', video: blob } };
    assert.equal(buildEditedRecord(video, { text: 'b' }).embed, video.embed);
});

function fakeApi({ stored = 'old', putError, savedBeforeError, offlineAfterPut, visible = 1 } = {}) {
    const calls = [];
    return {
        calls, session: { did: ME },
        async getRepoRecord() {
            if (offlineAfterPut && calls.length) throw new Error('offline');
            return calls.length && savedBeforeError
                ? { data: { cid: 'new', value: { text: savedBeforeError } } }
                : { data: { cid: stored, value: { text: 'hello' } } };
        },
        async putRepoRecord(...args) { calls.push(args); if (putError) throw putError; return { data: { cid: 'new' } }; },
        polls: 0,
        async getPosts() { this.polls++; return { data: { posts: [{ uri: 'u', cid: this.polls >= visible ? 'new' : 'old' }] } }; }
    };
}
const fast = { attempts: 3, delay: 1 };

test('saving swaps on the original version and waits until the edit is visible', async () => {
    const api = fakeApi({ visible: 2 });
    const updated = await savePostEdit(api, makePost(), { text: 'bye' }, fast);
    assert.deepEqual(api.calls, [['app.bsky.feed.post', 'abc', { text: 'bye' }, 'old']]);
    assert.equal(updated.cid, 'new');
    assert.ok(updated.editedAt);
    assert.equal(api.polls, 2);
});

test('nothing is written when the post changed elsewhere or the time is up', async () => {
    const changed = fakeApi({ stored: 'other' });
    await assert.rejects(savePostEdit(changed, makePost(), { text: 'x' }, fast), { code: 'post-changed' });
    const late = fakeApi();
    await assert.rejects(savePostEdit(late, makePost({ indexedAt: ago(1e9) }), { text: 'x' }, fast), { code: 'expired' });
    assert.equal(changed.calls.length + late.calls.length, 0);
    const swap = fakeApi({ putError: Object.assign(new Error('x'), { error: 'InvalidSwap' }) });
    await assert.rejects(savePostEdit(swap, makePost(), { text: 'x' }, fast), { code: 'post-changed' });
});

test('an edit the server never shows is reported and cannot be repeated', async () => {
    const api = fakeApi({ visible: 99 });
    const post = makePost({ uri: `at://${ME}/app.bsky.feed.post/unseen` });
    await assert.rejects(savePostEdit(api, post, { text: 'x' }, fast), { code: 'not-confirmed' });
    assert.equal(canEditPost(post, ME), false);
});

test('when the reply to a save is lost, the stored post decides what is reported', async () => {
    const lost = Object.assign(new Error('fetch failed'), { status: 1 });
    const saved = fakeApi({ putError: lost, savedBeforeError: 'bye' });
    assert.equal((await savePostEdit(saved, makePost(), { text: 'bye' }, fast)).cid, 'new');
    assert.equal(saved.calls.length, 1);

    const notSaved = makePost({ uri: `at://${ME}/app.bsky.feed.post/retry` });
    await assert.rejects(savePostEdit(fakeApi({ putError: lost }), notSaved, { text: 'bye' }, fast), lost);
    assert.equal(canEditPost(notSaved, ME), true);

    const other = fakeApi({ putError: lost, savedBeforeError: 'someone else' });
    await assert.rejects(savePostEdit(other, makePost(), { text: 'bye' }, fast), { code: 'post-changed' });

    const unknown = makePost({ uri: `at://${ME}/app.bsky.feed.post/unknown` });
    await assert.rejects(savePostEdit(fakeApi({ putError: lost, offlineAfterPut: true }), unknown, { text: 'bye' }, fast), { code: 'not-confirmed' });
    assert.equal(canEditPost(unknown, ME), false);

    const refused = Object.assign(new Error('no'), { status: 400, error: 'InvalidRequest' });
    await assert.rejects(savePostEdit(fakeApi({ putError: refused, offlineAfterPut: true }), makePost(), { text: 'bye' }, fast), refused);
});

test('nothing is written when time runs out or the account changes while loading', async () => {
    for (const change of [api => { api.session = { did: 'did:plc:other' }; }, (api, post) => { post.indexedAt = ago(1e9); }]) {
        const api = fakeApi();
        const post = makePost();
        const read = api.getRepoRecord;
        api.getRepoRecord = async () => { const res = await read(); change(api, post); return res; };
        await assert.rejects(savePostEdit(api, post, { text: 'x' }, fast), { code: 'expired' });
        assert.equal(api.calls.length, 0);
    }
});

test('every language has the editing messages', () => {
    const { translations } = require('../constants.js');
    const keys = Object.keys(translations.ja).filter(key => /^edit(ed)?(_|$)/.test(key));
    assert.ok(keys.length >= 15);
    for (const lang of Object.keys(translations)) for (const key of keys) assert.ok(translations[lang][key], `${lang}: ${key}`);
});
