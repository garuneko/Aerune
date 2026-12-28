// bsky-api.js
// BskyAgent の薄いラッパー。actions.js や view-loader.js から使用

const { BskyAgent, RichText } = require('@atproto/api');
const { changeLabelers, changeMutedWords, labelerDids, mutedWords } = require('./account-preferences.js');

class BskyAPI {
    // onSessionChange(event, session): ログイン情報が更新されたり、期限が切れたりしたときに呼ばれる
    constructor(onSessionChange) {
        this._onSessionChange = onSessionChange;
        this.agent = this._createAgent();
        this.chatAgent = null;
        this._preferencesQueue = Promise.resolve();
        this.RichText = RichText;
    }

    // ─── セッション情報 ───────────────────────────────────────────
    get session() { return this.agent.session; }

    // ─── PDS URL 取得 ─────────────────────────────────────────────
    get pdsUrl() {
        let url = 'https://bsky.social';
        if (this.agent.pdsUrl) url = this.agent.pdsUrl;
        else if (this.agent.api?.xrpc?.uri) url = this.agent.api.xrpc.uri;
        return url.toString().replace(/\/$/, '');
    }

    // ─── ログイン / セッション ─────────────────────────────────────
    _createAgent(fetchHandler) {
        const agent = new BskyAgent({
            service: 'https://bsky.social',
            fetch: fetchHandler,
            persistSession: (event, session) => {
                // 切り替えに失敗したアカウントのことで、いまのアカウントを期限切れにしない
                if (event === 'update' || agent === this.agent) this._onSessionChange?.(event, session);
            }
        });
        return agent;
    }

    // 成功するまで、いまのアカウントの接続は手放さない
    async login(identifier, password) {
        const agent = this._createAgent();
        const res = await agent.login({ identifier, password });
        this._useAgent(agent);
        return res;
    }

    async resumeSession(sessionData) {
        // ライブラリは更新の失敗をどれも「期限切れ」にするので、つながらなかっただけかを自分で見分ける
        let connectionError = null;
        const agent = this._createAgent(async (...args) => {
            connectionError = null;
            try {
                const res = await fetch(...args);
                if (res.status === 429 || res.status >= 500) {
                    connectionError = Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
                }
                return res;
            } catch (e) {
                connectionError = e;
                throw e;
            }
        });
        try {
            const res = await agent.resumeSession(sessionData);
            this._useAgent(agent);
            return res;
        } catch (e) {
            throw connectionError || e;
        }
    }

    // ログアウトしたあとに、前のアカウントで通信しないようにする
    clearSession() {
        this._useAgent(this._createAgent());
    }

    _useAgent(agent) {
        this.agent = agent;
        this._initChatAgent();
    }

    _initChatAgent() {
        this.chatAgent = this.agent.withProxy('bsky_chat', 'did:web:api.bsky.chat');
    }

    async _xrpc(endpoint, query = undefined, options = {}, isRetry = false) {
        const url = new URL(`${this.pdsUrl}/xrpc/${endpoint}`);
        if (query) {
            for (const [key, value] of Object.entries(query)) {
                if (value == null) continue;
                if (Array.isArray(value)) {
                    value.forEach(v => { if (v != null) url.searchParams.append(key, v); });
                } else {
                    url.searchParams.set(key, value);
                }
            }
        }

        const headers = { ...(options.headers || {}) };
        if (this.session?.accessJwt) headers.Authorization = `Bearer ${this.session.accessJwt}`;
        const fetchOptions = { method: options.method || 'GET', headers };
        if (options.body !== undefined) {
            headers['Content-Type'] = 'application/json';
            fetchOptions.body = JSON.stringify(options.body);
        }

        const res = await fetch(url.toString(), fetchOptions);
        const text = await res.text();
        let data = null;
        if (text) {
            try { data = JSON.parse(text); }
            catch { data = { message: text }; }
        }
        // 期限切れなら、ログイン情報を新しくして一度だけやり直す（agent を通さない通信なので自分で行う）
        if (res.status === 400 && data?.error === 'ExpiredToken' && !isRetry && this.session) {
            await this.agent.sessionManager.refreshSession();
            if (this.session) return this._xrpc(endpoint, query, options, true);
        }
        if (!res.ok) {
            const message = data?.message || data?.error || `HTTP ${res.status}`;
            throw new Error(message);
        }
        return { data };
    }

    // ─── プロフィール ─────────────────────────────────────────────
    async getProfile(actor) { return await this.agent.getProfile({ actor }); }

// ─── タイムライン / フィード ──────────────────────────────────
    async getTimeline(limit = 30, cursor = undefined) { 
        const params = { limit };
        if (cursor) params.cursor = cursor;
        return await this.agent.getTimeline(params); 
    }

    async getFeed(uri, limit = 30, cursor = undefined) {
        const params = { feed: uri, limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.feed.getFeed', params);
    }

    async getPreferences() {
        return await this._xrpc('app.bsky.actor.getPreferences');
    }

    async putPreferences(preferences) {
        return await this._xrpc('app.bsky.actor.putPreferences', undefined, {
            method: 'POST',
            body: { preferences }
        });
    }

    // 最新の設定を読み、change が返した内容を保存する。読めなければ何も書かない。
    // 続けて変えても前の変更を消さないように、1つずつ順に行う
    updatePreferences(change) {
        const did = this.session?.did;
        const run = this._preferencesQueue.then(async () => {
            const { data } = await this.getPreferences();
            if (!Array.isArray(data?.preferences)) throw new Error('Preferences could not be read.');
            if (!did || this.session?.did !== did) throw new Error('The account was changed.');
            const next = change(data.preferences);
            await this.putPreferences(next);
            return next;
        });
        this._preferencesQueue = run.catch(() => {});
        return run;
    }

    async getMutedWords() {
        const res = await this.getPreferences();
        return mutedWords(res.data.preferences || []);
    }

    async changeMutedWords(change, localWords) {
        return mutedWords(await this.updatePreferences(preferences => changeMutedWords(preferences, change, localWords)));
    }

    async getListMutes(limit = 50, cursor = undefined) {
        const params = { limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.graph.getListMutes', params);
    }

    async getListBlocks(limit = 50, cursor = undefined) {
        const params = { limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.graph.getListBlocks', params);
    }

    async muteActorList(listUri) {
        return await this._xrpc('app.bsky.graph.muteActorList', undefined, {
            method: 'POST',
            body: { list: listUri }
        });
    }

    async unmuteActorList(listUri) {
        return await this._xrpc('app.bsky.graph.unmuteActorList', undefined, {
            method: 'POST',
            body: { list: listUri }
        });
    }

    async blockActorList(listUri) {
        return await this.agent.com.atproto.repo.createRecord({
            repo: this.session.did,
            collection: 'app.bsky.graph.listblock',
            record: {
                $type: 'app.bsky.graph.listblock',
                subject: listUri,
                createdAt: new Date().toISOString()
            }
        });
    }

    async unblockActorList(blockUri) {
        const rkey = String(blockUri || '').split('/').pop();
        if (!rkey) throw new Error('Missing block record URI.');
        return await this.agent.com.atproto.repo.deleteRecord({
            repo: this.session.did,
            collection: 'app.bsky.graph.listblock',
            rkey
        });
    }

    async getLabelerServices(dids) {
        if (!dids?.length) return { data: { views: [] } };
        return await this._xrpc('app.bsky.labeler.getServices', { dids });
    }

    async getSubscribedLabelerDids() {
        const res = await this.getPreferences();
        return labelerDids(res.data.preferences || []);
    }

    async configureSubscribedLabelers() {
        const dids = await this.getSubscribedLabelerDids();
        this.agent.configureLabelers?.(dids);
        return dids;
    }

    async _changeSubscribedLabelers(change) {
        const dids = labelerDids(await this.updatePreferences(preferences => changeLabelers(preferences, change)));
        this.agent.configureLabelers?.(dids);
    }

    async subscribeLabeler(didOrHandle) {
        const did = String(didOrHandle || '').startsWith('did:')
            ? didOrHandle
            : (await this.resolveHandle(String(didOrHandle || '').replace(/^@/, ''))).data.did;
        await this._changeSubscribedLabelers(dids => [...dids, did]);
        return did;
    }

    async unsubscribeLabeler(did) {
        await this._changeSubscribedLabelers(dids => dids.filter(item => item !== did));
    }

    async getFeedGenerators(uris) {
        if (!uris?.length) return { data: { feeds: [] } };
        return await this._xrpc('app.bsky.feed.getFeedGenerators', { feeds: uris });
    }

    async getSuggestedFeeds(limit = 50) {
        return await this._xrpc('app.bsky.feed.getSuggestedFeeds', { limit });
    }

    async searchFeeds(query, limit = 50) {
        return await this._xrpc('app.bsky.unspecced.getPopularFeedGenerators', { query, limit });
    }

    async resolveHandle(handle) {
        return await this._xrpc('com.atproto.identity.resolveHandle', { handle });
    }

    async getServiceAuth(aud, lxm, exp = Math.floor(Date.now() / 1000) + 1800) {
        return await this._xrpc('com.atproto.server.getServiceAuth', { aud, exp, lxm });
    }

    pdsDid() {
        try {
            const host = new URL(this.pdsUrl).host;
            return `did:web:${host}`;
        } catch {
            return 'did:web:bsky.social';
        }
    }

    async getVideoUploadLimits() {
        const auth = await this.getServiceAuth('did:web:video.bsky.app', 'app.bsky.video.getUploadLimits');
        const res = await fetch('https://video.bsky.app/xrpc/app.bsky.video.getUploadLimits', {
            headers: { Authorization: `Bearer ${auth.data.token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
        return { data };
    }

    async uploadVideoToBluesky(videoBlob, options = {}) {
        const tokenRes = await this.getServiceAuth(this.pdsDid(), 'com.atproto.repo.uploadBlob');
        const name = options.name || `video_${Date.now()}.mp4`;
        const url = new URL('https://video.bsky.app/xrpc/app.bsky.video.uploadVideo');
        url.searchParams.set('did', this.session.did);
        url.searchParams.set('name', name);

        options.onProgress?.(0.05);
        const uploadRes = await fetch(url.toString(), {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${tokenRes.data.token}`,
                'Content-Type': 'video/mp4'
            },
            body: videoBlob,
            signal: options.signal
        });
        const uploadText = await uploadRes.text();
        let uploadData = {};
        if (uploadText) {
            try { uploadData = JSON.parse(uploadText); }
            catch { uploadData = { message: uploadText }; }
        }
        if (!uploadRes.ok && uploadRes.status !== 409) {
            throw new Error(uploadData.message || uploadData.error || `HTTP ${uploadRes.status}`);
        }

        options.onProgress?.(0.75);
        const initialStatus = uploadData.jobStatus || uploadData;
        if (initialStatus.blob) {
            options.onProgress?.(1);
            return initialStatus.blob;
        }
        if (!initialStatus.jobId) {
            throw new Error(uploadData.message || uploadData.error || 'Video upload did not return a job id.');
        }
        return await this.pollVideoJob(initialStatus.jobId, options);
    }

    async pollVideoJob(jobId, options = {}) {
        const sleep = (ms) => new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, ms);
            if (options.signal) {
                options.signal.addEventListener('abort', () => {
                    clearTimeout(timer);
                    const err = new Error('Aborted');
                    err.name = 'AbortError';
                    reject(err);
                }, { once: true });
            }
        });

        for (let attempt = 0; attempt < 90; attempt++) {
            if (attempt > 0) await sleep(2000);
            if (options.signal?.aborted) {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                throw err;
            }
            options.onProgress?.(0.75 + Math.min(0.23, attempt / 90 * 0.23));
            const url = new URL('https://video.bsky.app/xrpc/app.bsky.video.getJobStatus');
            url.searchParams.set('jobId', jobId);
            const res = await fetch(url.toString(), { signal: options.signal });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);

            const status = data.jobStatus || data;
            if (status.state === 'JOB_STATE_COMPLETED') {
                if (!status.blob) throw new Error('Video job completed without a blob.');
                options.onProgress?.(1);
                return status.blob;
            }
            if (status.state === 'JOB_STATE_FAILED') {
                throw new Error(status.message || status.error || 'Video processing failed.');
            }
        }
        throw new Error('Video processing timed out.');
    }
    
    async getAuthorFeed(actor, limit = 30, cursor = undefined, filter = undefined) {
        const params = { actor, limit };
        if (cursor) params.cursor = cursor;
        if (filter) params.filter = filter;
        return await this.agent.getAuthorFeed(params); 
    }

    async getActorLikes(actor, limit = 30, cursor = undefined) {
        const params = { actor, limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.feed.getActorLikes', params);
    }

    async searchActors(query, limit = 30, cursor = undefined) {
        const params = { q: query, limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.actor.searchActors', params);
    }

    async getFollows(actor, limit = 50, cursor = undefined) {
        const params = { actor, limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.graph.getFollows', params);
    }

    async getFollowers(actor, limit = 50, cursor = undefined) {
        const params = { actor, limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.graph.getFollowers', params);
    }

    async getSuggestedFollowsByActor(actor) {
        return await this._xrpc('app.bsky.graph.getSuggestedFollowsByActor', { actor });
    }
        
    // ─── スレッド ─────────────────────────────────────────────────
    async getPostThread(uri) {
        return await this.agent.getPostThread({ uri, depth: 10, parentHeight: 10 });
    }

    async getLikes(uri, limit = 100, cursor = undefined) {
        const params = { uri, limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.feed.getLikes', params);
    }

    async getRepostedBy(uri, limit = 100, cursor = undefined) {
        const params = { uri, limit };
        if (cursor) params.cursor = cursor;
        return await this._xrpc('app.bsky.feed.getRepostedBy', params);
    }

    // ─── ポスト取得 ───────────────────────────────────────────────
    async getPosts(uris) { return await this.agent.getPosts({ uris }); }

    // ─── Like ─────────────────────────────────────────────────────
    async like(uri, cid) { return await this.agent.like(uri, cid); }
    async deleteLike(likeUri) { return await this.agent.deleteLike(likeUri); }

    // ─── Repost ───────────────────────────────────────────────────
    async repost(uri, cid) { return await this.agent.repost(uri, cid); }
    async deleteRepost(repostUri) { return await this.agent.deleteRepost(repostUri); }

    // ─── 投稿・削除 ───────────────────────────────────────────────
    async post(postData) { return await this.agent.post(postData); }
    async deletePost(uri) { return await this.agent.deletePost(uri); }

    // ─── Follow ───────────────────────────────────────────────────
    async follow(did) { return await this.agent.follow(did); }
    async deleteFollow(uri) { return await this.agent.deleteFollow(uri); }

    // ─── Mute / Block ─────────────────────────────────────────────
    async mute(did) { return await this.agent.mute(did); }
    async unmute(did) { return await this.agent.unmute(did); }

    // ─── 通知 ─────────────────────────────────────────────────────
    async countUnreadNotifications() { return await this.agent.countUnreadNotifications(); }
    async listNotifications(limit = 30, cursor = undefined) {
        const params = { limit };
        if (cursor) params.cursor = cursor;
        return await this.agent.listNotifications(params);
    }
    async updateSeenNotifications() { return await this.agent.updateSeenNotifications(); }

    // ─── 画像アップロード ─────────────────────────────────────────
    async uploadBlob(uint8array, encoding = 'image/jpeg') {
        return await this.agent.uploadBlob(uint8array, { encoding });
    }

    // ─── Repo操作（pin/unpin） ────────────────────────────────────
    async getRepoRecord(collection, rkey) {
        return await this.agent.com.atproto.repo.getRecord({
            repo: this.session.did,
            collection,
            rkey
        });
    }

    // swapCid を渡すと、保存先の内容がその版のままのときだけ書き換える
    async putRepoRecord(collection, rkey, record, swapCid = undefined) {
        return await this.agent.com.atproto.repo.putRecord({
            repo: this.session.did,
            collection,
            rkey,
            record,
            ...(swapCid ? { swapRecord: swapCid } : {})
        });
    }

    // ─── Mute/Block リスト ────────────────────────────────────────
    async getMutes(limit = 50) { return await this.agent.app.bsky.graph.getMutes({ limit }); }
    async getBlocks(limit = 50) { return await this.agent.app.bsky.graph.getBlocks({ limit }); }

    // ─── 検索 ─────────────────────────────────────────────────────
    async searchPosts(query, limit = 30, cursor = undefined) {
        const params = { q: query, limit };
        if (cursor) params.cursor = cursor;
        return await this.agent.app.bsky.feed.searchPosts(params);
    }

    async reportPost(uri, cid, reasonType, reason = '') {
        const body = {
            reasonType,
            subject: {
                $type: 'com.atproto.repo.strongRef',
                uri,
                cid
            }
        };
        if (String(reason || '').trim()) body.reason = String(reason).trim();
        return await this._xrpc('com.atproto.moderation.createReport', undefined, {
            method: 'POST',
            body
        });
    }

    async reportAccount(did, reasonType, reason = '') {
        const body = {
            reasonType,
            subject: {
                $type: 'com.atproto.admin.defs#repoRef',
                did
            }
        };
        if (String(reason || '').trim()) body.reason = String(reason).trim();
        return await this._xrpc('com.atproto.moderation.createReport', undefined, {
            method: 'POST',
            body
        });
    }
        
    // ─── チャット ─────────────────────────────────────────────────
    getChatAgent() {
        if (!this.chatAgent) this._initChatAgent();
        return this.chatAgent;
    }

    async getConvoAvailability(memberDid) {
        const member = String(memberDid || '').trim();
        if (!member || member === this.session?.did) return { data: { canChat: false, convo: null } };

        const chat = this.getChatAgent();
        const method = chat?.chat?.bsky?.convo?.getConvoAvailability;
        if (typeof method === 'function') {
            try {
                return await method.call(chat.chat.bsky.convo, { members: [member] });
            } catch {}
        }

        const request = async (baseUrl, members, useProxy) => {
            const url = new URL(`${baseUrl.replace(/\/$/, '')}/xrpc/chat.bsky.convo.getConvoAvailability`);
            for (const m of members) url.searchParams.append('members', m);
            const headers = { Authorization: `Bearer ${this.session.accessJwt}` };
            if (useProxy) headers['atproto-proxy'] = 'did:web:api.bsky.chat#bsky_chat';
            const res = await fetch(url.toString(), { headers });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
            return { data };
        };

        try {
            return await request(this.pdsUrl, [member], true);
        } catch {
            return await request('https://api.bsky.chat', [this.session.did, member], false);
        }
    }
}

module.exports = BskyAPI;
