// OSに渡してよいリンクだけを通す。投稿のリンクは他人が書いたものなので、ここで必ず絞る。
const ALLOWED = new Set(['https:', 'http:', 'mailto:']);

function safeExternalUrl(value) {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value);
        return ALLOWED.has(url.protocol) ? url.toString() : null;
    } catch {
        return null;
    }
}

module.exports = { safeExternalUrl };
