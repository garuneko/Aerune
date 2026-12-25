# 署名版のWindowsインストーラーを作る。
# 先に SimplySign Desktop でログインしておく。暗証番号やコードはこのスクリプトには渡さない。
# 例: .\scripts\build-windows-signed.ps1 -Thumbprint <40桁> -SignTool "C:\...\x64\signtool.exe"
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$Thumbprint,
    [Parameter(Mandatory)][ValidateScript({ Test-Path -LiteralPath $_ -PathType Leaf })][string]$SignTool,
    [string]$TimestampUrl = 'http://time.certum.pl'
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Invoke-Checked([string]$File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File failed: $LASTEXITCODE" }
}

if (!(Get-ChildItem Cert:\CurrentUser\My | Where-Object Thumbprint -eq $Thumbprint)) {
    throw '証明書が見つかりません。SimplySign Desktop にログインしているか確認してください。'
}

Invoke-Checked 'npm.cmd' @('ci', '--no-audit', '--no-fund')
Invoke-Checked 'npm.cmd' @('test')

# ARM64のWindowsでもx64版を作り、x64版のsigntoolを使う
$env:SIGNTOOL_PATH = $SignTool
$env:AERUNE_CERT_SHA1 = $Thumbprint
$env:AERUNE_TIMESTAMP_URL = $TimestampUrl
Invoke-Checked 'npx.cmd' @('electron-builder', '--win', '--x64', '--publish', 'never', '--config', 'scripts/electron-builder.win-signed.js')

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$files = @("dist\Aerune Setup $version.exe", 'dist\win-unpacked\Aerune.exe')
foreach ($file in $files) {
    Invoke-Checked $SignTool @('verify', '/pa', '/all', $file)
    $sig = Get-AuthenticodeSignature -LiteralPath $file
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne $Thumbprint -or !$sig.TimeStamperCertificate) {
        throw "署名を確認できません: $file"
    }
}
Get-FileHash -Algorithm SHA256 -LiteralPath $files[0] | Format-List
