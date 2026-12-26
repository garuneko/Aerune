// ログイン情報の保存と読み込み。読めないファイルは、控えを取るまで上書きしない。
const fs = require('fs');

function parseJson(text) {
    try { return { ok: true, value: JSON.parse(text) }; }
    catch { return { ok: false }; }
}

// allowPlainText: 暗号化の仕組みがない環境（Linuxの一部）でだけ true にする
function createSessionStore(filePath, safeStorage, { allowPlainText = false } = {}) {
    let queue = Promise.resolve();
    // 保存が重なっても、呼ばれた順に書く
    const inOrder = task => {
        const run = queue.then(task);
        queue = run.catch(() => {});
        return run;
    };

    async function readRaw() {
        try { return await fs.promises.readFile(filePath); }
        catch (error) {
            if (error.code === 'ENOENT') return null;
            throw error;
        }
    }

    async function decode(raw) {
        // 暗号化を使えない環境では平文で保存されている
        const plain = parseJson(raw.toString('utf8'));
        if (plain.ok) return { value: plain.value, encrypted: false };
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(raw);
        return { value: JSON.parse(result), encrypted: true, shouldReEncrypt };
    }

    // 前の控えを上書きしないように、空いている名前で残す
    async function backUp(raw) {
        for (let n = 1; ; n++) {
            const backupPath = `${filePath}.unreadable${n === 1 ? '' : `-${n}`}`;
            try {
                await fs.promises.writeFile(backupPath, raw, { flag: 'wx', mode: 0o600 });
                return;
            } catch (error) {
                if (error.code !== 'EEXIST') throw error;
                if (raw.equals(await fs.promises.readFile(backupPath))) return;
            }
        }
    }

    async function encode(sessionData, keepEncrypted) {
        const text = JSON.stringify(sessionData);
        if (await safeStorage.isAsyncEncryptionAvailable()) return safeStorage.encryptStringAsync(text);
        if (!allowPlainText || keepEncrypted) throw new Error('Encryption is not available.');
        return text;
    }

    async function replaceFile(data) {
        // 途中で落ちても元のファイルが残るように、別名で書いてから置き換える
        const tempPath = `${filePath}.tmp`;
        await fs.promises.writeFile(tempPath, data, { mode: 0o600 });
        await fs.promises.rename(tempPath, filePath);
    }

    async function write(sessionData) {
        const raw = await readRaw();
        const current = raw && await decode(raw).catch(() => null);
        const data = await encode(sessionData, Boolean(raw) && current?.encrypted !== false);
        if (raw && !current) await backUp(raw);
        await replaceFile(data);
    }

    async function read() {
        try {
            const raw = await readRaw();
            if (!raw) return { status: 'empty', accounts: null };
            const { value, shouldReEncrypt } = await decode(raw);
            if (shouldReEncrypt) await encode(value, true).then(replaceFile).catch(() => {});
            return { status: 'ok', accounts: value };
        } catch (error) {
            console.warn('load-session:', error?.message || error);
            return { status: 'unreadable', accounts: null };
        }
    }

    return {
        load: () => inOrder(read),
        save: sessionData => inOrder(() => write(sessionData))
    };
}

module.exports = { createSessionStore };
