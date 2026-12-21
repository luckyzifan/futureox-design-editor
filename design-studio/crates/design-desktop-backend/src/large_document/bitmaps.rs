//! Original ZIP pixels are copied once, to files owned by the open source.
//! Only opening thumbnails use a reduced raster. Neither editing nor Sketch
//! export replaces the bitmap in the archive.
use super::*;
use std::sync::atomic::AtomicUsize;

/// Bind references from the native baseline to the original archive's
/// members. Resolve both file-backed (`design-app://app/source-image/...`) and
/// inline (`data:...`) images against the ZIP directory so duplication and
/// property edits preserve exact existing member `_ref` names without inventing
/// dangling `images/<sha1>` references.
pub(super) fn existing_links(
    session: &Session,
    document: &futureox_design_kernel::scene::Document,
    cancel: &AtomicBool,
) -> Result<futureox_design_kernel::interop::SketchImageLinks> {
    let owner = session
        .directory
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| issue("Missing source image owner"))?;
    let mut source_keys = BTreeMap::<String, BTreeMap<String, [u32; 2]>>::new();
    let mut inline_keys = BTreeMap::<u64, BTreeMap<String, Vec<(String, [u32; 2])>>>::new();
    let mut register_uri = |uri: &str| -> Result<()> {
        if let Some((key, extent)) =
            futureox_design_kernel::source_bitmap_pixels::archive_key(uri, owner).map_err(issue)?
        {
            source_keys
                .entry(key.to_owned())
                .or_default()
                .insert(uri.to_owned(), extent);
        } else if uri.starts_with("data:")
            && let Some(bytes) = futureox_design_kernel::interop::data_uri_bytes_public(uri)
        {
            let size = bytes.len() as u64;
            let hash = digest(&bytes);
            let extent =
                futureox_design_kernel::interop::bitmap_extent_u32(&bytes).unwrap_or([0, 0]);
            let bucket = inline_keys.entry(size).or_default().entry(hash).or_default();
            if !bucket.iter().any(|(existing, _)| existing == uri) {
                bucket.push((uri.to_owned(), extent));
            }
        }
        Ok(())
    };
    fn collect_override_uris(
        value: &Value,
        register: &mut impl FnMut(&str) -> Result<()>,
    ) -> Result<()> {
        match value {
            Value::String(s) if s.starts_with("data:") || s.starts_with("design-app://") => {
                register(s)?;
            }
            Value::Array(items) => {
                for item in items {
                    collect_override_uris(item, register)?;
                }
            }
            Value::Object(map) => {
                for val in map.values() {
                    collect_override_uris(val, register)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    for node in document.nodes.values() {
        check_cancel(cancel).map_err(issue)?;
        for paint in node
            .fills
            .iter()
            .chain(node.strokes.iter().map(|stroke| &stroke.paint))
        {
            if let Some(uri) = paint.image.as_deref() {
                register_uri(uri)?;
            }
        }
        if let Some(instance) = node.instance.as_deref() {
            for fields in instance.overrides.values() {
                for val in fields.values() {
                    collect_override_uris(val, &mut register_uri)?;
                }
            }
        }
    }
    let mut links = BTreeMap::new();
    if source_keys.is_empty() && inline_keys.is_empty() {
        return Ok(links);
    }
    let mut archive =
        zip::ZipArchive::new(File::open(session.directory.join("source")).map_err(issue)?)
            .map_err(issue)?;
    for i in 0..archive.len() {
        check_cancel(cancel).map_err(issue)?;
        let (member_name, raw_digest, entry_size, check_inline) = {
            let entry = archive.by_index_raw(i).map_err(issue)?;
            let raw = entry.name_raw();
            if !raw.starts_with(b"images/") || entry.is_dir() {
                continue;
            }
            let size = entry.size();
            let raw_digest = (!source_keys.is_empty()).then(|| digest(raw));
            let matched_source = raw_digest
                .as_deref()
                .is_some_and(|key| source_keys.contains_key(key));
            let matched_inline = inline_keys.contains_key(&size);
            if !matched_source && !matched_inline {
                continue;
            }
            let member = std::str::from_utf8(raw).map_err(issue)?.to_owned();
            (member, raw_digest, size, matched_inline)
        };
        if let Some(key) = raw_digest.as_deref()
            && let Some(uris) = source_keys.remove(key)
        {
            for (uri, extent) in uris {
                links.insert(uri, (member_name.clone(), extent));
            }
        }
        if check_inline {
            let mut entry = archive.by_index(i).map_err(issue)?;
            let mut bytes = Vec::new();
            let cap = entry_size.saturating_add(1);
            entry
                .by_ref()
                .take(cap)
                .read_to_end(&mut bytes)
                .map_err(issue)?;
            if bytes.len() as u64 == entry_size {
                let sha = digest(&bytes);
                let remove_size = if let Some(by_hash) = inline_keys.get_mut(&entry_size) {
                    if let Some(uris) = by_hash.remove(&sha) {
                        for (uri, extent) in uris {
                            links.insert(uri, (member_name.clone(), extent));
                        }
                    }
                    by_hash.is_empty()
                } else {
                    false
                };
                if remove_size {
                    inline_keys.remove(&entry_size);
                }
            }
        }
        if source_keys.is_empty() && inline_keys.is_empty() {
            break;
        }
    }
    if !source_keys.is_empty() || !inline_keys.is_empty() {
        return Err(issue("A source image is missing from its working archive"));
    }
    Ok(links)
}

/// Enumerate real `images/...` member names in the immutable source ZIP archive
/// without decompressing payloads. Used as a fail-closed gate before writing
/// Sketch layer image references back into the archive.
pub(super) fn archive_image_members(
    session: &Session,
    cancel: &AtomicBool,
) -> Result<HashSet<String>> {
    let mut archive =
        zip::ZipArchive::new(File::open(session.directory.join("source")).map_err(issue)?)
            .map_err(issue)?;
    let mut members = HashSet::new();
    for i in 0..archive.len() {
        check_cancel(cancel).map_err(issue)?;
        let entry = archive.by_index_raw(i).map_err(issue)?;
        let raw = entry.name_raw();
        if !raw.starts_with(b"images/") || entry.is_dir() {
            continue;
        }
        if let Ok(name) = std::str::from_utf8(raw) {
            members.insert(name.to_owned());
        }
    }
    Ok(members)
}


fn publish(path: &Path, write: impl FnOnce(&mut File) -> Result<()>) -> Result<()> {
    struct TempFile(PathBuf);
    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    if path.is_file() {
        return Ok(());
    }
    let tmp = TempFile(path.with_extension(format!(
        "{}-{}.part",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )));
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp.0)
        .map_err(issue)?;
    write(&mut f)?;
    drop(f);
    if let Err(e) = crate::storage::rename_with_retry(&tmp.0, path)
        && !path.is_file()
    {
        return Err(issue(e));
    }
    Ok(())
}

#[inline]
fn hex_nibble(byte: u8) -> usize {
    match byte {
        b'0'..=b'9' => usize::from(byte - b'0'),
        b'a'..=b'f' => usize::from(byte - b'a' + 10),
        b'A'..=b'F' => usize::from(byte - b'A' + 10),
        _ => usize::from(byte) & 0x0f,
    }
}

#[inline]
fn writer_stripe(key: &str) -> usize {
    let bytes = key.as_bytes();
    let hi = bytes.first().copied().map_or(0, hex_nibble);
    let lo = bytes.get(1).copied().map_or(0, hex_nibble);
    ((hi << 1) | (lo & 1)) & 31
}
pub(super) fn project(
    archive: &Path,
    name: &str,
    length: u64,
    entry: &mut impl Read,
    thumbnail: bool,
) -> Result<Option<(String, [u32; 2])>> {
    let mut header = [0u8; 33];
    entry.read_exact(&mut header).map_err(issue)?;
    project_with_header(archive, name, length, &header, entry, thumbnail)
}
pub(super) fn project_with_header(
    archive: &Path,
    name: &str,
    length: u64,
    header: &[u8; 33],
    entry: &mut impl Read,
    thumbnail: bool,
) -> Result<Option<(String, [u32; 2])>> {
    let dir = archive
        .parent()
        .ok_or_else(|| issue("Missing source folder"))?;
    let owner = dir
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| s.len() <= 160 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .ok_or_else(|| issue("Invalid source image owner"))?;
    let assets = dir.join("bitmaps");
    fs::create_dir_all(&assets).map_err(issue)?;
    if &header[..8] != b"\x89PNG\r\n\x1a\n" || &header[12..16] != b"IHDR" {
        return Err(issue("Invalid Sketch PNG header"));
    }
    let w = u32::from_be_bytes(header[16..20].try_into().unwrap());
    let h = u32::from_be_bytes(header[20..24].try_into().unwrap());
    if w == 0 || h == 0 {
        return Err(issue("Empty Sketch bitmap"));
    }
    let key = format!("{}-{w}x{h}", digest(name.as_bytes()));
    let original = assets.join(format!("{key}.png"));
    let eligible = !thumbnail && (u64::from(w) * u64::from(h) > 8_388_608 || w.max(h) > 8192);
    let small = thumbnail.then(|| assets.join(format!("{key}.thumb")));
    let raw = (!thumbnail).then(|| assets.join(format!("{key}.rgba")));

    // Published bitmap artifacts are immutable (atomic `.part` rename). Avoid
    // acquiring a writer stripe lock on already-materialized cache hits, and
    // drop the stripe lock before reading/base64-encoding the published thumbnail.
    let needs_publish = !original.is_file()
        || small.as_ref().is_some_and(|p| !p.is_file())
        || (eligible && raw.as_ref().is_some_and(|p| !p.is_file()));
    let grid = if needs_publish {
        // Opening thumbnails and editable snapshots can request the same entry concurrently.
        static WRITERS: [Mutex<()>; 32] = [const { Mutex::new(()) }; 32];
        let _writer = WRITERS[writer_stripe(&key)].lock().map_err(issue)?;
        publish(&original, |f| {
            capacity::require_space(&assets, length)?;
            f.write_all(header).map_err(issue)?;
            if io::copy(entry, f)
                .map_err(issue)?
                .checked_add(header.len() as u64)
                != Some(length)
            {
                return Err(issue("Truncated Sketch source image"));
            }
            Ok(())
        })?;
        if let Some(small_path) = small.as_deref() {
            publish(small_path, |out| preview(&original, out))?;
            false
        } else if let Some(raw_path) = raw.as_deref() {
            eligible && (raw_path.is_file() || write_sampling_rows(&original, raw_path, w, h)?)
        } else {
            false
        }
    } else {
        eligible
    };

    let uri = if let Some(small_path) = small.as_deref() {
        let bytes = fs::read(small_path).map_err(issue)?;
        futureox_design_kernel::interop::image_data_uri_public(&bytes)
    } else {
        format!(
            "design-app://app/source-image/{owner}/{key}.png{}",
            if grid { "?samples=1" } else { "" }
        )
    };
    Ok(Some((uri, [w, h])))
}
fn preview(path: &Path, out: &mut File) -> Result<()> {
    let mut decoder = png::Decoder::new(BufReader::new(File::open(path).map_err(issue)?));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(issue)?;
    let i = reader.info();
    let (w, h) = (i.width, i.height);
    if i.interlaced || i.animation_control.is_some() {
        return Err(issue(
            "Opening thumbnail requires a noninterlaced still PNG",
        ));
    }
    // 384px keeps opening bitmap previews sharp at 150%/200% Windows HiDPI
    // while staying strictly within the bounded preview pixel budget.
    let side = 384u64;
    let max = u64::from(w.max(h)).max(side);
    let tw = (u64::from(w) * side / max).max(1) as usize;
    let th = (u64::from(h) * side / max).max(1) as usize;
    let (color, depth) = reader.output_color_type();
    let step = color.samples()
        * match depth {
            png::BitDepth::Eight => 1,
            png::BitDepth::Sixteen => 2,
            _ => return Err(issue("Unsupported thumbnail sample depth")),
        };
    let mut info = png::Info::with_size(tw as u32, th as u32);
    info.color_type = color;
    info.bit_depth = depth;
    info.srgb = i.srgb;
    info.icc_profile = i.icc_profile.clone();
    info.coding_independent_code_points = i.coding_independent_code_points;
    info.source_gamma = i.source_gamma;
    info.source_chromaticities = i.source_chromaticities;
    info.exif_metadata = i.exif_metadata.clone();
    let mut pixels = vec![0; tw * th * step];
    let mut dy = 0;
    for y in 0..u64::from(h) {
        let row = reader
            .next_row()
            .map_err(issue)?
            .ok_or_else(|| issue("Truncated thumbnail PNG"))?;
        if row.data().len() != w as usize * step {
            return Err(issue("Invalid thumbnail row"));
        }
        if dy < th && y == ((2 * dy + 1) as u64 * u64::from(h) / (2 * th) as u64) {
            for x in 0..tw {
                let src = (((2 * x + 1) as u64 * u64::from(w) / (2 * tw) as u64) as usize) * step;
                pixels[(dy * tw + x) * step..(dy * tw + x + 1) * step]
                    .copy_from_slice(&row.data()[src..src + step]);
            }
            dy += 1;
        }
    }
    reader.finish().map_err(issue)?;
    if dy != th {
        return Err(issue("Incomplete Sketch thumbnail"));
    }
    let mut writer = png::Encoder::with_info(out, info)
        .map_err(issue)?
        .write_header()
        .map_err(issue)?;
    writer.write_image_data(&pixels).map_err(issue)?;
    writer.finish().map_err(issue)
}

/// Native resolution, straight unassociated texels. Limit each working row,
/// not the length of a photograph. No profile/depth/orientation conversion is
/// inferred: other formats stay on the original managed decoder.
fn write_sampling_rows(original: &Path, raw: &Path, w: u32, h: u32) -> Result<bool> {
    if w > 262144 {
        return Ok(false);
    }
    let mut reader = png::Decoder::new(BufReader::new(File::open(original).map_err(issue)?))
        .read_info()
        .map_err(issue)?;
    let info = reader.info();
    if info.interlaced
        || info.animation_control.is_some()
        || info.bit_depth != png::BitDepth::Eight
        || info.icc_profile.is_some()
        || info
            .exif_metadata
            .as_deref()
            .map(futureox_design_kernel::interop::source_bitmap_upright)
            .transpose()
            .map_err(issue)?
            == Some(false)
        || info.coding_independent_code_points.is_some()
        || info.trns.is_some()
        || !matches!(info.color_type, png::ColorType::Rgb | png::ColorType::Rgba)
    {
        return Ok(false);
    }
    let rgb = info.color_type == png::ColorType::Rgb;
    capacity::require_space(raw.parent().unwrap(), u64::from(w) * u64::from(h) * 4)?;
    publish(raw, |f| {
        let mut writer = BufWriter::with_capacity(256 * 1024, f);
        let mut rgba = vec![255u8; w as usize * 4];
        for _ in 0..h {
            let row = reader
                .next_row()
                .map_err(issue)?
                .ok_or_else(|| issue("Truncated source bitmap"))?;
            if rgb {
                for (q, p) in rgba.chunks_exact_mut(4).zip(row.data().chunks_exact(3)) {
                    q[..3].copy_from_slice(p);
                }
                writer.write_all(&rgba).map_err(issue)?;
            } else {
                writer.write_all(row.data()).map_err(issue)?;
            }
        }
        reader.finish().map_err(issue)?;
        writer.flush().map_err(issue)
    })?;
    Ok(true)
}

#[cfg(test)]
mod stripe_tests {
    use super::*;

    #[test]
    fn writer_stripe_distributes_hex_keys_uniformly_across_all_32_stripes() {
        let mut counts = [0usize; 32];
        for hi in b"0123456789abcdef" {
            for lo in b"0123456789abcdef" {
                let key = format!("{}{}-100x100", *hi as char, *lo as char);
                counts[writer_stripe(&key)] += 1;
            }
        }
        // 16 * 16 = 256 two-hex-char prefixes map cleanly to 8 hits per stripe.
        assert!(
            counts.iter().all(|&c| c == 8),
            "expected uniform 8 hits per stripe, got {counts:?}"
        );
    }
}
