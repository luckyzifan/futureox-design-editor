//! Keep the managed four-plane resolve bounded before HLSL lowering.
use super::{INVALID, take_block};

pub(super) fn compact(source: &mut String) -> Result<(), &'static str> {
    let begin = source.find("fn resolveFour(").ok_or(INVALID)?;
    let body = begin + source[begin..].find('{').ok_or(INVALID)? + 1;
    let (helper, _) = take_block(&source[body..])?;
    let expected = "var sum=input;for(var y=0;y<2;y=y+1){for(var x=0;x<2;x=x+1){sum=addRN4(sum,mulRN4(at(tex,p+vec2<f32>(f32(x),f32(y)),r),vec4<f32>(0.0625)));}}return sum;";
    let calls = "var sum=vec4<f32>(0);sum=resolveFour(sum,sourceA,q,u(1));sum=resolveFour(sum,sourceB,q,u(2));sum=resolveFour(sum,sourceC,q,u(3));return resolveFour(sum,sourceD,q,u(1));";
    if helper != expected
        || source.matches("resolveFour(").count() != 5
        || !source.contains("const BYTE_SURFACE:bool=false;")
    {
        return Err(INVALID);
    }
    let start = source
        .find("if(mode==24){let q=(p-u(9).xy)/u(9).z-0.5;")
        .ok_or(INVALID)?;
    let at = start + "if(mode==24){let q=(p-u(9).xy)/u(9).z-0.5;".len();
    if !source[at..].starts_with(calls) || at <= body {
        return Err(INVALID);
    }
    // Host constants wordLimit=19, termCount=9 keep both trip counts
    // dynamic. Preserve the original A,B,C,D then y,x order per channel.
    source.replace_range(at..at + calls.len(), "return resolvePlanes(q);");
    let end = body + expected.len() + 1;
    source.replace_range(begin..end, include_str!("../../dx12/resolve-planes.wgsl"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::device::windows_program::{reachable, sources, specialize};

    #[test]
    fn resolve_only_rewrites_the_expected_managed_dx12_sequence() {
        for compiler in ["fxc", "dynamic-dxc", "static-dxc", "auto"] {
            let (programs, _, _) = sources(true, Some(compiler), false).unwrap();
            let selected = specialize(&programs.float, 24, 24).unwrap();
            let active = reachable::paint_source(&selected).unwrap();
            assert_eq!(active.matches("fn resolvePlanes(").count(), 1);
            assert!(!active.contains("resolveFour("));
            assert!(!active.contains("figmaSpatialResolve("));
            assert!(!active.contains("softwareSpatialTaps("));
            assert!(!programs.byte.contains("fn resolvePlanes("));
            let module = naga::front::wgsl::parse_str(&active).unwrap();
            naga::valid::Validator::new(
                naga::valid::ValidationFlags::all(),
                naga::valid::Capabilities::all(),
            )
            .validate(&module)
            .unwrap();
        }
        let (vk, _, _) = sources(false, None, false).unwrap();
        assert!(!vk.float.contains("fn resolvePlanes("));
        assert!(compact(&mut vk.float.replace("sourceD,q,u(1)", "sourceD,q,u(2)")).is_err());
    }
}
