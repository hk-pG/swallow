use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::domain::diagnostic_text::{mask_home_in_diagnostic_text, truncate_diagnostic_message};
use crate::domain::library::{IMAGES_DIR, write_json_atomic};

use super::{ITEM_DIR_EXT, ITEM_METADATA_FILE, ItemError, ItemListReport, ItemMetadata};

/// `images/<id>.info`
pub fn item_dir(library: &Path, id: &str) -> PathBuf {
    library
        .join(IMAGES_DIR)
        .join(format!("{id}.{ITEM_DIR_EXT}"))
}

/// `images/<id>.info/<name>.<ext>`
pub fn item_file(item_dir: &Path, item: &ItemMetadata) -> io::Result<PathBuf> {
    let file_name = format!("{}.{}", item.name, item.ext);
    if Path::new(&file_name).file_name() != Some(file_name.as_ref()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid item file name: {file_name}"),
        ));
    }
    Ok(item_dir.join(file_name))
}

pub fn read_item(item_dir: &Path) -> io::Result<ItemMetadata> {
    let json = fs::read(item_dir.join(ITEM_METADATA_FILE))?;
    serde_json::from_slice(&json).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

/// Every `images/*.info` directory, whether or not its metadata is readable.
pub(super) fn item_dirs(library: &Path) -> io::Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(library.join(IMAGES_DIR)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut dirs = Vec::new();
    for entry in entries {
        let path = entry?.path();
        if path.extension().is_some_and(|ext| ext == ITEM_DIR_EXT) {
            dirs.push(path);
        }
    }
    Ok(dirs)
}

/// Newest first. Only metadata is read; the original files are not checked.
pub fn read_items_report(library: &Path) -> io::Result<ItemListReport> {
    let mut items = Vec::new();
    let mut skipped_count = 0;
    for path in item_dirs(library)? {
        match read_item(&path) {
            Ok(item) => items.push(item),
            Err(e) => {
                skipped_count += 1;
                let id = path.file_stem().and_then(|s| s.to_str()).unwrap_or("?");
                let payload = serde_json::json!({
                    "source": "domain",
                    "component": "item_io",
                    "itemId": id,
                    "errorMessage": truncate_diagnostic_message(
                        &mask_home_in_diagnostic_text(&e.to_string()),
                    ),
                });
                log::warn!(
                    target: "swallow::diagnostic",
                    "skipping unreadable item dir {payload}"
                );
            }
        }
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.created_at));
    Ok(ItemListReport {
        items,
        skipped_count,
    })
}

fn checked_item_dir(library: &Path, id: &str) -> Result<PathBuf, ItemError> {
    // ULIDs are alphanumeric; rejecting anything else keeps `id` from escaping `images/`.
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(ItemError::InvalidId(id.to_owned()));
    }
    Ok(item_dir(library, id))
}

pub fn load_item(library: &Path, id: &str) -> Result<ItemMetadata, ItemError> {
    let path = checked_item_dir(library, id)?.join(ITEM_METADATA_FILE);
    let json = fs::read_to_string(&path).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => ItemError::NotFound(id.to_owned()),
        _ => ItemError::Io(e),
    })?;
    Ok(serde_json::from_str(&json)?)
}

pub(super) fn save_item(item_dir: &Path, item: &ItemMetadata) -> io::Result<()> {
    write_json_atomic(&item_dir.join(ITEM_METADATA_FILE), item)
}
