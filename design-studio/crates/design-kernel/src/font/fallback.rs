//! Ordered fallback resolution for clusters the primary face cannot cover.
use super::{
    Fonts, ParsedFontFace, PlatformFamily, PlatformScriptPreference, TextStyle,
    cluster_platform_script_preference, is_cjk_han_platform_family,
};
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;

impl Fonts {
    /// Probe one unresolved-cluster candidate through the per-shape coverage
    /// cache while keeping the same 64-entry clear rule as the primary fast path.
    fn probe_fallback_candidate<'a>(
        &self,
        coverage_faces: &mut FxHashMap<(&'a str, u32), Option<Arc<ParsedFontFace>>>,
        id: &'a str,
        weight: f32,
        cluster: &str,
    ) -> bool {
        let key = (id, weight.to_bits());
        if coverage_faces.len() >= 64 && !coverage_faces.contains_key(&key) {
            coverage_faces.clear();
        }
        let Some(face) = coverage_faces
            .entry(key)
            .or_insert_with(|| self.face(id, weight).ok())
            .as_ref()
        else {
            return false;
        };
        cluster
            .chars()
            .all(|c| Self::face_covers_char(face.borrow_face(), c))
    }
    /// Try a platform family in its historical chain order: the face nearest
    /// the requested weight first (the earlier face wins ties), then the rest
    /// in stored order. Only platform faces consult `seen`, matching the old
    /// `chain.contains` de-duplication. Stop at the first covering face.
    fn probe_platform_family<'a>(
        &self,
        family: &'a PlatformFamily,
        weight: f32,
        cluster: &str,
        coverage_faces: &mut FxHashMap<(&'a str, u32), Option<Arc<ParsedFontFace>>>,
        seen: &mut FxHashSet<&'a str>,
    ) -> Option<&'a str> {
        if family.faces.is_empty() {
            return None;
        }
        let mut nearest = 0usize;
        let mut nearest_distance = f32::INFINITY;
        for (index, (member_weight, _)) in family.faces.iter().enumerate() {
            let distance = (*member_weight as f32 - weight).abs();
            if distance < nearest_distance {
                nearest_distance = distance;
                nearest = index;
            }
        }
        let order = std::iter::once(nearest)
            .chain((0..family.faces.len()).filter(|&index| index != nearest));
        for index in order {
            let id = family.faces[index].1.as_str();
            if seen.insert(id) && self.probe_fallback_candidate(coverage_faces, id, weight, cluster)
            {
                return Some(id);
            }
        }
        None
    }
    /// Resolve an uncovered cluster in the exact order of the former chain:
    /// [admitted Sketch UI face,] primary, document fallbacks (in order,
    /// duplicates kept), script-preferred platform families, all platform
    /// families in host order, then the embedded default. Each platform family
    /// offers its nearest-weight face first (ties keep the earlier face), then
    /// the remaining faces in stored order. Platform faces are de-duplicated
    /// against every earlier candidate like the old `chain.contains` check;
    /// document fallbacks are always probed. Return the first covering face.
    pub(super) fn resolve_fallback_faces<'a>(
        &'a self,
        coverage_faces: &mut FxHashMap<(&'a str, u32), Option<Arc<ParsedFontFace>>>,
        preferred_ui: Option<&'a str>,
        font_id: &'a str,
        weight: f32,
        cluster: &str,
        style: &'a TextStyle,
        platform_seen: &mut FxHashSet<&'a str>,
    ) -> Option<&'a str> {
        let mut default_seen = preferred_ui == Some("default")
            || font_id == "default"
            || style.fallbacks.iter().any(|id| id == "default");
        if let Some(id) = preferred_ui
            && self.probe_fallback_candidate(coverage_faces, id, weight, cluster)
        {
            return Some(id);
        }
        if self.probe_fallback_candidate(coverage_faces, font_id, weight, cluster) {
            return Some(font_id);
        }
        for id in style.fallbacks.iter().map(String::as_str) {
            if self.probe_fallback_candidate(coverage_faces, id, weight, cluster) {
                return Some(id);
            }
        }
        // Host-resolved platform faces serve uncovered glyphs on the native and
        // WASM lanes alike; the embedded default stays last. Each family offers
        // the face nearest the requested weight first, then its remaining faces,
        // so a real Bold face serves bold runs instead of smearing Regular.
        if self.local_source_fonts {
            platform_seen.clear();
            if let Some(id) = preferred_ui {
                platform_seen.insert(id);
            }
            platform_seen.insert(font_id);
            platform_seen.extend(style.fallbacks.iter().map(String::as_str));
            match cluster_platform_script_preference(cluster) {
                PlatformScriptPreference::Ordered(keys) => {
                    for &pref in keys {
                        if let Some(family) =
                            self.local.platform_families.iter().find(|f| f.key == pref)
                            && let Some(id) = self.probe_platform_family(
                                family,
                                weight,
                                cluster,
                                coverage_faces,
                                platform_seen,
                            )
                        {
                            return Some(id);
                        }
                    }
                }
                PlatformScriptPreference::CjkHan => {
                    for family in &self.local.platform_families {
                        if is_cjk_han_platform_family(&family.key)
                            && let Some(id) = self.probe_platform_family(
                                family,
                                weight,
                                cluster,
                                coverage_faces,
                                platform_seen,
                            )
                        {
                            return Some(id);
                        }
                    }
                }
                PlatformScriptPreference::None => {}
            }
            for family in &self.local.platform_families {
                if let Some(id) = self.probe_platform_family(
                    family,
                    weight,
                    cluster,
                    coverage_faces,
                    platform_seen,
                ) {
                    return Some(id);
                }
            }
            default_seen |= platform_seen.contains("default");
        }
        // A bundled outline emoji face fills genuine emoji clusters when no
        // host platform face covered them, before the default CJK/degraded face.
        if super::builtin_fallback::cluster_requests_emoji_fallback(cluster)
            && self.probe_fallback_candidate(
                coverage_faces,
                super::builtin_fallback::BUILTIN_EMOJI_ID,
                weight,
                cluster,
            )
        {
            return Some(super::builtin_fallback::BUILTIN_EMOJI_ID);
        }
        // A resource that vanished from the document degrades to the next
        // candidate; a genuinely unusable primary is reported by the shaping call.
        if !self.data.is_empty()
            && !default_seen
            && self.probe_fallback_candidate(coverage_faces, "default", weight, cluster)
        {
            return Some("default");
        }
        None
    }
}
