//! Read pixels only from the immutable bitmap directory granted by the
//! desktop host for this render. Layer data can name an asset, never a path.
use futureox_design_color::{blend::Pixel, color::ColorSettings};
use futureox_design_foundation::memory::{Allocation, Budget};
use serde::Deserialize;
use std::{
    cell::{Cell, RefCell},
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
};

/// Read exactly `buf.len()` bytes at `offset` without mutating the file cursor.
fn read_exact_at(file: &mut File, offset: u64, buf: &mut [u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileExt;
        file.read_exact_at(buf, offset)
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileExt;
        let mut done = 0usize;
        while done < buf.len() {
            let read = file.seek_read(&mut buf[done..], offset + done as u64)?;
            if read == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "failed to fill whole buffer",
                ));
            }
            done += read;
        }
        Ok(())
    }
    #[cfg(not(any(unix, windows)))]
    {
        use std::io::{Seek, SeekFrom};
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(buf)
    }
}

const PREFIX: &str = "design-app://app/source-image/";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Directory {
    owner: String,
    directory: PathBuf,
}
/// Bytes this access has actually allocated. `live_*` is what samplers hold
/// right now, including a read that has not finished. Peaks are the high
/// water of those sums. There is no image cache beside the sampler.
struct SampleTotals {
    row_reads: AtomicU64,
    bytes_read: AtomicU64,
    live_resident: AtomicUsize,
    peak_resident: AtomicUsize,
    live_in_flight: AtomicUsize,
    peak_in_flight: AtomicUsize,
    span_loads: AtomicU64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SampleAccounting {
    pub row_reads: u64,
    pub bytes_read: u64,
    pub live_resident: usize,
    pub peak_resident: usize,
    pub live_in_flight: usize,
    pub peak_in_flight: usize,
    pub span_loads: u64,
}
#[derive(Clone)]
pub struct Access {
    directory: Arc<Directory>,
    cpu_frame: bool,
    failed: Arc<AtomicBool>,
    totals: Arc<SampleTotals>,
}
impl Access {
    pub fn new(directory: Directory) -> Self {
        Self {
            directory: Arc::new(directory),
            cpu_frame: false,
            failed: Arc::new(AtomicBool::new(false)),
            totals: Arc::new(SampleTotals {
                row_reads: AtomicU64::new(0),
                bytes_read: AtomicU64::new(0),
                live_resident: AtomicUsize::new(0),
                peak_resident: AtomicUsize::new(0),
                live_in_flight: AtomicUsize::new(0),
                peak_in_flight: AtomicUsize::new(0),
                span_loads: AtomicU64::new(0),
            }),
        }
    }
    // Bound to the native operation, never read from a bitmap or document.
    pub fn for_cpu_frame(mut self) -> Self {
        self.cpu_frame = true;
        self
    }
    pub fn is_cpu_frame(&self) -> bool {
        self.cpu_frame
    }
    pub fn sample_accounting(&self) -> SampleAccounting {
        let totals = &self.totals;
        SampleAccounting {
            row_reads: totals.row_reads.load(Ordering::Relaxed),
            bytes_read: totals.bytes_read.load(Ordering::Relaxed),
            live_resident: totals.live_resident.load(Ordering::Relaxed),
            peak_resident: totals.peak_resident.load(Ordering::Relaxed),
            live_in_flight: totals.live_in_flight.load(Ordering::Relaxed),
            peak_in_flight: totals.peak_in_flight.load(Ordering::Relaxed),
            span_loads: totals.span_loads.load(Ordering::Relaxed),
        }
    }
    pub fn check(&self) -> Result<(), String> {
        if self.failed.load(Ordering::Acquire) {
            Err("Sketch source pixels could not be read".into())
        } else {
            Ok(())
        }
    }
    pub fn resolve(&self, uri: &str) -> Result<Asset, String> {
        let (filename, _, [width, height], rows) = bitmap_name(uri, &self.directory.owner)?;
        Ok(Asset {
            base: self.directory.directory.join(filename),
            width,
            height,
            rows,
            failed: self.failed.clone(),
            totals: self.totals.clone(),
        })
    }
}
fn bitmap_name<'a>(
    uri: &'a str,
    expected_owner: &str,
) -> Result<(&'a str, &'a str, [u32; 2], bool), String> {
    let (owner, filename) = uri
        .strip_prefix(PREFIX)
        .and_then(|v| v.split_once('/'))
        .ok_or("Invalid Sketch bitmap reference")?;
    if owner != expected_owner {
        return Err("Stale Sketch bitmap owner".into());
    }
    let (filename, rows) = filename
        .strip_suffix("?samples=1")
        .map_or((filename, false), |v| (v, true));
    let (hash, extent) = filename
        .strip_suffix(".png")
        .and_then(|v| v.split_once('-'))
        .ok_or("Invalid Sketch bitmap name")?;
    let (w, h) = extent
        .split_once('x')
        .ok_or("Invalid Sketch bitmap extent")?;
    if hash.len() != 64
        || !hash.bytes().all(|c| c.is_ascii_hexdigit())
        || ![w, h]
            .iter()
            .all(|s| s.len() <= 9 && !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("Invalid Sketch bitmap name".into());
    }
    let width: u32 = w.parse().map_err(|_| "Invalid Sketch bitmap width")?;
    let height: u32 = h.parse().map_err(|_| "Invalid Sketch bitmap height")?;
    if width == 0 || height == 0 {
        return Err("Empty Sketch bitmap".into());
    }
    Ok((filename, hash, [width, height], rows))
}

/// Inspect the URI of an already admitted source layer. The host still has
/// to resolve the archive member in its private working copy.
#[cfg(not(target_arch = "wasm32"))]
pub fn archive_key<'a>(uri: &'a str, owner: &str) -> Result<Option<(&'a str, [u32; 2])>, String> {
    if !is_source(uri) {
        return Ok(None);
    }
    let (_, key, extent, _) = bitmap_name(uri, owner)?;
    Ok(Some((key, extent)))
}

pub fn is_source(uri: &str) -> bool {
    uri.starts_with(PREFIX)
}
pub struct Asset {
    base: PathBuf,
    width: u32,
    height: u32,
    rows: bool,
    failed: Arc<AtomicBool>,
    totals: Arc<SampleTotals>,
}
impl Asset {
    pub fn size(&self) -> [u32; 2] {
        [self.width, self.height]
    }

    fn open(&self, path: &Path) -> Result<File, String> {
        if std::fs::symlink_metadata(path)
            .map_err(|e| e.to_string())?
            .file_type()
            .is_symlink()
        {
            return Err("Invalid source bitmap file".into());
        }
        let file = File::open(path).map_err(|e| e.to_string())?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() {
            return Err("Invalid source bitmap file".into());
        }
        Ok(file)
    }
    pub fn png(&self) -> Result<Vec<u8>, String> {
        let file = self.open(&self.base)?;
        let limit = 64 * 1024 * 1024;
        let length = file.metadata().map_err(|e| e.to_string())?.len();
        if length > limit {
            return Err("Encoded Sketch image exceeds the conversion window".into());
        }
        let mut bytes = Vec::with_capacity(length as usize);
        file.take(length + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 != length
            || bytes.len() < 24
            || &bytes[..8] != b"\x89PNG\r\n\x1a\n"
            || bytes[16..20] != self.width.to_be_bytes()
            || bytes[20..24] != self.height.to_be_bytes()
        {
            return Err("Sketch source image identity changed".into());
        }
        Ok(bytes)
    }
    pub fn raw(&self, settings: Option<ColorSettings>) -> Result<Option<Rows>, String> {
        if !self.rows {
            return Ok(None);
        }
        if self.width > 262144 {
            return Err("Sketch scanline exceeds the working set".into());
        }
        let file = self.open(&self.base.with_extension("rgba"))?;
        if file.metadata().map_err(|e| e.to_string())?.len()
            != u64::from(self.width) * u64::from(self.height) * 4
        {
            return Err("Incomplete Sketch sample file".into());
        }
        let rows = Rows {
            width: self.width,
            height: self.height,
            settings,
            failed: self.failed.clone(),
            totals: self.totals.clone(),
            local_resident: Cell::new(0),
            local_in_flight: Cell::new(0),
            cache: RefCell::new(Cache {
                file,
                lines: std::array::from_fn(|_| (None, vec![0; self.width as usize * 4])),
                span: None,
            }),
        };
        // The two scanlines are the sampler's own buffers, not an image cache.
        rows.set_resident(rows.line_bytes());
        Ok(Some(rows))
    }
}
/// One contiguous run of source rows owned by the sampler that asked for it.
/// Dropping the sampler drops the bytes. A later pose starts from the file.
struct Span {
    y0: u32,
    rows: u32,
    bytes: Vec<u8>,
    _allocation: Option<Allocation>,
}
struct Cache {
    file: File,
    lines: [(Option<u32>, Vec<u8>); 2],
    span: Option<Span>,
}
pub struct Rows {
    pub width: u32,
    pub height: u32,
    settings: Option<ColorSettings>,
    failed: Arc<AtomicBool>,
    totals: Arc<SampleTotals>,
    local_resident: Cell<usize>,
    local_in_flight: Cell<usize>,
    cache: RefCell<Cache>,
}
const ROTATION_SCRATCH_LIMIT: usize = 64 * 1024 * 1024;
fn charge(live: &AtomicUsize, peak: &AtomicUsize, local: &Cell<usize>, bytes: usize) {
    let old = local.get();
    local.set(bytes);
    let held = if bytes >= old {
        live.fetch_add(bytes - old, Ordering::AcqRel) + (bytes - old)
    } else {
        live.fetch_sub(old - bytes, Ordering::AcqRel) - (old - bytes)
    };
    peak.fetch_max(held, Ordering::Relaxed);
}
struct RawPixelLut {
    rgb: Box<[[f32; 256]; 256]>,
    alpha: [f32; 256],
}
fn raw_pixel_lut() -> &'static RawPixelLut {
    static LUT: std::sync::OnceLock<RawPixelLut> = std::sync::OnceLock::new();
    LUT.get_or_init(|| {
        let mut rgb = vec![[0_f32; 256]; 256].into_boxed_slice();
        let mut alpha = [0_f32; 256];
        for (a, (row, alpha_out)) in rgb.iter_mut().zip(alpha.iter_mut()).enumerate() {
            let af = a as f32 / 255.;
            *alpha_out = Pixel::rgba(0., 0., 0., af).rgba8_quantized().0[3];
            for (c, slot) in row.iter_mut().enumerate() {
                *slot = Pixel::rgba(c as f32 / 255., 0., 0., af).rgba8_quantized().0[0];
            }
        }
        let rgb: Box<[[f32; 256]; 256]> = rgb.into_vec().try_into().expect("exact LUT shape");
        RawPixelLut { rgb, alpha }
    })
}
fn pixel_from(settings: Option<ColorSettings>, p: &[u8]) -> Pixel {
    if let Some(settings) = settings {
        let [rgb, alpha] = crate::image_rows::srgb8_channels();
        let linear = [p[0], p[1], p[2]].map(|c| rgb[c as usize]);
        let [r, g, b] = if settings.uses_encoded_p3() {
            settings
                .linear_srgb_to_working(linear.map(f64::from))
                .map(|v| v as f32)
        } else {
            linear
        };
        Pixel::rgba(r, g, b, alpha[p[3] as usize])
    } else {
        let lut = raw_pixel_lut();
        let a = p[3] as usize;
        Pixel([
            lut.rgb[a][p[0] as usize],
            lut.rgb[a][p[1] as usize],
            lut.rgb[a][p[2] as usize],
            lut.alpha[a],
        ])
    }
}
impl Rows {
    fn line_bytes(&self) -> usize {
        2 * self.width as usize * 4
    }
    fn set_resident(&self, bytes: usize) {
        charge(
            &self.totals.live_resident,
            &self.totals.peak_resident,
            &self.local_resident,
            bytes,
        );
    }
    fn set_in_flight(&self, bytes: usize) {
        charge(
            &self.totals.live_in_flight,
            &self.totals.peak_in_flight,
            &self.local_in_flight,
            bytes,
        );
    }
    /// Read `[y0, y1)` once into this sampler. The previous window is released
    /// before the new allocation, so the peak is one window plus the two
    /// scanlines. `y0 == y1` releases the window.
    pub fn cover_rows_with_budget(&self, y0: u32, y1: u32, budget: &Budget) -> Result<(), String> {
        self.cover_rows(y0, y1, Some(budget))
    }
    pub fn cover_rows(&self, y0: u32, y1: u32, budget: Option<&Budget>) -> Result<(), String> {
        if y1 < y0 || y1 > self.height {
            return Err("Source row window is outside the image".into());
        }
        let line = self.line_bytes();
        if y0 == y1 {
            self.cache.borrow_mut().span = None;
            self.set_resident(line);
            return Ok(());
        }
        let count = (y1 - y0) as usize;
        let bytes = count
            .checked_mul(self.width as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or("Source row window overflows")?;
        if bytes > ROTATION_SCRATCH_LIMIT {
            return Err("Rotated source window exceeds the scratch budget".into());
        }
        {
            let mut cache = self.cache.borrow_mut();
            if let Some(span) = &cache.span {
                if span.y0 == y0 && span.rows == y1 - y0 {
                    return Ok(());
                }
            }
            cache.span = None;
        }
        self.set_resident(line);
        let allocation = match budget {
            Some(budget) => match budget.reserve(bytes, 1, false) {
                Ok(allocation) => Some(allocation),
                // Keep the original two-line sampler when the frame cannot
                // admit the optional bulk read.
                Err(_) => return Ok(()),
            },
            None => None,
        };
        let mut data = Vec::new();
        if data.try_reserve_exact(bytes).is_err() {
            return Ok(());
        }
        data.resize(bytes, 0);
        // The buffer exists before the read finishes. Count it in both places.
        self.set_resident(line + bytes);
        self.set_in_flight(bytes);
        let read = {
            let mut cache = self.cache.borrow_mut();
            let file = &mut cache.file;
            read_exact_at(
                file,
                u64::from(y0) * u64::from(self.width) * 4,
                &mut data,
            )
        };
        self.set_in_flight(0);
        if read.is_err() {
            self.set_resident(line);
            self.failed.store(true, Ordering::Release);
            return Err("Sketch source pixels could not be read".into());
        }
        self.totals
            .row_reads
            .fetch_add(u64::from(y1 - y0), Ordering::Relaxed);
        self.totals
            .bytes_read
            .fetch_add(bytes as u64, Ordering::Relaxed);
        self.totals.span_loads.fetch_add(1, Ordering::Relaxed);
        self.cache.borrow_mut().span = Some(Span {
            y0,
            rows: y1 - y0,
            bytes: data,
            _allocation: allocation,
        });
        Ok(())
    }
    pub fn at(&self, x: i32, y: i32) -> Pixel {
        if x < 0 || y < 0 || x as u32 >= self.width || y as u32 >= self.height {
            return Pixel::default();
        }
        let y = y as u32;
        {
            let cache = self.cache.borrow();
            if let Some(span) = &cache.span
                && y >= span.y0
                && y < span.y0 + span.rows
            {
                let index = ((y - span.y0) as usize * self.width as usize + x as usize) * 4;
                let p = [
                    span.bytes[index],
                    span.bytes[index + 1],
                    span.bytes[index + 2],
                    span.bytes[index + 3],
                ];
                return pixel_from(self.settings, &p);
            }
        }
        let mut cache = self.cache.borrow_mut();
        let Cache {
            file,
            lines,
            span: _,
        } = &mut *cache;
        let (number, line) = &mut lines[y as usize % 2];
        if *number != Some(y) {
            let line_bytes = line.len();
            charge(
                &self.totals.live_in_flight,
                &self.totals.peak_in_flight,
                &self.local_in_flight,
                line_bytes,
            );
            let read = read_exact_at(
                file,
                u64::from(y) * u64::from(self.width) * 4,
                line,
            );
            charge(
                &self.totals.live_in_flight,
                &self.totals.peak_in_flight,
                &self.local_in_flight,
                0,
            );
            if read.is_err() {
                self.failed.store(true, Ordering::Release);
                return Pixel::default();
            }
            *number = Some(y);
            self.totals.row_reads.fetch_add(1, Ordering::Relaxed);
            self.totals
                .bytes_read
                .fetch_add(line_bytes as u64, Ordering::Relaxed);
        }
        let p = &line[x as usize * 4..][..4];
        pixel_from(self.settings, p)
    }
}
impl Drop for Rows {
    fn drop(&mut self) {
        self.set_resident(0);
        self.set_in_flight(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_pixel_lut_matches_scalar_expression_for_all_alpha_and_channel_bytes() {
        for a in 0..=255u8 {
            for c in 0..=255u8 {
                let p = [c, 255 - c, c.rotate_left(1), a];
                let expected = Pixel::rgba(
                    p[0] as f32 / 255.,
                    p[1] as f32 / 255.,
                    p[2] as f32 / 255.,
                    p[3] as f32 / 255.,
                )
                .rgba8_quantized();
                let actual = pixel_from(None, &p);
                assert_eq!(
                    actual.0.map(f32::to_bits),
                    expected.0.map(f32::to_bits),
                    "a={a} c={c}"
                );
            }
        }
    }

    #[test]
    fn resolve_and_archive_key_reject_foreign_owners_and_invalid_names() {
        let dir = std::env::temp_dir().join(format!(
            "futureox-source-bitmap-resolve-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let directory: Directory = serde_json::from_value(serde_json::json!({
            "owner": "owner",
            "directory": dir,
        }))
        .unwrap();
        let access = Access::new(directory);
        let key = "ab".repeat(32);
        assert!(
            access
                .resolve(&format!(
                    "design-app://app/source-image/other/{key}-2x2.png"
                ))
                .is_err()
        );
        assert!(
            access
                .resolve(&format!(
                    "design-app://app/source-image/owner/{key}-bad.png"
                ))
                .is_err()
        );
        assert!(
            access
                .resolve(&format!(
                    "design-app://app/source-image/owner/{key}-0x2.png"
                ))
                .is_err()
        );
        assert!(access.resolve("https://example.com/a.png").is_err());
        assert_eq!(
            access
                .resolve(&format!(
                    "design-app://app/source-image/owner/{key}-2x2.png"
                ))
                .unwrap()
                .size(),
            [2, 2]
        );
        assert_eq!(
            archive_key(
                &format!("design-app://app/source-image/owner/{key}-2x2.png"),
                "owner"
            )
            .unwrap()
            .map(|(name, size)| (name.to_owned(), size)),
            Some((key.clone(), [2, 2]))
        );
        assert!(
            archive_key(
                &format!("design-app://app/source-image/owner/{key}-2x2.png"),
                "other"
            )
            .is_err()
        );
        assert_eq!(
            archive_key("data:image/png;base64,AA==", "owner").unwrap(),
            None
        );
        assert!(!is_source("data:image/png;base64,AA=="));
        assert!(is_source(&format!(
            "design-app://app/source-image/owner/{key}-2x2.png"
        )));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn raw_rows_charge_peak_and_release_live_storage() {
        let dir = std::env::temp_dir().join(format!(
            "futureox-source-bitmap-rows-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let key = "cd".repeat(32);
        let width = 4u32;
        let height = 3u32;
        let pixels: Vec<u8> = (0..width * height * 4)
            .map(|i| (i * 17 % 255) as u8)
            .collect();
        std::fs::write(dir.join(format!("{key}-{width}x{height}.rgba")), &pixels).unwrap();
        let directory: Directory = serde_json::from_value(serde_json::json!({
            "owner": "owner",
            "directory": dir,
        }))
        .unwrap();
        let access = Access::new(directory);
        let rows = access
            .resolve(&format!(
                "design-app://app/source-image/owner/{key}-{width}x{height}.png?samples=1"
            ))
            .unwrap()
            .raw(None)
            .unwrap();
        assert!(rows.is_some());
        let rows = rows.unwrap();
        rows.cover_rows_with_budget(0, height, &Budget::new(4096))
            .unwrap();
        let expected = pixel_from(None, &pixels[(2 * width as usize + 1) * 4..][..4]);
        assert_eq!(
            rows.at(1, 2).0.map(f32::to_bits),
            expected.0.map(f32::to_bits)
        );
        assert_eq!(
            access.sample_accounting().live_resident,
            rows.line_bytes() + (width * height * 4) as usize
        );
        drop(rows);
        assert_eq!(access.sample_accounting().live_resident, 0);
        assert_eq!(access.sample_accounting().live_in_flight, 0);
        assert!(access.sample_accounting().peak_resident > 0);
        let _ = std::fs::remove_dir_all(dir);
    }
}
