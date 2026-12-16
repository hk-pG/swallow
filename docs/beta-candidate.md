# β候補インストーラーの確認（正式配布前）

`main` 向けの **同一リポジトリ内の PR** に限り、レビュー済みの候補コミットを指すブランチ名を `issue-<N>-beta-candidate` として PR を開くと、変更のないタグ付けや Release 作成なしに **Beta candidate** が実行されます。通常の PR やフォークの PR は候補をビルドしません。main への直接 push やマージは不要です。正式配布用の `v*` ワークフローは別です。

1. レビュー済みの候補コミットを選びます。通常の CI が成功し、配布して良いソース・データのみを含むことを確認してから候補 PR を開きます。
2. PR の Checks にある **Beta candidate** の実行を開き、テスト対象の PR とコミットを確認します。候補は PR の HEAD を直接ビルドします。ZIP 内の `CANDIDATE.txt` に候補 HEAD、PR の base とインストーラーの SHA-256 を記録します。取得後は候補コミットとハッシュを照合してください。実行の Summary にある **Artifacts** から対象 OS の ZIP をダウンロードして展開します。この公開リポジトリの成果物は、GitHub にサインインした閲覧者が取得できます。保持期間は7日です。非公開の素材や資格情報を入れないでください。
3. 元データは使わず、新しいテストライブラリを作り、合成画像で起動・取り込み・再起動後の表示を点検します。実施した OS・CPU・候補コミット・結果を記録します。Actions のビルド成功は実機でのインストール成功を保証しません。

| 成果物                          | 対象                | 形式                |
| ------------------------------- | ------------------- | ------------------- |
| `swallow-beta-macos-arm64-dmg`  | macOS Apple Silicon | DMG                 |
| `swallow-beta-windows-x64-nsis` | Windows x64         | NSIS インストーラー |
| `swallow-beta-ubuntu-x64-deb`   | Ubuntu 24.04 x64    | deb                 |

Intel Mac・ARM Windows・その他の Linux はこの候補パイプラインの対象外です。macOS 用には Developer ID 署名・公証、Windows 用には配布向けのコード署名を設定していません（[#95](https://github.com/hk-pG/swallow/issues/95)）。OS によって警告またはインストール阻止が起きるため、保護機能は無効化せず、阻止された場合は未実施として記録します。

参考: [Actions 成果物のダウンロード](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)、[Tauri の配布](https://v2.tauri.app/distribute/)。
