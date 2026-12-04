# PickCopy Privacy Policy

_Last updated: 2026-12-04_

PickCopy is a Chrome extension that copies content from web pages to the
clipboard according to rules (URL pattern, element selectors, and a format
template) that you define yourself.

## Data collection

PickCopy does **not** collect, transmit, sell, or share any personal or
usage data. The extension has no server, no analytics, and no third-party
SDKs. It makes no network requests.

## Data stored on your device

The settings you create (name, URL pattern, CSS selectors, format template,
and which setting was last selected for a site) are stored only in your
browser's local extension storage (`chrome.storage.local`) on your device.
This data never leaves your device, except when you explicitly use the
built-in export feature, which downloads a JSON file to your own computer.

## Page access

When you open the PickCopy popup, it reads the parts of the current
page that the selected rule's selectors match (along with the page's
title and URL) to show you a live preview of what would be copied.
The same read happens when you click the Copy button or use the
element picker. All of this happens entirely inside your browser.
Page content is never stored or sent anywhere.

## Permissions

- `storage` — to save your settings locally.
- `activeTab` and `scripting` — when you open the popup or start the
  element picker, PickCopy injects its content script into the
  current tab only, so it can read the elements your rules match. No
  content script runs on a page until you open the extension on that
  tab, and nothing runs in the background.
- `clipboardWrite` — to place the copied text on your clipboard.

## Contact

Questions about this policy: please use the support contact listed on the
Chrome Web Store page, or open an issue at
https://github.com/block-cube-lib/pickcopy

---

# PickCopy プライバシーポリシー

_最終更新: 2026-12-04_

PickCopy は、あなた自身が定義したルール（URLパターン、要素セレクタ、
書式テンプレート）に従って、Webページの内容をクリップボードへコピーする
Chrome拡張機能です。

## データの収集について

PickCopy は、個人データ・利用データを一切収集・送信・販売・共有しません。
サーバー、アクセス解析、第三者SDK は存在せず、ネットワークリクエストも
行いません。

## デバイス内に保存されるデータ

作成した設定（名前、URLパターン、CSSセレクタ、書式テンプレート、
サイトごとの最終選択）は、お使いのブラウザのローカルストレージ
（`chrome.storage.local`）にのみ保存されます。このデータがデバイスの
外に出ることはありません。例外は、組み込みの書き出し機能をあなた自身が
使って JSON ファイルを自分のコンピュータにダウンロードする場合だけです。

## ページへのアクセスについて

PickCopy のポップアップを開くと、コピーされる内容のプレビューを
表示するため、選択中のルールのセレクタに一致する現在のページの部分
（およびページのタイトルと URL）を読み取ります。Copy ボタンの
クリック時や要素のピック操作時も同様の読み取りを行います。
これはすべてブラウザ内で完結します。ページの内容が保存・送信
されることはありません。

## 権限について

- `storage` — 設定をローカルに保存するため
- `activeTab` と `scripting` — ポップアップを開くときや要素ピッカーを
  開始するときに、現在のタブにだけコンテンツスクリプトを注入し、
  ルールに一致する要素を読み取るため。そのタブで拡張機能を開くまで
  ページ上では何も動作せず、バックグラウンドで動作することも
  ありません
- `clipboardWrite` — コピーしたテキストをクリップボードに置くため

## お問い合わせ

本ポリシーに関する質問は、Chromeウェブストアの掲載ページに記載の
サポート連絡先、または https://github.com/block-cube-lib/pickcopy
の Issue へお願いします。
