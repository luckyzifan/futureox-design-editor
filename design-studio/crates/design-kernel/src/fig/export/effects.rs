use super::{
    Effect, Error, FigExporter, Map, Value, blend_enum, color_json, json, parse_color_rgba,
};

impl FigExporter<'_> {
    pub(super) fn encode_effect(
        &self,
        e: &Effect,
        node_size: Option<[f64; 2]>,
    ) -> Result<Value, Error> {
        if e.inactive_gradient_blur.is_some() {
            return Err(Error::Unsupported(
                "FIG export cannot preserve this progressive blur".into(),
            ));
        }
        let mut m = Map::new();
        m.insert("visible".into(), json!(e.visible));
        m.insert("radius".into(), json!(e.radius.max(0.)));
        m.insert("blendMode".into(), json!(blend_enum(e.effective_blend())));
        let mut color = parse_color_rgba(self.doc, &e.color)?;
        color[3] *= e.opacity;
        m.insert("color".into(), color_json(color));
        if let Some(gb) = &e.gradient_blur {
            let Some([w, h]) =
                node_size.filter(|[w, h]| w.is_finite() && h.is_finite() && *w > 0. && *h > 0.)
            else {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this progressive blur".into(),
                ));
            };
            if !matches!(e.kind.as_str(), "blur" | "background-blur") || gb.sketch.is_some() {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this progressive blur".into(),
                ));
            }
            let scale = e.radius.max(0.);
            let start_radius = gb.start_count * scale;
            let end_radius = gb.end_count * scale;
            let sx = gb.start[0] / w;
            let sy = gb.start[1] / h;
            let ex = gb.end[0] / w;
            let ey = gb.end[1] / h;
            if ![start_radius, end_radius, sx, sy, ex, ey]
                .into_iter()
                .all(f64::is_finite)
                || start_radius < 0.
                || end_radius < 0.
            {
                return Err(Error::Unsupported(
                    "FIG export cannot preserve this progressive blur".into(),
                ));
            }
            m.insert(
                "type".into(),
                json!(if e.kind == "background-blur" {
                    "BACKGROUND_BLUR"
                } else {
                    "FOREGROUND_BLUR"
                }),
            );
            m.insert("blurOpType".into(), json!("PROGRESSIVE"));
            m.insert("startRadius".into(), json!(start_radius));
            m.insert("radius".into(), json!(end_radius));
            m.insert("startOffset".into(), json!({ "x": sx, "y": sy }));
            m.insert("endOffset".into(), json!({ "x": ex, "y": ey }));
            return Ok(Value::Object(m));
        }
        match e.kind.as_str() {
            "shadow" | "inner-shadow" => {
                m.insert(
                    "type".into(),
                    json!(if e.kind == "inner-shadow" {
                        "INNER_SHADOW"
                    } else {
                        "DROP_SHADOW"
                    }),
                );
                m.insert("offset".into(), json!({ "x": e.x, "y": e.y }));
                m.insert("spread".into(), json!(e.spread));
                if let Some(behind) = e.show_shadow_behind_node {
                    m.insert("showShadowBehindNode".into(), json!(behind));
                } else if e.kind == "shadow" && e.shadow_knockout {
                    m.insert("showShadowBehindNode".into(), json!(false));
                }
            }
            "blur" | "gaussian-blur" => {
                m.insert("type".into(), json!("FOREGROUND_BLUR"));
                // Preserve the source kind when reopening a uniform Sketch blur.
                if e.kind == "gaussian-blur" {
                    super::super::encode_sketch_gaussian(&mut m, e.radius);
                }
            }
            "background-blur" => {
                m.insert("type".into(), json!("BACKGROUND_BLUR"));
            }
            "glass" => {
                m.insert("type".into(), json!("GLASS"));
                if let Some(g) = &e.glass {
                    m.insert("refractionIntensity".into(), json!(g.refraction));
                    m.insert("refractionRadius".into(), json!(g.depth));
                    m.insert("chromaticAberration".into(), json!(g.dispersion));
                    m.insert("specularAngle".into(), json!(g.light_angle));
                    m.insert("specularIntensity".into(), json!(g.light_intensity));
                    m.insert("bevelSize".into(), json!(g.bevel_size()));
                    if let Some(splay) = g.splay {
                        m.insert("reflectionDistance".into(), json!(splay));
                    }
                }
            }
            "noise" => {
                m.insert("type".into(), json!("NOISE"));
                if let Some(n) = &e.noise {
                    m.insert(
                        "noiseSize".into(),
                        json!({ "x": n.noise_size[0], "y": n.noise_size[1] }),
                    );
                    m.insert("density".into(), json!(n.density));
                    m.insert("opacity".into(), json!(e.opacity));
                    let nt = match n.mode.as_str() {
                        "duotone" => "DUOTONE",
                        "multitone" => "MULTITONE",
                        _ => "MONOTONE",
                    };
                    m.insert("noiseType".into(), json!(nt));
                    if let Some(seed) = n.seed {
                        m.insert("seed".into(), json!(seed));
                    }
                    if let Some(sec) = &n.secondary_color {
                        m.insert(
                            "secondaryColor".into(),
                            color_json(parse_color_rgba(self.doc, sec)?),
                        );
                    }
                }
            }
            "shader" => {
                m.insert("type".into(), json!("GRAIN"));
                if let Some(shader) = &e.shader {
                    m.insert("shaderCode".into(), json!(shader.source));
                    m.insert(
                        "shaderData".into(),
                        json!(serde_json::to_string(shader).unwrap_or_default()),
                    );
                }
            }
            "texture" => {
                m.insert("type".into(), json!("GRAIN"));
                if let Some(t) = &e.texture {
                    m.insert(
                        "noiseSize".into(),
                        json!({ "x": t.noise_size[0], "y": t.noise_size[1] }),
                    );
                    m.insert("radius".into(), json!(e.radius.max(0.)));
                    m.insert("clipToShape".into(), json!(t.clip_to_shape));
                }
            }
            _ => {
                return Err(Error::Unsupported(format!(
                    "FIG export cannot preserve {} effect",
                    e.kind
                )));
            }
        }
        Ok(Value::Object(m))
    }
}
