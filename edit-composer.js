// edit-composer.js
// ポストの編集画面と、編集ボタンの残り時間の表示
const {
    MAX_GRAPHEMES,
    canEditPost,
    daysUntilEditable,
    editTimeRemaining,
    formatTimeRemaining,
    graphemeLength,
    imageAlts,
    imageThumbs,
    savePostEdit
} = require('./post-edit.js');

const HURRY_MS = 30 * 1000;
const ERROR_KEYS = {
    expired: 'edit_expired',
    'post-changed': 'edit_post_changed',
    'facets-changed': 'edit_facets_changed',
    'not-confirmed': 'edit_not_confirmed'
};

class EditComposer {
    /**
     * @param {BskyAPI} api
     * @param {Function} t - 翻訳関数
     * @param {(post: object) => void} onSaved - 反映された新しいポストを受け取る
     * @param {(uri: string) => object | undefined} getPost
     */
    constructor(api, t, { onSaved, getPost }) {
        this.api = api;
        this.t = t;
        this.onSaved = onSaved;
        this.getPost = getPost;
        this.current = null;
        this.accountCreatedAt = new Map();

        const get = id => document.getElementById(id);
        this.els = {
            modal: get('edit-modal'), form: get('edit-form'), text: get('edit-text'), images: get('edit-images'),
            count: get('edit-count'), time: get('edit-time'), message: get('edit-message'),
            cancel: get('edit-cancel'), save: get('edit-save')
        };
        this.els.form.addEventListener('submit', e => { e.preventDefault(); this.save(); });
        this.els.form.addEventListener('input', () => { this.setMessage(''); this.refresh(); });
        this.els.form.addEventListener('keydown', e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); this.save(); }
        });
        this.els.cancel.addEventListener('click', () => this.cancel());
        setInterval(() => this.tick(), 1000);
    }

    get isOpen() { return !!this.current; }

    async open(post) {
        if (this.isOpen) return;
        const did = this.api.session?.did;
        if (!canEditPost(post, did)) return alert(this.t('edit_expired'));
        const days = daysUntilEditable(await this.fetchAccountCreatedAt(did));
        if (days > 0) return alert(this.t('edit_account_new', String(days)));
        if (this.isOpen || did !== this.api.session?.did) return;

        this.current = { post, alts: imageAlts(post.record.embed), saving: false, previousFocus: document.activeElement };
        this.els.text.value = post.record.text;
        this.renderImages(imageThumbs(post.embed));
        this.setMessage('');
        this.els.modal.classList.remove('hidden');
        this.els.text.focus();
        this.refresh();
    }

    async fetchAccountCreatedAt(did) {
        if (!this.accountCreatedAt.has(did)) {
            const profile = await this.api.getProfile(did).catch(() => null);
            // 取得できないときは止めない。条件に合わなければ、保存のあとの確認で分かる
            if (!profile) return undefined;
            this.accountCreatedAt.set(did, profile.data.createdAt);
        }
        return this.accountCreatedAt.get(did);
    }

    renderImages(thumbs) {
        this.els.images.replaceChildren(...this.current.alts.map((alt, index) => {
            const row = document.createElement('label');
            row.className = 'edit-image-row';
            const img = document.createElement('img');
            if (thumbs[index]) img.src = thumbs[index];
            img.alt = '';
            const input = document.createElement('textarea');
            input.rows = 2;
            input.value = alt;
            input.placeholder = this.t('edit_alt_placeholder', String(index + 1));
            input.setAttribute('aria-label', input.placeholder);
            row.append(img, input);
            return row;
        }));
    }

    values() {
        return {
            text: this.els.text.value.trim(),
            alts: Array.from(this.els.images.querySelectorAll('textarea'), input => input.value)
        };
    }

    isChanged() {
        const { text, alts } = this.values();
        return text !== this.current.post.record.text.trim() || alts.some((alt, i) => alt !== this.current.alts[i]);
    }

    refresh() {
        if (!this.isOpen) return;
        const { post, saving } = this.current;
        const { text } = this.values();
        const remaining = editTimeRemaining(post);
        const over = graphemeLength(text) > MAX_GRAPHEMES;

        this.els.count.textContent = `${graphemeLength(text)} / ${MAX_GRAPHEMES}`;
        this.els.count.classList.toggle('danger-text', over);
        this.els.time.textContent = remaining > 0 ? this.t('edit_time_left', formatTimeRemaining(remaining)) : this.t('edit_expired');
        this.els.time.classList.toggle('danger-text', remaining <= HURRY_MS);
        this.els.text.readOnly = saving;
        this.els.cancel.disabled = saving;
        this.els.save.textContent = this.t(saving ? 'edit_saving' : 'settings_save');
        this.els.save.disabled = saving || over || remaining <= 0 || !this.isChanged() || (!text && !post.record.embed);
    }

    setMessage(message) { this.els.message.textContent = message; }

    async save() {
        this.refresh();
        if (!this.isOpen || this.els.save.disabled) return;
        const { post } = this.current;
        const changes = this.values();
        // 本文を変えていなければ、前後の空白も含めて元のまま残す
        if (changes.text === post.record.text.trim()) changes.text = post.record.text;
        this.current.saving = true;
        this.setMessage('');
        this.refresh();
        try {
            const updated = await savePostEdit(this.api, post, changes);
            this.close();
            this.onSaved(updated);
        } catch (e) {
            console.error('savePostEdit:', e);
            this.current.saving = false;
            this.refresh();
            const message = this.t(ERROR_KEYS[e.code] || 'edit_failed');
            if (e.code === 'not-confirmed') {
                this.close();
                this.tick();
                alert(message);
            } else {
                this.setMessage(message);
            }
        }
    }

    cancel() {
        if (!this.isOpen || this.current.saving) return;
        if (this.isChanged() && !confirm(this.t('edit_discard_confirm'))) return;
        this.close();
    }

    close() {
        const { previousFocus } = this.current;
        this.current = null;
        this.els.modal.classList.add('hidden');
        this.els.images.replaceChildren();
        previousFocus?.focus?.();
    }

    // 1秒ごとに残り時間を書き直し、期限が過ぎたボタンを片づける
    tick() {
        const did = this.api.session?.did;
        for (const button of document.querySelectorAll('.post-edit-btn')) {
            const post = this.getPost(button.closest('.post')?.dataset.uri);
            if (canEditPost(post, did)) button.querySelector('.post-edit-time').textContent = formatTimeRemaining(editTimeRemaining(post));
            else button.remove();
        }
        this.refresh();
    }
}

module.exports = EditComposer;
