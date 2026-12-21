//! FXC workarounds for the native DX12 compiler. The shared shaders remain the
//! source used by Metal, Vulkan, and the browser.
use futureox_design_kernel::gpu::{BYTE_VECTOR_SHADER, VECTOR_SHADER, area_shader};

pub struct Dx12Sources {
    pub vector: String,
    pub byte_vector: String,
    pub area: String,
}

pub fn sources() -> Result<Dx12Sources, String> {
    sources_from(
        include_str!("dx12/vector.wgsl"),
        include_str!("dx12/coverage64.wgsl"),
    )
}

/// Compose the DX12 overrides from raw text. Line endings are normalized first:
/// a Windows checkout (`core.autocrlf=true`) delivers CRLF, and the function
/// delimiter below is line-based, so an unnormalized CRLF override would be
/// treated as one chunk and duplicate every function in the composed shader.
fn sources_from(vector_overrides: &str, coverage_overrides: &str) -> Result<Dx12Sources, String> {
    let mut shaders = Dx12Sources {
        vector: VECTOR_SHADER.to_owned(),
        byte_vector: BYTE_VECTOR_SHADER.to_owned(),
        area: area_shader(),
    };
    let vector_overrides = normalize_line_endings(vector_overrides);
    for replacement in vector_overrides.trim().split("\n// DX12 function\n") {
        let name = function_name(replacement)?;
        replace_function(&mut shaders.vector, name, replacement)?;
        replace_function(&mut shaders.byte_vector, name, replacement)?;
        // These are the vector helpers also included in the area-only shader.
        if matches!(name, "setSatRN" | "setLumRN") {
            replace_function(&mut shaders.area, name, replacement)?;
        }
    }
    let coverage_overrides = normalize_line_endings(coverage_overrides);
    for replacement in coverage_overrides.trim().split("\n// DX12 function\n") {
        replace_function(&mut shaders.area, function_name(replacement)?, replacement)?;
    }
    Ok(shaders)
}

fn normalize_line_endings(source: &str) -> std::borrow::Cow<'_, str> {
    if source.contains('\r') {
        std::borrow::Cow::Owned(source.replace("\r\n", "\n"))
    } else {
        std::borrow::Cow::Borrowed(source)
    }
}

fn function_name(source: &str) -> Result<&str, String> {
    source
        .strip_prefix("fn ")
        .and_then(|source| source.split_once('('))
        .map(|(name, _)| name)
        .ok_or_else(|| "Invalid DX12 shader override".to_owned())
}

fn replace_function(shader: &mut String, name: &str, replacement: &str) -> Result<(), String> {
    let signature = format!("\nfn {name}(");
    let mut functions = shader.match_indices(&signature);
    let Some((line, _)) = functions.next() else {
        return Err(format!("Missing shader function: {name}"));
    };
    if functions.next().is_some() {
        return Err(format!("Ambiguous shader function: {name}"));
    }
    let start = line + 1;
    let Some(body) = shader[start..].find('{') else {
        return Err(format!("Missing shader body: {name}"));
    };
    let mut line_start = start + body;
    let mut depth = 0;
    for line in shader[line_start..].split_inclusive('\n') {
        let code = line.split_once("//").map_or(line, |(code, _)| code);
        for (offset, byte) in code.bytes().enumerate() {
            match byte {
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        shader.replace_range(start..line_start + offset + 1, replacement);
                        return Ok(());
                    }
                }
                _ => (),
            }
        }
        line_start += line.len();
    }
    Err(format!("Unclosed shader body: {name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crlf_overrides_compose_the_same_functions_as_lf() {
        let vector = include_str!("dx12/vector.wgsl");
        let coverage = include_str!("dx12/coverage64.wgsl");
        let as_crlf = |source: &str| source.replace("\r\n", "\n").replace('\n', "\r\n");
        let lf = sources_from(vector, coverage).expect("LF overrides compose");
        let windows =
            sources_from(&as_crlf(vector), &as_crlf(coverage)).expect("CRLF overrides compose");
        assert_eq!(windows.vector, lf.vector);
        assert_eq!(windows.byte_vector, lf.byte_vector);
        assert_eq!(windows.area, lf.area);
    }

    #[test]
    fn dx12_vector_overrides_tint_glass_and_keep_sketch_material_optics() {
        let composed = sources().expect("DX12 sources compose");
        let override_source = include_str!("dx12/vector.wgsl");
        assert!(override_source.contains("fn applyGlassTint(result:vec4<f32>)"));
        assert!(override_source.contains("let tint=u(15);"));
        for shader in [&composed.vector, &composed.byte_vector] {
            assert!(
                shader.matches("result=applyGlassTint(result);").count() >= 2,
                "DX12 glass outputs must apply u(15) tint in both glass modes"
            );
            assert!(shader.contains("result=applyGlassTint(result);"));
            // Overridden materialGlass implements the Sketch radial optics branch.
            assert!(shader.contains("fn materialGlass"));
            assert!(shader.contains("u(10).w>1.5"));
            assert!(shader.contains("u(12).x"));
        }
    }
}
