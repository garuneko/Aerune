const test = require('node:test');
const assert = require('node:assert/strict');
const { linkify, renderRichText } = require('../utils.js');
const { createPostElement } = require('../post-renderer.js');

// createPostElement は document.createElement だけを使うので、最小の代役で足りる
global.document = {
    createElement: () => ({ dataset: {}, classList: { add() {} }, innerHTML: '' })
};

const ctx = {
    api: { session: null },
    t: (key, name) => (key === 'reposted_by' ? `🔁 ${name} がリポスト` : key),
    getIcon: () => '',
    nsfwBlur: true,
    aeruneBookmarks: new Set()
};

function post(record = {}) {
    return { uri: 'at://post/1', cid: 'c', author: { did: 'did:a', handle: 'a.test' }, record: { text: 'hi', ...record } };
}

test('linkify keeps quotes in a URL inside the attribute value', () => {
    const html = linkify('https://example.com/"title="TEST');
    assert.ok(!html.includes('"title='));
    assert.ok(html.includes('data-ext="https://example.com/&quot;title=&quot;TEST"'));
});

test('linkify still links ordinary URLs, mail addresses and mentions', () => {
    assert.equal(
        linkify('https://example.com/?a=1&b=2'),
        '<a href="#" data-ext="https://example.com/?a=1&amp;b=2">https://example.com/?a=1&amp;b=2</a>'
    );
    assert.ok(linkify('a@example.com').includes('data-ext="mailto:a@example.com"'));
    assert.ok(linkify('hi @a.test').includes('data-profile="a.test"'));
});

test('renderRichText escapes markup when a post has no facets', () => {
    assert.equal(renderRichText({ text: '<b>x</b>\n"y"' }), '&lt;b&gt;x&lt;/b&gt;<br>&quot;y&quot;');
});

test('the repost label escapes the display name', () => {
    const reason = { $type: 'app.bsky.feed.defs#reasonRepost', by: { displayName: '<b>name</b>', handle: 'b.test' } };
    const html = createPostElement(post(), ctx, false, false, reason).innerHTML;
    assert.ok(html.includes('🔁 &lt;b&gt;name&lt;/b&gt; がリポスト'));
    assert.ok(!html.includes('<b>name'));
});

test('the timestamp attribute escapes the raw value', () => {
    const html = createPostElement(post({ createdAt: '2026-01-01 (")' }), ctx).innerHTML;
    assert.ok(html.includes('data-ts="2026-01-01 (&quot;)"'));
});
