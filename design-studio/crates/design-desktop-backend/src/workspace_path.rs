use std::{
    io,
    path::{Path, PathBuf},
};

pub(crate) fn is_canonical_directory(path: &Path) -> io::Result<bool> {
    let resolved = path.canonicalize()?;
    Ok(same_spelling(&resolved, path) && resolved.is_dir())
}

/// On macOS, `/tmp`, `/var`, and `/etc` are system root symlinks into `/private`.
/// When `path` starts with one of those aliases and the root symlink points to
/// `private/<head>`, return the `/private/<head>/...` spelling so downstream
/// ancestor symlink checks reject user symlinks without rejecting Apple's root
/// aliases. On all other platforms this is an identity pass-through.
#[cfg(target_os = "macos")]
pub(crate) fn normalize_macos_private_alias(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut comps = path.components();
    if !matches!(comps.next(), Some(Component::RootDir)) {
        return path.to_path_buf();
    }
    let Some(Component::Normal(head)) = comps.next() else {
        return path.to_path_buf();
    };
    if !is_macos_private_root_name(head) {
        return path.to_path_buf();
    }
    let alias_root = Path::new("/").join(head);
    let Ok(target) = std::fs::read_link(&alias_root) else {
        return path.to_path_buf();
    };
    let expected_rel = Path::new("private").join(head);
    let expected_abs = Path::new("/private").join(head);
    if target != expected_rel && target != expected_abs {
        return path.to_path_buf();
    }
    let mut normalized = expected_abs;
    for rest in comps {
        normalized.push(rest.as_os_str());
    }
    normalized
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn normalize_macos_private_alias(path: &Path) -> PathBuf {
    path.to_path_buf()
}

#[cfg(target_os = "macos")]
fn is_macos_private_root_name(name: &std::ffi::OsStr) -> bool {
    name == "tmp" || name == "var" || name == "etc"
}

#[cfg(target_os = "macos")]
fn same_spelling(resolved: &Path, supplied: &Path) -> bool {
    use std::path::Component;
    if resolved == supplied {
        return true;
    }
    // macOS canonicalizes Apple's `/tmp`, `/var`, and `/etc` root symlinks to
    // `/private/{tmp,var,etc}`. Accept only that exact prefix difference; every
    // subsequent component must still match literally so user symlinks fail.
    let (Ok(canonical_rest), Ok(supplied_rest)) = (
        resolved.strip_prefix("/private"),
        supplied.strip_prefix("/"),
    ) else {
        return false;
    };
    let mut canonical_comps = canonical_rest.components();
    let mut supplied_comps = supplied_rest.components();
    let Some(Component::Normal(head)) = supplied_comps.next() else {
        return false;
    };
    if !is_macos_private_root_name(head) {
        return false;
    }
    matches!(canonical_comps.next(), Some(Component::Normal(other)) if other == head)
        && canonical_comps.eq(supplied_comps)
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn same_spelling(resolved: &Path, supplied: &Path) -> bool {
    resolved == supplied
}

#[cfg(windows)]
fn same_spelling(resolved: &Path, supplied: &Path) -> bool {
    use std::path::{Component::Prefix, Prefix as Kind};
    if resolved == supplied {
        return true;
    }
    let (mut canonical, mut given) = (resolved.components(), supplied.components());
    let (Some(Prefix(left)), Some(Prefix(right))) = (canonical.next(), given.next()) else {
        return false;
    };
    // Rust obtains a verbatim path from the Windows file handle. Electron passes
    // an ordinary drive or UNC path. Only that namespace marker may differ.
    let same_root = match (left.kind(), right.kind()) {
        (Kind::VerbatimDisk(a), Kind::Disk(b)) => a.eq_ignore_ascii_case(&b),
        (Kind::VerbatimUNC(a, b), Kind::UNC(c, d)) => a == c && b == d,
        _ => false,
    };
    same_root && canonical.eq(given)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn ordinary_directory_and_file_are_distinguished() {
        let root = std::env::temp_dir().join(format!("futureox-path-kind-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let dir = root.canonicalize().unwrap();
        let file = dir.join("regular-file");
        fs::write(&file, b"probe").unwrap();
        assert!(is_canonical_directory(&dir).unwrap());
        assert!(!is_canonical_directory(&file).unwrap());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_private_root_aliases_match_while_user_symlinks_are_rejected() {
        for (resolved, supplied) in [
            ("/private/tmp/workspace", "/tmp/workspace"),
            ("/private/var/folders/ab/cd", "/var/folders/ab/cd"),
            ("/private/tmp", "/tmp"),
            ("/private/tmp/workspace", "/private/tmp/workspace"),
        ] {
            assert!(
                same_spelling(Path::new(resolved), Path::new(supplied)),
                "expected match for {resolved} vs {supplied}"
            );
        }
        for (resolved, supplied) in [
            ("/private/opt/work", "/opt/work"),
            ("/private/tmp/real", "/tmp/alias"),
            ("/private/tmp/a", "/tmp/../tmp/a"),
            ("/private/tmp/a", "/var/a"),
            ("/tmp/a", "/private/tmp/a"),
        ] {
            assert!(
                !same_spelling(Path::new(resolved), Path::new(supplied)),
                "expected rejection for {resolved} vs {supplied}"
            );
        }
        let root = std::env::temp_dir().join(format!(
            "futureox-macos-private-path-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        let target = root.join("target");
        fs::create_dir(&target).unwrap();
        // On macOS, temp_dir() lives under /var/folders/... whose canonical path is /private/var/folders/...
        assert!(is_canonical_directory(&target).unwrap());
        assert!(is_canonical_directory(&target.canonicalize().unwrap()).unwrap());
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&target, &alias).unwrap();
        assert!(!is_canonical_directory(&alias).unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn drive_and_unc_match_only_their_own_physical_components() {
        for (resolved, supplied) in [
            (r"\\?\D:\Folder\雪", r"D:\Folder\雪"),
            (r"\\?\UNC\server\share\Folder", r"\\server\share\Folder"),
        ] {
            assert!(same_spelling(Path::new(resolved), Path::new(supplied)));
            assert!(same_spelling(Path::new(resolved), Path::new(resolved)));
        }
        for (resolved, supplied) in [
            (r"\\?\D:\Folder", r"C:\Folder"),
            (r"\\?\D:\Folder", r"D:\Other\..\Folder"),
            (r"\\?\D:\Folder", r"D:\folder"),
            (r"\\?\D:\Folder", r"\\.\D:\Folder"),
            (r"\\?\UNC\server\share\Folder", r"\\server\other\Folder"),
            (r"\\?\UNC\server\share\Folder", r"\\other\share\Folder"),
            (r"\\?\UNC\server\share\Folder", r"\\server\share\Elsewhere"),
        ] {
            assert!(!same_spelling(Path::new(resolved), Path::new(supplied)));
        }
    }

    #[cfg(windows)]
    #[test]
    fn ordinary_drive_directory_is_accepted_and_junction_is_refused() {
        use std::process::Command;
        let root =
            std::env::temp_dir().join(format!("futureox-path-junction-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let target = root.join("target");
        fs::create_dir(&target).unwrap();
        let resolved = target.canonicalize().unwrap();
        let ordinary = Path::new(resolved.to_str().unwrap().strip_prefix(r"\\?\").unwrap());
        // Electron realpaths the selected folder before passing its ordinary
        // drive path. GetTempPath may itself contain a short 8.3 directory.
        for (index, (from_env, physical)) in
            target.components().zip(ordinary.components()).enumerate()
        {
            if from_env == physical {
                continue;
            }
            let spelling = from_env.as_os_str().to_string_lossy();
            let kind = if spelling.contains('~') {
                "short-name"
            } else if spelling.eq_ignore_ascii_case(&physical.as_os_str().to_string_lossy()) {
                "case-only"
            } else {
                "different-component"
            };
            println!("temporary directory spelling differs at component {index}: {kind}");
        }
        assert_ne!(
            resolved, ordinary,
            "the previous literal comparison rejected this directory"
        );
        assert!(is_canonical_directory(ordinary).unwrap());
        assert!(is_canonical_directory(&resolved).unwrap());
        let mklink = Command::new("cmd")
            .current_dir(&root)
            .args(["/d", "/c", "mklink", "/j", "alias", "target"])
            .output()
            .unwrap();
        assert!(mklink.status.success());
        let alias = root.join("alias");
        assert_eq!(alias.canonicalize().unwrap(), resolved);
        assert!(!is_canonical_directory(&alias).unwrap());
        fs::remove_dir(alias).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
