//! Exact compiled subtrees at a non-overlapping document frontier. Addresses
//! are rebound to the current packet using the original immutable programs.
use super::*;
use rustc_hash::FxHashMap;
use std::collections::HashSet;
struct Fragment {
    nodes: Vec<GpuNode>,
    programs: Vec<Arc<CachedProgram>>,
    slots: Vec<usize>,
    bounds: Rect,
    bytes: usize,
}
/// Typed fragment-cache policy key matching every render/compile flag that
/// influences cached GPU node fragments. Compared via borrowed
/// `FragmentPolicyRef` on hits so steady-state frames avoid both JSON
/// serialization and `String` allocation.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct FragmentPolicy {
    animation: Option<(String, u64)>,
    page_id: String,
    width: u32,
    height: u32,
    view: [u64; 3],
    transparent: bool,
    grid: bool,
    pixel_preview: Option<u8>,
    raster_profile: crate::fidelity::RasterProfile,
    interactive_effects: bool,
    checkerboard: bool,
    viewport: (i32, i32, u32, u32),
    extent: (i32, i32, u32, u32),
    emission_guard: (i32, i32, u32, u32),
    regional_foreground: bool,
    backdrop_chain: bool,
    gaussian_regions: bool,
    gaussian_reduction: u32,
    source_filter_fields: bool,
    analytic_foreground_tile: bool,
    uniform_shadow_tiles: bool,
}

pub(super) struct FragmentPolicyRef<'a> {
    animation: Option<(&'a str, u64)>,
    page_id: &'a str,
    width: u32,
    height: u32,
    view: [u64; 3],
    transparent: bool,
    grid: bool,
    pixel_preview: Option<u8>,
    raster_profile: crate::fidelity::RasterProfile,
    interactive_effects: bool,
    checkerboard: bool,
    viewport: (i32, i32, u32, u32),
    extent: (i32, i32, u32, u32),
    emission_guard: (i32, i32, u32, u32),
    regional_foreground: bool,
    backdrop_chain: bool,
    gaussian_regions: bool,
    gaussian_reduction: u32,
    source_filter_fields: bool,
    analytic_foreground_tile: bool,
    uniform_shadow_tiles: bool,
}

pub(super) struct FragmentRegion {
    pub(super) viewport: Rect,
    pub(super) extent: Rect,
    pub(super) emission_guard: (i32, i32, u32, u32),
    pub(super) regional_foreground: bool,
    pub(super) backdrop_chain: bool,
    pub(super) gaussian_regions: bool,
    pub(super) gaussian_reduction: u32,
    pub(super) source_filter_fields: bool,
    pub(super) analytic_foreground_tile: bool,
    pub(super) uniform_shadow_tiles: bool,
}

impl<'a> FragmentPolicyRef<'a> {
    pub(super) fn new(options: &'a RenderOptions, region: FragmentRegion) -> Self {
        let FragmentRegion {
            viewport,
            extent,
            emission_guard,
            regional_foreground,
            backdrop_chain,
            gaussian_regions,
            gaussian_reduction,
            source_filter_fields,
            analytic_foreground_tile,
            uniform_shadow_tiles,
        } = region;
        // Exhaustive destructure guarantees any future `RenderOptions` field
        // cannot silently bypass the fragment policy cache key.
        let RenderOptions {
            animation,
            page_id,
            width,
            height,
            view: crate::renderer::View { x, y, zoom },
            transparent,
            grid,
            pixel_preview,
            raster_profile,
            interactive_effects,
            checkerboard,
        } = options;
        Self {
            animation: animation
                .as_ref()
                .map(|sample| (sample.clip_id.as_str(), sample.time_ms.to_bits())),
            page_id: page_id.as_str(),
            width: *width,
            height: *height,
            view: [x.to_bits(), y.to_bits(), zoom.to_bits()],
            transparent: *transparent,
            grid: *grid,
            pixel_preview: *pixel_preview,
            raster_profile: *raster_profile,
            interactive_effects: *interactive_effects,
            checkerboard: *checkerboard,
            viewport: (viewport.x, viewport.y, viewport.w, viewport.h),
            extent: (extent.x, extent.y, extent.w, extent.h),
            emission_guard,
            regional_foreground,
            backdrop_chain,
            gaussian_regions,
            gaussian_reduction,
            source_filter_fields,
            analytic_foreground_tile,
            uniform_shadow_tiles,
        }
    }

    fn into_owned(self) -> FragmentPolicy {
        FragmentPolicy {
            animation: self
                .animation
                .map(|(clip_id, time_bits)| (clip_id.to_owned(), time_bits)),
            page_id: self.page_id.to_owned(),
            width: self.width,
            height: self.height,
            view: self.view,
            transparent: self.transparent,
            grid: self.grid,
            pixel_preview: self.pixel_preview,
            raster_profile: self.raster_profile,
            interactive_effects: self.interactive_effects,
            checkerboard: self.checkerboard,
            viewport: self.viewport,
            extent: self.extent,
            emission_guard: self.emission_guard,
            regional_foreground: self.regional_foreground,
            backdrop_chain: self.backdrop_chain,
            gaussian_regions: self.gaussian_regions,
            gaussian_reduction: self.gaussian_reduction,
            source_filter_fields: self.source_filter_fields,
            analytic_foreground_tile: self.analytic_foreground_tile,
            uniform_shadow_tiles: self.uniform_shadow_tiles,
        }
    }
}

impl FragmentPolicy {
    fn matches(&self, other: &FragmentPolicyRef<'_>) -> bool {
        self.width == other.width
            && self.height == other.height
            && self.view == other.view
            && self.viewport == other.viewport
            && self.extent == other.extent
            && self.emission_guard == other.emission_guard
            && self.transparent == other.transparent
            && self.grid == other.grid
            && self.pixel_preview == other.pixel_preview
            && self.raster_profile == other.raster_profile
            && self.interactive_effects == other.interactive_effects
            && self.checkerboard == other.checkerboard
            && self.regional_foreground == other.regional_foreground
            && self.backdrop_chain == other.backdrop_chain
            && self.gaussian_regions == other.gaussian_regions
            && self.gaussian_reduction == other.gaussian_reduction
            && self.source_filter_fields == other.source_filter_fields
            && self.analytic_foreground_tile == other.analytic_foreground_tile
            && self.uniform_shadow_tiles == other.uniform_shadow_tiles
            && self.page_id == other.page_id
            && self
                .animation
                .as_ref()
                .map(|(clip_id, time_bits)| (clip_id.as_str(), *time_bits))
                == other.animation
    }
}

#[derive(Default)]
pub(super) struct FragmentCache {
    entries: FxHashMap<String, Arc<Fragment>>,
    policy: Option<FragmentPolicy>,
    active_bytes: usize,
    tiles: std::collections::VecDeque<(FragmentPolicy, FxHashMap<String, Arc<Fragment>>, usize)>,
    retain_tiles: bool,
    pub(super) bytes: usize,
    pub(super) hits: u64,
    pub(super) builds: u64,
}
impl FragmentCache {
    pub(super) fn select(
        &mut self,
        policy: FragmentPolicyRef<'_>,
        enabled: bool,
        retain_tiles: bool,
    ) {
        if enabled
            && self.retain_tiles == retain_tiles
            && self.policy.as_ref().is_some_and(|cur| cur.matches(&policy))
        {
            return;
        }
        if self.retain_tiles && !self.entries.is_empty() {
            if let Some(previous) = self.policy.take() {
                let entries = std::mem::take(&mut self.entries);
                let bytes = std::mem::take(&mut self.active_bytes);
                self.tiles.push_back((previous, entries, bytes));
            } else {
                self.entries.clear();
                self.bytes -= std::mem::take(&mut self.active_bytes);
            }
        } else {
            self.entries.clear();
            self.bytes -= std::mem::take(&mut self.active_bytes);
        }
        // Background prefetch may use the original single-window policy
        // between visible tiles. It cannot consume another window's bytes.
        let mut restored_policy = None;
        if enabled
            && retain_tiles
            && let Some(index) = self
                .tiles
                .iter()
                .position(|(key, _, _)| key.matches(&policy))
        {
            let (key, entries, bytes) = self.tiles.remove(index).expect("retained tile index");
            self.entries = entries;
            self.active_bytes = bytes;
            restored_policy = Some(key);
        }
        while self.tiles.len() > 15 {
            if let Some((_, _, bytes)) = self.tiles.pop_front() {
                self.bytes -= bytes;
            }
        }
        self.retain_tiles = retain_tiles && enabled;
        self.policy = Some(restored_policy.unwrap_or_else(|| policy.into_owned()));
    }
    fn allowance(&self) -> usize {
        let limit = ProgramCache::LIMIT / if self.retain_tiles { 16 } else { 4 };
        limit.saturating_sub(self.active_bytes)
    }
    fn retain(&mut self, id: &str, fragment: Fragment) {
        let bytes = fragment.bytes;
        while self.bytes + bytes > ProgramCache::LIMIT / 4 {
            let Some((_, _, evicted)) = self.tiles.pop_front() else {
                return;
            };
            self.bytes -= evicted;
        }
        self.active_bytes += bytes;
        self.bytes += bytes;
        self.builds += 1;
        self.entries.insert(id.into(), Arc::new(fragment));
    }
    pub(super) fn invalidate_tree(
        &mut self,
        doc: &Document,
        ids: impl Iterator<Item = String>,
        parents: &impl crate::render_index::ParentLookup,
    ) {
        let mut dirty = HashSet::new();
        let mut stack = ids.collect::<Vec<_>>();
        for id in &stack {
            parents.for_each_ancestor(id, |id| {
                dirty.insert(id.to_owned());
            });
        }
        while let Some(id) = stack.pop() {
            if let Some(node) = doc.nodes.get(&id) {
                stack.extend(node.render_children().iter().cloned());
            }
            dirty.insert(id);
        }
        self.invalidate(&dirty);
    }
    /// Invalidate only the specified container(s) and their ancestors, retaining
    /// all descendant fragments when only sibling draw order changed.
    pub(super) fn invalidate_ancestors(
        &mut self,
        ids: impl Iterator<Item = String>,
        parents: &impl crate::render_index::ParentLookup,
    ) {
        let mut dirty = HashSet::new();
        for id in ids {
            parents.for_each_ancestor(&id, |anc| {
                dirty.insert(anc.to_owned());
            });
            dirty.insert(id);
        }
        self.invalidate(&dirty);
    }
    pub(super) fn invalidate(&mut self, dirty: &HashSet<String>) {
        for id in dirty {
            if let Some(old) = self.entries.remove(id) {
                self.active_bytes -= old.bytes;
                self.bytes -= old.bytes;
            }
            for (_, entries, bytes) in &mut self.tiles {
                if let Some(old) = entries.remove(id) {
                    *bytes -= old.bytes;
                    self.bytes -= old.bytes;
                }
            }
        }
    }
}
/// JSON spends at least the UTF-8 size of each image string. Reject a
/// fragment that already exceeds its allowance before walking a large inline
/// bitmap through the exact serialized-size counter on every pose.
fn image_payload_fits(nodes: &[&GpuNode], byte_allowance: usize) -> bool {
    let mut remaining = byte_allowance / 8;
    let paints = nodes.iter().flat_map(|node| {
        node.fills
            .iter()
            .map(|fill| &fill.paint)
            .chain(node.strokes.iter().map(|stroke| &stroke.paint.paint))
            .chain(node.texture_replay.iter().map(|replay| &replay.paint))
    });
    for image in paints.filter_map(|paint| paint.image.as_ref()) {
        let Some(next) = remaining.checked_sub(image.len()) else {
            return false;
        };
        remaining = next;
    }
    true
}
impl Compiler<'_> {
    fn fragment_recipe(&self, nodes: &[&GpuNode]) -> Option<(Vec<Arc<CachedProgram>>, Vec<usize>)> {
        let mut by_address = FxHashMap::default();
        let mut programs = Vec::new();
        let mut slots = Vec::new();
        for area in nodes
            .iter()
            .flat_map(|node| {
                std::iter::once(&node.fill)
                    .chain(node.strokes.iter().map(|s| &s.path))
                    .chain(
                        node.source_filter_field
                            .iter()
                            .flat_map(|field| field.channels().map(|m| &m.path)),
                    )
            })
            .filter_map(|path| path.area.as_ref())
        {
            use std::collections::hash_map::Entry;
            let slot = match by_address.entry(area.first) {
                Entry::Occupied(previous) => *previous.get(),
                Entry::Vacant(entry) => {
                    let index = self
                        .fragment_programs
                        .binary_search_by_key(&area.first, |entry| entry.0)
                        .ok()?;
                    let slot = programs.len();
                    programs.push(self.fragment_programs[index].1.clone());
                    entry.insert(slot);
                    slot
                }
            };
            slots.push(slot);
        }
        Some((programs, slots))
    }

    pub(super) fn node(
        &mut self,
        id: &str,
        parent: Transform,
        requested: Option<Rect>,
    ) -> Result<Rect, String> {
        self.node_with_outline(id, parent, requested, false)
    }
    pub(super) fn node_with_outline(
        &mut self,
        id: &str,
        parent: Transform,
        requested: Option<Rect>,
        inherited_outline: bool,
    ) -> Result<Rect, String> {
        crate::render_cancellation::checkpoint()?;
        let n = &self.doc.nodes[id];
        // An ancestor can change the optical meaning without changing a child's
        // authored paint. Do not reuse standalone subtree color fragments here.
        if inherited_outline || n.mask && n.mask_type.as_deref() == Some("outline") {
            return self.compile_node(id, parent, requested, true);
        }
        if let Some(fragment) = self.fragments.entries.get(id).cloned() {
            // Relocate each handle once, in the painter's original order of
            // first use. Path slots refer to these per-frame addresses.
            let mut rebindings = std::mem::take(&mut self.fragment_rebindings);
            rebindings.clear();
            for program in &fragment.programs {
                crate::render_cancellation::checkpoint()?;
                rebindings.push(self.install_program(program.clone())?);
            }
            let mut slots = fragment.slots.iter().copied();
            for old in &fragment.nodes {
                crate::render_cancellation::checkpoint()?;
                let mut node = old.clone();
                for path in std::iter::once(&mut node.fill)
                    .chain(node.strokes.iter_mut().map(|s| &mut s.path))
                    .chain(
                        node.source_filter_field
                            .iter_mut()
                            .flat_map(|f| f.channels_mut().map(|m| &mut m.path)),
                    )
                {
                    if let Some(area) = &mut path.area {
                        *area = rebindings[slots.next().expect("retained path slot")].clone();
                    }
                }
                self.compiled_order.push(node.id.clone());
                self.nodes.insert(node.id.clone(), node);
            }
            debug_assert!(slots.next().is_none());
            self.fragment_rebindings = rebindings;
            self.fragments.hits += 1;
            return Ok(fragment.bounds);
        }
        let begin = self.compiled_order.len();
        let bounds = self.compile_node(id, parent, requested, false)?;
        if self.fragment_targets.contains(id) {
            let nodes = self.compiled_order[begin..]
                .iter()
                .map(|id| &self.nodes[id])
                .collect::<Vec<_>>();
            let allowance = self.fragments.allowance();
            let metadata = id.len().saturating_add(512);
            // The ordinary packet can carry separate shadow-spread programs
            // that are not part of a fragment's relocation recipe.
            let self_contained = !self.fragments.retain_tiles
                || nodes.iter().all(|node| {
                    node.rotated_backdrop_bounds.is_none()
                        && !node.effects.iter().any(|effect| {
                            effect.visible
                                && effect.spread != 0.
                                && matches!(effect.kind.as_str(), "shadow" | "inner-shadow")
                        })
                });
            if self_contained
                && allowance > metadata
                && image_payload_fits(&nodes, allowance - metadata)
                && let Some((programs, slots)) = self.fragment_recipe(&nodes)
            {
                let bytes = crate::editing::serialized_size(&nodes)
                    .map_err(|e| e.to_string())?
                    .saturating_mul(8)
                    .saturating_add(
                        programs
                            .iter()
                            .map(|p| p.data.len() * 4 + 512)
                            .sum::<usize>(),
                    )
                    .saturating_add(
                        slots
                            .capacity()
                            .saturating_mul(std::mem::size_of::<usize>()),
                    )
                    .saturating_add(metadata);
                // Shared with the pre-existing program budget, not a new allowance.
                if bytes <= allowance {
                    self.fragments.retain(
                        id,
                        Fragment {
                            nodes: nodes.into_iter().cloned().collect(),
                            programs,
                            slots,
                            bounds,
                            bytes,
                        },
                    );
                }
            }
        }
        self.programs.reserve(self.fragments.bytes);
        Ok(bounds)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn flat_leaf_pose_prepares_only_dirty_roots_and_keeps_the_packet_exact() {
        let mut roots = Vec::new();
        let mut nodes = serde_json::Map::new();
        for i in 0..64 {
            let id = format!("leaf-{i}");
            roots.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({"id":id, "kind":"rectangle", "width":6, "height":6,
                "transform":[1,0,0,1,i*8,0], "fills":[{"kind":"solid","color":"#4455cc"}]}),
            );
        }
        let mut authored = json!({"schemaVersion":1,"id":"d","name":"d","nodes":nodes,
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":roots}]});
        let options = json!({"pageId":"p","width":256,"height":160,
            "view":{"x":0.125,"y":0.375,"zoom":1.25},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":256,"h":160}})
        .to_string();
        let mut engine = Engine::new();
        engine.load_document(&authored.to_string()).unwrap();
        engine.compile_gpu_request(&options).unwrap();
        assert_eq!(engine.gpu_compile_cache_stats()["prepareRootVisits"], 64);
        let transforms = [
            ("leaf-0".to_owned(), Transform([1., 0., 0., 1., 2.25, 3.])),
            ("leaf-1".to_owned(), Transform([1., 0., 0., 1., 11., 3.])),
        ]
        .into_iter()
        .collect();
        assert!(engine.apply_interaction_transforms(&transforms).unwrap());
        let packet = engine
            .compile_gpu_request(&options)
            .unwrap()
            .into_packet()
            .unwrap();
        assert_eq!(engine.gpu_compile_cache_stats()["prepareRootVisits"], 2);
        for (id, transform) in transforms {
            authored["nodes"][id]["transform"] = json!(transform.0);
        }
        let mut oracle = Engine::new();
        oracle.load_document(&authored.to_string()).unwrap();
        assert_eq!(
            packet,
            oracle
                .compile_gpu_request(&options)
                .unwrap()
                .into_packet()
                .unwrap()
        );
    }
    #[test]
    fn inline_images_can_refuse_fragment_retention_before_exact_size_counting() {
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(4, 4, image::Rgba([19, 44, 67, 255]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let source = format!(
            "data:image/png;base64,{}",
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, png.into_inner())
        );
        let document = json!({"schemaVersion":1,"id":"d","name":"d","pages":[{"id":"p","name":"p","children":["image"],"background":"#ffffff"}],
          "nodes":{"image":{"id":"image","kind":"rectangle","width":24,"height":20,
            "fills":[{"kind":"image","color":"#000000","image":source}]}}});
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let scene = engine
            .compile_gpu_request(
                &json!({"pageId":"p","width":64,"height":64,"view":{"zoom":1,"x":0,"y":0}})
                    .to_string(),
            )
            .unwrap();
        let image = &scene.nodes["image"];
        let bytes = 8 * image.fills[0].paint.image.as_ref().unwrap().len();
        assert!(image_payload_fits(&[image], bytes));
        assert!(!image_payload_fits(&[image], bytes - 1));
        assert!(!image_payload_fits(&[image, image], bytes));
    }
    #[test]
    fn changed_nested_child_rebuilds_its_fragment_and_reuses_the_other_exactly() {
        let mut engine = Engine::new();
        let mut document = json!({"schemaVersion":1,"id":"d","name":"d","pages":[{"id":"p","name":"p","children":["root"],"background":"#ffffff"}],
            "nodes":{"root":{"id":"root","kind":"group","width":200,"height":100,"children":["a","b"]},
            "a":{"id":"a","kind":"ellipse","width":40,"height":30,"fills":[{"kind":"solid","color":"#ff0000"}]},
            "b":{"id":"b","kind":"rectangle","width":40,"height":30,"transform":[1,0,0,1,80,0],"fills":[{"kind":"linear","color":"#000000","stops":[{"offset":0,"color":"#000000"},{"offset":1,"color":"#ffffff"}]}]}}});
        engine.load_document(&document.to_string()).unwrap();
        let options=json!({"pageId":"p","width":200,"height":100,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"figmaSubpixel"}).to_string();
        engine.compile_gpu_request(&options).unwrap();
        for x in [1., 2., 3., 4.] {
            assert!(
                engine
                    .apply_interaction_transforms(&BTreeMap::from([(
                        "a".into(),
                        Transform([1., 0., 0., 1., x, 0.])
                    )]))
                    .unwrap()
            );
            document["nodes"]["a"]["transform"] = json!([1, 0, 0, 1, x, 0]);
            let actual = engine.compile_gpu_request(&options).unwrap();
            let mut fresh = Engine::new();
            fresh.load_document(&document.to_string()).unwrap();
            let expected = fresh.compile_gpu_request(&options).unwrap();
            assert_eq!(
                serde_json::to_value(actual).unwrap(),
                serde_json::to_value(expected).unwrap()
            );
        }
        assert!(engine.camera_prepare.as_ref().unwrap().fragments.hits >= 3);
        let hits = engine.camera_prepare.as_ref().unwrap().fragments.hits;
        document["nodes"]["a"]["fills"][0]["color"] = json!("#00ff00");
        let patch = serde_json::from_value(
            json!({"nodes":{"a":document["nodes"]["a"].clone()},"fields":{}}),
        )
        .unwrap();
        engine.apply_document_patch(&patch).unwrap();
        let actual = engine.compile_gpu_request(&options).unwrap();
        let mut fresh = Engine::new();
        fresh.load_document(&document.to_string()).unwrap();
        assert_eq!(
            serde_json::to_value(actual).unwrap(),
            serde_json::to_value(fresh.compile_gpu_request(&options).unwrap()).unwrap()
        );
        assert!(engine.camera_prepare.as_ref().unwrap().fragments.hits > hits);
        let cache = engine.camera_prepare.as_ref().unwrap();
        assert!(cache.programs.bytes + cache.fragments.bytes <= ProgramCache::LIMIT);
    }

    #[test]
    fn stable_native_tile_fragments_survive_other_crops_and_a_leaf_translation() {
        let mut doc = json!({"schemaVersion":1,"id":"d","name":"d",
            "pages":[{"id":"p","name":"p","children":["root"],"background":"#ffffff"}],
            "nodes":{"root":{"id":"root","kind":"frame","width":520,"height":100,"clip":true,
                "children":["a","b","c"]},
            "a":{"id":"a","kind":"ellipse","width":48,"height":40,
                "transform":[1,0,0,1,150,18],"fills":[{"kind":"solid","color":"#ff0000"}]},
            "b":{"id":"b","kind":"rectangle","width":80,"height":40,
                "fills":[{"kind":"solid","color":"#0000ff"}]},
            "c":{"id":"c","kind":"rectangle","width":80,"height":40,
                "transform":[1,0,0,1,384,12],"fills":[{"kind":"solid","color":"#22ff22"}]}}});
        let options = |x, retain| {
            json!({"pageId":"p","width":256,"height":96,
            "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic","interactiveEffects":false,
            "gpuViewport":{"x":x,"y":0,"w":256,"h":96},"prepareViewport":{"x":0,"y":0,"w":520,"h":96},
            "gpuRetainTileFragments":retain}).to_string()
        };
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        for x in [0, 256] {
            engine.compile_gpu_request(&options(x, true)).unwrap();
        }
        engine.compile_gpu_request(&options(10, false)).unwrap();
        let t = Transform([1., 0., 0., 1., 266.25, 16.]);
        assert!(
            engine
                .apply_interaction_transforms(&BTreeMap::from([("a".into(), t)]))
                .unwrap()
        );
        doc["nodes"]["a"]["transform"] = json!(t.0);
        let mut oracle = Engine::new();
        oracle.load_document(&doc.to_string()).unwrap();
        for x in [0, 256] {
            assert_eq!(
                engine
                    .compile_gpu_request(&options(x, true))
                    .unwrap()
                    .into_packet()
                    .unwrap(),
                oracle
                    .compile_gpu_request(&options(x, false))
                    .unwrap()
                    .into_packet()
                    .unwrap()
            );
        }
        let active = engine.camera_prepare.as_ref().unwrap();
        assert!(active.fragments.hits >= 2);
        assert!(active.fragments.bytes + active.programs.bytes <= ProgramCache::LIMIT);
    }
}
