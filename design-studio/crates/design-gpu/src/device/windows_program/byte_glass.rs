//! Keep the two exact byte optics programs separate. A captured ray uses
//! clamped coordinates, fused accumulation and reciprocal multiplication.
//! A local ray uses a relative offset, separate rounding and division.
use super::{INVALID, take_block};

pub(super) fn specialize(source: &mut String, captured: bool) -> Result<(), &'static str> {
    let ray = "if(BYTE_SURFACE&&u(12).x>0.5){";
    let spectrum = "if(capturedSpectrum){";
    let flag = "let capturedSpectrum:bool=BYTE_SURFACE&&u(12).x>0.5;";
    if !source.contains("const BYTE_SURFACE:bool=true;")
        || source.matches(ray).count() != 2
        || source.matches(spectrum).count() != 3
        || !source.contains(flag)
        || !source.contains("return analyticGlass(p);")
    {
        return Err(INVALID);
    }
    // The two optical ray functions have a returning capture block
    // followed by the ordinary path. All four taps stay inside each path.
    for name in ["fn opticalRay(", "fn opticalRayChannelAlpha("] {
        let start = body_start(source, name)?;
        let (body, _) = take_block(&source[start..])?;
        let (capture, local) = take_block(body.trim_start().strip_prefix(ray).ok_or(INVALID)?)?;
        if !capture.contains("return ") || !local.contains("let offset:") {
            return Err(INVALID);
        }
        let chosen = if captured { capture } else { local }.to_owned();
        source.replace_range(start..start + body.len(), &chosen);
    }
    let start = source.find(flag).ok_or(INVALID)?;
    source.replace_range(
        start..start + flag.len(),
        &format!("let capturedSpectrum:bool={captured};"),
    );
    for _ in 0..3 {
        let at = source.find(spectrum).ok_or(INVALID)?;
        let (capture, rest) = take_block(&source[at + spectrum.len()..])?;
        let (local, rest) = take_block(rest.strip_prefix("else{").ok_or(INVALID)?)?;
        let chosen = if captured { capture } else { local }.to_owned();
        source.replace_range(at..source.len() - rest.len(), &chosen);
    }
    // Only the device-specific keys get here. The host wrote zero to
    // u(63).y, including for the Q8 pair and output encoding helpers.
    let start = body_start(source, "fn softwareRasterByte(")?;
    let (body, _) = take_block(&source[start..])?;
    if !body.contains("return BYTE_SURFACE&&u(63).y>0.5&&") {
        return Err(INVALID);
    }
    source.replace_range(start..start + body.len(), "return false;");
    Ok(())
}

fn body_start(source: &str, name: &str) -> Result<usize, &'static str> {
    let at = source.find(name).ok_or(INVALID)?;
    Ok(at + source[at..].find('{').ok_or(INVALID)? + 1)
}
