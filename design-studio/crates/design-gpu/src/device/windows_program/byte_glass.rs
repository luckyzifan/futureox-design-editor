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
    if source.contains("fn fxcDeviceFourPass(") {
        compact_fxc(source, captured)?;
    }
    Ok(())
}

// Only FXC and the two host-validated byte-glass slots. Both draw paths
// upload nine sampler terms at u(63).z. Keep the tap order, and keep the
// captured FMA distinct from the separately rounded local operations.
fn compact_fxc(source: &mut String, captured: bool) -> Result<(), &'static str> {
    super::dx12_material::byte_optics(source, captured)?;
    use_spectrum(source, captured)?;
    super::fxc_rounded_ops(source)?;
    super::compact_rounded_vectors(source)?;
    let (from, expression) = if captured {
        (
            "result=vec4<f32>(fmaRN(value.x,weight,result.x),fmaRN(value.y,weight,result.y),fmaRN(value.z,weight,result.z),fmaRN(value.w,weight,result.w));",
            "fmaRN(value[i],weight,result[i])",
        )
    } else {
        (
            "result=vec4<f32>(divideRN(result.x,weights),divideRN(result.y,weights),divideRN(result.z,weights),divideRN(result.w,weights));",
            "divideRN(result[i],weights)",
        )
    };
    let start = body_start(source, "fn analyticGlass(")?;
    let (body, _) = take_block(&source[start..])?;
    if body.matches(from).count() != 1 {
        return Err(INVALID);
    }
    let at = start + body.find(from).ok_or(INVALID)?;
    source.replace_range(
        at..at + from.len(),
        &format!(
            "for(var i=0u;i<min(u32(u(63).z),4u);i++){{
              result=select(result,vec4<f32>({expression}),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
            }}"
        ),
    );
    Ok(())
}

fn body_start(source: &str, name: &str) -> Result<usize, &'static str> {
    let at = source.find(name).ok_or(INVALID)?;
    Ok(at + source[at..].find('{').ok_or(INVALID)? + 1)
}

// Only the two FXC hardware slots get here. The matching CPU routine
// writes these eight rows on every draw, including on a PSO cache hit.
fn use_spectrum(source: &mut String, captured: bool) -> Result<(), &'static str> {
    let start = body_start(source, "fn analyticGlass(")?;
    let (body, _) = take_block(&source[start..])?;
    let tap = if captured {
        "t=fmaRN(f32(tap),0.14285715,-0.5);"
    } else {
        "t=addRN(mulRN(f32(tap),0.14285715),-0.5);"
    };
    let mut out = body.to_owned();
    for (from, to) in [
        ("var weights:f32=0.;", "let weights=u(24).x;"),
        ("var t:f32=0.;", "let spectrum=u(16u+tap);"),
        (tap, ""),
        (
            "let weight:f32=addRN(1.,-abs(mulRN(t,2.)));",
            "let weight=spectrum.w;",
        ),
        (
            "let phase:f32=addRN(t,addRN(0.5,-mulRN(f32(channel),0.5)));",
            "",
        ),
        ("addRN(1.,mulRN(phase,dispersion))", "spectrum[channel]"),
        ("weights=addRN(weights,weight);", ""),
    ] {
        if out.matches(from).count() != 1 {
            return Err(INVALID);
        }
        out = out.replacen(from, to, 1);
    }
    source.replace_range(start..start + body.len(), &out);
    Ok(())
}
