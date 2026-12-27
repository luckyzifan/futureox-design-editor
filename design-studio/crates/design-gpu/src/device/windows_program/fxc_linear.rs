//! DX12 inlines the polar angle and radial distance arithmetic before
//! folding the uniform kind. Share the byte gradient program everywhere
//! except a proven linear draw on a known Windows compiler.
use super::{
    BYTE_GRADIENT, BYTE_GRADIENT_MASKED, FXC_LINEAR, FXC_LINEAR_MASKED, INVALID, take_block,
};

pub(super) fn key(slot: usize, kind: f32, compiler: Option<&str>) -> usize {
    if kind != 1. || !matches!(compiler, Some("fxc" | "dynamic-dxc" | "static-dxc")) {
        return slot;
    }
    match slot {
        BYTE_GRADIENT => FXC_LINEAR,
        BYTE_GRADIENT_MASKED => FXC_LINEAR_MASKED,
        _ => slot,
    }
}

// Copy the original linear block, including fixed-point evaluation and both
// spread modes. Reject a different dispatch shape rather than dropping work.
pub(super) fn restrict(shader: &mut String, mode: usize, slot: usize) -> Result<(), &'static str> {
    if !matches!((mode, slot), (2, FXC_LINEAR) | (16, FXC_LINEAR_MASKED))
        || !shader.contains("const BYTE_SURFACE:bool=true;")
        || !shader.contains("let t=gradientT(p,q,kind);")
    {
        return Err(INVALID);
    }
    let signature = "fn gradientT(p:vec2<f32>,q:vec2<f32>,kind:i32)->f32{";
    let (_, rest) = shader.split_once(signature).ok_or(INVALID)?;
    let (body, _) = take_block(rest)?;
    let linear = body
        .trim_start()
        .strip_prefix("var t=0.;")
        .ok_or(INVALID)?
        .trim_start()
        .strip_prefix("if(kind==1){")
        .ok_or(INVALID)?;
    let (selected, others) = take_block(linear)?;
    let (_, radial) = take_block(
        others
            .trim_start()
            .strip_prefix("else if(kind==4||kind==5){")
            .ok_or(INVALID)?,
    )?;
    let (_, tail) = take_block(radial.trim_start().strip_prefix("else{").ok_or(INVALID)?)?;
    if tail.trim() != "return clamp(t,0.,1.);" || !selected.contains("fixedLinear(") {
        return Err(INVALID);
    }
    let start = shader.len() - rest.len();
    let replacement = format!("var t=0.;{{{selected}}}{tail}");
    shader.replace_range(start..start + body.len(), &replacement);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{SLOTS, reachable, slot, specialize, tests::validate};
    use super::*;

    #[test]
    fn only_ordinary_linear_byte_draws_get_private_dx12_keys() {
        let mut u = [0.; 256];
        for (mode, base, linear) in [
            (2, BYTE_GRADIENT, FXC_LINEAR),
            (16, BYTE_GRADIENT_MASKED, FXC_LINEAR_MASKED),
        ] {
            u[28] = 1.;
            for compiler in ["fxc", "dynamic-dxc", "static-dxc"] {
                assert_eq!(key(slot(mode, &u), u[28], Some(compiler)), linear);
            }
            assert!(linear < SLOTS);
            for compiler in [None, Some("dxc")] {
                assert_eq!(key(slot(mode, &u), u[28], compiler), base);
            }
            for (i, v) in [
                (240, 1.),
                (199, -1.),
                (34, -1.),
                (28, 2.),
                (28, 4.),
                (28, 5.),
                (28, f32::NAN),
            ] {
                let mut other = u;
                other[i] = v;
                let ordinary = slot(mode, &other);
                assert_eq!(key(ordinary, other[28], Some("fxc")), ordinary);
            }
        }
    }

    #[test]
    fn keeps_linear_projection_spread_and_byte_rounding() {
        let source = futureox_design_kernel::gpu::BYTE_VECTOR_SHADER;
        for (mode, linear) in [(2, FXC_LINEAR), (16, FXC_LINEAR_MASKED)] {
            let full = specialize(source, mode, linear).unwrap();
            let used = reachable::paint_source(&full).unwrap();
            validate(&used);
            for retained in [
                "fixedLinear(p+u(46).xy)",
                "let uv=paintUV(q)",
                "spread == -2.",
                "spread == -3.",
                "return clamp(t,0.,1.);",
                "colourMix(left.r,right.r,k)",
                "paint=round(rgba*opacity)/255.",
            ] {
                assert!(used.contains(retained), "{retained}");
            }
            assert!(!used.contains("fn atan2RN("));
            let drift = source.replace("else if(kind==4||kind==5){", "else if(kind>=4){");
            assert!(specialize(&drift, mode, linear).is_err());
            assert!(specialize(source, 3, linear).is_err());
        }
    }
}
