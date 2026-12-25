//! Local authored WGSL shader fills/effects and sandboxed canvas Code Layer
//! metadata. These records are inert document data: validation is fail-closed,
//! bounded, and matches the TypeScript admission contract in `shader-model.ts`
//! and `code-layer.ts`. No host/network capability is implied.
use crate::scene::{Effect, Paint};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SHADER_CODE_LAYER_SCHEMA: u32 = 44;
pub const MAX_SHADER_SOURCE_CHARS: usize = 16384;
pub const MAX_SHADER_UNIFORMS: usize = 16;
pub const MAX_CODE_LAYER_SOURCE_CHARS: usize = 32768;
const MAX_NUMBER: f64 = 1e7;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShaderUniform {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub value: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShaderDefinition {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub language: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_point: Option<String>,
    pub source: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub uniforms: Vec<ShaderUniform>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodeLayer {
    pub language: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub autoplay: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<u32>,
}

fn finite(value: f64) -> bool {
    value.is_finite() && value.abs() <= MAX_NUMBER
}

fn valid_identifier(value: &str, max: usize) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else { return false };
    if !(first.is_ascii_alphabetic() || first == '_') || value.len() > max {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn valid_hex_color(value: &str) -> bool {
    (value.len() == 4 || value.len() == 5 || value.len() == 7 || value.len() == 9)
        && value.starts_with('#')
        && value[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn strip_wgsl_comments(source: &str) -> Option<String> {
    let chars: Vec<char> = source.chars().collect();
    let mut out = String::with_capacity(source.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '/' && chars.get(i + 1) == Some(&'/') {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            out.push(' ');
            continue;
        }
        if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
            let mut depth = 1;
            i += 2;
            while i < chars.len() && depth > 0 {
                if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                    depth += 1;
                    i += 2;
                } else if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if depth != 0 {
                return None;
            }
            out.push(' ');
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    Some(out)
}

fn balanced_delimiters(source: &str) -> bool {
    let mut stack = Vec::new();
    for ch in source.chars() {
        match ch {
            '(' | '[' | '{' => stack.push(ch),
            ')' => if stack.pop() != Some('(') { return false },
            ']' => if stack.pop() != Some('[') { return false },
            '}' => if stack.pop() != Some('{') { return false },
            _ => {}
        }
    }
    stack.is_empty()
}

fn banned_word(word: &str) -> bool {
    matches!(
        word,
        "loop" | "while" | "for" | "continuing" | "break" | "continue" | "discard"
            | "storage" | "workgroup" | "uniform" | "atomic" | "ptr" | "struct" | "alias"
            | "enable" | "requires" | "diagnostic" | "const_assert"
    ) || word.starts_with("texture")
        || word.starts_with("atomic")
        || matches!(word, "workgroupBarrier" | "storageBarrier")
}

pub fn shader_source_error(source: &str, entry_point: &str) -> Option<String> {
    if source.trim().is_empty() {
        return Some("着色器源码不能为空".into());
    }
    if source.encode_utf16().count() > MAX_SHADER_SOURCE_CHARS {
        return Some("着色器源码超过限制".into());
    }
    if source
        .chars()
        .any(|c| c.is_control() && c != '\t' && c != '\n' && c != '\r')
    {
        return Some("着色器源码包含不允许的控制字符".into());
    }
    let Some(stripped) = strip_wgsl_comments(source) else {
        return Some("着色器源码包含未闭合的注释".into());
    };
    if stripped.contains('"') || stripped.contains('\'') || stripped.contains('`') || stripped.contains("${") {
        return Some("着色器源码包含不允许的字符串".into());
    }
    if !balanced_delimiters(&stripped) {
        return Some("着色器源码括号不匹配".into());
    }
    let compact: String = stripped.chars().filter(|c| !c.is_whitespace()).collect();
    for forbidden in [
        "@vertex", "@compute", "@group", "@binding", "@workgroup_size", "@id", "var<", "ptr<",
    ] {
        if compact.contains(forbidden) {
            return Some(format!("着色器源码不被允许：{forbidden}"));
        }
    }
    let mut locations = compact.as_str();
    while let Some(at) = locations.find("@location(") {
        if !locations[at + "@location(".len()..].starts_with('0') {
            return Some("着色器只允许 @location(0) 片元接口".into());
        }
        locations = &locations[at + "@location(".len()..];
    }
    let mut ident = String::new();
    for ch in stripped.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            ident.push(ch);
        } else {
            if !ident.is_empty() {
                if banned_word(&ident) {
                    return Some(format!("着色器源码不被允许：{ident}"));
                }
                ident.clear();
            }
        }
    }
    if !valid_identifier(entry_point, 64)
        || matches!(
            entry_point,
            "futureox" | "alias" | "break" | "case" | "const" | "const_assert" | "continue"
                | "continuing" | "default" | "diagnostic" | "discard" | "else" | "enable"
                | "false" | "fn" | "for" | "if" | "let" | "loop" | "override" | "requires"
                | "return" | "struct" | "switch" | "true" | "var" | "while"
        )
    {
        return Some("着色器入口名称无效".into());
    }
    if compact.matches("@fragment").count() != 1 {
        return Some("着色器源码必须且只能定义一个 @fragment 函数".into());
    }
    let header = format!("@fragmentfn{entry_point}(");
    let Some(start) = compact.find(&header) else {
        return Some(format!("着色器入口必须是 {entry_point}"));
    };
    let rest = &compact[start + header.len()..];
    let Some(after_location) = rest.strip_prefix("@location(0)") else {
        return Some("着色器入口必须接收 @location(0) vec2<f32>".into());
    };
    let Some(colon) = after_location.find(':') else {
        return Some("着色器入口必须接收 @location(0) vec2<f32>".into());
    };
    let param = &after_location[..colon];
    if !valid_identifier(param, 64) {
        return Some("着色器入口必须接收 @location(0) vec2<f32>".into());
    }
    let expected = format!("{param}:vec2<f32>)->@location(0)vec4<f32>{{");
    if !after_location.starts_with(&expected) {
        return Some("着色器入口必须接收 @location(0) vec2<f32> 并返回 @location(0) vec4<f32>".into());
    }
    if !stripped.contains("return") {
        return Some("着色器入口必须返回颜色".into());
    }
    None
}

impl ShaderUniform {
    fn validate(&self) -> Result<(), String> {
        if !valid_identifier(&self.key, 64)
            || matches!(
                self.key.as_str(),
                "fn" | "let" | "var" | "const" | "return" | "if" | "else" | "switch" | "case"
                    | "default" | "struct" | "futureox" | "array" | "bool" | "f32" | "i32" | "u32"
                    | "vec2" | "vec3" | "vec4"
            )
        {
            return Err("Invalid shader uniform key".into());
        }
        if self.label.as_ref().is_some_and(|label| {
            label.trim().is_empty()
                || label.encode_utf16().count() > 120
                || label.chars().any(char::is_control)
        }) {
            return Err("Invalid shader uniform label".into());
        }
        for option in [self.min, self.max, self.step] {
            if option.is_some_and(|v| !finite(v)) {
                return Err("Invalid shader uniform bounds".into());
            }
        }
        if self.step.is_some_and(|v| v <= 0.) {
            return Err("Invalid shader uniform step".into());
        }
        if let (Some(min), Some(max)) = (self.min, self.max)
            && min > max
        {
            return Err("Invalid shader uniform bounds".into());
        }
        let check_range = |value: f64| -> Result<(), String> {
            if !finite(value)
                || self.min.is_some_and(|min| value < min)
                || self.max.is_some_and(|max| value > max)
            {
                return Err("Shader uniform value out of range".into());
            }
            Ok(())
        };
        match self.kind.as_str() {
            "float" => check_range(
                self.value
                    .as_f64()
                    .ok_or_else(|| "Shader uniform requires a number".to_string())?,
            )?,
            "int" => {
                let value = self
                    .value
                    .as_i64()
                    .or_else(|| self.value.as_f64().filter(|v| v.fract() == 0.).map(|v| v as i64))
                    .ok_or_else(|| "Shader uniform requires an integer".to_string())?;
                check_range(value as f64)?;
            }
            "bool" => {
                if !self.value.is_boolean() {
                    return Err("Shader uniform requires a boolean".into());
                }
            }
            "color" => {
                if !self.value.as_str().is_some_and(valid_hex_color) {
                    return Err("Shader uniform requires a hex color".into());
                }
            }
            "vec2" | "vec3" | "vec4" => {
                let expected = match self.kind.as_str() {
                    "vec2" => 2,
                    "vec3" => 3,
                    _ => 4,
                };
                let Some(values) = self.value.as_array() else {
                    return Err("Shader uniform requires a vector".into());
                };
                if values.len() != expected
                    || values.iter().any(|v| v.as_f64().is_none_or(|n| !finite(n)))
                {
                    return Err("Shader uniform vector is invalid".into());
                }
            }
            _ => return Err("Invalid shader uniform type".into()),
        }
        Ok(())
    }
}

fn valid_shader_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

impl ShaderDefinition {
    pub fn validate(&self) -> Result<(), String> {
        if !valid_shader_id(&self.id) {
            return Err("Invalid shader id".into());
        }
        if self.name.trim().is_empty()
            || self.name.encode_utf16().count() > 200
            || self.name.chars().any(char::is_control)
        {
            return Err("Invalid shader name".into());
        }
        if self.version.as_ref().is_some_and(|version| {
            version.trim().is_empty()
                || version.encode_utf16().count() > 128
                || version.chars().any(char::is_control)
        }) {
            return Err("Invalid shader version".into());
        }
        if self.language != "wgsl" {
            return Err("Only local wgsl shaders are supported".into());
        }
        if self.uniforms.len() > MAX_SHADER_UNIFORMS {
            return Err("Too many shader uniforms".into());
        }
        let entry = self.entry_point.as_deref().unwrap_or("main");
        if let Some(problem) = shader_source_error(&self.source, entry) {
            return Err(problem);
        }
        let mut keys = std::collections::HashSet::new();
        for uniform in &self.uniforms {
            uniform.validate()?;
            if !keys.insert(uniform.key.as_str()) {
                return Err("Duplicate shader uniform key".into());
            }
        }
        Ok(())
    }
}

pub fn code_layer_error(layer: &CodeLayer) -> Option<String> {
    if layer.language != "javascript" {
        return Some("仅支持本地 javascript 代码图层".into());
    }
    if layer.source.trim().is_empty()
        || layer.source.encode_utf16().count() > MAX_CODE_LAYER_SOURCE_CHARS
    {
        return Some("代码图层源码长度无效".into());
    }
    if layer
        .source
        .chars()
        .any(|c| c.is_control() && c != '\t' && c != '\n' && c != '\r')
    {
        return Some("代码图层源码包含无效字符".into());
    }
    if layer.entry.as_deref().is_some_and(|entry| entry != "render") {
        return Some("代码图层入口仅支持 render".into());
    }
    if layer.revision.is_some_and(|revision| revision > 10_000_000) {
        return Some("代码图层 revision 无效".into());
    }
    None
}

impl CodeLayer {
    pub fn validate(&self) -> Result<(), String> {
        code_layer_error(self).map_or(Ok(()), Err)
    }
}

fn value_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn source_from_value(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str()
        && !text.trim().is_empty()
    {
        return Some(text.to_owned());
    }
    let object = value.as_object()?;
    for key in ["source", "code", "wgsl", "script", "shaderCode"] {
        if let Some(text) = object.get(key).and_then(Value::as_str)
            && !text.trim().is_empty()
        {
            return Some(text.to_owned());
        }
    }
    None
}

fn derive_shader_id(seed: &str) -> String {
    let mut hash = 0x811c9dc5_u32;
    for byte in seed.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("shader-{hash:08x}")
}

fn fig_uniform_value(kind: &str, value: Option<&Value>) -> Value {
    if let Some(value) = value {
        return value.clone();
    }
    match kind {
        "bool" => Value::Bool(false),
        "color" => Value::String("#ffffff".into()),
        "vec2" => Value::Array(vec![Value::from(0), Value::from(0)]),
        "vec3" => Value::Array(vec![Value::from(0), Value::from(0), Value::from(0)]),
        "vec4" => Value::Array(vec![Value::from(0), Value::from(0), Value::from(0), Value::from(1)]),
        _ => Value::from(0),
    }
}

fn parse_fig_uniforms(record: &Value) -> Option<Vec<ShaderUniform>> {
    let raw = record.get("shaderUniforms").or_else(|| record.get("shaderParams"))
        .or_else(|| record.get("shader").and_then(|s| s.get("uniforms").or_else(|| s.get("params"))))?;
    if let Some(items) = raw.as_array() {
        let mut out = Vec::new();
        for item in items.iter().take(MAX_SHADER_UNIFORMS) {
            let object = item.as_object()?;
            let key = object.get("key").or_else(|| object.get("name")).and_then(Value::as_str)?;
            let kind = object.get("type").and_then(Value::as_str).unwrap_or("float");
            out.push(ShaderUniform {
                key: key.to_owned(),
                label: object.get("label").and_then(Value::as_str).map(ToOwned::to_owned),
                kind: kind.to_owned(),
                value: fig_uniform_value(kind, object.get("value")),
                min: object.get("min").and_then(Value::as_f64),
                max: object.get("max").and_then(Value::as_f64),
                step: object.get("step").and_then(Value::as_f64),
            });
        }
        return Some(out);
    }
    let map = raw.as_object()?;
    let mut out = Vec::new();
    for (key, value) in map.iter().take(MAX_SHADER_UNIFORMS) {
        let (kind, normalized) = match value {
            Value::Number(_) => ("float", value.clone()),
            Value::Bool(_) => ("bool", value.clone()),
            Value::String(text) if valid_hex_color(text) => ("color", value.clone()),
            Value::Array(values) if (2..=4).contains(&values.len()) => {
                let kind = match values.len() {
                    2 => "vec2",
                    3 => "vec3",
                    _ => "vec4",
                };
                (kind, value.clone())
            }
            _ => continue,
        };
        out.push(ShaderUniform {
            key: key.clone(),
            label: None,
            kind: kind.into(),
            value: normalized,
            min: None,
            max: None,
            step: None,
        });
    }
    Some(out)
}

pub fn fig_shader_from_record(record: &Value) -> Option<ShaderDefinition> {
    if let Some(data) = record.get("shaderData").and_then(Value::as_str)
        && let Ok(parsed) = serde_json::from_str::<ShaderDefinition>(data)
        && parsed.validate().is_ok()
    {
        return Some(parsed);
    }
    let source = ["shaderCode", "shaderFill", "shaderProgram", "shader"]
        .iter()
        .find_map(|key| record.get(*key).and_then(source_from_value))
        .or_else(|| record.get("shaderData").and_then(source_from_value))?;
    let fragment_entry = source
        .find("@fragment")
        .and_then(|start| source[start..].find("fn ").map(|at| start + at + 3))
        .map(|start| {
            source[start..]
                .trim_start()
                .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .next()
                .unwrap_or("main")
                .to_owned()
        })
        .filter(|name| valid_identifier(name, 64))
        .unwrap_or_else(|| "main".into());
    let name = value_str(record, "shaderName")
        .or_else(|| record.get("shader").and_then(|s| value_str(s, "name")))
        .or_else(|| value_str(record, "name"))
        .filter(|name| !name.trim().is_empty() && name.len() <= 200)
        .map(|name| name.trim().to_owned())
        .unwrap_or_else(|| "Imported Shader".into());
    let version = value_str(record, "shaderVersion")
        .or_else(|| record.get("shader").and_then(|s| value_str(s, "version")))
        .filter(|version| !version.trim().is_empty() && version.len() <= 128)
        .map(|version| version.trim().to_owned());
    let id = value_str(record, "shaderId")
        .or_else(|| record.get("shader").and_then(|s| value_str(s, "id")))
        .filter(|id| valid_shader_id(id))
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| derive_shader_id(&format!("{}\0{source}", version.as_deref().unwrap_or(""))));
    let shader = ShaderDefinition {
        id,
        name,
        version,
        language: "wgsl".into(),
        entry_point: Some(fragment_entry),
        source,
        uniforms: parse_fig_uniforms(record).unwrap_or_default(),
    };
    shader.validate().ok().map(|_| shader)
}

fn code_layer_word_boundary(bytes: &[u8], at: usize) -> bool {
    at == 0 || !(bytes[at - 1].is_ascii_alphanumeric() || bytes[at - 1] == b'_')
}

fn has_code_layer_words(source: &str, words: &[&str], after: fn(&str) -> bool) -> bool {
    let bytes = source.as_bytes();
    words.iter().any(|word| {
        source.match_indices(word).any(|(at, _)| {
            let end = at + word.len();
            code_layer_word_boundary(bytes, at)
                && (end >= bytes.len() || !(bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_'))
                && after(source[end..].trim_start())
        })
    })
}

fn executable_code_layer_source(source: &str) -> bool {
    if has_code_layer_words(source, &["function render"], |rest| rest.starts_with('('))
        || has_code_layer_words(source, &["const render", "let render", "var render"], |rest| {
            rest.starts_with('=')
        })
        || source.match_indices("render").any(|(at, word)| {
            let end = at + word.len();
            if !code_layer_word_boundary(source.as_bytes(), at) {
                return false;
            }
            let rest = source[end..].trim_start();
            let Some(after_eq) = rest.strip_prefix('=') else { return false };
            let after_eq = after_eq.trim_start();
            after_eq.starts_with('(')
                || after_eq.strip_prefix("function").is_some_and(|tail| {
                    tail.is_empty() || !(tail.as_bytes()[0].is_ascii_alphanumeric() || tail.as_bytes()[0] == b'_')
                })
        })
    {
        return true;
    }
    for prefix in ["ctx.", "canvas."] {
        for (at, _) in source.match_indices(prefix) {
            let rest = source[at + prefix.len()..].trim_start();
            let method = rest
                .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .next()
                .unwrap_or("");
            if matches!(
                method,
                "fillRect" | "strokeRect" | "fillText" | "clear" | "line" | "circle" | "beginPath"
            ) {
                return true;
            }
        }
    }
    false
}

pub fn fig_code_layer_from_record(record: &Value) -> Option<CodeLayer> {
    let mut source = None;
    for key in ["codeLayer", "codeLayerSource", "codeLayerData", "codeSandboxData"] {
        if let Some(value) = record.get(key)
            && let Some(text) = source_from_value(value)
        {
            source = Some(text);
            break;
        }
    }
    let source = source?;
    if !executable_code_layer_source(&source) {
        return None;
    }
    if record
        .get("codeLayer")
        .and_then(|v| v.get("entry"))
        .and_then(Value::as_str)
        .is_some_and(|entry| entry != "render")
    {
        return None;
    }
    let layer = CodeLayer {
        language: "javascript".into(),
        source,
        entry: Some("render".into()),
        autoplay: None,
        revision: None,
    };
    code_layer_error(&layer).is_none().then_some(layer)
}

fn fig_color(value: Option<&Value>, display_p3: bool, alpha: f64) -> String {
    let channel = |key: &str| {
        value
            .and_then(|color| color.get(key))
            .and_then(Value::as_f64)
            .unwrap_or(0.)
    };
    let rgb = [channel("r"), channel("g"), channel("b")];
    if !display_p3
        && alpha == 1.
        && rgb
            .iter()
            .all(|v| (0. ..=1.).contains(v) && (v * 255.).round() / 255. == *v)
    {
        let [r, g, b] = rgb.map(|v| (v * 255.).round() as u8);
        format!("#{r:02x}{g:02x}{b:02x}")
    } else {
        let space = if display_p3 { "display-p3" } else { "srgb" };
        format!("color({space} {} {} {} / {alpha})", rgb[0], rgb[1], rgb[2])
    }
}

pub fn fig_shader_paint(
    record: &Value,
    display_p3: bool,
    opacity: f64,
    visible: bool,
    blend: &str,
) -> Option<Paint> {
    let shader = fig_shader_from_record(record)?;
    let mut paint = Paint::blank("shader");
    paint.color = fig_color(record.get("color"), display_p3, 1.);
    paint.opacity = opacity.clamp(0., 1.);
    paint.visible = visible;
    if crate::blend::valid_mode(blend) {
        paint.blend = blend.to_owned();
    }
    paint.shader = Some(Box::new(shader));
    Some(paint)
}

pub fn is_fig_shader_effect(record: &Value) -> bool {
    matches!(
        record.get("type").and_then(Value::as_str),
        Some("SHADER" | "SHADER_FILL")
    ) || ["shader", "shaderFill", "shaderCode", "shaderData", "shaderProgram"]
        .iter()
        .any(|key| record.get(*key).is_some_and(|v| !v.is_null()))
}

pub fn fig_shader_effect_into(
    record: &Value,
    display_p3: bool,
    untranslated: &mut Vec<String>,
    effects: &mut Vec<Effect>,
) -> bool {
    if !is_fig_shader_effect(record) {
        return false;
    }
    let Some(shader) = fig_shader_from_record(record) else {
        untranslated.push("unsupported_feature:figma_shader_fill".into());
        return true;
    };
    let color_alpha = record
        .get("color")
        .and_then(|color| color.get("a"))
        .and_then(Value::as_f64)
        .unwrap_or(1.);
    let opacity = record
        .get("opacity")
        .and_then(Value::as_f64)
        .unwrap_or(color_alpha)
        .clamp(0., 1.);
    let blend = record
        .get("blendMode")
        .and_then(Value::as_str)
        .map(|mode| match mode {
            "MULTIPLY" => "multiply",
            "SCREEN" => "screen",
            "OVERLAY" => "overlay",
            "DARKEN" => "darken",
            "LIGHTEN" => "lighten",
            "COLOR_DODGE" => "color-dodge",
            "COLOR_BURN" => "color-burn",
            "HARD_LIGHT" => "hard-light",
            "SOFT_LIGHT" => "soft-light",
            "DIFFERENCE" => "difference",
            "EXCLUSION" => "exclusion",
            "HUE" => "hue",
            "SATURATION" => "saturation",
            "COLOR" => "color",
            "LUMINOSITY" => "luminosity",
            _ => "normal",
        }.to_owned())
        .filter(|mode| crate::blend::valid_mode(mode));
    effects.push(Effect {
        id: String::new(),
        kind: "shader".into(),
        visible: record.get("visible").and_then(Value::as_bool).unwrap_or(true),
        radius: 0.,
        x: 0.,
        y: 0.,
        spread: 0.,
        color: fig_color(record.get("color"), display_p3, 1.),
        opacity,
        blend: blend.unwrap_or_else(|| "normal".into()),
        amount: 0.,
        glass: None,
        texture: None,
        noise: None,
        gradient_blur: None,
        inactive_gradient_blur: None,
        show_shadow_behind_node: None,
        shadow_knockout: false,
        sketch_shadow_offset: false,
        sketch_backdrop: false,
        color_controls: None,
        zoom_blur: None,
        motion_angle: 0.,
        motion_zoom_origin: None,
        shader: Some(Box::new(shader)),
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SOURCE: &str = "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return vec4<f32>(uv.x, uv.y, futureox.params[0].x * 0.5, 1.0); }";

    fn shader() -> ShaderDefinition {
        ShaderDefinition {
            id: "demo".into(),
            name: "Demo".into(),
            version: None,
            language: "wgsl".into(),
            entry_point: Some("main".into()),
            source: SOURCE.into(),
            uniforms: vec![ShaderUniform { key: "intensity".into(), label: None, kind: "float".into(), value: json!(2), min: Some(0.), max: Some(4.), step: None }],
        }
    }

    #[test]
    fn validates_bounded_shader_and_code_layer_records() {
        assert!(shader().validate().is_ok());
        let mut bad = shader();
        bad.source = "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { loop {} return vec4<f32>(1.0); }".into();
        assert!(bad.validate().is_err());
        bad.source = "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return textureSample(t, s, uv); }".into();
        assert!(bad.validate().is_err());
        bad.source = format!("{SOURCE} /*");
        assert!(bad.validate().is_err());
        bad.source = "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return vec4<f32>(1.0); } fn helper(@location(1) x: f32) -> f32 { return x; }".into();
        assert!(bad.validate().is_err());
        let mut custom = shader();
        custom.entry_point = Some("paint".into());
        custom.source = SOURCE.replace("fn main", "fn paint");
        assert!(custom.validate().is_ok());
        assert!(crate::shader_eval::sample(&custom, [0.25, 0.5], [100., 100.], 0.).is_some());
        let layer = CodeLayer { language: "javascript".into(), source: "function render(ctx) { ctx.clear('#000'); }".into(), entry: Some("render".into()), autoplay: None, revision: None };
        assert!(layer.validate().is_ok());
        assert!(CodeLayer { language: "javascript".into(), source: "x".repeat(40000), entry: None, autoplay: None, revision: None }.validate().is_err());
    }

    #[test]
    fn extracts_fig_shader_fill_and_code_layer_only_when_supported() {
        let valid = json!({"type": "SHADER", "color": {"r": 1, "g": 0, "b": 0, "a": 1}, "shaderCode": SOURCE});
        let paint = fig_shader_paint(&valid, false, 1., true, "normal").expect("shader paint");
        assert_eq!(paint.kind, "shader");
        assert_eq!(paint.shader.as_deref().map(|s| s.source.as_str()), Some(SOURCE));
        assert!(fig_shader_paint(&json!({"type": "SHADER", "shaderCode": "SECRET"}), false, 1., true, "normal").is_none());
        let layer = fig_code_layer_from_record(&json!({"type": "CODE_LAYER", "codeLayer": "function render(ctx) { ctx.clear('#000'); }"})).expect("code layer");
        assert_eq!(layer.entry.as_deref(), Some("render"));
        assert!(fig_code_layer_from_record(&json!({"type": "CODE_LAYER", "codeLayer": "SECRET"})).is_none());
        assert!(fig_code_layer_from_record(&json!({"type": "CODE_LAYER", "codeLayer": "ctx.unknown()"})).is_none());
        assert!(fig_code_layer_from_record(&json!({"type": "CODE_LAYER", "codeLayer": "const render = (ctx) => { ctx.clear('#000'); }"})).is_some());
    }

    #[test]
    fn cpu_shader_evaluator_matches_wgsl_subset_and_bounds() {
        let sample = crate::shader_eval::sample(&shader(), [0.25, 0.5], [100., 100.], 0.).expect("sample");
        assert!((sample[0] - 0.25).abs() < 1e-6);
        assert!((sample[1] - 0.5).abs() < 1e-6);
        assert!((sample[2] - 1.0).abs() < 1e-6);
        assert!((sample[3] - 1.0).abs() < 1e-6);
        let mut rings = shader();
        rings.uniforms = vec![
            ShaderUniform { key: "scale".into(), label: None, kind: "float".into(), value: json!(8), min: None, max: None, step: None },
            ShaderUniform { key: "ink".into(), label: None, kind: "color".into(), value: json!("#5b8cff"), min: None, max: None, step: None },
        ];
        rings.source = "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { let p = uv * 2.0 - vec2<f32>(1.0, 1.0); let d = length(p); let bands = fract(d * futureox.params[0].x); let ink = futureox.params[1]; return vec4<f32>(ink.rgb * smoothstep(0.9, 0.45, bands), 1.0); }".into();
        let ring = crate::shader_eval::sample(&rings, [0.5, 0.5], [32., 32.], 0.).expect("ring shader");
        assert!(ring[0] > 0. && ring[1] > 0. && ring[2] > 0. && (ring[3] - 1.0).abs() < 1e-6);
        let mut branch = shader();
        branch.source = "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var tint = 0.0; if (uv.x > 0.5) { tint = 1.0; } return vec4<f32>(tint, 0.0, 0.0, 1.0); }".into();
        assert_eq!(crate::shader_eval::sample(&branch, [0.75, 0.5], [32., 32.], 0.).expect("branch shader")[0], 1.0);
        assert_eq!(crate::shader_eval::sample(&branch, [0.25, 0.5], [32., 32.], 0.).expect("branch shader")[0], 0.0);
        let mut layer = crate::blend::Surface::new(crate::math::Rect::new(0, 0, 2, 1)).expect("surface");
        layer.pixels[0] = crate::blend::Pixel([0.4, 0.2, 0.1, 0.5]);
        crate::shader_eval::apply_effect(&mut layer, &shader(), 1.0, crate::math::Transform::default(), [2., 1.]).expect("effect");
        assert!((layer.pixels[0].0[0] - 0.125).abs() < 1e-4);
        assert!((layer.pixels[0].0[3] - 0.5).abs() < 1e-4);
        assert_eq!(layer.pixels[1].0, [0.; 4]);
    }

    #[test]
    fn fig_export_and_import_preserve_local_shader_and_code_layer() {
        use crate::scene::{Document, Page};
        use std::collections::BTreeMap;
        let mut doc = Document {
            fd_compatibility: None,
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            schema_version: 44,
            color_management: None,
            raster_profile: None,
            id: "local-shader-doc".into(),
            name: "Local shader".into(),
            pages: vec![Page { guides: Vec::new(), variable_modes: BTreeMap::new(), id: "page-1".into(), name: "Page".into(), children: Vec::new(), background: "#ffffff".into() }],
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        let mut frame = crate::facet::sample_node("frame-1", "frame");
        frame.name = "shader-frame".into();
        let raw = json!({"type": "SHADER", "color": {"r": 1, "g": 0, "b": 0, "a": 1}, "opacity": 0.4, "shaderCode": SOURCE});
        let mut paint = fig_shader_paint(&raw, false, 0.7, true, "normal").expect("paint");
        paint.opacity = 0.7;
        frame.fills = vec![paint];
        let mut notes = Vec::new();
        assert!(fig_shader_effect_into(&raw, false, &mut notes, &mut frame.effects));
        frame.code_layer = Some(Box::new(fig_code_layer_from_record(&json!({"type": "CODE_LAYER", "codeLayer": "function render(ctx) { ctx.clear('#000'); }"})).expect("code layer")));
        doc.nodes.insert("frame-1".into(), frame);
        doc.pages[0].children.push("frame-1".into());
        doc.validate().expect("valid local shader document");
        let bytes = crate::fig::export_fig(&doc).expect("export fig");
        let reopened = crate::fig::import_fig_native(&bytes).expect("reimport fig");
        let node = reopened.nodes.values().find(|n| n.name == "shader-frame").expect("frame");
        assert_eq!(node.fills.first().and_then(|p| p.shader.as_deref()).map(|s| s.source.as_str()), Some(SOURCE));
        assert_eq!(node.effects.first().and_then(|e| e.shader.as_deref()).map(|s| s.source.as_str()), Some(SOURCE));
        assert!((node.fills.first().map(|p| p.opacity).unwrap_or(0.) - 0.7).abs() < 1e-6);
        assert!((node.effects.first().map(|e| e.opacity).unwrap_or(0.) - 0.4).abs() < 1e-6);
        assert_eq!(node.code_layer.as_deref().map(|l| l.source.as_str()), Some("function render(ctx) { ctx.clear('#000'); }"));
    }
}
