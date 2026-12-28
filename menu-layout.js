// サイドバーのメニューの並びと表示・非表示

// 名前は設定に保存されるので、公開後は変えない
const DEFAULT_ORDER = ['home', 'feeds', 'discovery', 'notifications', 'chat', 'search', 'profile', 'bookmarks', 'settings'];
const ORDER_KEY = 'aerune_menu_order';
const HIDDEN_KEY = 'aerune_menu_hidden';
// ブックマークは以前からある設定を使い、前の版での選択を引き継ぐ
const BOOKMARKS_KEY = 'aerune_show_bookmarks';

// 起動時に開く「ホーム」と、隠すと元に戻せなくなる「設定」は、いつも表示する
const canHide = item => item !== 'home' && item !== 'settings';

const parse = value => (value || '').split(',').filter(item => DEFAULT_ORDER.includes(item));

// 知らない項目と重複は捨てる。足りない項目（後の版で増えたものなど）は、初期の並びで直前にある項目の後ろへ補う
function normalizeOrder(items) {
    const order = [...new Set(items)];
    if (!order.length) return DEFAULT_ORDER.slice();
    DEFAULT_ORDER.forEach((item, index) => {
        if (order.includes(item)) return;
        const previous = DEFAULT_ORDER.slice(0, index).reverse().find(other => order.includes(other));
        order.splice(order.indexOf(previous) + 1, 0, item);
    });
    return ['home', ...order.filter(item => item !== 'home')];
}

function loadMenuLayout(storage) {
    const hidden = new Set(parse(storage.getItem(HIDDEN_KEY)).filter(item => canHide(item) && item !== 'bookmarks'));
    if (storage.getItem(BOOKMARKS_KEY) === 'false') hidden.add('bookmarks');
    return { order: normalizeOrder(parse(storage.getItem(ORDER_KEY))), hidden };
}

function saveMenuLayout(storage, { order, hidden }) {
    // 初期の並びなら空で保存し、後の版で初期の並びが変わったときに従わせる
    const value = order.join(',');
    storage.setItem(ORDER_KEY, value === DEFAULT_ORDER.join(',') ? '' : value);
    storage.setItem(HIDDEN_KEY, DEFAULT_ORDER.filter(item => item !== 'bookmarks' && canHide(item) && hidden.has(item)).join(','));
    storage.setItem(BOOKMARKS_KEY, String(!hidden.has('bookmarks')));
}

const defaultMenuLayout = () => ({ order: DEFAULT_ORDER.slice(), hidden: new Set() });

module.exports = { canHide, defaultMenuLayout, loadMenuLayout, saveMenuLayout };
