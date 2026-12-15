//! New-file-only native Sketch save-as. The trusted host owns the dialog path.
//! No overwrite grant, Figma save token, or document-format conversion is used.
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};
static SERIAL: AtomicU64 = AtomicU64::new(0);
#[derive(Debug)]
pub(crate) struct SaveOutcome {
    pub directory_synced: bool,
    pub warning: Option<String>,
}
struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        Err("Sketch save cancelled before publication".into())
    } else {
        Ok(())
    }
}
pub(crate) fn new_destination(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute()
        || path
            .to_str()
            .is_none_or(|p| p.len() > 32768 || p.contains('\0'))
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        || !path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("sketch"))
    {
        return Err("Invalid trusted Sketch destination".into());
    }
    // Windows only resolves paths beyond MAX_PATH through `\\?\`; a long save
    // destination must reach the same file as its admission checks. On macOS,
    // normalize only Apple's verified `/tmp`, `/var`, `/etc` -> `/private/...`
    // root aliases before checking every ancestor for user symlinks.
    let path = crate::workspace_path::normalize_macos_private_alias(path);
    let path = crate::storage::normalize_long_path(&path);
    let parent = path
        .parent()
        .ok_or("Missing Sketch destination directory")?;
    // Reject symlinks/reparse-style indirections visible at admission. This is
    // not a sandbox against a hostile process replacing ancestor directories.
    for ancestor in parent.ancestors() {
        let probe = crate::storage::normalize_long_path(ancestor);
        let m =
            fs::symlink_metadata(&probe).map_err(|_| "Sketch destination directory unavailable")?;
        if !m.is_dir() || m.file_type().is_symlink() {
            return Err("Sketch destination requires ordinary directories".into());
        }
    }
    match fs::symlink_metadata(&path) {
        Ok(_) => return Err("Sketch destination already exists; choose a new name".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Sketch destination cannot be checked".into()),
    }
    Ok(path)
}

pub(crate) fn save_new(
    path: &Path,
    bytes: &[u8],
    cancel: &AtomicBool,
) -> Result<SaveOutcome, String> {
    save_with_hooks(
        path,
        bytes,
        cancel,
        || Ok(()),
        crate::storage::sync_directory,
    )
}
fn save_with_hooks(
    path: &Path,
    bytes: &[u8],
    cancel: &AtomicBool,
    before_publish: impl FnOnce() -> Result<(), String>,
    sync: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<SaveOutcome, String> {
    cancelled(cancel)?;
    let path = new_destination(path)?;
    let parent = path
        .parent()
        .ok_or("Missing Sketch destination directory")?;
    futureox_design_kernel::sketch::Document::from_sketch(bytes)
        .map_err(|_| "Invalid native Sketch snapshot")?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "Clock unavailable")?
        .as_nanos();
    let temp_path = parent.join(format!(
        ".sketch-save-{}-{stamp}-{}.tmp",
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&temp_path)
        .map_err(|_| "Cannot create Sketch temporary file")?;
    let temp = Temporary(temp_path);
    file.write_all(bytes)
        .map_err(|_| "Cannot write Sketch temporary file; destination unchanged")?;
    file.sync_all()
        .map_err(|_| "Cannot sync Sketch temporary file; destination unchanged")?;
    drop(file);
    before_publish()?;
    cancelled(cancel)?;
    // Publish only after the complete file is durable and the destination is
    // still free. The Windows move fallback may consume the temporary file.
    crate::storage::publish_new_file(&temp.0, &path).map_err(
        |_| "Sketch destination appeared or atomic publication failed; existing file retained",
    )?;
    let cleanup = match fs::remove_file(&temp.0) {
        Ok(()) => Ok(()),
        Err(error) if cfg!(windows) && error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    };
    let flushed = sync(parent);
    // Publication is the commit point: cancellation after it is not a failed save.
    if cleanup.is_err() || flushed.is_err() {
        return Ok(SaveOutcome{directory_synced:false,warning:Some("Sketch file was published, but temporary cleanup or directory durability could not be confirmed. Keep the session dirty and verify the saved copy.".into())});
    }
    Ok(SaveOutcome {
        directory_synced: true,
        warning: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            // current_dir avoids platform /tmp aliases rejected by the production check.
            let p = std::env::current_dir().unwrap().join(format!(
                "sketch-save-test-{}-{}",
                std::process::id(),
                SERIAL.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn native() -> Vec<u8> {
        let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name,data) in [("meta.json",b"{}".as_slice()),("document.json",br#"{"_class":"document","pages":[{"_ref":"pages/P","_ref_class":"MSImmutablePage"}]}"#),("pages/P.json",br#"{"_class":"page","do_objectID":"P","layers":[],"unknown":17}"#),("images/raw",b"opaque")]{
            z.start_file(name,zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();z.write_all(data).unwrap();
        }
        z.finish().unwrap().into_inner()
    }
    #[test]
    fn native_save_new_preserves_bytes_and_refuses_existing_destination() {
        let f = Fixture::new();
        let p = f.0.join("copy.sketch");
        let bytes = native();
        let cancel = AtomicBool::new(false);
        let outcome = save_new(&p, &bytes, &cancel).unwrap();
        #[cfg(any(unix, windows))]
        assert!(outcome.directory_synced);
        assert_eq!(fs::read(&p).unwrap(), bytes);
        assert!(save_new(&p, &bytes, &cancel).is_err());
        assert_eq!(fs::read(&p).unwrap(), bytes);
        assert_eq!(fs::read_dir(&f.0).unwrap().count(), 1);
    }
    #[cfg(windows)]
    #[test]
    fn deep_destination_beyond_max_path_saves_through_the_extended_prefix() {
        let test_root =
            std::env::temp_dir().join(format!("futureox-sketch-deep-{}", crate::unique_id()));
        fs::create_dir(&test_root).unwrap();
        let base = test_root.canonicalize().unwrap();
        let mut directory = PathBuf::from(base.to_string_lossy().strip_prefix(r"\\?\").unwrap());
        while directory.as_os_str().len() <= 260 {
            directory.push("futureox-sketch-deep-segment");
        }
        // Creation and cleanup use the prefix so the test also runs with
        // long-path support disabled; the save itself receives the host spelling.
        let extended = crate::storage::normalize_long_path(&directory);
        fs::create_dir_all(&extended).unwrap();
        let destination = directory.join("deep.sketch");
        assert!(destination.as_os_str().len() > 260);
        let bytes = native();
        let cancel = AtomicBool::new(false);
        let outcome = save_new(&destination, &bytes, &cancel).unwrap();
        assert!(outcome.directory_synced);
        assert!(outcome.warning.is_none());
        assert_eq!(
            fs::read(crate::storage::normalize_long_path(&destination)).unwrap(),
            bytes
        );
        assert!(save_new(&destination, &bytes, &cancel).is_err());
        fs::remove_dir_all(test_root).unwrap();
    }

    #[test]
    fn native_save_race_cancel_and_precommit_failure_never_clobber() {
        let f = Fixture::new();
        let bytes = native();
        let cancel = AtomicBool::new(false);
        let race = f.0.join("race.sketch");
        assert!(
            save_with_hooks(
                &race,
                &bytes,
                &cancel,
                || {
                    fs::write(&race, b"newer user file").unwrap();
                    Ok(())
                },
                crate::storage::sync_directory
            )
            .is_err()
        );
        assert_eq!(fs::read(&race).unwrap(), b"newer user file");
        let p = f.0.join("cancel.sketch");
        assert!(
            save_with_hooks(
                &p,
                &bytes,
                &cancel,
                || {
                    cancel.store(true, Ordering::Release);
                    Ok(())
                },
                crate::storage::sync_directory
            )
            .is_err()
        );
        assert!(!p.exists());
        cancel.store(false, Ordering::Release);
        assert!(
            save_with_hooks(
                &p,
                &bytes,
                &cancel,
                || Err("injected before publication failure".into()),
                crate::storage::sync_directory
            )
            .is_err()
        );
        assert!(!p.exists());
        assert_eq!(fs::read_dir(&f.0).unwrap().count(), 1);
    }
    #[test]
    fn native_save_postpublication_sync_failure_is_explicit_and_links_are_refused() {
        let f = Fixture::new();
        let bytes = native();
        let cancel = AtomicBool::new(false);
        let p = f.0.join("copy.sketch");
        let result = save_with_hooks(
            &p,
            &bytes,
            &cancel,
            || Ok(()),
            |_| Err(std::io::Error::other("injected fsync")),
        )
        .unwrap();
        assert!(!result.directory_synced);
        assert!(result.warning.is_some());
        assert_eq!(fs::read(&p).unwrap(), bytes);
        #[cfg(unix)]
        {
            let link = f.0.join("link.sketch");
            std::os::unix::fs::symlink(&p, &link).unwrap();
            assert!(save_new(&link, &bytes, &cancel).is_err());
            assert_eq!(fs::read(&p).unwrap(), bytes);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_private_temp_alias_saves_while_nested_symlink_ancestor_is_refused() {
        let root = std::env::temp_dir().join(format!(
            "futureox-sketch-macos-alias-{}-{}",
            std::process::id(),
            SERIAL.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        let real_dir = root.join("real");
        fs::create_dir(&real_dir).unwrap();
        let bytes = native();
        let cancel = AtomicBool::new(false);
        let destination = real_dir.join("via-var-alias.sketch");
        let outcome = save_new(&destination, &bytes, &cancel).unwrap();
        assert!(outcome.directory_synced);
        assert_eq!(fs::read(&destination).unwrap(), bytes);

        let symlink_dir = root.join("symlink-dir");
        std::os::unix::fs::symlink(&real_dir, &symlink_dir).unwrap();
        let via_symlink = symlink_dir.join("blocked.sketch");
        assert!(save_new(&via_symlink, &bytes, &cancel).is_err());
        assert!(!real_dir.join("blocked.sketch").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
