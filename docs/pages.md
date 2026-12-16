# Swallow の GitHub Pages

日本語の紹介ページは `site/index.html` です。HTML・CSS・SVG のみで、ビルドや外部アセットは不要です。配布対象は `site/` に限定されます。

## 手元で確認

リポジトリのルートから次を実行します。

```sh
python3 scripts/ci/check-pages.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory site
```

ブラウザで `http://127.0.0.1:8000/` を開きます。GitHub のプロジェクトページは `/swallow/` 配下なので、アセットは相対 URL のままにしてください。

## 初回公開（リポジトリ管理者）

1. GitHub のリポジトリで **Settings → Pages → Build and deployment** を開く。
2. **Source** を **GitHub Actions** にする。ブランチの `/docs` は選ばない。
3. 設定後、**Actions → Swallow Pages → Run workflow** から `main` を指定して公開する。それ以降、サイト関連のファイルが `main` で更新されると再公開される。PR は検証のみ。Pages が未設定または対象外の公開ソースの場合はデプロイをスキップする。
4. **Swallow Pages** 成功後に、GitHub が発行した URL（通常 `https://hk-pg.github.io/swallow/`）を確認する。

アプリの正式リリースや署名に関する既存ワークフローとは別です。公開サイトには利用者データ、認証、アクセス解析、外部フォーム、インストーラー本体を含めません。
