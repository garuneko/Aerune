# Aerune 2.8.0

リリース日 / Release date: 2026-12-28

## 日本語

メニューの並び順と、表示する項目を変えられるようにした版です。

### 主な変更

- 「設定」の「メニューの編集」から、つまみをドラッグして並べ替えられます。
- 使わない項目は、チェックを外すと隠せます。
- 「初期設定に戻す」で、いつでも元の並びに戻せます。
- 「サイドバーにブックマークを表示する」は、「メニューの編集」に移しました。今の設定はそのまま引き継ぎます。

### 修正

- アプリを開き直したときに、ログインが切れていることがある不具合を修正しました。
- フィードやミュートワードを変えたときに、ほかのアプリで変えた設定が消えることがある不具合を修正しました。

### 動作環境

- macOS 13 (Ventura) 以降、Windows 10以降で使えます。2.7.0から変わりはありません。

### 配布形式

- Windows版（`.exe`）は、コード署名済みです。
- macOS版（`.dmg` / `.zip`）は、Apple Developer IDで署名し、公証済みです。Appleシリコン搭載のMac用です。

## English

This release lets you customize the menu.

### Highlights

- Go to Settings > Edit menu and drag the handles to reorder items.
- Uncheck items you don't use to hide them.
- Use "Reset to default" to go back to the original menu at any time.
- The "Show Bookmarks in sidebar" setting has moved to Edit menu. Your current choice is kept.

### Fixes

- Fixed an issue where you could be logged out after reopening the app.
- Fixed an issue where changing feeds or muted words could remove changes made in other apps.

### System requirements

- macOS 13 (Ventura) or later, or Windows 10 or later. Unchanged from 2.7.0.

### Distribution

- The Windows installer (`.exe`) is code-signed.
- The macOS artifacts (`.dmg` / `.zip`) are signed with an Apple Developer ID and notarized, for Macs with Apple silicon.
