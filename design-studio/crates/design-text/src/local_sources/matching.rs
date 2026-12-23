//! Inverted compact-key matching for cached font `name` tables. Cold tables
//! are populated with the same bounded parallel pre-read contract as the
//! serial reader, then each font's small key set is looked up in a map instead
//! of rescanning every requested name per font.
use super::{Index, MAX_CANDIDATES_PER_NAME, name_candidate_rank};
use crate::sfnt::compact_font_name;
use std::{
    collections::{BTreeSet, HashMap},
    path::PathBuf,
};

impl Index {
    /// Faces whose file stem missed `names`, matched through cached `name`
    /// tables via an inverted compact-key index. Output ordering, ranking,
    /// caps, dedup and cold-read accounting match the nested serial reference.
    pub fn name_table_candidates_indexed(
        &self,
        names: &BTreeSet<String>,
    ) -> Vec<(String, PathBuf)> {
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
        self.preload_name_tables_for_matching();
        let mut wanted_by_key: HashMap<String, Vec<usize>> = HashMap::new();
        for (index, (_, key)) in wanted.iter().enumerate() {
            wanted_by_key.entry(key.clone()).or_default().push(index);
        }
        let mut per_name: Vec<Vec<PathBuf>> = vec![Vec::new(); wanted.len()];
        for font in &self.fonts {
            let keys = font.cached_names(&self.name_bytes);
            if keys.is_empty() {
                continue;
            }
            for key in keys {
                let Some(indices) = wanted_by_key.get(key.as_str()) else {
                    continue;
                };
                for &index in indices {
                    per_name[index].push(font.path.clone());
                }
            }
        }
        let mut output = Vec::new();
        for ((name, _), mut paths) in wanted.into_iter().zip(per_name) {
            if paths.is_empty() {
                continue;
            }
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

    /// Bound cold `name` table reads to four scoped workers, mirroring the
    /// serial reader's total byte accounting and panic propagation. Warm
    /// indexes take the serial pass, which only performs `OnceLock` lookups.
    fn preload_name_tables_for_matching(&self) {
        if self.fonts.len() >= 4 && self.fonts.iter().any(|font| font.names.get().is_none()) {
            let chunk_size = (self.fonts.len() + 3) / 4;
            std::thread::scope(|scope| {
                let mut workers = Vec::new();
                for fonts in self.fonts.chunks(chunk_size) {
                    let counter = &self.name_bytes;
                    workers.push(scope.spawn(move || {
                        for font in fonts {
                            font.cached_names(counter);
                        }
                    }));
                }
                for worker in workers {
                    worker.join().expect("font name table reader panicked");
                }
            });
        } else {
            for font in &self.fonts {
                font.cached_names(&self.name_bytes);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Index;
    use crate::local_sources::{IndexedFont, MAX_CANDIDATES_PER_NAME, name_candidate_rank};
    use crate::sfnt::compact_font_name;
    use std::{
        collections::{BTreeMap, BTreeSet},
        path::{Path, PathBuf},
        sync::{
            OnceLock,
            atomic::{AtomicUsize, Ordering},
        },
    };

    fn reference_name_table_candidates(
        index: &Index,
        names: &BTreeSet<String>,
    ) -> Vec<(String, PathBuf)> {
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
        let mut per_name: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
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

    fn synthetic_index(fonts: &[(&str, &[&str])]) -> Index {
        let mut indexed = Vec::with_capacity(fonts.len());
        for (path, name_keys) in fonts {
            let names = OnceLock::new();
            let keys: BTreeSet<String> =
                name_keys.iter().map(|key| compact_font_name(key)).collect();
            names.set(keys).expect("preloaded synthetic names");
            let stem = Path::new(path)
                .file_stem()
                .and_then(|stem| stem.to_str())
                .map(compact_font_name)
                .unwrap_or_default();
            indexed.push(IndexedFont {
                path: PathBuf::from(path),
                stem,
                names,
            });
        }
        Index {
            fonts: indexed,
            roots: Vec::new(),
            native_lookup: false,
            name_bytes: AtomicUsize::new(0),
        }
    }

    fn next_random(state: &mut u64) -> u64 {
        let mut value = *state;
        value ^= value << 13;
        value ^= value >> 7;
        value ^= value << 17;
        *state = value;
        value
    }

    fn assert_indexed_matches_reference(index: &Index, names: &BTreeSet<String>) {
        let before = index.name_bytes_read();
        let actual = index.name_table_candidates_indexed(names);
        assert_eq!(
            index.name_bytes_read(),
            before,
            "preloaded index read bytes"
        );
        let expected = reference_name_table_candidates(index, names);
        assert_eq!(actual, expected);
        assert!(actual.windows(2).all(|pair| pair[0] <= pair[1]));
    }

    #[test]
    fn synthetic_fixtures_preserve_order_rank_cap_dedup_and_aliases() {
        let stems = [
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
        let mut fixtures: Vec<(String, Vec<&str>)> = stems
            .iter()
            .map(|stem| (format!("/fonts/{stem}"), vec!["Segoe UI", "SegoeUI"]))
            .collect();
        // Duplicate font entry must collapse after ranking and before the cap.
        fixtures.push(("/fonts/segoeui.ttf".to_string(), vec!["Segoe UI"]));
        // Empty, short-key and unrelated tables must be ignored identically.
        fixtures.push(("/fonts/empty.ttf".to_string(), Vec::new()));
        fixtures.push(("/fonts/short.ttf".to_string(), vec!["ab", "xyz"]));
        fixtures.push(("/fonts/aliases.ttf".to_string(), vec!["ABeeZee", "Foo Bar"]));
        // Build synthetic fixtures with owned path strings kept alive here.
        let mut index_fonts: Vec<(&str, &[&str])> = Vec::new();
        for (path, keys) in &fixtures {
            index_fonts.push((path.as_str(), keys.as_slice()));
        }
        let index = synthetic_index(&index_fonts);
        let mut requested: BTreeSet<String> = BTreeSet::new();
        for name in [
            "Segoe UI",
            "Segoe-UI",
            "segoe_ui",
            "ABeeZee",
            "ABee Zee",
            "Foo Bar",
            "FooBar",
            "A",
            "Ab",
            "字",
            "Missing Family",
        ] {
            requested.insert(name.to_string());
        }
        let expected = reference_name_table_candidates(&index, &requested);
        assert_eq!(index.name_table_candidates_indexed(&requested), expected);

        let actual = index.name_table_candidates_indexed(&requested);
        for alias in ["Segoe UI", "Segoe-UI", "segoe_ui"] {
            let paths: Vec<&PathBuf> = actual
                .iter()
                .filter(|(name, _)| name == alias)
                .map(|(_, path)| path)
                .collect();
            assert_eq!(paths.len(), MAX_CANDIDATES_PER_NAME);
            assert!(paths[0].ends_with("segoeui.ttf"));
            assert!(paths[1].ends_with("segoeuib.ttf"));
            assert!(paths.windows(2).all(|pair| pair[0] < pair[1]));
            let file_names: Vec<&str> = paths
                .iter()
                .map(|path| path.file_name().unwrap().to_str().unwrap())
                .collect();
            assert_eq!(
                file_names,
                [
                    "segoeui.ttf",
                    "segoeuib.ttf",
                    "segoeuii.ttf",
                    "segoeuil.ttf",
                    "segoeuisl.ttf",
                    "segoeuiz.ttf",
                    "seguibl.ttf",
                    "seguisb.ttf",
                ]
            );
        }
        for alias in ["ABeeZee", "ABee Zee"] {
            let paths: Vec<&PathBuf> = actual
                .iter()
                .filter(|(name, _)| name == alias)
                .map(|(_, path)| path)
                .collect();
            assert_eq!(paths, vec![&PathBuf::from("/fonts/aliases.ttf")]);
        }
        for alias in ["Foo Bar", "FooBar"] {
            let paths: Vec<&PathBuf> = actual
                .iter()
                .filter(|(name, _)| name == alias)
                .map(|(_, path)| path)
                .collect();
            assert_eq!(paths, vec![&PathBuf::from("/fonts/aliases.ttf")]);
        }
        assert!(
            !actual.iter().any(|(name, _)| {
                matches!(name.as_str(), "A" | "Ab" | "字" | "Missing Family")
            })
        );
        let ranked = index.name_table_candidates_indexed(&BTreeSet::from(["Segoe UI".to_string()]));
        assert_eq!(ranked.len(), 8);
        assert!(ranked[0].1.ends_with("segoeui.ttf"));
        assert!(ranked[1].1.ends_with("segoeuib.ttf"));
    }

    #[test]
    fn randomized_fonts_and_duplicate_aliases_match_reference_exactly() {
        let name_pool = [
            "Alpha",
            "Beta",
            "Gamma",
            "Delta",
            "Segoe UI",
            "SegoeUI",
            "ABeeZee",
            "ABee Zee",
            "Foo Bar",
            "FooBar",
            "foo-bar",
            "Noto Sans SC",
            "Poppins",
            "Inter",
            "字体家族",
            "A",
            "Ab",
            "xy",
            "ABCD",
            "abcd",
        ];
        let styles = [
            "regular", "bold", "italic", "light", "medium", "semibold", "black", "heavy",
            "oblique", "bd", "sb", "bl", "bi", "z", "ui", "arial", "symbol",
        ];
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        for case in 0..300 {
            let font_count = (next_random(&mut state) % 22) as usize;
            let mut font_paths: Vec<String> = Vec::new();
            let mut font_keys: Vec<Vec<&str>> = Vec::new();
            for font in 0..font_count {
                let style = styles[(next_random(&mut state) as usize) % styles.len()];
                let path = if font > 0 && next_random(&mut state) % 23 == 0 {
                    font_paths[(next_random(&mut state) as usize) % font_paths.len()].clone()
                } else {
                    format!("/fonts/{case}-{font}-{style}.ttf")
                };
                font_paths.push(path);
                let key_count = (next_random(&mut state) % 5) as usize;
                let mut keys = Vec::new();
                for _ in 0..key_count {
                    let key = name_pool[(next_random(&mut state) as usize) % name_pool.len()];
                    keys.push(key);
                }
                font_keys.push(keys);
            }
            let index_fonts: Vec<(&str, &[&str])> = font_paths
                .iter()
                .zip(&font_keys)
                .map(|(path, keys)| (path.as_str(), keys.as_slice()))
                .collect();
            let index = synthetic_index(&index_fonts);
            let mut requested = BTreeSet::new();
            let requested_count = (next_random(&mut state) % 9) as usize;
            for _ in 0..requested_count {
                requested.insert(
                    name_pool[(next_random(&mut state) as usize) % name_pool.len()].to_string(),
                );
            }
            if next_random(&mut state) % 4 == 0 {
                requested.insert(format!("Missing {}", next_random(&mut state) % 7));
            }
            assert_indexed_matches_reference(&index, &requested);
            assert!(
                !requested.is_empty() || index.name_table_candidates_indexed(&requested).is_empty()
            );
        }
    }

    #[test]
    fn synthetic_empty_and_short_requests_do_not_read_or_match() {
        let index = synthetic_index(&[
            ("/fonts/alpha.ttf", &["Alpha", "Beta"]),
            ("/fonts/empty.ttf", &[]),
        ]);
        for requests in [
            BTreeSet::new(),
            BTreeSet::from(["A".to_string(), "Ab".to_string(), "字".to_string()]),
        ] {
            assert!(index.name_table_candidates_indexed(&requests).is_empty());
            assert_eq!(index.name_bytes_read(), 0);
        }
        let mixed = BTreeSet::from([
            "Ab".to_string(),
            "Alpha".to_string(),
            "Alpha".to_string(),
            "Missing".to_string(),
        ]);
        assert_eq!(
            index.name_table_candidates_indexed(&mixed),
            reference_name_table_candidates(&index, &mixed)
        );
        assert_eq!(index.name_bytes_read(), 0);
    }

    static NEXT_TEMP: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_dir(label: &str) -> TempDir {
        let path = std::env::temp_dir().join(format!(
            "futureox-font-matching-{label}-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed),
        ));
        std::fs::create_dir_all(&path).unwrap();
        TempDir(path)
    }

    fn copy_bundled_font(destination_dir: &Path, source: &str, destination: &str) {
        let source = PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts"
        ))
        .join(source);
        std::fs::copy(&source, destination_dir.join(destination))
            .unwrap_or_else(|error| panic!("copy {}: {error}", source.display()));
    }

    fn cold_font_fixture(label: &str, count: usize) -> TempDir {
        let dir = temp_dir(label);
        let sources = [
            "abeezee/ABeeZee-Regular.ttf",
            "abeezee/ABeeZee-Italic.ttf",
            "firasans/FiraSans-Regular.ttf",
            "lato/Lato-Bold.ttf",
            "poppins/Poppins-Regular.ttf",
        ];
        let names = [
            "regular.ttf",
            "bold.ttf",
            "light.ttf",
            "italic.ttf",
            "medium.ttf",
        ];
        for index in 0..count {
            copy_bundled_font(&dir.0, sources[index], names[index]);
        }
        dir
    }

    fn requested_font_names() -> BTreeSet<String> {
        [
            "ABeeZee",
            "ABee Zee",
            "ABeeZee-Regular",
            "Fira Sans",
            "Lato",
            "Poppins",
            "Futureox Missing Family",
            "Ab",
        ]
        .into_iter()
        .map(String::from)
        .collect()
    }

    #[test]
    fn cold_parallel_reads_match_serial_reference_bytes_and_warm_reuse() {
        let dir = cold_font_fixture("parallel", 5);
        let names = requested_font_names();
        let skipped = crate::local_sources::index(std::slice::from_ref(&dir.0));
        assert!(
            skipped
                .name_table_candidates_indexed(&BTreeSet::new())
                .is_empty()
        );
        assert_eq!(skipped.name_bytes_read(), 0);
        let short_only: BTreeSet<String> =
            ["Ab", "xyz", "字"].into_iter().map(String::from).collect();
        assert!(
            skipped
                .name_table_candidates_indexed(&short_only)
                .is_empty()
        );
        assert_eq!(skipped.name_bytes_read(), 0);

        let reference = crate::local_sources::index(std::slice::from_ref(&dir.0));
        let indexed = crate::local_sources::index(std::slice::from_ref(&dir.0));
        let expected = reference_name_table_candidates(&reference, &names);
        assert!(!expected.is_empty());
        let serial_bytes = reference.name_bytes_read();
        assert!(serial_bytes > 0);
        let cold = indexed.name_table_candidates_indexed(&names);
        assert_eq!(cold, expected);
        assert_eq!(indexed.name_bytes_read(), serial_bytes);
        assert_eq!(reference.name_table_candidates(&names), expected);
        assert_eq!(reference.name_bytes_read(), serial_bytes);
        let cold_bytes = indexed.name_bytes_read();
        let warm = indexed.name_table_candidates_indexed(&names);
        assert_eq!(warm, expected);
        assert_eq!(indexed.name_bytes_read(), cold_bytes);
    }

    #[test]
    fn cold_serial_reads_below_four_fonts_match_reference_bytes() {
        let dir = cold_font_fixture("serial", 3);
        let names = requested_font_names();
        let reference = crate::local_sources::index(std::slice::from_ref(&dir.0));
        let indexed = crate::local_sources::index(std::slice::from_ref(&dir.0));
        let expected = reference_name_table_candidates(&reference, &names);
        assert!(!expected.is_empty());
        assert_eq!(indexed.name_table_candidates_indexed(&names), expected);
        assert_eq!(indexed.name_bytes_read(), reference.name_bytes_read());
        let bytes = indexed.name_bytes_read();
        assert!(bytes > 0);
        assert_eq!(indexed.name_table_candidates_indexed(&names), expected);
        assert_eq!(indexed.name_bytes_read(), bytes);
    }

    #[test]
    fn partially_preloaded_parallel_reads_only_read_cold_fonts() {
        let dir = cold_font_fixture("partial", 5);
        let paths: Vec<PathBuf> = [
            "regular.ttf",
            "bold.ttf",
            "light.ttf",
            "italic.ttf",
            "medium.ttf",
        ]
        .into_iter()
        .map(|name| dir.0.join(name).canonicalize().unwrap())
        .collect();
        let preload_counter = AtomicUsize::new(0);
        let preloaded: Vec<BTreeSet<String>> = paths[..2]
            .iter()
            .map(|path| crate::local_sources::name_keys_of_file(path, &preload_counter))
            .collect();
        let build = || {
            let fonts = paths
                .iter()
                .enumerate()
                .map(|(index, path)| {
                    let names = OnceLock::new();
                    if index < preloaded.len() {
                        names
                            .set(preloaded[index].clone())
                            .expect("preloaded names");
                    }
                    let stem = path
                        .file_stem()
                        .and_then(|stem| stem.to_str())
                        .map(compact_font_name)
                        .unwrap_or_default();
                    IndexedFont {
                        path: path.clone(),
                        stem,
                        names,
                    }
                })
                .collect();
            Index {
                fonts,
                roots: Vec::new(),
                native_lookup: false,
                name_bytes: AtomicUsize::new(0),
            }
        };
        let reference = build();
        let indexed = build();
        let names = requested_font_names();
        let expected = reference_name_table_candidates(&reference, &names);
        assert!(!expected.is_empty());
        assert_eq!(indexed.name_table_candidates_indexed(&names), expected);
        assert_eq!(indexed.name_bytes_read(), reference.name_bytes_read());
        assert!(indexed.name_bytes_read() > 0);
        let bytes = indexed.name_bytes_read();
        assert_eq!(indexed.name_table_candidates_indexed(&names), expected);
        assert_eq!(indexed.name_bytes_read(), bytes);
    }

    #[test]
    fn bundled_fonts_match_reference_with_equal_cold_and_warm_bytes() {
        let root = PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts"
        ));
        let names: BTreeSet<String> = [
            "ABeeZee",
            "Poppins",
            "Inter",
            "Fira Sans",
            "Noto Sans SC",
            "Futureox Missing Family",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let reference = crate::local_sources::index(std::slice::from_ref(&root));
        let indexed = crate::local_sources::index(std::slice::from_ref(&root));
        assert!(indexed.fonts.len() >= 4);
        let expected = reference_name_table_candidates(&reference, &names);
        assert!(!expected.is_empty());
        let serial_bytes = reference.name_bytes_read();
        assert!(serial_bytes > 0);
        assert_eq!(indexed.name_table_candidates_indexed(&names), expected);
        assert_eq!(indexed.name_bytes_read(), serial_bytes);
        let cold_bytes = indexed.name_bytes_read();
        assert_eq!(indexed.name_table_candidates_indexed(&names), expected);
        assert_eq!(indexed.name_bytes_read(), cold_bytes);
        assert_eq!(reference.name_table_candidates(&names), expected);
        assert_eq!(reference.name_bytes_read(), serial_bytes);
    }
}
