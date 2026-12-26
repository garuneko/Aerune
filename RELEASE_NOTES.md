# Aerune 2.6.0

リリース日 / Release date: 2026-12-26

## 日本語

アプリの土台を新しくして、安全性を高めた版です。

### 主な変更

- 画面の表示に使う部分から、パソコンのファイルなどに直接触れないようにしました。
- リンクは、Webとメールのものだけを、既定のブラウザやメールアプリで開くようにしました。
- Electronを34から45に更新しました。
- 投稿の動画を、アプリの中で再生できるようにしました。
- 投稿のメニューからDMを送れない不具合を修正しました。
- 保存してあるログイン情報を読み込めなかったときに、読み込み直せるようにしました。読み込めなかった情報は消さずに残します。
- 動画の圧縮を途中でやめたときに、一時ファイルが残ることがある問題を修正しました。

### 動作環境の変更

- macOS版は、macOS 13 (Ventura) 以降が必要です。macOS 11・12では、2.5.9をお使いください。
- Windows版は、これまでどおりWindows 10以降で使えます。

### 配布形式

- Windows版（`.exe`）は、コード署名済みです。
- macOS版（`.dmg` / `.zip`）は、Apple Developer IDで署名し、公証済みです。Appleシリコン搭載のMac用です。

## English

This release updates Aerune's foundation and improves security.

### Highlights

- The part of the app that displays content can no longer access your computer's files directly.
- Only web and mail links are opened, always in your default browser or mail app.
- Updated Electron from 34 to 45.
- Videos in posts now play inside the app.
- Fixed sending a post by DM from the post menu.
- If your saved login cannot be read, you can now try again. The unreadable data is kept, not deleted.
- Fixed temporary files sometimes being left behind after video compression was cancelled.

### System requirements

- The macOS version now requires macOS 13 (Ventura) or later. On macOS 11 or 12, please keep using 2.5.9.
- The Windows version still supports Windows 10 or later.

### Distribution

- The Windows installer (`.exe`) is code-signed.
- The macOS artifacts (`.dmg` / `.zip`) are signed with an Apple Developer ID and notarized, for Macs with Apple silicon.
