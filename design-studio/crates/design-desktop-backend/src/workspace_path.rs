use std::{io, path::Path};

pub(crate) fn is_canonical_directory(path: &Path) -> io::Result<bool> {
    let resolved = path.canonicalize()?;
    Ok(same_spelling(&resolved, path) && resolved.is_dir())
}

#[cfg(not(windows))]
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
