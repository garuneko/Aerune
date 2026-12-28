// menu-editor.js
// メニューの編集画面。「完了」を押すまで、元のメニューは変えない
const { canHide, defaultMenuLayout } = require('./menu-layout.js');

class MenuEditor {
    /**
     * @param {Function} t - 翻訳関数
     * @param {(layout: {order: string[], hidden: Set<string>}) => void} onDone - 編集した並びを受け取る
     */
    constructor(t, onDone) {
        this.t = t;
        this.onDone = onDone;
        this.dragged = null;

        const get = id => document.getElementById(id);
        this.els = {
            modal: get('menu-modal'), form: get('menu-form'), list: get('menu-list'), note: get('menu-notif-note'),
            reset: get('menu-reset'), cancel: get('menu-cancel')
        };
        this.els.form.addEventListener('submit', e => { e.preventDefault(); this.done(); });
        this.els.form.addEventListener('change', () => this.refresh());
        this.els.reset.addEventListener('click', () => this.render(defaultMenuLayout()));
        this.els.cancel.addEventListener('click', () => this.close());

        const list = this.els.list;
        list.addEventListener('pointerdown', e => this.startDrag(e));
        list.addEventListener('pointermove', e => this.drag(e));
        list.addEventListener('lostpointercapture', () => this.endDrag());
        list.addEventListener('keydown', e => this.moveByKey(e));
    }

    get isOpen() { return !this.els.modal.classList.contains('hidden'); }

    open(layout) {
        this.previousFocus = document.activeElement;
        this.render(layout);
        this.els.modal.classList.remove('hidden');
        this.els.list.querySelector('.menu-handle').focus();
    }

    close() {
        this.els.modal.classList.add('hidden');
        this.previousFocus?.focus?.();
    }

    done() {
        const layout = this.layout();
        this.close();
        this.onDone(layout);
    }

    layout() {
        const rows = Array.from(this.els.list.children);
        return {
            order: rows.map(row => row.dataset.item),
            hidden: new Set(rows.filter(row => row.querySelector('input')?.checked === false).map(row => row.dataset.item))
        };
    }

    render({ order, hidden }) {
        this.els.list.replaceChildren(...order.map(item => this.row(item, !hidden.has(item))));
        this.refresh();
    }

    row(item, visible) {
        const name = this.t(`nav_${item}`);
        const row = document.createElement('li');
        row.className = 'menu-row';
        row.dataset.item = item;

        const label = document.createElement('label');
        const title = document.createElement('span');
        title.className = 'menu-name';
        title.textContent = name;
        if (canHide(item)) {
            const toggle = document.createElement('input');
            toggle.type = 'checkbox';
            toggle.checked = visible;
            label.append(toggle, title);
        } else {
            const note = document.createElement('span');
            note.className = 'menu-fixed';
            note.textContent = this.t(item === 'home' ? 'menu_edit_always_first' : 'menu_edit_always_shown');
            label.append(title, note);
        }
        row.append(label);

        if (item !== 'home') {
            const handle = document.createElement('button');
            handle.type = 'button';
            handle.className = 'menu-handle';
            handle.textContent = '≡';
            handle.title = this.t('menu_edit_move');
            handle.setAttribute('aria-label', `${name}: ${handle.title}`);
            row.append(handle);
        }
        return row;
    }

    refresh() {
        this.els.note.classList.toggle('hidden', !this.layout().hidden.has('notifications'));
    }

    startDrag(e) {
        const handle = e.target.closest('.menu-handle');
        if (!handle || e.button !== 0) return;
        this.dragged = handle.closest('.menu-row');
        this.dragged.classList.add('dragging');
        // 行は動かすたびに入れ替わるので、動かない一覧のほうで受け取り続ける
        this.els.list.setPointerCapture(e.pointerId);
    }

    drag(e) {
        if (!this.dragged) return;
        // 先頭の「ホーム」は動かさない
        const others = Array.from(this.els.list.children).slice(1).filter(row => row !== this.dragged);
        const next = others.find(row => {
            const { top, height } = row.getBoundingClientRect();
            return e.clientY < top + height / 2;
        }) || null;
        if (this.dragged.nextElementSibling !== next) this.els.list.insertBefore(this.dragged, next);
    }

    endDrag() {
        this.dragged?.classList.remove('dragging');
        this.dragged = null;
    }

    moveByKey(e) {
        const handle = e.target.closest('.menu-handle');
        if (!handle || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const row = handle.closest('.menu-row');
        if (e.key === 'ArrowDown') row.nextElementSibling?.after(row);
        else if (row.previousElementSibling !== this.els.list.firstElementChild) row.previousElementSibling.before(row);
        handle.focus();
    }
}

module.exports = MenuEditor;
