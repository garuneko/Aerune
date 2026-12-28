// Bluesky の設定（preferences）の書き換え。
// 設定は1つのまとまりで保存されるので、最新の内容のうち、変えたい所だけを差し替える。
const SAVED_FEEDS = 'app.bsky.actor.defs#savedFeedsPrefV2';
const OLD_SAVED_FEEDS = 'app.bsky.actor.defs#savedFeedsPref';
const MUTED_WORDS = 'app.bsky.actor.defs#mutedWordsPref';
const LABELERS = 'app.bsky.actor.defs#labelersPref';

const find = (preferences, type) => preferences.find(pref => pref?.$type === type);

// 同じ種類の設定だけを入れ替える。ほかの設定と並び順には触らない
function replacePreference(preferences, next) {
    const index = preferences.findIndex(pref => pref?.$type === next.$type);
    return index < 0 ? [...preferences, next] : preferences.with(index, next);
}

// ─── フィード ───────────────────────────────────────────────────

const isFeed = item => (item?.type || 'feed') === 'feed' && !!item?.value;

// 「フォロー中」やリストも含む、保存済みの項目
function savedItems(preferences) {
    const current = find(preferences, SAVED_FEEDS);
    if (Array.isArray(current?.items)) return current.items;
    const old = find(preferences, OLD_SAVED_FEEDS);
    const pinned = old?.pinned || [];
    return [...new Set([...pinned, ...(old?.saved || [])])]
        .filter(Boolean)
        .map(uri => ({ id: uri, type: 'feed', value: uri, pinned: pinned.includes(uri) }));
}

const savedFeeds = preferences => savedItems(preferences)
    .filter(isFeed)
    .map(item => ({ id: item.id || item.value, type: 'feed', value: item.value, pinned: !!item.pinned }));

const changeSavedItems = (preferences, change) =>
    replacePreference(preferences, { ...find(preferences, SAVED_FEEDS), $type: SAVED_FEEDS, items: change(savedItems(preferences)) });

const addFeed = ({ id, value, pinned }) => items =>
    items.some(item => isFeed(item) && item.value === value) ? items : [...items, { id, type: 'feed', value, pinned: !!pinned }];
const removeFeed = uri => items => items.filter(item => !(isFeed(item) && item.value === uri));
const pinFeed = (uri, pinned) => items => items.map(item => isFeed(item) && item.value === uri ? { ...item, pinned } : item);

// フィードどうしの順番だけを変える。ほかの項目は元の位置に残し、知らないフィードは最後に置く
const orderFeeds = uris => items => {
    const rank = item => {
        const index = uris.indexOf(item.value);
        return index < 0 ? uris.length : index;
    };
    const feeds = items.filter(isFeed).sort((a, b) => rank(a) - rank(b));
    return items.map(item => isFeed(item) ? feeds.shift() : item);
};

// ─── ミュートワード ─────────────────────────────────────────────

// 一度も保存していないアカウントでは null
const mutedWords = preferences => find(preferences, MUTED_WORDS)?.items ?? null;

const sameMutedWord = (a, b) => a.value.toLowerCase() === b.value.toLowerCase()
    && [...(a.targets || [])].sort().join() === [...(b.targets || [])].sort().join();

// localWords: サーバーに一度も保存していないときに、手元にだけある分
function changeMutedWords(preferences, { add = [], remove = [] }, localWords = []) {
    const items = (mutedWords(preferences) ?? localWords)
        .filter(item => ![...add, ...remove].some(word => sameMutedWord(item, word)))
        .concat(add)
        .map(({ expiresAt, ...item }) => expiresAt ? { ...item, expiresAt } : item);
    return replacePreference(preferences, { ...find(preferences, MUTED_WORDS), $type: MUTED_WORDS, items });
}

// ─── ラベラー ───────────────────────────────────────────────────

const labelerDids = preferences =>
    (preferences.findLast(pref => pref?.$type === LABELERS)?.labelers || []).map(labeler => labeler.did).filter(Boolean);

const changeLabelers = (preferences, change) => [
    ...preferences.filter(pref => pref?.$type !== LABELERS),
    { $type: LABELERS, labelers: [...new Set(change(labelerDids(preferences)))].map(did => ({ did })) }
];

module.exports = {
    addFeed, changeLabelers, changeMutedWords, changeSavedItems, labelerDids, mutedWords,
    orderFeeds, pinFeed, removeFeed, sameMutedWord, savedFeeds
};
