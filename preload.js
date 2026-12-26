// 画面に渡す窓口。ここに書いたことだけができる。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('aeruneHost', {
    saveSession: sessionData => ipcRenderer.invoke('save-session', sessionData),
    loadSession: () => ipcRenderer.invoke('load-session'),
    clearCache: () => ipcRenderer.invoke('clear-cache'),
    openExternal: url => ipcRenderer.invoke('open-external', url),
    copyText: text => ipcRenderer.invoke('copy-text', text),

    video: {
        isSupported: () => ipcRenderer.invoke('video-supported'),
        // 利用者が選んだファイルの場所はここで調べる。画面は場所の文字列を渡せない。
        register: async file => {
            let filePath = '';
            try { filePath = webUtils.getPathForFile(file); } catch { /* 下書きから戻した動画は場所を持たない */ }
            const source = filePath
                ? { path: filePath }
                : { name: file.name || '', data: new Uint8Array(await file.arrayBuffer()) };
            return ipcRenderer.invoke('video-register', source);
        },
        release: inputId => ipcRenderer.invoke('video-release', inputId),
        probe: inputId => ipcRenderer.invoke('video-probe', inputId),
        compress: options => ipcRenderer.invoke('video-compress-start', options),
        cancel: jobId => ipcRenderer.invoke('video-compress-cancel', jobId),
        onProgress: callback => {
            ipcRenderer.on('video-compress-progress', (_event, data) => callback(data));
        }
    }
});
