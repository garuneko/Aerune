const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSessionStore } = require('../session-store.js');

// 本物の代わりに、前後を入れ替えるだけの暗号
const flip = text => Buffer.from(text).reverse();
const fakeStorage = (available = true, shouldReEncrypt = false) => ({
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async text => Buffer.concat([Buffer.from('v10'), flip(text)]),
    decryptStringAsync: async data => {
        if (data.subarray(0, 3).toString() !== 'v10') throw new Error('cannot decrypt');
        return { result: flip(data.subarray(3)).toString(), shouldReEncrypt };
    }
});

function tempFile(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aerune-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, 'session.json');
}

const accounts = [{ did: 'did:a' }, { did: 'did:b' }];
const quiet = t => t.mock.method(console, 'warn', () => {});

test('saved accounts are encrypted and come back', async t => {
    const file = tempFile(t);
    const store = createSessionStore(file, fakeStorage());
    await store.save(accounts);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('did:a'));
    assert.deepEqual(await store.load(), { status: 'ok', accounts });
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['session.json']);
});

test('no file is reported as empty, not as unreadable', async t => {
    assert.deepEqual(await createSessionStore(tempFile(t), fakeStorage()).load(), { status: 'empty', accounts: null });
});

test('a plain text file is still read when encryption becomes available', async t => {
    const file = tempFile(t);
    await createSessionStore(file, fakeStorage(false), { allowPlainText: true }).save(accounts);
    assert.deepEqual((await createSessionStore(file, fakeStorage()).load()).accounts, accounts);
});

test('an unreadable file stays until a copy exists, and copies are not overwritten', async t => {
    const file = tempFile(t);
    quiet(t);
    const store = createSessionStore(file, fakeStorage());
    for (const [content, copy] of [['broken 1', '.unreadable'], ['broken 2', '.unreadable-2']]) {
        fs.writeFileSync(file, content);
        assert.equal((await store.load()).status, 'unreadable');
        assert.equal(fs.readFileSync(file, 'utf8'), content);
        await store.save(accounts);
        assert.equal(fs.readFileSync(file + copy, 'utf8'), content);
        assert.equal((await store.load()).status, 'ok');
    }
    assert.equal(fs.readFileSync(`${file}.unreadable`, 'utf8'), 'broken 1');
});

test('an unreadable file is not replaced when the copy fails', async t => {
    const file = tempFile(t);
    fs.writeFileSync(file, 'broken');
    fs.mkdirSync(`${file}.unreadable`);
    await assert.rejects(createSessionStore(file, fakeStorage()).save(accounts));
    assert.equal(fs.readFileSync(file, 'utf8'), 'broken');
});

test('a file that recovers can be read again', async t => {
    const file = tempFile(t);
    quiet(t);
    const storage = fakeStorage();
    const store = createSessionStore(file, storage);
    await store.save(accounts);
    const { decryptStringAsync } = storage;
    storage.decryptStringAsync = async () => { throw new Error('temporarily unavailable'); };
    assert.equal((await store.load()).status, 'unreadable');
    storage.decryptStringAsync = decryptStringAsync;
    assert.deepEqual(await store.load(), { status: 'ok', accounts });
});

test('encrypted logins are never replaced with plain text', async t => {
    const file = tempFile(t);
    await createSessionStore(file, fakeStorage()).save(accounts);
    const before = fs.readFileSync(file);
    for (const allowPlainText of [false, true]) {
        await assert.rejects(createSessionStore(file, fakeStorage(false), { allowPlainText }).save([]));
        assert.ok(before.equals(fs.readFileSync(file)));
    }
});

test('plain text is not written unless it is allowed', async t => {
    const file = tempFile(t);
    await assert.rejects(createSessionStore(file, fakeStorage(false)).save(accounts));
    assert.equal(fs.existsSync(file), false);
});

test('overlapping saves finish in the order they were made', async t => {
    const store = createSessionStore(tempFile(t), fakeStorage());
    await Promise.all([1, 2, 3, 4, 5].map(n => store.save([{ did: `did:${n}` }])));
    assert.deepEqual((await store.load()).accounts, [{ did: 'did:5' }]);
});
