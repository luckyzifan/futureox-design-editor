//! Admission for embedded raster paints.
//!
//! GIF animation is static on import: only the first frame is decoded, and the
//! original file bytes stay in the data URI. TIFF import admits one classic
//! (not BigTIFF) page. A later IFD, including a thumbnail, is rejected instead
//! of silently showing another page. Orientation tag 274 is applied with the
//! same 1–8 rule as EXIF; invalid values fail closed. Neither path resamples
//! or re-encodes the stored bytes.
use futureox_design_foundation::bytes::Endian;
use image::metadata::Orientation;

pub const EMBEDDED_IMAGE_PREFIXES: [&str; 6] = [
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/webp;base64,",
    "data:image/gif;base64,",
    "data:image/tiff;base64,",
    "data:image/heic;base64,",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RasterKind {
    Png,
    Jpeg,
    Webp,
    Gif,
    Tiff,
    Heic,
}

pub fn declared_kind(uri: &str) -> Option<RasterKind> {
    const KINDS: [RasterKind; 6] = [
        RasterKind::Png,
        RasterKind::Jpeg,
        RasterKind::Webp,
        RasterKind::Gif,
        RasterKind::Tiff,
        RasterKind::Heic,
    ];
    EMBEDDED_IMAGE_PREFIXES
        .iter()
        .zip(KINDS)
        .find(|(prefix, _)| {
            uri.as_bytes()
                .get(..prefix.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(prefix.as_bytes()))
        })
        .map(|(_, kind)| kind)
}

pub fn has_embedded_image_prefix(uri: &str) -> bool {
    declared_kind(uri).is_some()
}

pub struct Container {
    pub gif: bool,
    pub tiff_orientation: Option<Orientation>,
    pub heic: bool,
}

/// Reject any known container magic whose format disagrees with the declared
/// MIME prefix (for example JPEG/WebP saved as `.png`, or GIF/TIFF/HEIC
/// disguised as PNG/JPEG/WebP), plus BigTIFF. Unknown/corrupt PNG/JPEG/WebP
/// bytes without a conflicting magic header fall through to the existing
/// decoder error.
pub fn admit_declared_bytes(kind: RasterKind, bytes: &[u8]) -> Result<(), String> {
    if is_bigtiff(bytes) {
        return Err("BigTIFF is not a supported single-page TIFF".into());
    }
    let detected = detected_kind(bytes);
    match (kind, detected) {
        (RasterKind::Gif, Some(RasterKind::Gif)) => Ok(()),
        (RasterKind::Gif, _) => Err("GIF bytes do not match the declared image type".into()),
        (RasterKind::Tiff, Some(RasterKind::Tiff)) => Ok(()),
        (RasterKind::Tiff, _) => Err("TIFF bytes do not match the declared image type".into()),
        (RasterKind::Heic, Some(RasterKind::Heic)) => Ok(()),
        (RasterKind::Heic, _) => Err("HEIC bytes do not match the declared image type".into()),
        (declared, Some(actual)) if declared != actual => {
            Err("Image bytes do not match the declared type".into())
        }
        (RasterKind::Png | RasterKind::Jpeg | RasterKind::Webp, _) => Ok(()),
    }
}

pub fn detected_kind(bytes: &[u8]) -> Option<RasterKind> {
    if is_png(bytes) {
        Some(RasterKind::Png)
    } else if is_jpeg(bytes) {
        Some(RasterKind::Jpeg)
    } else if is_webp(bytes) {
        Some(RasterKind::Webp)
    } else if is_gif(bytes) {
        Some(RasterKind::Gif)
    } else if is_classic_tiff(bytes) {
        Some(RasterKind::Tiff)
    } else if is_heic(bytes) {
        Some(RasterKind::Heic)
    } else {
        None
    }
}

pub fn inspect_container(bytes: &[u8]) -> Result<Container, String> {
    if is_bigtiff(bytes) {
        return Err("BigTIFF is not a supported single-page TIFF".into());
    }
    if is_gif(bytes) {
        return Ok(Container {
            gif: true,
            tiff_orientation: None,
            heic: false,
        });
    }
    if is_classic_tiff(bytes) {
        return Ok(Container {
            gif: false,
            tiff_orientation: Some(tiff_single_page(bytes)?),
            heic: false,
        });
    }
    if is_heic(bytes) {
        return Ok(Container {
            gif: false,
            tiff_orientation: None,
            heic: true,
        });
    }
    Ok(Container {
        gif: false,
        tiff_orientation: None,
        heic: false,
    })
}

pub fn decode_failure(container: &Container, error: impl std::fmt::Display) -> String {
    if container.gif {
        format!("GIF decode failed: {error}")
    } else if container.tiff_orientation.is_some() {
        format!("TIFF decode failed: {error}")
    } else if container.heic {
        format!("HEIC decode failed: {error}")
    } else {
        error.to_string()
    }
}

fn is_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

fn is_jpeg(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xFF, 0xD8, 0xFF])
}

fn is_webp(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
}

fn is_hevc_heif_brand(brand: &[u8]) -> bool {
    matches!(
        brand,
        b"heic"
            | b"heix"
            | b"hevc"
            | b"hevx"
            | b"heim"
            | b"heis"
            | b"hevm"
            | b"hevs"
            | b"heif"
    )
}

fn is_generic_heif_brand(brand: &[u8]) -> bool {
    matches!(brand, b"mif1" | b"msf1" | b"miaf")
}

fn is_avif_brand(brand: &[u8]) -> bool {
    matches!(brand, b"avif" | b"avis")
}

fn is_heic(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let box_size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if box_size < 16 || box_size > bytes.len() || !box_size.is_multiple_of(4) {
        return false;
    }
    let major = &bytes[8..12];
    let compat = &bytes[16..box_size];
    if is_avif_brand(major) || compat.chunks_exact(4).any(is_avif_brand) {
        return false;
    }
    if is_hevc_heif_brand(major) {
        return true;
    }
    is_generic_heif_brand(major) && compat.chunks_exact(4).any(is_hevc_heif_brand)
}

fn is_gif(bytes: &[u8]) -> bool {
    bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")
}

fn is_classic_tiff(bytes: &[u8]) -> bool {
    bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*")
}

fn is_bigtiff(bytes: &[u8]) -> bool {
    bytes.starts_with(b"II+\x00") || bytes.starts_with(b"MM\x00+")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TiffPageHeader {
    pub index: usize,
    pub width: u32,
    pub height: u32,
    pub orientation: Orientation,
    pub ifd_offset: usize,
    pub next_ifd_field_offset: usize,
}

fn parse_tiff_ifd(
    bytes: &[u8],
    endian: Endian,
    offset: usize,
    index: usize,
) -> Result<(TiffPageHeader, usize), String> {
    let u16_at = |at: usize| -> Result<u16, String> {
        endian
            .u16(bytes, at)
            .ok_or_else(|| "Truncated TIFF directory".into())
    };
    let u32_at = |at: usize| -> Result<u32, String> {
        endian
            .u32(bytes, at)
            .ok_or_else(|| "Truncated TIFF directory".into())
    };
    let read_dim = |at: usize| -> Result<u32, String> {
        let field_type = u16_at(at + 2)?;
        let count = u32_at(at + 4)?;
        if count != 1 {
            return Err("Invalid TIFF dimension count".into());
        }
        match field_type {
            3 => Ok(u32::from(u16_at(at + 8)?)),
            4 => u32_at(at + 8),
            _ => Err("Invalid TIFF dimension type".into()),
        }
    };
    let count = usize::from(u16_at(offset)?);
    if count > 1024 {
        return Err("TIFF directory is not a supported single page".into());
    }
    let entries = offset
        .checked_add(2)
        .and_then(|start| start.checked_add(count.checked_mul(12)?))
        .ok_or("Truncated TIFF directory")?;
    let next = u32_at(entries)? as usize;
    let mut width: Option<u32> = None;
    let mut height: Option<u32> = None;
    let mut orientation = None;
    for entry_index in 0..count {
        let at = offset + 2 + entry_index * 12;
        match u16_at(at)? {
            256 => width = Some(read_dim(at)?),
            257 => height = Some(read_dim(at)?),
            274 => {
                use futureox_design_foundation::tiff;
                tiff::validate_orientation_type(u16_at(at + 2)?, u32_at(at + 4)?)
                    .map_err(|e| e.message("TIFF"))?;
                tiff::record_orientation_value(u16_at(at + 8)?, &mut orientation)
                    .map_err(|e| e.message("TIFF"))?;
            }
            _ => {}
        }
    }
    let (Some(raw_w), Some(raw_h)) = (width, height) else {
        return Err("TIFF page is missing image dimensions".into());
    };
    if raw_w == 0 || raw_h == 0 {
        return Err("TIFF page has zero dimensions".into());
    }
    let resolved_orientation = orientation
        .and_then(Orientation::from_exif)
        .unwrap_or(Orientation::NoTransforms);
    let (w, h) = match resolved_orientation {
        Orientation::Rotate90
        | Orientation::Rotate270
        | Orientation::Rotate90FlipH
        | Orientation::Rotate270FlipH => (raw_h, raw_w),
        _ => (raw_w, raw_h),
    };
    Ok((
        TiffPageHeader {
            index,
            width: w,
            height: h,
            orientation: resolved_orientation,
            ifd_offset: offset,
            next_ifd_field_offset: entries,
        },
        next,
    ))
}

/// Walk every classic TIFF IFD without allocating pixel buffers.
/// Rejects BigTIFF, cyclic IFDs, oversized directories, and invalid orientation tags.
pub fn tiff_pages(bytes: &[u8]) -> Result<Vec<TiffPageHeader>, String> {
    if is_bigtiff(bytes) {
        return Err("BigTIFF is not a supported single-page TIFF".into());
    }
    if !is_classic_tiff(bytes) {
        return Err("TIFF bytes do not match the declared image type".into());
    }
    let endian = if bytes.starts_with(b"II*\x00") {
        Endian::Little
    } else {
        Endian::Big
    };
    let mut offset = endian
        .u32(bytes, 4)
        .ok_or_else(|| "Truncated TIFF directory".to_string())? as usize;
    if offset < 8 {
        return Err("TIFF image has no readable page".into());
    }
    let mut visited = std::collections::BTreeSet::new();
    let mut pages = Vec::new();
    while offset != 0 {
        // Each supported IFD has at least width and height (two 12-byte
        // entries), the entry count and a next pointer. Bound work by the
        // actual input rather than refusing long stacks of small pages.
        if pages.len() >= bytes.len() / 30 {
            return Err("TIFF directories exceed the source extent".into());
        }
        pages
            .try_reserve(1)
            .map_err(|_| "Not enough memory for TIFF directory")?;
        if offset < 8 || !visited.insert(offset) {
            return Err("Invalid or cyclic TIFF directory offset".into());
        }
        let (page, next) = parse_tiff_ifd(bytes, endian, offset, pages.len())?;
        pages.push(page);
        offset = next;
    }
    if pages.is_empty() {
        return Err("TIFF image has no readable page".into());
    }
    Ok(pages)
}

/// Produce a standalone single-page classic TIFF buffer selecting one IFD
/// from a classic (possibly multi-page) TIFF by rewriting only the header
/// first-IFD offset and clearing that IFD's next-IFD pointer.
pub fn extract_tiff_single_page_bytes(
    bytes: &[u8],
    page_index: usize,
) -> Result<(Vec<u8>, TiffPageHeader), String> {
    let pages = tiff_pages(bytes)?;
    let page = *pages.get(page_index).ok_or_else(|| {
        format!(
            "TIFF page index {page_index} out of range ({} pages)",
            pages.len()
        )
    })?;
    let little = bytes.starts_with(b"II*\x00");
    let mut out = bytes.to_vec();
    let ifd_offset_u32 = u32::try_from(page.ifd_offset)
        .map_err(|_| "TIFF directory offset exceeds classic 32-bit range".to_string())?;
    let encoded_offset = if little {
        ifd_offset_u32.to_le_bytes()
    } else {
        ifd_offset_u32.to_be_bytes()
    };
    out[4..8].copy_from_slice(&encoded_offset);
    let next_end = page
        .next_ifd_field_offset
        .checked_add(4)
        .filter(|end| *end <= out.len())
        .ok_or("Truncated TIFF directory")?;
    out[page.next_ifd_field_offset..next_end].copy_from_slice(&[0, 0, 0, 0]);
    Ok((out, page))
}

/// Walk only the primary IFD, enforcing the same dimension and orientation
/// checks as [`tiff_pages`]. A non-zero next-IFD pointer is a further page
/// and is rejected before any pixel buffer is allocated.
pub fn tiff_single_page(bytes: &[u8]) -> Result<Orientation, String> {
    if is_bigtiff(bytes) {
        return Err("BigTIFF is not a supported single-page TIFF".into());
    }
    if !is_classic_tiff(bytes) {
        return Err("TIFF bytes do not match the declared image type".into());
    }
    let endian = if bytes.starts_with(b"II*\x00") {
        Endian::Little
    } else {
        Endian::Big
    };
    let offset = endian
        .u32(bytes, 4)
        .ok_or_else(|| "Truncated TIFF directory".to_string())? as usize;
    if offset < 8 {
        return Err("TIFF image has no readable page".into());
    }
    let (page, next) = parse_tiff_ifd(bytes, endian, offset, 0)?;
    if next != 0 {
        return Err("Multi-page TIFF is not imported; only a single page is supported".into());
    }
    Ok(page.orientation)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_cross_format_magic_mismatches_across_all_supported_kinds() {
        let samples: [(RasterKind, &[u8]); 5] = [
            (RasterKind::Png, b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR"),
            (RasterKind::Jpeg, &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]),
            (RasterKind::Webp, b"RIFF\x20\x00\x00\x00WEBPVP8 "),
            (RasterKind::Gif, b"GIF89a\x01\x00\x01\x00"),
            (RasterKind::Tiff, b"II*\x00\x08\x00\x00\x00"),
        ];
        for (declared, _) in samples {
            for (actual, bytes) in samples {
                let result = admit_declared_bytes(declared, bytes);
                if declared == actual {
                    assert!(result.is_ok(), "matching {declared:?} must pass");
                } else {
                    let err = result.unwrap_err();
                    assert!(
                        err.contains("do not match the declared"),
                        "mismatch {declared:?} vs {actual:?} error: {err}"
                    );
                }
            }
        }
        // Corrupt bytes without a conflicting known magic still fall through to codec error.
        assert!(admit_declared_bytes(RasterKind::Png, b"\x00\x00\x00").is_ok());
        assert!(admit_declared_bytes(RasterKind::Jpeg, b"\x00\x00\x00").is_ok());
        assert!(admit_declared_bytes(RasterKind::Webp, b"\x00\x00\x00").is_ok());
        assert!(admit_declared_bytes(RasterKind::Gif, b"\x00\x00\x00").is_err());
        assert!(admit_declared_bytes(RasterKind::Tiff, b"\x00\x00\x00").is_err());
    }

    #[test]
    fn issue_8016_case_insensitive_data_uri_avif_exclusion_and_tiff_dimensions() {
        // 1. RFC 2397 ASCII case-insensitive data URI prefix detection.
        assert_eq!(
            declared_kind("DATA:IMAGE/PNG;base64,iVBORw0KGgo="),
            Some(RasterKind::Png)
        );
        assert_eq!(
            declared_kind("data:image/PNG;base64,iVBORw0KGgo="),
            Some(RasterKind::Png)
        );
        assert_eq!(
            declared_kind("Data:Image/Jpeg;BASE64,/9j/"),
            Some(RasterKind::Jpeg)
        );
        assert_eq!(
            declared_kind("DATA:IMAGE/HEIC;BASE64,AAAA"),
            Some(RasterKind::Heic)
        );
        assert!(has_embedded_image_prefix("DATA:IMAGE/WEBP;BASE64,UklGRg=="));
        assert!(!has_embedded_image_prefix("DATA:IMAGE/SVG+XML;BASE64,AA=="));

        // 2. HEIC sniffing rejects AVIF (even with major_brand=mif1) and invalid zero-length/truncated ftyp boxes.
        let valid_heic_direct = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic";
        let valid_heic_mif1 = b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic";
        let valid_heic_miaf = b"\x00\x00\x00\x18ftypmiaf\x00\x00\x00\x00miafheix";
        assert_eq!(detected_kind(valid_heic_direct), Some(RasterKind::Heic));
        assert_eq!(detected_kind(valid_heic_mif1), Some(RasterKind::Heic));
        assert_eq!(detected_kind(valid_heic_miaf), Some(RasterKind::Heic));

        let avif_mif1 = b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1avifmiaf";
        let avif_direct = b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00mif1miaf";
        let generic_mif1_no_hevc = b"\x00\x00\x00\x14ftypmif1\x00\x00\x00\x00miaf";
        let zero_len_ftyp = b"\x00\x00\x00\x00ftypmif1";
        let zero_len_ftyp_full = b"\x00\x00\x00\x00ftypheic\x00\x00\x00\x00mif1heic";
        let truncated_ftyp = b"\x00\x00\x00\x20ftypheic\x00\x00\x00\x00";
        let unaligned_ftyp = b"\x00\x00\x00\x12ftypheic\x00\x00\x00\x00\x00\x00";
        for non_heic in [
            avif_mif1.as_slice(),
            avif_direct.as_slice(),
            generic_mif1_no_hevc.as_slice(),
            zero_len_ftyp.as_slice(),
            zero_len_ftyp_full.as_slice(),
            truncated_ftyp.as_slice(),
            unaligned_ftyp.as_slice(),
        ] {
            assert_eq!(detected_kind(non_heic), None, "must not detect as HEIC: {non_heic:?}");
            assert!(admit_declared_bytes(RasterKind::Heic, non_heic).is_err());
            assert!(!inspect_container(non_heic).unwrap().heic);
        }

        // 3. Classic TIFF single-page admission enforces width/height tags identically to tiff_pages.
        // 0-entry IFD at offset 8 with next=0.
        let mut zero_entry_tiff = Vec::new();
        zero_entry_tiff.extend_from_slice(b"II*\x00");
        zero_entry_tiff.extend_from_slice(&8u32.to_le_bytes());
        zero_entry_tiff.extend_from_slice(&0u16.to_le_bytes());
        zero_entry_tiff.extend_from_slice(&0u32.to_le_bytes());
        assert!(tiff_pages(&zero_entry_tiff).is_err());
        assert!(tiff_single_page(&zero_entry_tiff).is_err());
        assert!(inspect_container(&zero_entry_tiff).is_err());

        // Missing height (only width=16 present).
        let mut missing_height = Vec::new();
        missing_height.extend_from_slice(b"II*\x00");
        missing_height.extend_from_slice(&8u32.to_le_bytes());
        missing_height.extend_from_slice(&1u16.to_le_bytes());
        missing_height.extend_from_slice(&256u16.to_le_bytes());
        missing_height.extend_from_slice(&4u16.to_le_bytes());
        missing_height.extend_from_slice(&1u32.to_le_bytes());
        missing_height.extend_from_slice(&16u32.to_le_bytes());
        missing_height.extend_from_slice(&0u32.to_le_bytes());
        assert!(tiff_pages(&missing_height).is_err());
        assert!(tiff_single_page(&missing_height).is_err());

        // Valid 16x8 single-page TIFF passes both tiff_pages and tiff_single_page.
        let mut valid_tiff = Vec::new();
        valid_tiff.extend_from_slice(b"II*\x00");
        valid_tiff.extend_from_slice(&8u32.to_le_bytes());
        valid_tiff.extend_from_slice(&2u16.to_le_bytes());
        for (tag, val) in [(256u16, 16u32), (257u16, 8u32)] {
            valid_tiff.extend_from_slice(&tag.to_le_bytes());
            valid_tiff.extend_from_slice(&4u16.to_le_bytes());
            valid_tiff.extend_from_slice(&1u32.to_le_bytes());
            valid_tiff.extend_from_slice(&val.to_le_bytes());
        }
        valid_tiff.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(tiff_single_page(&valid_tiff).unwrap(), Orientation::NoTransforms);
        assert_eq!(tiff_pages(&valid_tiff).unwrap().len(), 1);
    }
}
