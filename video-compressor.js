const { app } = require('electron');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_UPLOAD_BYTES = 100000000;
const activeJobs = new Map();
const inputs = new Map(); // 受付番号 → { path, tempDir }
const ffmpegChecks = new Map();
const TEMP_PREFIX = 'aerune-video-';
// 動画の中に書かれた参照先を、ネットワークへ取りに行かせない
const INPUT_LIMITS = ['-protocol_whitelist', 'file'];
const LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;
const FORBIDDEN_FFMPEG_FLAGS = [
    '--enable-gpl',
    '--enable-nonfree',
    '--enable-libx264',
    '--enable-libx265',
    '--enable-libfdk-aac'
];

function bundledFfmpegPath() {
    if (process.env.AERUNE_FFMPEG_PATH) return process.env.AERUNE_FFMPEG_PATH;
    const platformDir = `${process.platform}-${process.arch}`;
    const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    if (app.isPackaged) {
        return path.join(process.resourcesPath, 'bin', 'ffmpeg', platformDir, exe);
    }
    return path.join(__dirname, 'vendor', 'ffmpeg', platformDir, exe);
}

function isSupported() {
    const key = ffmpegPlatformKey();
    return (key === 'darwin-arm64' || key === 'win32-x64') && fs.existsSync(bundledFfmpegPath());
}

function safeInputName(name) {
    return String(name || '').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(-80) || 'input-video';
}

// Windowsでは、使い終わった直後のファイルをすぐ消せないことがある
function removeTempDir(dir) {
    return fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        .catch(e => console.warn('video temp:', e?.message || e));
}

// 前回の終了時に消せなかった一時フォルダを片付ける。使用中のものを消さないよう、1日以上前のものだけ。
async function removeLeftovers(tempRoot = os.tmpdir(), now = Date.now()) {
    const entries = await fs.promises.readdir(tempRoot, { withFileTypes: true });
    for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith(TEMP_PREFIX)) continue;
        const dir = path.join(tempRoot, entry.name);
        const stat = await fs.promises.stat(dir).catch(() => null);
        if (stat && now - stat.mtimeMs > LEFTOVER_AGE_MS) await removeTempDir(dir);
    }
}

// 場所の分かるファイルはそのまま使い、貼り付けられた動画は一時フォルダに書き出す
async function registerInput(source = {}) {
    const inputId = randomUUID();
    if (source.path) {
        const stat = await fs.promises.stat(source.path);
        if (!path.isAbsolute(source.path) || !stat.isFile()) throw new Error('Input video file was not found.');
        inputs.set(inputId, { path: source.path, tempDir: null });
        return inputId;
    }
    if (!source.data?.byteLength) throw new Error('Video source is missing.');
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `${TEMP_PREFIX}input-`));
    const inputPath = path.join(tempDir, safeInputName(source.name));
    inputs.set(inputId, { path: inputPath, tempDir });
    try {
        await fs.promises.writeFile(inputPath, source.data);
    } catch (error) {
        await releaseInput(inputId);
        throw error;
    }
    return inputId;
}

async function releaseInput(inputId) {
    const input = inputs.get(inputId);
    if (!input) return false;
    inputs.delete(inputId);
    if (input.tempDir) await removeTempDir(input.tempDir);
    return true;
}

function inputPathOf(inputId) {
    const inputPath = inputs.get(inputId)?.path;
    if (!inputPath || !fs.existsSync(inputPath)) throw new Error('Input video file was not found.');
    return inputPath;
}

function cancelledError() {
    const error = new Error('Video compression cancelled.');
    error.name = 'AbortError';
    return error;
}

function runProcess(exe, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(exe, args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        const job = options.jobId ? activeJobs.get(options.jobId) : null;
        if (job) job.child = child;

        let stdout = '';
        let stderr = '';

        child.stdout.on('data', chunk => {
            const text = chunk.toString();
            stdout += text;
            options.onStdout?.(text);
        });
        child.stderr.on('data', chunk => {
            stderr += chunk.toString();
            if (stderr.length > 12000) stderr = stderr.slice(-12000);
        });
        child.on('error', reject);
        child.on('close', code => {
            if (job?.cancelled) {
                reject(cancelledError());
                return;
            }
            if (code === 0) resolve({ stdout, stderr });
            else reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
        });
    });
}

function runProbeProcess(exe, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(exe, args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk.toString(); });
        child.stderr.on('data', chunk => { stderr += chunk.toString(); });
        child.on('error', reject);
        child.on('close', () => resolve({ stdout, stderr }));
    });
}

function ffmpegPlatformKey() {
    return `${process.platform}-${process.arch}`;
}

function hasEncoder(encoders, name) {
    return new RegExp(`(^|\\s)${name}(\\s|$)`).test(encoders);
}

function validateLgplBuild(buildconf, encoders) {
    const hit = FORBIDDEN_FFMPEG_FLAGS.find(flag => buildconf.includes(flag));
    if (hit) throw new Error(`Bundled FFmpeg is not LGPL-safe for Aerune: ${hit}`);
    for (const encoder of ['libx264', 'libx265']) {
        if (hasEncoder(encoders, encoder)) throw new Error(`Bundled FFmpeg exposes forbidden encoder: ${encoder}`);
    }
}

function encoderSmokeArgs(encoder, outputPath) {
    const args = [
        '-hide_banner',
        '-nostdin',
        '-y',
        '-f', 'lavfi',
        '-i', 'color=c=black:s=32x32:d=0.15',
        '-an',
        '-vf', 'format=yuv420p',
        '-frames:v', '4',
        '-c:v', encoder
    ];
    if (encoder === 'h264_videotoolbox') args.push('-allow_sw', '1');
    args.push('-f', 'mp4', outputPath);
    return args;
}

async function encoderWorks(ffmpegPath, encoder) {
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aerune-video-encoder-'));
    const outputPath = path.join(tempDir, `${encoder}.mp4`);
    try {
        await runProcess(ffmpegPath, encoderSmokeArgs(encoder, outputPath));
        return fs.existsSync(outputPath);
    } catch {
        return false;
    } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
}

async function selectWindowsEncoder(ffmpegPath, encoders) {
    if (hasEncoder(encoders, 'h264_mf') && await encoderWorks(ffmpegPath, 'h264_mf')) {
        return 'h264_mf';
    }
    if (hasEncoder(encoders, 'libopenh264')) {
        return 'libopenh264';
    }
    throw new Error('Bundled FFmpeg does not include a usable Windows H.264 encoder (h264_mf or libopenh264).');
}

async function ensureFfmpegCapabilities(ffmpegPath) {
    const platformKey = ffmpegPlatformKey();
    const cacheKey = `${platformKey}:${ffmpegPath}`;
    if (ffmpegChecks.has(cacheKey)) return ffmpegChecks.get(cacheKey);

    const check = (async () => {
        if (!fs.existsSync(ffmpegPath)) {
            throw new Error(`Bundled FFmpeg was not found: ${ffmpegPath}`);
        }
        if (platformKey !== 'darwin-arm64' && platformKey !== 'win32-x64') {
            throw new Error('Local video compression supports macOS arm64 and Windows x64 only.');
        }

        const [buildRes, encoderRes, hwaccelRes] = await Promise.all([
            runProcess(ffmpegPath, ['-hide_banner', '-buildconf']),
            runProcess(ffmpegPath, ['-hide_banner', '-encoders']),
            runProcess(ffmpegPath, ['-hide_banner', '-hwaccels'])
        ]);
        const buildconf = `${buildRes.stdout}\n${buildRes.stderr}`;
        const encoders = `${encoderRes.stdout}\n${encoderRes.stderr}`;
        const hwaccels = `${hwaccelRes.stdout}\n${hwaccelRes.stderr}`;
        validateLgplBuild(buildconf, encoders);

        if (platformKey === 'darwin-arm64') {
            if (!hasEncoder(encoders, 'h264_videotoolbox')) {
                throw new Error('Bundled FFmpeg does not include h264_videotoolbox.');
            }
            if (!hwaccels.includes('videotoolbox')) {
                throw new Error('Bundled FFmpeg does not include VideoToolbox hwaccel support.');
            }
            return { encoder: 'h264_videotoolbox', platformKey };
        }

        return {
            encoder: await selectWindowsEncoder(ffmpegPath, encoders),
            platformKey
        };
    })();
    ffmpegChecks.set(cacheKey, check);
    return check;
}

function parseProbeMetadata(rawText) {
    const text = String(rawText || '');
    const durationMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    const duration = durationMatch
        ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
        : 0;
    let width = 0;
    let height = 0;
    const videoLine = text.split(/\r?\n/).find(line => line.includes('Video:')) || '';
    for (const match of videoLine.matchAll(/\b(\d{2,5})x(\d{2,5})\b/g)) {
        const w = Number(match[1]);
        const h = Number(match[2]);
        if (w >= 32 && h >= 32) {
            width = w;
            height = h;
            break;
        }
    }
    if (!duration || !width || !height) {
        throw new Error('Video metadata could not be read.');
    }
    return { width, height, duration };
}

async function probeVideo(inputId) {
    const ffmpegPath = bundledFfmpegPath();
    await ensureFfmpegCapabilities(ffmpegPath);
    const inputPath = inputPathOf(inputId);
    const result = await runProbeProcess(ffmpegPath, ['-hide_banner', '-nostdin', ...INPUT_LIMITS, '-i', inputPath]);
    return parseProbeMetadata(`${result.stdout}\n${result.stderr}`);
}

function bitratePlan(duration, attempt) {
    const targetBits = attempt.targetBytes * 8;
    const audioBits = attempt.audioBitrate * duration;
    const muxOverheadBits = targetBits * 0.05;
    const videoBps = Math.max(450000, Math.floor((targetBits - audioBits - muxOverheadBits) / duration));
    return {
        videoBps,
        maxrate: Math.floor(videoBps * 1.35),
        bufsize: Math.floor(videoBps * 2)
    };
}

function videoEncoderArgs(encoder, bitrates) {
    const args = ['-c:v', encoder];
    if (encoder === 'h264_videotoolbox') {
        args.push('-allow_sw', '1', '-profile:v', 'main');
    } else if (encoder === 'libopenh264') {
        args.push('-profile:v', 'main');
    }
    args.push(
        '-b:v', String(bitrates.videoBps),
        '-maxrate', String(bitrates.maxrate),
        '-bufsize', String(bitrates.bufsize),
        '-tag:v', 'avc1'
    );
    return args;
}

function ffmpegArgs(inputPath, outputPath, attempt, duration, encoder) {
    const bitrates = bitratePlan(duration, attempt);
    return [
        '-hide_banner',
        '-nostdin',
        '-y',
        ...INPUT_LIMITS,
        '-i', inputPath,
        '-map', '0:v:0',
        '-map', '0:a:0?',
        '-vf', `scale='min(${attempt.maxSide},iw)':'min(${attempt.maxSide},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p`,
        '-fpsmax', '30',
        ...videoEncoderArgs(encoder, bitrates),
        '-c:a', 'aac',
        '-b:a', `${Math.round(attempt.audioBitrate / 1000)}k`,
        '-ac', '2',
        '-ar', '48000',
        '-movflags', '+faststart',
        '-progress', 'pipe:1',
        '-stats_period', '0.25',
        outputPath
    ];
}

function parseProgressChunk(state, chunk) {
    state.buffer += chunk;
    const lines = state.buffer.split(/\r?\n/);
    state.buffer = lines.pop() || '';
    for (const line of lines) {
        const idx = line.indexOf('=');
        if (idx === -1) continue;
        const key = line.slice(0, idx);
        const value = line.slice(idx + 1);
        if (key === 'out_time_ms') {
            const micros = Number(value);
            if (Number.isFinite(micros)) state.outTimeSeconds = micros / 1000000;
        } else if (key === 'out_time_us') {
            const micros = Number(value);
            if (Number.isFinite(micros)) state.outTimeSeconds = micros / 1000000;
        } else if (key === 'progress') {
            state.emit?.(value);
        }
    }
}

async function compressVideo(sender, options = {}) {
    const ffmpegPath = bundledFfmpegPath();
    const capabilities = await ensureFfmpegCapabilities(ffmpegPath);

    const jobId = options.jobId || `video-${Date.now()}`;
    const duration = Math.max(1, Number(options.duration || 0));
    const maxBytes = Number(options.maxBytes || MAX_UPLOAD_BYTES);
    const inputPath = inputPathOf(options.inputId);

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    const attempts = [
        { targetBytes: 95000000, maxSide: 1280, audioBitrate: 128000 },
        { targetBytes: 90000000, maxSide: 960, audioBitrate: 128000 },
        { targetBytes: 75000000, maxSide: 720, audioBitrate: 96000 }
    ];

    const job = { child: null, cancelled: false };
    job.finished = new Promise(resolve => { job.finish = resolve; });
    activeJobs.set(jobId, job);
    // 終了処理の途中では、画面はもう閉じている
    const report = data => {
        if (!sender.isDestroyed()) sender.send('video-compress-progress', { jobId, ...data });
    };
    try {
        for (let i = 0; i < attempts.length; i++) {
            if (job.cancelled) throw cancelledError();
            const attempt = attempts[i];
            const outputPath = path.join(tempDir, `aerune-video-${i + 1}.mp4`);
            const progressState = {
                buffer: '',
                outTimeSeconds: 0,
                emit: () => {
                    const progress = Math.max(0, Math.min(0.99, progressState.outTimeSeconds / duration));
                    report({ attempt: i + 1, progress });
                }
            };
            report({ attempt: i + 1, progress: 0 });
            await runProcess(ffmpegPath, ffmpegArgs(inputPath, outputPath, attempt, duration, capabilities.encoder), {
                jobId,
                onStdout: chunk => parseProgressChunk(progressState, chunk)
            });
            const stat = await fs.promises.stat(outputPath);
            report({ attempt: i + 1, progress: 1, size: stat.size });
            if (stat.size <= maxBytes) {
                return {
                    data: await fs.promises.readFile(outputPath),
                    size: stat.size,
                    name: 'aerune-video.mp4'
                };
            }
        }
        throw new Error('Compressed video still exceeds the Bluesky 100MB limit.');
    } finally {
        await removeTempDir(tempDir);
        activeJobs.delete(jobId);
        job.finish();
    }
}

// child.killed は「合図を送れたか」なので、終わったかどうかは終了コードで見る
function isRunning(child) {
    return Boolean(child) && child.exitCode === null && child.signalCode === null;
}

function stopJob(job) {
    job.cancelled = true;
    const { child } = job;
    if (!isRunning(child)) return;
    child.kill('SIGTERM');
    setTimeout(() => { if (isRunning(child)) child.kill('SIGKILL'); }, 2000).unref();
}

function cancelCompression(jobId) {
    const job = activeJobs.get(jobId);
    if (!job) return false;
    stopJob(job);
    return true;
}

function hasWork() {
    return activeJobs.size > 0 || inputs.size > 0;
}

// 圧縮が終わるのを待ってから、入力側の一時ファイルを消す
async function cleanupAll() {
    const jobs = Array.from(activeJobs.values());
    jobs.forEach(stopJob);
    await Promise.all(jobs.map(job => job.finished));
    await Promise.all(Array.from(inputs.keys(), releaseInput));
}

module.exports = {
    isSupported,
    registerInput,
    releaseInput,
    probeVideo,
    compressVideo,
    cancelCompression,
    hasWork,
    cleanupAll,
    removeLeftovers
};
