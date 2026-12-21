//! Lossless HEIC stills for the same PNG samples JPEG, WebP, PDF and TIFF
//! already consume.
//!
//! The payload is a real ISO/IEC 23008-12 image (`ftyp` major brand `heic`)
//! whose colour and straight alpha are each an HEVC Main 4:4:4 still coded
//! entirely with I_PCM. There is no quantisation and no 4:2:0 chroma
//! subsampling, so an independent HEVC decoder returns the source channels.
//! x265 is GPL and is not linked; the writer is pure Rust and runs in the
//! WASM export entry.
//!
//! Coding blocks are 32×32. The frame is padded with zeros and the HEVC
//! conformance window crops back to the PNG dimensions. Alpha is a hidden
//! auxiliary monochrome image (`urn:mpeg:mpegB:cicp:systems:auxiliary:alpha`),
//! straight / unassociated, not premultiplied. The colour item carries the
//! same sRGB or Display P3 ICC profile as TIFF, and the VUI is full-range
//! identity RGB (matrix coefficients 0, transfer 13).

use super::ipcm::{BitWriter, CODING_BLOCK, Cabac, Context, MAX_PIXELS, pad_block};

pub fn encode(
    rgba: &[u8],
    width: u32,
    height: u32,
    icc: &[u8],
    primaries: u8,
) -> Result<Vec<u8>, String> {
    if icc.len() < 128 || &icc[36..40] != b"acsp" || &icc[16..20] != b"RGB " {
        return Err("HEIC ICC profile is missing or not an RGB profile".into());
    }
    if icc.len() > 8 * 1024 * 1024 {
        return Err("HEIC ICC profile is too large".into());
    }
    if !matches!(primaries, 1 | 12) {
        return Err(
            "HEIC tags sRGB (primaries 1) or Display P3 (primaries 12); export PNG for other color spaces"
                .into(),
        );
    }
    let pixels = u64::from(width) * u64::from(height);
    if width == 0 || height == 0 || pixels > MAX_PIXELS {
        return Err("HEIC export exceeds 16 million pixels; choose a smaller export scale".into());
    }
    let padded_w = pad_block(width)?;
    let padded_h = pad_block(height)?;
    if u64::from(padded_w) * u64::from(padded_h) > MAX_PIXELS {
        return Err(
            "HEIC 32×32 coding blocks would exceed 16 million pixels; choose a smaller export scale"
                .into(),
        );
    }
    if rgba.len() as u64 != pixels * 4 {
        return Err("HEIC RGBA buffer does not match dimensions".into());
    }

    let color = image_nals(rgba, width, height, padded_w, padded_h, false, primaries)?;
    let alpha = image_nals(rgba, width, height, padded_w, padded_h, true, primaries)?;
    assemble(width, height, icc, &color, &alpha)
}

struct ImageNals {
    vps: Vec<u8>,
    sps: Vec<u8>,
    pps: Vec<u8>,
    slice: Vec<u8>,
    profile: [u8; 12],
    chroma: u8,
}

fn image_nals(
    rgba: &[u8],
    width: u32,
    height: u32,
    padded_w: u32,
    padded_h: u32,
    alpha: bool,
    primaries: u8,
) -> Result<ImageNals, String> {
    let chroma = if alpha { 0u8 } else { 3 };
    let profile = profile_tier_level(alpha);
    let vps = nal(32, &vps_rbsp(&profile)?);
    let sps = nal(
        33,
        &sps_rbsp(
            &profile,
            u32::from(chroma),
            padded_w,
            padded_h,
            width,
            height,
            alpha,
            primaries,
        )?,
    );
    let pps = nal(34, &pps_rbsp()?);
    let slice = nal(
        19,
        &slice_rbsp(rgba, width, height, padded_w, padded_h, alpha)?,
    );
    Ok(ImageNals {
        vps,
        sps,
        pps,
        slice,
        profile,
        chroma,
    })
}

fn assemble(
    width: u32,
    height: u32,
    icc: &[u8],
    color: &ImageNals,
    alpha: &ImageNals,
) -> Result<Vec<u8>, String> {
    let ftyp = iso_box(
        b"ftyp",
        &[
            b"heic".as_slice(),
            &0u32.to_be_bytes(),
            b"mif1",
            b"heic",
            b"miaf",
        ]
        .concat(),
    );
    let hdlr = hdlr_box();
    let pitm = full_box(b"pitm", 0, 0, &1u16.to_be_bytes());
    let iinf = iinf_box();
    let iref = iref_box();
    let ispe = ispe_box(width, height);
    let pixi_color = pixi_box(&[8, 8, 8]);
    let colr = iso_box(b"colr", &[b"prof".as_slice(), icc].concat());
    let hvcc_color = hvcc_box(
        &color.profile,
        color.chroma,
        &[&color.vps, &color.sps, &color.pps],
    )?;
    let pixi_alpha = pixi_box(&[8]);
    let hvcc_alpha = hvcc_box(
        &alpha.profile,
        alpha.chroma,
        &[&alpha.vps, &alpha.sps, &alpha.pps],
    )?;
    let aux = aux_box();
    let ipco = container(
        b"ipco",
        &[
            ispe, pixi_color, colr, hvcc_color, pixi_alpha, hvcc_alpha, aux,
        ],
    );
    // Property indexes are 1-based. Colour: ispe, pixi, colr (descriptive, essential=0),
    // hvcC (essential=1). Alpha reuses ispe and adds pixi (descriptive, essential=0),
    // hvcC and auxC (essential=1), per ISO/IEC 23008-12 §6.5.3-§6.5.6.
    let ipma = ipma_box(&[
        (1, &[(1, false), (2, false), (3, false), (4, true)]),
        (2, &[(1, false), (5, false), (6, true), (7, true)]),
    ]);
    let iprp = container(b"iprp", &[ipco, ipma]);

    let color_extent = 4 + color.slice.len();
    let alpha_extent = 4 + alpha.slice.len();
    let iloc_template = iloc_box(&[(1, 0, color_extent as u32), (2, 0, alpha_extent as u32)]);
    let meta_body = [hdlr, pitm, iloc_template.clone(), iinf, iref, iprp].concat();
    let meta_len = 12 + meta_body.len();
    let color_at = ftyp.len() + meta_len + 8;
    let alpha_at = color_at + color_extent;
    if color_at > u32::MAX as usize || alpha_at > u32::MAX as usize {
        return Err("HEIC file exceeds 4 GiB".into());
    }
    let iloc = iloc_box(&[
        (1, color_at as u32, color_extent as u32),
        (2, alpha_at as u32, alpha_extent as u32),
    ]);
    if iloc.len() != iloc_template.len() {
        return Err("HEIC item location box changed size".into());
    }
    // `meta_body` sized the box with a zero offset. The final children are
    // the same boxes with the real file offsets patched into `iloc`.
    let meta = full_box(b"meta", 0, 0, &{
        let mut body = hdlr_box();
        body.extend(pitm_box());
        body.extend(iloc);
        body.extend(iinf_box());
        body.extend(iref_box());
        body.extend(iprp_box(width, height, icc, color, alpha)?);
        body
    });
    if meta.len() != meta_len {
        return Err(format!(
            "HEIC meta box is {} bytes, location math used {meta_len}",
            meta.len()
        ));
    }
    let mut mdat_payload = Vec::with_capacity(color_extent + alpha_extent);
    mdat_payload.extend_from_slice(&(color.slice.len() as u32).to_be_bytes());
    mdat_payload.extend_from_slice(&color.slice);
    mdat_payload.extend_from_slice(&(alpha.slice.len() as u32).to_be_bytes());
    mdat_payload.extend_from_slice(&alpha.slice);
    let mdat = iso_box(b"mdat", &mdat_payload);
    let mut file = Vec::with_capacity(ftyp.len() + meta.len() + mdat.len());
    file.extend(ftyp);
    file.extend(meta);
    file.extend(mdat);
    if &file[4..12] != b"ftypheic" {
        return Err("HEIC file did not start with the heic brand".into());
    }
    Ok(file)
}

fn hdlr_box() -> Vec<u8> {
    let mut payload = vec![0u8; 4];
    payload.extend_from_slice(b"pict");
    payload.extend_from_slice(&[0u8; 12]);
    payload.push(0);
    full_box(b"hdlr", 0, 0, &payload)
}

fn pitm_box() -> Vec<u8> {
    full_box(b"pitm", 0, 0, &1u16.to_be_bytes())
}

fn iinf_box() -> Vec<u8> {
    let primary = infe_box(1, false);
    let auxiliary = infe_box(2, true);
    let mut payload = Vec::new();
    payload.extend_from_slice(&2u16.to_be_bytes());
    payload.extend(primary);
    payload.extend(auxiliary);
    full_box(b"iinf", 0, 0, &payload)
}

fn infe_box(id: u16, hidden: bool) -> Vec<u8> {
    let mut payload = Vec::new();
    payload.extend_from_slice(&id.to_be_bytes());
    payload.extend_from_slice(&0u16.to_be_bytes());
    payload.extend_from_slice(b"hvc1");
    payload.push(0);
    full_box(b"infe", 2, u32::from(hidden), &payload)
}

fn iref_box() -> Vec<u8> {
    let mut auxl = Vec::new();
    auxl.extend_from_slice(&2u16.to_be_bytes());
    auxl.extend_from_slice(&1u16.to_be_bytes());
    auxl.extend_from_slice(&1u16.to_be_bytes());
    full_box(b"iref", 0, 0, &iso_box(b"auxl", &auxl))
}

fn ispe_box(width: u32, height: u32) -> Vec<u8> {
    let mut payload = Vec::new();
    payload.extend_from_slice(&width.to_be_bytes());
    payload.extend_from_slice(&height.to_be_bytes());
    full_box(b"ispe", 0, 0, &payload)
}

fn pixi_box(bits: &[u8]) -> Vec<u8> {
    let mut payload = Vec::with_capacity(1 + bits.len());
    payload.push(bits.len() as u8);
    payload.extend_from_slice(bits);
    full_box(b"pixi", 0, 0, &payload)
}

fn aux_box() -> Vec<u8> {
    full_box(
        b"auxC",
        0,
        0,
        b"urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0",
    )
}

fn iprp_box(
    width: u32,
    height: u32,
    icc: &[u8],
    color: &ImageNals,
    alpha: &ImageNals,
) -> Result<Vec<u8>, String> {
    let ispe = ispe_box(width, height);
    let pixi_color = pixi_box(&[8, 8, 8]);
    let colr = iso_box(b"colr", &[b"prof".as_slice(), icc].concat());
    let hvcc_color = hvcc_box(
        &color.profile,
        color.chroma,
        &[&color.vps, &color.sps, &color.pps],
    )?;
    let pixi_alpha = pixi_box(&[8]);
    let hvcc_alpha = hvcc_box(
        &alpha.profile,
        alpha.chroma,
        &[&alpha.vps, &alpha.sps, &alpha.pps],
    )?;
    let aux = aux_box();
    let ipco = container(
        b"ipco",
        &[
            ispe, pixi_color, colr, hvcc_color, pixi_alpha, hvcc_alpha, aux,
        ],
    );
    let ipma = ipma_box(&[
        (1, &[(1, false), (2, false), (3, false), (4, true)]),
        (2, &[(1, false), (5, false), (6, true), (7, true)]),
    ]);
    Ok(container(b"iprp", &[ipco, ipma]))
}

fn iloc_box(items: &[(u16, u32, u32)]) -> Vec<u8> {
    // Version 1: 4-byte offsets and lengths, no base offset, no extent index,
    // construction_method 0 (the offset is a file offset).
    let mut payload = vec![0x44, 0x00];
    payload.extend_from_slice(&(items.len() as u16).to_be_bytes());
    for &(id, offset, length) in items {
        payload.extend_from_slice(&id.to_be_bytes());
        payload.extend_from_slice(&0u16.to_be_bytes());
        payload.extend_from_slice(&0u16.to_be_bytes());
        payload.extend_from_slice(&1u16.to_be_bytes());
        payload.extend_from_slice(&offset.to_be_bytes());
        payload.extend_from_slice(&length.to_be_bytes());
    }
    full_box(b"iloc", 1, 0, &payload)
}

fn ipma_box(entries: &[(u16, &[(u16, bool)])]) -> Vec<u8> {
    let mut payload = Vec::new();
    payload.extend_from_slice(&(entries.len() as u32).to_be_bytes());
    for &(id, properties) in entries {
        payload.extend_from_slice(&id.to_be_bytes());
        payload.push(properties.len() as u8);
        for &(index, essential) in properties {
            let bit = if essential { 0x80 } else { 0x00 };
            payload.push(bit | (index as u8));
        }
    }
    full_box(b"ipma", 0, 0, &payload)
}

fn hvcc_box(profile: &[u8; 12], chroma: u8, nals: &[&[u8]]) -> Result<Vec<u8>, String> {
    if nals.len() != 3 || chroma > 3 {
        return Err("HEIC decoder configuration is incomplete".into());
    }
    let mut payload = Vec::new();
    payload.push(1);
    payload.extend_from_slice(profile);
    payload.extend_from_slice(&0xF000u16.to_be_bytes());
    payload.push(0xFC);
    payload.push(0xFC | chroma);
    payload.push(0xF8);
    payload.push(0xF8);
    payload.extend_from_slice(&0u16.to_be_bytes());
    // constantFrameRate 0, one temporal layer, nested, 4-byte NAL lengths.
    payload.push(0x0f);
    payload.push(nals.len() as u8);
    for (index, nal) in nals.iter().enumerate() {
        if nal.len() > u16::MAX as usize {
            return Err("HEIC parameter set does not fit in hvcC".into());
        }
        let nal_type = match index {
            0 => 32,
            1 => 33,
            _ => 34,
        };
        payload.push(0x80 | nal_type);
        payload.extend_from_slice(&1u16.to_be_bytes());
        payload.extend_from_slice(&(nal.len() as u16).to_be_bytes());
        payload.extend_from_slice(nal);
    }
    Ok(iso_box(b"hvcC", &payload))
}

fn iso_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let size = 8 + payload.len();
    assert!(size <= u32::MAX as usize, "ISO box exceeds 4 GiB");
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&(size as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(payload);
    out
}

fn full_box(kind: &[u8; 4], version: u8, flags: u32, payload: &[u8]) -> Vec<u8> {
    assert!(flags <= 0x00ff_ffff);
    let mut body = Vec::with_capacity(4 + payload.len());
    body.push(version);
    body.push((flags >> 16) as u8);
    body.push((flags >> 8) as u8);
    body.push(flags as u8);
    body.extend_from_slice(payload);
    iso_box(kind, &body)
}

fn container(kind: &[u8; 4], children: &[Vec<u8>]) -> Vec<u8> {
    let mut payload = Vec::new();
    for child in children {
        payload.extend_from_slice(child);
    }
    iso_box(kind, &payload)
}

fn nal(kind: u8, rbsp: &[u8]) -> Vec<u8> {
    let header = (u16::from(kind) << 9) | 1;
    let mut out = Vec::with_capacity(2 + rbsp.len() + rbsp.len() / 32);
    out.extend_from_slice(&header.to_be_bytes());
    out.extend(ebsp(rbsp));
    out
}

fn ebsp(rbsp: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(rbsp.len() + rbsp.len() / 64);
    let mut zeros = 0u8;
    for &byte in rbsp {
        if zeros == 2 && byte <= 3 {
            out.push(3);
            zeros = 0;
        }
        out.push(byte);
        zeros = if byte == 0 { zeros + 1 } else { 0 };
    }
    out
}

/// 96 bits: profile_space/tier/idc, 32 compatibility flags, 48 constraint
/// bits, then level 6.2. Monochrome sets the 4:2:2/4:2:0/mono constraint
/// flags so a 4:0:0 alpha picture stays inside Main 4:4:4.
fn profile_tier_level(monochrome: bool) -> [u8; 12] {
    let mut bits = BitWriter::with_capacity(12);
    bits.write(0, 2);
    bits.write(0, 1);
    bits.write(4, 5);
    for index in 0..32 {
        bits.write(u32::from(index == 4), 1);
    }
    bits.write(1, 1);
    bits.write(0, 1);
    bits.write(1, 1);
    bits.write(1, 1);
    bits.write(1, 1);
    bits.write(1, 1);
    bits.write(1, 1);
    if monochrome {
        bits.write(1, 1);
        bits.write(1, 1);
        bits.write(1, 1);
    } else {
        bits.write(0, 1);
        bits.write(0, 1);
        bits.write(0, 1);
    }
    bits.write(1, 1);
    bits.write(1, 1);
    bits.write(1, 1);
    bits.write(0, 16);
    bits.write(0, 16);
    bits.write(0, 2);
    bits.write(0, 1);
    bits.write(186, 8);
    let bytes = bits.into_bytes();
    let mut profile = [0u8; 12];
    profile.copy_from_slice(&bytes);
    profile
}

fn vps_rbsp(profile: &[u8; 12]) -> Result<Vec<u8>, String> {
    let mut bits = BitWriter::with_capacity(64);
    bits.write(0, 4);
    bits.write_flag(true);
    bits.write_flag(true);
    bits.write(0, 6);
    bits.write(0, 3);
    bits.write_flag(true);
    bits.write(0xffff, 16);
    bits.write_bytes(profile);
    bits.write_flag(true);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write(0, 6);
    bits.write_ue(0);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.byte_alignment();
    Ok(bits.into_bytes())
}

fn sps_rbsp(
    profile: &[u8; 12],
    chroma: u32,
    padded_w: u32,
    padded_h: u32,
    width: u32,
    height: u32,
    alpha: bool,
    primaries: u8,
) -> Result<Vec<u8>, String> {
    let mut bits = BitWriter::with_capacity(128);
    bits.write(0, 4);
    bits.write(0, 3);
    bits.write_flag(true);
    bits.write_bytes(profile);
    bits.write_ue(0);
    bits.write_ue(chroma);
    if chroma == 3 {
        bits.write_flag(false);
    }
    bits.write_ue(padded_w);
    bits.write_ue(padded_h);
    let crop_right = padded_w - width;
    let crop_bottom = padded_h - height;
    bits.write_flag(crop_right != 0 || crop_bottom != 0);
    if crop_right != 0 || crop_bottom != 0 {
        bits.write_ue(0);
        bits.write_ue(crop_right);
        bits.write_ue(0);
        bits.write_ue(crop_bottom);
    }
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_flag(true);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(2);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(3);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(true);
    bits.write(7, 4);
    bits.write(7, 4);
    bits.write_ue(2);
    bits.write_ue(0);
    bits.write_flag(true);
    bits.write_ue(0);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(true);
    write_vui(&mut bits, alpha, primaries);
    bits.write_flag(false);
    bits.byte_alignment();
    Ok(bits.into_bytes())
}

fn write_vui(bits: &mut BitWriter, alpha: bool, primaries: u8) {
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(true);
    bits.write(5, 3);
    bits.write_flag(true);
    bits.write_flag(true);
    if alpha {
        bits.write(2, 8);
        bits.write(2, 8);
        bits.write(2, 8);
    } else {
        bits.write(u32::from(primaries), 8);
        bits.write(13, 8);
        bits.write(0, 8);
    }
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(true);
    bits.write_flag(true);
    bits.write_flag(false);
    bits.write_flag(true);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_ue(0);
}

fn pps_rbsp() -> Result<Vec<u8>, String> {
    let mut bits = BitWriter::with_capacity(32);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write(0, 3);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_ue(0);
    bits.write_ue(0);
    bits.write_se(0);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_se(0);
    bits.write_se(0);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_flag(true);
    bits.write_flag(false);
    bits.write_flag(true);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.write_ue(0);
    bits.write_flag(false);
    bits.write_flag(false);
    bits.byte_alignment();
    Ok(bits.into_bytes())
}

fn slice_rbsp(
    rgba: &[u8],
    width: u32,
    height: u32,
    padded_w: u32,
    padded_h: u32,
    alpha: bool,
) -> Result<Vec<u8>, String> {
    let mut cabac = Cabac::with_capacity(
        (padded_w as usize) * (padded_h as usize) * if alpha { 1 } else { 3 } + 256,
    );
    cabac.bits.write_flag(true);
    cabac.bits.write_flag(true);
    cabac.bits.write_ue(0);
    cabac.bits.write_ue(2);
    cabac.bits.write_se(0);
    cabac.bits.byte_alignment();
    cabac.start();
    let mut part = Context::part_mode();
    let cols = padded_w / CODING_BLOCK;
    let rows = padded_h / CODING_BLOCK;
    for row in 0..rows {
        for col in 0..cols {
            let last = row + 1 == rows && col + 1 == cols;
            cabac.encode_bin(1, &mut part);
            cabac.encode_trm(true);
            cabac.pcm_align();
            write_ctu(
                &mut cabac.bits,
                rgba,
                width,
                height,
                col * CODING_BLOCK,
                row * CODING_BLOCK,
                alpha,
            );
            cabac.start();
            cabac.encode_trm(last);
        }
    }
    cabac.finish();
    cabac.bits.byte_alignment();
    Ok(cabac.bits.into_bytes())
}

fn write_ctu(
    bits: &mut BitWriter,
    rgba: &[u8],
    width: u32,
    height: u32,
    origin_x: u32,
    origin_y: u32,
    alpha: bool,
) {
    let channels: &[usize] = if alpha { &[3] } else { &[1, 2, 0] };
    for &channel in channels {
        let mut row = [0u8; CODING_BLOCK as usize];
        for y in 0..CODING_BLOCK {
            let sample_y = origin_y + y;
            for x in 0..CODING_BLOCK {
                let sample_x = origin_x + x;
                row[x as usize] = if sample_x < width && sample_y < height {
                    rgba[((sample_y * width + sample_x) * 4) as usize + channel]
                } else {
                    0
                };
            }
            bits.write_bytes(&row);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::heic::{decode_ipcm, ipcm};

    #[test]
    fn profile_bytes_name_main_444_still_level_6_2() {
        let color = profile_tier_level(false);
        let alpha = profile_tier_level(true);
        assert_eq!(color[0], 0x04, "profile_idc 4");
        assert_eq!(color[1], 0x08, "compatible with profile 4 only");
        assert_eq!(color[11], 186);
        assert_eq!(alpha[0], 0x04);
        assert_ne!(color[5], alpha[5], "monochrome constraint bits differ");
        assert_eq!(color.len(), 12);
    }

    fn synthetic_icc() -> Vec<u8> {
        let mut icc = vec![0u8; 128];
        icc[16..20].copy_from_slice(b"RGB ");
        icc[36..40].copy_from_slice(b"acsp");
        icc
    }

    #[test]
    fn encode_roundtrips_exact_i_pcm_rgba_and_icc() {
        let (w, h) = (37u32, 29u32);
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                rgba.push(((x * 7 + y * 3) & 0xff) as u8);
                rgba.push(((x * 5 + y * 11) & 0xff) as u8);
                rgba.push(((x * 13 + y * 2) & 0xff) as u8);
                rgba.push(if (x + y) % 5 == 0 {
                    0
                } else {
                    ((x * 9 + 64) & 0xff) as u8
                });
            }
        }
        let icc = synthetic_icc();
        let encoded = encode(&rgba, w, h, &icc, 1).unwrap();
        let decoded = decode_ipcm(&encoded).unwrap();
        assert_eq!(decoded.width, w);
        assert_eq!(decoded.height, h);
        assert_eq!(decoded.rgba, rgba);
        assert_eq!(decoded.icc.as_deref(), Some(icc.as_slice()));
        assert!(decode_ipcm(b"not-a-heic-file").is_err());
    }

    #[test]
    fn encode_rejects_invalid_icc_primaries_and_dimensions() {
        let icc = synthetic_icc();
        let rgba = [0u8; 4 * 4 * 4];
        assert!(encode(&rgba, 4, 4, b"short", 1).is_err());
        let mut bad_icc = icc.clone();
        bad_icc[36..40].copy_from_slice(b"nope");
        assert!(encode(&rgba, 4, 4, &bad_icc, 1).is_err());
        assert!(encode(&rgba, 4, 4, &icc, 7).is_err());
        assert!(encode(&rgba, 0, 4, &icc, 1).is_err());
        assert!(encode(&rgba[..4], 4, 4, &icc, 1).is_err());
        assert_eq!(ipcm::CODING_BLOCK, 32);
    }
}
