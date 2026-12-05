# Cross Dressed

Cross Dressed は、いま開いているページを **Mastodon と Bluesky に、ひとつの投稿欄から共有する**ブラウザ拡張です。両方に送ることも、片方だけに送ることもできます。

同じ記事を共有するたびに、タイトルと URL をコピーして、Mastodon と Bluesky の投稿画面をそれぞれ開く。その手間を減らしたくて作りました。ふだん使う Safari と Vivaldi で、同じ手順で投稿できることも大事にしています。

## できること

- 開いているページのタイトルと URL を本文に入れます。ページ上で選んだ文章を引用にでき、コメントはタイトルの前か URL の後に書けます。
- Mastodon と Bluesky それぞれの文字数を確認できます。Mastodon は公開範囲を選べます。Bluesky のリンクカードは初期設定でオンで、投稿ごとに切り替えられます。
- 下書きは共有元のページごとに保存されます。ポップアップの「タブで開く」から同じ下書きを編集できます。片方への送信だけ失敗した場合は、その投稿先だけ再試行できます。

## インストール

GitHub の Releases から配布用 ZIP をダウンロードし、展開します。ビルドは不要です。どちらのブラウザでも、展開した中にある `extension` フォルダを選びます。

### Chrome / Vivaldi

1. アドレスバーで `chrome://extensions` または `vivaldi://extensions` を開きます。
2. 「デベロッパーモード」をオンにし、「パッケージ化されていない拡張機能を読み込む」から `extension` を選びます。

読み込んだフォルダは、使い続ける間は同じ場所に置いてください。詳しくは [Chrome の読み込み手順](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) を参照してください。

### macOS Safari

1. 「Safari → 設定 → 詳細」で「Web デベロッパ用の機能を表示」をオンにします。
2. 設定の「デベロッパ」タブで「Add Temporary Extension…」を選び、`extension` を読み込みます。
3. Safari の設定の「機能拡張」タブで、Cross Dressed を有効にします。

**Safari では一時読み込みです。** Safari を終了するか、読み込みから24時間が経つと取り外されます。再度使うときは同じフォルダを読み込んでください。Xcode は不要です。詳しくは [Apple の一時読み込み手順](https://developer.apple.com/jp/documentation/safariservices/running-your-safari-web-extension) を参照してください。

## 初回の接続設定

ツールバーの Cross Dressed を開き、「接続設定」を押します。使いたいサービスだけ接続してください。

- **Mastodon** — サーバーのドメイン（例 `mastodon.social`、`fedibird.com`）を入力し、「認証に進む」を押します。「認証ページを別タブで開く」からサーバー側で承認し、表示されたコードを接続設定に貼って「接続する」を押します。一度に接続できるのは1アカウントです。
- **Bluesky** — ハンドルと [Bluesky で発行したアプリパスワード](https://bsky.app/settings/app-passwords) を入力します。発行ページは接続設定からも開けます。`bsky.social` でログインするアカウントが対象です。

接続情報はブラウザ内に保存されます。Bluesky のアプリパスワードは接続時に使い、ブラウザにはセッショントークンを保存します。

## 投稿する

1. 共有したいページで Cross Dressed を開きます。引用したい文章があれば、先にページ上で選択してから開き、「選択箇所を引用」を押します。
2. 本文を編集し、投稿先を選びます。Mastodon は公開範囲を選べます。Bluesky の投稿は公開です。
3. 「投稿する」を押すと、投稿先ごとに結果が表示されます。

ブラウザからサイトへのアクセスを求められたら、共有元ページや接続先へのアクセスを許可してください。Bluesky のリンクカードを作るときは、カードにする URL を Bluesky のカード取得サービス（`cardyb.bsky.app`）に送ります。

0.5.0 は macOS Safari と Vivaldi で動作確認済みです。
