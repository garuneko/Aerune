const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const source = fs.readFileSync(require.resolve('../post-renderer.js'), 'utf8');

// 動画の本体は別のサーバーへ転送されるので、この指定がないと再生できない
test('posted videos are requested with CORS', () => {
    const lines = source.split('\n').filter(line => line.includes('<video '));
    assert.ok(lines.length > 0);
    for (const line of lines) assert.match(line, /crossorigin="anonymous"/);
});
