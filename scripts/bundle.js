// 画面のコードを1つのファイルにまとめる。起動・テスト・ビルドの前に必ず通る。
const fs = require('fs');
const path = require('path');
const { build } = require('esbuild');
const { version } = require('../package.json');

const root = path.join(__dirname, '..');

// まとめたライブラリの著作権表示を、アプリに同梱する
function writeLicenses(inputs) {
    const packages = new Set();
    for (const input of Object.keys(inputs)) {
        const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
        if (match) packages.add(match[1]);
    }
    const sections = Array.from(packages).sort().map(dir => {
        const full = path.join(root, dir);
        const { name, version: v, license } = JSON.parse(fs.readFileSync(path.join(full, 'package.json'), 'utf8'));
        const texts = fs.readdirSync(full, { withFileTypes: true })
            .filter(f => f.isFile() && /^(licen[cs]e|notice|copying)/i.test(f.name))
            .map(f => fs.readFileSync(path.join(full, f.name), 'utf8').trim());
        return [`${name} ${v} (${license})`, ...texts].join('\n\n');
    });
    fs.writeFileSync(path.join(root, 'THIRD-PARTY-LICENSES.txt'), sections.join(`\n\n${'-'.repeat(72)}\n\n`) + '\n');
}

async function bundle() {
    const { metafile } = await build({
        absWorkingDir: root,
        entryPoints: ['renderer.js'],
        outfile: 'renderer.bundle.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome156',
        charset: 'utf8',
        legalComments: 'eof',
        define: { AERUNE_VERSION: JSON.stringify(version) },
        metafile: true,
        logLevel: 'warning'
    });
    writeLicenses(metafile.inputs);
}

module.exports = bundle; // electron-builder の beforePack からも呼ばれる

if (require.main === module) bundle().catch(e => { console.error(e); process.exit(1); });
