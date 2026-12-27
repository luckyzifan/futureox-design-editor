//! On the CPU each device tap goes through Pixel::straight_rgba8 and
//! fidelity::premultiplied_bytes before the spatial filter. This round trip
//! preserves every byte at or below alpha and caps brighter optical highlights
//! at alpha. Applying the cap *after* summing lets a bright tap leak into
//! neighbouring taps. The opaque endpoint correction is unaffected.
use super::{INVALID, take_block};

const RAW: &str = "return figmaQuarterSum(a+b+c+d);";
const RESOLVED: &str =
    "return figmaQuarterSum(min(a,a.wwww)+min(b,b.wwww)+min(c,c.wwww)+min(d,d.wwww));";

pub(super) fn prepare(shader: &mut String) -> Result<(), &'static str> {
    let (_, rest) = shader.split_once("fn figmaDevicePair(").ok_or(INVALID)?;
    let (_, rest) = rest.split_once('{').ok_or(INVALID)?;
    let (body, _) = take_block(rest)?;
    let offset = body.trim_end().strip_suffix(RAW).ok_or(INVALID)?.len();
    if !shader.contains("const BYTE_SURFACE:bool=true;")
        || body.matches("vec4<u32>(round(at(tex,").count() != 4
    {
        return Err(INVALID);
    }
    let start = shader.len() - rest.len() + offset;
    shader.replace_range(start..start + RAW.len(), RESOLVED);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{DEVICE_RESOLVE, reachable, sources, specialize, tests::validate};
    use super::*;
    use futureox_design_kernel::blend::Pixel;

    #[test]
    fn byte_tap_matches_every_cpu_straight_round_trip() {
        for alpha in 0..=255u32 {
            for color in 0..=255u32 {
                let pixel = Pixel([color as f32 / 255., 0., 0., alpha as f32 / 255.]);
                let [straight, _, _, a] = pixel.straight_rgba8();
                assert_eq!(u32::from(a), alpha);
                let premultiplied = (u32::from(straight) * alpha + 127) / 255;
                assert_eq!(premultiplied, color.min(alpha), "c={color}, a={alpha}");
            }
        }
    }

    #[test]
    fn only_device_byte_taps_change_before_the_quarter_sum() {
        for (dx12, compiler) in [
            (true, Some("fxc")),
            (true, Some("dynamic-dxc")),
            (false, None),
        ] {
            let (programs, _, _) = sources(dx12, compiler, false).unwrap();
            let code = specialize(&programs.byte, 24, DEVICE_RESOLVE).unwrap();
            let used = reachable::paint_source(&code).unwrap();
            validate(&used);
            assert_eq!(used.matches(RESOLVED).count(), 1);
            assert!(!used.contains(RAW));
            assert!(
                !specialize(&programs.byte, 24, 24)
                    .unwrap()
                    .contains(RESOLVED)
            );
            assert!(!programs.float.contains(RESOLVED));
            let drift = programs
                .byte
                .replace(RAW, "return figmaQuarterSum(a+d+b+c);");
            assert!(specialize(&drift, 24, DEVICE_RESOLVE).is_err());
        }
    }
}
