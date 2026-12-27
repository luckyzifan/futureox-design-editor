use super::override_path::{resolve_instance_swaps, resolve_override_template_cached};
use super::{
    BTreeMap, Error, FigExporter, Map, Node, OVERRIDE_CORNER_KEYS, Value, attach_effect_bindings,
    attach_paint_bindings, color_json, encode_commands_blob, encode_network_blob, guid_json,
    override_bindings_attached, parse_color_rgba, path_to_stroke_network,
};
use crate::components::PropertyKind;
use crate::prototype::Interaction;
use serde_json::json;

impl<'a> FigExporter<'a> {
    fn prop_def_json(&self, p_gid: (u32, u32), prop: &crate::components::Property, value: &Value) -> Value {
        let (ptype, init) = match prop.kind {
            PropertyKind::Boolean => ("BOOL", json!({ "boolValue": value.as_bool().unwrap_or(true) })),
            PropertyKind::Text => ("TEXT", json!({ "textValue": { "characters": value.as_str().unwrap_or("") } })),
            PropertyKind::InstanceSwap => {
                let target_gid = value
                    .as_str()
                    .and_then(|tid| self.node_guids.get(tid).copied())
                    .unwrap_or((u32::MAX, u32::MAX));
                ("INSTANCE_SWAP", json!({ "guidValue": guid_json(target_gid) }))
            }
        };
        json!({
            "id": guid_json(p_gid),
            "name": prop.name,
            "type": ptype,
            "initialValue": init,
        })
    }

    pub(super) fn encode_component_prop_defs(
        &self,
        node_id: &str,
        comp: &crate::components::Component,
        parent_node: Option<&Node>,
    ) -> Vec<Value> {
        let parent_set = parent_node.filter(|p| p.component_set);
        let mut defs = Vec::new();
        if let Some(set_node) = parent_set {
            // Emit variant-level componentPropDefs whenever a variant has a
            // distinct per-variant default value from its owning component set
            // so reopen does not collapse variants onto one set default (#7938).
            for (prop_id, set_prop) in &set_node.component_set_properties {
                let variant_val = set_prop
                    .variant_values
                    .get(node_id)
                    .or_else(|| comp.properties.get(prop_id).map(|p| &p.default_value));
                if let Some(val) = variant_val
                    && val != &set_prop.default_value
                    && let Some(&p_gid) = self.prop_guids.get(&(node_id.to_string(), prop_id.clone()))
                {
                    defs.push(self.prop_def_json(p_gid, set_prop, val));
                }
            }
        }
        for (prop_id, prop) in &comp.properties {
            if parent_set.is_some_and(|p| p.component_set_properties.contains_key(prop_id.as_str()))
            {
                continue;
            }
            let p_gid = self.prop_guids[&(node_id.to_string(), prop_id.clone())];
            defs.push(self.prop_def_json(p_gid, prop, &prop.default_value));
        }
        for (slot_id, slot) in &comp.slots {
            let s_gid = self.slot_guids[&(node_id.to_string(), slot_id.clone())];
            defs.push(json!({
                "id": guid_json(s_gid),
                "name": slot.name,
                "type": "SLOT",
            }));
        }
        defs
    }

    fn effective_props_clone(&self, comp_id: &str) -> Option<BTreeMap<String, crate::components::Property>> {
        match self.component_properties.get(comp_id) {
            Some(Some(properties)) => Some(properties.clone()),
            _ => self
                .doc
                .nodes
                .get(comp_id)
                .and_then(|n| n.component.as_ref())
                .map(|c| c.properties.to_map()),
        }
    }

    pub(super) fn instance_swaps(
        &self,
        comp_id: &str,
        property_values: &BTreeMap<String, Value>,
        overrides: &crate::components::Overrides,
    ) -> BTreeMap<String, String> {
        resolve_instance_swaps(
            self.doc,
            &self.component_templates,
            comp_id,
            property_values,
            overrides,
            |cid| self.effective_props_clone(cid),
        )
    }
    pub(super) fn resolve_override_guid_path(
        &self,
        root_comp_id: &str,
        key_path: &str,
        swaps: &BTreeMap<String, String>,
    ) -> Option<(Vec<Value>, &'a Node)> {
        let (path, target) = resolve_override_template_cached(
            self.doc,
            &self.component_templates,
            root_comp_id,
            key_path,
            swaps,
        )?;
        let mut out = Vec::with_capacity(path.len());
        for node in path {
            let gid = *self.node_guids.get(&node.id)?;
            out.push(guid_json(gid));
        }
        Some((out, target))
    }

    pub(super) fn template_layer_text(&self, comp_id: &str, key: &str) -> Option<String> {
        let (node, order) = *self.component_templates.get(comp_id)?.get(key)?;
        if order > 20000 {
            return None;
        }
        (node.kind == "text").then(|| node.text.clone())
    }

    pub(super) fn merge_property_text_overrides(
        &self,
        inst: &crate::components::Instance,
        component_aliases: &BTreeMap<String, String>,
        export_overrides: &mut crate::components::Overrides,
    ) {
        if inst.property_values.is_empty() {
            return;
        }
        let swaps = self.instance_swaps(&inst.component_id, &inst.property_values, export_overrides);
        let effective_comp = swaps
            .get("$root")
            .map(String::as_str)
            .unwrap_or(inst.component_id.as_str());
        let Some(Some(properties)) = self.component_properties.get(effective_comp) else {
            return;
        };
        // A generated static child text override would shadow a live
        // property alias when the imported instance changes mode.
        let literal_values;
        let values = if component_aliases.is_empty() {
            &inst.property_values
        } else {
            literal_values = inst
                .property_values
                .iter()
                .filter(|(id, _)| !component_aliases.contains_key(*id))
                .map(|(id, value)| (id.clone(), value.clone()))
                .collect();
            &literal_values
        };
        for (path, fields) in crate::components::property_text_export_overrides_with(
            properties,
            values,
            &inst.overrides,
            |key| self.template_layer_text(effective_comp, key),
        ) {
            if self
                .resolve_override_guid_path(&inst.component_id, &path, &swaps)
                .is_some()
            {
                export_overrides.entry(path).or_default().extend(fields);
            }
        }
    }

    /// Build a complete node from the template plus the override's executable
    /// fields. The existing node encoders then serialize exactly the same
    /// Kiwi fields a normal layer would, instead of a second hand-written
    /// mapping drifting from the importer.
    pub(super) fn override_scratch(
        &self,
        target: &Node,
        fields: &BTreeMap<String, Value>,
        path: &str,
    ) -> Result<Node, Error> {
        let mut slim = target.clone();
        // Strip heavy unrelated fields (multi-MiB embedded image fills, vector
        // networks) before JSON merging so overriding e.g. `visible` or `text`
        // never re-serializes megabytes of untouched payload.
        if !fields.contains_key("fills") {
            slim.fills.clear();
        }
        if !fields.contains_key("strokes") && !fields.contains_key("strokeWeights") {
            slim.strokes.clear();
        }
        if !fields.contains_key("network") && !fields.contains_key("vectorGeometry") {
            slim.network = None;
            slim.vector_geometry = None;
        }
        let mut value = serde_json::to_value(&slim).map_err(|_| {
            Error::Unsupported(format!("FIG cannot preserve component override {path}"))
        })?;
        let Some(object) = value.as_object_mut() else {
            return Err(Error::Unsupported(format!(
                "FIG cannot preserve component override {path}"
            )));
        };
        for (key, field) in fields {
            if matches!(
                key.as_str(),
                "name"
                    | "visible"
                    | "locked"
                    | "mask"
                    | "opacity"
                    | "width"
                    | "height"
                    | "radii"
                    | "cornerRadius"
                    | "smoothing"
                    | "strokes"
                    | "strokeWeights"
                    | "fills"
                    | "effects"
                    | "fontSize"
                    | "text"
                    | "textStyle"
                    | "textRuns"
                    | "layout"
                    | "sizing"
                    | "constraints"
                    | "styleRefs"
                    | "bindings"
                    | "variableModes"
                    | "transform"
                    | "clip"
                    | "booleanOperation"
                    | "maskType"
                    | "points"
                    | "innerRadius"
                    | "arc"
                    | "exportSettings"
                    | "blend"
                    | "fixedToViewport"
                    | "stickyScroll"
                    | "layoutGrids"
                    | "network"
                    | "vectorGeometry"
            ) {
                object.insert(key.clone(), field.clone());
            }
        }
        serde_json::from_value(value).map_err(|_| {
            Error::Unsupported(format!(
                "FIG cannot preserve executable component override {path}"
            ))
        })
    }

    pub(super) fn encode_instance_overrides(
        &mut self,
        comp_id: &str,
        property_values: &BTreeMap<String, Value>,
        overrides: &crate::components::Overrides,
        instance_parent: Option<&Node>,
        instance_id: &str,
    ) -> Result<Vec<Value>, Error> {
        let swaps = self.instance_swaps(comp_id, property_values, overrides);
        let mut out = Vec::new();
        for (path, fields) in overrides {
            let (guids, target) = self
                .resolve_override_guid_path(comp_id, path, &swaps)
                .ok_or_else(|| {
                    Error::Unsupported(format!("FIG cannot locate component override {path}"))
                })?;
            let needs_scratch = fields.keys().any(|k| {
                matches!(
                    k.as_str(),
                    "fills"
                        | "strokes"
                        | "strokeWeights"
                        | "effects"
                        | "fontSize"
                        | "text"
                        | "textStyle"
                        | "textRuns"
                        | "layout"
                        | "sizing"
                        | "constraints"
                        | "transform"
                        | "clip"
                        | "blend"
                        | "layoutGrids"
                        | "network"
                        | "vectorGeometry"
                )
            });
            let scratch_owned = if needs_scratch {
                Some(self.override_scratch(target, fields, path)?)
            } else {
                None
            };
            let scratch = scratch_owned.as_ref().unwrap_or(target);
            let unsupported = |key: &str| {
                Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.{key}"
                ))
            };
            let mut ov = Map::new();
            ov.insert("guidPath".into(), json!({ "guids": guids }));
            let has_text = ["text", "fontSize", "textStyle", "textRuns"]
                .iter()
                .any(|key| fields.contains_key(*key));
            let has_layout = ["layout", "sizing", "constraints"]
                .iter()
                .any(|key| fields.contains_key(*key));
            for (key, value) in fields {
                match key.as_str() {
                    "name" => {
                        let name = value.as_str().ok_or_else(|| unsupported(key))?;
                        ov.insert("name".into(), json!(name));
                    }
                    "visible" | "locked" | "mask" => {
                        let flag = value.as_bool().ok_or_else(|| unsupported(key))?;
                        ov.insert(key.clone(), json!(flag));
                    }
                    "constrainProportions" | "targetAspectRatio" => {
                        super::super::properties::export_proportion_override(key, value, &mut ov)
                            .map_err(|_| unsupported(key))?;
                    }
                    "opacity" => {
                        let opacity = value
                            .as_f64()
                            .filter(|opacity| opacity.is_finite() && (0. ..=1.).contains(opacity))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("opacity".into(), json!(opacity));
                    }
                    "width" | "height" => {
                        let axis = value
                            .as_f64()
                            .filter(|axis| axis.is_finite() && *axis > 0. && *axis <= 1e7)
                            .ok_or_else(|| unsupported(key))?;
                        let mut size = match ov.get("size").and_then(Value::as_object) {
                            Some(existing) => existing.clone(),
                            None => {
                                let base_x = target.width;
                                let base_y = target.height;
                                if (!fields.contains_key("width")
                                    && (!base_x.is_finite() || base_x <= 0. || base_x > 1e7))
                                    || (!fields.contains_key("height")
                                        && (!base_y.is_finite() || base_y <= 0. || base_y > 1e7))
                                {
                                    return Err(unsupported(key));
                                }
                                let mut base = Map::new();
                                base.insert("x".into(), json!(base_x));
                                base.insert("y".into(), json!(base_y));
                                base
                            }
                        };
                        size.insert(
                            if key == "width" {
                                "x".into()
                            } else {
                                "y".into()
                            },
                            json!(axis),
                        );
                        ov.insert("size".into(), Value::Object(size));
                    }
                    "radii" => {
                        let radii: [f64; 4] =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        if radii
                            .iter()
                            .any(|radius| !radius.is_finite() || *radius < 0. || *radius > 1e7)
                        {
                            return Err(unsupported(key));
                        }
                        for (name, index) in OVERRIDE_CORNER_KEYS {
                            ov.insert((*name).into(), json!(radii[index]));
                        }
                    }
                    "cornerRadius" => {
                        let radius = value
                            .as_f64()
                            .filter(|radius| radius.is_finite() && (0. ..=1e7).contains(radius))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("cornerRadius".into(), json!(radius));
                    }
                    "smoothing" => {
                        let smoothing = value
                            .as_f64()
                            .filter(|smoothing| {
                                smoothing.is_finite() && (0. ..=1.).contains(smoothing)
                            })
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("cornerSmoothing".into(), json!(smoothing));
                    }
                    "fills" => {
                        let mut paints = Vec::new();
                        for (index, fill) in scratch.fills.iter().enumerate() {
                            let bound = scratch
                                .bindings
                                .get(&format!("fills.{index}.color"))
                                .or_else(|| {
                                    (index == 0).then(|| scratch.bindings.get("fill")).flatten()
                                })
                                .map(String::as_str);
                            let mut encoded = self.encode_paint(
                                fill,
                                bound,
                                Some(instance_id),
                                &format!("instance.overrides.{path}.fills"),
                            )?;
                            attach_paint_bindings(
                                self.doc,
                                &scratch.bindings,
                                &format!("fills.{index}"),
                                fill,
                                &self.var_guids,
                                &mut encoded,
                            )?;
                            paints.push(encoded);
                        }
                        ov.insert("fillPaints".into(), Value::Array(paints));
                    }
                    "strokes" | "strokeWeights" => {
                        let stroke_property = format!("instance.overrides.{path}.strokes");
                        self.encode_stroke_fields(
                            &scratch,
                            path,
                            false,
                            &mut ov,
                            Some((instance_id, &stroke_property)),
                        )?;
                    }
                    "effects" => {
                        let mut effects = Vec::with_capacity(scratch.effects.len());
                        for (i, effect) in scratch.effects.iter().enumerate() {
                            let mut encoded =
                                self.encode_effect(effect, Some([scratch.width, scratch.height]))?;
                            attach_effect_bindings(
                                &scratch.bindings,
                                i,
                                &self.var_guids,
                                &mut encoded,
                            );
                            effects.push(encoded);
                        }
                        ov.insert("effects".into(), Value::Array(effects));
                    }
                    "fontSize" | "text" | "textStyle" | "textRuns" if has_text => {}
                    "layout" | "sizing" | "constraints" if has_layout => {}
                    "styleRefs" => {
                        let refs: BTreeMap<String, String> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        super::override_styles::encode(
                            &self.style_parts,
                            target,
                            &refs,
                            path,
                            &mut ov,
                        )?;
                    }
                    "bindings" => {
                        let bindings: BTreeMap<String, String> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        let mut bound = target.clone();
                        bound.bindings = bindings.clone();
                        self.encode_variable_bindings(&bound, &mut ov);
                        if !ov.contains_key("variableConsumptionMap")
                            && !override_bindings_attached(&bindings, fields)
                        {
                            return Err(unsupported(key));
                        }
                    }
                    "variableModes" => {
                        let modes: BTreeMap<String, String> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        let mut bound = target.clone();
                        bound.variable_modes = modes;
                        self.encode_variable_modes(&bound, &mut ov);
                        if !ov.contains_key("variableModeBySetMap") {
                            return Err(unsupported(key));
                        }
                    }
                    "propertyValues" => {
                        let assignments = self.encode_override_property_values(
                            target,
                            value,
                            path,
                            swaps.get(path).map(String::as_str),
                        )?;
                        ov.insert("componentPropAssignments".into(), Value::Array(assignments));
                    }
                    "prototypeInteractions" => {
                        let items: Vec<Interaction> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        let mut encoded = self.encode_prototype_interactions(&items)?;
                        if encoded.is_empty() {
                            let gid = self.alloc_guid(2);
                            encoded.push(json!({"id": guid_json(gid), "event": {"interactionType": "ON_CLICK"}, "actions": [], "isDeleted": true}));
                        }
                        ov.insert("prototypeInteractions".into(), Value::Array(encoded));
                    }
                    "transform" => {
                        let m = scratch.transform.0;
                        if m.iter().any(|v| !v.is_finite() || v.abs() > 1e7) {
                            return Err(unsupported(key));
                        }
                        ov.insert(
                            "transform".into(),
                            json!({
                                "m00": m[0], "m01": m[2], "m02": m[4],
                                "m10": m[1], "m11": m[3], "m12": m[5],
                            }),
                        );
                    }
                    "clip" => {
                        ov.insert("frameMaskDisabled".into(), json!(!scratch.clip));
                    }
                    "booleanOperation" => {
                        let operation = match value.as_str() {
                            Some("union") => "UNION",
                            Some("intersect") => "INTERSECT",
                            Some("subtract") => "SUBTRACT",
                            Some("exclude") => "XOR",
                            _ => return Err(unsupported(key)),
                        };
                        ov.insert("booleanOperation".into(), json!(operation));
                    }
                    "maskType" => {
                        let mask = match value.as_str() {
                            Some("alpha") => "ALPHA",
                            Some("outline") => "OUTLINE",
                            Some("luminance") => "LUMINANCE",
                            _ => return Err(unsupported(key)),
                        };
                        ov.insert("maskType".into(), json!(mask));
                    }
                    "points" => {
                        let points = value
                            .as_u64()
                            .filter(|points| (3..=128).contains(points))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("count".into(), json!(points));
                    }
                    "innerRadius" => {
                        let radius = value
                            .as_f64()
                            .filter(|radius| radius.is_finite() && (0. ..=1.).contains(radius))
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("starInnerScale".into(), json!(radius));
                    }
                    "arc" => {
                        let arc: crate::scene::EllipseArc =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        ov.insert(
                            "arcData".into(),
                            json!({
                                "startingAngle": arc.start_angle,
                                "endingAngle": arc.start_angle + arc.sweep_angle,
                                "innerRadius": arc.inner_radius,
                            }),
                        );
                    }
                    "exportSettings" => {
                        let settings: Vec<crate::scene::ExportSetting> =
                            serde_json::from_value(value.clone()).map_err(|_| unsupported(key))?;
                        let mut encoded = Vec::new();
                        for setting in &settings {
                            let image_type = match setting.format.to_ascii_lowercase().as_str() {
                                "png" => "PNG",
                                "jpg" | "jpeg" => "JPG",
                                "svg" => "SVG",
                                "pdf" | "pdf-vector" => "PDF",
                                _ => return Err(unsupported(key)),
                            };
                            let mut entry = json!({
                                "imageType": image_type,
                                "constraint": { "type": "CONTENT_SCALE", "value": setting.scale },
                            });
                            if !setting.suffix.is_empty() {
                                entry["suffix"] = json!(setting.suffix);
                            }
                            encoded.push(entry);
                        }
                        ov.insert("exportSettings".into(), Value::Array(encoded));
                    }
                    "blend" => {
                        let mode = match scratch.blend.as_str() {
                            "pass-through" => "PASS_THROUGH".to_string(),
                            other if crate::blend::valid_mode(other) => {
                                other.to_ascii_uppercase().replace('-', "_")
                            }
                            _ => return Err(unsupported(key)),
                        };
                        ov.insert("blendMode".into(), json!(mode));
                    }
                    "fixedToViewport" | "stickyScroll" => {
                        value.as_bool().ok_or_else(|| unsupported(key))?;
                    }
                    "layoutGrids" => {
                        self.encode_override_layout_grids(&scratch, &mut ov)?;
                    }
                    "network" => {
                        if let Some(net) = scratch.network.as_deref() {
                            let blob_id = self.push_blob(encode_network_blob(net, None, true)?);
                            ov.insert(
                                "vectorData".into(),
                                json!({
                                    "vectorNetworkBlob": blob_id,
                                    "normalizedSize": {
                                        "x": scratch.width.max(0.01),
                                        "y": scratch.height.max(0.01),
                                    },
                                }),
                            );
                        }
                    }
                    "vectorGeometry" => {
                        if let Some(vg) = &scratch.vector_geometry {
                            let (fill_path, stroke_path) = vg.paths().map_err(Error::Malformed)?;
                            let has_fill = !fill_path.commands.is_empty();
                            let net = path_to_stroke_network(&stroke_path);
                            let net_blob_id =
                                self.push_blob(encode_network_blob(&net, None, has_fill)?);
                            ov.insert(
                                "vectorData".into(),
                                json!({
                                    "vectorNetworkBlob": net_blob_id,
                                    "normalizedSize": {
                                        "x": scratch.width.max(0.01),
                                        "y": scratch.height.max(0.01),
                                    },
                                }),
                            );
                            if has_fill || !stroke_path.commands.is_empty() {
                                let cmd_blob_id = self.push_blob(encode_commands_blob(&fill_path));
                                let rule = if vg.fill_rule == "evenodd" {
                                    "ODD"
                                } else {
                                    "NONZERO"
                                };
                                ov.insert(
                                    "fillGeometry".into(),
                                    json!([{ "windingRule": rule, "commandsBlob": cmd_blob_id, "styleID": 0 }]),
                                );
                            }
                        }
                    }
                    "swapComponent" => {
                        let id = value.as_str().ok_or_else(|| unsupported(key))?;
                        let gid = self
                            .node_guids
                            .get(id)
                            .copied()
                            .ok_or_else(|| unsupported(key))?;
                        ov.insert("overriddenSymbolID".into(), guid_json(gid));
                    }
                    other => return Err(unsupported(other)),
                }
            }
            if fields.contains_key("fixedToViewport") || fields.contains_key("stickyScroll") {
                let sticky = fields
                    .get("stickyScroll")
                    .and_then(Value::as_bool)
                    .unwrap_or(target.sticky_scroll.unwrap_or(false));
                let fixed = fields
                    .get("fixedToViewport")
                    .and_then(Value::as_bool)
                    .unwrap_or(target.fixed_to_viewport.unwrap_or(false));
                let scroll_behavior = if sticky {
                    "STICKY_SCROLLS"
                } else if fixed {
                    "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"
                } else {
                    "SCROLLS"
                };
                ov.insert("scrollBehavior".into(), json!(scroll_behavior));
            }
            if has_text {
                if target.kind != "text" {
                    return Err(unsupported("textStyle"));
                }
                let mut scratch_text = Map::new();
                let mut target_text = Map::new();
                self.encode_text_fields(scratch, &mut scratch_text)?;
                self.encode_text_fields(target, &mut target_text)?;
                let force_text_data =
                    fields.contains_key("text") || fields.contains_key("textRuns");
                for (key, value) in &scratch_text {
                    if (force_text_data && key == "textData") || target_text.get(key) != Some(value)
                    {
                        ov.insert(key.clone(), value.clone());
                    }
                }
                let scratch_style = scratch.text_style.as_deref().cloned().unwrap_or_default();
                let target_style = target.text_style.as_deref().cloned().unwrap_or_default();
                if scratch_style.wrap_style != target_style.wrap_style
                    && !ov.contains_key("textWrapStyle")
                {
                    ov.insert("textWrapStyle".into(), json!("AUTO"));
                }
                if scratch_style.text_case != target_style.text_case && !ov.contains_key("textCase")
                {
                    ov.insert("textCase".into(), json!("ORIGINAL"));
                }
                if scratch_style.truncation != target_style.truncation
                    && !ov.contains_key("textTruncation")
                {
                    ov.insert("textTruncation".into(), json!("DISABLED"));
                }
                // Omitting maxLines means "inherit the component cap". An
                // explicit clear must be distinguishable from inheritance.
                let cleared_max_lines = scratch_style.max_lines.is_none()
                    && target_style.max_lines.is_some()
                    && scratch_style.truncation == target_style.truncation;
                if cleared_max_lines && !ov.contains_key("maxLines") {
                    ov.insert("maxLines".into(), json!(0));
                }
                if scratch_style.truncation == "ending" && ov.len() > 1 {
                    if let Some(trunc) = scratch_text.get("textTruncation") {
                        ov.entry("textTruncation")
                            .or_insert_with(|| trunc.clone());
                    }
                    if !cleared_max_lines
                        && let Some(cap) = scratch_text.get("maxLines")
                    {
                        ov.entry("maxLines").or_insert_with(|| cap.clone());
                    }
                }
                if (ov.contains_key("textTruncation") || ov.contains_key("maxLines"))
                    && !ov.contains_key("textData")
                    && let Some(td) = scratch_text.get("textData")
                {
                    ov.insert("textData".into(), td.clone());
                }
            }
            if has_layout {
                // Root sizing/positioning depends on the instance's real parent
                // layout, not on where the main component happens to live.
                let parent = if path == "$root" {
                    instance_parent
                } else {
                    self.component_parents.get(target.id.as_str()).copied()
                };
                self.encode_layout_and_sizing(&target.id, &scratch, parent, &mut ov);
                if fields.contains_key("layout") && scratch.layout.is_none() {
                    ov.insert("stackMode".into(), json!("NONE"));
                }
                // Root overrides are laid out by the instance's real parent,
                // not by the main component's page position. Point the record
                // at that parent so fill/grow sizing resolves.
                if path == "$root"
                    && let Some(parent) = instance_parent
                    && let Some(parent_gid) = self.node_guids.get(&parent.id)
                {
                    ov.insert(
                        "parentIndex".into(),
                        json!({ "guid": guid_json(*parent_gid), "position": "!" }),
                    );
                }
            }
            if ov.len() > 1 {
                out.push(Value::Object(ov));
            }
        }
        Ok(out)
    }

    pub(super) fn encode_override_property_values(
        &self,
        target: &Node,
        value: &Value,
        path: &str,
        swapped_component: Option<&str>,
    ) -> Result<Vec<Value>, Error> {
        let values = value.as_object().ok_or_else(|| {
            Error::Unsupported(format!(
                "FIG cannot preserve component override {path}.propertyValues"
            ))
        })?;
        let component_id = swapped_component
            .map(str::to_owned)
            .or_else(|| {
                target
                    .instance
                    .as_ref()
                    .map(|instance| instance.component_id.clone())
            })
            .unwrap_or_else(|| target.id.clone());
        let Some(component) = self
            .doc
            .nodes
            .get(&component_id)
            .and_then(|node| node.component.as_ref())
        else {
            return Err(Error::Unsupported(format!(
                "FIG cannot preserve component override {path}.propertyValues"
            )));
        };
        let fallback;
        let effective = match self.component_properties.get(component_id.as_str()) {
            Some(Some(properties)) => properties,
            _ => {
                fallback = component.properties.to_map();
                &fallback
            }
        };
        let mut out = Vec::new();
        for (prop_id, literal) in values {
            let Some(property) = effective.get(prop_id) else {
                return Err(Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                )));
            };
            let Some(&guid) = self
                .prop_guids
                .get(&(component_id.clone(), prop_id.clone()))
            else {
                return Err(Error::Unsupported(format!(
                    "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                )));
            };
            let assignment = match property.kind {
                crate::components::PropertyKind::Boolean => {
                    json!({ "defID": guid_json(guid), "value": { "boolValue": literal.as_bool().ok_or_else(|| Error::Unsupported(format!("FIG cannot preserve component override {path}.propertyValues.{prop_id}")))? } })
                }
                crate::components::PropertyKind::Text => {
                    json!({ "defID": guid_json(guid), "value": { "textValue": { "characters": literal.as_str().ok_or_else(|| Error::Unsupported(format!("FIG cannot preserve component override {path}.propertyValues.{prop_id}")))? } } })
                }
                crate::components::PropertyKind::InstanceSwap => {
                    let swapped = literal.as_str().ok_or_else(|| {
                        Error::Unsupported(format!(
                            "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                        ))
                    })?;
                    let swapped_guid = self.node_guids.get(swapped).copied().ok_or_else(|| {
                        Error::Unsupported(format!(
                            "FIG cannot preserve component override {path}.propertyValues.{prop_id}"
                        ))
                    })?;
                    json!({ "defID": guid_json(guid), "value": { "guidValue": guid_json(swapped_guid) } })
                }
            };
            out.push(assignment);
        }
        Ok(out)
    }

    pub(super) fn encode_override_layout_grids(
        &mut self,
        scratch: &Node,
        out: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        let mut all_grids = Vec::new();
        if let Some(grid) = &scratch.layout_grid {
            all_grids.push((**grid).clone());
        }
        all_grids.extend(scratch.layout_grids.iter().cloned());
        let mut encoded = Vec::new();
        for grid in &all_grids {
            let rgba = parse_color_rgba(self.doc, &grid.color)?;
            let align = match grid.alignment.as_deref() {
                Some("start") => "MIN",
                Some("center") => "CENTER",
                Some("end") => "MAX",
                _ => "STRETCH",
            };
            encoded.push(json!({
                "pattern": if grid.axis == "uniform" { "GRID" } else { "STRIPES" },
                "axis": if grid.axis == "row" { "Y" } else { "X" },
                "type": align,
                "visible": grid.visible,
                "numSections": if grid.count == 0 { 0x7fff_ffff_i64 } else { grid.count as i64 },
                "gutterSize": grid.gutter,
                "offset": grid.margin,
                "sectionSize": grid.section_size.unwrap_or(8.),
                "color": color_json([rgba[0], rgba[1], rgba[2], (rgba[3] * grid.opacity).clamp(0., 1.)]),
            }));
        }
        out.insert("layoutGrids".into(), Value::Array(encoded));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::components;
    use crate::fig::{export_fig, export_fig_relaxed, import_fig_native};
    use crate::scene::Document;
    use serde_json::json;

    #[test]
    fn issue_6620_single_axis_width_or_height_instance_override_exports_and_roundtrips() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6620-single-axis-override",
            "name": "Issue 6620",
            "pages": [{
                "id": "p1",
                "name": "Page 1",
                "background": "#ffffff",
                "children": ["comp", "inst_w", "inst_h", "inst_both"]
            }],
            "nodes": {
                "comp": {
                    "id": "comp", "name": "Card", "kind": "frame",
                    "width": 200, "height": 100,
                    "component": {},
                    "children": ["bar"],
                    "fills": [{ "kind": "solid", "color": "#f3f4f6" }]
                },
                "bar": {
                    "id": "bar", "name": "Bar", "kind": "rectangle",
                    "componentKey": "bar",
                    "width": 100, "height": 40,
                    "fills": [{ "kind": "solid", "color": "#2563eb" }]
                },
                "inst_w": {
                    "id": "inst_w", "name": "WidthOnly", "kind": "frame",
                    "width": 200, "height": 100,
                    "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 140.0],
                    "instance": {
                        "componentId": "comp",
                        "overrides": { "bar": { "width": 180.0 } }
                    }
                },
                "inst_h": {
                    "id": "inst_h", "name": "HeightOnly", "kind": "frame",
                    "width": 200, "height": 100,
                    "transform": [1.0, 0.0, 0.0, 1.0, 240.0, 140.0],
                    "instance": {
                        "componentId": "comp",
                        "overrides": { "bar": { "height": 60.0 } }
                    }
                },
                "inst_both": {
                    "id": "inst_both", "name": "BothAxes", "kind": "frame",
                    "width": 200, "height": 100,
                    "transform": [1.0, 0.0, 0.0, 1.0, 480.0, 140.0],
                    "instance": {
                        "componentId": "comp",
                        "overrides": { "bar": { "width": 220.0, "height": 75.0 } }
                    }
                }
            }
        }))
        .expect("parse fixture");
        doc.validate().expect("fixture validates");

        let strict_bytes =
            export_fig(&doc).expect("strict .fig export must not crash on single-axis size override");
        let (relaxed_bytes, _) = export_fig_relaxed(&doc, None)
            .expect("relaxed .fig export must not crash on single-axis size override");

        for bytes in [strict_bytes, relaxed_bytes] {
            let mut reopened = import_fig_native(&bytes).expect("reimport .fig");
            reopened.validate().expect("reimported .fig validates");
            components::resolve(&mut reopened).expect("resolve reimported instances");

            let child_dims = |x_pos: f64| -> (f64, f64) {
                let owner_id = reopened
                    .nodes
                    .values()
                    .find(|n| n.instance.is_some() && (n.transform.0[4] - x_pos).abs() < 1e-4)
                    .expect("instance")
                    .id
                    .clone();
                let child = reopened
                    .nodes
                    .values()
                    .find(|n| {
                        n.instance_origin
                            .as_ref()
                            .is_some_and(|origin| origin.owner == owner_id)
                            && n.name == "Bar"
                    })
                    .expect("materialized bar child");
                (child.width, child.height)
            };

            let (w1, h1) = child_dims(0.0);
            assert!((w1 - 180.0).abs() < 1e-4 && (h1 - 40.0).abs() < 1e-4, "({w1}, {h1})");

            let (w2, h2) = child_dims(240.0);
            assert!((w2 - 100.0).abs() < 1e-4 && (h2 - 60.0).abs() < 1e-4, "({w2}, {h2})");

            let (w3, h3) = child_dims(480.0);
            assert!((w3 - 220.0).abs() < 1e-4 && (h3 - 75.0).abs() < 1e-4, "({w3}, {h3})");
        }
    }
}
