# 素材取り込みの構造

最終更新: 2026-12-17

対象: Swallow のファイル・フォルダ取り込みと、ブラウザ拡張からの取り込み。

関連: [HANDOFF.md](./HANDOFF.md)、[β 受け入れ基準](./beta-acceptance.md)

## 概要

取り込みの**永続化の正本**は `domain::import` にあり、各アイテムは `images/<id>.info/` 以下に実ファイルと `metadata.json` を**ステージング後にリネーム**して原子的に配置する。`ItemMetadata` は Rust（`domain::item`）と TypeScript（`packages/shared/src/library/library.ts`）で同一スキーマを共有しており、インポート時点からタグ・フォルダ・注釈・星・URL など**一式のフィールドを持てる**が、現行のファイル／バイト取り込みは多くのフィールドを初期値のまま書き込む。

`infra/storage.rs` のような専用ストレージモジュールはなく、ライブラリ直下 JSON の原子書き込みは `domain::library::write_json_atomic`、既存アイテムの `metadata.json` 更新は `domain::item::item_io::save_item` が担う。

---

## 1. 現在の取り込みの入口とデータフロー

### 1.1 レイヤー一覧

| 層               | 主なパス                                                 | 役割                                           |
| ---------------- | -------------------------------------------------------- | ---------------------------------------------- |
| フロント         | `apps/desktop/src/features/import/`                      | ダイアログ・DnD・`ImportReport` の表示         |
| Tauri コマンド   | `apps/desktop/src-tauri/src/commands/import.rs`          | `import_assets`（ファイルパス取り込み）        |
| ドメイン         | `apps/desktop/src-tauri/src/domain/import.rs`            | `import_files` / `import_bytes` / `store_item` |
| HTTP（拡張連携） | `apps/desktop/src-tauri/src/infra/http_api.rs`           | POST で本文バイトを `import_bytes` に渡す      |
| 共有型           | `packages/shared/src/import/`（`import.ts`・`index.ts`） | `ImportReport`・`SUPPORTED_IMPORT_EXTENSIONS`  |
| 共有型           | `packages/shared/src/library/library.ts`                 | `ItemMetadata`                                 |

### 1.2 `import_files`（ローカルファイルパス）

**公開 API**

- Tauri: `import_assets(library_path, paths)` → 内部で `domain::import::import_files`
- フロント: `features/import/api.ts` の `importAssets` → `hooks/useAssetImport.ts`（ピッカー・ディレクトリ選択・グリッドへの DnD）

**処理の流れ**

1. `<library>/images/` とライブラリのフォルダ定義を確認する。
2. 各 `paths` エントリについて:
   - **通常ファイル**: `import_one` で 1 アイテム化（フォルダ未割り当て）。
   - **ディレクトリ**: 配下を再帰走査し、`FolderHierarchy::ensure_child` で所属先を決める。`save_if_dirty()` でルートの `metadata.json` を先に保存し、成功した場合にだけそのツリーの素材をコピーする。取り込んだアイテムの `folders` に決めたフォルダ ID を入れる。
3. 成功分は `ImportReport.imported`、失敗分は `ImportReport.failed`。フォルダ定義を保存できない場合はそのツリーの素材をコピーせず、別の入力の処理を続ける。

**メタデータの生成（現行）**

- ファイル名（stem）→ `name`、拡張子 → `ext`（小文字）
- `imagesize` / SVG パーサで `width` / `height`（PDF は null）
- 新規 ULID → `id`、`now_millis()` → `created_at` / `modified_at`
- `tags`・`annotation`・`url` は空、`star` は 0、`color_label` は null（ディレクトリ取り込み時のみ `folders` が埋まる）

対応拡張子の正本は `SUPPORTED_EXTENSIONS`。`packages/shared` の `SUPPORTED_IMPORT_EXTENSIONS` と対で維持される。

```mermaid
flowchart LR
  UI["features/import\nピッカー / DnD"]
  CMD["commands/import\nimport_assets"]
  DOM["domain/import\nimport_files"]
  FOLD["domain/folders\nFolderHierarchy で階層を先に保存"]
  STORE["store_item\nwrite_item"]
  DISK["images/&lt;id&gt;.info/"]

  UI -->|invoke| CMD
  CMD -->|spawn_blocking| DOM
  DOM -->|"ディレクトリ"| FOLD
  FOLD -->|保存成功| STORE
  DOM -->|通常ファイル| STORE
  STORE --> DISK
```

### 1.3 `import_bytes`（バイト列・HTTP API）

**公開 API**

- Tauri コマンドは**ない**。`infra/http_api.rs` のアイテム追加ルート（Chrome 拡張向けループバック API）が本文を読み、`import::import_bytes` を呼ぶ。
- 入力は `BytesImport { name, ext, url, bytes }`。

**処理の流れ**

1. 拡張子の検証（クエリ `ext` または `Content-Type` から推論）。
2. `new_item` で `ItemMetadata` を組み立て（`url` クエリがあれば `ItemMetadata.url` に格納）。
3. `store_item` で永続化し、単一の `ItemMetadata` を返す（部分失敗レポートは無い）。

### 1.4 `store_item` とディスク上の配置

`domain/import.rs` 内のプライベート関数 `store_item` が、**新規取り込み専用**の書き込みパスである。

1. `images/<id>.info.tmp/` を作成（読者が未完成ディレクトリを見ないためのステージング）。
2. `write_item`:
   - 実ファイルを `images/<id>.info.tmp/<name>.<ext>` にコピーまたは書き込み
   - 同じ一時ディレクトリの `metadata.json` に `serde_json::to_vec_pretty(item)` で**完全な `ItemMetadata`** を書き込み
3. `fs::rename` で `.tmp` → `.info`。失敗時はステージングを削除。

既存アイテムのメタデータだけを変える経路（インスペクター編集など）は `domain::item::update_item` → `save_item`（`write_json_atomic` のみ）であり、バイナリ本体は触らない。

### 1.5 `ItemMetadata`（共有契約）

`packages/shared/src/library/library.ts` と `domain::item::ItemMetadata` はフィールドが対応する（camelCase JSON）。

| フィールド                                   | 用途（インポータ視点）                                          |
| -------------------------------------------- | --------------------------------------------------------------- |
| `id`                                         | 取り込み時に新しい ULID を割り当てる                            |
| `name` / `ext` / `size` / `width` / `height` | ファイル名とファイル本体から取得                                |
| `tags`                                       | アイテム側のタグ名リスト（ライブラリ `tags.json` と整合が必要） |
| `folders`                                    | フォルダ ID の配列（ルート `metadata.json` のツリー内 ID）      |
| `annotation`                                 | メモ・コメント                                                  |
| `star`                                       | 0–5                                                             |
| `colorLabel`                                 | 色ラベル（Swallow 側型は `color-label` ドメイン）               |
| `url`                                        | ソース URL                                                      |
| `createdAt` / `modifiedAt`                   | 取り込み時に `now_millis` で設定                                |
| `isDeleted`                                  | 新規取り込み時は `false`                                        |

---

## 2. 関連ファイル早見表

| 内容                                 | パス                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| ファイル取り込みコマンド             | `apps/desktop/src-tauri/src/commands/import.rs`                                  |
| 取り込みドメイン                     | `apps/desktop/src-tauri/src/domain/import.rs`                                    |
| アイテムメタデータ型                 | `apps/desktop/src-tauri/src/domain/item/mod.rs`                                  |
| アイテム読み書き                     | `apps/desktop/src-tauri/src/domain/item/item_io.rs`                              |
| フォルダツリー                       | `apps/desktop/src-tauri/src/domain/folders.rs`                                   |
| タグ辞書・同期                       | `apps/desktop/src-tauri/src/domain/tags.rs`                                      |
| HTTP バイト取り込み                  | `apps/desktop/src-tauri/src/infra/http_api.rs`                                   |
| フロント API / UI                    | `apps/desktop/src/features/import/`                                              |
| 共有 `ItemMetadata` / `ImportReport` | `packages/shared/src/library/library.ts`, `packages/shared/src/import/import.ts` |
