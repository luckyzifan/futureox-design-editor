//! Version gates and scoped admission of authored scene data.
#[cfg(test)]
use super::FULL_DOCUMENT_VALIDATIONS;
use super::{
    BTreeMap, Document, DocumentNodes, Effect, GRADIENT_SPREAD_SCHEMA, HashSet, Node, Paint,
    TEXT_BASELINE_OFFSET_SCHEMA, validate_guides,
};

impl Document {
    fn has_cut_corners(&self) -> bool {
        self.nodes.values().any(|n| {
            n.auto_corners
                || n.corner_style.is_some()
                || n.corner_styles.is_some()
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides.values().any(|ov| {
                        ov.contains_key("cornerStyle")
                            || ov.contains_key("cornerStyles")
                            || ov.contains_key("autoCorners")
                    })
                })
        })
    }
    fn has_range_font_axes(&self) -> bool {
        self.nodes.values().any(|n| {
            n.text_runs.iter().any(|run| run.variations.is_some())
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides.values().any(|fields| {
                        fields
                            .get("textRuns")
                            .and_then(serde_json::Value::as_array)
                            .is_some_and(|runs| runs.iter().any(|r| r.get("variations").is_some()))
                    })
                })
        })
    }
    fn has_shared_corners(&self) -> bool {
        self.design_system.as_ref().is_some_and(|s| {
            s.styles
                .values()
                .any(|style| style.sketch_corners.is_some())
        })
    }
    pub fn requires_schema38(&self) -> bool {
        self.has_shared_corners()
            || self.has_range_font_axes()
            || self.has_cut_corners()
            || crate::individual_stroke::requires_schema38(self)
            || self.nodes.values().any(|n| {
                n.sketch_fade.is_some()
                    || n.layout
                        .as_ref()
                        .is_some_and(|l| l.sketch_wrap_alignment.is_some())
                    || n.instance.as_ref().is_some_and(|i| {
                        i.overrides.values().any(|o| {
                            o.get("layout")
                                .is_some_and(|layout| layout.get("sketchWrapAlignment").is_some())
                                || o.contains_key(crate::components::SKETCH_FADE_OVERRIDE_KEY)
                        })
                    })
            })
            || crate::gradient_color::requires_schema38(self)
            || crate::mesh_gradient::requires_schema38(self)
            || crate::vector_brush::requires_schema38(self)
    }
    pub fn requires_schema43(&self) -> bool {
        self.nodes.values().any(|node| {
            node.text_runs
                .iter()
                .any(|run| run.baseline_offset.is_some())
                || node.instance.as_ref().is_some_and(|instance| {
                    instance.overrides.values().any(|fields| {
                        fields
                            .get("textRuns")
                            .and_then(serde_json::Value::as_array)
                            .is_some_and(|runs| {
                                runs.iter().any(|run| {
                                    run.get("baselineOffset").is_some_and(|v| !v.is_null())
                                })
                            })
                    })
                })
        })
    }
    pub fn requires_schema42(&self) -> bool {
        let present = |paint: &Paint| paint.spread_method.is_some();
        let raw = |paint: &serde_json::Value| {
            paint
                .get("spreadMethod")
                .is_some_and(|value| !value.is_null())
        };
        let raw_fills =
            |value: &serde_json::Value| value.as_array().is_some_and(|fills| fills.iter().any(raw));
        let raw_strokes = |value: &serde_json::Value| {
            value.as_array().is_some_and(|strokes| {
                strokes
                    .iter()
                    .any(|stroke| stroke.get("paint").is_some_and(raw))
            })
        };
        self.nodes.values().any(|node| {
            node.fills.iter().any(present)
                || node.strokes.iter().any(|stroke| present(&stroke.paint))
                || node.instance.as_ref().is_some_and(|instance| {
                    instance.overrides.values().any(|fields| {
                        fields.get("fills").is_some_and(raw_fills)
                            || fields.get("strokes").is_some_and(raw_strokes)
                    })
                })
        }) || self.design_system.as_ref().is_some_and(|system| {
            system.styles.values().any(|style| {
                raw(&style.value)
                    || raw_fills(&style.value)
                    || style.strokes.iter().any(|stroke| present(&stroke.paint))
            })
        }) || self
            .animations
            .iter()
            .flat_map(|clip| &clip.tracks)
            .flat_map(|track| &track.keyframes)
            .any(|keyframe| {
                keyframe.value.fills.iter().any(present)
                    || keyframe
                        .value
                        .strokes
                        .iter()
                        .any(|stroke| present(&stroke.paint))
            })
    }
    pub fn requires_schema37(&self) -> bool {
        let marked = |style: &crate::font::TextStyle| {
            matches!(style.wrap_style.as_str(), "balance" | "pretty")
                || style.truncation == "ending"
                || style.max_lines.is_some()
        };
        let raw = |value: &serde_json::Value| {
            matches!(
                value.get("wrapStyle").and_then(|item| item.as_str()),
                Some("balance" | "pretty")
            ) || value.get("truncation").and_then(|item| item.as_str()) == Some("ending")
                || value.get("maxLines").is_some_and(|item| !item.is_null())
        };
        self.nodes.values().any(|node| {
            node.text_style.as_ref().is_some_and(|style| marked(style))
                || node.instance.as_ref().is_some_and(|instance| {
                    instance
                        .overrides
                        .values()
                        .any(|override_value| override_value.get("textStyle").is_some_and(raw))
                })
        }) || self.design_system.as_ref().is_some_and(|system| {
            system
                .styles
                .values()
                .any(|style| style.kind == "text" && raw(&style.value))
        })
    }
    pub fn requires_schema33(&self) -> bool {
        let listed = |style: &crate::font::TextStyle| {
            !style.list.is_empty()
                || style.list_level.is_some()
                || style.list_start_offset.is_some()
                || style.is_first_line_of_list.is_some()
                || style.checklist_checked.is_some()
        };
        let paragraph = |p: &crate::font::TextParagraph| {
            !p.list.is_empty()
                || p.list_level.is_some()
                || p.list_start_offset.is_some()
                || p.is_first_line_of_list.is_some()
                || p.checklist_checked.is_some()
        };
        let raw = |value: &serde_json::Value| {
            value.get("list").is_some_and(|item| !item.is_null())
                || value.get("listLevel").is_some_and(|item| !item.is_null())
        };
        self.nodes.values().any(|node| {
            node.text_style.as_ref().is_some_and(|style| listed(style))
                || node
                    .text_runs
                    .iter()
                    .any(|run| run.paragraph.as_ref().is_some_and(paragraph))
                || node.instance.as_ref().is_some_and(|instance| {
                    instance.overrides.values().any(|override_value| {
                        override_value.get("textStyle").is_some_and(raw)
                            || override_value
                                .get("textRuns")
                                .and_then(|runs| runs.as_array())
                                .is_some_and(|runs| {
                                    runs.iter().any(|run| run.get("paragraph").is_some_and(raw))
                                })
                    })
                })
        })
    }
    pub fn requires_schema21(&self) -> bool {
        let runs = |v: &serde_json::Value| {
            v.as_array().is_some_and(|rows| {
                rows.iter().any(|run| {
                    run.get("letterSpacing")
                        .is_some_and(|value| !value.is_null())
                        || run.get("lineHeight").is_some_and(|value| !value.is_null())
                })
            })
        };
        self.nodes.values().any(|n| {
            n.text_runs
                .iter()
                .any(|r| r.letter_spacing.is_some() || r.line_height.is_some())
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("textRuns").is_some_and(runs))
                })
        })
    }
    pub fn requires_schema27(&self) -> bool {
        let runs = |v: &serde_json::Value| {
            v.as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|run| run.get("italic").and_then(serde_json::Value::as_bool) == Some(true))
            })
        };
        self.nodes.values().any(|n| {
            n.text_runs.iter().any(|r| r.italic == Some(true))
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("textRuns").is_some_and(runs))
                })
        })
    }
    pub fn requires_schema20(&self) -> bool {
        fn extended(a: &crate::prototype::Action) -> bool {
            a.transition_style.is_some()
                || a.then_actions
                    .iter()
                    .flatten()
                    .chain(a.else_actions.iter().flatten())
                    .any(extended)
        }
        if self.prototype.as_ref().is_some_and(|p| {
            p.interactions.values().flatten().any(|e| {
                e.actions
                    .iter()
                    .chain(e.end_actions.iter().flatten())
                    .any(extended)
            })
        }) {
            return true;
        }
        let style = |v: &serde_json::Value| {
            v.get("verticalAlign")
                .and_then(|v| v.as_str())
                .is_some_and(|v| v != "top")
        };
        let runs = |v: &serde_json::Value| {
            v.as_array().is_some_and(|r| {
                r.iter()
                    .any(|v| v.get("paragraph").is_some_and(|p| !p.is_null()))
            })
        };
        self.nodes.values().any(|n| {
            n.text_style
                .as_ref()
                .is_some_and(|s| s.vertical_align != "top")
                || n.text_runs.iter().any(|r| r.paragraph.is_some())
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides.values().any(|o| {
                        o.get("textStyle").is_some_and(style) || o.get("textRuns").is_some_and(runs)
                    })
                })
        }) || self.design_system.as_ref().is_some_and(|d| {
            d.styles
                .values()
                .any(|s| s.kind == "text" && style(&s.value))
        })
    }
    pub fn requires_schema19(&self) -> bool {
        let spatial = |e: &Effect| matches!(e.kind.as_str(), "zoom-blur");
        let raw = |v: &serde_json::Value| {
            v.as_array().is_some_and(|es| {
                es.iter()
                    .any(|e| matches!(e.get("kind").and_then(|k| k.as_str()), Some("zoom-blur")))
            })
        };
        self.nodes.values().any(|n| {
            n.effects.iter().any(spatial)
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("effects").is_some_and(raw))
                })
        }) || self
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .any(|k| k.value.effects.iter().any(spatial))
            || self.design_system.as_ref().is_some_and(|d| {
                d.styles
                    .values()
                    .any(|s| s.effects.iter().any(spatial) || (s.kind == "effect" && raw(&s.value)))
            })
    }
    pub fn requires_schema18(&self) -> bool {
        let spatial = |e: &Effect| matches!(e.kind.as_str(), "gaussian-blur" | "motion-blur");
        let raw = |v: &serde_json::Value| {
            v.as_array().is_some_and(|es| {
                es.iter().any(|e| {
                    matches!(
                        e.get("kind").and_then(|k| k.as_str()),
                        Some("gaussian-blur" | "motion-blur")
                    )
                })
            })
        };
        self.nodes.values().any(|n| {
            n.effects.iter().any(spatial)
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("effects").is_some_and(raw))
                })
        }) || self
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .any(|k| k.value.effects.iter().any(spatial))
            || self.design_system.as_ref().is_some_and(|d| {
                d.styles
                    .values()
                    .any(|s| s.effects.iter().any(spatial) || (s.kind == "effect" && raw(&s.value)))
            })
    }
    pub fn requires_schema17(&self) -> bool {
        let raw = |value: &serde_json::Value| {
            value.as_array().is_some_and(|es| {
                es.iter().any(|e| {
                    e.get("kind").and_then(|k| k.as_str()) == Some("color-controls")
                        || e.get("colorControls").is_some_and(|c| !c.is_null())
                })
            })
        };
        self.nodes.values().any(|n| {
            n.effects
                .iter()
                .any(|e| e.color_controls.is_some() || e.kind == "color-controls")
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("effects").is_some_and(raw))
                })
        }) || self
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .any(|k| {
                k.value
                    .effects
                    .iter()
                    .any(|e| e.color_controls.is_some() || e.kind == "color-controls")
            })
            || self.design_system.as_ref().is_some_and(|d| {
                d.styles.values().any(|s| {
                    s.effects
                        .iter()
                        .any(|e| e.color_controls.is_some() || e.kind == "color-controls")
                        || (s.kind == "effect" && raw(&s.value))
                })
            })
    }
    /// Native source storage validates the same scene semantics without the
    /// serialized JS/WASM carrier or logical node/page quotas.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn validate_native_source(&self) -> Result<(), String> {
        crate::capacity::with_source_storage_scope(true, || self.validate())
    }
    pub fn validate(&self) -> Result<(), String> {
        match self.raster_profile {
            Some(crate::fidelity::RasterProfile::FigmaBrowser) => {
                return Err("Figma browser raster target is a per-export option".into());
            }
            Some(crate::fidelity::RasterProfile::FigmaMcp) => {
                return Err("Figma MCP raster target is a per-export option".into());
            }
            _ => {}
        }
        #[cfg(test)]
        FULL_DOCUMENT_VALIDATIONS.with(|count| count.set(count.get() + 1));
        self.validate_edit_scope(None)
    }
    /// Only the resident derivation owner may reuse previously validated node
    /// bodies. Its field-free patch names every source mutation; after scoped
    /// resolution it must name every old/new node in the affected islands.
    /// All whole-document schema, graph, component and reference checks remain.
    pub(crate) fn validate_scoped_edit(
        &self,
        nodes: &std::collections::BTreeSet<String>,
    ) -> Result<(), String> {
        self.validate_edit_scope(Some(nodes))
    }
    /// Fast exact validation for local property edits against an already-admitted
    /// baseline where `DocumentPatch::is_local_properties(before)` held.
    pub(crate) fn validate_local_property_edit(
        &self,
        before: &Document,
        changed: &std::collections::BTreeSet<String>,
    ) -> Result<(), String> {
        if self.schema_version < 38
            || changed.iter().any(|id| {
                let (Some(old), Some(next)) = (before.nodes.get(id), self.nodes.get(id)) else {
                    return true;
                };
                old.connector != next.connector
                    || next.guides.len() > old.guides.len()
                    || (!old.bindings.is_empty() && old.network.is_some() != next.network.is_some())
            })
        {
            return self.validate_scoped_edit(changed);
        }
        self.validate_nodes_with_assets(
            changed
                .iter()
                .filter_map(|id| self.nodes.get(id).map(|node| (id, node))),
            !self.raster_assets_identical(before),
        )?;
        let (any_spatial, any_repeat) = self.nodes.has_spatial_and_repeat();
        if any_spatial {
            crate::spatial::validate_projections(self)?;
        }
        if any_repeat {
            crate::repeat::validate_document(self)?;
        }
        Ok(())
    }
    /// Focused admission for the single plain leaf append accepted by
    /// `DocumentPatch::apply_local_leaf_append_with_size`. The caller proved
    /// root metadata, pages, animations and every other node are unchanged and
    /// that the parent is a plain page root. Only the new node can introduce a
    /// schema feature; other global validators depend on unchanged structures.
    pub(crate) fn validate_appended_leaf_edit(
        &self,
        before: &Document,
        new_id: &str,
        new_node: &Node,
        parent_id: &str,
    ) -> Result<(), String> {
        // The apply path constructs this document by cloning `before` and
        // replacing only the new leaf and its parent's children.
        if self.schema_version != before.schema_version {
            return Err("Local append changed document schema".into());
        }
        if before.nodes.contains_key(new_id)
            || self.nodes.len() != before.nodes.len() + 1
            || self.pages.iter().any(|page| page.id == new_id)
        {
            return Err("Invalid appended leaf identity".into());
        }
        let parent = self.nodes.get(parent_id).ok_or("Missing append parent")?;
        let mut map = BTreeMap::new();
        map.insert(new_id, std::sync::Arc::new(new_node.clone()));
        let probe = Document {
            fd_compatibility: None,
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            schema_version: self.schema_version,
            color_management: self.color_management,
            raster_profile: self.raster_profile,
            id: String::new(),
            name: String::new(),
            pages: Vec::new(),
            nodes: DocumentNodes::from_shared_subset(map),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        probe.validate_schema_gates_head()?;
        probe.validate_schema_gates_tail()?;
        let new_key = new_id.to_owned();
        let parent_key = parent_id.to_owned();
        self.validate_nodes_with_assets(
            [(&new_key, new_node), (&parent_key, parent)],
            !self.raster_assets_identical(before),
        )?;
        crate::capacity::check_document_counts(self.nodes.len(), self.pages.len())?;
        Ok(())
    }
    pub fn requires_schema22(&self) -> bool {
        self.nodes.values().any(|node| {
            node.layout
                .as_ref()
                .is_some_and(|layout| layout.reverse_flow)
        })
    }
    /// Schema 24 exists for the projected 3D fields and schema 25 only adds
    /// the shared 3D space. Both versions follow the spatial fields that
    /// remain. Later schemas carry unrelated authored features and keep
    /// their declared version.
    pub fn spatial_schema_version(&self) -> u32 {
        if !matches!(self.schema_version, 24 | 25) {
            return self.schema_version;
        }
        let (mut any, mut shared) = (crate::spatial::has_animated_spatial(self), false);
        for effects in self.nodes.values().filter_map(|node| node.spatial.as_ref()) {
            any = true;
            shared |= effects.preserve3d;
        }
        if !any {
            23
        } else if self.schema_version == 25 && !shared {
            24
        } else {
            self.schema_version
        }
    }
    /// Returns whether the declared version changed. Validation still runs
    /// on the declared version first, so lowering the band never hides a
    /// rejected spatial payload.
    pub fn normalize_spatial_schema(&mut self) -> bool {
        let version = self.spatial_schema_version();
        let changed = version != self.schema_version;
        self.schema_version = version;
        changed
    }
    pub fn requires_schema44(&self) -> bool {
        let paint_marked = |paint: &Paint| paint.kind == "shader" || paint.shader.is_some();
        let raw_paint = |value: &serde_json::Value| {
            value.get("kind").and_then(|v| v.as_str()) == Some("shader")
                || value.get("shader").is_some_and(|v| !v.is_null())
        };
        let raw_effect = raw_paint;
        let raw_paints = |value: &serde_json::Value| {
            value
                .as_array()
                .is_some_and(|items| items.iter().any(raw_paint))
        };
        let raw_strokes = |value: &serde_json::Value| {
            value.as_array().is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item.get("paint").is_some_and(raw_paint))
            })
        };
        let raw_effects = |value: &serde_json::Value| {
            value.as_array().is_some_and(|items| {
                items.iter().any(|item| {
                    item.get("kind").and_then(|v| v.as_str()) == Some("shader")
                        || item.get("shader").is_some_and(|v| !v.is_null())
                })
            })
        };
        self.nodes.values().any(|node| {
            node.code_layer.is_some()
                || node.fills.iter().any(paint_marked)
                || node
                    .strokes
                    .iter()
                    .any(|stroke| paint_marked(&stroke.paint))
                || node
                    .effects
                    .iter()
                    .any(|effect| effect.kind == "shader" || effect.shader.is_some())
                || node.instance.as_ref().is_some_and(|instance| {
                    instance.overrides.values().any(|fields| {
                        fields.get("codeLayer").is_some_and(|v| !v.is_null())
                            || fields.get("fills").is_some_and(raw_paints)
                            || fields.get("strokes").is_some_and(raw_strokes)
                            || fields.get("effects").is_some_and(raw_effects)
                    })
                })
        }) || self.design_system.as_ref().is_some_and(|system| {
            system.styles.values().any(|style| {
                raw_paint(&style.value)
                    || raw_effect(&style.value)
                    || raw_paints(&style.value)
                    || raw_effects(&style.value)
                    || style
                        .strokes
                        .iter()
                        .any(|stroke| paint_marked(&stroke.paint))
                    || style
                        .effects
                        .iter()
                        .any(|effect| effect.kind == "shader" || effect.shader.is_some())
            })
        }) || self
            .animations
            .iter()
            .flat_map(|clip| &clip.tracks)
            .flat_map(|track| &track.keyframes)
            .any(|keyframe| {
                keyframe.value.fills.iter().any(paint_marked)
                    || keyframe
                        .value
                        .strokes
                        .iter()
                        .any(|stroke| paint_marked(&stroke.paint))
                    || keyframe
                        .value
                        .effects
                        .iter()
                        .any(|effect| effect.kind == "shader" || effect.shader.is_some())
            })
    }

    fn validate_schema_gates_head(&self) -> Result<(), String> {
        let v = self.schema_version;
        if v < crate::shader::SHADER_CODE_LAYER_SCHEMA && self.requires_schema44() {
            return Err("Custom shaders and Code Layers require schema 44".into());
        }
        if v >= TEXT_BASELINE_OFFSET_SCHEMA {
            return Ok(());
        }
        // Single fused scan across all nodes instead of up to 16 separate
        // whole-document passes when `schema_version < 43`. Bit flags preserve
        // the exact error message and precedence order of each gate.
        const S38_SHARED_CORNERS: u32 = 1 << 0;
        const S38_RANGE_AXES: u32 = 1 << 1;
        const S38_CUT_CORNERS: u32 = 1 << 2;
        const S38_INDIV_STROKE: u32 = 1 << 3;
        const S38_FADE_OR_GRAD: u32 = 1 << 4;
        const S38_MESH_OR_BRUSH: u32 = 1 << 5;
        const S42_SPREAD: u32 = 1 << 6;
        const S27_ITALIC: u32 = 1 << 7;
        const S21_RUN_SPACING: u32 = 1 << 8;
        const S33_LISTS: u32 = 1 << 9;
        const S37_WRAP_TRUNC: u32 = 1 << 10;
        const S20_PARA_VALIGN: u32 = 1 << 11;
        const S19_ZOOM_BLUR: u32 = 1 << 12;
        const S18_SPATIAL_BLUR: u32 = 1 << 13;
        const S17_COLOR_CTRL: u32 = 1 << 14;
        const S43_BASELINE_OFFSET: u32 = 1 << 15;

        let check38 = v < 38;
        let check42 = v < GRADIENT_SPREAD_SCHEMA;
        let check43 = v < TEXT_BASELINE_OFFSET_SCHEMA;
        let check27 = v < 27;
        let check21 = v < 21;
        let check33 = v < 33;
        let check37 = v < 37;
        let check20 = v < 20;
        let check19 = v < 19;
        let check18 = v < 18;
        let check17 = v < 17;

        let mut flags = 0u32;
        if check38 && self.has_shared_corners() {
            flags |= S38_SHARED_CORNERS;
        }
        for n in self.nodes.values() {
            if check38 {
                if n.auto_corners || n.corner_style.is_some() || n.corner_styles.is_some() {
                    flags |= S38_CUT_CORNERS;
                }
                if n.stroke_weights.is_some()
                    || n.strokes
                        .iter()
                        .any(|s| s.side_weights.is_some() || s.stroke_side.is_some())
                    || n.bindings.keys().any(|k| k.starts_with("strokeWeights."))
                {
                    flags |= S38_INDIV_STROKE;
                }
                if n.sketch_fade.is_some()
                    || n.fills.iter().any(|p| p.color_interpolation.is_some())
                    || n.strokes
                        .iter()
                        .any(|s| s.paint.color_interpolation.is_some())
                {
                    flags |= S38_FADE_OR_GRAD;
                }
                if n.layout
                    .as_ref()
                    .is_some_and(|l| l.sketch_wrap_alignment.is_some())
                    || n.fills.iter().any(|p| p.kind == "mesh" || p.mesh.is_some())
                    || n.strokes
                        .iter()
                        .any(|s| s.paint.kind == "mesh" || s.paint.mesh.is_some())
                    || n.vector_brush
                        .as_ref()
                        .is_some_and(|b| b.has_schema38_features())
                {
                    flags |= S38_MESH_OR_BRUSH;
                }
            }
            if check42
                && (n.fills.iter().any(|p| p.spread_method.is_some())
                    || n.strokes.iter().any(|s| s.paint.spread_method.is_some()))
            {
                flags |= S42_SPREAD;
            }
            if !n.text_runs.is_empty() {
                for r in &n.text_runs {
                    if check38 && r.variations.is_some() {
                        flags |= S38_RANGE_AXES;
                    }
                    if check27 && r.italic == Some(true) {
                        flags |= S27_ITALIC;
                    }
                    if check21 && (r.letter_spacing.is_some() || r.line_height.is_some()) {
                        flags |= S21_RUN_SPACING;
                    }
                    if check43 && r.baseline_offset.is_some() {
                        flags |= S43_BASELINE_OFFSET;
                    }
                    if let Some(p) = &r.paragraph {
                        if check20 {
                            flags |= S20_PARA_VALIGN;
                        }
                        if check33
                            && (!p.list.is_empty()
                                || p.list_level.is_some()
                                || p.list_start_offset.is_some()
                                || p.is_first_line_of_list.is_some()
                                || p.checklist_checked.is_some())
                        {
                            flags |= S33_LISTS;
                        }
                    }
                }
            }
            if let Some(style) = n.text_style.as_deref() {
                if check33
                    && (!style.list.is_empty()
                        || style.list_level.is_some()
                        || style.list_start_offset.is_some()
                        || style.is_first_line_of_list.is_some()
                        || style.checklist_checked.is_some())
                {
                    flags |= S33_LISTS;
                }
                if check37
                    && (matches!(style.wrap_style.as_str(), "balance" | "pretty")
                        || style.truncation == "ending"
                        || style.max_lines.is_some())
                {
                    flags |= S37_WRAP_TRUNC;
                }
                if check20 && style.vertical_align != "top" {
                    flags |= S20_PARA_VALIGN;
                }
            }
            if !n.effects.is_empty() && (check19 || check18 || check17) {
                for e in &n.effects {
                    match e.kind.as_str() {
                        "zoom-blur" if check19 => flags |= S19_ZOOM_BLUR,
                        "gaussian-blur" | "motion-blur" if check18 => flags |= S18_SPATIAL_BLUR,
                        "color-controls" if check17 => flags |= S17_COLOR_CTRL,
                        _ => {}
                    }
                    if check17 && e.color_controls.is_some() {
                        flags |= S17_COLOR_CTRL;
                    }
                }
            }
            if let Some(inst) = n.instance.as_deref() {
                for ov in inst.overrides.values() {
                    if check38 {
                        if ov.contains_key("cornerStyle")
                            || ov.contains_key("cornerStyles")
                            || ov.contains_key("autoCorners")
                        {
                            flags |= S38_CUT_CORNERS;
                        }
                        if ov.contains_key(crate::components::SKETCH_FADE_OVERRIDE_KEY) {
                            flags |= S38_FADE_OR_GRAD;
                        }
                        if ov.contains_key("strokeWeights")
                            || ov
                                .get("strokes")
                                .and_then(serde_json::Value::as_array)
                                .is_some_and(|items| {
                                    items.iter().any(|s| {
                                        s.get("sideWeights").is_some()
                                            || s.get("strokeSide").is_some()
                                    })
                                })
                            || ov
                                .get("bindings")
                                .and_then(serde_json::Value::as_object)
                                .is_some_and(|b| b.keys().any(|k| k.starts_with("strokeWeights.")))
                        {
                            flags |= S38_INDIV_STROKE;
                        }
                        if ov
                            .get("layout")
                            .is_some_and(|l| l.get("sketchWrapAlignment").is_some())
                            || ov.get("vectorBrush").is_some_and(|vb| {
                                vb.get("sourceBounds").is_some_and(|v| !v.is_null())
                                    || vb
                                        .get("layers")
                                        .and_then(|v| v.as_array())
                                        .is_some_and(|a| !a.is_empty())
                                    || vb
                                        .get("tiltSamples")
                                        .and_then(|v| v.as_array())
                                        .is_some_and(|a| !a.is_empty())
                                    || vb
                                        .get("tiltAngle")
                                        .and_then(|v| v.as_f64())
                                        .is_some_and(|v| v != 0.0)
                                    || vb
                                        .get("tiltScale")
                                        .and_then(|v| v.as_f64())
                                        .is_some_and(|v| v != 0.0)
                            })
                        {
                            flags |= S38_MESH_OR_BRUSH;
                        }
                    }
                    if let Some(fills) = ov.get("fills").and_then(serde_json::Value::as_array) {
                        for p in fills {
                            if check38 {
                                if p.get("colorInterpolation").is_some_and(|v| !v.is_null()) {
                                    flags |= S38_FADE_OR_GRAD;
                                }
                                if p.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                                    || p.get("mesh").is_some_and(|v| !v.is_null())
                                {
                                    flags |= S38_MESH_OR_BRUSH;
                                }
                            }
                            if check42 && p.get("spreadMethod").is_some_and(|v| !v.is_null()) {
                                flags |= S42_SPREAD;
                            }
                        }
                    }
                    if let Some(strokes) = ov.get("strokes").and_then(serde_json::Value::as_array) {
                        for s in strokes {
                            if let Some(p) = s.get("paint") {
                                if check38 {
                                    if p.get("colorInterpolation").is_some_and(|v| !v.is_null()) {
                                        flags |= S38_FADE_OR_GRAD;
                                    }
                                    if p.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                                        || p.get("mesh").is_some_and(|v| !v.is_null())
                                    {
                                        flags |= S38_MESH_OR_BRUSH;
                                    }
                                }
                                if check42 && p.get("spreadMethod").is_some_and(|v| !v.is_null()) {
                                    flags |= S42_SPREAD;
                                }
                            }
                        }
                    }
                    if let Some(runs) = ov.get("textRuns").and_then(serde_json::Value::as_array) {
                        for r in runs {
                            if check38 && r.get("variations").is_some() {
                                flags |= S38_RANGE_AXES;
                            }
                            if check27
                                && r.get("italic").and_then(serde_json::Value::as_bool)
                                    == Some(true)
                            {
                                flags |= S27_ITALIC;
                            }
                            if check21
                                && (r.get("letterSpacing").is_some_and(|v| !v.is_null())
                                    || r.get("lineHeight").is_some_and(|v| !v.is_null()))
                            {
                                flags |= S21_RUN_SPACING;
                            }
                            if check43 && r.get("baselineOffset").is_some_and(|v| !v.is_null()) {
                                flags |= S43_BASELINE_OFFSET;
                            }
                            if let Some(p) = r.get("paragraph").filter(|v| !v.is_null()) {
                                if check20 {
                                    flags |= S20_PARA_VALIGN;
                                }
                                if check33
                                    && (p.get("list").is_some_and(|v| !v.is_null())
                                        || p.get("listLevel").is_some_and(|v| !v.is_null()))
                                {
                                    flags |= S33_LISTS;
                                }
                            }
                        }
                    }
                    if let Some(ts) = ov.get("textStyle") {
                        if check33
                            && (ts.get("list").is_some_and(|v| !v.is_null())
                                || ts.get("listLevel").is_some_and(|v| !v.is_null()))
                        {
                            flags |= S33_LISTS;
                        }
                        if check37
                            && (matches!(
                                ts.get("wrapStyle").and_then(|v| v.as_str()),
                                Some("balance" | "pretty")
                            ) || ts.get("truncation").and_then(|v| v.as_str())
                                == Some("ending")
                                || ts.get("maxLines").is_some_and(|v| !v.is_null()))
                        {
                            flags |= S37_WRAP_TRUNC;
                        }
                        if check20
                            && ts
                                .get("verticalAlign")
                                .and_then(|v| v.as_str())
                                .is_some_and(|v| v != "top")
                        {
                            flags |= S20_PARA_VALIGN;
                        }
                    }
                    if (check19 || check18 || check17)
                        && let Some(es) = ov.get("effects").and_then(serde_json::Value::as_array)
                    {
                        for e in es {
                            let kind = e.get("kind").and_then(|k| k.as_str());
                            if check19 && kind == Some("zoom-blur") {
                                flags |= S19_ZOOM_BLUR;
                            }
                            if check18 && matches!(kind, Some("gaussian-blur" | "motion-blur")) {
                                flags |= S18_SPATIAL_BLUR;
                            }
                            if check17
                                && (kind == Some("color-controls")
                                    || e.get("colorControls").is_some_and(|c| !c.is_null()))
                            {
                                flags |= S17_COLOR_CTRL;
                            }
                        }
                    }
                }
            }
        }
        // Check styles, animations, and prototype interactions (small collections).
        if let Some(ds) = &self.design_system {
            for s in ds.styles.values() {
                if check38 {
                    if s.strokes
                        .iter()
                        .any(|st| st.side_weights.is_some() || st.stroke_side.is_some())
                    {
                        flags |= S38_INDIV_STROKE;
                    }
                    let has_ci = |p: &serde_json::Value| {
                        p.get("colorInterpolation").is_some_and(|v| !v.is_null())
                    };
                    if has_ci(&s.value)
                        || s.value.as_array().is_some_and(|a| a.iter().any(has_ci))
                        || s.strokes
                            .iter()
                            .any(|st| st.paint.color_interpolation.is_some())
                    {
                        flags |= S38_FADE_OR_GRAD;
                    }
                    let has_mesh = |p: &serde_json::Value| {
                        p.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                            || p.get("mesh").is_some_and(|v| !v.is_null())
                    };
                    if has_mesh(&s.value)
                        || s.value.as_array().is_some_and(|a| a.iter().any(has_mesh))
                        || s.strokes
                            .iter()
                            .any(|st| st.paint.kind == "mesh" || st.paint.mesh.is_some())
                    {
                        flags |= S38_MESH_OR_BRUSH;
                    }
                }
                if check42 {
                    let has_spread =
                        |p: &serde_json::Value| p.get("spreadMethod").is_some_and(|v| !v.is_null());
                    if has_spread(&s.value)
                        || s.value.as_array().is_some_and(|a| a.iter().any(has_spread))
                        || s.strokes.iter().any(|st| st.paint.spread_method.is_some())
                    {
                        flags |= S42_SPREAD;
                    }
                }
                if s.kind == "text" {
                    if check37
                        && (matches!(
                            s.value.get("wrapStyle").and_then(|v| v.as_str()),
                            Some("balance" | "pretty")
                        ) || s.value.get("truncation").and_then(|v| v.as_str())
                            == Some("ending")
                            || s.value.get("maxLines").is_some_and(|v| !v.is_null()))
                    {
                        flags |= S37_WRAP_TRUNC;
                    }
                    if check20
                        && s.value
                            .get("verticalAlign")
                            .and_then(|v| v.as_str())
                            .is_some_and(|v| v != "top")
                    {
                        flags |= S20_PARA_VALIGN;
                    }
                }
                if check19 || check18 || check17 {
                    for e in &s.effects {
                        match e.kind.as_str() {
                            "zoom-blur" if check19 => flags |= S19_ZOOM_BLUR,
                            "gaussian-blur" | "motion-blur" if check18 => flags |= S18_SPATIAL_BLUR,
                            "color-controls" if check17 => flags |= S17_COLOR_CTRL,
                            _ => {}
                        }
                        if check17 && e.color_controls.is_some() {
                            flags |= S17_COLOR_CTRL;
                        }
                    }
                    if s.kind == "effect"
                        && let Some(es) = s.value.as_array()
                    {
                        for e in es {
                            let kind = e.get("kind").and_then(|k| k.as_str());
                            if check19 && kind == Some("zoom-blur") {
                                flags |= S19_ZOOM_BLUR;
                            }
                            if check18 && matches!(kind, Some("gaussian-blur" | "motion-blur")) {
                                flags |= S18_SPATIAL_BLUR;
                            }
                            if check17
                                && (kind == Some("color-controls")
                                    || e.get("colorControls").is_some_and(|c| !c.is_null()))
                            {
                                flags |= S17_COLOR_CTRL;
                            }
                        }
                    }
                }
            }
        }
        if !self.animations.is_empty() {
            for kf in self
                .animations
                .iter()
                .flat_map(|c| &c.tracks)
                .flat_map(|t| &t.keyframes)
            {
                if check38 {
                    if kf
                        .value
                        .strokes
                        .iter()
                        .any(|s| s.side_weights.is_some() || s.stroke_side.is_some())
                    {
                        flags |= S38_INDIV_STROKE;
                    }
                    if kf
                        .value
                        .fills
                        .iter()
                        .any(|p| p.color_interpolation.is_some())
                        || kf
                            .value
                            .strokes
                            .iter()
                            .any(|s| s.paint.color_interpolation.is_some())
                    {
                        flags |= S38_FADE_OR_GRAD;
                    }
                    if kf
                        .value
                        .fills
                        .iter()
                        .any(|p| p.kind == "mesh" || p.mesh.is_some())
                        || kf
                            .value
                            .strokes
                            .iter()
                            .any(|s| s.paint.kind == "mesh" || s.paint.mesh.is_some())
                    {
                        flags |= S38_MESH_OR_BRUSH;
                    }
                }
                if check42
                    && (kf.value.fills.iter().any(|p| p.spread_method.is_some())
                        || kf
                            .value
                            .strokes
                            .iter()
                            .any(|s| s.paint.spread_method.is_some()))
                {
                    flags |= S42_SPREAD;
                }
                if check19 || check18 || check17 {
                    for e in &kf.value.effects {
                        match e.kind.as_str() {
                            "zoom-blur" if check19 => flags |= S19_ZOOM_BLUR,
                            "gaussian-blur" | "motion-blur" if check18 => flags |= S18_SPATIAL_BLUR,
                            "color-controls" if check17 => flags |= S17_COLOR_CTRL,
                            _ => {}
                        }
                        if check17 && e.color_controls.is_some() {
                            flags |= S17_COLOR_CTRL;
                        }
                    }
                }
            }
        }
        if check20 && (flags & S20_PARA_VALIGN) == 0 {
            fn extended(a: &crate::prototype::Action) -> bool {
                a.transition_style.is_some()
                    || a.then_actions
                        .iter()
                        .flatten()
                        .chain(a.else_actions.iter().flatten())
                        .any(extended)
            }
            if self.prototype.as_ref().is_some_and(|p| {
                p.interactions.values().flatten().any(|e| {
                    e.actions
                        .iter()
                        .chain(e.end_actions.iter().flatten())
                        .any(extended)
                })
            }) {
                flags |= S20_PARA_VALIGN;
            }
        }

        if flags & S38_SHARED_CORNERS != 0 {
            return Err("Shared Sketch corners require schema 38".into());
        }
        if flags & S38_RANGE_AXES != 0 {
            return Err("Font variations in text ranges require document schema 38".into());
        }
        if flags & S38_CUT_CORNERS != 0 {
            return Err("Cut corner styles require document schema 38".into());
        }
        if flags & S38_INDIV_STROKE != 0 {
            return Err("Individual stroke weights require document schema 38".into());
        }
        if flags & S38_FADE_OR_GRAD != 0 {
            return Err("Sketch Fade and gradient interpolation require document schema 38".into());
        }
        if flags & S38_MESH_OR_BRUSH != 0 {
            return Err(
                "Mesh gradients and compound vector brushes require document schema 38".into(),
            );
        }
        if flags & S42_SPREAD != 0 {
            return Err("Gradient spread methods require document schema 42".into());
        }
        if flags & S43_BASELINE_OFFSET != 0 {
            return Err("Text baseline offsets require document schema 43".into());
        }
        if flags & S27_ITALIC != 0 {
            return Err("Italic text runs require schema 27".into());
        }
        if flags & S21_RUN_SPACING != 0 {
            return Err("Per-run letter spacing and line height require schema 21".into());
        }
        if flags & S33_LISTS != 0 {
            return Err("Text lists require schema 33".into());
        }
        if flags & S37_WRAP_TRUNC != 0 {
            return Err("Text wrap styles and ending truncation require schema 37".into());
        }
        if flags & S20_PARA_VALIGN != 0 {
            return Err("Paragraph and vertical text layout require schema 20".into());
        }
        if flags & S19_ZOOM_BLUR != 0 {
            return Err("Zoom blur requires schema 19".into());
        }
        if flags & S18_SPATIAL_BLUR != 0 {
            return Err("Spatial sigma filters require schema 18".into());
        }
        if flags & S17_COLOR_CTRL != 0 {
            return Err("Color controls require schema 17".into());
        }
        Ok(())
    }
    fn validate_schema_gates_tail(&self) -> Result<(), String> {
        if self.schema_version < 9 {
            let has_gradient = self.nodes.values().any(|n| {
                n.effects
                    .iter()
                    .any(|e| e.gradient_blur.is_some() || e.inactive_gradient_blur.is_some())
            }) || self
                .animations
                .iter()
                .flat_map(|c| &c.tracks)
                .flat_map(|t| &t.keyframes)
                .any(|k| {
                    k.value
                        .effects
                        .iter()
                        .any(|e| e.gradient_blur.is_some() || e.inactive_gradient_blur.is_some())
                })
                || self.nodes.values().any(|n| {
                    n.instance.as_ref().is_some_and(|i| {
                        i.overrides.values().any(|o| {
                            o.get("effects")
                                .and_then(|v| v.as_array())
                                .is_some_and(|es| {
                                    es.iter().any(|e| {
                                        ["gradientBlur", "inactiveGradientBlur"]
                                            .iter()
                                            .any(|key| e.get(*key).is_some_and(|g| !g.is_null()))
                                    })
                                })
                        })
                    })
                })
                || self.design_system.as_ref().is_some_and(|d| {
                    d.styles.values().any(|s| {
                        s.kind == "effect"
                            && s.value.as_array().is_some_and(|es| {
                                es.iter().any(|e| {
                                    ["gradientBlur", "inactiveGradientBlur"]
                                        .iter()
                                        .any(|key| e.get(*key).is_some_and(|g| !g.is_null()))
                                })
                            })
                    })
                });
            if has_gradient {
                return Err("Gradient blur requires schema 9".into());
            }
        }

        if self.schema_version < 8
            && self.nodes.values().any(|n| {
                !n.export_settings.is_empty()
                    || n.instance.as_ref().is_some_and(|i| {
                        i.overrides.values().any(|o| {
                            o.get("exportSettings")
                                .and_then(|v| v.as_array())
                                .is_some_and(|v| !v.is_empty())
                        })
                    })
            })
        {
            return Err("Layer exports require schema 8".into());
        }
        if self.schema_version < 8 && crate::stroke::has_markers(self) {
            return Err("Stroke markers require schema 8".into());
        }
        if self.schema_version < 5
            && self.design_system.as_ref().is_some_and(|d| {
                d.styles.values().any(|s| {
                    s.kind == "effect"
                        && s.value.as_array().is_some_and(|effects| {
                            effects.iter().any(|e| {
                                e.get("glass").is_some_and(|v| !v.is_null())
                                    || e.get("texture").is_some_and(|v| !v.is_null())
                            })
                        })
                })
            })
        {
            return Err("Material styles require schema 5".into());
        }
        if self.schema_version < 4 && (self.design_system.is_some() || self.prototype.is_some()) {
            return Err("Design systems and prototypes require schema 4".into());
        }
        Ok(())
    }
    fn validate_edit_scope(
        &self,
        changed: Option<&std::collections::BTreeSet<String>>,
    ) -> Result<(), String> {
        self.validate_schema_gates_head()?;
        if let Some(compatibility) = &self.fd_compatibility {
            compatibility.validate()?;
        }
        crate::reviews::validate(self)?;
        crate::connectors::validate(self)?;
        self.validate_schema_gates_tail()?;
        for page in &self.pages {
            validate_guides(&page.guides, self.schema_version)?;
        }
        if self.pages.iter().map(|p| p.guides.len()).sum::<usize>()
            + self.nodes.values().map(|n| n.guides.len()).sum::<usize>()
            > 20000
        {
            return Err("Ruler guide limit exceeded".into());
        }
        if self.schema_version > crate::shader::SHADER_CODE_LAYER_SCHEMA {
            return Err("Document schema version is newer than this application supports".into());
        }
        if self.schema_version < 1
            || self.name.trim().is_empty()
            || self.name.encode_utf16().count() > 200
            || self.fonts.len() > crate::capacity::document_font_count_limit()
        {
            return Err("Document limits exceeded".into());
        }
        crate::capacity::check_document_counts(self.nodes.len(), self.pages.len())?;
        if let Some(settings) = self.color_management {
            if self.schema_version < 3 {
                return Err("Color management requires schema 3".into());
            }
            settings.validate()?;
            if self.raster_profile == Some(crate::fidelity::RasterProfile::Analytic) {
                return Err("Managed documents require fine coverage".into());
            }
        }
        let mut page_ids = HashSet::with_capacity(self.pages.len());
        for page in &self.pages {
            if page.id.is_empty() || !page_ids.insert(page.id.as_str()) {
                return Err("Invalid or duplicate page id".into());
            }
            crate::color::pixel(self.color_management, &page.background, 1.)?;
        }
        if let Some(ids) = changed {
            self.validate_nodes(
                ids.iter()
                    .filter_map(|id| self.nodes.get(id).map(|node| (id, node))),
            )?;
        } else {
            self.validate_nodes(self.nodes.iter())?;
        }
        fn visit<'a>(
            d: &'a Document,
            id: &'a str,
            depth: usize,
            seen: &mut HashSet<&'a str>,
        ) -> Result<(), String> {
            if depth > 64 || !seen.insert(id) {
                return Err("Cyclic or repeated node".into());
            }
            let n = d.nodes.get(id).ok_or("Missing node")?;
            for c in &n.children {
                visit(d, c, depth + 1, seen)?;
            }
            Ok(())
        }
        let mut seen = HashSet::with_capacity(self.nodes.len());
        for p in &self.pages {
            for id in &p.children {
                visit(self, id, 0, &mut seen)?;
            }
        }
        if seen.len() != self.nodes.len() {
            return Err("Unreachable node".into());
        }
        if crate::spatial::has_spatial(self) {
            crate::spatial::validate_projections(self)?;
        }
        crate::repeat::validate_document(self)?;
        crate::components::validate(self)?;
        crate::animation::validate(self)?;
        crate::design_system::validate(self)?;
        crate::prototype::validate(self)?;
        Ok(())
    }
}

impl Effect {
    pub(super) fn validate_material_fields(&self) -> Result<(), String> {
        if self.kind == "glass"
            && (!self.radius.is_finite()
                || !(0. ..=1000.).contains(&self.radius)
                || !self.amount.is_finite()
                || !(0. ..=1000.).contains(&self.amount)
                || !self.opacity.is_finite()
                || !(0. ..=1.).contains(&self.opacity))
        {
            return Err("Invalid glass parameters".into());
        }
        if let Some(g) = &self.glass
            && (self.kind != "glass"
                || self.texture.is_some()
                || g.bevel_size
                    .is_some_and(|b| !b.is_finite() || !(0.001..=1000.).contains(&b))
                || !g.depth.is_finite()
                || !(0. ..=1000.).contains(&g.depth)
                || g.splay.is_some_and(|v| !(0. ..=1.).contains(&v))
                || g.material
                    .as_deref()
                    .is_some_and(|m| !matches!(m, "clear" | "tinted" | "custom"))
                || g.tint_color.as_deref().is_some_and(|tint| {
                    crate::color::parse(tint, crate::color::ColorSpace::Srgb).is_err()
                })
                || !g.light_angle.is_finite()
                || g.light_angle.abs() > 1e7
                || [g.refraction, g.dispersion, g.light_intensity]
                    .iter()
                    .any(|v| !v.is_finite() || !(0. ..=1.).contains(v)))
        {
            return Err("Invalid glass parameters".into());
        }
        if let Some(t) = &self.texture
            && (self.kind != "texture"
                || self.glass.is_some()
                || self.noise.is_some()
                || t.noise_size
                    .iter()
                    .any(|v| !v.is_finite() || !(0.001..=10000.).contains(v))
                || t.noise
                    .as_deref()
                    .is_some_and(|n| !matches!(n, "figma" | "gabor" | "perlin")))
        {
            return Err("Invalid texture parameters".into());
        }
        if (self.kind == "shader") != self.shader.is_some()
            || self
                .shader
                .as_deref()
                .is_some_and(|s| s.validate().is_err())
            || (self.kind == "shader"
                && (self.glass.is_some()
                    || self.texture.is_some()
                    || self.noise.is_some()
                    || self.gradient_blur.is_some()))
        {
            return Err("Invalid shader effect parameters".into());
        }
        Ok(())
    }
}
