# 署名の検証と公開前の判定

[β 受け入れ基準](./beta-acceptance.md) の通常ファイル・フォルダ取り込みと復元を対象 OS で確認してから進む。この手順は **候補を検証するだけ**で、署名・公証の送信・タグ付け・アップロード・公開はしない。[#95](https://github.com/hk-pG/swallow/issues/95) の実署名は未実施。

## プレビューと公開候補を混同しない

- [β 候補](./beta-candidate.md) の Actions 成果物は短期の動作確認用。署名済みと扱わない。
- `v*` タグで起動する [Release](../.github/workflows/release.yml) は、タイトルと本文に「プレビュー・署名未確認」と付けて下書きに添付する。これは配布の承認ではない。インストーラーの名前は変更しない。管理者が手動で下書きを公開できるため、**未確認の下書きは公開ボタンを押さない**。
- 署名用経路を作る場合も、レビュー済み `main` のコミットと合格した QA 記録を先に固定する。署名・パッケージ化後の各ファイルについて、出所（ビルドのコミットと run URL）・ファイル名・SHA-256・承認した発行元を別途記録する。候補ファイル自身や信頼しない PR の出力から期待値を採用しない。

## macOS（DMG）

1. Account Holder が [Developer ID Application](https://developer.apple.com/jp/help/account/certificates/create-developer-id-certificates) を用意する。Hardened Runtime と署名タイムスタンプを使い、[Apple の公証](https://developer.apple.com/jp/documentation/security/notarizing-macos-software-before-distribution) の通った最終 DMG にチケットを添付する。[Tauri の手順](https://v2.tauri.app/distribute/sign/macos/) も参照。アプリだけが公証されていても、DMG の検証失敗を無視しない。
2. 試験用の macOS で Gatekeeper を有効にしたまま、Node.js 22 以上で下記を実行する。SHA-256 は承認済み DMG、Team ID は信頼できる Apple チーム記録から取得する（山括弧は置換）。

   ```sh
   node scripts/release/verify-signature.mjs macos "Swallow.dmg" "<DMGのSHA-256>" "<Team ID>"
   ```

   Apple の Developer ID Application チェーン、Team ID、DMG のチケットと Gatekeeper を確認する。**先にここまで合格した DMG だけ**を読み取り専用でマウントし、中の `Swallow.app` の署名（ネストしたコードを含む）とアプリ識別子、Gatekeeper の判定を確認する。検証コマンドはインストール・起動を行わない。初回の署名付き候補では、Apple の説明に沿ってアプリの Hardened Runtime とセキュアタイムスタンプも確認・記録する。切り離しに失敗した場合は合格にせず、ディスクユーティリティでテスト用 DMG を取り出す。

## Windows（NSIS とインストールされた EXE）

1. 承認した発行元の Authenticode でアプリ本体と NSIS を署名し、タイムスタンプを付ける。署名サービスは選定前。Microsoft Store の MSIX 再署名は直接配布する NSIS を署名しない。
2. 試験用 Windows で NSIS を先に検証する。SHA-256 は承認済みファイル、証明書の SHA-256 は承認済みの公開証明書（CER の DER バイト）から取得する。表示名や SHA-1 拇印で代用しない。
3. 署名チェックが通った NSIS のみ、使い捨ての環境に通常の手順でインストールする。起動前に、実際にインストールされた Swallow の EXE に対しても同じコマンドを実行する。期待ハッシュはインストーラーへ格納する前の承認済み署名済み EXE の値と照合する。

   ```powershell
   node scripts/release/verify-signature.mjs windows "Swallow-setup.exe" "<NSISのSHA-256>" "<発行元証明書のSHA-256>"
   node scripts/release/verify-signature.mjs windows "C:\試験用\Swallow.exe" "<アプリEXEのSHA-256>" "<発行元証明書のSHA-256>"
   ```

   [Windows の Authenticode 判定](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/get-authenticodesignature?view=powershell-5.1) の埋め込み署名が有効で、タイムスタンプ証明書が存在し、署名者証明書が一致することを要求する。公開用の初回候補では、Windows SDK の [SignTool](https://learn.microsoft.com/en-us/windows/desktop/seccrypto/signtool) でも両ファイルに `signtool verify /pa /all /tw` を実行し、警告を含め終了コード 0 以外は不合格とする。署名済みでも [SmartScreen の警告が出ない保証はない](https://learn.microsoft.com/ja-jp/windows/apps/package-and-deploy/code-signing-options)。警告で阻止された場合は OS 保護を無効化せず、配布で停止と記録する。

## 公開に進む条件

- ファイルを他プロセスが書き換えない試験用領域で検証する。コマンドが失敗・未実行なら未検証。成功時の JSON はそのファイルへの検証結果で、公開承認でも証明書でもない。モックや未署名ファイルでの拒否テストは実署名の証跡に数えない。
- 配布対象の OS・CPU ごとに、検証した同じ成果物でクリーンインストール・起動・受け入れ操作を確認する。配布物の SHA-256 と発行元を照合し、検証していない成果物を下書きから除外する。欠品・署名不一致・公証失敗を未署名の同名ファイルで置き換えない。
- 将来 CI に鍵を配置する場合は、署名と公開を別ジョブ・別承認に分ける。署名はレビュー済みソースのみ、保護した OS 別 Environment で行い、GitHub の `contents: read` を基本とする。連携先で OIDC が使える場合は対象の署名リソースだけに権限を絞る。レビューされていない PR から実行させない。鍵はログ、キャッシュ、成果物、リポジトリに残さない。署名が最初だけなら権限を絞った所有者の端末で実施し、CI に鍵を置かなくてもよい。公開側だけに `contents: write` を与える。[GitHub の環境保護](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
- 署名確認と実機結果を人が承認してから、公開範囲と添付ファイルを確認する。ここで使った検証コマンドは公開を行わない。
