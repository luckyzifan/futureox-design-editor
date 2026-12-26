//! DX12 FXC expands all four copies of the byte export arithmetic before
//! optimization. Keep one call in a uniform loop. Do not reassociate, average
//! planes, or accumulate in float: every step reads the preceding rounded bytes.
use super::INVALID;

pub(super) fn prepare(source: &mut String) -> Result<(), &'static str> {
    let start = "return figmaFourPass(figmaDevicePair(";
    let steps = [
        "var result:vec4<u32>=figmaExportStep(vec4<u32>(0u),d,1.,software);",
        "result=figmaExportStep(result,a,0.5,software);",
        "result=figmaExportStep(result,c,bitcast<f32>(0x3eaaaaabu),software);",
        "result=figmaExportStep(result,b,0.25,software);",
        "if(software){return softwareByteValue(result);}",
        "return figmaExactByteValue(result);",
    ];
    let (_, original) = source.split_once("fn figmaFourPass(").ok_or(INVALID)?;
    let (_, original) = original.split_once('{').ok_or(INVALID)?;
    let (body, _) = super::take_block(original)?;
    if !body
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .eq(steps)
        || source.matches(start).count() != 1
        || !source.contains("figmaDevicePair(sourceD,p,u(1)),false);")
    {
        return Err(INVALID);
    }
    let at = source.find(start).ok_or(INVALID)?;
    source.replace_range(
        at..at + start.len(),
        "return fxcDeviceFourPass(figmaDevicePair(",
    );
    let offset = source.find("fn figmaSpatialResolve(").ok_or(INVALID)?;
    source.insert_str(
        offset,
        concat!(include_str!("../../dx12/fxc-byte-resolve.wgsl"), "\n"),
    );
    Ok(())
}
