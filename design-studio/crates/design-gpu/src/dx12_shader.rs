//! FXC workarounds for the native DX12 compiler. The shared shaders remain the
//! source used by Metal, Vulkan, and the browser.
use futureox_design_kernel::gpu::{BYTE_VECTOR_SHADER, VECTOR_SHADER, area_shader};

pub struct Dx12Sources {
    pub vector: String,
    pub byte_vector: String,
    pub area: String,
}

pub fn sources() -> Result<Dx12Sources, String> {
    let mut shaders = Dx12Sources {
        vector: VECTOR_SHADER.to_owned(),
        byte_vector: BYTE_VECTOR_SHADER.to_owned(),
        area: area_shader(),
    };
    for replacement in include_str!("dx12/vector.wgsl")
        .trim()
        .split("\n// DX12 function\n")
    {
        let name = function_name(replacement)?;
        replace_function(&mut shaders.vector, name, replacement)?;
        replace_function(&mut shaders.byte_vector, name, replacement)?;
        // These are the vector helpers also included in the area-only shader.
        if matches!(name, "setSatRN" | "setLumRN") {
            replace_function(&mut shaders.area, name, replacement)?;
        }
    }
    for replacement in include_str!("dx12/coverage64.wgsl")
        .trim()
        .split("\n// DX12 function\n")
    {
        replace_function(&mut shaders.area, function_name(replacement)?, replacement)?;
    }
    Ok(shaders)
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
