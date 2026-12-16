use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use ulid::Ulid;

use super::import::SUPPORTED_EXTENSIONS;
use super::item::{ITEM_METADATA_FILE, ItemMetadata, item_dir, item_file, now_millis};
use super::library::{
    Folder, IMAGES_DIR, LIBRARY_VERSION, LibraryInfo, LibraryMetadata, LibraryTags, METADATA_FILE,
    SMART_FOLDERS_FILE, TAGS_FILE, write_json_atomic,
};

const REPORT_LIMIT: usize = 50;
const MAX_METADATA_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MigrationPreview {
    pub candidates: usize,
    pub skipped: usize,
    pub folders: usize,
    pub protected_folders: usize,
    pub issues: Vec<MigrationIssue>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MigrationIssue {
    pub entry: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct MigrationResult {
    pub library: LibraryInfo,
    pub report: MigrationPreview,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EagleRoot {
    application_version: serde_json::Value,
    folders: Vec<EagleFolder>,
}

#[derive(Deserialize)]
struct EagleFolder {
    id: String,
    name: String,
    children: Vec<EagleFolder>,
    #[serde(default)]
    password: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EagleItem {
    id: String,
    name: String,
    ext: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    folders: Vec<String>,
    annotation: Option<String>,
    url: Option<String>,
    #[serde(default)]
    is_deleted: bool,
    width: Option<u32>,
    height: Option<u32>,
    btime: Option<i64>,
    modification_time: Option<i64>,
}

#[derive(Default)]
struct FolderMap {
    /// A known folder with no new ID is protected and must not be shared.
    ids: HashMap<String, Option<String>>,
    protected: usize,
}

struct PlannedItem {
    source: PathBuf,
    original_size: u64,
    metadata: ItemMetadata,
}

struct Plan {
    source: PathBuf,
    items: Vec<PlannedItem>,
    folders: Vec<Folder>,
    preview: MigrationPreview,
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

fn regular_kind(path: &Path, want_directory: bool) -> io::Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    if (want_directory && meta.is_dir()) || (!want_directory && meta.is_file()) {
        Ok(meta)
    } else {
        Err(invalid(
            "通常のファイルまたはフォルダではありません（リンクは対象外）",
        ))
    }
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> io::Result<T> {
    regular_kind(path, false)?;
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_METADATA_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_METADATA_BYTES {
        return Err(invalid("メタデータが大きすぎます"));
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid("対応するメタデータ形式ではありません"))
}

/// Only portable single names are copied. Rejecting rather than renaming leaves the user a report.
fn valid_name(name: &str) -> bool {
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8",
        "LPT9",
    ];
    !name.is_empty()
        && !name.starts_with(' ')
        && !name.ends_with([' ', '.'])
        && !name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !name.split('.').next().is_some_and(|stem| {
            RESERVED
                .iter()
                .any(|reserved| reserved.eq_ignore_ascii_case(stem.trim_end()))
        })
}

fn map_folders(
    entries: Vec<EagleFolder>,
    map: &mut FolderMap,
    parent_protected: bool,
) -> io::Result<Vec<Folder>> {
    let mut folders = Vec::new();
    for folder in entries {
        if folder.id.is_empty() || folder.name.trim().is_empty() || map.ids.contains_key(&folder.id)
        {
            return Err(invalid("Eagle のフォルダ一覧に欠損または重複があります"));
        }
        // Anything other than an absent/empty password is treated as protected, even if
        // its representation is not recognised. Never preserve the password or its hint.
        let protected = parent_protected
            || (!folder.password.is_null() && folder.password.as_str() != Some(""));
        if protected {
            map.ids.insert(folder.id, None);
            map.protected += 1;
            map_folders(folder.children, map, true)?;
        } else {
            let id = Ulid::generate().to_string();
            map.ids.insert(folder.id, Some(id.clone()));
            folders.push(Folder {
                id,
                name: folder.name,
                children: map_folders(folder.children, map, false)?,
            });
        }
    }
    Ok(folders)
}

fn planned_item(
    path: &Path,
    seen: &mut HashSet<String>,
    folder_map: &FolderMap,
    now: i64,
) -> io::Result<PlannedItem> {
    regular_kind(path, true)?;
    let item: EagleItem = read_json(&path.join(METADATA_FILE))?;
    if item.id.is_empty() || !item.id.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(invalid("項目IDが不正です"));
    }
    let folded_id = item.id.to_ascii_uppercase();
    if seen.contains(&folded_id) {
        return Err(invalid("項目IDが重複しています"));
    }
    if path.file_stem().and_then(|stem| stem.to_str()) != Some(item.id.as_str()) {
        return Err(invalid("項目IDとフォルダ名が一致しません"));
    }
    seen.insert(folded_id);
    if item.is_deleted {
        return Err(invalid("Eagle のゴミ箱内の項目です"));
    }
    let folders = item
        .folders
        .iter()
        .map(|id| match folder_map.ids.get(id) {
            Some(Some(id)) => Ok(id.clone()),
            Some(None) => Err(invalid("パスワード付きフォルダに所属する項目です")),
            None => Err(invalid("所属フォルダが見つかりません")),
        })
        .collect::<io::Result<Vec<_>>>()?;
    if !valid_name(&item.name) {
        return Err(invalid("対応しないファイル名です"));
    }
    let ext = item.ext.to_ascii_lowercase();
    if !SUPPORTED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(invalid("対応しないファイル形式です"));
    }
    let source = path.join(format!("{}.{}", item.name, item.ext));
    let size = regular_kind(&source, false)
        .map_err(|err| match err.kind() {
            io::ErrorKind::NotFound => invalid("元ファイルが見つかりません"),
            _ => err,
        })?
        .len();
    let tags = item
        .tags
        .iter()
        .map(|tag| tag.trim())
        .filter(|tag| !tag.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(str::to_owned)
        .collect();
    Ok(PlannedItem {
        source,
        original_size: size,
        metadata: ItemMetadata {
            id: Ulid::generate().to_string(),
            name: item.name,
            ext,
            size,
            width: item.width,
            height: item.height,
            tags,
            folders,
            annotation: item.annotation.unwrap_or_default(),
            star: 0,
            color_label: None,
            url: item.url.filter(|url| !url.trim().is_empty()),
            created_at: item.btime.unwrap_or(now),
            modified_at: item.modification_time.unwrap_or(now),
            is_deleted: false,
        },
    })
}

fn scan(source: &Path) -> io::Result<Plan> {
    regular_kind(source, true)?;
    let source = source.canonicalize()?;
    let root: EagleRoot = read_json(&source.join(METADATA_FILE))
        .map_err(|_| invalid("Eagle ライブラリの metadata.json を読み込めません"))?;
    if root.application_version.is_null() {
        return Err(invalid("Eagle ライブラリのバージョンが見つかりません"));
    }
    let mut folder_map = FolderMap::default();
    let folders = map_folders(root.folders, &mut folder_map, false)?;
    let images = source.join(IMAGES_DIR);
    regular_kind(&images, true)?;
    let mut candidates = fs::read_dir(images)?
        .map(|entry| entry.map(|dir| dir.path()))
        .collect::<io::Result<Vec<_>>>()?;
    candidates.sort();
    let mut items = Vec::new();
    let mut preview = MigrationPreview {
        candidates: 0,
        skipped: 0,
        folders: folder_map.ids.len() - folder_map.protected,
        protected_folders: folder_map.protected,
        issues: Vec::new(),
    };
    let mut seen = HashSet::new();
    let now = now_millis();
    for path in candidates {
        if path.extension().is_none_or(|ext| ext != "info") {
            continue;
        }
        match planned_item(&path, &mut seen, &folder_map, now) {
            Ok(item) => items.push(item),
            Err(error) => {
                preview.skipped += 1;
                if preview.issues.len() < REPORT_LIMIT {
                    preview.issues.push(MigrationIssue {
                        entry: path
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned(),
                        reason: error.to_string(),
                    });
                }
            }
        }
    }
    preview.candidates = items.len();
    Ok(Plan {
        source,
        items,
        folders,
        preview,
    })
}

pub fn inspect(source: &Path) -> io::Result<MigrationPreview> {
    Ok(scan(source)?.preview)
}

fn write_library(dest: &Path, name: &str, plan: &Plan) -> io::Result<()> {
    fs::create_dir(dest.join(IMAGES_DIR))?;
    let mut tags = BTreeSet::new();
    for item in &plan.items {
        let parent = item
            .source
            .parent()
            .ok_or_else(|| invalid("項目フォルダがありません"))?;
        regular_kind(parent, true)?;
        if regular_kind(&item.source, false)?.len() != item.original_size {
            return Err(invalid(
                "移行元のファイルが変わりました。事前確認からやり直してください",
            ));
        }
        let dir = item_dir(dest, &item.metadata.id);
        fs::create_dir(&dir)?;
        let mut input = File::open(&item.source)?;
        let mut output = File::options()
            .create_new(true)
            .write(true)
            .open(item_file(&dir, &item.metadata)?)?;
        if io::copy(&mut input, &mut output)? != item.original_size {
            return Err(invalid("移行元ファイルのサイズが変更されました"));
        }
        output.sync_all()?;
        write_json_atomic(&dir.join(ITEM_METADATA_FILE), &item.metadata)?;
        tags.extend(item.metadata.tags.iter().cloned());
    }
    write_json_atomic(
        &dest.join(TAGS_FILE),
        &LibraryTags {
            tags: tags.into_iter().collect(),
            ..LibraryTags::default()
        },
    )?;
    write_json_atomic(
        &dest.join(SMART_FOLDERS_FILE),
        &serde_json::json!({ "folders": [] }),
    )?;
    // The normal opener rejects this directory until the library marker is written last.
    write_json_atomic(
        &dest.join(METADATA_FILE),
        &LibraryMetadata {
            name: name.to_owned(),
            version: LIBRARY_VERSION,
            folders: plan.folders.clone(),
        },
    )?;
    Ok(())
}

pub fn migrate(
    source: &Path,
    destination_parent: &Path,
    name: &str,
    expected_candidates: usize,
    expected_skipped: usize,
) -> io::Result<MigrationResult> {
    let plan = scan(source)?;
    if plan.preview.candidates != expected_candidates || plan.preview.skipped != expected_skipped {
        return Err(invalid(
            "移行元の対象件数が変わりました。事前確認からやり直してください",
        ));
    }
    if plan.items.is_empty() {
        return Err(invalid("移行できる項目がありません"));
    }
    publish(plan, destination_parent, name)
}

fn publish(plan: Plan, destination_parent: &Path, name: &str) -> io::Result<MigrationResult> {
    if !valid_name(name) || name.to_ascii_lowercase().ends_with(".library") {
        return Err(invalid("新しい Swallow ライブラリの名前を確認してください"));
    }
    let visible_target = std::path::absolute(destination_parent)?.join(name);
    let destination_parent = destination_parent.canonicalize()?;
    if destination_parent.starts_with(&plan.source) {
        return Err(invalid("Eagle ライブラリの外にコピー先を選んでください"));
    }
    let dest = destination_parent.join(name);
    fs::create_dir(&dest).map_err(|err| {
        if err.kind() == io::ErrorKind::AlreadyExists {
            invalid("コピー先が既にあります。まだ存在しない名前を選んでください")
        } else {
            err
        }
    })?;
    if let Err(error) = write_library(&dest, name, &plan) {
        return match fs::remove_dir_all(&dest) {
            Ok(()) => Err(error),
            Err(cleanup) => Err(io::Error::other(format!(
                "{error}。未完了フォルダを削除できませんでした: {} ({cleanup})",
                dest.display()
            ))),
        };
    }
    Ok(MigrationResult {
        library: LibraryInfo {
            name: name.to_owned(),
            path: visible_target.to_string_lossy().into_owned(),
        },
        report: plan.preview,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{item::read_items, library, tags};
    use serde_json::json;

    fn source(work: &Path) -> PathBuf {
        let path = work.join("素材.library");
        fs::create_dir_all(path.join(IMAGES_DIR)).unwrap();
        fs::write(
            path.join(METADATA_FILE),
            br#"{"applicationVersion":"4.0.0","folders":[{"id":"ROOT","name":"Reference","children":[{"id":"SUB","name":"Birds","children":[]}]}]}"#,
        )
        .unwrap();
        path
    }

    fn entry(
        source: &Path,
        dirname: &str,
        raw: serde_json::Value,
        asset: Option<(&str, &[u8])>,
    ) -> PathBuf {
        let dir = source.join(IMAGES_DIR).join(format!("{dirname}.info"));
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join(METADATA_FILE), serde_json::to_vec(&raw).unwrap()).unwrap();
        if let Some((filename, bytes)) = asset {
            fs::write(dir.join(filename), bytes).unwrap();
        }
        dir
    }

    fn photo(source: &Path) -> PathBuf {
        entry(
            source,
            "A",
            json!({
                "id": "A", "name": "青い鳥", "ext": "PNG", "folders": ["SUB"],
                "tags": ["鳥", "資料", "鳥"], "annotation": "読み返す\nメモ",
                "url": "https://example.test/original", "width": 320, "height": 240,
                "btime": 1000, "modificationTime": 2000
            }),
            Some(("青い鳥.PNG", b"image bytes 1")),
        )
    }

    fn snapshot(path: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        fn gather(base: &Path, path: &Path, files: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in fs::read_dir(path).unwrap() {
                let entry = entry.unwrap();
                if entry.file_type().unwrap().is_dir() {
                    gather(base, &entry.path(), files);
                } else {
                    files.push((
                        entry.path().strip_prefix(base).unwrap().to_path_buf(),
                        fs::read(entry.path()).unwrap(),
                    ));
                }
            }
        }
        let mut files = Vec::new();
        gather(path, path, &mut files);
        files.sort();
        files
    }

    #[test]
    fn preflight_and_copy_preserve_bytes_hierarchy_and_metadata_without_touching_eagle() {
        let tmp = tempfile::tempdir().unwrap();
        let original = source(tmp.path());
        let photo_dir = photo(&original);
        fs::write(photo_dir.join("青い鳥_thumbnail.png"), b"do not import").unwrap();
        fs::write(original.join(IMAGES_DIR).join(".DS_Store"), b"ignore").unwrap();
        let before = snapshot(&original);
        let preview = inspect(&original).unwrap();
        assert_eq!(
            (preview.candidates, preview.skipped, preview.folders),
            (1, 0, 2)
        );
        assert!(!tmp.path().join("確認用").exists());
        let result = migrate(&original, tmp.path(), "確認用", 1, 0).unwrap();
        let path = Path::new(&result.library.path);
        assert_eq!(result.report, preview);
        assert_eq!(library::open(path).unwrap(), result.library);
        assert_eq!(before, snapshot(&original));
        let metadata: LibraryMetadata = read_json(&path.join(METADATA_FILE)).unwrap();
        assert_eq!(metadata.folders[0].children[0].name, "Birds");
        let items = read_items(path).unwrap();
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.folders, [metadata.folders[0].children[0].id.clone()]);
        assert_eq!(item.name, "青い鳥");
        assert_eq!(item.ext, "png");
        assert_eq!(item.tags, ["資料", "鳥"]);
        assert_eq!(tags::load(path).unwrap().tags, item.tags);
        assert_eq!(item.annotation, "読み返す\nメモ");
        assert_eq!(item.url.as_deref(), Some("https://example.test/original"));
        assert_eq!((item.created_at, item.modified_at), (1000, 2000));
        assert_eq!((item.width, item.height), (Some(320), Some(240)));
        let dir = item_dir(path, &item.id);
        assert_eq!(
            fs::read(item_file(&dir, item).unwrap()).unwrap(),
            b"image bytes 1"
        );
        assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
    }

    #[test]
    fn report_lists_unsupported_missing_duplicate_and_malformed_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let original = source(tmp.path());
        photo(&original);
        let malformed = entry(&original, "B", json!(null), None);
        fs::write(malformed.join(METADATA_FILE), b"{ broken").unwrap();
        entry(
            &original,
            "C",
            json!({"id":"C","name":"missing","ext":"jpg"}),
            None,
        );
        entry(
            &original,
            "D",
            json!({"id":"D","name":"unknown","ext":"zip"}),
            None,
        );
        entry(
            &original,
            "E",
            json!({"id":"A","name":"duplicate","ext":"png"}),
            None,
        );
        entry(
            &original,
            "F",
            json!({"id":"F","name":"deleted","ext":"png","isDeleted":true}),
            None,
        );
        entry(
            &original,
            "G",
            json!({"id":"G","name":"part/unknown","ext":"png"}),
            None,
        );
        entry(
            &original,
            "H",
            json!({"id":"H","name":"orphan","ext":"png","folders":["missing"]}),
            Some(("orphan.png", b"asset")),
        );
        let before = snapshot(&original);

        let preview = inspect(&original).unwrap();
        assert_eq!((preview.candidates, preview.skipped), (1, 7));
        for (issue, (entry, reason)) in preview.issues.iter().zip([
            ("B.info", "メタデータ"),
            ("C.info", "元ファイル"),
            ("D.info", "ファイル形式"),
            ("E.info", "重複"),
            ("F.info", "ゴミ箱"),
            ("G.info", "ファイル名"),
            ("H.info", "所属フォルダ"),
        ]) {
            assert_eq!(issue.entry, entry);
            assert!(issue.reason.contains(reason), "{}", issue.reason);
        }
        let result = migrate(&original, tmp.path(), "copied", 1, 7).unwrap();
        assert_eq!(result.report, preview);
        assert_eq!(
            read_items(Path::new(&result.library.path)).unwrap().len(),
            1
        );
        assert_eq!(before, snapshot(&original));
    }

    #[test]
    fn protected_folders_descendants_and_items_with_public_memberships_do_not_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let original = source(tmp.path());
        fs::write(
            original.join(METADATA_FILE),
            serde_json::to_vec(&json!({
                "applicationVersion": "4.0.0",
                "folders": [
                    {"id":"PUBLIC","name":"Public","password":"","children":[]},
                    {"id":"PRIVATE","name":"Private","password":"do-not-disclose","children":[
                        {"id":"INNER","name":"Hidden child","password":"","children":[]}
                    ]},
                    {"id":"UNKNOWN","name":"Unknown","password":{"kind":"unknown"},"children":[]}
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        for (id, folders) in [
            ("A", vec!["PUBLIC"]),
            ("B", vec!["PUBLIC", "PRIVATE"]),
            ("C", vec!["INNER"]),
            ("D", vec!["UNKNOWN"]),
        ] {
            entry(
                &original,
                id,
                json!({"id":id,"name":id,"ext":"png","folders":folders}),
                Some((&format!("{id}.png"), id.as_bytes())),
            );
        }
        let before = snapshot(&original);
        let preview = inspect(&original).unwrap();
        assert_eq!(
            (
                preview.candidates,
                preview.skipped,
                preview.folders,
                preview.protected_folders
            ),
            (1, 3, 1, 3)
        );
        assert!(
            preview
                .issues
                .iter()
                .all(|issue| issue.reason == "パスワード付きフォルダに所属する項目です")
        );
        assert!(
            !serde_json::to_string(&preview)
                .unwrap()
                .contains("do-not-disclose")
        );
        let result = migrate(&original, tmp.path(), "public-only", 1, 3).unwrap();
        let dest = Path::new(&result.library.path);
        let items = read_items(dest).unwrap();
        assert_eq!(items[0].name, "A");
        assert_eq!(items.len(), 1);
        let metadata: LibraryMetadata = read_json(&dest.join(METADATA_FILE)).unwrap();
        assert_eq!(metadata.folders.len(), 1);
        assert_eq!(metadata.folders[0].name, "Public");
        assert_eq!(before, snapshot(&original));
    }

    #[test]
    fn an_existing_copy_destination_or_inside_source_is_never_touched() {
        let tmp = tempfile::tempdir().unwrap();
        let original = source(tmp.path());
        photo(&original);
        let existing = tmp.path().join("existing");
        fs::create_dir(&existing).unwrap();
        fs::write(existing.join("keep"), b"keep me").unwrap();
        let before = snapshot(tmp.path());
        assert!(migrate(&original, tmp.path(), "existing", 1, 0).is_err());
        assert!(migrate(&original, &original, "nested", 1, 0).is_err());
        assert!(migrate(&original, tmp.path(), "changed-preview", 2, 0).is_err());
        assert!(!original.join("nested").exists());
        assert!(!tmp.path().join("changed-preview").exists());
        assert_eq!(before, snapshot(tmp.path()));
    }

    #[test]
    fn moved_file_during_copy_cleans_up_the_incomplete_library() {
        let tmp = tempfile::tempdir().unwrap();
        let original = source(tmp.path());
        photo(&original);
        let second = entry(
            &original,
            "B",
            json!({"id":"B","name":"new","ext":"jpg"}),
            Some(("new.jpg", b"image bytes 2")),
        );
        let plan = scan(&original).unwrap();
        fs::rename(second.join("new.jpg"), second.join("renamed.jpg")).unwrap();
        let before = snapshot(&original);
        let err = publish(plan, tmp.path(), "incomplete").unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::NotFound);
        assert!(!tmp.path().join("incomplete").exists());
        assert_eq!(before, snapshot(&original));
    }

    #[test]
    fn unrecognized_or_empty_libraries_cannot_produce_a_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let original = source(tmp.path());
        assert_eq!(inspect(&original).unwrap().candidates, 0);
        assert!(migrate(&original, tmp.path(), "empty-copy", 0, 0).is_err());
        let swallow = tmp.path().join("swallow");
        library::create(&swallow).unwrap();
        assert!(inspect(&swallow).is_err());
        assert!(migrate(&swallow, tmp.path(), "invalid", 0, 0).is_err());
        assert!(!tmp.path().join("invalid").exists());
        assert!(!tmp.path().join("empty-copy").exists());
    }
}
