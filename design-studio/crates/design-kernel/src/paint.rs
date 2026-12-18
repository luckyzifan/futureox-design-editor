use crate::{
    blend::{Pixel, Surface},
    math::{Point, Rect, Transform},
    scene::{Document, GradientSpread, Node, Paint},
};
use base64::Engine;
use image::ImageDecoder;
use std::{
    collections::{
        HashMap, HashSet,
        hash_map::{Entry as Slot, RandomState},
    },
    hash::{BuildHasher, Hash, Hasher},
    sync::Arc,
};

const UNMANAGED_IMAGE_PIXEL_LIMIT: u64 = 16_777_216;
const MANAGED_IMAGE_PIXEL_LIMIT: u64 = 8_388_608;
/// Slots in the address-keyed memo of asset hashes. The memo is copied with
/// every `Images` clone, so it stays small.
const HASH_MEMO_SLOTS: usize = 64;

#[derive(Clone, Default)]
pub struct Images {
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) source: Option<crate::source_bitmap_pixels::Access>,
    /// Decoded assets grouped by the strong hash of their URI. Every member
    /// is still compared as a whole URI, so a hash collision only lengthens
    /// the bucket it lands in.
    cache: HashMap<u64, Bucket>,
    /// Per-process hasher keys: a document cannot choose which assets share
    /// a bucket.
    keys: RandomState,
    /// Hashes remembered by address and length. A remembered hash only
    /// proposes a bucket and is verified against the whole URI before use.
    memo: HashMemo,
    pixels: usize,
    settings: Option<crate::color::ColorSettings>,
    /// The document explicitly declares encoded-sRGB compositing without a
    /// managed working space (Sketch colorSpace 1). High-precision bitmaps keep
    /// their source bytes and their decoded samples; only the unmanaged sampler
    /// quantizes at the established display byte boundary.
    encoded_srgb: bool,
    mips: bool,
    pub(crate) sketch_png_footprint: bool,
}
/// Decoded asset plus its lazily materialized mip chain: `chain[i]` is level
/// `i + 1`. The chain shares the admission budget with the base so residency
/// stays bounded, and generation is deterministic per decode. Clone shares
/// the decoded bytes through Arc — the seam parallel tile rasterisation uses
/// to hand every worker the same asset residency.
#[derive(Clone)]
struct CachedImage {
    base: Arc<Surface>,
    chain: Vec<Arc<Surface>>,
}
impl CachedImage {
    fn resident_pixels(&self) -> usize {
        self.base.rect.pixels() + self.chain.iter().map(|l| l.rect.pixels()).sum::<usize>()
    }
}
#[derive(Clone)]
struct Asset {
    uri: Arc<str>,
    image: CachedImage,
}
/// The assets whose URIs share one hash.
#[derive(Clone)]
enum Bucket {
    One(Asset),
    Many(Vec<Asset>),
}
impl Bucket {
    fn find_mut(&mut self, uri: &str) -> Option<&mut Asset> {
        match self {
            Bucket::One(asset) => (asset.uri.as_ref() == uri).then_some(asset),
            Bucket::Many(assets) => assets.iter_mut().find(|asset| asset.uri.as_ref() == uri),
        }
    }
    fn insert(&mut self, asset: Asset) {
        match self {
            Bucket::One(first) => {
                let first = first.clone();
                *self = Bucket::Many(vec![first, asset]);
            }
            Bucket::Many(assets) => assets.push(asset),
        }
    }
}
#[derive(Clone, Copy)]
struct HashMemo {
    slots: [MemoSlot; HASH_MEMO_SLOTS],
}
impl HashMemo {
    const EMPTY: Self = Self {
        slots: [MemoSlot::EMPTY; HASH_MEMO_SLOTS],
    };
    fn slot(uri: &str) -> usize {
        let address = uri.as_ptr() as usize;
        (address >> 4 ^ address >> 10 ^ uri.len().wrapping_mul(0x9E37_79B9)) & (HASH_MEMO_SLOTS - 1)
    }
}
impl Default for HashMemo {
    fn default() -> Self {
        Self::EMPTY
    }
}
#[derive(Clone, Copy)]
struct MemoSlot {
    address: usize,
    len: usize,
    hash: u64,
}
impl MemoSlot {
    const EMPTY: Self = Self {
        address: 0,
        len: 0,
        hash: 0,
    };
}
impl Images {
    /// Keep only assets still authored by the next accepted document. Include
    /// latent component overrides, shared styles and animation poses: resolving
    /// a different mode/frame must not force unchanged images to decode again.
    pub fn retain_document(&mut self, doc: &Document) {
        if self.cache.is_empty() {
            return;
        }
        fn paints<'a>(out: &mut HashSet<&'a str>, values: impl Iterator<Item = &'a Paint>) {
            for p in values {
                if p.kind == "image"
                    && let Some(uri) = &p.image
                {
                    out.insert(uri);
                }
            }
        }
        fn json_paints<'a>(
            out: &mut HashSet<&'a str>,
            value: &'a serde_json::Value,
            strokes: bool,
        ) {
            if let Some(items) = value.as_array() {
                for value in items {
                    let p = if strokes { &value["paint"] } else { value };
                    if p["kind"] == "image"
                        && let Some(uri) = p["image"].as_str()
                    {
                        out.insert(uri);
                    }
                }
            }
        }
        let mut referenced = HashSet::new();
        for n in doc.nodes.values() {
            paints(
                &mut referenced,
                n.fills.iter().chain(n.strokes.iter().map(|s| &s.paint)),
            );
            if let Some(instance) = &n.instance {
                for fields in instance.overrides.values() {
                    if let Some(value) = fields.get("fills") {
                        json_paints(&mut referenced, value, false);
                    }
                    if let Some(value) = fields.get("strokes") {
                        json_paints(&mut referenced, value, true);
                    }
                }
            }
        }
        if let Some(system) = &doc.design_system {
            for style in system.styles.values().filter(|s| s.kind == "paint") {
                json_paints(&mut referenced, &style.value, false);
            }
        }
        for clip in &doc.animations {
            for track in &clip.tracks {
                for key in &track.keyframes {
                    paints(
                        &mut referenced,
                        key.value
                            .fills
                            .iter()
                            .chain(key.value.strokes.iter().map(|s| &s.paint)),
                    );
                }
            }
        }
        let mut pixels = 0;
        self.retain_assets(|asset| {
            let keep = referenced.contains(asset.uri.as_ref());
            if keep {
                pixels += asset.image.resident_pixels();
            }
            keep
        });
        self.pixels = pixels;
    }
    /// Keeps the assets `keep` accepts; buckets emptied by it are dropped.
    fn retain_assets(&mut self, mut keep: impl FnMut(&mut Asset) -> bool) {
        self.cache.retain(|_, bucket| match bucket {
            Bucket::One(asset) => keep(asset),
            Bucket::Many(assets) => {
                assets.retain_mut(|asset| keep(asset));
                !assets.is_empty()
            }
        });
    }
    pub fn set_color_settings(&mut self, settings: Option<crate::color::ColorSettings>) {
        if self.settings != settings {
            self.clear();
            self.settings = settings;
        }
    }
    /// Admit high-precision source bitmaps whose document explicitly declares
    /// encoded-sRGB compositing. Decoding keeps the source bytes, authored
    /// dimensions and encoded sample precision; the unmanaged display sampler
    /// keeps its established byte-exact boundary.
    pub fn set_encoded_srgb(&mut self, encoded: bool) {
        if self.encoded_srgb != encoded {
            self.clear();
            self.encoded_srgb = encoded;
        }
    }
    pub(crate) fn encoded_srgb(&self) -> bool {
        self.encoded_srgb
    }
    /// Enable or disable mip-chain materialization. The chain is derived data
    /// from the same decode, so toggling keeps cached surfaces valid.
    pub fn set_mip_enabled(&mut self, mips: bool) {
        self.mips = mips;
    }
    pub fn mips_enabled(&self) -> bool {
        self.mips
    }
    /// Decoded pixels currently resident, base surfaces plus materialized
    /// mip levels. Mirrors the admission accounting.
    pub fn resident_pixels(&self) -> usize {
        self.pixels
    }
    pub fn image(&mut self, data: &str) -> Result<Arc<Surface>, String> {
        self.image_at(data, 0)
    }
    /// Surface for `level`, materializing the chain on demand. Levels beyond
    /// the geometric chain clamp to the last level; requesting a level above
    /// zero while mips are disabled is an explicit error, never a silent
    /// resolution mismatch with compiled coordinates.
    pub fn image_at(&mut self, data: &str, level: u32) -> Result<Arc<Surface>, String> {
        if level > 0 && !self.mips {
            return Err("Image mip levels are disabled".into());
        }
        self.image_at_selected_level(data, level)
    }
    /// Used by a renderer that already selected a level for this paint.
    /// A level does not change the authored image or the decoder's policy.
    pub fn image_at_selected_level(
        &mut self,
        data: &str,
        level: u32,
    ) -> Result<Arc<Surface>, String> {
        if level == 0 {
            return Ok(self.admitted(data)?.1.base.clone());
        }
        let (hash, cached) = self.admitted(data)?;
        let level = level
            .min(crate::image_mipmap::mip_levels([cached.base.rect.w, cached.base.rect.h]) - 1);
        while self
            .asset(hash, data)
            .expect("decoded above")
            .image
            .chain
            .len()
            < level as usize
        {
            let source = {
                let cached = &self.asset(hash, data).expect("decoded above").image;
                cached.chain.last().unwrap_or(&cached.base).clone()
            };
            let [w, h] = crate::image_mipmap::level_dimensions([source.rect.w, source.rect.h], 1);
            if admit_image_pixels(w, h, self.settings, self.pixels).is_err() {
                self.reclaim_unborrowed()?;
                admit_image_pixels(w, h, self.settings, self.pixels)?;
            }
            let down = if self.settings.is_some() {
                crate::image_mipmap::downsample_linear(&source)?
            } else {
                crate::image_mipmap::downsample_byte(&source)?
            };
            self.pixels += down.rect.pixels();
            self.asset(hash, data)
                .expect("decoded above")
                .image
                .chain
                .push(Arc::new(down));
        }
        let cached = &self.asset(hash, data).expect("decoded above").image;
        Ok(cached
            .chain
            .get(level as usize - 1)
            .map_or(cached.base.clone(), |l| l.clone()))
    }
    /// The bucket entry for `uri` under `hash`, compared as a whole URI.
    fn asset(&mut self, hash: u64, uri: &str) -> Option<&mut Asset> {
        self.cache.get_mut(&hash)?.find_mut(uri)
    }
    /// Strong hash of the whole URI.
    fn hash_of(&self, uri: &str) -> u64 {
        let mut hasher = self.keys.build_hasher();
        uri.hash(&mut hasher);
        hasher.finish()
    }
    /// `admitted` without hashing: the bytes at this address were hashed
    /// before and the bucket they index already holds them. Any difference
    /// falls through to the full hash, so a reused address is never served
    /// the previous asset.
    fn remembered(&self, uri: &str) -> Option<u64> {
        let slot = self.memo.slots[HashMemo::slot(uri)];
        if slot.address != uri.as_ptr() as usize || slot.len != uri.len() {
            return None;
        }
        self.position(slot.hash, uri).map(|_| slot.hash)
    }
    /// Where `uri` sits inside the bucket `hash` indexes, compared as a
    /// whole URI.
    fn position(&self, hash: u64, uri: &str) -> Option<usize> {
        match self.cache.get(&hash)? {
            Bucket::One(asset) => (asset.uri.as_ref() == uri).then_some(0),
            Bucket::Many(assets) => assets.iter().position(|asset| asset.uri.as_ref() == uri),
        }
    }
    fn bucket_image(&mut self, hash: u64, index: usize) -> &mut CachedImage {
        match self.cache.get_mut(&hash).expect("located above") {
            Bucket::One(asset) => &mut asset.image,
            Bucket::Many(assets) => &mut assets[index].image,
        }
    }
    fn admitted(&mut self, data: &str) -> Result<(u64, &mut CachedImage), String> {
        #[cfg(not(target_arch = "wasm32"))]
        let asset = if crate::source_bitmap_pixels::is_source(data) {
            Some(
                self.source
                    .as_ref()
                    .ok_or("Sketch source bitmap is not open")?
                    .resolve(data)?,
            )
        } else {
            None
        };
        if let Some(hash) = self.remembered(data) {
            let index = self.position(hash, data).expect("remembered above");
            return Ok((hash, self.bucket_image(hash, index)));
        }
        let hash = self.hash_of(data);
        self.memo.slots[HashMemo::slot(data)] = MemoSlot {
            address: data.as_ptr() as usize,
            len: data.len(),
            hash,
        };
        if let Some(index) = self.position(hash, data) {
            return Ok((hash, self.bucket_image(hash, index)));
        }
        let settings = self.settings;
        let encoded_srgb = self.encoded_srgb;
        let decode_owned = |resident| {
            #[cfg(not(target_arch = "wasm32"))]
            if let Some(asset) = &asset {
                return decode_bytes(asset.png()?, settings, encoded_srgb, resident);
            }
            decode(data, settings, encoded_srgb, resident)
        };
        let decoded = decode_owned(self.pixels);
        let (surface, count) = match decoded {
            Err(error) if self.pixels > 0 && error.starts_with("Decoded image budget exceeded") => {
                let before = self.pixels;
                // This is derived residency, not a total-document quota.
                // GPU uploads already own their copied bytes. Keep every
                // CPU/fork borrower pinned, including borrowed mip levels,
                // and reclaim only cache-owned surfaces before one retry.
                self.reclaim_unborrowed()?;
                if self.pixels == before {
                    return Err(error);
                }
                decode_owned(self.pixels)?
            }
            other => other?,
        };
        self.pixels += count;
        let entry = Asset {
            uri: Arc::from(data),
            image: CachedImage {
                base: Arc::new(surface),
                chain: Vec::new(),
            },
        };
        match self.cache.entry(hash) {
            Slot::Occupied(mut bucket) => bucket.get_mut().insert(entry),
            Slot::Vacant(vacant) => {
                vacant.insert(Bucket::One(entry));
            }
        };
        let index = self.position(hash, data).expect("just inserted");
        Ok((hash, self.bucket_image(hash, index)))
    }
    fn reclaim_unborrowed(&mut self) -> Result<(), String> {
        let mut released = 0;
        self.retain_assets(|asset| {
            let image = &mut asset.image;
            let borrowed = Arc::get_mut(&mut image.base).is_none()
                || image
                    .chain
                    .iter_mut()
                    .any(|level| Arc::get_mut(level).is_none());
            if !borrowed {
                released += image.resident_pixels();
            }
            borrowed
        });
        self.pixels = self
            .pixels
            .checked_sub(released)
            .ok_or("Decoded image cache accounting underflow")?;
        Ok(())
    }
    pub fn clear(&mut self) {
        self.cache.clear();
        self.memo = HashMemo::default();
        self.pixels = 0;
    }
}

/// Decode an asset to its resident surface, applying the same admission and
/// allocation limits the inline decode historically enforced. Returns the
/// surface and the pixel count to charge against the resident budget.
fn decode(
    data: &str,
    settings: Option<crate::color::ColorSettings>,
    encoded_srgb: bool,
    resident: usize,
) -> Result<(Surface, usize), String> {
    if data.len() > crate::scene::embedded_image_uri_limit(data) {
        return Err("Image exceeds 12 MB encoded limit".into());
    }
    let kind = crate::raster_import::declared_kind(data).ok_or("Unsupported image URI")?;
    let (_, b64) = data.split_once(',').ok_or("Invalid image URI")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|_| "Invalid image data")?;
    crate::raster_import::admit_declared_bytes(kind, &bytes)?;
    decode_bytes(bytes, settings, encoded_srgb, resident)
}
fn decode_bytes(
    bytes: Vec<u8>,
    settings: Option<crate::color::ColorSettings>,
    encoded_srgb: bool,
    resident: usize,
) -> Result<(Surface, usize), String> {
    let container = crate::raster_import::inspect_container(&bytes)?;
    if let Some(settings) = settings
        && let Some((surface, size)) =
            crate::mesh_gradient::decode_extended_hdr_png_chunk(&bytes, settings, |w, h| {
                admit_image_pixels(w, h, Some(settings), resident)
            })?
    {
        return Ok((surface, size));
    }
    if container.heic {
        let heic = crate::heic_decode::decode_ipcm(&bytes)?;
        admit_image_pixels(heic.width, heic.height, settings, resident)?;
        let rgba_img = image::RgbaImage::from_raw(heic.width, heic.height, heic.rgba)
            .ok_or("HEIC decoded dimensions mismatch")?;
        let decoded = image::DynamicImage::ImageRgba8(rgba_img);
        let profile = heic.icc;
        let space = None;
        if profile.is_none() && !settings.is_some_and(|s| s.uses_encoded_p3()) {
            let bytes = decoded.into_rgba8();
            let size = bytes.width() as usize * bytes.height() as usize;
            let mut surface = Surface::new(Rect::new(0, 0, bytes.width(), bytes.height()))?;
            if settings.is_some() {
                let [rgb, alpha] = crate::image_rows::srgb8_channels();
                for (out, p) in surface.pixels.iter_mut().zip(bytes.pixels()) {
                    *out = Pixel::rgba(
                        rgb[p[0] as usize],
                        rgb[p[1] as usize],
                        rgb[p[2] as usize],
                        alpha[p[3] as usize],
                    );
                }
            } else {
                for (out, p) in surface.pixels.iter_mut().zip(bytes.pixels()) {
                    *out = crate::image_color::premultiplied_srgb8(p.0);
                }
            }
            return Ok((surface, size));
        }
        let mut image = decoded.into_rgba32f();
        let sdr_storage = if let Some(settings) = settings {
            crate::image_color::to_working(&mut image, settings, space, profile.as_deref())?;
            None
        } else if profile.is_some() {
            crate::image_color::to_sdr_working(&mut image, space, profile.as_deref())?;
            Some(crate::image_color::SdrStorage::shared())
        } else {
            None
        };
        let size = image.width() as usize * image.height() as usize;
        if resident + size > UNMANAGED_IMAGE_PIXEL_LIMIT as usize {
            return Err("Decoded image budget exceeded".into());
        }
        let mut surface = Surface::new(Rect::new(0, 0, image.width(), image.height()))?;
        for (out, p) in surface.pixels.iter_mut().zip(image.pixels()) {
            *out = if let Some(storage) = sdr_storage {
                storage.pixel(p.0)
            } else {
                let pixel = Pixel::rgba(p[0], p[1], p[2], p[3]);
                if settings.is_none() {
                    pixel.rgba8_quantized()
                } else {
                    pixel
                }
            };
        }
        return Ok((surface, size));
    }
    let space = crate::image_color::png_space(&bytes)?;
    // Only the explicit encoded-sRGB exception may reach the unmanaged gate
    // below: an integer 16-bit SDR PNG (`scene::validate_embedded_image_bytes`
    // enforces the same format and precision boundary).
    let encoded_srgb_png = encoded_srgb
        && crate::raster_import::detected_kind(&bytes)
            == Some(crate::raster_import::RasterKind::Png)
        && matches!(space, None | Some(crate::color::ColorSpace::Srgb));
    if space.is_none()
        && let Some(image) = crate::image_color::decode_cmyk_icc_jpeg(
            &bytes,
            settings.unwrap_or_default(),
            8192,
            8192,
            320 * 1024 * 1024,
            |w, h| admit_image_pixels(w, h, settings, resident),
        )?
    {
        let size = image.width() as usize * image.height() as usize;
        if resident + size > UNMANAGED_IMAGE_PIXEL_LIMIT as usize {
            return Err("Decoded image budget exceeded".into());
        }
        let sdr_storage = settings
            .is_none()
            .then(crate::image_color::SdrStorage::shared);
        let mut surface = Surface::new(Rect::new(0, 0, image.width(), image.height()))?;
        for (out, p) in surface.pixels.iter_mut().zip(image.pixels()) {
            *out = if let Some(storage) = sdr_storage {
                storage.pixel(p.0)
            } else {
                Pixel::rgba(p[0], p[1], p[2], p[3])
            };
        }
        return Ok((surface, size));
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    // Decoder allocation is bounded independently of resident float pixels.
    // Oversized assets are rejected before decoding, never silently resized.
    limits.max_alloc = Some(320 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    let (width, height) = decoder.dimensions();
    admit_image_pixels(width, height, settings, resident)?;
    let color_type = decoder.color_type();
    if settings.is_none()
        && matches!(
            color_type,
            image::ColorType::L16
                | image::ColorType::La16
                | image::ColorType::Rgb16
                | image::ColorType::Rgba16
                | image::ColorType::Rgb32F
                | image::ColorType::Rgba32F
        )
        && !(encoded_srgb_png
            && matches!(
                color_type,
                image::ColorType::L16
                    | image::ColorType::La16
                    | image::ColorType::Rgb16
                    | image::ColorType::Rgba16
            ))
    {
        return Err(
            "High-precision bitmap requires a color-managed document; source bytes retained".into(),
        );
    }
    let profile = if space.is_none() {
        crate::image_color::icc(&mut decoder)?
    } else {
        None
    };
    let orientation = if let Some(orientation) = container.tiff_orientation {
        orientation
    } else {
        crate::image_color::orientation(&mut decoder)?
    };
    let mut decoded = image::DynamicImage::from_decoder(decoder)
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    decoded.apply_orientation(orientation);
    // Orientation can swap dimensions but cannot change the admitted count.
    // The native-resolution base and managed 16-bit/float precision survive;
    // mipmaps, when requested, remain separate derivatives of this base.
    // Preserve 16-bit/float input in managed documents. Untagged bitmap
    // samples are sRGB, independently of the document's vector palette.
    let byte_rgb = matches!(
        decoded.color(),
        image::ColorType::Rgb8 | image::ColorType::Rgba8
    );
    let unmanaged_byte_gray = settings.is_none()
        && matches!(
            decoded.color(),
            image::ColorType::L8 | image::ColorType::La8
        );
    if profile.is_none()
        && matches!(space, None | Some(crate::color::ColorSpace::Srgb))
        && !settings.is_some_and(|settings| settings.uses_encoded_p3())
        && (byte_rgb || unmanaged_byte_gray)
    {
        let bytes = decoded.into_rgba8();
        let size = bytes.width() as usize * bytes.height() as usize;
        let mut surface = Surface::new(Rect::new(0, 0, bytes.width(), bytes.height()))?;
        if settings.is_some() {
            let [rgb, alpha] = crate::image_rows::srgb8_channels();
            for (out, p) in surface.pixels.iter_mut().zip(bytes.pixels()) {
                *out = Pixel::rgba(
                    rgb[p[0] as usize],
                    rgb[p[1] as usize],
                    rgb[p[2] as usize],
                    alpha[p[3] as usize],
                );
            }
        } else {
            for (out, p) in surface.pixels.iter_mut().zip(bytes.pixels()) {
                *out = crate::image_color::premultiplied_srgb8(p.0);
            }
        }
        return Ok((surface, size));
    }
    let mut image = decoded.into_rgba32f();
    // An explicitly encoded-sRGB document keeps working-space samples in that
    // same encoded space. Untagged and sRGB-tagged sources can therefore retain
    // their full source precision; only the unmanaged surface sampler quantizes
    // at its established byte boundary.
    let keep_encoded_precision = encoded_srgb
        && settings.is_none()
        && profile.is_none()
        && matches!(space, None | Some(crate::color::ColorSpace::Srgb));
    let sdr_storage = if let Some(settings) = settings {
        crate::image_color::to_working(&mut image, settings, space, profile.as_deref())?;
        None
    } else if (space.is_some() || profile.is_some()) && !keep_encoded_precision {
        crate::image_color::to_sdr_working(&mut image, space, profile.as_deref())?;
        Some(crate::image_color::SdrStorage::shared())
    } else {
        None
    };
    let size = image.width() as usize * image.height() as usize;
    if resident + size > UNMANAGED_IMAGE_PIXEL_LIMIT as usize {
        return Err("Decoded image budget exceeded".into());
    }
    let mut surface = Surface::new(Rect::new(0, 0, image.width(), image.height()))?;
    for (out, p) in surface.pixels.iter_mut().zip(image.pixels()) {
        // SDR assets are premultiplied RGBA8 textures on both GPU APIs.
        // Keep the same decode boundary before filtering on the CPU.
        *out = if let Some(storage) = sdr_storage {
            storage.pixel(p.0)
        } else {
            let pixel = Pixel::rgba(p[0], p[1], p[2], p[3]);
            if settings.is_none() && !encoded_srgb {
                pixel.rgba8_quantized()
            } else {
                pixel
            }
        };
    }
    Ok((surface, size))
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TiffPageSummary {
    pub index: usize,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedTiffPage {
    pub index: usize,
    pub width: u32,
    pub height: u32,
    pub data: String,
}

fn decode_tiff_data_uri_bytes(data: &str) -> Result<Vec<u8>, String> {
    if data.len() > crate::capacity::document_byte_limit() {
        return Err("TIFF data exceeds the available document working set".into());
    }
    let b64 = data
        .strip_prefix("data:image/tiff;base64,")
        .or_else(|| data.strip_prefix("data:image/x-tiff;base64,"))
        .ok_or("Expected a TIFF data URI")?;
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|_| "Invalid TIFF base64 data".into())
}

/// Inspect classic TIFF page dimensions without decoding pixels.
pub fn inspect_tiff_data_uri(data: &str) -> Result<Vec<TiffPageSummary>, String> {
    let bytes = decode_tiff_data_uri_bytes(data)?;
    let pages = crate::raster_import::tiff_pages(&bytes)?;
    Ok(pages
        .into_iter()
        .map(|page| TiffPageSummary {
            index: page.index,
            width: page.width,
            height: page.height,
        })
        .collect())
}

/// Decode one selected page from a classic (single- or multi-page) TIFF and
/// encode it losslessly as a self-contained PNG data URI preserving orientation,
/// channel depth, and ICC color profile.
pub fn extract_tiff_page_data_uri(
    data: &str,
    page_index: usize,
    settings: Option<crate::color::ColorSettings>,
) -> Result<ExtractedTiffPage, String> {
    let bytes = decode_tiff_data_uri_bytes(data)?;
    let (single_page, header) =
        crate::raster_import::extract_tiff_single_page_bytes(&bytes, page_index)?;
    let mut reader = image::ImageReader::with_format(
        std::io::Cursor::new(single_page),
        image::ImageFormat::Tiff,
    );
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(320 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|e| format!("TIFF decode failed: {e}"))?;
    let (raw_w, raw_h) = decoder.dimensions();
    admit_image_pixels(raw_w, raw_h, settings, 0)?;
    let high_precision = matches!(
        decoder.color_type(),
        image::ColorType::L16
            | image::ColorType::La16
            | image::ColorType::Rgb16
            | image::ColorType::Rgba16
            | image::ColorType::Rgb32F
            | image::ColorType::Rgba32F
    );
    if settings.is_none() && high_precision {
        return Err(
            "High-precision bitmap requires a color-managed document; source bytes retained".into(),
        );
    }
    let profile = crate::image_color::icc(&mut decoder)?;
    let mut decoded = image::DynamicImage::from_decoder(decoder)
        .map_err(|e| format!("TIFF decode failed: {e}"))?;
    decoded.apply_orientation(header.orientation);
    let width = decoded.width();
    let height = decoded.height();
    let mut png_bytes = Vec::new();
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgba;
    if high_precision {
        info.bit_depth = png::BitDepth::Sixteen;
    } else {
        info.bit_depth = png::BitDepth::Eight;
    }
    if let Some(icc) = profile {
        info.icc_profile = Some(std::borrow::Cow::Owned(icc));
    } else if !high_precision {
        info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
    }
    let encoder = png::Encoder::with_info(&mut png_bytes, info)
        .map_err(|e| format!("PNG encode failed: {e}"))?;
    let mut writer = encoder
        .write_header()
        .map_err(|e| format!("PNG encode failed: {e}"))?;
    if high_precision {
        let rgba16 = decoded.into_rgba16();
        let mut raw = Vec::with_capacity(rgba16.as_raw().len() * 2);
        for sample in rgba16.as_raw() {
            raw.extend_from_slice(&sample.to_be_bytes());
        }
        writer
            .write_image_data(&raw)
            .map_err(|e| format!("PNG encode failed: {e}"))?;
    } else {
        let rgba8 = decoded.into_rgba8();
        writer
            .write_image_data(rgba8.as_raw())
            .map_err(|e| format!("PNG encode failed: {e}"))?;
    }
    drop(writer);
    let encoded_uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    );
    if encoded_uri.len() > crate::scene::embedded_image_uri_limit(&encoded_uri) {
        return Err("Extracted TIFF page exceeds 12 MB encoded limit".into());
    }
    Ok(ExtractedTiffPage {
        index: page_index,
        width,
        height,
        data: encoded_uri,
    })
}

fn admit_image_pixels(
    width: u32,
    height: u32,
    settings: Option<crate::color::ColorSettings>,
    resident: usize,
) -> Result<(), String> {
    let allowance = if settings.is_some() {
        MANAGED_IMAGE_PIXEL_LIMIT
    } else {
        UNMANAGED_IMAGE_PIXEL_LIMIT
    };
    let pixels = u64::from(width) * u64::from(height);
    if pixels > allowance.saturating_sub(resident as u64) {
        return Err(format!(
            "Decoded image budget exceeded: {width}x{height} source pixels cannot fit without loss; automatic downsampling is disabled"
        ));
    }
    Ok(())
}
std::thread_local! {
    static ACTIVE_PAINT_PROJECTION: std::cell::Cell<Option<crate::spatial::PaintProjection>> = const { std::cell::Cell::new(None) };
}

#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
pub(crate) struct PaintProjectionScope;

impl Drop for PaintProjectionScope {
    fn drop(&mut self) {
        ACTIVE_PAINT_PROJECTION.with(|slot| slot.set(None));
    }
}

/// Install a homography for coordinate compilers reached through the sampling
/// JSON entry points. Flat paints never set it, so their grids stay on the
/// existing affine constructors.
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
pub(crate) fn parse_sampling_paint(
    json: &str,
) -> Result<(crate::scene::Paint, PaintProjectionScope), String> {
    let mut value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let projection = match value
        .as_object_mut()
        .and_then(|object| object.remove("paintProjection"))
    {
        Some(raw) if !raw.is_null() => {
            Some(serde_json::from_value(raw).map_err(|e| e.to_string())?)
        }
        _ => None,
    };
    let paint = serde_json::from_value(value).map_err(|e| e.to_string())?;
    ACTIVE_PAINT_PROJECTION.with(|slot| slot.set(projection));
    Ok((paint, PaintProjectionScope))
}

fn active_paint_projection() -> Option<crate::spatial::PaintProjection> {
    ACTIVE_PAINT_PROJECTION.with(|slot| slot.get())
}

/// Canonicalize a sample coordinate near a contain boundary. Composing an
/// inverse crop transform can land one or two ulps outside the authored Fit
/// image edge; those values are the exact boundary up to rounding, not a
/// visible contain margin. Interior coordinates are returned unchanged.
#[inline]
fn snap_contain_boundary(q: f64, extent: f64, lower: f64) -> f64 {
    let upper = lower + extent;
    let tolerance = 64. * f64::EPSILON * extent.abs().max(1.);
    if (q - lower).abs() <= tolerance {
        lower
    } else if (q - upper).abs() <= tolerance {
        upper
    } else {
        q
    }
}

#[inline]
fn contain_coordinate_inside(q: f64, extent: f64, lower: f64) -> bool {
    let q = snap_contain_boundary(q, extent, lower);
    q >= lower && q < lower + extent
}

#[inline]
fn contain_coordinate_outside(q: f64, extent: f64, lower: f64) -> bool {
    if q.is_nan() {
        false
    } else {
        !contain_coordinate_inside(q, extent, lower)
    }
}

struct ImageCoordinates {
    inverse: Transform,
    projection: Option<crate::spatial::PaintProjection>,
    paint_inverse: Option<Transform>,
    linear_placement: Option<(f64, [f64; 2])>,
    size: [f64; 2],
    image: [f64; 2],
    fit: String,
    /// Active pattern tiling: replaces the fit placement with
    /// the repeating UV chain. `None` covers absent and `mode: none`.
    pattern: Option<crate::pattern_fill::PatternTile>,
    sketch_integer_magnification: bool,
    sketch_motion_phase: Option<(u8, f64, f64)>,
}
impl ImageCoordinates {
    fn place_linear_image(
        paint_inverse: Option<Transform>,
        fit: &str,
        size: [f64; 2],
        image: [f64; 2],
    ) -> Option<(f64, [f64; 2])> {
        if paint_inverse.is_some() || fit == "stretch" {
            return None;
        }
        let ratios = [size[0] / image[0], size[1] / image[1]];
        let ratio = if fit == "contain" {
            ratios[0].min(ratios[1])
        } else {
            ratios[0].max(ratios[1])
        };
        Some((
            ratio,
            [
                (size[0] - image[0] * ratio) / 2.,
                (size[1] - image[1] * ratio) / 2.,
            ],
        ))
    }

    fn new(
        paint: &Paint,
        size: [f64; 2],
        matrix: Transform,
        bounds: Rect,
        image: [u32; 2],
    ) -> Result<Self, String> {
        let inverse = matrix.inverse_composed(bounds)?;
        let paint_inverse = paint.transform.map(|m| m.inverse()).transpose()?;
        let image = image.map(f64::from);
        Ok(Self {
            inverse,
            projection: active_paint_projection(),
            paint_inverse,
            linear_placement: Self::place_linear_image(paint_inverse, &paint.fit, size, image),
            size,
            image,
            fit: paint.fit.clone(),
            pattern: paint.tile.clone().filter(|t| t.is_active()),
            sketch_integer_magnification: false,
            sketch_motion_phase: None,
        })
    }

    fn with_projection(mut self, projection: Option<crate::spatial::PaintProjection>) -> Self {
        self.projection = projection;
        self
    }

    #[inline]
    fn contain_outside(&self, q: f64, extent: f64, lower: f64) -> bool {
        if self.paint_inverse.is_some() {
            contain_coordinate_outside(q, extent, lower)
        } else {
            q < lower || q >= lower + extent
        }
    }

    #[inline]
    fn contain_region(&self, q: f64, extent: f64) -> i8 {
        if self.paint_inverse.is_some() {
            let snapped = snap_contain_boundary(q, extent, 0.);
            if snapped < 0. {
                -1
            } else if snapped >= extent {
                1
            } else {
                0
            }
        } else if q < 0. {
            -1
        } else if q >= extent {
            1
        } else {
            0
        }
    }

    fn local(&self, device: Point) -> Point {
        let point = self.inverse.point(device);
        self.projection
            .map_or(point, |projection| projection.point(point))
    }

    fn with_sketch_magnification(mut self, matrix: Transform, imported: bool) -> Self {
        if !imported
            || self.projection.is_some()
            || self.pattern.is_some()
            || self.paint_inverse.is_some()
        {
            return self;
        }
        let [a, b, c, d, x, y] = matrix.0;
        if b != 0. || c != 0. {
            return self;
        }
        let (scale, inset) = self.linear_placement.map_or_else(
            || {
                (
                    [self.size[0] / self.image[0], self.size[1] / self.image[1]],
                    [0.; 2],
                )
            },
            |(ratio, inset)| ([ratio; 2], inset),
        );
        let aligned_integer = |value: f64| (value - value.round()).abs() <= 1e-9;
        // At integral magnification Sketch copies each texel into a device
        // rectangle. Fractional placements and rotated/pattern paints keep
        // their existing sampling.
        self.sketch_integer_magnification = [
            (a * scale[0], (a * inset[0]) + x),
            (d * scale[1], (d * inset[1]) + y),
        ]
        .into_iter()
        .all(|(stride, origin)| {
            stride.abs().round() >= 2. && aligned_integer(stride) && aligned_integer(origin)
        });
        self
    }

    fn with_sketch_motion_phase(mut self, matrix: Transform, axis: Option<u8>) -> Self {
        let Some(axis @ 0..=1) = axis else {
            return self;
        };
        let [a, b, c, d, x, y] = matrix.0;
        if b != 0.
            || c != 0.
            || self.fit != "stretch"
            || self.projection.is_some()
            || self.pattern.is_some()
            || self.paint_inverse.is_some()
            || self.size != self.image
            || a <= 0.
            || d <= 0.
        {
            return self;
        }
        let index = usize::from(axis);
        let stride = [a, d][index] * self.size[index] / self.image[index];
        if stride < 1. || (stride - stride.round()).abs() > 1e-9 {
            return self;
        }
        let origin = [x, y][index];
        let phase = origin - origin.floor();
        // Measured with a transparent stripe at nine subpixel positions.
        // Resolve the two half-pixel coverage ramps before looking up the
        // replicated device texels, on the axis perpendicular to motion.
        let shift = 0.5 * ((2. * phase - 0.25).clamp(0., 1.) + (2. * phase - 0.75).clamp(0., 1.));
        self.sketch_motion_phase = Some((axis, origin.floor() + shift, stride.round()));
        self
    }

    fn motion_coordinate(&self, axis: usize, device: Point, original: f64) -> f64 {
        let Some((corrected, origin, stride)) = self.sketch_motion_phase else {
            return original;
        };
        if axis != usize::from(corrected) {
            return original;
        }
        let p = (if axis == 0 { device.x } else { device.y }) - origin - 0.5;
        let cell = p.floor();
        let lo = ((cell + 0.5) / stride).floor();
        let hi = ((cell + 1.5) / stride).floor();
        lo + 0.5 + (hi - lo) * (p - cell)
    }

    fn sketch_small_residual_shrink(&self) -> bool {
        let ratio = self.linear_placement.map_or(
            [self.size[0] / self.image[0], self.size[1] / self.image[1]],
            |(ratio, _)| [ratio; 2],
        );
        let strides = [
            self.inverse.0[0].abs() / ratio[0],
            self.inverse.0[3].abs() / ratio[1],
        ];
        // Beyond this band the existing pixel-footprint sampler handles the
        // larger residual shrink. Keep its behavior and the deeper mip levels.
        strides
            .into_iter()
            .all(|stride| (1. ..1.5).contains(&stride))
    }

    #[inline]
    fn linear_texel_center(&self, coordinate: f64, axis: usize) -> f64 {
        let p = coordinate.clamp(0.5, self.image[axis] - 0.5);
        if self.sketch_integer_magnification {
            p.floor() + 0.5
        } else {
            p
        }
    }
    /// Pattern-fill phase for a device point, as texture UV in
    /// [0,1)². `Paint.transform` composes before the chain — the paired
    /// vertex shader feeds `_coord2 = paintTransform·position2`
    /// into the tiling math, so the transform scales/rotates the whole
    /// pattern rather than the single placement.
    fn pattern_uv(&self, device: Point) -> Point {
        let p = self.local(device);
        let q = self.paint_inverse.map_or(p, |m| {
            let uv = m.point(Point::new(p.x / self.size[0], p.y / self.size[1]));
            Point::new(uv.x * self.size[0], uv.y * self.size[1])
        });
        let pattern = self.pattern.as_ref().expect("caller checks pattern");
        crate::pattern_fill::tile_sample_in_fill(pattern, q, pattern.resolve(self.image), self.size)
            .unwrap_or(Point::new(f64::NAN, f64::NAN))
    }
    // The byte paint path works relative to the first texel centre before
    // division, then rounds the complete clamped index exactly once to f32.
    // Keep this order shared with GPU metadata; reassociation changes half bytes.
    fn byte_point(&self, device: Point) -> Point {
        let p = self.local(device);
        if self.pattern.is_some() {
            // Pattern phase follows the transform branch's first-texel-centre
            // convention (q = uv·extent − 0.5); the contain margin never
            // applies because fract(g) stays inside [0,1) by construction.
            let uv = self.pattern_uv(device);
            let (iw, ih) = (self.image[0], self.image[1]);
            return Point::new(uv.x * iw - 0.5, uv.y * ih - 0.5);
        }
        let (iw, ih) = (self.image[0], self.image[1]);
        // Work relative to the first texel center before division. Dividing a
        // coordinate and then subtracting 0.5 loses the fractional bits that
        // decide half-byte interpolation, especially at contain/cover edges.
        let mut q = Point::new(
            (p.x * iw - self.size[0] * 0.5) / self.size[0],
            (p.y * ih - self.size[1] * 0.5) / self.size[1],
        );
        if let Some(transform) = self.paint_inverse {
            let uv = transform.point(Point::new(p.x / self.size[0], p.y / self.size[1]));
            q = Point::new(uv.x * iw - 0.5, uv.y * ih - 0.5);
        } else if self.fit != "stretch" {
            let ratio = if self.fit == "contain" {
                (self.size[0] / iw).min(self.size[1] / ih)
            } else {
                (self.size[0] / iw).max(self.size[1] / ih)
            };
            q = Point::new(
                (p.x - (self.size[0] - (iw - 1.) * ratio) * 0.5) / ratio,
                (p.y - (self.size[1] - (ih - 1.) * ratio) * 0.5) / ratio,
            );
        }
        q
    }
    fn independent_byte_axis(&self, point: Point, axis: usize) -> Option<(f32, f32)> {
        // Pattern tiling is not per-axis separable — the stagger shift
        // couples x to y — and the fract wrap defeats the affine stride
        // certification. Returning None routes the compact field to the
        // dense grid, which is the exact oracle for this mapping.
        if self.pattern.is_some() || self.projection.is_some() {
            return None;
        }
        let coordinate = if axis == 0 { point.x } else { point.y };
        let diagonal = if axis == 0 { 0 } else { 3 };
        let primary = self.inverse.0[diagonal] * coordinate;
        // Adding the other axis's signed zero to a finite nonzero product
        // preserves every binary64 bit. Uncertain signed-zero/overflow cases
        // retain the original dense representation.
        if !primary.is_finite() || primary == 0. {
            return None;
        }
        if let Some(paint) = self.paint_inverse {
            let local = self.inverse.point(point);
            let uv = if axis == 0 {
                local.x / self.size[0]
            } else {
                local.y / self.size[1]
            };
            let product = paint.0[diagonal] * uv;
            if !product.is_finite() || product == 0. {
                return None;
            }
        }
        let raw = self.byte_point(point);
        let q = if axis == 0 { raw.x } else { raw.y };
        let extent = self.image[axis];
        let value = q.clamp(0., extent - 1.) as f32;
        if !value.is_finite() {
            return None;
        }
        let valid = self.fit != "contain" || !self.contain_outside(q, extent, -0.5);
        Some((value, f32::from(valid)))
    }
    // For a fixed column (row), an affine inverse followed by cover, contain
    // or stretch is monotone in the other coordinate. Each f64 operation,
    // clamping and the final f32 conversion preserve that ordering. A rotation
    // such as sin(2π) can therefore be *provably* invisible to the byte shader
    // without rounding a matrix coefficient or choosing an epsilon. Compare
    // the actual endpoints, including the sign of zero and which side of a
    // contain margin they occupy. Two invalid ends alone do not prove that
    // the middle is invalid. No second transform, projection or tile wrap.
    fn constant_byte_axis(&self, first: Point, last: Point, axis: usize) -> bool {
        let extent = self.image[axis];
        let endpoint = |point| {
            let p = self.byte_point(point);
            let q = if axis == 0 { p.x } else { p.y };
            if !q.is_finite() {
                return None;
            }
            let side = if self.fit != "contain" {
                0
            } else if q < -0.5 {
                -1
            } else if q >= extent - 0.5 {
                1
            } else {
                0
            };
            Some(((q.clamp(0., extent - 1.) as f32).to_bits(), side))
        };
        endpoint(first).is_some_and(|a| endpoint(last) == Some(a))
    }
    fn byte_index_at(&self, device: Point) -> Option<[f32; 2]> {
        let q = self.byte_point(device);
        if !q.x.is_finite() || !q.y.is_finite() {
            return None;
        }
        let (iw, ih) = (self.image[0], self.image[1]);
        if self.fit == "contain"
            && (self.contain_outside(q.x, iw, -0.5) || self.contain_outside(q.y, ih, -0.5))
        {
            return None;
        }
        Some([q.x.clamp(0., iw - 1.) as f32, q.y.clamp(0., ih - 1.) as f32])
    }
    fn at(&self, device: Point) -> Option<Point> {
        if self.pattern.is_some() {
            // Pattern fill with tileSizePixels == patternTexSizePixels: the
            // sampled window is the full texture (i = 1) and the `j` clamp
            // is exactly the half-texel bilinear edge below. There is no
            // contain margin — fract(g) ∈ [0,1) always lands inside.
            let uv = self.pattern_uv(device);
            if !uv.x.is_finite() || !uv.y.is_finite() {
                return None;
            }
            let (iw, ih) = (self.image[0], self.image[1]);
            return Some(Point::new(
                (uv.x * iw).clamp(0.5, iw - 0.5),
                (uv.y * ih).clamp(0.5, ih - 0.5),
            ));
        }
        let q = self.linear_point(device);
        if !q.finite() {
            return None;
        }
        let p = Point::new(
            self.motion_coordinate(0, device, q.x),
            self.motion_coordinate(1, device, q.y),
        );
        let (iw, ih) = (self.image[0], self.image[1]);
        if self.fit == "contain"
            && (self.contain_outside(p.x, iw, 0.) || self.contain_outside(p.y, ih, 0.))
        {
            None
        } else {
            Some(Point::new(
                self.linear_texel_center(p.x, 0),
                self.linear_texel_center(p.y, 1),
            ))
        }
    }
    fn linear_point(&self, device: Point) -> Point {
        let p = self.local(device);
        if let Some((ratio, inset)) = self.linear_placement {
            return Point::new((p.x - inset[0]) / ratio, (p.y - inset[1]) / ratio);
        }
        let uv = Point::new(p.x / self.size[0], p.y / self.size[1]);
        let uv = self.paint_inverse.map_or(uv, |m| m.point(uv));
        Point::new(uv.x * self.image[0], uv.y * self.image[1])
    }
    /// Source y changes along a device scanline. The two-line window then
    /// rereads a source row for every pixel. Pattern fills are not affine.
    #[cfg(not(target_arch = "wasm32"))]
    fn device_x_moves_source_y(&self) -> bool {
        if self.projection.is_some() {
            return true;
        }
        if self.pattern.is_some() {
            return false;
        }
        let m = self.inverse.0;
        if let Some(paint) = self.paint_inverse {
            let p = paint.0;
            let (sx, sy) = (self.size[0], self.size[1]);
            if sx == 0. || sy == 0. {
                return true;
            }
            p[1] * m[0] / sx + p[3] * m[1] / sy != 0.
        } else {
            m[1] != 0.
        }
    }
    /// Texel rows a bilinear or byte sample of `bounds` can touch. Corners of
    /// the closed pixel rectangle cover every sample offset in `[0, 1]`.
    #[cfg(not(target_arch = "wasm32"))]
    fn source_texel_rows(&self, bounds: Rect) -> Option<(u32, u32)> {
        let right = bounds.checked_right()?;
        let bottom = bounds.checked_bottom()?;
        let image_h = self.image[1];
        if image_h < 1. {
            return None;
        }
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut min_byte = f64::INFINITY;
        let mut max_byte = f64::NEG_INFINITY;
        for (x, y) in [
            (f64::from(bounds.x), f64::from(bounds.y)),
            (f64::from(right), f64::from(bounds.y)),
            (f64::from(bounds.x), f64::from(bottom)),
            (f64::from(right), f64::from(bottom)),
        ] {
            let linear = self.linear_point(Point::new(x, y));
            let byte = self.byte_point(Point::new(x, y));
            if !linear.y.is_finite() || !byte.y.is_finite() {
                return None;
            }
            min_y = min_y.min(linear.y);
            max_y = max_y.max(linear.y);
            min_byte = min_byte.min(byte.y);
            max_byte = max_byte.max(byte.y);
        }
        let lo = min_y.clamp(0.5, image_h - 0.5);
        let hi = max_y.clamp(0.5, image_h - 0.5);
        let mut y0 = (lo - 0.5)
            .floor()
            .min(min_byte.clamp(0., image_h - 1.).floor());
        let mut y1 = ((hi - 0.5).floor() + 1.).max(max_byte.clamp(0., image_h - 1.).floor());
        if y0 < 0. {
            y0 = 0.;
        }
        if y1 >= image_h {
            y1 = image_h - 1.;
        }
        if y1 < y0 {
            return None;
        }
        Some((y0 as u32, y1 as u32 + 1))
    }
}
/// One row of the original linear mapping, with only placement constants
/// hoisted. Do not compose its arithmetic into a single affine transform:
/// division/translation order decides the exact cell and f32 fraction.
struct ImageLinearAxis<'a> {
    coordinates: &'a ImageCoordinates,
    axis: usize,
    inverse: [f64; 3],
    fit_placement: Option<(f64, f64)>,
    contain: bool,
}
struct ImageAxisSample {
    cell: f64,
    fraction: f32,
    region: i8,
}
impl ImageAxisSample {
    fn same_bits(&self, other: &Self) -> bool {
        self.cell.to_bits() == other.cell.to_bits()
            && self.fraction.to_bits() == other.fraction.to_bits()
            && self.region == other.region
    }
}
impl<'a> ImageLinearAxis<'a> {
    fn new(coordinates: &'a ImageCoordinates, axis: usize) -> Self {
        let m = coordinates.inverse.0;
        let fit_placement = coordinates
            .linear_placement
            .map(|(ratio, insets)| (ratio, insets[axis]));
        Self {
            coordinates,
            axis,
            inverse: [m[axis], m[axis + 2], m[axis + 4]],
            fit_placement,
            contain: coordinates.fit == "contain",
        }
    }
    #[inline]
    fn sample(&self, device: Point) -> Option<ImageAxisSample> {
        let coordinates = self.coordinates;
        let axis = self.axis;
        let q = if coordinates.paint_inverse.is_some() {
            // Even a diagonal paint transform multiplies the other UV by
            // signed zero. Retain the full original chain, including its
            // behavior for overflow and signed-zero intermediate values.
            let raw = coordinates.linear_point(device);
            if axis == 0 { raw.x } else { raw.y }
        } else {
            let local = self.inverse[0] * device.x + self.inverse[1] * device.y + self.inverse[2];
            if let Some((ratio, inset)) = self.fit_placement {
                (local - inset) / ratio
            } else {
                (local / coordinates.size[axis]) * coordinates.image[axis]
            }
        };
        let q = coordinates.motion_coordinate(axis, device, q);
        if !q.is_finite() {
            return None;
        }
        let region = if !self.contain {
            0
        } else {
            coordinates.contain_region(q, coordinates.image[axis])
        };
        let value = coordinates.linear_texel_center(q, axis) - 0.5;
        let cell = value.floor();
        Some(ImageAxisSample {
            cell,
            fraction: (value - cell) as f32,
            region,
        })
    }
}
/// Minification-driven mip level for an image fill, the geometric half of
/// Sketch's `tileLevelWithScale`/`CGImageAtMipmapLevel` selection. The ratio
/// is the per-axis texel stride of the device→texel mapping, measured as
/// finite differences of the unclamped byte coordinates (every branch of the
/// mapping is affine, so differences are exact). `floor(log2(ratio))` picks
/// the coarsest level whose texels still cover a device pixel; callers clamp
/// against the chain length (`image_mipmap::mip_levels`).
pub fn image_mip_level(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
) -> Result<u32, String> {
    if image.contains(&0) || size.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return Err("Invalid image sampling geometry".into());
    }
    if let Some(pattern) = paint.tile.as_ref().filter(|t| t.is_active()) {
        // fract/stagger make byte_point non-affine: a 1px finite difference
        // can straddle a tile seam and misreport the stride. The grid
        // mapping's texel density is image/size per axis (the stagger's
        // half-tile shift changes phase, not density), which is what the
        // affine difference measures for ordinary fills.
        let resolved = pattern.resolve(image.map(f64::from));
        let ratio = (f64::from(image[0]) / resolved[0]).max(f64::from(image[1]) / resolved[1]);
        if !ratio.is_finite() || ratio <= 1. {
            return Ok(0);
        }
        return Ok((ratio.log2().floor() as u32).min(u32::MAX - 1));
    }
    let coordinates = ImageCoordinates::new(paint, size, matrix, rect, image)?;
    let center = Point::new(
        f64::from(rect.x) + f64::from(rect.w) * 0.5,
        f64::from(rect.y) + f64::from(rect.h) * 0.5,
    );
    let base = coordinates.byte_point(center);
    let dx = coordinates.byte_point(Point::new(center.x + 1., center.y));
    let dy = coordinates.byte_point(Point::new(center.x, center.y + 1.));
    let stride_x = (dx.x - base.x).hypot(dx.y - base.y);
    let stride_y = (dy.x - base.x).hypot(dy.y - base.y);
    let ratio = stride_x.max(stride_y);
    if !ratio.is_finite() || ratio <= 1. {
        return Ok(0);
    }
    Ok((ratio.log2().floor() as u32).min(u32::MAX - 1))
}

pub(crate) fn sketch_motion_phase_axis(doc: &Document, n: &Node) -> Option<u8> {
    if doc.color_management.is_some()
        || crate::interop::sketch_binding(doc, n, "sketchSourceBlur").is_none()
    {
        return None;
    }
    let mut visible = n.effects.iter().filter(|e| e.visible);
    match (visible.next(), visible.next()) {
        (Some(e), None) if e.kind == "motion-blur" && e.radius > 0. => {
            match e.motion_angle.rem_euclid(180.) {
                90. => Some(0),
                0. => Some(1),
                _ => None,
            }
        }
        _ => None,
    }
}

pub(crate) fn sketch_cover_fill_footprint(doc: &Document, node: &Node, paint: &Paint) -> bool {
    doc.color_management.is_none()
        && node.kind == "vector"
        && node.opacity == 1.
        && node.blend == "normal"
        && !node.mask
        && node.fills.len() == 1
        && node.strokes.iter().all(|stroke| !stroke.visible)
        && node.effects.iter().all(|effect| !effect.visible)
        && paint.kind == "image"
        && paint.fit == "cover"
        && paint.opacity == 1.
        && paint.blend == "normal"
        && paint.transform.is_none()
        && paint.adjust.is_none()
        && paint.tile.as_ref().is_none_or(|tile| !tile.is_active())
        && crate::interop::sketch_binding(doc, node, "sketchSourceCoverImageFill") == Some("true")
}

/// For imported Sketch bitmap layers choose the offline box mip when both
/// device axes minify a simple image. At the original size the base texels
/// remain addressable exactly; anisotropic or adjusted paints keep their
/// established sampling, and full-scene experimental mips remain opt-in.
pub fn sketch_bitmap_mip_level(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
) -> Result<u32, String> {
    if matrix.0[1] != 0.
        || matrix.0[2] != 0.
        || paint.transform.is_some()
        || paint.adjust.is_some()
        || paint.tile.as_ref().is_some_and(|tile| tile.is_active())
        || !matches!(paint.fit.as_str(), "cover" | "contain" | "stretch")
    {
        return Ok(0);
    }
    let mapping = ImageCoordinates::new(paint, size, matrix, rect, image)?;
    let at = Point::new(f64::from(rect.x), f64::from(rect.y));
    let source = mapping.byte_point(at);
    let next_x = mapping.byte_point(at + Point::new(1., 0.));
    let next_y = mapping.byte_point(at + Point::new(0., 1.));
    let stride = (next_x.x - source.x).abs().min((next_y.y - source.y).abs());
    // Cancel only arithmetic round-off at powers of two. An exact 2×
    // shrink must not choose the base because the affine subtraction lost an ulp.
    if !stride.is_finite() || stride < 2. - 1e-9 {
        return Ok(0);
    }
    let wanted =
        ((stride + 1e-9).log2().floor() as u32).min(crate::image_mipmap::mip_levels(image) - 1);
    // The base must remain resident even when a mip is used. Large assets
    // that already use the decoded-image budget keep a usable base level.
    let mut available =
        UNMANAGED_IMAGE_PIXEL_LIMIT.saturating_sub(u64::from(image[0]) * u64::from(image[1]));
    let mut dims = image;
    for level in 1..=wanted {
        dims = crate::image_mipmap::level_dimensions(dims, 1);
        let pixels = u64::from(dims[0]) * u64::from(dims[1]);
        if pixels > available {
            return Ok(level - 1);
        }
        available -= pixels;
    }
    Ok(wanted)
}
/// Shared binary64 coordinate compilation; GPU samples its own decoded colors.
pub fn image_sampling_grid(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    image_sampling_grid_at_level(rect, matrix, size, image, paint, sample, 0)
}
/// `image_sampling_grid` compiled against a mip level's dimensions. Level 0 is
/// bit-identical to the historical entry point; callers pass the surface that
/// `Images::image_at(uri, level)` returns.
pub fn image_sampling_grid_at_level(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
) -> Result<Vec<f32>, String> {
    image_sampling_grid_placed(rect, matrix, size, image, paint, sample, level, [0, 0])
}
/// Level-selected grid emitted into an atlas page: every texel cell index is
/// shifted by `origin` so the shader fetches from the page slot; out-of-range
/// markers stay unshifted. Zero padding around slots keeps byte output
/// identical to a standalone texture (out-of-bounds fetches read zero either
/// way), so atlas packing is a pure residency optimization.
#[allow(clippy::too_many_arguments)]
pub fn image_sampling_grid_placed(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
    origin: [i32; 2],
) -> Result<Vec<f32>, String> {
    image_sampling_grid_with_sketch_sampling(
        rect, matrix, size, image, paint, sample, level, origin, false, None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn image_sampling_grid_with_sketch_sampling(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
    origin: [i32; 2],
    sketch_bitmap: bool,
    motion_axis: Option<u8>,
) -> Result<Vec<f32>, String> {
    if image.contains(&0) || size.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return Err("Invalid image sampling geometry".into());
    }
    let level = level.min(crate::image_mipmap::mip_levels(image) - 1);
    let image = crate::image_mipmap::level_dimensions(image, level);
    let offset = match sample {
        Some(i) => *crate::fidelity::SAMPLE_OFFSETS
            .get(i)
            .ok_or("Invalid image sample index")?,
        None => (0.5, 0.5),
    };
    let coordinates = ImageCoordinates::new(paint, size, matrix, rect, image)?
        .with_sketch_magnification(matrix, sketch_bitmap && level == 0)
        .with_sketch_motion_phase(
            matrix,
            if sketch_bitmap && level == 0 {
                motion_axis
            } else {
                None
            },
        );
    // Pattern tiles and Sketch's integer-magnification / motion phase are not
    // this affine chain. Every other fill keeps the same per-pixel operations
    // as `ImageCoordinates::at` plus `coordinate_grid`, without a closure.
    let mut values =
        if let Some(values) = affine_image_coordinate_grid(&coordinates, rect, offset, image)? {
            values
        } else {
            crate::sampling::coordinate_grid(rect, Rect::new(0, 0, image[0], image[1]), |x, y| {
                coordinates.at(Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1))
            })?
        };
    // Atlas placement shifts emitted texel cells into page space. Valid
    // coordinates are >= -1, so the -2 marker is unambiguous; integer shifts
    // stay exact in f32 at page sizes.
    if origin != [0, 0] {
        for value in values.chunks_exact_mut(4) {
            if value[0] != -2. {
                value[0] += origin[0] as f32;
                value[1] += origin[1] as f32;
            }
        }
    }
    Ok(values)
}
/// Float image addresses for one sample plane. Separable placements return the
/// compact axis field (`W = -1`); every other placement returns the dense grid.
/// The two representations store the same binary64 cell and fraction bits.
#[allow(clippy::too_many_arguments)]
pub fn image_sampling_field_with_sketch_sampling(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
    origin: [i32; 2],
    sketch_bitmap: bool,
    motion_axis: Option<u8>,
) -> Result<Vec<f32>, String> {
    let axes = image_sampling_axes_with_sketch_sampling(
        rect,
        matrix,
        size,
        image,
        paint,
        sample,
        level,
        origin,
        sketch_bitmap,
        motion_axis,
    )?;
    if axes.get(3) == Some(&-1.) {
        return Ok(axes);
    }
    image_sampling_grid_with_sketch_sampling(
        rect,
        matrix,
        size,
        image,
        paint,
        sample,
        level,
        origin,
        sketch_bitmap,
        motion_axis,
    )
}

/// Dense coordinate field for an affine image fill. Returns `Ok(None)` when
/// the paint is a pattern or a Sketch magnification/motion sample; those keep
/// the closure over [`ImageCoordinates::at`]. The emitted f32 cells match
/// `coordinate_grid` for every other fill.
fn affine_image_coordinate_grid(
    coordinates: &ImageCoordinates,
    rect: Rect,
    offset: (f64, f64),
    image: [u32; 2],
) -> Result<Option<Vec<f32>>, String> {
    if coordinates.pattern.is_some()
        || coordinates.projection.is_some()
        || coordinates.sketch_integer_magnification
        || coordinates.sketch_motion_phase.is_some()
    {
        return Ok(None);
    }
    let width = rect.w as usize;
    let count = width
        .checked_mul(rect.h as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or("Sampling coordinate size overflow")?;
    if count > 16_777_216 {
        return Err("Sampling coordinate field exceeds 64 MiB".into());
    }
    let right = rect
        .checked_right()
        .ok_or("Invalid sampling coordinate width")?;
    let bottom = rect
        .checked_bottom()
        .ok_or("Invalid sampling coordinate height")?;
    let mut values = Vec::new();
    if count == 0 {
        return Ok(Some(values));
    }
    values
        .try_reserve_exact(count)
        .map_err(|_| "Sampling coordinate allocation failed")?;
    let source_origin = (f64::from(0i32), f64::from(0i32));
    let source_size = (f64::from(image[0]), f64::from(image[1]));
    let inverse = coordinates.inverse.0;
    let paint = coordinates.paint_inverse.map(|transform| transform.0);
    let placement = coordinates.linear_placement;
    let contain = coordinates.fit == "contain";
    let image_f = coordinates.image;
    let size = coordinates.size;
    for y in rect.y..bottom {
        for x in rect.x..right {
            let device = Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1);
            let local = Point::new(
                inverse[0] * device.x + inverse[2] * device.y + inverse[4],
                inverse[1] * device.x + inverse[3] * device.y + inverse[5],
            );
            let q = if let Some((ratio, inset)) = placement {
                Point::new((local.x - inset[0]) / ratio, (local.y - inset[1]) / ratio)
            } else {
                let uv = Point::new(local.x / size[0], local.y / size[1]);
                let uv = if let Some(m) = paint {
                    Point::new(
                        m[0] * uv.x + m[2] * uv.y + m[4],
                        m[1] * uv.x + m[3] * uv.y + m[5],
                    )
                } else {
                    uv
                };
                Point::new(uv.x * image_f[0], uv.y * image_f[1])
            };
            if contain
                && (coordinates.contain_outside(q.x, image_f[0], 0.)
                    || coordinates.contain_outside(q.y, image_f[1], 0.))
            {
                values.extend_from_slice(&[-2., -2., 0., 0.]);
                continue;
            }
            let cx = q.x.clamp(0.5, image_f[0] - 0.5);
            let cy = q.y.clamp(0.5, image_f[1] - 0.5);
            if !cx.is_finite() || !cy.is_finite() {
                return Err("Nonfinite sample coordinate".into());
            }
            let sx = cx - 0.5;
            let sy = cy - 0.5;
            let ix = sx.floor();
            let iy = sy.floor();
            let rx = ix - source_origin.0;
            let ry = iy - source_origin.1;
            if rx < -1. || ry < -1. || rx >= source_size.0 || ry >= source_size.1 {
                values.extend_from_slice(&[-2., -2., 0., 0.]);
            } else {
                values.extend_from_slice(&[
                    rx as f32,
                    ry as f32,
                    (sx - ix) as f32,
                    (sy - iy) as f32,
                ]);
            }
        }
    }
    Ok(Some(values))
}

/// Device pixel centers mapped to a (possibly reflected) affine texel axis.
/// The wide image filter integrates the bilinear sampling function over
/// the integer box weights, including clamping at each end of the image.
pub(crate) fn image_gaussian_lattice(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
) -> Result<[[f64; 2]; 2], String> {
    let c = ImageCoordinates::new(paint, size, matrix, rect, image)?;
    let center = [
        f64::from(rect.x) + f64::from(rect.w) / 2.,
        f64::from(rect.y) + f64::from(rect.h) / 2.,
    ];
    let start = [f64::from(rect.x) + 0.5, f64::from(rect.y) + 0.5];
    let axes = std::array::from_fn(|axis| {
        let linear = ImageLinearAxis::new(&c, axis);
        let device = if axis == 0 {
            [start[0], center[1]]
        } else {
            [center[0], start[1]]
        };
        let [a, b, offset] = linear.inverse;
        let local = a * device[0] + b * device[1] + offset;
        let stride = [a, b][axis];
        if let Some((ratio, inset)) = linear.fit_placement {
            [(local - inset) / ratio - 0.5, stride / ratio]
        } else {
            [
                local / size[axis] * f64::from(image[axis]) - 0.5,
                stride / size[axis] * f64::from(image[axis]),
            ]
        }
    });
    if axes.iter().flatten().any(|value| !value.is_finite()) {
        return Err("Invalid Gaussian image sample".into());
    }
    Ok(axes)
}

/// Exact compact linear-image coordinates. W=-1 tags two independent rows;
/// X/Y/Z contain cell, fractional part and validity. Empty means the caller
/// must use the dense grid for this sample plane; another phase is certified
/// independently. No colors or resampled pixels are stored here.
#[allow(clippy::too_many_arguments)]
pub fn image_sampling_axes_placed(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
    origin: [i32; 2],
) -> Result<Vec<f32>, String> {
    image_sampling_axes_with_sketch_sampling(
        rect, matrix, size, image, paint, sample, level, origin, false, None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn image_sampling_axes_with_sketch_sampling(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
    origin: [i32; 2],
    sketch_bitmap: bool,
    motion_axis: Option<u8>,
) -> Result<Vec<f32>, String> {
    if rect.w > i32::MAX as u32
        || rect.h > i32::MAX as u32
        || i64::from(rect.x) + i64::from(rect.w) > i64::from(i32::MAX)
        || i64::from(rect.y) + i64::from(rect.h) > i64::from(i32::MAX)
    {
        return Err("Image coordinate bounds exceed integer range".into());
    }
    if image.contains(&0) || size.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return Err("Invalid image sampling geometry".into());
    }
    let level = level.min(crate::image_mipmap::mip_levels(image) - 1);
    let dimensions = crate::image_mipmap::level_dimensions(image, level);
    let coordinates = ImageCoordinates::new(paint, size, matrix, rect, dimensions)?
        .with_sketch_magnification(matrix, sketch_bitmap && level == 0)
        .with_sketch_motion_phase(
            matrix,
            if sketch_bitmap && level == 0 {
                motion_axis
            } else {
                None
            },
        );
    let axis_aligned = |m: Transform| m.0[1] == 0. && m.0[2] == 0.;
    if rect.w <= 2
        || rect.h <= 2
        || coordinates.pattern.is_some()
        || coordinates.projection.is_some()
        || coordinates.paint_inverse.is_some_and(|m| !axis_aligned(m))
    {
        return Ok(Vec::new());
    }
    let offset = match sample {
        Some(i) => *crate::fidelity::SAMPLE_OFFSETS
            .get(i)
            .ok_or("Invalid image sample index")?,
        None => (0.5, 0.5),
    };
    let span = rect.w.max(rect.h) as usize;
    let count = span
        .checked_mul(8)
        .ok_or("Sampling coordinate size overflow")?;
    if count > 16_777_216 {
        return Err("Sampling coordinate field exceeds 64 MiB".into());
    }
    // With no cross-axis paint transform, each coordinate is monotone in the
    // other device axis. Certify BOTH endpoint cell/fraction bits for every
    // row/column of this sample plane, without zeroing tiny rotation coefficients.
    // Equal endpoint cells and rounded fractions imply identical interior
    // metadata. Contain's below/inside/above class prevents two invalid ends
    // from hiding a valid interior (notably for one-texel images).
    // Every field belongs to one sample; another phase can independently use
    // the dense fallback. Proving all five phases on every call repeated the
    // same unrelated work. Emit the already-certified first endpoint as well,
    // so each output coordinate needs two evaluations instead of eleven.
    let mut values = Vec::new();
    for (axis, shift) in origin.iter().enumerate() {
        let mapping = ImageLinearAxis::new(&coordinates, axis);
        let length = if axis == 0 { rect.w } else { rect.h };
        for index in 0..length {
            let x = rect.x + if axis == 0 { index as i32 } else { 0 };
            let y = rect.y + if axis == 1 { index as i32 } else { 0 };
            let first = Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1);
            let last = if axis == 0 {
                Point::new(first.x, f64::from(rect.bottom() - 1) + offset.1)
            } else {
                Point::new(f64::from(rect.right() - 1) + offset.0, first.y)
            };
            let Some(a) = mapping.sample(first) else {
                return Ok(Vec::new());
            };
            let Some(b) = mapping.sample(last) else {
                return Ok(Vec::new());
            };
            if !a.same_bits(&b) {
                return Ok(Vec::new());
            }
            if values.is_empty() {
                values
                    .try_reserve_exact(count)
                    .map_err(|_| "Sampling coordinate allocation failed")?;
            }
            values.extend([
                a.cell as f32 + *shift as f32,
                a.fraction,
                f32::from(a.region == 0),
                -1.,
            ]);
        }
        values.resize((axis + 1) * span * 4, 0.);
    }
    Ok(values)
}
/// Colour-independent byte-image indices. Unlike the linear sampler's cell +
/// fraction representation, SDR rounds each complete first-centre index to f32.
/// Z is a validity flag so contain margins never fetch an arbitrary border texel.
pub fn image_byte_sampling_grid(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    image_byte_sampling_grid_placed(rect, matrix, size, image, paint, sample, 0, [0, 0])
}
pub fn image_byte_sampling_grid_at_level(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
) -> Result<Vec<f32>, String> {
    image_byte_sampling_grid_placed(rect, matrix, size, image, paint, sample, level, [0, 0])
}
/// Dense byte grid with level selection and an atlas page offset. Valid
/// indices shift by `origin`; invalid pixels keep their zero markers.
#[allow(clippy::too_many_arguments)]
pub fn image_byte_sampling_grid_placed(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
    origin: [i32; 2],
) -> Result<Vec<f32>, String> {
    if rect.w > i32::MAX as u32
        || rect.h > i32::MAX as u32
        || i64::from(rect.x) + i64::from(rect.w) > i64::from(i32::MAX)
        || i64::from(rect.y) + i64::from(rect.h) > i64::from(i32::MAX)
    {
        return Err("Image coordinate bounds exceed integer range".into());
    }
    if image.contains(&0) || size.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return Err("Invalid image sampling geometry".into());
    }
    let level = level.min(crate::image_mipmap::mip_levels(image) - 1);
    let image = crate::image_mipmap::level_dimensions(image, level);
    let offset = match sample {
        Some(i) => *crate::fidelity::SAMPLE_OFFSETS
            .get(i)
            .ok_or("Invalid image sample index")?,
        None => (0.5, 0.5),
    };
    let count = rect
        .pixels()
        .checked_mul(4)
        .ok_or("Sampling coordinate size overflow")?;
    if count > 16_777_216 {
        return Err("Sampling coordinate field exceeds 64 MiB".into());
    }
    let coordinates = ImageCoordinates::new(paint, size, matrix, rect, image)?;
    let mut values = Vec::new();
    values
        .try_reserve_exact(count)
        .map_err(|_| "Sampling coordinate allocation failed")?;
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            match coordinates
                .byte_index_at(Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1))
            {
                Some([x, y]) if x.is_finite() && y.is_finite() => {
                    values.extend([x + origin[0] as f32, y + origin[1] as f32, 1., 0.])
                }
                Some(_) => return Err("Non-finite image sampling coordinate".into()),
                None => values.extend([0., 0., 0., 0.]),
            }
        }
    }
    Ok(values)
}
/// Exact compact representation for independent image axes. Dense affine
/// fields remain the oracle/fallback. W=1 tags two rows: row 0 stores X index
/// and X validity, row 1 stores Y index and Y validity (in X and Z channels).
/// Shader callers combine both validities; an invalid other axis must not erase
/// the useful coordinate while this metadata is being constructed.
pub fn image_byte_sampling_field(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    image_byte_sampling_field_placed(rect, matrix, size, image, paint, sample, 0, [0, 0])
}
pub fn image_byte_sampling_field_at_level(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
) -> Result<Vec<f32>, String> {
    image_byte_sampling_field_placed(rect, matrix, size, image, paint, sample, level, [0, 0])
}
/// Compact byte field with level selection and an atlas page offset. Row
/// indices shift by the per-axis origin; validity flags are unchanged.
#[allow(clippy::too_many_arguments)]
pub fn image_byte_sampling_field_placed(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    level: u32,
    origin: [i32; 2],
) -> Result<Vec<f32>, String> {
    if rect.w > i32::MAX as u32
        || rect.h > i32::MAX as u32
        || i64::from(rect.x) + i64::from(rect.w) > i64::from(i32::MAX)
        || i64::from(rect.y) + i64::from(rect.h) > i64::from(i32::MAX)
    {
        return Err("Image coordinate bounds exceed integer range".into());
    }
    if image.contains(&0) || size.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return Err("Invalid image sampling geometry".into());
    }
    let level = level.min(crate::image_mipmap::mip_levels(image) - 1);
    let level_image = crate::image_mipmap::level_dimensions(image, level);
    let coordinates = ImageCoordinates::new(paint, size, matrix, rect, level_image)?;
    let axis_aligned = |m: Transform| m.0[1] == 0. && m.0[2] == 0.;
    let crossed = !axis_aligned(coordinates.inverse);
    if rect.w <= 2
        || rect.h <= 2
        || (crossed
            && (coordinates.paint_inverse.is_some()
                || coordinates.pattern.is_some()
                || coordinates.projection.is_some()))
        || coordinates.paint_inverse.is_some_and(|m| !axis_aligned(m))
    {
        return image_byte_sampling_grid_placed(
            rect, matrix, size, image, paint, sample, level, origin,
        );
    }
    let offset = match sample {
        Some(i) => *crate::fidelity::SAMPLE_OFFSETS
            .get(i)
            .ok_or("Invalid image sample index")?,
        None => (0.5, 0.5),
    };
    let span = rect.w.max(rect.h) as usize;
    let count = span
        .checked_mul(8)
        .ok_or("Sampling coordinate size overflow")?;
    if count > 16_777_216 {
        return Err("Sampling coordinate field exceeds 64 MiB".into());
    }
    // Certify every supported sample phase up front. The layout is therefore
    // stable when a renderer rewrites one texture for successive sample planes.
    for phase in crate::fidelity::SAMPLE_OFFSETS
        .into_iter()
        .chain([(0.5, 0.5)])
    {
        for axis in 0..2 {
            let length = if axis == 0 { rect.w } else { rect.h };
            for index in 0..length {
                let x = rect.x + if axis == 0 { index as i32 } else { 0 };
                let y = rect.y + if axis == 1 { index as i32 } else { 0 };
                let point = Point::new(f64::from(x) + phase.0, f64::from(y) + phase.1);
                let certified = coordinates.independent_byte_axis(point, axis).is_some()
                    && (!crossed || {
                        let last = if axis == 0 {
                            Point::new(point.x, f64::from(rect.bottom() - 1) + phase.1)
                        } else {
                            Point::new(f64::from(rect.right() - 1) + phase.0, point.y)
                        };
                        coordinates.constant_byte_axis(point, last, axis)
                    });
                if !certified {
                    return image_byte_sampling_grid_placed(
                        rect, matrix, size, image, paint, sample, level, origin,
                    );
                }
            }
        }
    }
    let mut values = Vec::new();
    values
        .try_reserve_exact(count)
        .map_err(|_| "Sampling coordinate allocation failed")?;
    values.resize(count, 0.);
    for (axis, shift) in origin.iter().enumerate() {
        let length = if axis == 0 { rect.w } else { rect.h };
        for index in 0..length {
            // Evaluate the original two separate affine stages. Do not compose
            // matrices or replace first-texel-centre division with UV subtraction.
            let x = rect.x + if axis == 0 { index as i32 } else { 0 };
            let y = rect.y + if axis == 1 { index as i32 } else { 0 };
            let point = Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1);
            let (value, valid) = coordinates
                .independent_byte_axis(point, axis)
                .expect("all supported phases certified above");
            let placed = value + *shift as f32;
            let start = (axis * span + index as usize) * 4;
            values[start..start + 4].copy_from_slice(&[placed, 0., valid, 1.]);
        }
    }
    Ok(values)
}
enum GradientShape {
    LinearPlane,
    Linear { sin: f64, cos: f64, norm: f64 },
    Angular(f64),
    Diamond { sin: f64, cos: f64 },
    Radial,
}

pub(crate) struct GradientCoordinates {
    shape: GradientShape,
    inverse: Transform,
    projection: Option<crate::spatial::PaintProjection>,
    w: f64,
    h: f64,
    paint_inverse: Option<Transform>,
    fixed_gradient: Option<crate::fixed_gradient::FixedGradient>,
    spread: GradientSpread,
    offsets: Vec<f64>,
}
fn spread_parameter(t: f64, spread: GradientSpread) -> f64 {
    match spread {
        GradientSpread::Pad => t.clamp(0., 1.),
        GradientSpread::Repeat => (t - t.floor()).clamp(0., 1.),
        GradientSpread::Reflect => {
            let wrapped = t - 2. * (t * 0.5).floor();
            let reflected = if wrapped > 1. { 2. - wrapped } else { wrapped };
            reflected.clamp(0., 1.)
        }
    }
}
pub mod phase_field;
impl GradientCoordinates {
    pub(crate) fn new(
        paint: &Paint,
        size: [f64; 2],
        matrix: Transform,
        bounds: Rect,
    ) -> Result<Self, String> {
        let inverse = matrix.inverse_composed(bounds)?;
        let mut offsets: Vec<f64> = paint.stops.iter().map(|s| s.offset).collect();
        offsets.sort_by(f64::total_cmp);
        // The shape and its trigonometric coefficients are immutable across
        // the field. Cache those scalars, leaving each sample's operation order intact.
        let shape = match paint.kind.as_str() {
            "linear" if paint.transform.is_some() => GradientShape::LinearPlane,
            "linear" => {
                let (sin, cos) = paint.angle.to_radians().sin_cos();
                GradientShape::Linear {
                    sin,
                    cos,
                    norm: (cos.abs() + sin.abs()).max(1e-12),
                }
            }
            "angular" => GradientShape::Angular(paint.angle.to_radians()),
            "diamond" => {
                let (sin, cos) = paint.angle.to_radians().sin_cos();
                GradientShape::Diamond { sin, cos }
            }
            _ => GradientShape::Radial,
        };
        Ok(Self {
            shape,
            inverse,
            projection: active_paint_projection(),
            w: size[0],
            h: size[1],
            paint_inverse: paint.transform.map(|m| m.inverse()).transpose()?,
            fixed_gradient: if active_paint_projection().is_some() {
                None
            } else {
                crate::fixed_gradient::FixedGradient::new(paint, inverse, size, bounds)?
            },
            spread: paint.spread_method.unwrap_or(GradientSpread::Pad),
            offsets,
        })
    }
    pub(crate) fn with_projection(
        mut self,
        projection: Option<crate::spatial::PaintProjection>,
    ) -> Self {
        self.projection = projection;
        if projection.is_some() {
            self.fixed_gradient = None;
        }
        self
    }
    pub(crate) fn locate(&self, device: Point) -> Option<(usize, usize, f32)> {
        if self.offsets.is_empty() {
            return None;
        }
        let point = self.inverse.point(device);
        let local = self
            .projection
            .map_or(point, |projection| projection.point(point));
        if !local.finite() {
            return None;
        }
        let raw = self.fixed_gradient.as_ref().map_or_else(
            || {
                let uv = Point::new(local.x / self.w, local.y / self.h);
                let uv = self.paint_inverse.map_or(uv, |m| m.point(uv));
                self.gradient_t(uv.x, uv.y)
            },
            |g| f64::from(g.parameter(device)),
        );
        let t = spread_parameter(raw, self.spread);
        let index = self.offsets.partition_point(|offset| *offset < t);
        if index < self.offsets.len() && self.offsets[index] == t {
            // SVG 2 §14.2.4.3: at an exact coincident offset the last stop at
            // that offset wins. Unique exact stops keep the established
            // `(previous, current, 1)` representation so non-coincident
            // gradients retain their existing binary64 rounding and hue-pair
            // behavior. Coincident stops use the final stop of the group.
            let after = self.offsets.partition_point(|offset| *offset <= t);
            if after - index > 1 {
                return Some((after - 1, after - 1, 0.));
            }
        }
        if index == 0 {
            Some((0, 0, 0.))
        } else if index == self.offsets.len() {
            Some((index - 1, index - 1, 0.))
        } else {
            // partition_point gives left < t <= right, hence a strictly
            // positive denominator even when duplicate stops exist. An
            // epsilon here stretches valid adjacent binary64 stop intervals.
            Some((
                index - 1,
                index,
                ((t - self.offsets[index - 1]) / (self.offsets[index] - self.offsets[index - 1]))
                    as f32,
            ))
        }
    }
    fn gradient_t(&self, u: f64, v: f64) -> f64 {
        match self.shape {
            GradientShape::LinearPlane => u,
            GradientShape::Linear { sin, cos, norm } => {
                ((u - 0.5) * cos + (v - 0.5) * sin) / norm + 0.5
            }
            GradientShape::Angular(angle) => {
                ((v - 0.5).atan2(u - 0.5) - angle).rem_euclid(std::f64::consts::TAU)
                    / std::f64::consts::TAU
            }
            GradientShape::Diamond { sin, cos } => {
                ((cos * (u - 0.5) + sin * (v - 0.5)).abs()
                    + (-sin * (u - 0.5) + cos * (v - 0.5)).abs())
                    * 2.
            }
            GradientShape::Radial => ((u - 0.5) * 2.).hypot((v - 0.5) * 2.),
        }
    }
}
/// Color-independent gradient stop selection and interpolation weights. Stop
/// colors remain shader constants and are shaded on the GPU.
/// Exact one-axis storage for linear gradients whose existing fixed-point
/// coordinate map has a zero coefficient. Empty means use the dense field.
/// Header is [width,height,0,0], followed by unchanged RGBA32F parameters.
pub fn gradient_sampling_axes(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    if paint.kind != "linear" || rect.w == 0 || rect.h == 0 {
        return Ok(Vec::new());
    }
    let coordinates = GradientCoordinates::new(paint, size, matrix, rect)?;
    if coordinates.projection.is_some() {
        return Ok(Vec::new());
    }
    let (no_x, no_y) = if let Some(fixed) = coordinates.fixed_gradient.as_ref() {
        (
            fixed.words[0].iter().all(|word| *word == 0),
            fixed.words[1].iter().all(|word| *word == 0),
        )
    } else {
        // Distant source tiles deliberately keep the original binary64 map.
        // Do not infer separation by algebraically combining its stages:
        // prove an unused input term is the SAME signed zero everywhere.
        let Some(t) = coordinates.paint_inverse else {
            return Ok(Vec::new());
        };
        let m = coordinates.inverse.0;
        let xs = [f64::from(rect.x), f64::from(rect.x) + f64::from(rect.w)];
        let ys = [f64::from(rect.y), f64::from(rect.y) + f64::from(rect.h)];
        let sign_fixed = |v: &[f64]| {
            v.iter().all(|v| v.is_finite() && *v > 0.) || v.iter().all(|v| v.is_finite() && *v < 0.)
        };
        let corners = std::array::from_fn::<_, 4, _>(|i| {
            coordinates.inverse.point(Point::new(xs[i / 2], ys[i % 2]))
        });
        let us = corners.map(|p| p.x / size[0]);
        let vs = corners.map(|p| p.y / size[1]);
        (
            t.0[0] == 0. && m[1] == 0. && sign_fixed(&xs) && sign_fixed(&us),
            t.0[2] == 0. && m[2] == 0. && sign_fixed(&ys) && sign_fixed(&vs),
        )
    };
    if !no_x && !no_y {
        return Ok(Vec::new());
    }
    let region = Rect::new(
        rect.x,
        rect.y,
        if no_x { 1 } else { rect.w },
        if no_y { 1 } else { rect.h },
    );
    let mut result = vec![region.w as f32, region.h as f32, 0., 0.];
    // Charge the field that is actually allocated, not the unallocated dense
    // rectangle. Keep coefficients certified against the ORIGINAL geometry
    // domain and let parameter_grid enforce the unchanged 64 MiB allocation
    // and endpoint guards. Dense/nonseparable fields keep their original cap.
    result.extend(gradient_parameters(region, &coordinates, sample)?);
    Ok(result)
}

pub fn gradient_sampling_grid(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    gradient_sampling_grid_region(rect, rect, matrix, size, paint, sample)
}

/// Unclamped coordinates of the four pixel centres for a single correlated
/// sample plane. The display consumer checks stop spacing and colour range
/// before interpolation. Original geometry bounds still select the inverse.
pub fn source_linear_parameters(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
    sample: usize,
) -> Result<Vec<f32>, String> {
    source_linear_planes(rect, matrix, size, paint, sample, 1)
}

/// The source-layer shader consumes all four phases or declines the brush.
/// Share the inverse and fixed-gradient setup while preserving each phase's
/// independent clamp and rejection decisions.
pub fn source_linear_phase_parameters(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
) -> Result<Vec<f32>, String> {
    source_linear_planes(rect, matrix, size, paint, 0, 4)
}

fn source_linear_planes(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
    first: usize,
    count: usize,
) -> Result<Vec<f32>, String> {
    if paint.kind != "linear"
        || paint
            .spread_method
            .is_some_and(|spread| spread != GradientSpread::Pad)
        || !(2..=32).contains(&paint.stops.len())
        || rect.empty()
        || rect.w > 16384
        || rect.h > 16384
        || size.iter().any(|v| !v.is_finite() || *v <= 0.)
    {
        return Ok(Vec::new());
    }
    let offsets = crate::fidelity::SAMPLE_OFFSETS
        .get(first..)
        .and_then(|s| s.get(..count))
        .ok_or("Invalid image sample index")?;
    let coordinates = GradientCoordinates::new(paint, size, matrix, rect)?;
    if coordinates.projection.is_some() {
        return Ok(Vec::new());
    }
    let mut values = Vec::with_capacity(4 * count);
    for offset in offsets {
        let start = values.len();
        for y in [rect.y, rect.bottom() - 1] {
            for x in [rect.x, rect.right() - 1] {
                let point = Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1);
                let local = coordinates.inverse.point(point);
                let uv = Point::new(local.x / size[0], local.y / size[1]);
                let uv = coordinates.paint_inverse.map_or(uv, |m| m.point(uv));
                let t = coordinates.fixed_gradient.as_ref().map_or_else(
                    || coordinates.gradient_t(uv.x, uv.y),
                    |g| g.unclamped(point),
                );
                if !t.is_finite() {
                    return Ok(Vec::new());
                }
                values.push(t as f32);
            }
        }
        let plane = &mut values[start..];
        if plane.iter().all(|v| *v <= 0.) {
            plane.fill(0.)
        } else if plane.iter().all(|v| *v >= 1.) {
            plane.fill(1.)
        } else if plane.iter().any(|v| v.abs() > 4.) {
            return Ok(Vec::new());
        }
    }
    Ok(values)
}
/// Chunk computation retains the original inverse-composition domain and
/// absolute sample coordinates. The full field's existing 64 MiB cap remains.
pub fn gradient_sampling_grid_region(
    original: Rect,
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    paint: &Paint,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    // The original rectangle determines the same coordinate arithmetic as
    // the full paint. Only the requested window allocates a parameter field.
    if rect.pixels() > 4_194_304 || original.w > 16_777_216 || original.h > 16_777_216 {
        return Err("Parameter field exceeds 64 MiB".into());
    }
    if rect.x < original.x
        || rect.y < original.y
        || i64::from(rect.x) + i64::from(rect.w) > i64::from(original.x) + i64::from(original.w)
        || i64::from(rect.y) + i64::from(rect.h) > i64::from(original.y) + i64::from(original.h)
    {
        return Err("Gradient field region exceeds original geometry domain".into());
    }
    let coordinates = GradientCoordinates::new(paint, size, matrix, original)?;
    gradient_parameters(rect, &coordinates, sample)
}
fn gradient_parameters(
    rect: Rect,
    coordinates: &GradientCoordinates,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    let offset = match sample {
        Some(i) => *crate::fidelity::SAMPLE_OFFSETS
            .get(i)
            .ok_or("Invalid gradient sample index")?,
        None => (0.5, 0.5),
    };
    crate::sampling::parameter_grid(rect, |x, y| {
        Ok(coordinates
            .locate(Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1))
            .map_or([-1., -1., 0., 0.], |(a, b, k)| [a as f32, b as f32, k, 0.]))
    })
}
enum SampleImage {
    Surface(Arc<Surface>),
    #[cfg(not(target_arch = "wasm32"))]
    Rows(crate::source_bitmap_pixels::Rows),
}
impl SampleImage {
    fn size(&self) -> [u32; 2] {
        match self {
            Self::Surface(s) => [s.rect.w, s.rect.h],
            #[cfg(not(target_arch = "wasm32"))]
            Self::Rows(s) => [s.width, s.height],
        }
    }
    fn at(&self, x: i32, y: i32) -> Pixel {
        match self {
            Self::Surface(s) => s.at(x, y),
            #[cfg(not(target_arch = "wasm32"))]
            Self::Rows(s) => s.at(x, y),
        }
    }
}
pub struct Sampler {
    linear_sampling: bool,
    sketch_cover_fill_footprint: bool,
    sketch_png_footprint: bool,
    sketch_png_raster_size: Option<[f64; 2]>,
    /// Unmanaged images stay quantized encoded bytes. Analytic frames also set
    /// `linear_sampling` so the float bilinear expression is used; that flag
    /// does not decode those bytes.
    encoded_texels: bool,
    image_coordinates: Option<ImageCoordinates>,
    kind: String,
    base: Pixel,
    stops: Vec<(f64, Pixel)>,
    byte_stops: Vec<[f32; 4]>,
    image: Option<SampleImage>,
    opacity: f32,
    gradient_coordinates: Option<GradientCoordinates>,
    color_ramp: Option<Box<crate::gradient_color::Ramp>>,
    mesh_sampler: Option<crate::mesh_gradient::MeshSampler>,
    /// Authored image adjustments; `None` covers absent and identity. The
    /// storage domain flag (managed = linear working space, else sRGB bytes)
    /// selects the image-adjust bookend variant — captured before
    /// `prepare_sampled` can flip `linear_sampling`.
    adjust: Option<(crate::image_adjust::ImageAdjust, bool)>,
    /// Device rectangles whose source rows are loaded one window at a time.
    /// `None` keeps the two-line scan, including every axis-aligned image.
    rotated_windows: Option<Vec<RotatedWindow>>,
}
#[derive(Clone, Copy)]
pub(crate) struct RotatedWindow {
    pub rect: Rect,
    pub y0: u32,
    pub y1: u32,
}
#[cfg(not(target_arch = "wasm32"))]
const ROTATION_SCRATCH_LIMIT: usize = 64 * 1024 * 1024;
#[cfg(not(target_arch = "wasm32"))]
fn span_bytes(rows: (u32, u32), row_bytes: usize) -> Option<usize> {
    ((rows.1 - rows.0) as usize).checked_mul(row_bytes)
}
#[cfg(not(target_arch = "wasm32"))]
fn rotated_window_fits(
    coords: &ImageCoordinates,
    rect: Rect,
    row_bytes: usize,
) -> Option<(u32, u32)> {
    let rows = coords.source_texel_rows(rect)?;
    let bytes = span_bytes(rows, row_bytes)?;
    (bytes <= ROTATION_SCRATCH_LIMIT).then_some(rows)
}
#[cfg(not(target_arch = "wasm32"))]
fn max_rotated_extent(limit: u32, mut fits: impl FnMut(u32) -> bool) -> u32 {
    if limit == 0 || !fits(1) {
        return 0;
    }
    let mut best = 1u32;
    let mut lo = 1u32;
    let mut hi = limit;
    while lo <= hi {
        let mid = lo + (hi - lo) / 2;
        if fits(mid) {
            best = mid;
            lo = mid + 1;
        } else if mid == 0 {
            break;
        } else {
            hi = mid - 1;
        }
    }
    best
}
/// Full footprint when it fits. Otherwise strips, or tiles when one device row
/// already crosses more source rows than the scratch can hold. Tiles advance
/// by their own height so the next strip does not reread the same rows per pixel.
#[cfg(not(target_arch = "wasm32"))]
fn partition_rotated(
    coords: &ImageCoordinates,
    bounds: Rect,
    row_bytes: usize,
) -> Option<Vec<RotatedWindow>> {
    let mut windows = Vec::new();
    let mut y = bounds.y;
    let bottom = bounds.checked_bottom()?;
    let right_edge = bounds.checked_right()?;
    while y < bottom {
        let remaining_h = (bottom - y) as u32;
        let full = Rect::new(bounds.x, y, bounds.w, remaining_h);
        if let Some((y0, y1)) = rotated_window_fits(coords, full, row_bytes) {
            windows.push(RotatedWindow { rect: full, y0, y1 });
            break;
        }
        let strip_h = max_rotated_extent(remaining_h, |h| {
            rotated_window_fits(coords, Rect::new(bounds.x, y, bounds.w, h), row_bytes).is_some()
        });
        if strip_h >= 1 {
            let rect = Rect::new(bounds.x, y, bounds.w, strip_h);
            let (y0, y1) = rotated_window_fits(coords, rect, row_bytes)?;
            windows.push(RotatedWindow { rect, y0, y1 });
            y += strip_h as i32;
            continue;
        }
        let remaining_w = (right_edge - bounds.x) as u32;
        let tile_w = max_rotated_extent(remaining_w, |w| {
            rotated_window_fits(coords, Rect::new(bounds.x, y, w, 1), row_bytes).is_some()
        });
        if tile_w == 0 {
            return None;
        }
        let tile_h = max_rotated_extent(remaining_h, |h| {
            rotated_window_fits(coords, Rect::new(bounds.x, y, tile_w, h), row_bytes).is_some()
        })
        .max(1);
        let mut x = bounds.x;
        while x < right_edge {
            let w = ((right_edge - x) as u32).min(tile_w);
            let h = ((bottom - y) as u32).min(tile_h);
            let rect = Rect::new(x, y, w, h);
            if let Some((y0, y1)) = rotated_window_fits(coords, rect, row_bytes) {
                windows.push(RotatedWindow { rect, y0, y1 });
            } else {
                // An individual tile did not fit. Use the complete scanline
                // path instead of skipping the rest of its output rectangle.
                return None;
            }
            x += w as i32;
        }
        y += tile_h as i32;
    }
    Some(windows)
}
/// Gradient or solid sampling that does not touch a streamed image cache.
/// Scanline workers can share it. Image rows and mesh fills stay on the
/// calling thread.
pub(crate) enum SharedPaint<'a> {
    Solid(Pixel),
    Gradient {
        opacity: f32,
        base: Pixel,
        coordinates: &'a GradientCoordinates,
        stops: &'a [(f64, Pixel)],
        byte_stops: &'a [[f32; 4]],
        ramp: Option<&'a crate::gradient_color::Ramp>,
    },
}

fn byte_gradient(
    coordinates: &GradientCoordinates,
    stops: &[[f32; 4]],
    opacity: f32,
    device: Point,
) -> Option<Pixel> {
    let (left, right, k) = coordinates.locate(device)?;
    let value = if left == right {
        stops[left]
    } else {
        std::array::from_fn(|c| (stops[right][c] - stops[left][c]).mul_add(k, stops[left][c]))
    };
    Some(Pixel(value.map(|v| (v * opacity).round_ties_even() / 255.)))
}

impl SharedPaint<'_> {
    // Interpolate the same quantized stops as the scalar byte painter.
    // Interpolating normalized floats first moves exact half-code ties.
    pub(crate) fn at_rgba8(&self, device: Point) -> Pixel {
        if let Self::Gradient {
            coordinates,
            byte_stops,
            opacity,
            ramp: None,
            ..
        } = self
            && let Some(pixel) = byte_gradient(coordinates, byte_stops, *opacity, device)
        {
            return pixel;
        }
        self.at(device).rgba8_quantized()
    }

    pub(crate) fn at(&self, device: crate::math::Point) -> Pixel {
        match self {
            Self::Solid(pixel) => *pixel,
            Self::Gradient {
                opacity,
                base,
                coordinates,
                stops,
                ramp,
                ..
            } => {
                let color = match coordinates.locate(device) {
                    None => *base,
                    Some((left, right, k)) => {
                        if left == right {
                            stops[left].1
                        } else if let Some(ramp) = ramp {
                            ramp.sample(left, right, k)
                        } else {
                            let a = stops[left].1;
                            let b = stops[right].1;
                            Pixel(std::array::from_fn(|c| a.0[c] + (b.0[c] - a.0[c]) * k))
                        }
                    }
                };
                color.opacity(*opacity)
            }
        }
    }
}

impl Sampler {
    pub fn solid(&self) -> Option<Pixel> {
        (self.kind == "solid").then(|| self.base.opacity(self.opacity))
    }
    pub(crate) fn shared_paint(&self) -> Option<SharedPaint<'_>> {
        if self.image.is_some() || self.mesh_sampler.is_some() {
            return None;
        }
        if let Some(coordinates) = &self.gradient_coordinates {
            return Some(SharedPaint::Gradient {
                opacity: self.opacity,
                base: self.base,
                coordinates,
                stops: &self.stops,
                byte_stops: &self.byte_stops,
                ramp: self.color_ramp.as_deref(),
            });
        }
        Some(SharedPaint::Solid(self.base.opacity(self.opacity)))
    }
    /// Apply authored image adjustments to a sampled premultiplied texel:
    /// unpremultiply (the shader adjusts straight RGB), run the ported math in
    /// the texel's storage domain, premultiply again.
    fn adjusted(&self, pixel: Pixel) -> Pixel {
        let Some((adjust, linear)) = &self.adjust else {
            return pixel;
        };
        let alpha = pixel.0[3];
        if alpha <= 0. {
            return pixel;
        }
        let straight = [pixel.0[0] / alpha, pixel.0[1] / alpha, pixel.0[2] / alpha];
        let straight = if *linear {
            adjust.apply_linear(straight)
        } else {
            adjust.apply_srgb(straight)
        };
        Pixel([
            straight[0] * alpha,
            straight[1] * alpha,
            straight[2] * alpha,
            alpha,
        ])
    }
    pub fn solid_rgba8(&self) -> Option<Pixel> {
        (self.kind == "solid").then(|| premultiply_byte_color(self.base, self.opacity))
    }
    pub fn new(
        p: &Paint,
        n: &Node,
        m: Transform,
        samples: Rect,
        images: &mut Images,
    ) -> Result<Self, String> {
        Self::with_sketch_bitmap(p, n, m, samples, images, false, None)
    }
    pub(crate) fn with_sketch_bitmap(
        p: &Paint,
        n: &Node,
        m: Transform,
        samples: Rect,
        images: &mut Images,
        sketch_bitmap: bool,
        motion_axis: Option<u8>,
    ) -> Result<Self, String> {
        if !p.opacity.is_finite() || !p.angle.is_finite() {
            return Err("Invalid paint".into());
        }
        let mut stops = p
            .stops
            .iter()
            .map(|s| {
                Ok((
                    s.offset,
                    crate::color::pixel(images.settings, &s.color, 1.)?,
                ))
            })
            .collect::<Result<Vec<_>, String>>()?;
        if stops.iter().any(|s| !s.0.is_finite()) {
            return Err("Invalid gradient stop".into());
        }
        stops.sort_by(|a, b| a.0.total_cmp(&b.0));
        let (image, first_sketch_mip) = if p.kind == "image" {
            let uri = p.image.as_deref().ok_or("Image fill has no asset")?;
            let ordinary = |images: &mut Images| -> Result<(Option<SampleImage>, bool), String> {
                let base = images.image(uri)?;
                // Coordinate compilation and surface must agree on the level, so
                // the selection stays inside the same pure geometry the exported
                // grid compilers use.
                let level = if n.paint_projection.is_some() {
                    0
                } else if images.mips_enabled() {
                    image_mip_level(
                        samples,
                        m,
                        [n.width, n.height],
                        [base.rect.w, base.rect.h],
                        p,
                    )?
                    .min(crate::image_mipmap::mip_levels([base.rect.w, base.rect.h]) - 1)
                } else if sketch_bitmap && images.settings.is_none() && uri.starts_with("data:") {
                    sketch_bitmap_mip_level(
                        samples,
                        m,
                        [n.width, n.height],
                        [base.rect.w, base.rect.h],
                        p,
                    )?
                } else {
                    0
                };
                let first_sketch_mip = sketch_bitmap
                    && !images.mips_enabled()
                    && images.settings.is_none()
                    && level == 1;
                // Level zero is the admitted base we already hold. Only reuse inline
                // data here so file-backed assets still go through source resolution.
                let selected = if level == 0 && uri.starts_with("data:") {
                    base
                } else {
                    images.image_at_selected_level(uri, level)?
                };
                Ok((Some(SampleImage::Surface(selected)), first_sketch_mip))
            };
            #[cfg(not(target_arch = "wasm32"))]
            {
                if crate::source_bitmap_pixels::is_source(uri) && !images.mips_enabled() {
                    let asset = images
                        .source
                        .as_ref()
                        .ok_or("Sketch source bitmap is not open")?
                        .resolve(uri)?;
                    // The large-document editor keeps its PNG in the owned
                    // source directory. Use the same admitted shrink policy
                    // as an inline Sketch bitmap before choosing streamed rows.
                    let level = if n.paint_projection.is_some() {
                        0
                    } else if sketch_bitmap && images.settings.is_none() {
                        sketch_bitmap_mip_level(samples, m, [n.width, n.height], asset.size(), p)?
                    } else {
                        0
                    };
                    if level > 0 {
                        (
                            Some(SampleImage::Surface(
                                images.image_at_selected_level(uri, level)?,
                            )),
                            level == 1,
                        )
                    } else if let Some(rows) = asset.raw(images.settings)? {
                        (Some(SampleImage::Rows(rows)), false)
                    } else {
                        ordinary(images)?
                    }
                } else {
                    ordinary(images)?
                }
            }
            #[cfg(target_arch = "wasm32")]
            ordinary(images)?
        } else {
            (None, false)
        };
        let image_coordinates = image
            .as_ref()
            .map(|image| {
                ImageCoordinates::new(p, [n.width, n.height], m, samples, image.size()).map(
                    |coords| {
                        coords
                            .with_projection(n.copied_paint_projection())
                            .with_sketch_magnification(
                                m,
                                sketch_bitmap
                                    && !images.mips_enabled()
                                    && images.settings.is_none()
                                    && p.image
                                        .as_deref()
                                        .is_some_and(|uri| uri.starts_with("data:"))
                                    && p.adjust.is_none(),
                            )
                            .with_sketch_motion_phase(
                                m,
                                if p.adjust.is_none()
                                    && images.settings.is_none()
                                    && p.image
                                        .as_deref()
                                        .is_some_and(|uri| uri.starts_with("data:"))
                                    && !images.mips_enabled()
                                {
                                    motion_axis
                                } else {
                                    None
                                },
                            )
                    },
                )
            })
            .transpose()?;
        let sketch_png_footprint = first_sketch_mip
            && images.sketch_png_footprint
            && image_coordinates
                .as_ref()
                .is_some_and(ImageCoordinates::sketch_small_residual_shrink);
        let [a, _, _, d, x, y] = m.0;
        let integer = |v: f64| (v - v.round()).abs() <= 1e-9;
        let raster_extent = |v: f64| if integer(v) { v.round() } else { v.ceil() };
        let sketch_png_raster_size = (sketch_png_footprint
            && p.fit == "stretch"
            && a > 0.
            && d > 0.
            && integer(x)
            && integer(y))
        .then(|| [raster_extent(n.width * a), raster_extent(n.height * d)])
        .filter(|size| size.iter().all(|&axis| axis.is_finite() && axis >= 2.));
        let gradient_coordinates =
            if matches!(p.kind.as_str(), "linear" | "radial" | "angular" | "diamond") {
                Some(
                    GradientCoordinates::new(p, [n.width, n.height], m, samples)?
                        .with_projection(n.copied_paint_projection()),
                )
            } else {
                None
            };
        let mesh_sampler = if p.kind == "mesh" {
            Some(crate::mesh_gradient::MeshSampler::new(
                p,
                images.settings,
                [n.width, n.height],
                m,
                samples,
                n.copied_paint_projection(),
            )?)
        } else {
            None
        };
        // Preserve validation even for constant paints without coordinate fields.
        m.inverse_composed(samples)?;
        p.transform.map(|m| m.inverse()).transpose()?;
        Ok(Self {
            gradient_coordinates,
            color_ramp: crate::gradient_color::Ramp::new(p, images.settings)?,
            mesh_sampler,
            image_coordinates,
            sketch_cover_fill_footprint: false,
            sketch_png_footprint,
            sketch_png_raster_size,
            linear_sampling: images.settings.is_some(),
            encoded_texels: images.settings.is_none(),
            kind: p.kind.clone(),
            base: crate::color::pixel(images.settings, &p.color, 1.)?,
            byte_stops: stops
                .iter()
                .map(|(_, p)| p.0.map(|v| (v * 255.).round_ties_even()))
                .collect(),
            stops,
            image,
            opacity: p.opacity.clamp(0., 1.) as f32,
            adjust: p
                .adjust
                .filter(|a| !a.is_identity())
                // Encoded Display P3 texels use the sRGB transfer curve; running
                // the linear adjustment on them brightens by ~113/255.
                .map(|a| (a, images.settings.is_some_and(|s| !s.uses_encoded_p3()))),
            rotated_windows: None,
        })
    }
    pub(crate) fn with_sketch_cover_fill_footprint(mut self, enabled: bool) -> Self {
        self.sketch_cover_fill_footprint = enabled;
        self
    }
    pub(crate) fn prepare_sampled(
        &mut self,
        _paint: &Paint,
        bounds: Rect,
        floating: bool,
    ) -> Result<(), String> {
        self.linear_sampling |= floating;
        self.rotated_windows = self.plan_rotated_windows(bounds);
        Ok(())
    }
    pub(crate) fn take_rotated_windows(&mut self) -> Option<Vec<RotatedWindow>> {
        self.rotated_windows.take()
    }
    pub(crate) fn cover_rotated_rows(
        &self,
        y0: u32,
        y1: u32,
        budget: &crate::memory::Budget,
    ) -> Result<(), String> {
        match &self.image {
            #[cfg(not(target_arch = "wasm32"))]
            Some(SampleImage::Rows(rows)) => rows.cover_rows_with_budget(y0, y1, budget),
            _ => {
                let _ = (y0, y1, budget);
                Ok(())
            }
        }
    }
    fn plan_rotated_windows(&self, bounds: Rect) -> Option<Vec<RotatedWindow>> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            let (Some(SampleImage::Rows(rows)), Some(coords)) =
                (&self.image, &self.image_coordinates)
            else {
                return None;
            };
            if bounds.empty() || !coords.device_x_moves_source_y() {
                return None;
            }
            let row_bytes = rows.width as usize * 4;
            return partition_rotated(coords, bounds, row_bytes);
        }
        #[cfg(target_arch = "wasm32")]
        {
            let _ = bounds;
            None
        }
    }
    /// Coverage-weighted average for an axis-aligned image sample whose
    /// device pixel covers about two source texels on both axes.
    ///
    /// Centre bilinear and a 2×2 box agree when the scale is exactly 2. A
    /// rounded half frame (an odd source such as 749 placed at half size) is
    /// not that lattice: the centre tap and the pixel footprint then diverge.
    /// Sketch Fill is `cover` and Fit is `contain`; both use one uniform
    /// scale, so a half-size placement is the same band as stretch. Device
    /// zoom is the scale, so a CSS half view at DPR 2 stays a 1:1 copy.
    /// The imported Sketch cover fill also integrates smaller source footprints.
    /// Other magnification and minification ratios keep the historical tap.
    /// Unmanaged texels are averaged as encoded bytes. Managed texels are
    /// averaged in the linear values already stored for them. Image
    /// adjustments and pattern tiles stay on the historical tap. Contain
    /// letterbox texels contribute zero and divide by the full footprint, so
    /// the margin stays transparent.
    fn half_scale_stretch(&self, image: &SampleImage, device: Point) -> Option<Pixel> {
        let coords = self.image_coordinates.as_ref()?;
        if self.adjust.is_some()
            || coords.projection.is_some()
            || coords.pattern.is_some()
            || coords.paint_inverse.is_some()
            || !matches!(coords.fit.as_str(), "stretch" | "cover" | "contain")
        {
            return None;
        }
        let m = coords.inverse.0;
        if m[1] != 0. || m[2] != 0. {
            return None;
        }
        let x0 = device.x.floor();
        let y0 = device.y.floor();
        if !x0.is_finite() || !y0.is_finite() || device.x == x0 || device.y == y0 {
            return None;
        }
        let e00 = coords.linear_point(Point::new(x0, y0));
        let e10 = coords.linear_point(Point::new(x0 + 1., y0));
        let e01 = coords.linear_point(Point::new(x0, y0 + 1.));
        let e11 = coords.linear_point(Point::new(x0 + 1., y0 + 1.));
        if ![e00.x, e00.y, e10.x, e10.y, e01.x, e01.y, e11.x, e11.y]
            .iter()
            .all(|v| v.is_finite())
            || (e01.x - e00.x).abs() > 1e-6
            || (e11.x - e10.x).abs() > 1e-6
            || (e10.y - e00.y).abs() > 1e-6
            || (e11.y - e01.y).abs() > 1e-6
        {
            return None;
        }
        let sx = (e10.x - e00.x).abs();
        let sy = (e01.y - e00.y).abs();
        let minimum = if self.sketch_cover_fill_footprint {
            1.3
        } else {
            1.5
        };
        if !(minimum..2.5).contains(&sx) || !(minimum..2.5).contains(&sy) {
            return None;
        }
        let (x_lo, x_hi) = if e00.x <= e10.x {
            (e00.x, e10.x)
        } else {
            (e10.x, e00.x)
        };
        let (y_lo, y_hi) = if e00.y <= e01.y {
            (e00.y, e01.y)
        } else {
            (e01.y, e00.y)
        };
        let [iw, ih] = image.size();
        let y_start = y_lo.floor().max(0.) as i32;
        let y_end = y_hi.ceil().min(f64::from(ih)) as i32;
        let x_start = x_lo.floor().max(0.) as i32;
        let x_end = x_hi.ceil().min(f64::from(iw)) as i32;
        if y_end < y_start || x_end < x_start || y_end - y_start > 4 || x_end - x_start > 4 {
            return None;
        }
        let mut sum = [0f64; 4];
        let mut weight = 0f64;
        for ty in y_start..y_end {
            let yb = f64::from(ty);
            let wy = y_hi.min(yb + 1.) - y_lo.max(yb);
            if wy <= 0. {
                continue;
            }
            for tx in x_start..x_end {
                let xb = f64::from(tx);
                let wx = x_hi.min(xb + 1.) - x_lo.max(xb);
                if wx <= 0. {
                    continue;
                }
                let w = wx * wy;
                let texel = image.at(tx, ty);
                for (channel, value) in sum.iter_mut().zip(texel.0) {
                    let sample = if self.encoded_texels {
                        f64::from((value * 255.).round_ties_even())
                    } else {
                        f64::from(value)
                    };
                    *channel += sample * w;
                }
                weight += w;
            }
        }
        let full = (x_hi - x_lo) * (y_hi - y_lo);
        if weight <= 0. || full <= 0. {
            return Some(Pixel::default());
        }
        // Stretch and cover footprints lie in the image, so the in-bounds
        // weight is the footprint. Contain's letterbox is empty texels:
        // dividing by the full footprint keeps that margin transparent.
        let denom = if coords.fit == "contain" {
            full
        } else {
            weight
        };
        Some(Pixel(sum.map(|value| {
            let averaged = value / denom;
            if self.encoded_texels {
                averaged.round().clamp(0., 255.) as f32 / 255.
            } else {
                averaged as f32
            }
        })))
    }
    pub fn at_rgba8(&self, device: Point) -> Pixel {
        let Some(image) = &self.image else {
            if self.kind == "mesh" || self.color_ramp.is_some() {
                let sampled = self.at(device);
                return Pixel(sampled.0.map(|v| (v * 255.).round_ties_even() / 255.));
            }
            if self.stops.is_empty()
                || !matches!(
                    self.kind.as_str(),
                    "linear" | "radial" | "angular" | "diamond"
                )
            {
                return self.at(device);
            }
            return self
                .gradient_coordinates
                .as_ref()
                .and_then(|g| byte_gradient(g, &self.byte_stops, self.opacity, device))
                .unwrap_or_else(|| self.at(device));
        };
        if let Some(filtered) = self.half_scale_stretch(image, device) {
            let opacity = if self.adjust.is_some() {
                1.
            } else {
                self.opacity
            };
            let sampled = Pixel(
                filtered
                    .0
                    .map(|v| ((v * 255.) * opacity).round_ties_even() / 255.),
            );
            if self.adjust.is_none() {
                return sampled;
            }
            let adjusted = self.adjusted(sampled);
            return Pixel(
                adjusted
                    .0
                    .map(|v| ((v * 255.) * self.opacity).round_ties_even() / 255.),
            );
        }
        let Some([x, y]) = self
            .image_coordinates
            .as_ref()
            .and_then(|c| c.byte_index_at(device))
        else {
            return Pixel::default();
        };
        let opacity = if self.adjust.is_some() {
            1.
        } else {
            self.opacity
        };
        let sampled = match image {
            SampleImage::Surface(image) => image.sample_rgba8_index(x, y, opacity),
            #[cfg(not(target_arch = "wasm32"))]
            SampleImage::Rows(image) => {
                crate::blend::sample_rgba8_index_from(x, y, opacity, |x, y| image.at(x, y))
            }
        };
        if self.adjust.is_none() {
            return sampled;
        }
        // Byte path: adjustments run on the unpremultiplied f32 texel, then
        // paint opacity re-quantizes once, mirroring the sampling boundary.
        let adjusted = self.adjusted(sampled);
        Pixel(
            adjusted
                .0
                .map(|v| ((v * 255.) * self.opacity).round_ties_even() / 255.),
        )
    }
    fn sample_sketch_png_mip(&self, image: &SampleImage, point: Point) -> Option<Pixel> {
        let [w, h] = image.size();
        let footprint = |position: f64, extent: u32| {
            let center = (position - 0.5).round();
            // Preserve the established edge and partial-coverage sampling.
            if center < 2. || center + 2. >= f64::from(extent) {
                return None;
            }
            let delta = position - 0.5 - center;
            let left = 0.5 * (0.5 - delta).powi(2);
            let right = 0.5 * (0.5 + delta).powi(2);
            Some((center as i32 - 1, [left, 1. - (left + right), right]))
        };
        let (mut x, original_x) = footprint(point.x, w)?;
        let (mut y, original_y) = footprint(point.y, h)?;
        let mut wx = [original_x[0], original_x[1], original_x[2], 0., 0.];
        let mut wy = [original_y[0], original_y[1], original_y[2], 0., 0.];
        if let Some([width, height]) = self.sketch_png_raster_size {
            let axis_weights = |coordinate: f64, texture: u32, raster: f64| {
                // Sketch fits the mip's end centres to a rounded intermediate
                // raster before resolving the fractional destination extent.
                // The fractional phase is quantized to eighths, as measured
                // by sweeping the same image across export widths.
                const MIX: [f64; 9] = [
                    0.,
                    1. / 16.,
                    2. / 16.,
                    4. / 16.,
                    0.5,
                    12. / 16.,
                    14. / 16.,
                    15. / 16.,
                    1.,
                ];
                let q = (coordinate * raster / f64::from(texture) - 0.5).clamp(0., raster - 1.);
                let left = q.floor();
                let fraction = MIX[((q - left) * 8.).round() as usize];
                let scale = f64::from(texture - 1) / (raster - 1.);
                let (start, first) = footprint((left + fraction.floor()) * scale + 0.5, texture)?;
                let mut result = [first[0], first[1], first[2], 0., 0.];
                if fraction > 0. && fraction < 1. {
                    let (next, second) = footprint((left + 1.) * scale + 0.5, texture)?;
                    let offset = (next - start) as usize;
                    if offset > 2 {
                        return None;
                    }
                    for weight in &mut result {
                        *weight *= 1. - fraction;
                    }
                    for (weight, next) in result[offset..].iter_mut().zip(second) {
                        *weight += next * fraction;
                    }
                }
                Some((start, result))
            };
            if let (Some(horizontal), Some(vertical)) = (
                axis_weights(point.x, w, width),
                axis_weights(point.y, h, height),
            ) {
                (x, wx) = horizontal;
                (y, wy) = vertical;
            }
        }
        // Merge the separable weights before fetching texels so the
        // intermediate raster never needs a surface.
        let mut sum = [0.; 4];
        for (j, wy) in wy.into_iter().enumerate() {
            if wy == 0. {
                continue;
            }
            for (i, wx) in wx.into_iter().enumerate() {
                if wx == 0. {
                    continue;
                }
                let weight = wx * wy;
                let pixel = image.at(x + i as i32, y + j as i32);
                for (out, value) in sum.iter_mut().zip(pixel.0) {
                    *out += weight * f64::from(value);
                }
            }
        }
        Some(Pixel(sum.map(|c| c as f32)))
    }

    pub fn at(&self, device: Point) -> Pixel {
        if let Some(image) = &self.image {
            if let Some(filtered) = self.half_scale_stretch(image, device) {
                return self.adjusted(filtered).opacity(self.opacity);
            }
        }
        let color = if let Some(image) = &self.image {
            match self.image_coordinates.as_ref().and_then(|c| c.at(device)) {
                None => Pixel::default(),
                Some(q) => {
                    let filtered = self
                        .sketch_png_footprint
                        .then(|| self.sample_sketch_png_mip(image, q))
                        .flatten();
                    let sampled = if let Some(filtered) = filtered {
                        filtered
                    } else if self.linear_sampling {
                        crate::blend::sample_linear_from(q.x, q.y, |x, y| image.at(x, y))
                    } else {
                        crate::blend::sample_from(q.x, q.y, |x, y| image.at(x, y))
                    };
                    self.adjusted(sampled)
                }
            }
        } else if let Some(g) = &self.gradient_coordinates {
            match g.locate(device) {
                None => self.base,
                Some((left, right, k)) => {
                    if left == right {
                        self.stops[left].1
                    } else if let Some(ramp) = &self.color_ramp {
                        ramp.sample(left, right, k)
                    } else {
                        let a = self.stops[left].1;
                        let b = self.stops[right].1;
                        Pixel(std::array::from_fn(|c| a.0[c] + (b.0[c] - a.0[c]) * k))
                    }
                }
            }
        } else if let Some(mesh) = &self.mesh_sampler {
            mesh.at_device(device)
        } else {
            self.base
        };
        color.opacity(self.opacity)
    }

    /// Axis-aligned image whose analytic sample is ordinary bilinear.
    /// Half-scale footprints, patterns, projections and sketch mip filters stay
    /// on [`Self::at`]. The returned value does not borrow this sampler.
    pub(crate) fn plain_linear_image(&self) -> Option<PlainLinearImage> {
        if self.adjust.is_some() || self.sketch_png_footprint {
            return None;
        }
        let coords = self.image_coordinates.as_ref()?;
        if coords.projection.is_some()
            || coords.pattern.is_some()
            || coords.paint_inverse.is_some()
            || coords.sketch_motion_phase.is_some()
            || !matches!(coords.fit.as_str(), "stretch" | "cover" | "contain")
        {
            return None;
        }
        let inverse = coords.inverse.0;
        if inverse[1] != 0. || inverse[2] != 0. {
            return None;
        }
        #[cfg_attr(target_arch = "wasm32", allow(irrefutable_let_patterns))]
        let SampleImage::Surface(image) = self.image.as_ref()? else {
            return None;
        };
        if image.rect.w == 0
            || image.rect.h == 0
            || image.rect.w as f64 != coords.image[0]
            || image.rect.h as f64 != coords.image[1]
            || coords
                .size
                .iter()
                .any(|value| !value.is_finite() || *value <= 0.)
        {
            return None;
        }
        let axis = |m: f64,
                    b: f64,
                    size: f64,
                    extent: f64,
                    placement: Option<(f64, f64)>|
         -> Option<PlainAxis> {
            let (ratio, inset, use_ratio) = match placement {
                Some((ratio, inset)) if ratio.is_finite() && ratio > 0. && inset.is_finite() => {
                    (ratio, inset, true)
                }
                Some(_) => return None,
                None => (1., 0., false),
            };
            (m.is_finite()
                && b.is_finite()
                && size.is_finite()
                && extent.is_finite()
                && extent > 0.)
                .then_some(PlainAxis {
                    m,
                    b,
                    size,
                    image: extent,
                    ratio,
                    inset,
                    use_ratio,
                })
        };
        let placement = coords.linear_placement;
        let x = axis(
            inverse[0],
            inverse[4],
            coords.size[0],
            coords.image[0],
            placement.map(|(ratio, inset)| (ratio, inset[0])),
        )?;
        let y = axis(
            inverse[3],
            inverse[5],
            coords.size[1],
            coords.image[1],
            placement.map(|(ratio, inset)| (ratio, inset[1])),
        )?;
        let stride = |axis: PlainAxis| (axis.q(1.) - axis.q(0.)).abs();
        let sx = stride(x);
        let sy = stride(y);
        if !sx.is_finite() || !sy.is_finite() {
            return None;
        }
        // Stay off the half-scale footprint, including a small margin so a
        // one-ulp difference between this derivative and a pixel-local
        // difference cannot select bilinear where the footprint filter runs.
        let minimum = if self.sketch_cover_fill_footprint {
            1.3
        } else {
            1.5
        };
        let near_band = |stride: f64| stride >= minimum - 1e-4 && stride < 2.5 + 1e-4;
        if near_band(sx) && near_band(sy) {
            return None;
        }
        Some(PlainLinearImage {
            image: Arc::clone(image),
            x,
            y,
            contain: coords.fit == "contain",
            integer_mag: coords.sketch_integer_magnification,
            linear: self.linear_sampling,
            opacity: self.opacity,
            cleared: Pixel::default().opacity(self.opacity),
        })
    }
}

#[derive(Clone, Copy)]
struct PlainAxis {
    m: f64,
    b: f64,
    size: f64,
    image: f64,
    ratio: f64,
    inset: f64,
    use_ratio: bool,
}

impl PlainAxis {
    fn q(self, device: f64) -> f64 {
        let local = self.m * device + self.b;
        if self.use_ratio {
            (local - self.inset) / self.ratio
        } else {
            local / self.size * self.image
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct PlainSample {
    pub empty: bool,
    pub center: f64,
    pub ix: i32,
    pub frac: f32,
    pub q_bits: u64,
}

/// Decoded bitmap plus the separable placement used to shade it.
/// `color` matches [`Sampler::at`] for every placement [`Sampler::plain_linear_image`] returns.
pub(crate) struct PlainLinearImage {
    image: Arc<Surface>,
    x: PlainAxis,
    y: PlainAxis,
    contain: bool,
    integer_mag: bool,
    linear: bool,
    opacity: f32,
    cleared: Pixel,
}

impl PlainLinearImage {
    pub(crate) fn surface(&self) -> &Arc<Surface> {
        &self.image
    }

    pub(crate) fn plane_key(&self, fract_x: u64, fract_y: u64) -> crate::image_plane::PlaneKey {
        crate::image_plane::PlaneKey {
            fract_x,
            fract_y,
            opacity: self.opacity.to_bits(),
            contain: self.contain,
            integer_mag: self.integer_mag,
            linear: self.linear,
            x_ratio_mode: self.x.use_ratio,
            y_ratio_mode: self.y.use_ratio,
            x_m: self.x.m.to_bits(),
            x_size: self.x.size.to_bits(),
            x_image: self.x.image.to_bits(),
            x_ratio: self.x.ratio.to_bits(),
            x_inset: self.x.inset.to_bits(),
            y_m: self.y.m.to_bits(),
            y_size: self.y.size.to_bits(),
            y_image: self.y.image.to_bits(),
            y_ratio: self.y.ratio.to_bits(),
            y_inset: self.y.inset.to_bits(),
        }
    }

    pub(crate) fn x_sample(&self, device: f64) -> PlainSample {
        self.sample_axis(self.x, device)
    }

    pub(crate) fn y_sample(&self, device: f64) -> PlainSample {
        self.sample_axis(self.y, device)
    }

    #[cfg(test)]
    pub(crate) fn color(&self, x: f64, y: f64) -> Pixel {
        self.pixel(&self.x_sample(x), &self.y_sample(y))
    }

    fn sample_axis(&self, axis: PlainAxis, device: f64) -> PlainSample {
        let q = axis.q(device);
        let q_bits = q.to_bits();
        if !q.is_finite() || (self.contain && (q < 0. || q >= axis.image)) {
            return PlainSample {
                empty: true,
                center: 0.,
                ix: 0,
                frac: 0.,
                q_bits,
            };
        }
        let mut center = q.clamp(0.5, axis.image - 0.5);
        if self.integer_mag {
            center = center.floor() + 0.5;
        }
        let shifted = center - 0.5;
        PlainSample {
            empty: false,
            center,
            ix: shifted.floor() as i32,
            frac: (shifted - shifted.floor()) as f32,
            q_bits,
        }
    }

    #[inline(always)]
    pub(crate) fn pixel(&self, x: &PlainSample, y: &PlainSample) -> Pixel {
        if x.empty || y.empty {
            return self.cleared;
        }
        if self.linear {
            self.sample_linear(x, y)
        } else {
            crate::blend::sample_from(x.center, y.center, |sx, sy| self.texel(sx, sy))
                .opacity(self.opacity)
        }
    }

    #[inline(always)]
    fn sample_linear(&self, x: &PlainSample, y: &PlainSample) -> Pixel {
        let p = [
            self.texel(x.ix, y.ix),
            self.texel(x.ix + 1, y.ix),
            self.texel(x.ix, y.ix + 1),
            self.texel(x.ix + 1, y.ix + 1),
        ];
        Pixel(std::array::from_fn(|channel| {
            crate::sampling::bilinear_finite(
                [
                    p[0].0[channel],
                    p[1].0[channel],
                    p[2].0[channel],
                    p[3].0[channel],
                ],
                x.frac,
                y.frac,
            )
        }))
        .opacity(self.opacity)
    }

    #[inline(always)]
    fn texel(&self, x: i32, y: i32) -> Pixel {
        self.image
            .rect
            .index(x, y)
            .map_or(Pixel::default(), |index| self.image.pixels[index])
    }
}
pub fn solid_rgba8(color: &str, opacity: f32) -> Result<Pixel, String> {
    Ok(premultiply_byte_color(Pixel::hex(color, 1.)?, opacity))
}
fn premultiply_byte_color(color: Pixel, opacity: f32) -> Pixel {
    Pixel(
        color.0.map(|v| {
            ((v * 255.).round_ties_even() * opacity.clamp(0., 1.)).round_ties_even() / 255.
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_gradient_spread_methods_wrap_and_reflect_parameters() {
        assert_eq!(spread_parameter(0.25, GradientSpread::Pad), 0.25);
        assert_eq!(spread_parameter(1.25, GradientSpread::Pad), 1.);
        assert_eq!(spread_parameter(-0.25, GradientSpread::Pad), 0.);
        assert_eq!(spread_parameter(-1.25, GradientSpread::Repeat), 0.75);
        assert_eq!(spread_parameter(1., GradientSpread::Repeat), 0.);
        assert!((spread_parameter(1.225, GradientSpread::Repeat) - 0.225).abs() < 1e-12);
        assert_eq!(spread_parameter(-1.25, GradientSpread::Reflect), 0.75);
        assert!((spread_parameter(1.225, GradientSpread::Reflect) - 0.775).abs() < 1e-12);
        assert_eq!(spread_parameter(-0.25, GradientSpread::Reflect), 0.25);
        assert_eq!(spread_parameter(2., GradientSpread::Reflect), 0.);
        let paint: Paint = serde_json::from_value(serde_json::json!({
            "kind": "linear",
            "color": "#000000",
            "angle": 0,
            "spreadMethod": "repeat",
            "stops": [{"offset": 0, "color": "#000000"}, {"offset": 1, "color": "#ffffff"}]
        }))
        .unwrap();
        assert!(
            crate::fixed_gradient::FixedGradient::new(
                &paint,
                Transform([1., 0., 0., 1., 0., 0.]),
                [10., 10.],
                Rect::new(0, 0, 10, 10),
            )
            .unwrap()
            .is_none(),
            "non-pad spread must use the unclamped parameter path"
        );
    }

    fn fields_match_dense(
        rect: Rect,
        matrix: Transform,
        size: [f64; 2],
        image: [u32; 2],
        paint: &Paint,
        sample: Option<usize>,
        origin: [i32; 2],
    ) {
        let dense = image_sampling_grid_placed(rect, matrix, size, image, paint, sample, 0, origin)
            .unwrap();
        let field = image_sampling_field_with_sketch_sampling(
            rect, matrix, size, image, paint, sample, 0, origin, false, None,
        )
        .unwrap();
        assert_eq!(
            field.get(3),
            Some(&-1.),
            "separable bitmap drag must keep compact axes"
        );
        let span = rect.w.max(rect.h) as usize;
        assert_eq!(field.len(), span * 8);
        assert!(field.len() < dense.len());
        for y in 0..rect.h as usize {
            for x in 0..rect.w as usize {
                let pixel = &dense[(y * rect.w as usize + x) * 4..][..4];
                let ax = &field[x * 4..][..4];
                let ay = &field[(span + y) * 4..][..4];
                assert_eq!((ax[3], ay[3]), (-1., -1.));
                if ax[2] == 0. || ay[2] == 0. {
                    assert_eq!(pixel, [-2., -2., 0., 0.], "x={x} y={y}");
                } else {
                    assert_eq!(pixel[0].to_bits(), ax[0].to_bits(), "cell x {x},{y}");
                    assert_eq!(pixel[1].to_bits(), ay[0].to_bits(), "cell y {x},{y}");
                    assert_eq!(pixel[2].to_bits(), ax[1].to_bits(), "frac x {x},{y}");
                    assert_eq!(pixel[3].to_bits(), ay[1].to_bits(), "frac y {x},{y}");
                }
            }
        }
    }

    #[test]
    fn large_bitmap_drag_field_matches_dense_grid() {
        let stretch: Paint = serde_json::from_value(serde_json::json!(
            {"kind":"image","fit":"stretch","color":"#ffffff"}
        ))
        .unwrap();
        let contain: Paint = serde_json::from_value(serde_json::json!(
            {"kind":"image","fit":"contain","color":"#ffffff"}
        ))
        .unwrap();
        let rect = Rect::new(17, 9, 960, 540);
        let matrix = Transform([1., 0., 0., 1., 17.25, 9.5]);
        let size = [960., 540.];
        let image = [2048, 1536];
        fields_match_dense(rect, matrix, size, image, &stretch, Some(0), [0, 0]);
        fields_match_dense(rect, matrix, size, image, &stretch, Some(2), [4, 7]);
        fields_match_dense(
            Rect::new(3, 5, 180, 140),
            Transform([1., 0., 0., 1., 3.125, 5.375]),
            [180., 140.],
            [64, 96],
            &contain,
            Some(1),
            [0, 0],
        );
        let base = image_sampling_field_with_sketch_sampling(
            rect,
            matrix,
            size,
            image,
            &stretch,
            Some(0),
            0,
            [0, 0],
            false,
            None,
        )
        .unwrap();
        let translated = image_sampling_field_with_sketch_sampling(
            Rect::new(18, 11, 960, 540),
            Transform([1., 0., 0., 1., 18.25, 11.5]),
            size,
            image,
            &stretch,
            Some(0),
            0,
            [0, 0],
            false,
            None,
        )
        .unwrap();
        assert_eq!(
            translated, base,
            "integer device translation keeps local bitmap addresses"
        );
        let fractional = image_sampling_field_with_sketch_sampling(
            rect,
            Transform([1., 0., 0., 1., 17.4, 9.5]),
            size,
            image,
            &stretch,
            Some(0),
            0,
            [0, 0],
            false,
            None,
        )
        .unwrap();
        assert_ne!(fractional, base);
        let rotated = Transform([0.6, 0.8, -0.8, 0.6, 4., 6.]);
        let small = Rect::new(0, 0, 12, 10);
        let dense = image_sampling_grid_with_sketch_sampling(
            small,
            rotated,
            [12., 10.],
            [32, 24],
            &stretch,
            Some(1),
            0,
            [0, 0],
            false,
            None,
        )
        .unwrap();
        let field = image_sampling_field_with_sketch_sampling(
            small,
            rotated,
            [12., 10.],
            [32, 24],
            &stretch,
            Some(1),
            0,
            [0, 0],
            false,
            None,
        )
        .unwrap();
        assert_eq!(field, dense);
        assert_ne!(field.get(3), Some(&-1.));
    }

    #[test]
    fn motion_bitmap_phase_keeps_native_replicated_stripe_taps_in_both_fields() {
        let paint: Paint = serde_json::from_value(serde_json::json!({
            "kind":"image","fit":"stretch","color":"#000000"
        }))
        .unwrap();
        for scale in [1, 2] {
            let x = scale * 128;
            let rect = Rect::new(x, scale * 96, 4, 3);
            let s = f64::from(scale);
            let matrix = Transform([s, 0., 0., s, 96. * s + 0.25, 64. * s + 0.375]);
            let args = (
                rect,
                matrix,
                [64., 64.],
                [64, 64],
                &paint,
                None,
                0,
                [0, 0],
                true,
                Some(0),
            );
            let (r, m, size, source, paint, phase, level, origin, sketch, axis) = args;
            let grid = image_sampling_grid_with_sketch_sampling(
                r, m, size, source, paint, phase, level, origin, sketch, axis,
            )
            .unwrap();
            let axes = image_sampling_axes_with_sketch_sampling(
                r, m, size, source, paint, phase, level, origin, sketch, axis,
            )
            .unwrap();
            // The quarter-device-pixel control places 7/8 of the stripe in
            // the first sample and 1/8 beyond the trailing edge, at both DPIs.
            assert_eq!([grid[0], grid[2]], [31., 0.875]);
            for i in 0..4 {
                assert_eq!(
                    [grid[i * 4], grid[i * 4 + 2]],
                    [axes[i * 4], axes[i * 4 + 1]]
                );
            }
            let trail = scale as usize * 4;
            assert_eq!([grid[trail], grid[trail + 2]], [32., 0.875]);
        }
    }

    #[test]
    fn affine_image_grid_matches_the_coordinate_point_chain() {
        let paints = [
            serde_json::json!({"kind":"image","fit":"stretch","color":"#ffffff"}),
            serde_json::json!({"kind":"image","fit":"stretch","color":"#ffffff","transform":[2.0,0.0,0.0,2.0,-0.45,-0.3]}),
            serde_json::json!({"kind":"image","fit":"cover","color":"#ffffff"}),
            serde_json::json!({"kind":"image","fit":"contain","color":"#ffffff"}),
            serde_json::json!({"kind":"image","fit":"stretch","color":"#ffffff","transform":[1.2,-0.15,0.2,0.9,0.05,-0.1]}),
        ];
        let matrices = [
            Transform([1., 0., 0., 1., 48.35, 36.125]),
            Transform([
                0.9902680687415704,
                0.13917310096006544,
                -0.13917310096006544,
                0.9902680687415704,
                151.2,
                92.8,
            ]),
            Transform([-0., 1., -1., 0., 20.5, -4.25]),
            Transform([1.5, 0., 0., 0.75, -12.125, 7.875]),
        ];
        let rects = [
            Rect::new(2, -3, 48, 36),
            Rect::new(54, 26, 96, 70),
            Rect::new(0, 0, 1, 1),
            Rect::new(-8, 4, 17, 13),
        ];
        for paint in &paints {
            let paint: Paint = serde_json::from_value(paint.clone()).unwrap();
            for matrix in matrices {
                for rect in rects {
                    for sample in [None, Some(0usize), Some(3)] {
                        for origin in [[0, 0], [4, -3]] {
                            for image in [[64u32, 40], [7, 7], [1, 5]] {
                                let actual = image_sampling_grid_with_sketch_sampling(
                                    rect,
                                    matrix,
                                    [120., 80.],
                                    image,
                                    &paint,
                                    sample,
                                    0,
                                    origin,
                                    false,
                                    None,
                                );
                                let expected = reference_image_grid(
                                    rect,
                                    matrix,
                                    [120., 80.],
                                    image,
                                    &paint,
                                    sample,
                                    origin,
                                );
                                match (actual, expected) {
                                    (Ok(actual), Ok(expected)) => {
                                        assert_eq!(actual.len(), expected.len());
                                        for (i, (left, right)) in
                                            actual.iter().zip(expected).enumerate()
                                        {
                                            assert_eq!(
                                                left.to_bits(),
                                                right.to_bits(),
                                                "index {i} fit {} rect {rect:?} image {image:?}",
                                                paint.fit
                                            );
                                        }
                                    }
                                    (Err(left), Err(right)) => assert_eq!(
                                        left, right,
                                        "fit {} rect {rect:?} image {image:?}",
                                        paint.fit
                                    ),
                                    (left, right) => panic!(
                                        "grid status diverged fit {} rect {rect:?} image {image:?}: {left:?} vs {right:?}",
                                        paint.fit
                                    ),
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    fn reference_image_grid(
        rect: Rect,
        matrix: Transform,
        size: [f64; 2],
        image: [u32; 2],
        paint: &Paint,
        sample: Option<usize>,
        origin: [i32; 2],
    ) -> Result<Vec<f32>, String> {
        let offset = match sample {
            Some(i) => *crate::fidelity::SAMPLE_OFFSETS
                .get(i)
                .ok_or("Invalid image sample index")?,
            None => (0.5, 0.5),
        };
        let coordinates = ImageCoordinates::new(paint, size, matrix, rect, image)?;
        let mut values =
            crate::sampling::coordinate_grid(rect, Rect::new(0, 0, image[0], image[1]), |x, y| {
                coordinates.at(Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1))
            })?;
        if origin != [0, 0] {
            for value in values.chunks_exact_mut(4) {
                if value[0] != -2. {
                    value[0] += origin[0] as f32;
                    value[1] += origin[1] as f32;
                }
            }
        }
        Ok(values)
    }

    #[test]
    fn prepared_linear_axes_match_original_point_chain_at_float_boundaries() {
        for fit in ["cover", "contain", "stretch"] {
            for inverse in [
                Transform::default(),
                Transform([
                    0.0078125,
                    1.9135106236677394e-18,
                    -1.9135106236677394e-18,
                    0.0078125,
                    8.775390625,
                    -0.21484375,
                ]),
                Transform([-0.75, 0.25, -0.125, 1.5, 10., -3.]),
                Transform([1e300, 0., -0., 1e-300, -0., 0.]),
            ] {
                for paint_inverse in [None, Some(Transform([0.7, -0., 0., -1.1, 0.2, 0.4]))] {
                    for size in [[1920., 1080.], [31., 19.], [1e-300, 1e300]] {
                        for image in [[1920., 1080.], [1., 1.], [4_294_967_295., 7.]] {
                            let coordinates = ImageCoordinates {
                                inverse,
                                projection: None,
                                paint_inverse,
                                size,
                                image,
                                fit: fit.into(),
                                pattern: None,
                                sketch_integer_magnification: false,
                                sketch_motion_phase: None,
                                linear_placement: ImageCoordinates::place_linear_image(
                                    paint_inverse,
                                    fit,
                                    size,
                                    image,
                                ),
                            };
                            for x in [
                                -2_147_483_648.,
                                -0.5,
                                -0.,
                                0.,
                                f64::from_bits(0.5f64.to_bits() - 1),
                                0.5,
                                f64::from_bits(0.5f64.to_bits() + 1),
                                2_147_483_646.875,
                            ] {
                                for y in [-1281.875, -0., 0.125, 0.5, 3480.875] {
                                    let point = coordinates.linear_point(Point::new(x, y));
                                    for (axis, q) in [point.x, point.y].into_iter().enumerate() {
                                        let actual = ImageLinearAxis::new(&coordinates, axis)
                                            .sample(Point::new(x, y));
                                        if !q.is_finite() {
                                            assert!(actual.is_none());
                                            continue;
                                        }
                                        let value = q.clamp(0.5, image[axis] - 0.5) - 0.5;
                                        let cell = value.floor();
                                        let region = if fit != "contain" {
                                            0
                                        } else if q < 0. {
                                            -1
                                        } else if q >= image[axis] {
                                            1
                                        } else {
                                            0
                                        };
                                        let expected = ImageAxisSample {
                                            cell,
                                            fraction: (value - cell) as f32,
                                            region,
                                        };
                                        assert!(
                                            actual.expect("finite axis").same_bits(&expected),
                                            "axis={axis}, fit={fit}, x={x}, y={y}, size={size:?}, image={image:?}"
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    fn png_uri(width: u32, height: u32) -> String {
        let mut buffer = Vec::new();
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_fn(width, height, |x, y| {
            image::Rgba([(x % 256) as u8, (y % 256) as u8, 128, 255])
        }))
        .write_to(
            &mut std::io::Cursor::new(&mut buffer),
            image::ImageFormat::Png,
        )
        .unwrap();
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(buffer)
        )
    }

    #[test]
    fn inline_sampler_keeps_the_admitted_base_and_selects_real_mips() {
        let uri = png_uri(8, 8);
        let mut images = Images::default();
        let base = images.image(&uri).unwrap();
        for (side, mips, level) in [(2, false, 0), (8, true, 0), (2, true, 2), (8, false, 0)] {
            images.set_mip_enabled(mips);
            let node: Node = serde_json::from_value(serde_json::json!({
                "id": "rect", "kind": "rectangle", "width": side, "height": side,
                "fills": [{"kind": "image", "fit": "stretch", "color": "#000000", "image": uri}]
            }))
            .unwrap();
            let sampler = Sampler::new(
                &node.fills[0],
                &node,
                Transform::default(),
                Rect::new(0, 0, side, side),
                &mut images,
            )
            .unwrap();
            let Some(SampleImage::Surface(chosen)) = sampler.image else {
                panic!("inline images must use a decoded surface");
            };
            if level == 0 {
                assert!(Arc::ptr_eq(&chosen, &base));
            } else {
                assert_eq!(images.resident_pixels(), 64 + 16 + 4);
                assert!(Arc::ptr_eq(&chosen, &images.image_at(&uri, level).unwrap()));
            }
        }
    }

    #[test]
    fn decoded_cache_pressure_reclaims_only_unborrowed_images() {
        let mut images = Images::default();
        images.set_color_settings(Some(crate::color::ColorSettings::default()));
        for width in 2048..2053 {
            let image = images.image(&png_uri(width, 1024)).unwrap();
            assert_eq!(image.rect.w, width);
            assert!(images.resident_pixels() <= 8_388_608);
        }
        // The fourth image needs a real eviction; the previous implementation
        // refused it even though all earlier borrowers had already returned.
        assert!(images.cache.len() < 5);
    }

    #[test]
    fn decoded_cache_pressure_preserves_borrowed_pixels_and_the_original_allowance() {
        let mut images = Images::default();
        images.set_color_settings(Some(crate::color::ColorSettings::default()));
        let held = images.image(&png_uri(2048, 1024)).unwrap();
        let before = held.pixels[0];
        drop(images.image(&png_uri(1024, 1024)).unwrap());
        let error = images.image(&png_uri(4096, 1792)).err().unwrap();
        assert!(error.contains("Decoded image budget exceeded"));
        assert_eq!(images.resident_pixels(), 2048 * 1024);
        assert_eq!(held.pixels[0], before);
        assert_eq!(images.cache.len(), 1);
        let weak = Arc::downgrade(&held);
        drop(held);
        assert!(images.image(&png_uri(4096, 1792)).is_err());
        assert!(weak.upgrade().is_some());
        assert_eq!(images.resident_pixels(), 2048 * 1024);
    }

    #[test]
    fn oversized_assets_fail_explicitly_instead_of_replacing_source_pixels() {
        // Admission itself needs no huge fixture or decode allocation.
        for (settings, width, height, resident) in [
            (None, 5000, 4000, 0),
            (Some(crate::color::ColorSettings::default()), 4096, 4096, 0),
            (None, 2, 1, 16_777_215),
            (None, 1, 1, usize::MAX),
        ] {
            let error = admit_image_pixels(width, height, settings, resident).unwrap_err();
            assert!(error.contains("without loss"), "{error}");
        }
        assert!(admit_image_pixels(4096, 4096, None, 0).is_ok());
        assert!(
            admit_image_pixels(4096, 2048, Some(crate::color::ColorSettings::default()), 0).is_ok()
        );
    }

    #[test]
    fn rejected_decode_does_not_consume_residency() {
        let uri = png_uri(2, 1);
        let mut images = Images::default();
        images.pixels = 16_777_215;
        assert!(
            images
                .image(&uri)
                .err()
                .expect("over-budget decode must fail")
                .contains("without loss")
        );
        assert_eq!(images.resident_pixels(), 16_777_215);
        assert!(images.cache.is_empty());
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut value = !0u32;
        for byte in bytes {
            value ^= *byte as u32;
            for _ in 0..8 {
                value = if value & 1 == 1 {
                    0xEDB8_8320 ^ (value >> 1)
                } else {
                    value >> 1
                };
            }
        }
        !value
    }

    fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
        out.extend((data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend(kind);
        out.extend(data);
        out.extend(crc32(&out[start..]).to_be_bytes());
    }

    /// 2×2 grey PNG whose deflate stream is stored rather than compressed, so
    /// two grey levels encode to exactly the same number of bytes.
    fn grey_uri(grey: u8) -> String {
        let raw = [0, grey, grey, 0, grey, grey];
        let (mut a, mut b) = (1u32, 0u32);
        for byte in raw {
            a = (a + byte as u32) % 65521;
            b = (b + a) % 65521;
        }
        let mut zlib = vec![0x78, 0x01, 0x01, 6, 0, 0xF9, 0xFF];
        zlib.extend(raw);
        zlib.extend(((b << 16) | a).to_be_bytes());
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png_chunk(&mut png, b"IHDR", &[0, 0, 0, 2, 0, 0, 0, 2, 8, 0, 0, 0, 0]);
        png_chunk(&mut png, b"IDAT", &zlib);
        png_chunk(&mut png, b"IEND", &[]);
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        )
    }

    fn asset(uri: &str) -> Asset {
        Asset {
            uri: Arc::from(uri),
            image: CachedImage {
                base: Arc::new(decode(uri, None, false, 0).unwrap().0),
                chain: Vec::new(),
            },
        }
    }

    #[test]
    fn an_address_reused_by_different_bytes_is_not_served_the_previous_asset() {
        let mut bytes = grey_uri(40).into_bytes();
        let mut images = Images::default();
        let first = images.image(std::str::from_utf8(&bytes).unwrap()).unwrap();
        let second = grey_uri(200);
        assert_eq!(bytes.len(), second.len());
        bytes.copy_from_slice(second.as_bytes());
        let reused = images.image(std::str::from_utf8(&bytes).unwrap()).unwrap();
        assert_eq!(
            reused.pixels,
            Images::default().image(&second).unwrap().pixels
        );
        assert_ne!(reused.pixels, first.pixels);
        assert_eq!(images.cache.len(), 2);
    }

    #[test]
    fn a_remembered_address_whose_asset_was_reclaimed_decodes_again() {
        let uri = png_uri(4, 4);
        let mut images = Images::default();
        let pixels = images.image(&uri).unwrap().pixels.clone();
        images.reclaim_unborrowed().unwrap();
        assert!(images.cache.is_empty());
        assert_eq!(images.resident_pixels(), 0);
        assert_eq!(images.image(&uri).unwrap().pixels, pixels);
        assert_eq!(images.cache.len(), 1);
        assert_eq!(images.resident_pixels(), 16);
    }

    #[test]
    fn a_decoded_asset_is_remembered_by_address() {
        let uri = png_uri(4, 4);
        let mut images = Images::default();
        assert!(images.remembered(&uri).is_none());
        images.image(&uri).unwrap();
        let hash = images.remembered(&uri).expect("decoded above");
        assert_eq!(hash, images.hash_of(&uri));
        // The same bytes at another address are hashed again, not assumed.
        let copy = uri.clone();
        assert!(images.remembered(&copy).is_none());
        assert!(images.image(&copy).is_ok());
        assert_eq!(images.cache.len(), 1);
        assert_eq!(images.remembered(&copy).expect("decoded above"), hash);
    }

    #[test]
    fn assets_sharing_a_hash_stay_whole_uris_inside_one_bucket() {
        let (a, b, c) = (png_uri(2, 2), png_uri(3, 3), png_uri(4, 4));
        let mut bucket = Bucket::One(asset(&a));
        bucket.insert(asset(&b));
        assert_eq!(bucket.find_mut(&a).unwrap().uri.as_ref(), a);
        assert_eq!(bucket.find_mut(&b).unwrap().uri.as_ref(), b);
        assert!(bucket.find_mut(&c).is_none());
        bucket.insert(asset(&c));
        assert!(matches!(&bucket, Bucket::Many(assets) if assets.len() == 3));
        let mut images = Images::default();
        images.cache.insert(7, bucket);
        images.retain_assets(|asset| asset.uri.as_ref() != b);
        assert_eq!(images.cache.len(), 1);
        assert_eq!(images.asset(7, &a).unwrap().uri.as_ref(), a);
        assert_eq!(images.asset(7, &c).unwrap().uri.as_ref(), c);
        assert!(images.asset(7, &b).is_none());
        images.retain_assets(|_| false);
        assert!(images.cache.is_empty());
        images.cache.insert(9, Bucket::One(asset(&a)));
        images.retain_assets(|asset| asset.uri.as_ref() != a);
        assert!(images.cache.is_empty());
    }

    #[test]
    fn within_budget_assets_keep_their_native_dimensions() {
        let uri = png_uri(100, 80);
        let mut images = Images::default();
        let surface = images.image(&uri).expect("decode succeeds");
        assert_eq!((surface.rect.w, surface.rect.h), (100, 80));
        assert_eq!(
            surface.pixels[37],
            Pixel::rgba(37. / 255., 0., 128. / 255., 1.)
        );
    }

    #[test]
    fn managed_native_decode_preserves_adjacent_16_bit_samples() {
        let source = image::ImageBuffer::from_fn(2, 1, |x, _| {
            image::Rgba([32768u16 + x as u16, 16384, 8192, 65535])
        });
        let mut buffer = Vec::new();
        image::DynamicImage::ImageRgba16(source)
            .write_to(
                &mut std::io::Cursor::new(&mut buffer),
                image::ImageFormat::Png,
            )
            .unwrap();
        let uri = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(buffer)
        );
        assert!(
            decode(&uri, None, false, 0)
                .err()
                .expect("SDR cannot silently discard source precision")
                .contains("color-managed")
        );
        let (surface, count) =
            decode(&uri, Some(crate::color::ColorSettings::default()), false, 0).unwrap();
        assert_eq!((surface.rect.w, surface.rect.h, count), (2, 1, 2));
        assert!(
            surface.pixels[1].0[0] > surface.pixels[0].0[0],
            "adjacent 16-bit samples must not collapse to RGBA8"
        );
        assert_eq!(surface.pixels[0].0[3], 1.);
        // An explicitly encoded-sRGB document retains its 16-bit source and
        // resolves it at the established unmanaged RGBA8 display boundary.
        let (surface, count) = decode(&uri, None, true, 0).unwrap();
        assert_eq!((surface.rect.w, surface.rect.h, count), (2, 1, 2));
        assert_eq!(surface.pixels[0].0[3], 1.);
        assert_ne!(
            surface.pixels[0].0[0], surface.pixels[1].0[0],
            "encoded-sRGB admission must keep adjacent 16-bit samples distinct"
        );
    }

    #[test]
    fn encoded_srgb_decode_keeps_high_precision_non_png_sources_rejected() {
        let pixels16 = [32768u16, 16384, 8192, 65535, 32769, 16384, 8192, 65535];
        let tiff16 =
            image::ImageBuffer::<image::Rgba<u16>, _>::from_raw(2, 1, pixels16.to_vec()).unwrap();
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgba16(tiff16)
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Tiff,
            )
            .unwrap();
        let uri = format!(
            "data:image/tiff;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        assert!(
            decode(&uri, None, true, 0)
                .err()
                .expect("the encoded-sRGB exception is limited to PNG")
                .contains("color-managed")
        );

        let tiff32f = image::ImageBuffer::<image::Rgba<f32>, _>::from_raw(
            2,
            1,
            vec![2.0, 0.0, 0.0, 1.0, 2.0, 0.0, 0.0, 1.0],
        )
        .unwrap();
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgba32F(tiff32f)
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Tiff,
            )
            .unwrap();
        let uri = format!(
            "data:image/tiff;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        assert!(
            decode(&uri, None, true, 0)
                .err()
                .expect("float samples still require color management")
                .contains("color-managed")
        );
    }

    #[test]
    fn shared_gradient_matches_scalar_byte_sampling_at_half_codes() {
        let node: crate::scene::Node = serde_json::from_value(serde_json::json!({
            "id":"n", "kind":"rectangle", "width":24, "height":16,
            "fills":[{"kind":"radial","opacity":0.25,"color":"#2ccd29",
                "stops":[{"offset":0,"color":"#e08149"},{"offset":1,"color":"#428bd1"}]}]
        }))
        .unwrap();
        let mut images = Images::default();
        let sampler = Sampler::new(
            &node.fills[0],
            &node,
            Transform::default(),
            Rect::new(0, 0, 24, 16),
            &mut images,
        )
        .unwrap();
        let shared = sampler.shared_paint().unwrap();
        for x in 0..24 {
            for y in 0..16 {
                let point = Point::new(x as f64 + 0.375, y as f64 + 0.125);
                assert_eq!(bits(shared.at_rgba8(point)), bits(sampler.at_rgba8(point)));
            }
        }
        assert_eq!(shared.at_rgba8(Point::new(0., 0.)).0[0], 16. / 255.);
    }

    fn bits(pixel: Pixel) -> [u32; 4] {
        pixel.0.map(f32::to_bits)
    }

    fn linear_column_at_half_offset(width: usize) -> usize {
        (width - 1) / 2
    }
    fn radial_column_at_half_offset(width: usize) -> usize {
        width / 2 + width / 4
    }
    fn centre_row(height: usize) -> usize {
        (height - 1) / 2
    }

    #[test]
    fn equal_offset_gradient_stops_select_later_stop_at_exact_boundary() {
        let render = |kind: &str, width: usize, height: usize, later: &str| {
            let document = serde_json::json!({
                "schemaVersion": 25,
                "id": "boundary-3881",
                "name": "boundary-3881",
                "pages": [{ "id": "p", "name": "p", "children": ["a"], "background": "#ffffff" }],
                "nodes": {
                    "a": {
                        "id": "a", "kind": "rectangle", "width": width, "height": height,
                        "fills": [{
                            "kind": kind, "color": "#ffffff", "angle": 0.0,
                            "stops": [
                                { "offset": 0.0, "color": "#000000" },
                                { "offset": 0.5, "color": "#224488" },
                                { "offset": 0.5, "color": later },
                                { "offset": 1.0, "color": "#ffffff" }
                            ]
                        }]
                    }
                }
            })
            .to_string();
            let mut engine = crate::Engine::new();
            engine.load_document(&document).unwrap();
            let options = serde_json::from_value(serde_json::json!({
                "pageId": "p", "width": width, "height": height,
                "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
                "transparent": true, "grid": false, "rasterProfile": "analytic"
            }))
            .unwrap();
            engine.render(&options).unwrap()
        };
        let pixel = |rgba: &[u8], width: usize, x: usize, y: usize| {
            let i = (y * width + x) * 4;
            [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
        };
        let linear = render("linear", 21, 5, "#ee9911");
        assert_eq!(
            pixel(&linear, 21, linear_column_at_half_offset(21), centre_row(5)),
            [238, 153, 17, 255],
        );
        let radial = render("radial", 6, 5, "#ee9911");
        assert_eq!(
            pixel(&radial, 6, radial_column_at_half_offset(6), centre_row(5)),
            [238, 153, 17, 255],
        );
        let translucent = render(
            "linear",
            21,
            5,
            "color(srgb 0.9333333333333333 0.6 0.06666666666666667 / 0.5)",
        );
        assert_eq!(
            pixel(
                &translucent,
                21,
                linear_column_at_half_offset(21),
                centre_row(5)
            ),
            [238, 153, 17, 128],
        );
    }

    fn plain_matches_at(fit: &str, zoom: f64, tx: f64, ty: f64, opacity: f32, offset: (f64, f64)) {
        let uri = png_uri(12, 9);
        let node: crate::scene::Node = serde_json::from_value(serde_json::json!({
            "id": "n", "kind": "rectangle", "width": 20.0, "height": 14.0,
            "fills": [{ "kind": "image", "color": "#000000", "image": uri, "fit": fit, "opacity": opacity }]
        })).unwrap();
        let paint = node.fills[0].clone();
        let mut images = Images::default();
        let matrix = Transform([zoom, 0., 0., zoom, tx, ty]);
        let rect = Rect::new(-3, -2, 28, 20);
        let mut sampler = Sampler::new(&paint, &node, matrix, rect, &mut images).unwrap();
        sampler.prepare_sampled(&paint, rect, true).unwrap();
        let plain = sampler.plain_linear_image().expect("separable bitmap");
        for y in -4..24 {
            for x in -4..30 {
                let point = Point::new(x as f64 + offset.0, y as f64 + offset.1);
                assert_eq!(
                    bits(sampler.at(point)),
                    bits(plain.color(point.x, point.y)),
                    "{fit} zoom={zoom} at {point:?}"
                );
            }
        }
    }

    #[test]
    fn separable_bitmap_shading_matches_the_analytic_sampler() {
        for fit in ["stretch", "cover", "contain"] {
            for zoom in [0.5, 1.0, 2.0] {
                for (tx, ty) in [(0., 0.), (3.25, -1.5), (-4., 2.75)] {
                    for opacity in [1.0, 0.35] {
                        for offset in [
                            (0.5, 0.5),
                            (0.375, 0.125),
                            (0.875, 0.375),
                            (0.125, 0.625),
                            (0.625, 0.875),
                        ] {
                            plain_matches_at(fit, zoom, tx, ty, opacity, offset);
                        }
                    }
                }
            }
        }
        let uri = png_uri(16, 16);
        let node: crate::scene::Node = serde_json::from_value(serde_json::json!({
            "id": "n", "kind": "rectangle", "width": 8.0, "height": 8.0,
            "fills": [{ "kind": "image", "color": "#000000", "image": uri, "fit": "stretch" }]
        }))
        .unwrap();
        let paint = &node.fills[0];
        let mut images = Images::default();
        let matrix = Transform([1., 0., 0., 1., 0., 0.]);
        let mut sampler =
            Sampler::new(paint, &node, matrix, Rect::new(0, 0, 8, 8), &mut images).unwrap();
        sampler
            .prepare_sampled(paint, Rect::new(0, 0, 8, 8), true)
            .unwrap();
        assert!(
            sampler.plain_linear_image().is_none(),
            "2× minification stays on the footprint filter"
        );
        let rotated = Transform([0.6, 0.8, -0.8, 0.6, 1., 2.]);
        let mut sampler =
            Sampler::new(paint, &node, rotated, Rect::new(0, 0, 8, 8), &mut images).unwrap();
        sampler
            .prepare_sampled(paint, Rect::new(0, 0, 8, 8), true)
            .unwrap();
        assert!(
            sampler.plain_linear_image().is_none(),
            "rotated bitmaps keep the general sampler"
        );
    }

    #[test]
    fn reused_bitmap_plane_matches_a_fresh_engine_for_pan_and_zoom() {
        let uri = png_uri(48, 36);
        let document = serde_json::json!({
            "schemaVersion": 5, "id": "bitmap", "name": "bitmap",
            "pages": [{ "id": "p", "name": "p", "children": ["a"], "background": "#ffffff" }],
            "nodes": { "a": {
                "id": "a", "kind": "rectangle", "width": 96.0, "height": 72.0,
                "fills": [{ "kind": "image", "color": "#000000", "image": uri, "fit": "cover", "opacity": 1 }]
            } }
        }).to_string();
        let views = [
            (0., 0., 1.),
            (-0.25, -0.125, 1.),
            (-1., 0., 1.),
            (-1.5, -0.5, 0.5),
            (-2.125, 0.375, 2.),
        ];
        let render = |engine: &mut crate::Engine, view: (f64, f64, f64)| {
            let options = serde_json::from_value(serde_json::json!({
                "pageId": "p", "width": 96, "height": 72,
                "view": { "x": view.0, "y": view.1, "zoom": view.2 },
                "transparent": false, "grid": false, "rasterProfile": "analytic"
            }))
            .unwrap();
            engine.render_unretained(&options).unwrap()
        };
        let mut warm = crate::Engine::new();
        warm.load_document(&document).unwrap();
        let mut frames = Vec::new();
        for view in views {
            frames.push(render(&mut warm, view));
        }
        for (view, warm_frame) in views.into_iter().zip(frames) {
            let mut fresh = crate::Engine::new();
            fresh.load_document(&document).unwrap();
            assert_eq!(render(&mut fresh, view), warm_frame, "view {view:?}");
        }
    }

    #[test]
    fn issue_2637_diamond_gradient_uses_l1_diamond_metric() {
        let document = serde_json::json!({
            "schemaVersion": 25,
            "id": "diamond-2637",
            "name": "diamond-2637",
            "pages": [{ "id": "p", "name": "p", "children": ["a"], "background": "#ffffff" }],
            "nodes": {
                "a": {
                    "id": "a",
                    "kind": "rectangle",
                    "width": 100.0,
                    "height": 100.0,
                    "fills": [{
                        "kind": "diamond",
                        "color": "#ff0000",
                        "opacity": 1.0,
                        "angle": 0.0,
                        "stops": [
                            { "offset": 0.0, "color": "#ff0000" },
                            { "offset": 1.0, "color": "#0000ff" }
                        ]
                    }]
                }
            }
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&document).unwrap();
        let opts = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": 100,
            "height": 100,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "transparent": false,
            "grid": false,
            "rasterProfile": "analytic"
        }))
        .unwrap();
        let rgba = engine.render(&opts).unwrap();
        let px = |x: usize, y: usize| {
            let i = (y * 100 + x) * 4;
            [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
        };
        // Center (50, 50): t ≈ 0 -> red.
        let center = px(50, 50);
        assert!(center[0] > 240 && center[2] < 15, "center={center:?}");
        // Cardinal midpoint (75, 50) samples pixel center (75.5, 50.5):
        // L1 = 2*(|0.755-0.5| + |0.505-0.5|) = 0.52 -> R≈122, B≈133.
        let cardinal = px(75, 50);
        assert!(
            (cardinal[0] as i32 - 122).abs() <= 4 && (cardinal[2] as i32 - 133).abs() <= 4,
            "cardinal midpoint should match L1=0.52 (R~122, B~133), got {cardinal:?}"
        );
        // Diagonal (75, 75): L1 = 2*(0.25 + 0.25) = 1.0 -> pure blue (whereas L∞ square gave 0.5!).
        let diagonal = px(75, 75);
        assert!(
            diagonal[0] <= 5 && diagonal[2] >= 250,
            "diagonal (75,75) must reach end stop under L1 diamond metric, got {diagonal:?}"
        );
    }

    #[test]
    fn coincident_inner_gradient_stops_choose_later_stop_exactly_3881() {
        fn render(width: u32, height: u32, paint: serde_json::Value) -> Vec<u8> {
            let document = serde_json::json!({
                "schemaVersion": 25,
                "id": "coincident-3881",
                "name": "coincident-3881",
                "pages": [{
                    "id": "p", "name": "p", "children": ["r"], "background": "#ffffff"
                }],
                "nodes": {
                    "r": {
                        "id": "r", "kind": "rectangle",
                        "width": width, "height": height,
                        "fills": [paint]
                    }
                }
            })
            .to_string();
            let mut engine = crate::Engine::new();
            engine.load_document(&document).unwrap();
            let opts = serde_json::from_value(serde_json::json!({
                "pageId": "p",
                "width": width,
                "height": height,
                "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
                "transparent": true,
                "grid": false,
                "rasterProfile": "analytic"
            }))
            .unwrap();
            engine.render(&opts).unwrap()
        }
        fn pixel(rgba: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
            let i = (y * width + x) * 4;
            [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
        }
        let stops = |second: &str| {
            serde_json::json!([
                {"offset": 0, "color": "#224488"},
                {"offset": 0.5, "color": "#224488"},
                {"offset": 0.5, "color": second},
                {"offset": 1, "color": second}
            ])
        };

        let linear = render(
            21,
            8,
            serde_json::json!({
                "kind": "linear", "color": "#000000", "angle": 0.0,
                "stops": stops("#ee9911")
            }),
        );
        assert_eq!(
            pixel(&linear, 21, linear_column_at_half_offset(21), 4),
            [238, 153, 17, 255]
        );
        assert_eq!(pixel(&linear, 21, 4, 4), [34, 68, 136, 255]);
        assert_eq!(pixel(&linear, 21, 16, 4), [238, 153, 17, 255]);

        let radial = render(
            10,
            7,
            serde_json::json!({
                "kind": "radial", "color": "#000000", "angle": 0.0,
                "stops": stops("#ee9911")
            }),
        );
        assert_eq!(
            pixel(&radial, 10, radial_column_at_half_offset(10), centre_row(7)),
            [238, 153, 17, 255],
        );
        assert_eq!(pixel(&radial, 10, 4, 3), [34, 68, 136, 255]);
        assert_eq!(pixel(&radial, 10, 8, 3), [238, 153, 17, 255]);

        let alpha = render(
            21,
            8,
            serde_json::json!({
                "kind": "linear", "color": "#000000", "angle": 0.0,
                "stops": stops("color(srgb 0.9333333333333333 0.6 0.06666666666666667 / 0.5)")
            }),
        );
        assert_eq!(
            pixel(&alpha, 21, linear_column_at_half_offset(21), 4),
            [238, 153, 17, 128]
        );
        assert_eq!(pixel(&alpha, 21, 4, 4), [34, 68, 136, 255]);
        assert_eq!(pixel(&alpha, 21, 16, 4), [238, 153, 17, 128]);
    }

    #[test]
    fn issue_2637_figma_drop_shadow_spread_preserves_rounded_circle_corners() {
        let document = serde_json::json!({
            "schemaVersion": 25,
            "id": "shadow-spread-2637",
            "name": "shadow-spread-2637",
            "pages": [{ "id": "p", "name": "p", "children": ["circle"], "background": "#ffffff" }],
            "nodes": {
                "circle": {
                    "id": "circle",
                    "kind": "ellipse",
                    "width": 100.0,
                    "height": 100.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 50.0, 50.0],
                    "fills": [{ "kind": "solid", "color": "#4477dd", "opacity": 1.0 }],
                    "effects": [{
                        "kind": "shadow",
                        "visible": true,
                        "x": 0.0,
                        "y": 0.0,
                        "radius": 0.0,
                        "spread": 24.0,
                        "color": "#000000",
                        "opacity": 1.0,
                        "showShadowBehindNode": false
                    }]
                }
            }
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&document).unwrap();
        let opts = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": 200,
            "height": 200,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "transparent": false,
            "grid": false,
            "rasterProfile": "analytic"
        }))
        .unwrap();
        let rgba = engine.render(&opts).unwrap();
        let px = |x: usize, y: usize| {
            let i = (y * 200 + x) * 4;
            [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
        };
        // Circle center is (100, 100), radius = 50, spread = 24 -> true shadow radius = 74.
        // Cardinal (168, 100) has distance 68 < 74 -> black shadow.
        assert_eq!(
            px(168, 100),
            [0, 0, 0, 255],
            "cardinal inside spread radius"
        );
        // Diagonal (156, 156) has distance sqrt(56^2 + 56^2) ≈ 79.2 > 74 -> pure white!
        // (Square L∞ dilation put shadow all the way out to (174, 174), painting (156, 156) black.)
        assert_eq!(
            px(156, 156),
            [255, 255, 255, 255],
            "diagonal outside circular spread radius must stay pure white"
        );
    }
}
