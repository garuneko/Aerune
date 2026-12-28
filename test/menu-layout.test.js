const test = require('node:test');
const assert = require('node:assert/strict');
const { canHide, defaultMenuLayout, loadMenuLayout, saveMenuLayout } = require('../menu-layout.js');

const INITIAL = ['home', 'feeds', 'discovery', 'notifications', 'chat', 'search', 'profile', 'bookmarks', 'settings'];

function storage(values = {}) {
    const map = new Map(Object.entries(values));
    return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
}

test('without saved values the menu keeps its initial order and shows everything', () => {
    assert.deepEqual(loadMenuLayout(storage()), { order: INITIAL, hidden: new Set() });
    assert.deepEqual(defaultMenuLayout().order, INITIAL);
});

test('an edited menu survives a restart', () => {
    const saved = storage();
    const layout = {
        order: ['home', 'search', 'notifications', 'feeds', 'bookmarks', 'settings', 'discovery', 'chat', 'profile'],
        hidden: new Set(['chat', 'bookmarks'])
    };
    saveMenuLayout(saved, layout);
    assert.deepEqual(loadMenuLayout(saved), layout);
});

test('the bookmark choice made in earlier versions is kept', () => {
    assert.deepEqual([...loadMenuLayout(storage({ aerune_show_bookmarks: 'false' })).hidden], ['bookmarks']);
    assert.equal(loadMenuLayout(storage({ aerune_show_bookmarks: 'true' })).hidden.size, 0);

    const saved = storage();
    saveMenuLayout(saved, { order: INITIAL, hidden: new Set(['bookmarks']) });
    assert.equal(saved.getItem('aerune_show_bookmarks'), 'false');
});

test('the initial order is saved as empty so that later versions can change it', () => {
    const saved = storage({ aerune_menu_order: 'home,search' });
    saveMenuLayout(saved, defaultMenuLayout());
    assert.equal(saved.getItem('aerune_menu_order'), '');
});

test('damaged values never lose, repeat or hide a required item', () => {
    const { order, hidden } = loadMenuLayout(storage({
        aerune_menu_order: 'settings,unknown,search,search,,home',
        aerune_menu_hidden: 'home,settings,unknown,chat'
    }));
    assert.equal(order[0], 'home');
    assert.deepEqual([...order].sort(), [...INITIAL].sort());
    assert.deepEqual([...hidden], ['chat']);
    assert.deepEqual(INITIAL.filter(item => !canHide(item)), ['home', 'settings']);
});

test('an item missing from the saved order goes after its usual neighbour', () => {
    const { order } = loadMenuLayout(storage({ aerune_menu_order: 'home,profile,chat,search,feeds,discovery,notifications,settings' }));
    assert.equal(order[order.indexOf('profile') + 1], 'bookmarks');
});

test('every language has the names and labels used by the menu editor', () => {
    const { translations } = require('../constants.js');
    const keys = [...INITIAL.map(item => `nav_${item}`),
        ...['title', 'note', 'notifications_hidden', 'always_shown', 'always_first', 'reset', 'done', 'move'].map(key => `menu_edit_${key}`)];
    for (const [language, texts] of Object.entries(translations)) {
        assert.deepEqual(keys.filter(key => !texts[key]), [], language);
    }
});
