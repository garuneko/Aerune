// post-edit.js
// ポストの編集：編集できるかの判定、保存するレコードの組み立て、保存と反映の確認。
// Bluesky側の決まり（atproto の post-edit.ts）：投稿から5分以内に1回だけ。
// 変えられるのは本文と画像の説明（ALT）など。リンク・メンション・タグの行き先や添付は変えられない。
const { RichText, UnicodeString } = require('@atproto/api');

const EDIT_WINDOW_MS = 5 * 60 * 1000;
const MIN_ACCOUNT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_GRAPHEMES = 300;
const POST_COLLECTION = 'app.bsky.feed.post';

// 保存はできたが反映を確認できなかったポスト。もう一度は編集できない
const unconfirmedUris = new Set();

class PostEditError extends Error {
    constructor(code, cause) {
        super(code);
        this.name = 'PostEditError';
        this.code = code;
        if (cause) this.cause = cause;
    }
}

// ─── 編集できるかの判定 ───────────────────────────────────────────
function editTimeRemaining(post, now = Date.now()) {
    const indexedAt = new Date(post?.indexedAt || '').getTime();
    if (Number.isNaN(indexedAt)) return 0;
    return Math.min(EDIT_WINDOW_MS, Math.max(0, indexedAt + EDIT_WINDOW_MS - now));
}

function canEditPost(post, myDid, now = Date.now()) {
    return !!myDid
        && post?.author?.did === myDid
        && typeof post.record?.text === 'string'
        && !post.editedAt
        && !unconfirmedUris.has(post.uri)
        && editTimeRemaining(post, now) > 0;
}

// 作ってから7日たっていないアカウントは編集できない。0なら編集できる
function daysUntilEditable(accountCreatedAt, now = Date.now()) {
    const createdAt = new Date(accountCreatedAt || '').getTime();
    if (Number.isNaN(createdAt)) return 0;
    return Math.max(0, Math.ceil((createdAt + MIN_ACCOUNT_AGE_MS - now) / (24 * 60 * 60 * 1000)));
}

function formatTimeRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function graphemeLength(text) {
    return new RichText({ text }).graphemeLength;
}

// ─── リンク・メンション・タグ ─────────────────────────────────────
function detectTokens(text) {
    const rt = new RichText({ text });
    rt.detectFacetsWithoutResolution();
    return (rt.facets || [])
        .map(facet => ({
            start: facet.index.byteStart,
            end: facet.index.byteEnd,
            text: rt.unicodeText.slice(facet.index.byteStart, facet.index.byteEnd)
        }))
        .sort((a, b) => a.start - b.start);
}

const tokensOverlapping = (tokens, start, end) => tokens.filter(token => token.start < end && token.end > start);
const joinTexts = tokens => tokens.map(token => token.text).join('\n');

function occurrences(bytes, label) {
    const found = [];
    for (let at = 0; at + label.length <= bytes.length; at++) {
        if (label.every((byte, i) => bytes[at + i] === byte)) found.push(at);
    }
    return found;
}

/**
 * 元の本文での位置から、編集後の本文での位置を求める関数を返す。
 * 同じ文字列がいくつもあって、どれのことか決められないときは null になる。
 */
function positionMapper(oldBytes, newBytes) {
    const shorter = Math.min(oldBytes.length, newBytes.length);
    const shift = newBytes.length - oldBytes.length;
    let head = 0;
    while (head < shorter && oldBytes[head] === newBytes[head]) head++;
    let tail = 0;
    while (tail < shorter && oldBytes[oldBytes.length - 1 - tail] === newBytes[newBytes.length - 1 - tail]) tail++;

    return (start, end) => {
        // 書き換えた所より前なら位置はそのまま、後ろなら増減した分だけずれる
        const beforeEdit = end <= head;
        const afterEdit = start >= oldBytes.length - tail;
        if (beforeEdit && (!afterEdit || shift === 0)) return start;
        if (afterEdit && !beforeEdit) return start + shift;
        // 前後の両方を書き換えたときは、同じ文字列の数が変わっていなければ、何番目かで決める
        const label = oldBytes.slice(start, end);
        const before = occurrences(oldBytes, label);
        const after = occurrences(newBytes, label);
        return before.length === after.length ? after[before.indexOf(start)] : null;
    };
}

/**
 * 元のリンクなどを、編集後の本文の同じ文字列の位置へ付け直す。並び順は変えない。
 * 消えた・増えた・書き換わったもの、位置を決められないものがあれば null。
 */
function moveFacets(record, newText) {
    const oldBytes = new UnicodeString(record.text).utf8;
    const newPosition = positionMapper(oldBytes, new UnicodeString(newText).utf8);
    const oldTokens = detectTokens(record.text);
    const newTokens = detectTokens(newText);
    const facets = (record.facets || []).map(facet => ({ ...facet, index: { ...facet.index } }));
    const kept = [];
    let cursor = 0;

    for (const facet of [...facets].sort((a, b) => a.index.byteStart - b.index.byteStart)) {
        const { byteStart, byteEnd } = facet.index;
        if (!(byteStart >= 0 && byteStart < byteEnd && byteEnd <= oldBytes.length)) return null;
        const start = newPosition(byteStart, byteEnd);
        if (start === null || start < cursor) return null;
        const end = start + byteEnd - byteStart;
        // 「#a」が「#ab」になったような、つながって別の物になった場合も変更とみなす
        if (joinTexts(tokensOverlapping(oldTokens, byteStart, byteEnd)) !== joinTexts(tokensOverlapping(newTokens, start, end))) return null;
        facet.index = { ...facet.index, byteStart: start, byteEnd: end };
        kept.push({ start, end });
        cursor = end;
    }

    // 元からリンクになっていなかった文字列は、そのままでよい
    const plain = oldTokens
        .filter(token => !(record.facets || []).some(f => f.index.byteStart < token.end && f.index.byteEnd > token.start))
        .map(token => token.text);
    for (const token of newTokens) {
        if (tokensOverlapping(kept, token.start, token.end).length) continue;
        const known = plain.indexOf(token.text);
        if (known < 0) return null;
        plain.splice(known, 1);
    }
    return facets;
}

// ─── 画像の説明（ALT） ────────────────────────────────────────────
const mediaOf = embed => (String(embed?.$type || '').startsWith('app.bsky.embed.recordWithMedia') ? embed.media : embed);
const imageListKey = media => ['images', 'items'].find(key => Array.isArray(media?.[key]));
const hasAlt = item => typeof item?.alt === 'string';

function imageAlts(embed) {
    const media = mediaOf(embed);
    return (media?.[imageListKey(media)] || []).filter(hasAlt).map(item => item.alt);
}

// 投稿の表示用データから、編集画面に並べる画像の小さな絵を取り出す
function imageThumbs(embedView) {
    const media = mediaOf(embedView);
    return (media?.[imageListKey(media)] || []).filter(hasAlt).map(item => item.thumb || item.thumbnail || item.fullsize || '');
}

function withImageAlts(embed, alts) {
    const media = mediaOf(embed);
    const key = imageListKey(media);
    if (!key) return embed;
    let next = 0;
    const items = media[key].map(item => {
        if (!hasAlt(item)) return item;
        const alt = alts[next++];
        return alt === undefined ? item : { ...item, alt };
    });
    const nextMedia = { ...media, [key]: items };
    return media === embed ? nextMedia : { ...embed, media: nextMedia };
}

// ─── 保存 ─────────────────────────────────────────────────────────
function buildEditedRecord(original, { text, alts = [] }) {
    const record = { ...original };
    if (text !== original.text) {
        const facets = moveFacets(original, text);
        if (!facets) throw new PostEditError('facets-changed');
        record.text = text;
        if (facets.length) record.facets = facets;
        else delete record.facets;
    }
    if (original.embed) record.embed = withImageAlts(original.embed, alts);
    return record;
}

function parsePostUri(uri) {
    const [, , repo, collection, rkey] = String(uri || '').split('/');
    return { repo, collection, rkey };
}

async function waitForEdit(api, uri, cid, { attempts, delay }) {
    for (let i = 0; i < attempts; i++) {
        if (i > 0) await new Promise(resolve => setTimeout(resolve, delay));
        const post = await api.getPosts([uri]).then(res => res.data.posts[0]).catch(() => null);
        if (post?.cid === cid) return post;
    }
    return null;
}

/**
 * 編集を保存し、表示用の新しいポストを返す。
 * 保存先（PDS）は条件に合わない編集も受け取ってしまうので、反映されたかを必ず確かめる。
 */
async function savePostEdit(api, post, changes, { attempts = 15, delay = 1000 } = {}) {
    const { rkey } = parsePostUri(post.uri);
    const current = (await api.getRepoRecord(POST_COLLECTION, rkey)).data;
    if (current.cid !== post.cid) throw new PostEditError('post-changed');
    // 読み込みを待つ間に、時間切れやアカウントの切り替えが起きていないかも含めて確かめる
    if (!canEditPost(post, api.session?.did)) throw new PostEditError('expired');

    const record = buildEditedRecord(current.value, changes);
    const notConfirmed = cause => {
        unconfirmedUris.add(post.uri);
        return new PostEditError('not-confirmed', cause);
    };
    let savedCid;
    try {
        savedCid = (await api.putRepoRecord(POST_COLLECTION, rkey, record, post.cid)).data.cid;
    } catch (e) {
        if (e?.error === 'InvalidSwap') throw new PostEditError('post-changed', e);
        if (e?.status >= 400 && e.status < 500) throw e;
        // 返事を受け取れなかっただけで、保存は済んでいるかもしれない。保存先を読み直して確かめる
        const stored = await api.getRepoRecord(POST_COLLECTION, rkey).then(res => res.data).catch(() => null);
        if (!stored) throw notConfirmed(e);
        if (stored.cid === post.cid) throw e;
        if (stored.value.text !== record.text) throw new PostEditError('post-changed', e);
        savedCid = stored.cid;
    }

    const updated = await waitForEdit(api, post.uri, savedCid, { attempts, delay });
    if (!updated) throw notConfirmed();
    return { ...updated, editedAt: updated.editedAt || new Date().toISOString() };
}

module.exports = {
    EDIT_WINDOW_MS,
    MAX_GRAPHEMES,
    PostEditError,
    editTimeRemaining,
    canEditPost,
    daysUntilEditable,
    formatTimeRemaining,
    graphemeLength,
    moveFacets,
    imageAlts,
    imageThumbs,
    buildEditedRecord,
    savePostEdit
};
