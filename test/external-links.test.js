const test = require('node:test');
const assert = require('node:assert/strict');
const { safeExternalUrl } = require('../external-links.js');

test('web and mail links are allowed', () => {
    assert.equal(safeExternalUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
    assert.equal(safeExternalUrl('http://example.com/'), 'http://example.com/');
    assert.equal(safeExternalUrl('mailto:a@example.com'), 'mailto:a@example.com');
});

test('everything else is refused', () => {
    for (const url of ['file:///etc/hosts', 'smb://host/share', 'javascript:alert(1)', 'data:text/html,x',
        'ms-settings:', 'JaVaScRiPt:1', 'example.com', '', null, undefined, {}]) {
        assert.equal(safeExternalUrl(url), null, String(url));
    }
});
