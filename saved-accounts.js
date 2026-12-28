// 保存済みアカウントのログイン情報の扱い

// 同じアカウントの情報だけを新しくする。一覧にないアカウントなら null
function withUpdatedSession(accounts, session) {
    const index = accounts.findIndex(account => account.did === session.did);
    if (index < 0) return null;
    const next = accounts.slice();
    next[index] = { ...accounts[index], ...session };
    return next;
}

// サーバーがログインを断ったか（つながらない、混んでいる、などは含まない）
function isLoginRejected(error) {
    return ['ExpiredToken', 'InvalidToken', 'AccountTakedown', 'AccountDeactivated', 'InvalidDID'].includes(error?.error)
        || [401, 403].includes(error?.status);
}

module.exports = { isLoginRejected, withUpdatedSession };
