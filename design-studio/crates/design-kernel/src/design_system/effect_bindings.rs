//! Glass, Noise and Texture effect parameter binding paths.
use crate::scene::Effect;
use serde::Deserialize;
use serde_json::Value;

fn parts(path: &str) -> Option<(usize, &str)> {
    let rest = path.strip_prefix("effects.")?;
    let (index, tail) = rest.split_once('.')?;
    if index.is_empty() || !index.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let index = index.parse::<usize>().ok()?;
    (index < 16).then_some((index, tail))
}

pub(super) fn valid(path: &str) -> bool {
    let Some((_, tail)) = parts(path) else {
        return false;
    };
    matches!(
        tail,
        "color"
            | "radius"
            | "spread"
            | "x"
            | "y"
            | "amount"
            | "opacity"
            | "glass.depth"
            | "glass.splay"
            | "glass.refraction"
            | "glass.dispersion"
            | "glass.lightAngle"
            | "glass.lightIntensity"
            | "glass.tintColor"
            | "noise.density"
            | "noise.noiseSize"
            | "texture.noiseSize"
    )
}

/// `Some(true)` is a color path and `Some(false)` a numeric one.
pub(super) fn scope(path: &str) -> Option<bool> {
    let (_, tail) = parts(path)?;
    Some(match tail {
        "color" | "glass.tintColor" => true,
        "radius"
        | "spread"
        | "x"
        | "y"
        | "amount"
        | "opacity"
        | "glass.depth"
        | "glass.splay"
        | "glass.refraction"
        | "glass.dispersion"
        | "glass.lightAngle"
        | "glass.lightIntensity"
        | "noise.density"
        | "noise.noiseSize"
        | "texture.noiseSize" => false,
        _ => return None,
    })
}

fn number(value: &Value) -> Result<f64, String> {
    f64::deserialize(value).map_err(|error| error.to_string())
}

fn bounded(value: &Value, min: f64, max: f64, error: &str) -> Result<f64, String> {
    let parsed = number(value)?;
    (parsed.is_finite() && (min..=max).contains(&parsed))
        .then_some(parsed)
        .ok_or_else(|| error.to_owned())
}

fn text(value: &Value) -> Result<String, String> {
    value
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "invalid type: expected string".to_string())
}

fn glass_mut(effect: &mut Effect) -> Result<&mut crate::scene::GlassParameters, String> {
    effect
        .glass
        .as_mut()
        .ok_or_else(|| "Binding property does not exist".to_string())
}

pub(super) fn apply(
    field: &str,
    value: &Value,
    effects: &mut [Effect],
) -> Result<bool, String> {
    let Some((index, tail)) = parts(field) else {
        return Ok(false);
    };
    let effect = effects
        .get_mut(index)
        .ok_or_else(|| "Binding property does not exist".to_string())?;
    match tail {
        "color" => effect.color = text(value)?,
        "radius" => effect.radius = number(value)?,
        "spread" => effect.spread = number(value)?,
        "x" => effect.x = number(value)?,
        "y" => effect.y = number(value)?,
        "amount" => {
            let amount = bounded(value, f64::MIN, f64::MAX, "Invalid effect amount")?;
            if effect.kind == "noise" {
                let density = bounded(value, 0., 1., "Invalid noise density")?;
                effect
                    .noise
                    .as_mut()
                    .ok_or_else(|| "Binding property does not exist".to_string())?
                    .density = density;
            }
            effect.amount = amount;
        }
        "opacity" => effect.opacity = bounded(value, 0., 1., "Invalid effect opacity")?,
        "glass.tintColor" => {
            let tint = text(value)?;
            glass_mut(effect)?.tint_color = Some(tint.clone());
            effect.color = tint;
        }
        "glass.depth" => {
            glass_mut(effect)?.depth = bounded(value, 0., 1000., "Invalid glass depth")?;
        }
        "glass.splay" => {
            glass_mut(effect)?.splay = Some(bounded(value, 0., 1., "Invalid glass splay")?);
        }
        "glass.refraction" => {
            glass_mut(effect)?.refraction =
                bounded(value, 0., 1., "Invalid glass refraction")?;
        }
        "glass.dispersion" => {
            glass_mut(effect)?.dispersion =
                bounded(value, 0., 1., "Invalid glass dispersion")?;
        }
        "glass.lightAngle" => {
            glass_mut(effect)?.light_angle =
                bounded(value, -1e7, 1e7, "Invalid glass light angle")?;
        }
        "glass.lightIntensity" => {
            glass_mut(effect)?.light_intensity =
                bounded(value, 0., 1., "Invalid glass light intensity")?;
        }
        "noise.density" => {
            let density = bounded(value, 0., 1., "Invalid noise density")?;
            effect
                .noise
                .as_mut()
                .ok_or_else(|| "Binding property does not exist".to_string())?
                .density = density;
            effect.amount = density;
        }
        "noise.noiseSize" => {
            let size = bounded(value, 0.001, 10000., "Invalid noise size")?;
            effect
                .noise
                .as_mut()
                .ok_or_else(|| "Binding property does not exist".to_string())?
                .noise_size = [size, size];
        }
        "texture.noiseSize" => {
            let size = bounded(value, 0.001, 10000., "Invalid texture size")?;
            effect
                .texture
                .as_mut()
                .ok_or_else(|| "Binding property does not exist".to_string())?
                .noise_size = [size, size];
        }
        _ => return Ok(false),
    }
    Ok(true)
}
