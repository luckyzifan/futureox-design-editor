use super::*;
#[cfg(not(target_arch = "wasm32"))]
use std::collections::HashMap;
fn max_host_fonts() -> usize { crate::capacity::host_font_count_limit() }
fn max_host_font_bytes() -> usize { crate::capacity::host_font_bytes_limit() }
fn max_host_font_total_bytes() -> usize { crate::capacity::host_font_total_bytes_limit() }
fn max_platform_fonts() -> usize { crate::capacity::platform_font_count_limit() }
#[cfg(not(target_arch = "wasm32"))]
fn max_platform_families() -> usize { crate::capacity::platform_family_limit() }
fn max_platform_payload_bytes() -> usize { crate::capacity::platform_font_payload_limit() }

impl Fonts {
    /// Enable locally owned UI glyphs for the native desktop rendering lanes.
    /// Portable, PDF embedding and ordinary authored font resources keep their
    /// existing font book. Missing system faces leave portable fallback active.
    pub fn enable_local_sketch_ui(&mut self) {
        self.local_sketch_ui = cfg!(target_os = "macos");
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
    }
    /// Allow installed or host-supplied faces to satisfy `sketchSourceFonts`.
    /// The document and its portable font table are never modified.
    pub fn enable_local_source_fonts(&mut self) {
        self.local_source_fonts = true;
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
    }
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn local_source_fonts_enabled(&self) -> bool {
        self.local_source_fonts
    }
    pub(crate) fn is_host_face(&self, id: &str) -> bool {
        id == super::builtin_fallback::BUILTIN_EMOJI_ID
            || (id != "default" && !self.named.contains_key(id) && self.local.faces.contains_key(id))
    }
    pub(super) fn local_sketch_ui(&self, id: &str) -> Option<&'static FontData> {
        self.local_sketch_ui
            .then(|| system_sketch_ui_face(id))
            .flatten()
    }
    pub(super) fn shaping_face_data(&self, id: &str) -> Option<&FontData> {
        if id == super::builtin_fallback::BUILTIN_EMOJI_ID {
            return Some(super::builtin_fallback::emoji_fallback_face());
        }
        self.named
            .get(id)
            .or_else(|| self.local.faces.get(id))
            .or_else(|| self.local_sketch_ui(id))
    }
    pub(super) fn local_face_id(&self, name: &str) -> Option<&str> {
        if !self.local_source_fonts {
            return None;
        }
        let compact = compact_font_name(name);
        if let Some(id) = self.local.names.get(&compact) {
            return Some(id.as_str());
        }
        for alias in versioned_source_font_alias_keys(name) {
            if let Some(id) = self.local.names.get(&alias) {
                return Some(id.as_str());
            }
        }
        None
    }
    /// Toggle rendering-side glyph-origin quantisation (see the field
    /// documentation); layout and caret geometry never move.
    pub fn set_glyph_origin_quantization(&mut self, on: bool) {
        if self.quantize_glyph_origins != on {
            self.quantize_glyph_origins = on;
            self.refresh_resources_stamp();
        }
    }
    pub fn glyph_origin_quantization(&self) -> bool {
        self.quantize_glyph_origins
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn owned_face_bytes(&self, font_id: &str) -> Option<(Arc<Vec<u8>>, u32, [u8; 32])> {
        if font_id == super::builtin_fallback::BUILTIN_EMOJI_ID {
            let data = super::builtin_fallback::emoji_fallback_face();
            return Some((Arc::clone(&data.bytes), data.index, data.digest));
        }
        if font_id.is_empty() || font_id == "default" {
            if self.data.is_empty() {
                return None;
            }
            return Some((Arc::clone(&self.data), 0, self.data_digest));
        }
        if let Some(data) = self.local.faces.get(font_id) {
            return Some((Arc::clone(&data.bytes), data.index, data.digest));
        }
        let data = self.named.get(font_id)?;
        Some((Arc::clone(&data.bytes), data.index, data.digest))
    }
    pub(crate) fn source_stamp(&self) -> FontSourceStamp {
        FontSourceStamp {
            default: self.data_digest,
            quantized: self.quantize_glyph_origins,
            local_sketch_ui: self.local_sketch_ui,
            local_source_fonts: self.local_source_fonts,
            sketch_system_fallbacks: self.local.sketch_system_fallbacks.clone(),
            platform_fallbacks: self.local.platform_fallbacks.clone(),
            local: self
                .local
                .faces
                .iter()
                .map(|(id, font)| (id.clone(), (font.digest, font.index)))
                .collect(),
            named: self
                .named
                .iter()
                .map(|(id, font)| (id.clone(), (font.digest, font.index)))
                .collect(),
        }
    }
    pub fn load(&mut self, data: &[u8]) -> Result<(), String> {
        check_font(data)?;
        let (is_variable, noto, pingfang, has_color) = ttf_parser::Face::parse(data, 0)
            .ok()
            .map_or((false, false, false, false), |face| {
                (
                    face.is_variable(),
                    is_noto_sans_sc(&face),
                    is_pingfang_sc(&face),
                    face_has_color_tables(&face),
                )
            });
        self.data = Arc::new(data.to_vec());
        self.data_digest = futureox_design_native_accel::sha256_digest(data);
        self.default_is_variable = is_variable;
        self.default_is_noto_sans_sc = noto;
        self.default_is_pingfang_sc = pingfang;
        self.default_has_color = has_color;
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(())
    }
    /// Install one runtime-only host face. It is addressable by source name
    /// and is not a document resource.
    pub fn install_local_font(
        &mut self,
        family: &str,
        postscript: Option<&str>,
        data: &[u8],
        index: u32,
    ) -> Result<String, String> {
        if data.len() > max_host_font_bytes() {
            return Err(format!("Host font file exceeds {} MiB", max_host_font_bytes() / (1024 * 1024)));
        }
        let face = ttf_parser::Face::parse(data, index)
            .map_err(|_| format!("Font face {index} missing from host font"))?;
        let mut keys = face_name_keys(&face);
        for name in std::iter::once(family).chain(postscript) {
            let key = compact_font_name(name);
            if !key.is_empty() {
                keys.insert(key);
            }
        }
        self.install_local_face(Arc::new(data.to_vec()), index, keys)
    }
    /// Document-scoped host transport used by the WASM renderer. The payload
    /// is the complete face set for the current document. A new payload
    /// replaces the previous document's faces, including an empty array.
    pub fn install_local_fonts_json(&mut self, json: &str) -> Result<usize, String> {
        let inputs: Vec<LocalFontInput> =
            serde_json::from_str(json).map_err(|_| "Invalid local font payload")?;
        if inputs.len() > max_host_fonts() + max_platform_fonts() {
            return Err(format!(
                "At most {} host fonts are supported",
                max_host_fonts() + max_platform_fonts()
            ));
        }
        // A face whose file an earlier payload entry carried shares the
        // resident bytes instead of a second base64 copy.
        enum Prepared {
            Full { bytes: Arc<Vec<u8>>, index: u32 },
            Shared { digest: [u8; 32], index: u32 },
        }
        let mut prepared = Vec::with_capacity(inputs.len());
        for input in inputs {
            if input.family.trim().is_empty()
                || input.family.chars().count() > 200
                || input
                    .postscript
                    .as_deref()
                    .is_some_and(|name| name.is_empty() || name.chars().count() > 200)
            {
                return Err("Invalid host font identity".into());
            }
            // Host-supplied identity keys apply to shared entries too; their
            // name table is only reachable through the resident face.
            let mut host_keys = BTreeSet::new();
            for name in std::iter::once(input.family.as_str()).chain(input.postscript.as_deref()) {
                let key = compact_font_name(name);
                if !key.is_empty() {
                    host_keys.insert(key);
                }
            }
            let source = if let Some(share) = input.share_digest.as_deref() {
                if !input.data.is_empty() {
                    return Err("Ambiguous host font payload".into());
                }
                let digest = parse_hex_digest(share).ok_or("Invalid shared font digest")?;
                Prepared::Shared {
                    digest,
                    index: input.index,
                }
            } else {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(input.data.as_bytes())
                    .map_err(|_| "Invalid host font base64")?;
                if bytes.len() > max_host_font_bytes() {
                    return Err(format!("Host font file exceeds {} MiB", max_host_font_bytes() / (1024 * 1024)));
                }
                let face = ttf_parser::Face::parse(&bytes, input.index)
                    .map_err(|_| format!("Font face {} missing from host font", input.index))?;
                host_keys.extend(face_name_keys(&face));
                Prepared::Full {
                    bytes: Arc::new(bytes),
                    index: input.index,
                }
            };
            prepared.push((
                source,
                host_keys,
                input.sketch_system_fallback,
                input.platform_fallback,
            ));
        }
        // Document faces are replaced, but the host-owned platform fallback set
        // belongs to the renderer session: every later document payload keeps
        // it, so the host transfers those faces once instead of per document.
        let previous_source = self.local_source_fonts;
        let previous = std::mem::take(&mut self.local);
        self.local = Self::platform_fallbacks_from(&previous);
        self.clear_derived_path_caches();
        if prepared.is_empty() {
            self.refresh_resources_stamp();
            return Ok(self.local.faces.len());
        }
        self.local_source_fonts = true;
        for (source, keys, system_fallback, platform_fallback) in prepared {
            let (bytes, index) = match source {
                Prepared::Full { bytes, index } => (bytes, index),
                Prepared::Shared { digest, index } => {
                    let Some(face) = self
                        .local
                        .faces
                        .values()
                        .find(|face| face.digest == digest)
                        .map(|face| Arc::clone(&face.bytes))
                    else {
                        self.local = previous;
                        self.local_source_fonts = previous_source;
                        self.refresh_resources_stamp();
                        return Err("Shared host font bytes are unavailable".into());
                    };
                    (face, index)
                }
            };
            let installed = if system_fallback {
                self.install_sketch_system_fallback_face(bytes, index)
            } else if platform_fallback {
                self.install_platform_fallback_face(bytes, index, keys)
            } else {
                self.install_local_face(bytes, index, keys)
            };
            if let Err(error) = installed {
                self.local = previous;
                self.local_source_fonts = previous_source;
                self.refresh_resources_stamp();
                return Err(error);
            }
        }
        self.refresh_resources_stamp();
        Ok(self.local.faces.len())
    }
    pub(super) fn install_sketch_system_fallback_face(
        &mut self,
        bytes: Arc<Vec<u8>>,
        index: u32,
    ) -> Result<String, String> {
        let (is_variable, pingfang, helvetica, has_color) = {
            let parsed = ttf_parser::Face::parse(&bytes, index)
                .map_err(|_| format!("Font face {index} missing from host font"))?;
            (
                parsed.is_variable(),
                is_pingfang_sc(&parsed),
                is_appkit_helvetica(&parsed),
                face_has_color_tables(&parsed),
            )
        };
        self.local_source_fonts = true;
        let digest = futureox_design_native_accel::sha256_digest(bytes.as_slice());
        let id = host_font_id(digest, index);
        if !self.local.faces.contains_key(&id) {
            if self.document_face_count() >= max_host_fonts() {
                return Err(format!("At most {} host fonts are supported", max_host_fonts()));
            }
            let total = self
                .local
                .total_bytes
                .checked_add(bytes.len())
                .ok_or_else(|| "Host font budget overflow".to_string())?;
            if total > max_host_font_total_bytes() {
                return Err("Host fonts exceed their total byte budget".into());
            }
            self.local.total_bytes = total;
            self.local.faces.insert(
                id.clone(),
                FontData {
                    bytes,
                    digest,
                    index,
                    source_b64: None,
                    is_variable,
                    is_pingfang_sc: pingfang,
                    is_appkit_helvetica: helvetica,
                    has_color,
                },
            );
        }
        if !self
            .local
            .sketch_system_fallbacks
            .iter()
            .any(|existing| existing == &id)
        {
            self.local.sketch_system_fallbacks.push(id.clone());
        }
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(id)
    }
    pub(super) fn document_face_count(&self) -> usize {
        let platform: BTreeSet<&str> = self
            .local
            .platform_fallbacks
            .iter()
            .map(String::as_str)
            .collect();
        self.local
            .faces
            .keys()
            .filter(|id| !platform.contains(id.as_str()))
            .count()
    }
    pub(super) fn install_local_face(
        &mut self,
        bytes: Arc<Vec<u8>>,
        index: u32,
        keys: BTreeSet<String>,
    ) -> Result<String, String> {
        if keys.is_empty() {
            return Err("Host font has no usable name".into());
        }
        self.local_source_fonts = true;
        let digest = futureox_design_native_accel::sha256_digest(bytes.as_slice());
        let id = host_font_id(digest, index);
        if self.local.faces.contains_key(&id) {
            for key in keys {
                self.local.names.entry(key).or_insert_with(|| id.clone());
            }
            self.clear_derived_path_caches();
            self.refresh_resources_stamp();
            return Ok(id);
        }
        if self.document_face_count() >= max_host_fonts() {
            return Err(format!("At most {} host fonts are supported", max_host_fonts()));
        }
        let total = self
            .local
            .total_bytes
            .checked_add(bytes.len())
            .ok_or_else(|| "Host font budget overflow".to_string())?;
        if total > max_host_font_total_bytes() {
            return Err("Host fonts exceed their total byte budget".into());
        }
        for key in keys {
            self.local.names.entry(key).or_insert_with(|| id.clone());
        }
        self.local.total_bytes = total;
        self.local
            .faces
            .insert(id.clone(), FontData::new(bytes, digest, index, None));
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(id)
    }
    pub(super) fn install_platform_fallback_face(
        &mut self,
        bytes: Arc<Vec<u8>>,
        index: u32,
        keys: BTreeSet<String>,
    ) -> Result<String, String> {
        if keys.is_empty() {
            return Err("Host font has no usable name".into());
        }
        self.local_source_fonts = true;
        let digest = futureox_design_native_accel::sha256_digest(bytes.as_slice());
        let id = host_font_id(digest, index);
        if !self.local.faces.contains_key(&id) {
            // Platform fallbacks have their own face and payload budget and
            // must not consume the document-font slots.
            if self.local.platform_fallbacks.len() >= max_platform_fonts() {
                return Err(format!(
                    "At most {} platform fallback fonts are supported",
                    max_platform_fonts()
                ));
            }
            // Sibling faces of one file (TTC Regular+Bold, shared payload
            // entries) reuse the resident allocation and are charged once.
            let resident = self
                .local
                .faces
                .values()
                .find(|face| face.digest == digest)
                .map(|face| Arc::clone(&face.bytes));
            let bytes = match resident {
                Some(bytes) => bytes,
                None => {
                    let platform_total = self
                        .local
                        .platform_bytes
                        .checked_add(bytes.len())
                        .ok_or_else(|| "Platform font budget overflow".to_string())?;
                    if platform_total > max_platform_payload_bytes() {
                        return Err("Platform fallback fonts exceed their total byte budget".into());
                    }
                    self.local.platform_bytes = platform_total;
                    bytes
                }
            };
            self.local
                .faces
                .insert(id.clone(), FontData::new(bytes, digest, index, None));
        }
        for key in keys {
            self.local.names.entry(key).or_insert_with(|| id.clone());
        }
        if !self
            .local
            .platform_fallbacks
            .iter()
            .any(|existing| existing == &id)
        {
            self.local.platform_fallbacks.push(id.clone());
        }
        // Family membership is the face's own family name, so regular and
        // bold siblings group identically on the native and WASM lanes.
        self.local.register_platform_family_face(&id);
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(id)
    }
    /// Drop document-scoped host faces and keep the host-installed platform
    /// fallback set with its priority order. `install_local_fonts_json` calls
    /// this for every new document payload, on native and WASM lanes alike.
    pub(super) fn platform_fallbacks_from(previous: &LocalFonts) -> LocalFonts {
        let mut kept = LocalFonts::default();
        for id in &previous.platform_fallbacks {
            if let Some(face) = previous.faces.get(id) {
                kept.platform_bytes += face.bytes.len();
                kept.faces.insert(id.clone(), face.clone());
                kept.platform_fallbacks.push(id.clone());
            }
        }
        kept.rebuild_platform_families();
        kept
    }
    /// Copy this document's retained Sketch source names. When the set changes,
    /// native hosts drop the previous document's faces and resolve the new
    /// names. WASM keeps faces already supplied by the host; the next
    /// `load_local_fonts` payload replaces them.
    pub(crate) fn adopt_sketch_source_fonts(&mut self, document: &crate::scene::Document) -> bool {
        let names = sketch_source_names_by_node(document);
        if names == self.source_names {
            return false;
        }
        self.source_names = names;
        self.clear_derived_path_caches();
        #[cfg(not(target_arch = "wasm32"))]
        if self.local_source_fonts {
            // Keep the host's platform fallback faces and order across document reloads.
            let platform_fallbacks = std::mem::take(&mut self.local.platform_fallbacks);
            let mut local = LocalFonts::default();
            for id in &platform_fallbacks {
                if let Some(face) = self.local.faces.remove(id) {
                    local.platform_bytes += face.bytes.len();
                    local.faces.insert(id.clone(), face);
                }
            }
            local.platform_fallbacks = platform_fallbacks;
            self.local = local;
            let _ = self.resolve_sketch_source_fonts();
        }
        self.refresh_resources_stamp();
        true
    }
    pub(super) fn retained_source_font_names_all(&self) -> BTreeSet<String> {
        let mut names = BTreeSet::new();
        for source in self.source_names.values() {
            if let Some(name) = &source.style {
                names.insert(name.clone());
            }
            names.extend(source.runs.values().cloned());
            names.extend(source.fallbacks.iter().cloned());
        }
        names
    }
    pub(super) fn retained_source_font_names(&self) -> BTreeSet<String> {
        let mut names = self.retained_source_font_names_all();
        names.retain(|name| self.local_face_id(name).is_none());
        names
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn resolve_sketch_source_fonts(&mut self) -> usize {
        if !self.local_source_fonts {
            return 0;
        }
        let names = self.retained_source_font_names();
        if names.is_empty() {
            return 0;
        }
        let installed = self.install_indexed_names(local_sources::system(), &names);
        #[cfg(target_os = "macos")]
        if !self.retained_source_font_names().is_empty() {
            for (bytes, index) in macos_sketch_system_fallback_faces() {
                let _ = self.install_sketch_system_fallback_face(Arc::clone(bytes), *index);
            }
        }
        #[cfg(not(target_os = "macos"))]
        if !self.retained_source_font_names().is_empty()
            && self.local.sketch_system_fallbacks.is_empty()
        {
            let (latin_tiers, cjk_tiers): (&[&str], &[&str]) = if cfg!(target_os = "windows") {
                (
                    &["Segoe UI", "Arial"],
                    &[
                        "Microsoft YaHei UI",
                        "Microsoft YaHei",
                        "Microsoft JhengHei UI",
                        "SimHei",
                    ],
                )
            } else {
                (
                    &["Noto Sans", "DejaVu Sans", "Liberation Sans", "Ubuntu"],
                    &[
                        "Noto Sans CJK SC",
                        "Source Han Sans SC",
                        "WenQuanYi Micro Hei",
                        "WenQuanYi Zen Hei",
                    ],
                )
            };
            let _ = self.install_sketch_system_fallbacks_from_index(
                local_sources::system(),
                latin_tiers,
                cjk_tiers,
            );
        }
        installed
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub(super) fn install_sketch_system_fallbacks_from_index(
        &mut self,
        index: &local_sources::Index,
        latin_tiers: &[&str],
        cjk_tiers: &[&str],
    ) -> usize {
        let mut installed = 0usize;
        for tiers in [latin_tiers, cjk_tiers] {
            if let Some((bytes, face_index)) = pick_regular_system_fallback(index, tiers)
                && self
                    .install_sketch_system_fallback_face(bytes, face_index)
                    .is_ok()
            {
                installed += 1;
            }
        }
        installed
    }
    /// Faces already resolved for the current document. The payload matches
    /// `load_local_fonts` so a WASM renderer installs the same runtime faces
    /// the native lane used. Switching documents produces a new payload.
    pub(crate) fn host_font_payload_json(&self) -> String {
        let payload_limit = max_host_font_total_bytes();
        if !self.local_source_fonts {
            return "[]".into();
        }
        let names = self.retained_source_font_names_all();
        if names.is_empty() {
            return "[]".into();
        }
        let mut entries = Vec::new();
        let mut seen = BTreeSet::new();
        let mut total = 0usize;
        for name in &names {
            if entries.len() >= max_host_fonts() || name.is_empty() || name.chars().count() > 200 {
                continue;
            }
            let Some(id) = self.local_face_id(name).map(str::to_owned) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(face) = self.local.faces.get(&id) else {
                continue;
            };
            if total + face.bytes.len() > payload_limit {
                continue;
            }
            let Ok(parsed) = ttf_parser::Face::parse(&face.bytes, face.index) else {
                continue;
            };
            let family = face_name_value(
                &parsed,
                &[
                    ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                    ttf_parser::name_id::FAMILY,
                ],
            )
            .unwrap_or_else(|| name.clone());
            let postscript = face_name_value(&parsed, &[ttf_parser::name_id::POST_SCRIPT_NAME]);
            let mut entry = serde_json::Map::new();
            entry.insert("family".into(), serde_json::json!(family));
            if let Some(postscript) = postscript {
                entry.insert("postscript".into(), serde_json::json!(postscript));
            }
            entry.insert(
                "data".into(),
                serde_json::json!(
                    base64::engine::general_purpose::STANDARD.encode(face.bytes.as_slice())
                ),
            );
            entry.insert("index".into(), serde_json::json!(face.index));
            total += face.bytes.len();
            entries.push(serde_json::Value::Object(entry));
        }
        if !self.retained_source_font_names().is_empty() {
            for id in &self.local.sketch_system_fallbacks {
                if entries.len() >= max_host_fonts() || !seen.insert(id.clone()) {
                    continue;
                }
                let Some(face) = self.local.faces.get(id) else {
                    continue;
                };
                if total + face.bytes.len() > payload_limit {
                    continue;
                }
                let Ok(parsed) = ttf_parser::Face::parse(&face.bytes, face.index) else {
                    continue;
                };
                let family = face_name_value(
                    &parsed,
                    &[
                        ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                        ttf_parser::name_id::FAMILY,
                    ],
                )
                .unwrap_or_else(|| "System Font".into());
                let postscript = face_name_value(&parsed, &[ttf_parser::name_id::POST_SCRIPT_NAME]);
                let mut entry = serde_json::Map::new();
                entry.insert("family".into(), serde_json::json!(family));
                if let Some(postscript) = postscript {
                    entry.insert("postscript".into(), serde_json::json!(postscript));
                }
                entry.insert(
                    "data".into(),
                    serde_json::json!(
                        base64::engine::general_purpose::STANDARD.encode(face.bytes.as_slice())
                    ),
                );
                entry.insert("index".into(), serde_json::json!(face.index));
                entry.insert("sketchSystemFallback".into(), serde_json::json!(true));
                total += face.bytes.len();
                entries.push(serde_json::Value::Object(entry));
            }
        }
        serde_json::to_string(&entries).unwrap_or_else(|_| "[]".into())
    }
    /// Host-resolved platform fallback faces for the WASM renderer. The order
    /// is the host's priority list, so the WASM lane reproduces the native
    /// fallback chain instead of replacing every uncovered glyph with the
    /// embedded Noto Sans SC face. Faces that do not fit the transfer budget
    /// are counted in `dropped`; hosts report that instead of truncating
    /// silently. Sibling faces of one font file (TTC Regular+Bold) travel
    /// once: later entries reference the first by `shareDigest`. This payload
    /// is session-scoped: the renderer installs it once and
    /// `install_local_fonts_json` keeps it across document payloads.
    pub(crate) fn host_platform_font_payload_json(&self) -> PlatformFontPayload {
        self.host_platform_font_payload_json_within(max_platform_payload_bytes())
    }
    pub(super) fn host_platform_font_payload_json_within(
        &self,
        limit: usize,
    ) -> PlatformFontPayload {
        let mut report = PlatformFontPayload {
            json: "[]".into(),
            faces: 0,
            dropped: 0,
            bytes: 0,
        };
        if !self.local_source_fonts || self.local.platform_fallbacks.is_empty() {
            return report;
        }
        let mut entries = Vec::new();
        let mut seen = BTreeSet::new();
        let mut carried_files: BTreeSet<[u8; 32]> = BTreeSet::new();
        let mut dropped_files: BTreeSet<[u8; 32]> = BTreeSet::new();
        let mut total = 0usize;
        for id in &self.local.platform_fallbacks {
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(face) = self.local.faces.get(id) else {
                report.dropped += 1;
                continue;
            };
            // A sibling of a carried file adds no bytes; a sibling of a
            // dropped file must drop too or its reference would dangle.
            let shared = carried_files.contains(&face.digest);
            if entries.len() >= max_platform_fonts() {
                report.dropped += 1;
                continue;
            }
            if !shared
                && (face.bytes.len() > max_host_font_bytes() || total + face.bytes.len() > limit)
            {
                report.dropped += 1;
                dropped_files.insert(face.digest);
                continue;
            }
            if dropped_files.contains(&face.digest) {
                report.dropped += 1;
                continue;
            }
            let Ok(parsed) = ttf_parser::Face::parse(&face.bytes, face.index) else {
                report.dropped += 1;
                dropped_files.insert(face.digest);
                continue;
            };
            let family = face_name_value(
                &parsed,
                &[
                    ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                    ttf_parser::name_id::FAMILY,
                ],
            )
            .unwrap_or_else(|| "System Font".into());
            let postscript = face_name_value(&parsed, &[ttf_parser::name_id::POST_SCRIPT_NAME]);
            let mut entry = serde_json::Map::new();
            entry.insert("family".into(), serde_json::json!(family));
            if let Some(postscript) = postscript {
                entry.insert("postscript".into(), serde_json::json!(postscript));
            }
            if shared {
                let digest = futureox_design_foundation::hex::encode_lower(&face.digest);
                entry.insert("shareDigest".into(), serde_json::json!(digest));
            } else {
                entry.insert(
                    "data".into(),
                    serde_json::json!(
                        base64::engine::general_purpose::STANDARD.encode(face.bytes.as_slice())
                    ),
                );
                carried_files.insert(face.digest);
                total += face.bytes.len();
            }
            entry.insert("index".into(), serde_json::json!(face.index));
            entry.insert("platformFallback".into(), serde_json::json!(true));
            entries.push(serde_json::Value::Object(entry));
        }
        report.json = serde_json::to_string(&entries).unwrap_or_else(|_| "[]".into());
        report.faces = entries.len();
        report.bytes = total;
        if report.faces == 0 {
            report.json = "[]".into();
        }
        report
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn resolve_sketch_source_fonts_from_dirs(
        &mut self,
        dirs: &[std::path::PathBuf],
    ) -> usize {
        if !self.local_source_fonts {
            return 0;
        }
        if !self.local.sketch_system_fallbacks.is_empty() {
            let referenced: BTreeSet<String> = self.local.names.values().cloned().collect();
            for id in std::mem::take(&mut self.local.sketch_system_fallbacks) {
                if !referenced.contains(&id)
                    && let Some(removed) = self.local.faces.remove(&id)
                {
                    self.local.total_bytes =
                        self.local.total_bytes.saturating_sub(removed.bytes.len());
                }
            }
            self.clear_derived_path_caches();
            self.refresh_resources_stamp();
        }
        let names = self.retained_source_font_names();
        if names.is_empty() {
            return 0;
        }
        self.install_source_fonts_from_dirs(dirs, &names)
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn install_source_fonts_from_dirs(
        &mut self,
        dirs: &[std::path::PathBuf],
        names: &BTreeSet<String>,
    ) -> usize {
        self.install_indexed_names(&local_sources::index(dirs), names)
    }
    /// Install host-owned platform fallback faces from trusted directories.
    /// The host supplies both the directories and the ordered family list;
    /// nothing here is derived from document content.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn install_platform_fallbacks_json(&mut self, spec: &str) -> usize {
        self.install_platform_fallbacks_with_roots(spec, local_sources::system_roots)
    }

    // Fixture catalogs can omit system fonts. Production always supplies
    // the trusted platform roots, independently of the serialized spec.
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn install_platform_fallbacks_with_roots(
        &mut self,
        spec: &str,
        system_roots: fn() -> Vec<PathBuf>,
    ) -> usize {
        let Ok(spec): Result<PlatformFallbackSpec, _> = serde_json::from_str(spec) else {
            return 0;
        };
        if spec.families.is_empty() || spec.families.len() > max_platform_families() {
            return 0;
        }
        let dir_key = |dir: &PathBuf| {
            let text = dir.to_string_lossy();
            let trimmed = text.trim_end_matches(['\\', '/']);
            if cfg!(windows) || text.contains('\\') || text.as_bytes().get(1) == Some(&b':') {
                trimmed.to_lowercase()
            } else {
                trimmed.to_owned()
            }
        };
        let mut dirs: Vec<PathBuf> = Vec::new();
        for dir in spec.dirs {
            if !local_sources::is_rooted_font_path(&dir.to_string_lossy()) {
                continue;
            }
            let key = dir_key(&dir);
            if !key.is_empty() && dirs.iter().all(|existing| dir_key(existing) != key) {
                dirs.push(dir);
                if dirs.len() >= 8 {
                    break;
                }
            }
        }
        if dirs.is_empty() {
            return 0;
        }
        // Installers may register families outside the standard directories
        // (`WINDIR\Fonts`, per-user Fonts). Those bounded, deduplicated
        // registry directories join the trusted roots here, so a registered
        // fallback family is reachable; the host spec stays the primary
        // source and the total stays capped at eight directories.
        for root in system_roots() {
            if dirs.len() >= 8 {
                break;
            }
            let key = dir_key(&root);
            if !key.is_empty() && dirs.iter().all(|existing| dir_key(existing) != key) {
                dirs.push(root);
            }
        }
        let mut families: Vec<String> = Vec::new();
        for family in spec.families {
            let family = family.trim().to_string();
            if !family.is_empty()
                && family.chars().count() <= 200
                && !families.iter().any(|existing| existing == &family)
            {
                families.push(family);
            }
        }
        if families.is_empty() {
            return 0;
        }
        self.local_source_fonts = true;
        let index = local_sources::index(&dirs);
        let installed = self.install_indexed_names_ordered(&index, &families, true);
        if std::env::var_os("FUTUREOX_FONT_FALLBACK_DIAGNOSTICS").is_some() {
            let dropped = families
                .iter()
                .filter(|family| self.local_face_id(family).is_none())
                .count();
            eprintln!(
                "font-fallbacks requested={} installed={} dropped={}",
                families.len(),
                installed,
                dropped
            );
        }
        if installed > 0 {
            // The host list is the fallback priority; restore it after the
            // name-index install (which works in sorted name order).
            let mut ordered = Vec::with_capacity(self.local.platform_fallbacks.len());
            for family in &families {
                if let Some(id) = self.local_face_id(family).map(str::to_owned)
                    && !ordered.iter().any(|existing| existing == &id)
                {
                    ordered.push(id);
                }
            }
            for id in std::mem::take(&mut self.local.platform_fallbacks) {
                if !ordered.iter().any(|existing| existing == &id) {
                    ordered.push(id);
                }
            }
            self.local.platform_fallbacks = ordered;
            // The install loop visits names in sorted order; regroup so the
            // shaping chain follows the host family priority again.
            self.local.rebuild_platform_families();
            self.refresh_resources_stamp();
        }
        installed
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn install_indexed_names(
        &mut self,
        index: &local_sources::Index,
        names: &BTreeSet<String>,
    ) -> usize {
        self.install_indexed_names_mode(index, names, false)
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn install_indexed_names_ordered(
        &mut self,
        index: &local_sources::Index,
        families: &[String],
        platform_fallback: bool,
    ) -> usize {
        // Budget is spent in read order, so the host's declared family order
        // must drive candidate order; the name index itself is name-sorted.
        let priority = |name: &str| {
            families
                .iter()
                .position(|family| family == name)
                .unwrap_or(usize::MAX)
        };
        let wanted: BTreeSet<String> = families.iter().cloned().collect();
        let mut first = index.candidates(&wanted);
        first.sort_by_key(|(name, _)| priority(name));
        let mut installed = self.install_source_candidates_mode(first, platform_fallback);
        let missing: BTreeSet<String> = wanted
            .iter()
            .filter(|name| {
                self.local_face_id(name).is_none()
                    || (platform_fallback && !self.local.platform_family_has_bold(name))
            })
            .cloned()
            .collect();
        if !missing.is_empty() {
            let mut second = index.name_table_candidates_indexed(&missing);
            second.sort_by_key(|(name, _)| priority(name));
            installed += self.install_source_candidates_mode(second, platform_fallback);
        }
        installed
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn install_indexed_names_mode(
        &mut self,
        index: &local_sources::Index,
        names: &BTreeSet<String>,
        platform_fallback: bool,
    ) -> usize {
        let mut installed =
            self.install_source_candidates_mode(index.candidates(names), platform_fallback);
        // A family still missing its regular face — or, in platform mode, a
        // real bold sibling the versioned file stems cannot name — may sit
        // behind a file name the stem index cannot match; the cached `name`
        // tables decide. Stem hits never read them for document faces.
        let missing: BTreeSet<String> = names
            .iter()
            .filter(|name| {
                if self.local_face_id(name).is_none() {
                    return true;
                }
                platform_fallback && !self.local.platform_family_has_bold(name)
            })
            .cloned()
            .collect();
        if !missing.is_empty() {
            installed += self.install_source_candidates_mode(
                index.name_table_candidates_indexed(&missing),
                platform_fallback,
            );
        }
        installed
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn install_source_candidates_mode(
        &mut self,
        candidates: Vec<(String, std::path::PathBuf)>,
        platform_fallback: bool,
    ) -> usize {
        // Platform mode may read two faces per family (regular + bold sibling)
        // across the whole script family list. Reads are transient (only the
        // installed faces stay resident under MAX_PLATFORM_PAYLOAD_BYTES), so
        // the read budget allows the stem pass and the name-table pass of the
        // same session to touch the same large collections again.
        let read_budget = if platform_fallback {
            2 * max_platform_payload_bytes()
        } else {
            64 * 1024 * 1024
        };
        let mut read_bytes = 0usize;
        let mut files: HashMap<std::path::PathBuf, Arc<Vec<u8>>> = HashMap::new();
        // Platform names carry up to two slots: [regular-ish, bold-ish].
        let mut best: BTreeMap<String, [Option<SourceFaceChoice>; 2]> = BTreeMap::new();
        for (name, path) in candidates {
            let want_regular = self.local_face_id(&name).is_none();
            let want_bold = platform_fallback && !self.local.platform_family_has_bold(&name);
            if !want_regular && !want_bold {
                continue;
            }
            // Per-kind counting keeps the document allowance intact: platform
            // fallback faces never consume the document-font slots, and vice
            // versa.
            let (installed, limit) = if platform_fallback {
                (self.local.platform_fallbacks.len(), max_platform_fonts())
            } else {
                (self.document_face_count(), max_host_fonts())
            };
            if installed + best.len() >= limit && !best.contains_key(&name) {
                continue;
            }
            let data = if let Some(data) = files.get(&path) {
                Arc::clone(data)
            } else {
                if read_bytes >= read_budget {
                    continue;
                }
                let Ok(metadata) = std::fs::metadata(&path) else {
                    continue;
                };
                if !metadata.is_file() || metadata.len() > max_host_font_bytes() as u64 {
                    continue;
                }
                let Ok(bytes) = std::fs::read(&path) else {
                    continue;
                };
                if bytes.len() > max_host_font_bytes() || read_bytes + bytes.len() > read_budget {
                    continue;
                }
                read_bytes += bytes.len();
                let data = Arc::new(bytes);
                files.insert(path.clone(), Arc::clone(&data));
                data
            };
            let wanted = compact_font_name(&name);
            let faces = ttf_parser::fonts_in_collection(&data).unwrap_or(1).min(256);
            for index in 0..faces {
                let Ok(face) = ttf_parser::Face::parse(&data, index) else {
                    continue;
                };
                let Some(rank) = source_face_rank(&face, &wanted) else {
                    continue;
                };
                let weight = face.weight().to_number();
                let italic = face.is_italic() || face.is_oblique();
                let candidate = |keys: BTreeSet<String>| SourceFaceChoice {
                    rank,
                    italic,
                    weight,
                    path: path.clone(),
                    index,
                    keys,
                };
                let slots = best.entry(name.clone()).or_default();
                if want_regular && !(platform_fallback && rank == 3 && bold_or_italic_style(&face))
                {
                    let replace = match &slots[0] {
                        None => true,
                        Some(current) => source_choice_preferred(
                            platform_fallback,
                            400,
                            &candidate(BTreeSet::new()),
                            current,
                        ),
                    };
                    if replace {
                        slots[0] = Some(candidate(face_name_keys(&face)));
                    }
                }
                if want_bold && weight >= 600 {
                    let replace = match &slots[1] {
                        None => true,
                        Some(current) => source_choice_preferred(
                            platform_fallback,
                            700,
                            &candidate(BTreeSet::new()),
                            current,
                        ),
                    };
                    if replace {
                        slots[1] = Some(candidate(face_name_keys(&face)));
                    }
                }
            }
            // Reading a file that no chosen face will use must not spend the
            // transfer budget; otherwise bold/oversized siblings starve later
            // families even though they were never installed.
            if !best
                .values()
                .flatten()
                .flatten()
                .any(|choice| choice.path == path)
                && let Some(data) = files.remove(&path)
            {
                read_bytes = read_bytes.saturating_sub(data.len());
            }
        }
        let mut installed = 0usize;
        // Install every family's regular face first and bold siblings second,
        // so a bounded budget always spends coverage before weight fidelity.
        for slot in 0..2usize {
            for (name, slots) in &best {
                let Some(choice) = slots[slot].as_ref() else {
                    continue;
                };
                if slot == 1 {
                    let regular = slots[0].as_ref();
                    if regular.is_some_and(|regular| {
                        regular.path == choice.path && regular.index == choice.index
                    }) {
                        continue;
                    }
                    // A bold sibling cannot represent a missing regular
                    // family, even if it passed the weight threshold alone.
                    let Some(base) = regular
                        .map(|regular| regular.weight)
                        .or_else(|| self.local.platform_family_primary_weight(name))
                    else {
                        continue;
                    };
                    // Bold means meaningfully bolder than the resolved face;
                    // an equal-weight sibling is not worth its transfer cost.
                    if choice.weight < 600 || choice.weight < base.saturating_add(100) {
                        continue;
                    }
                }
                let Some(data) = files.get(&choice.path).cloned() else {
                    continue;
                };
                let installed_face = if platform_fallback {
                    self.install_platform_fallback_face(data, choice.index, choice.keys.clone())
                } else {
                    self.install_local_face(data, choice.index, choice.keys.clone())
                };
                if installed_face.is_ok() {
                    installed += 1;
                }
            }
        }
        installed
    }
    pub fn with_resources(
        &self,
        resources: &BTreeMap<String, FontResource>,
    ) -> Result<Self, String> {
        let font_count_limit = crate::capacity::document_font_count_limit();
        if resources.len() > font_count_limit {
            return Err(format!("Document exceeds {font_count_limit} fonts"));
        }
        if resources.is_empty() && self.named.is_empty() {
            return Ok(self.clone());
        }
        let mut next = Self {
            data: self.data.clone(),
            data_digest: self.data_digest,
            default_is_variable: self.default_is_variable,
            default_is_noto_sans_sc: self.default_is_noto_sans_sc,
            default_is_pingfang_sc: self.default_is_pingfang_sc,
            default_has_color: self.default_has_color,
            outlines: self.outlines.clone(),
            text_paths: Default::default(),
            rich_text_spans: Default::default(),
            faces: self.faces.clone(),
            shaped_runs: self.shaped_runs.clone(),
            shape_plans: self.shape_plans.clone(),
            measures: self.measures.clone(),
            named: BTreeMap::new(),
            local: self.local.clone(),
            local_source_fonts: self.local_source_fonts,
            source_names: self.source_names.clone(),
            local_sketch_ui: self.local_sketch_ui,
            quantize_glyph_origins: self.quantize_glyph_origins,
            resources_stamp: self.resources_stamp,
        };
        let mut total = 0;
        // A TTC/OTC collection shares one byte buffer across all of its faces.
        // Count each distinct embedded file once so importing all faces of a
        // 6-face collection does not pretend to exceed the 24 MB budget six
        // times over.
        let mut counted_digests = BTreeSet::new();
        let mut unchanged = resources.len() == self.named.len();
        for (id, resource) in resources {
            if id == "default"
                || id.starts_with('\0')
                || !valid_font_id(id)
                || resource.family.trim().is_empty()
                || resource.family.encode_utf16().count() > 200
            {
                return Err("Invalid font resource identity".into());
            }
            let cached_fast = self.named.get(id).filter(|f| {
                f.index == resource.index
                    && f.source_b64.as_ref().is_some_and(|b64| {
                        Arc::ptr_eq(b64, &resource.data)
                            || (b64.len() == resource.data.len()
                                && b64.as_bytes() == resource.data.as_bytes())
                    })
            });
            let font = if let Some(cached) = cached_fast {
                cached.clone()
            } else {
                let digest = futureox_design_native_accel::sha256_digest(resource.data.as_bytes());
                if let Some(cached) = self
                    .named
                    .get(id)
                    .filter(|f| f.digest == digest && f.index == resource.index)
                {
                    let mut reused = cached.clone();
                    reused.source_b64 = Some(Arc::clone(&resource.data));
                    reused
                } else {
                    unchanged = false;
                    let font_bytes_limit = crate::capacity::document_font_bytes_limit();
                    if resource.data.len() > crate::capacity::base64_input_limit(font_bytes_limit) {
                        return Err(format!("Font resource exceeds {} MB decoded budget", font_bytes_limit / (1024 * 1024)));
                    }
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(resource.data.as_bytes())
                        .map_err(|_| "Invalid font base64")?;
                    if bytes.len() > font_bytes_limit {
                        return Err(format!("Font resource exceeds {} MB", font_bytes_limit / (1024 * 1024)));
                    }
                    // Validate the exact face the index selects: a collection with
                    // a stale index must fail at install, not on first glyph.
                    let parsed = ttf_parser::Face::parse(&bytes, resource.index).map_err(|_| {
                        format!("Font face {} missing from resource {id}", resource.index)
                    })?;
                    let is_variable = parsed.is_variable();
                    let pingfang = is_pingfang_sc(&parsed);
                    let has_color = face_has_color_tables(&parsed);
                    FontData {
                        bytes: Arc::new(bytes),
                        digest,
                        index: resource.index,
                        source_b64: Some(Arc::clone(&resource.data)),
                        is_variable,
                        is_pingfang_sc: pingfang,
                        is_appkit_helvetica: false, // Embedded faces keep portable metrics.
                        has_color,
                    }
                }
            };
            total += if counted_digests.insert(font.digest) {
                font.bytes.len()
            } else {
                0
            };
            let total_limit = crate::capacity::document_font_total_bytes_limit();
            if total > total_limit {
                return Err(format!("Document font resources exceed {} MB", total_limit / (1024 * 1024)));
            }
            next.named.insert(id.clone(), font);
        }
        if unchanged {
            next.text_paths = self.text_paths.clone();
            next.rich_text_spans = self.rich_text_spans.clone();
        } else {
            next.refresh_resources_stamp();
        }
        Ok(next)
    }
    /// Raw font file bytes of one resource, shared with the vector PDF
    /// exporter's whole-file embedding.
    pub(crate) fn bytes(&self, id: &str) -> Result<&[u8], String> {
        if id == super::builtin_fallback::BUILTIN_EMOJI_ID {
            Ok(super::builtin_fallback::emoji_fallback_face()
                .bytes
                .as_slice())
        } else if id == "default" {
            Ok(&self.data)
        } else if let Some(font) = self.local.faces.get(id) {
            Ok(font.bytes.as_slice())
        } else {
            self.named
                .get(id)
                .map(|f| f.bytes.as_slice())
                .ok_or_else(|| format!("Missing font resource: {id}"))
        }
    }
    /// PDF text operators embed whole font files. Host faces stay out of that
    /// embedding. Raster and SVG outlines keep the resolved faces on `self`.
    pub(crate) fn portable_text(&self) -> Self {
        if !self.local_source_fonts {
            return self.clone();
        }
        let mut portable = self.clone();
        portable.local_source_fonts = false;
        portable.refresh_resources_stamp();
        portable
    }
}

/// Generate compact lookup aliases for versioned / numeric-weight PostScript
/// source names (e.g. `AlibabaPuHuiTi-2-65-Medium` -> `alibabapuhuitimedium`,
/// `AlibabaPuHuiTi-3-55-Regular` -> `alibabapuhuitiregular`, `alibabapuhuiti`).
/// Never strips an explicit non-regular style token such as `Italic` or `Bold`,
/// so `ABeeZee-Italic` never aliases onto an upright `ABeeZee-Regular` face.
fn versioned_source_font_alias_keys(name: &str) -> Vec<String> {
    let is_numeric_tag = |token: &str| {
        let mut has_digit = false;
        for ch in token.chars() {
            if ch.is_ascii_digit() {
                has_digit = true;
            } else if ch != '.' {
                return false;
            }
        }
        has_digit
    };
    // Most source names (plain family or PostScript names without versioned
    // numeric tokens/regular suffix) have no aliases; reject them without
    // allocating the token Vec/lowercase strings.
    let mut token_count = 0usize;
    let mut last_token = "";
    let mut any_numeric = false;
    for token in name
        .split(['-', '_', ' ', '\u{00a0}'])
        .filter(|token| !token.is_empty())
    {
        if token_count > 0 && is_numeric_tag(token) {
            any_numeric = true;
        }
        token_count += 1;
        last_token = token;
    }
    if token_count < 2 {
        return Vec::new();
    }
    let is_regular_suffix = ["regular", "normal", "book", "roman", "plain"]
        .iter()
        .any(|suffix| last_token.eq_ignore_ascii_case(suffix));
    if !any_numeric && !is_regular_suffix {
        return Vec::new();
    }
    let tokens: Vec<&str> = name
        .split(['-', '_', ' ', '\u{00a0}'])
        .filter(|token| !token.is_empty())
        .collect();
    let mut non_numeric: Vec<&str> = Vec::with_capacity(tokens.len());
    let mut had_numeric = false;
    for (idx, &token) in tokens.iter().enumerate() {
        if idx > 0 && is_numeric_tag(token) {
            had_numeric = true;
            continue;
        }
        non_numeric.push(token);
    }
    let mut out = Vec::new();
    if had_numeric && !non_numeric.is_empty() {
        let stripped = compact_font_name(&non_numeric.join(""));
        if stripped.chars().count() >= 4 {
            out.push(stripped);
        }
    }
    if is_regular_suffix && non_numeric.len() >= 2 {
        let base = compact_font_name(&non_numeric[..non_numeric.len() - 1].join(""));
        if base.chars().count() >= 4 && !out.contains(&base) {
            out.push(base);
        }
    }
    out
}

#[cfg(not(target_arch = "wasm32"))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn pick_regular_system_fallback(
    index: &local_sources::Index,
    tiers: &[&str],
) -> Option<(Arc<Vec<u8>>, u32)> {
    for &family in tiers {
        let wanted = BTreeSet::from([family.to_owned()]);
        let compact = compact_font_name(family);
        let mut candidates = index.candidates(&wanted);
        if candidates.is_empty() {
            candidates = index.name_table_candidates_indexed(&wanted);
        }
        let mut best: Option<(u8, u16, Arc<Vec<u8>>, u32)> = None;
        for (_, path) in candidates {
            let Ok(meta) = std::fs::metadata(&path) else {
                continue;
            };
            if !meta.is_file() || meta.len() > max_host_font_bytes() as u64 {
                continue;
            }
            let Ok(bytes) = std::fs::read(&path) else {
                continue;
            };
            if bytes.len() > max_host_font_bytes() {
                continue;
            }
            let data = Arc::new(bytes);
            let faces = ttf_parser::fonts_in_collection(&data).unwrap_or(1).min(256);
            for face_index in 0..faces {
                let Ok(face) = ttf_parser::Face::parse(&data, face_index) else {
                    continue;
                };
                let Some(rank) = source_face_rank(&face, &compact) else {
                    continue;
                };
                if face.is_italic() || face.is_oblique() {
                    continue;
                }
                let weight_dist = face.weight().to_number().abs_diff(400);
                let replace = match &best {
                    None => true,
                    Some((best_rank, best_dist, _, _)) => {
                        (rank, weight_dist) < (*best_rank, *best_dist)
                    }
                };
                if replace {
                    best = Some((rank, weight_dist, Arc::clone(&data), face_index));
                }
            }
        }
        if let Some((_, _, bytes, face_index)) = best {
            return Some((bytes, face_index));
        }
    }
    None
}

#[cfg(test)]
impl Fonts {
    /// Test observation for sharing regressions: both handles alias the
    /// immutable font byte buffers and every Arc-owned derived cache, and
    /// carry the same resource stamp.
    pub(crate) fn shares_font_allocations(&self, other: &Self) -> bool {
        let same_face_bytes = |faces: &BTreeMap<String, FontData>,
                               other: &BTreeMap<String, FontData>| {
            faces.len() == other.len()
                && faces.iter().all(|(id, face)| {
                    other
                        .get(id)
                        .is_some_and(|peer| Arc::ptr_eq(&face.bytes, &peer.bytes))
                })
        };
        Arc::ptr_eq(&self.data, &other.data)
            && same_face_bytes(&self.named, &other.named)
            && same_face_bytes(&self.local.faces, &other.local.faces)
            && Arc::ptr_eq(&self.outlines, &other.outlines)
            && Arc::ptr_eq(&self.text_paths, &other.text_paths)
            && Arc::ptr_eq(&self.rich_text_spans, &other.rich_text_spans)
            && Arc::ptr_eq(&self.faces, &other.faces)
            && Arc::ptr_eq(&self.shaped_runs, &other.shaped_runs)
            && Arc::ptr_eq(&self.shape_plans, &other.shape_plans)
            && Arc::ptr_eq(&self.measures, &other.measures)
            && self.resources_stamp == other.resources_stamp
    }
}
