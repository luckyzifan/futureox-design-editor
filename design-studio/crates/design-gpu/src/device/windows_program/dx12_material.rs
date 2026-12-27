//! Byte-only DX12 material variants. No specialization of a software raster,
//! managed or generic slot. Match the original operations before rewriting.
use super::{INVALID, take_block};

fn body(source: &str, name: &str) -> Result<std::ops::Range<usize>, &'static str> {
    let (_, tail) = source.split_once(name).ok_or(INVALID)?;
    let (_, tail) = tail.split_once('{').ok_or(INVALID)?;
    let start = source.len() - tail.len();
    Ok(start..start + take_block(tail)?.0.len())
}

pub(super) fn export_step(source: &mut String) -> Result<(), &'static str> {
    let range = body(source, "fn figmaExportStep(")?;
    let code = source[range.clone()].split_whitespace().collect::<String>();
    if !source.contains("const BYTE_SURFACE:bool=true;")
        || !source.contains("figmaDevicePair(sourceD,p,u(1)),false);")
        || code
            != concat!(
                "if(software){returnsoftwareBlendBytes(previous,softwareEncodeBytes(source),softwareEncodeByte(weight));}",
                "letdst:vec4<f32>=figmaExactByteValue(previous);",
                "letvalue:vec4<f32>=clamp(vec4<f32>(constantColorBlendRN(source.x,dst.x,weight),",
                "constantColorBlendRN(source.y,dst.y,weight),constantColorBlendRN(source.z,dst.z,weight),",
                "constantColorBlendRN(source.w,dst.w,weight)),vec4<f32>(0),vec4<f32>(1));",
                "returnvec4<u32>(figmaEncodeUnorm8(value.x),figmaEncodeUnorm8(value.y),",
                "figmaEncodeUnorm8(value.z),figmaEncodeUnorm8(value.w));"
            )
    {
        return Err(INVALID);
    }
    // All callers upload termCount=9. Each scalar reads the previous pass's
    // *encoded* byte. The four passes and their weight bits stay in order.
    let begin = source[range.clone()].find("let dst:").ok_or(INVALID)?;
    source.replace_range(
        range.start + begin..range.end,
        "
 let dst=figmaExactByteValue(previous);
 var encoded=vec4<u32>(0u);
 for(var i=0u;i<min(u32(u(63).z),4u);i++){
  let value=clamp(constantColorBlendRN(source[i],dst[i],weight),0.,1.);
  encoded=select(encoded,vec4<u32>(figmaEncodeUnorm8(value)),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
 }
 return encoded;
",
    );
    Ok(())
}

#[cfg(windows)]
pub(super) fn byte_optics(source: &mut String, captured: bool) -> Result<(), &'static str> {
    if !captured {
        // These two returns behind the false float predicate otherwise
        // keep the full wide HDR accumulator reachable during lowering.
        for (name, call) in [
            ("fn opticalRay(", "materialSample("),
            ("fn opticalRayChannelAlpha(", "bsBilinearChannelAlpha("),
        ] {
            let range = body(source, name)?;
            let guard = "if(!BYTE_SURFACE){";
            let start = range.start + source[range.clone()].find(guard).ok_or(INVALID)?;
            let (branch, _) = take_block(&source[start + guard.len()..range.end])?;
            if !branch.trim().starts_with(&format!("return {call}"))
                || branch.matches(';').count() != 1
            {
                return Err(INVALID);
            }
            source.replace_range(start..start + guard.len() + branch.len() + 1, "");
        }
        super::compact_division(source)?;
    }
    // Upload fixes u(11).z to exactly three for these two slots. Tint only
    // RGB, retaining the alpha exits and the separately rounded products.
    let range = body(source, "fn applyGlassTint(")?;
    let (prefix, old) = source[range.clone()]
        .split_once("return vec4<f32>(")
        .ok_or(INVALID)?;
    let expected = ["x", "y", "z"]
        .map(|c| format!("addRN(mulRN(tint.{c},result.a),mulRN(result.{c},inverse)),"))
        .concat()
        + "result.a);";
    if old.split_whitespace().collect::<String>() != expected {
        return Err(INVALID);
    }
    source.replace_range(
        range.start + prefix.len()..range.end,
        "
 var tinted=result;
 for(var i=0u;i<min(u32(u(11).z),3u);i++){
  let value=addRN(mulRN(tint[i],result.a),mulRN(result[i],inverse));
  tinted=select(tinted,vec4<f32>(value),vec4<bool>(i==0u,i==1u,i==2u,false));
 }
 return tinted;
",
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::*;

    #[test]
    fn export_is_exactly_one_scalar_call_only_on_fxc_device_resolve() {
        for compiler in ["fxc", "dynamic-dxc", "static-dxc"] {
            let (programs, _, _) = sources(true, Some(compiler), false).unwrap();
            let full = specialize(&programs.byte, 24, DEVICE_RESOLVE).unwrap();
            let active = reachable::paint_source(&full).unwrap();
            assert_eq!(
                active.contains("constantColorBlendRN(source[i]"),
                compiler == "fxc"
            );
            assert!(active.contains("fn figmaEncodeUnorm8("));
            assert!(
                !specialize(&programs.byte, 24, 24)
                    .unwrap()
                    .contains("constantColorBlendRN(source[i]")
            );
            if compiler == "fxc" {
                let drift = programs
                    .byte
                    .replace("source.y,dst.y,weight", "source.y,dst.z,weight");
                assert!(specialize(&drift, 24, DEVICE_RESOLVE).is_err());
            }
            super::super::tests::validate(&active);
        }
    }

    #[cfg(windows)]
    #[test]
    fn both_fxc_byte_glass_slots_drop_the_managed_sampler() {
        let (programs, _, _) = sources(true, Some("fxc"), false).unwrap();
        for key in [LOCAL_BYTE_GLASS, CAPTURED_BYTE_GLASS] {
            let active =
                reachable::paint_source(&specialize(&programs.byte, 34, key).unwrap()).unwrap();
            assert!(active.contains("mulRN(tint[i],result.a)"));
            assert!(!active.contains("fn bsBilinearWide("));
            assert!(active.contains("fn figmaSampleQ8Pair("));
            assert_eq!(
                active.contains("fmaRN(f32(tap)"),
                key == CAPTURED_BYTE_GLASS
            );
            super::super::tests::validate(&active);
        }
    }
}
