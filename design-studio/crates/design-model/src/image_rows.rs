//! Native-resolution PNG rows for GPU uploads without a complete float image.
//! Source dimensions/encoded length are not cache-capacity quotas. The upload
//! destination still checks the actual device's dimensions and residency.
use base64::Engine as _;

/// Canonical padded image payloads decode in one SIMD pass; unusual padding
/// or whitespace keeps the base64 crate's exact acceptance and error result.
fn decode_image_base64(payload: &str) -> Result<Vec<u8>, base64::DecodeError> {
    if !payload.is_empty()
        && let Some(bytes) =
            futureox_design_native_accel::canonical_base64_decode(payload.as_bytes())
    {
        return Ok(bytes);
    }
    base64::engine::general_purpose::STANDARD.decode(payload)
}
use futureox_design_color::{
    blend::Pixel,
    color::{ColorSettings, ColorSpace},
    image_color,
};
use std::io::Cursor;
use std::sync::{Arc, Mutex, OnceLock};

/// Memory of one completely validated PNG source, identified by its complete
/// decoded bytes (compared in full — never by address or digest). An entry is
/// recorded only after a read inflated every row and validated the trailing
/// chunks, so every stream that is rejected today keeps being rejected on every
/// later read; a later read of byte-identical source only inflates up to the
/// band's last row. One bounded entry; oversized or ICC-carrying sources are
/// never recorded and keep today's per-read validation unchanged.
struct ValidatedSource {
    bytes: Arc<Vec<u8>>,
    space: Option<ColorSpace>,
}
/// Ceiling for the single retained source. Larger images keep per-read validation.
const VALIDATED_SOURCE_BYTES_CAP: usize = 16 * 1024 * 1024;
fn validated_source() -> &'static Mutex<Option<Arc<ValidatedSource>>> {
    static SLOT: OnceLock<Mutex<Option<Arc<ValidatedSource>>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}
/// Reference-counted source bytes. The thin wrapper exists because `Cursor`
/// reads through `AsRef<[u8]>`, which `Arc<Vec<u8>>` alone does not provide.
#[derive(Clone)]
struct SharedBytes(Arc<Vec<u8>>);
impl AsRef<[u8]> for SharedBytes {
    fn as_ref(&self) -> &[u8] {
        self.0.as_slice()
    }
}

pub const ROW_PIXELS: usize = 262_144; // at most 4 MiB returned RGBA32F
pub struct Decoder {
    reader: png::Reader<Cursor<SharedBytes>>,
    settings: Option<ColorSettings>,
    space: Option<ColorSpace>,
    profile: Option<Vec<u8>>,
    width: u32,
    height: u32,
    row: u32,
    color: png::ColorType,
    depth: png::BitDepth,
    failed: bool,
    transform: Option<image_color::WorkingTransform>,
    bytes: SharedBytes,
    /// Byte-identical source completed a full read earlier, so
    /// `straight_srgb8_band` may stop at the band's last row instead of
    /// revalidating the trailing stream.
    certified: bool,
    /// Profile-free source within the retained-entry ceiling.
    recordable: bool,
    /// Measurement-only: rows the last band call inflated.
    rows_inflated: u32,
}
fn write_srgb8_row(dst: &mut [u8], src: &[u8], color: png::ColorType) -> Result<(), String> {
    match color {
        png::ColorType::Rgba => dst.copy_from_slice(src),
        png::ColorType::Rgb => {
            for (p, out) in src.chunks_exact(3).zip(dst.chunks_exact_mut(4)) {
                out[0] = p[0];
                out[1] = p[1];
                out[2] = p[2];
                out[3] = 255;
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for (p, out) in src.chunks_exact(2).zip(dst.chunks_exact_mut(4)) {
                out[0] = p[0];
                out[1] = p[0];
                out[2] = p[0];
                out[3] = p[1];
            }
        }
        png::ColorType::Grayscale => {
            for (&v, out) in src.iter().zip(dst.chunks_exact_mut(4)) {
                out[0] = v;
                out[1] = v;
                out[2] = v;
                out[3] = 255;
            }
        }
        _ => return Err("Unsupported PNG source channels".into()),
    }
    Ok(())
}

impl Decoder {
    /// `null` is an unmanaged document. Parsing it as `ColorSettings` is the
    /// tile failure `invalid type: null, expected struct ColorSettings`.
    pub fn from_settings_json(uri: &str, settings: &str) -> Result<Self, String> {
        let settings = serde_json::from_str(settings).map_err(|e| e.to_string())?;
        Self::new(uri, settings)
    }
    pub fn new(uri: &str, settings: Option<ColorSettings>) -> Result<Self, String> {
        if let Some(settings) = settings {
            settings.validate()?;
        }
        let data = uri
            .strip_prefix("data:image/png;base64,")
            .ok_or("Row decoding requires PNG")?;
        let decoded = decode_image_base64(data).map_err(|_| "Invalid image data")?;
        crate::raster_import::admit_declared_bytes(
            crate::raster_import::RasterKind::Png,
            &decoded,
        )?;
        // Identity is the complete decoded content: a recorded entry exists only
        // because an earlier complete read of these exact bytes validated the
        // whole stream, and its color space is a pure function of those bytes.
        let memo = validated_source()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .filter(|memo| memo.bytes.as_slice() == decoded.as_slice());
        let (bytes, memo) = match memo {
            Some(memo) => (SharedBytes(Arc::clone(&memo.bytes)), Some(memo)),
            None => (SharedBytes(Arc::new(decoded)), None),
        };
        // Recorded entries never carry an ICC profile and are unrotated (the
        // only kind that reaches a complete read), so a hit reproduces the same
        // metadata the identical bytes produced on the recording read.
        let (space, profile) = match &memo {
            Some(memo) => (memo.space, None),
            None => {
                let space = image_color::png_space(bytes.as_ref())?;
                // Metadata inspection does not allocate a full decoded surface.
                // A whole-image allocation allowance must not reject row streaming.
                let mut decoder = image::codecs::png::PngDecoder::with_limits(
                    Cursor::new(bytes.as_ref()),
                    image::Limits::no_limits(),
                )
                .map_err(|e| e.to_string())?;
                let profile = if space.is_none() {
                    image_color::icc(&mut decoder)?
                } else {
                    None
                };
                if image_color::orientation(&mut decoder)?
                    != image::metadata::Orientation::NoTransforms
                {
                    return Err("PNG row decoding requires unrotated source pixels".into());
                }
                (space, profile)
            }
        };
        let mut png = png::Decoder::new_with_limits(
            Cursor::new(bytes.clone()),
            png::Limits { bytes: usize::MAX },
        );
        // Match image::PngDecoder: palette/tRNS/low-bit gray expansion, no 16-bit stripping.
        png.set_transformations(png::Transformations::EXPAND);
        let reader = png.read_info().map_err(|e| e.to_string())?;
        let info = reader.info();
        let (width, height) = (info.width, info.height);
        if width == 0
            || height == 0
            || (width as usize)
                .checked_mul(4 * std::mem::size_of::<f32>())
                .is_none()
        {
            return Err("PNG row source dimensions are not addressable".into());
        }
        if info.interlaced || info.animation_control.is_some() {
            return Err("PNG row decoding requires a noninterlaced still image".into());
        }
        let (color, depth) = reader.output_color_type();
        if !matches!(depth, png::BitDepth::Eight | png::BitDepth::Sixteen)
            || color == png::ColorType::Indexed
        {
            return Err("PNG rows require expanded 8-bit or 16-bit channels".into());
        }
        if settings.is_none() && matches!(space, Some(ColorSpace::Pq | ColorSpace::Hlg)) {
            return Err(
                "HDR bitmap requires a color-managed document; source bytes retained".into(),
            );
        }
        if settings.is_none() && depth == png::BitDepth::Sixteen {
            return Err(
                "High-precision bitmap requires a color-managed document; source bytes retained"
                    .into(),
            );
        }
        // Oversized sources are never recorded, keeping the memo bounded.
        let recordable = profile.is_none() && bytes.0.len() <= VALIDATED_SOURCE_BYTES_CAP;
        Ok(Self {
            reader,
            settings,
            space,
            profile,
            width,
            height,
            row: 0,
            color,
            depth,
            failed: false,
            transform: None,
            bytes,
            certified: memo.is_some(),
            recordable,
            rows_inflated: 0,
        })
    }
    pub fn width(&self) -> u32 {
        self.width
    }
    pub fn height(&self) -> u32 {
        self.height
    }
    /// Measurement-only: rows the most recent `straight_srgb8_band` call
    /// inflated, so benchmarks can report the exact workload change instead of
    /// timings alone. Content-free and bounded to one number per decoder.
    pub fn rows_inflated_last_band(&self) -> u32 {
        self.rows_inflated
    }
    /// Original unassociated integer texels for the sRGB display sampler.
    /// Other profiles, orientations and channel depths keep the float decoder.
    pub fn straight_srgb8(&mut self) -> Result<Vec<u8>, String> {
        if self.failed || self.row != 0 {
            return Err("PNG row decoder already consumed".into());
        }
        if self.depth != png::BitDepth::Eight
            || self.profile.is_some()
            || self.space.is_some_and(|v| v != ColorSpace::Srgb)
            || self
                .settings
                .is_some_and(|s| s.document_space != ColorSpace::Srgb || s.uses_encoded_p3())
            || u64::from(self.width) * u64::from(self.height) > 16_777_216
        {
            return Ok(Vec::new());
        }
        self.failed = true;
        let total = self.width as usize * self.height as usize * 4;
        let mut pixels = Vec::new();
        pixels.try_reserve_exact(total).map_err(|e| e.to_string())?;
        pixels.resize(total, 0);
        let mut out_at = 0;
        while self.row < self.height {
            let row = self
                .reader
                .next_row()
                .map_err(|e| e.to_string())?
                .ok_or("Truncated PNG rows")?;
            if row.data().len() != self.width as usize * self.color.samples() {
                return Err("Unexpected PNG row width".into());
            }
            let row_out = self.width as usize * 4;
            write_srgb8_row(
                &mut pixels[out_at..out_at + row_out],
                row.data(),
                self.color,
            )?;
            out_at += row_out;
            self.row += 1;
        }
        self.certify()?;
        self.failed = false;
        Ok(pixels)
    }
    /// Extract a bounded horizontal band `[y, y + h)` of straight sRGB8 RGBA
    /// pixels while still validating the complete PNG stream, row filters, and
    /// trailing CRCs. Returns an empty buffer for color-managed non-sRGB, ICC,
    /// or 16-bit images so callers retain the full float decoder. The first
    /// read of a source validates every row; a byte-identical source that
    /// already completed a full read only inflates through the band.
    pub fn straight_srgb8_band(&mut self, y: u32, h: u32) -> Result<Vec<u8>, String> {
        if self.failed || self.row != 0 {
            return Err("PNG row decoder already consumed".into());
        }
        if h == 0
            || y.checked_add(h).is_none_or(|end| end > self.height)
            || u64::from(self.width) * u64::from(h) > 8_388_608
        {
            return Err("Invalid PNG row band".into());
        }
        if self.depth != png::BitDepth::Eight
            || self.profile.is_some()
            || self.space.is_some_and(|v| v != ColorSpace::Srgb)
            || self.settings.is_some_and(|s| {
                s.document_space != ColorSpace::Srgb
                    || s.uses_encoded_p3()
                    || !matches!(self.color, png::ColorType::Rgb | png::ColorType::Rgba)
            })
        {
            return Ok(Vec::new());
        }
        self.failed = true;
        self.rows_inflated = 0;
        let expected_row = self.width as usize * self.color.samples();
        let total = self.width as usize * h as usize * 4;
        let mut pixels = Vec::new();
        pixels.try_reserve_exact(total).map_err(|e| e.to_string())?;
        pixels.resize(total, 0);
        let row_out = self.width as usize * 4;
        let mut out_at = 0;
        let end = y + h;
        // A certified source was fully validated on an earlier read of these
        // exact bytes, so this read only inflates up to the band's last row.
        // Anything else still validates the complete stream and trailing
        // chunks below, exactly like the first read ever did.
        let last = if self.certified { end } else { self.height };
        while self.row < last {
            let row = self
                .reader
                .next_row()
                .map_err(|e| e.to_string())?
                .ok_or("Truncated PNG rows")?;
            if row.data().len() != expected_row {
                return Err("Unexpected PNG row width".into());
            }
            if self.row >= y && self.row < end {
                write_srgb8_row(
                    &mut pixels[out_at..out_at + row_out],
                    row.data(),
                    self.color,
                )?;
                out_at += row_out;
            }
            self.row += 1;
        }
        self.rows_inflated = self.row;
        if !self.certified {
            self.certify()?;
        }
        // The instance stays fully consumed after a band, exactly like the
        // complete-stream read, so every other method keeps its guard behavior.
        self.row = self.height;
        self.failed = false;
        Ok(pixels)
    }
    /// Complete a full read: remaining rows, trailing chunks, IEND and any
    /// trailing bytes are validated here exactly like before. Success records
    /// this exact source so later decoders of the same immutable bytes can
    /// stop at their band's last row; failed streams never record and every
    /// read of them keeps full validation.
    fn certify(&mut self) -> Result<(), String> {
        self.reader.finish().map_err(|e| e.to_string())?;
        // Only profile-free sources within the byte ceiling are recorded: a
        // hit then skips metadata inspection and trailing validation that the
        // identical bytes already passed. Bounded to one entry, dropped when
        // the next source lands.
        if self.recordable {
            let memo = Arc::new(ValidatedSource {
                bytes: Arc::clone(&self.bytes.0),
                space: self.space,
            });
            *validated_source().lock().unwrap_or_else(|e| e.into_inner()) = Some(memo);
        }
        Ok(())
    }
    pub fn next_rows(&mut self) -> Result<Vec<f32>, String> {
        if self.failed {
            return Err("PNG row decoder failed".into());
        }
        if self.row == self.height {
            return Ok(Vec::new());
        }
        let result = self.read_rows();
        if result.is_err() {
            self.failed = true;
        }
        result
    }
    fn read_rows(&mut self) -> Result<Vec<f32>, String> {
        let height = (ROW_PIXELS / self.width as usize)
            .max(1)
            .min((self.height - self.row) as usize) as u32;
        let sample_bytes = if self.depth == png::BitDepth::Sixteen {
            2
        } else {
            1
        };
        let stride = (self.width as usize)
            .checked_mul(self.color.samples())
            .and_then(|n| n.checked_mul(sample_bytes))
            .ok_or("PNG row byte overflow")?;
        let count = stride
            .checked_mul(height as usize)
            .ok_or("PNG strip byte overflow")?;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(count)
            .map_err(|e| format!("Cannot allocate PNG strip: {e}"))?;
        for _ in 0..height {
            let row = self
                .reader
                .next_row()
                .map_err(|e| e.to_string())?
                .ok_or("Truncated PNG rows")?;
            if row.data().len() != stride {
                return Err("Unexpected PNG row width".into());
            }
            bytes.extend_from_slice(row.data());
        }
        let pixels = self.convert(bytes, self.width, height)?;
        self.row += height;
        // A bad trailing chunk rejects the last strip; the uploader must destroy
        // its unpublished partial texture, never certify an incomplete asset.
        if self.row == self.height {
            self.certify()?;
        }
        Ok(pixels)
    }
    /// A crop consumes the same validated PNG stream. Only sampled texels
    /// undergo ICC conversion and premultiplication; row filters and CRCs
    /// are still checked through the final chunk.
    pub fn window(&mut self, x: u32, y: u32, w: u32, h: u32) -> Result<Vec<f32>, String> {
        if self.failed
            || self.row != 0
            || w == 0
            || h == 0
            || u64::from(w) * u64::from(h) > 2_097_152
            || x.checked_add(w).is_none_or(|v| v > self.width)
            || y.checked_add(h).is_none_or(|v| v > self.height)
        {
            return Err("Invalid PNG sample window".into());
        }
        self.failed = true;
        let step = self.color.samples()
            * if self.depth == png::BitDepth::Sixteen {
                2
            } else {
                1
            };
        let stride = self.width as usize * step;
        let left = x as usize * step;
        let right = (x + w) as usize * step;
        self.rows_inflated = 0;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact((right - left) * h as usize)
            .map_err(|e| e.to_string())?;
        let end = y + h;
        let last = if self.certified { end } else { self.height };
        while self.row < last {
            let row = self
                .reader
                .next_row()
                .map_err(|e| e.to_string())?
                .ok_or("Truncated PNG rows")?;
            if row.data().len() != stride {
                return Err("Unexpected PNG row width".into());
            }
            if self.row >= y && self.row < end {
                bytes.extend_from_slice(&row.data()[left..right])
            }
            self.row += 1;
        }
        self.rows_inflated = self.row;
        // The trailing chunks are validated here, and a completed crop also
        // certifies this exact source for later band reads. A certified source
        // already passed trailing validation for these exact bytes.
        if !self.certified {
            self.certify()?;
        }
        self.row = self.height;
        let pixels = self.convert(bytes, w, h)?;
        self.failed = false;
        Ok(pixels)
    }
    /// Extract an exact sparse `(xs, ys)` bilinear-tap grid from the validated
    /// PNG stream while converting only the sampled texels, skipping float
    /// conversion for unsampled pixels while still checking every row filter
    /// and trailing CRC.
    pub fn linear_grid(&mut self, xs: &[u32], ys: &[u32]) -> Result<Vec<f32>, String> {
        let (gw, gh) = (xs.len(), ys.len());
        if self.failed
            || self.row != 0
            || gw == 0
            || gh == 0
            || (gw as u64)
                .checked_mul(gh as u64)
                .is_none_or(|n| n > 2_097_152)
            || gw > u32::MAX as usize
            || gh > u32::MAX as usize
            || xs.iter().any(|&x| x >= self.width)
            || ys.iter().any(|&y| y >= self.height)
        {
            return Err("Invalid PNG sparse grid".into());
        }
        self.failed = true;
        let step = self.color.samples()
            * if self.depth == png::BitDepth::Sixteen {
                2
            } else {
                1
            };
        let stride = self.width as usize * step;
        let row_bytes = gw.checked_mul(step).ok_or("PNG sparse grid overflow")?;
        let total_bytes = row_bytes
            .checked_mul(gh)
            .ok_or("PNG sparse grid overflow")?;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(total_bytes)
            .map_err(|e| e.to_string())?;
        bytes.resize(total_bytes, 0);
        let mut y_targets: std::collections::HashMap<u32, Vec<usize>> =
            std::collections::HashMap::new();
        for (yi, &y) in ys.iter().enumerate() {
            y_targets.entry(y).or_default().push(yi);
        }
        self.rows_inflated = 0;
        let mut filled = 0usize;
        let last = if self.certified {
            ys.iter().copied().max().unwrap_or(0) + 1
        } else {
            self.height
        };
        while self.row < last {
            let row = self
                .reader
                .next_row()
                .map_err(|e| e.to_string())?
                .ok_or("Truncated PNG rows")?;
            let data = row.data();
            if data.len() != stride {
                return Err("Unexpected PNG row width".into());
            }
            if let Some(targets) = y_targets.get(&self.row) {
                for &yi in targets {
                    let dst_base = yi * row_bytes;
                    for (xi, &x) in xs.iter().enumerate() {
                        let src = x as usize * step;
                        let dst = dst_base + xi * step;
                        bytes[dst..dst + step].copy_from_slice(&data[src..src + step]);
                    }
                    filled += 1;
                }
            }
            self.row += 1;
        }
        self.rows_inflated = self.row;
        if !self.certified {
            self.reader.finish().map_err(|e| e.to_string())?;
        }
        if filled != gh {
            return Err("Incomplete PNG sparse grid".into());
        }
        self.row = self.height;
        let pixels = self.convert(bytes, gw as u32, gh as u32)?;
        self.failed = false;
        Ok(pixels)
    }
    fn convert(&mut self, bytes: Vec<u8>, width: u32, height: u32) -> Result<Vec<f32>, String> {
        // Same integer-to-float conversion, color transform and premultiplication
        // as the complete decoder. None of these operations crosses a row boundary.
        let decoded = if self.depth == png::BitDepth::Sixteen {
            // PNG scanline samples are big endian. Preserve all source bits;
            // DynamicImage performs exactly the full decoder's float conversion.
            let mut words = Vec::new();
            words
                .try_reserve_exact(bytes.len() / 2)
                .map_err(|e| e.to_string())?;
            words.extend(
                bytes
                    .chunks_exact(2)
                    .map(|b| u16::from_be_bytes([b[0], b[1]])),
            );
            let bad_buf = || "Decoded PNG row buffer length mismatch".to_string();
            match self.color {
                png::ColorType::Grayscale => image::DynamicImage::ImageLuma16(
                    image::ImageBuffer::from_raw(width, height, words).ok_or_else(bad_buf)?,
                ),
                png::ColorType::GrayscaleAlpha => image::DynamicImage::ImageLumaA16(
                    image::ImageBuffer::from_raw(width, height, words).ok_or_else(bad_buf)?,
                ),
                png::ColorType::Rgb => image::DynamicImage::ImageRgb16(
                    image::ImageBuffer::from_raw(width, height, words).ok_or_else(bad_buf)?,
                ),
                png::ColorType::Rgba => image::DynamicImage::ImageRgba16(
                    image::ImageBuffer::from_raw(width, height, words).ok_or_else(bad_buf)?,
                ),
                _ => return Err("Unsupported PNG row channels".into()),
            }
        } else {
            let bad_buf = || "Decoded PNG row buffer length mismatch".to_string();
            match self.color {
                png::ColorType::Grayscale => image::DynamicImage::ImageLuma8(
                    image::ImageBuffer::from_raw(width, height, bytes).ok_or_else(bad_buf)?,
                ),
                png::ColorType::GrayscaleAlpha => image::DynamicImage::ImageLumaA8(
                    image::ImageBuffer::from_raw(width, height, bytes).ok_or_else(bad_buf)?,
                ),
                png::ColorType::Rgb => image::DynamicImage::ImageRgb8(
                    image::ImageBuffer::from_raw(width, height, bytes).ok_or_else(bad_buf)?,
                ),
                png::ColorType::Rgba => image::DynamicImage::ImageRgba8(
                    image::ImageBuffer::from_raw(width, height, bytes).ok_or_else(bad_buf)?,
                ),
                _ => return Err("Unsupported PNG row channels".into()),
            }
        };
        if self.settings.is_none()
            && self.depth == png::BitDepth::Eight
            && self.profile.is_none()
            && self.transform.is_none()
            && matches!(self.space, None | Some(ColorSpace::Srgb))
        {
            let encoded = decoded.into_rgba8();
            let len = encoded.as_raw().len();
            let mut pixels = Vec::new();
            pixels.try_reserve_exact(len).map_err(|e| e.to_string())?;
            pixels.resize(len, 0.0);
            image_color::premultiplied_srgb8_f32_slice(encoded.as_raw(), &mut pixels);
            return Ok(pixels);
        }
        if self.managed_srgb8_lut_eligible() {
            // For a plain sRGB source, `to_working(..., Srgb)` decodes each
            // channel independently; reference white / peak luminance only
            // affect HDR source spaces, and `linear_srgb_to_working` is the
            // identity unless encoded-P3 compositing is enabled. The shared
            // table was built with the same u8→f32→f64 decode as the full
            // float path, so premultiplying its words is bit-exact here too.
            let encoded = decoded.into_rgba8();
            let source = encoded.as_raw();
            let [rgb, alpha] = srgb8_channels();
            let mut pixels = Vec::new();
            pixels
                .try_reserve_exact(source.len())
                .map_err(|e| e.to_string())?;
            pixels.resize(source.len(), 0.0);
            for (sample, out) in source.chunks_exact(4).zip(pixels.chunks_exact_mut(4)) {
                out.copy_from_slice(
                    &Pixel::rgba(
                        rgb[sample[0] as usize],
                        rgb[sample[1] as usize],
                        rgb[sample[2] as usize],
                        alpha[sample[3] as usize],
                    )
                    .0,
                );
            }
            return Ok(pixels);
        }
        let mut image = decoded.into_rgba32f();
        if let Some(settings) = self.settings {
            if self.transform.is_none() {
                self.transform = Some(image_color::WorkingTransform::new(
                    settings,
                    self.space,
                    self.profile.as_deref(),
                )?);
                // The compiled transform owns its tables; keep no second raw ICC
                // buffer for the remainder of this row decoder's lifetime.
                self.profile = None;
            }
            self.transform.as_mut().unwrap().apply(&mut image)?;
            for p in image.pixels_mut() {
                p.0 = Pixel::rgba(p[0], p[1], p[2], p[3]).0;
            }
        } else {
            // Same unmanaged boundary as paint::decode_bytes: tagged sources
            // encode back to sRGB, then every texel is quantized to RGBA8.
            if self.transform.is_some() || self.space.is_some() || self.profile.is_some() {
                if self.transform.is_none() {
                    self.transform = Some(image_color::WorkingTransform::new(
                        ColorSettings::default(),
                        self.space,
                        self.profile.as_deref(),
                    )?);
                    self.profile = None;
                }
                self.transform.as_mut().unwrap().apply(&mut image)?;
                image_color::SdrStorage::shared().encode_in_place(image.as_mut());
            } else {
                for p in image.pixels_mut() {
                    p.0 = Pixel::rgba(p[0], p[1], p[2], p[3]).rgba8_quantized().0;
                }
            }
        }
        Ok(image.into_raw())
    }
    /// True when this 8-bit strip can use the shared sRGB8 table: no ICC or
    /// other source profile, no already-prepared transform (which may belong
    /// to an ICC source after `profile` was cleared), a `None`/sRGB source
    /// space, RGB/RGBA channels, and settings that keep the plain per-channel
    /// working decode. Encoded-P3 compositing applies a cross-channel matrix
    /// and must keep the full `WorkingTransform` path.
    ///
    /// Grayscale and grayscale-alpha are also excluded: `image` expands those
    /// to RGBA32F through its CICP fallback, which scales by the reciprocal
    /// `1.0 / 255.0` and can differ by one f32 ulp from the divide-by-255
    /// conversion used for RGBA8 and by the shared table (verified by the
    /// all-256-level regression test below).
    fn managed_srgb8_lut_eligible(&self) -> bool {
        self.depth == png::BitDepth::Eight
            && self.profile.is_none()
            && self.transform.is_none()
            && matches!(self.space, None | Some(ColorSpace::Srgb))
            && matches!(self.color, png::ColorType::Rgb | png::ColorType::Rgba)
            && self
                .settings
                .is_some_and(|settings| !settings.uses_encoded_p3())
    }
}

/// Decode ordinary SDR JPEG through the same native codec as the full float
/// path. Profiled/oriented imagery retains its usual colour-managed decoder.
pub fn source_jpeg_srgb8(uri: &str) -> Result<Vec<u8>, String> {
    use image::ImageDecoder;
    let Some(data) = uri.strip_prefix("data:image/jpeg;base64,") else {
        return Ok(Vec::new());
    };
    if uri.len() > 12 * 1024 * 1024 {
        return Err("Image exceeds 12 MB encoded limit".into());
    }
    let bytes = decode_image_base64(data).map_err(|_| "Invalid image data")?;
    crate::raster_import::admit_declared_bytes(crate::raster_import::RasterKind::Jpeg, &bytes)?;
    let mut reader = image::ImageReader::with_format(Cursor::new(bytes), image::ImageFormat::Jpeg);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(320 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions();
    if u64::from(w) * u64::from(h) > 8_388_608
        || decoder.color_type() != image::ColorType::Rgb8
        || image_color::icc(&mut decoder)?.is_some()
        || image_color::orientation(&mut decoder)? != image::metadata::Orientation::NoTransforms
    {
        return Ok(Vec::new());
    }
    let image = image::DynamicImage::from_decoder(decoder)
        .map_err(|e| e.to_string())?
        .into_rgba8();
    let mut out = Vec::with_capacity(image.as_raw().len() + 8);
    out.extend_from_slice(&w.to_le_bytes());
    out.extend_from_slice(&h.to_le_bytes());
    out.extend_from_slice(image.as_raw());
    Ok(out)
}
/// Table words come from the same 8-bit conversion and working transform as a
/// full RGBA32F upload. The shader premultiplies each texel before bilinear filtering.
pub fn srgb8_channels() -> &'static [[f32; 256]; 2] {
    static CHANNELS: std::sync::OnceLock<[[f32; 256]; 2]> = std::sync::OnceLock::new();
    CHANNELS.get_or_init(|| {
        // Use image's own byte-to-float conversion before the same working
        // transfer as full decode, including its exact normalization order.
        let image = image::RgbaImage::from_fn(256, 1, |x, _| image::Rgba([x as u8; 4]));
        let image = image::DynamicImage::ImageRgba8(image).into_rgba32f();
        let mut table = [[0.; 256]; 2];
        let settings = ColorSettings::default();
        for (i, pixel) in image.pixels().enumerate() {
            table[0][i] = settings.to_working([f64::from(pixel[0]); 3], ColorSpace::Srgb)[0] as f32;
            table[1][i] = pixel[3];
        }
        table
    })
}
pub fn straight_srgb8_table() -> Result<Vec<u8>, String> {
    Ok(srgb8_channels()
        .iter()
        .flatten()
        .flat_map(|c| c.to_le_bytes())
        .collect())
}

/// Convert a sub-window `[x..x+w, y_rel..y_rel+h)` from a validated straight
/// sRGB8 RGBA band into the exact premultiplied linear/unmanaged float words
/// produced by `Decoder::window`.
pub fn srgb8_band_window(
    band: &[u8],
    band_width: u32,
    band_height: u32,
    x: u32,
    y_rel: u32,
    w: u32,
    h: u32,
    settings_json: &str,
) -> Result<Vec<f32>, String> {
    let settings: Option<ColorSettings> =
        serde_json::from_str(settings_json).map_err(|e| e.to_string())?;
    if let Some(s) = settings {
        s.validate()?;
        if s.document_space != ColorSpace::Srgb || s.uses_encoded_p3() {
            return Err("Band window conversion requires sRGB document settings".into());
        }
    }
    if band_width == 0
        || band_height == 0
        || w == 0
        || h == 0
        || u64::from(w) * u64::from(h) > 2_097_152
        || x.checked_add(w).is_none_or(|v| v > band_width)
        || y_rel.checked_add(h).is_none_or(|v| v > band_height)
    {
        return Err("Invalid PNG band sample window".into());
    }
    let expected_len = (band_width as usize)
        .checked_mul(band_height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or("PNG band size overflow")?;
    if band.len() != expected_len {
        return Err("Unexpected PNG band byte length".into());
    }
    let out_floats = (w as usize)
        .checked_mul(h as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or("PNG window size overflow")?;
    let stride = band_width as usize * 4;
    let left = x as usize * 4;
    let row_bytes = w as usize * 4;
    if settings.is_none() {
        let mut pixels = Vec::new();
        pixels
            .try_reserve_exact(out_floats)
            .map_err(|e| e.to_string())?;
        pixels.resize(out_floats, 0.0);
        for (row_idx, row) in (y_rel..y_rel + h).enumerate() {
            let start = row as usize * stride + left;
            let dst_start = row_idx * row_bytes;
            image_color::premultiplied_srgb8_f32_slice(
                &band[start..start + row_bytes],
                &mut pixels[dst_start..dst_start + row_bytes],
            );
        }
        return Ok(pixels);
    }
    let s = settings.unwrap();
    if !s.uses_encoded_p3() {
        // The validation above already required document_space == Srgb and
        // rejected encoded-P3 compositing. For every remaining setting
        // `to_working(..., Srgb)` is the same per-channel decode regardless
        // of reference white / peak luminance, so the shared table stays
        // exact for non-default settings as well.
        let [rgb, alpha] = srgb8_channels();
        let mut pixels = Vec::new();
        pixels
            .try_reserve_exact(out_floats)
            .map_err(|e| e.to_string())?;
        pixels.resize(out_floats, 0.0);
        let row_out = w as usize * 4;
        let mut out_at = 0;
        for row in y_rel..y_rel + h {
            let start = row as usize * stride + left;
            let slice = &band[start..start + row_bytes];
            let out_slice = &mut pixels[out_at..out_at + row_out];
            for (sample, out) in slice.chunks_exact(4).zip(out_slice.chunks_exact_mut(4)) {
                out.copy_from_slice(
                    &Pixel::rgba(
                        rgb[sample[0] as usize],
                        rgb[sample[1] as usize],
                        rgb[sample[2] as usize],
                        alpha[sample[3] as usize],
                    )
                    .0,
                );
            }
            out_at += row_out;
        }
        return Ok(pixels);
    }
    let mut raw = Vec::new();
    raw.try_reserve_exact(out_floats)
        .map_err(|e| e.to_string())?;
    for row in y_rel..y_rel + h {
        let start = row as usize * stride + left;
        raw.extend_from_slice(&band[start..start + row_bytes]);
    }
    let mut image = image::DynamicImage::ImageRgba8(
        image::ImageBuffer::from_raw(w, h, raw).ok_or("Invalid PNG band buffer")?,
    )
    .into_rgba32f();
    let mut transform = image_color::WorkingTransform::new(s, None, None)?;
    transform.apply(&mut image)?;
    for p in image.pixels_mut() {
        p.0 = Pixel::rgba(p[0], p[1], p[2], p[3]).0;
    }
    Ok(image.into_raw())
}

#[cfg(test)]
mod tests;
