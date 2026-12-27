use super::*;

fn existing_dirs<'a>(paths: &'a [&'a str]) -> impl Fn(&Path) -> bool + 'a {
    let known: HashSet<PathBuf> = paths.iter().map(PathBuf::from).collect();
    move |path: &Path| known.contains(path)
}

#[test]
fn registry_directories_admit_existing_parents_of_font_values() {
    let base = Path::new(r"C:\Windows\Fonts");
    let values: Vec<String> = [
        // Bare file name relative to the font directory.
        "segoeui.ttf",
        // Absolute custom install location.
        r"C:\Custom\Fonts\MyFont.otf",
        // UNC share.
        r"\\server\share\fonts\net.ttf",
        // Not a font file.
        r"C:\Custom\Fonts\readme.txt",
        // Missing directory: fail closed.
        r"C:\Missing\gone.ttf",
        // Malformed data.
        "bad\u{0}name.ttf",
        "   ",
    ]
    .iter()
    .map(|value| value.to_string())
    .collect();
    let exists = existing_dirs(&[
        r"C:\Windows\Fonts",
        r"C:\Custom\Fonts",
        r"\\server\share\fonts",
    ]);
    assert_eq!(
        registry_directories(&values, base, MAX_REGISTRY_DIRS, exists),
        vec![
            PathBuf::from(r"C:\Windows\Fonts"),
            PathBuf::from(r"C:\Custom\Fonts"),
            PathBuf::from(r"\\server\share\fonts"),
        ],
    );
}

#[test]
fn registry_directories_dedupe_case_insensitively_and_respect_the_cap() {
    let base = Path::new(r"C:\Windows\Fonts");
    let values: Vec<String> = [
        r"segoeui.ttf",
        r"c:\windows\fonts\segoeuib.ttf",
        r"C:\First\a.ttf",
        r"C:\Second\b.ttf",
    ]
    .iter()
    .map(|value| value.to_string())
    .collect();
    let exists = existing_dirs(&[
        r"C:\Windows\Fonts",
        r"c:\windows\fonts",
        r"C:\First",
        r"C:\Second",
    ]);
    assert_eq!(
        registry_directories(&values, base, MAX_REGISTRY_DIRS, &exists),
        vec![
            PathBuf::from(r"C:\Windows\Fonts"),
            PathBuf::from(r"C:\First"),
            PathBuf::from(r"C:\Second")
        ],
    );
    assert_eq!(
        registry_directories(&values, base, 2, exists),
        vec![
            PathBuf::from(r"C:\Windows\Fonts"),
            PathBuf::from(r"C:\First")
        ],
    );
}

#[test]
fn registry_directories_skip_drive_and_share_roots() {
    let base = Path::new(r"C:\Windows\Fonts");
    let values: Vec<String> = [r"C:\segoeui.ttf", r"\\server\share.ttf"]
        .iter()
        .map(|value| value.to_string())
        .collect();
    let exists = existing_dirs(&[r"C:\", r"\\server"]);
    assert!(registry_directories(&values, base, MAX_REGISTRY_DIRS, exists).is_empty());
}

#[test]
fn registry_path_rooting_is_text_based() {
    assert!(registry_path_is_rooted(r"C:\Custom\Fonts\a.ttf"));
    assert!(registry_path_is_rooted(r"d:/fonts/a.ttf"));
    assert!(registry_path_is_rooted(r"\\server\share\a.ttf"));
    assert!(!registry_path_is_rooted("segoeui.ttf"));
    assert!(!registry_path_is_rooted(r"fonts\a.ttf"));
}

#[test]
fn registry_directories_expand_windows_env_placeholders_and_fail_closed() {
    let base = Path::new(r"C:\Windows\Fonts");
    let windir = Path::new(r"C:\Windows");
    let local_app_data = Path::new(r"C:\Users\Alice\AppData\Local");
    let user_profile = Path::new(r"C:\Users\Alice");
    let values: Vec<String> = [
        r"%LOCALAPPDATA%\Microsoft\Windows\Fonts\UserEmoji.ttf",
        r"%SystemRoot%\Fonts\segoeui.ttf",
        r"%userprofile%\CustomFonts\Brand.otf",
        r"%UNKNOWN_ENV%\Fonts\Bad.ttf",
    ]
    .iter()
    .map(|value| value.to_string())
    .collect();
    let exists = existing_dirs(&[
        r"C:\Users\Alice\AppData\Local\Microsoft\Windows\Fonts",
        r"C:\Windows\Fonts",
        r"C:\Users\Alice\CustomFonts",
    ]);
    assert_eq!(
        registry_directories_with_env(
            &values,
            base,
            Some(windir),
            Some(local_app_data),
            Some(user_profile),
            MAX_REGISTRY_DIRS,
            exists,
        ),
        vec![
            PathBuf::from(r"C:\Users\Alice\AppData\Local\Microsoft\Windows\Fonts"),
            PathBuf::from(r"C:\Windows\Fonts"),
            PathBuf::from(r"C:\Users\Alice\CustomFonts"),
        ],
    );
}

#[test]
fn native_font_candidate_canonicalization_rejects_paths_outside_host_roots() {
    let dir = std::env::temp_dir().join(format!(
        "futureox-native-candidate-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let inside = dir.join("inside.ttf");
    std::fs::write(&inside, b"placeholder").unwrap();
    let canonical_root = dir.canonicalize().unwrap();
    let canonical_inside = inside.canonicalize().unwrap();
    assert_eq!(
        canonical_font_file_within_roots(&inside, std::slice::from_ref(&canonical_root)),
        Some(canonical_inside)
    );
    let outside = std::path::Path::new(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ));
    assert!(
        canonical_font_file_within_roots(outside, std::slice::from_ref(&canonical_root)).is_none()
    );
    let index = super::index(std::slice::from_ref(&dir));
    assert_eq!(index.roots, vec![canonical_root]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(target_os = "macos")]
#[test]
fn native_candidate_resolves_macos_system_face_inside_trusted_roots() {
    let root = PathBuf::from("/System/Library/Fonts")
        .canonicalize()
        .unwrap();
    let index = Index {
        fonts: Vec::new(),
        roots: vec![root],
        native_lookup: true,
        name_bytes: AtomicUsize::new(0),
    };
    let path = index
        .native_candidate("Helvetica", "helvetica")
        .expect("CoreText should resolve Helvetica under the fixed roots");
    assert!(path.is_file());
    assert!(
        index
            .native_candidate("Futureox Missing Font 7f3a", "futureoxmissingfont7f3a")
            .is_none()
    );
}

#[test]
fn name_candidate_rank_prioritizes_upright_regular_and_bold_within_cap() {
    assert_eq!(name_candidate_rank(Path::new("segoeui.ttf")), 0);
    assert_eq!(name_candidate_rank(Path::new("SegoeUI-Regular.ttf")), 0);
    assert_eq!(name_candidate_rank(Path::new("segoeuib.ttf")), 1);
    assert_eq!(name_candidate_rank(Path::new("SegoeUI-Bold.ttf")), 1);
    assert_eq!(name_candidate_rank(Path::new("malgunbd.ttf")), 1);
    assert_eq!(name_candidate_rank(Path::new("segoeuil.ttf")), 2);
    assert_eq!(name_candidate_rank(Path::new("seguisb.ttf")), 2);
    assert_eq!(name_candidate_rank(Path::new("segoeuii.ttf")), 3);
    assert_eq!(name_candidate_rank(Path::new("segoeuiz.ttf")), 3);

    // Across a 12-file family like Segoe UI, sorting by rank keeps upright
    // Regular and upright Bold inside MAX_CANDIDATES_PER_NAME (8).
    let mut stems = vec![
        "segoeui.ttf",
        "segoeuib.ttf",
        "segoeuii.ttf",
        "segoeuil.ttf",
        "segoeuisl.ttf",
        "segoeuiz.ttf",
        "seguibl.ttf",
        "seguibli.ttf",
        "seguili.ttf",
        "seguisb.ttf",
        "seguisbi.ttf",
        "seguisli.ttf",
    ];
    stems.sort_by_key(|file| (name_candidate_rank(Path::new(file)), *file));
    stems.truncate(MAX_CANDIDATES_PER_NAME);
    assert!(stems.contains(&"segoeui.ttf"));
    assert!(stems.contains(&"segoeuib.ttf"));
}

fn repo_font_roots() -> Vec<PathBuf> {
    vec![PathBuf::from(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts"
    ))]
}

fn wanted_names() -> BTreeSet<String> {
    ["Poppins", "ABeeZee", "Inter", "Futureox Missing Family"]
        .into_iter()
        .map(String::from)
        .collect()
}

fn serial_name_table_candidates(index: &Index, names: &BTreeSet<String>) -> Vec<(String, PathBuf)> {
    let wanted: Vec<(String, String)> = names
        .iter()
        .filter_map(|name| {
            let key = compact_font_name(name);
            (key.chars().count() >= 4).then(|| (name.clone(), key))
        })
        .collect();
    if wanted.is_empty() {
        return Vec::new();
    }
    let mut per_name: std::collections::BTreeMap<String, Vec<PathBuf>> =
        std::collections::BTreeMap::new();
    for font in &index.fonts {
        let keys = font.cached_names(&index.name_bytes);
        if keys.is_empty() {
            continue;
        }
        for (name, key) in &wanted {
            if keys.contains(key) {
                per_name
                    .entry(name.clone())
                    .or_default()
                    .push(font.path.clone());
            }
        }
    }
    let mut output = Vec::new();
    for (name, mut paths) in per_name {
        paths.sort_by(|left, right| {
            name_candidate_rank(left)
                .cmp(&name_candidate_rank(right))
                .then(left.cmp(right))
        });
        paths.dedup();
        paths.truncate(MAX_CANDIDATES_PER_NAME);
        output.extend(paths.into_iter().map(|path| (name.clone(), path)));
    }
    output.sort();
    output
}

#[test]
fn parallel_name_table_reads_match_serial_candidates_bytes_and_hot_reuse() {
    let names = wanted_names();
    let roots = repo_font_roots();
    let serial = index(&roots);
    let parallel = index(&roots);
    let expected = serial_name_table_candidates(&serial, &names);
    assert!(!expected.is_empty());
    assert_eq!(parallel.name_table_candidates(&names), expected);
    assert_eq!(parallel.name_bytes_read(), serial.name_bytes_read());

    let cached = parallel.name_bytes_read();
    assert_eq!(parallel.name_table_candidates(&names), expected);
    assert_eq!(parallel.name_bytes_read(), cached);
    assert!(
        !expected
            .iter()
            .any(|(name, _)| name == "Futureox Missing Family")
    );
}

#[test]
fn issue_7990_name_keys_of_file_reads_opentype_format_1_fonts() {
    let dir = std::env::temp_dir().join(format!(
        "futureox-format1-font-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let utf16be = |s: &str| -> Vec<u8> { s.encode_utf16().flat_map(u16::to_be_bytes).collect() };
    let entries = vec![
        (3, 1, 0x0409, ttf_parser::name_id::FAMILY, utf16be("FutureoxSans")),
        (3, 1, 0x0409, ttf_parser::name_id::SUBFAMILY, utf16be("Regular")),
    ];
    let f0_path = dir.join("format0.ttf");
    let f1_path = dir.join("format1.ttf");
    let f1_tags_path = dir.join("format1-tags.ttf");
    std::fs::write(
        &f0_path,
        crate::sfnt::tests::build_minimal_ttf_with_name_table(crate::sfnt::tests::build_name_table(
            0,
            &entries,
            &[],
        )),
    )
    .unwrap();
    std::fs::write(
        &f1_path,
        crate::sfnt::tests::build_minimal_ttf_with_name_table(crate::sfnt::tests::build_name_table(
            1,
            &entries,
            &[],
        )),
    )
    .unwrap();
    std::fs::write(
        &f1_tags_path,
        crate::sfnt::tests::build_minimal_ttf_with_name_table(crate::sfnt::tests::build_name_table(
            1,
            &entries,
            &["en-US", "ja-JP"],
        )),
    )
    .unwrap();

    let expected: BTreeSet<String> = ["futureoxsans", "futureoxsansregular"]
        .into_iter()
        .map(str::to_owned)
        .collect();
    let counter = AtomicUsize::new(0);
    assert_eq!(name_keys_of_file(&f0_path, &counter), expected);
    assert_eq!(name_keys_of_file(&f1_path, &counter), expected);
    assert_eq!(name_keys_of_file(&f1_tags_path, &counter), expected);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "manual host font index benchmark"]
fn name_table_parallel_cold_and_hot_abba_benchmark() {
    let names = wanted_names();
    let roots = if std::env::var_os("FUTUREOX_FONT_INDEX_BENCH_SYSTEM").is_some() {
        system_roots()
    } else {
        repo_font_roots()
    };
    let mut serial_ms = Vec::new();
    let mut parallel_ms = Vec::new();
    for (round, parallel_first) in [false, true, true, false, false, true, true, false]
        .into_iter()
        .enumerate()
    {
        let serial = index(&roots);
        let parallel = index(&roots);
        let serial_at = std::time::Instant::now();
        let parallel_at = std::time::Instant::now();
        let (serial_result, parallel_result, serial_elapsed, parallel_elapsed) = if parallel_first {
            let parallel_result = parallel.name_table_candidates(&names);
            let parallel_elapsed = parallel_at.elapsed();
            let serial_result = serial_name_table_candidates(&serial, &names);
            let serial_elapsed = serial_at.elapsed();
            (
                serial_result,
                parallel_result,
                serial_elapsed,
                parallel_elapsed,
            )
        } else {
            let serial_result = serial_name_table_candidates(&serial, &names);
            let serial_elapsed = serial_at.elapsed();
            let parallel_result = parallel.name_table_candidates(&names);
            let parallel_elapsed = parallel_at.elapsed();
            (
                serial_result,
                parallel_result,
                serial_elapsed,
                parallel_elapsed,
            )
        };
        assert_eq!(parallel_result, serial_result);
        assert_eq!(parallel.name_bytes_read(), serial.name_bytes_read());
        let serial_value = serial_elapsed.as_secs_f64() * 1000.;
        let parallel_value = parallel_elapsed.as_secs_f64() * 1000.;
        serial_ms.push(serial_value);
        parallel_ms.push(parallel_value);
        eprintln!(
            "cold round={round} parallel_first={parallel_first} serial_ms={serial_value:.3} parallel_ms={parallel_value:.3} fonts={} bytes={}",
            serial.fonts.len(),
            serial.name_bytes_read()
        );
    }
    let mean = |values: &[f64]| values.iter().sum::<f64>() / values.len() as f64;
    eprintln!(
        "cold means serial_ms={:.3} parallel_ms={:.3}",
        mean(&serial_ms),
        mean(&parallel_ms)
    );

    let serial = index(&roots);
    let parallel = index(&roots);
    let expected = serial_name_table_candidates(&serial, &names);
    assert_eq!(parallel.name_table_candidates(&names), expected);
    let serial_at = std::time::Instant::now();
    assert_eq!(serial_name_table_candidates(&serial, &names), expected);
    let serial_hot = serial_at.elapsed().as_secs_f64() * 1000.;
    let parallel_at = std::time::Instant::now();
    assert_eq!(parallel.name_table_candidates(&names), expected);
    let parallel_hot = parallel_at.elapsed().as_secs_f64() * 1000.;
    eprintln!("hot serial_ms={serial_hot:.3} parallel_ms={parallel_hot:.3}");
}
