// 署名版のWindowsビルド用の設定。scripts/build-windows-signed.ps1 から使う。
const { build } = require('../package.json');

module.exports = {
    ...build,
    forceCodeSigning: true,
    win: {
        ...build.win,
        certificateSha1: process.env.AERUNE_CERT_SHA1,
        signingHashAlgorithms: ['sha256'],
        rfc3161TimeStampServer: process.env.AERUNE_TIMESTAMP_URL
    }
};
