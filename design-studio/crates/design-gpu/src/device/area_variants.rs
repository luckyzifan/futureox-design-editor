//! Byte area programs on Windows. The header is read from the exact CPU
//! mirror of the bound GPU buffer. Data can select a fixed arithmetic branch,
//! never supply shader source, compile limits or an unbounded cache key.
use super::*;

#[cfg(not(windows))]
pub(super) type Kind = ();

#[cfg(windows)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Kind {
    Rectangle,
    Intervals,
    Samples,
}

#[cfg(windows)]
#[derive(Default)]
pub(super) struct ByteMasks {
    pub(super) source: Option<String>,
    one: [OnceCell<wgpu::RenderPipeline>; 3],
    four: [OnceCell<wgpu::RenderPipeline>; 3],
}

#[cfg(windows)]
impl ByteMasks {
    pub(super) fn new(source: Option<String>) -> Self {
        Self {
            source,
            ..Default::default()
        }
    }
}

#[cfg(windows)]
fn classify(words: &[u32], first: f32) -> Option<Kind> {
    if first < 0. || first.fract() != 0. || first > 16_777_216. {
        return None;
    }
    match f32::from_bits(*words.get(first as usize * 4)?) {
        1. => Some(Kind::Rectangle),
        0. => Some(Kind::Intervals),
        3. | 4. | 5. => Some(Kind::Samples),
        _ => None,
    }
}

impl Frame<'_> {
    pub(super) fn byte_mask_kind(&self, _first: f32) -> Option<Kind> {
        #[cfg(windows)]
        if !self.floating
            && self.gpu.byte_masks.source.is_some()
            && self.gpu.compile_budget.is_none()
        {
            let resident = self.gpu.resident_curves.borrow();
            let current = resident.as_ref()?;
            if current.buffer == self.curves {
                return classify(&current.words, _first);
            }
        }
        None
    }
}

#[cfg(windows)]
pub(super) fn narrow(source: &str, kind: Kind) -> Result<String, &'static str> {
    use super::windows_program::take_block;
    const INVALID: &str = "Unexpected DX12 coverage program";
    let guard = "if(header.x==3.||header.x==4.||header.x==5.){";
    let mut result = source.to_owned();
    for (name, planes) in [
        ("fn areaCoverage(", false),
        ("fn areaPlanesFragment(", true),
    ] {
        let start = result.find(name).ok_or(INVALID)?;
        let (_, body) = result[start..].split_once('{').ok_or(INVALID)?;
        let (body, _) = take_block(body)?;
        let (prefix, cases) = body.split_once(guard).ok_or(INVALID)?;
        if !prefix.contains("let header:vec4<f32>=cvFetch(0u);") {
            return Err(INVALID);
        }
        let (samples, rest) = take_block(cases)?;
        let (plain, tail) = if planes {
            take_block(rest.trim_start().strip_prefix("else{").ok_or(INVALID)?)?
        } else {
            (rest, "")
        };
        if !samples.contains("sampleCoverageWithHeader(")
            || !plain.contains("intervalCoverage(pixel,header)")
        {
            return Err(INVALID);
        }
        let begin = start + result[start..].find('{').ok_or(INVALID)? + 1 + prefix.len();
        let end = begin + guard.len() + cases.len() - tail.len();
        let replacement = if kind == Kind::Samples {
            samples
        } else {
            plain
        }
        .to_owned();
        result.replace_range(begin..end, &replacement);
    }
    if kind != Kind::Samples {
        let start = result.find("fn intervalCoverage(").ok_or(INVALID)?;
        let at = start + result[start..].find('{').ok_or(INVALID)? + 1;
        let (body, _) = take_block(&result[at..])?;
        let (rect, spans) = take_block(
            body.trim_start()
                .strip_prefix("if(header.x==1.){")
                .ok_or(INVALID)?,
        )?;
        if !rect.contains("return cvProduct(x,y);") || !spans.contains("return clamp(sum,0.,1.);") {
            return Err(INVALID);
        }
        let replacement = if kind == Kind::Rectangle { rect } else { spans }.to_owned();
        result.replace_range(at..at + body.len(), &replacement);
    }
    Ok(result)
}

impl NativeGpu {
    fn area_slot(
        &self,
        floating: bool,
        planes: bool,
        _kind: Option<Kind>,
    ) -> &OnceCell<wgpu::RenderPipeline> {
        #[cfg(windows)]
        if let Some(kind) = _kind {
            let slots = if planes {
                &self.byte_masks.four
            } else {
                &self.byte_masks.one
            };
            return &slots[kind as usize];
        }
        if planes {
            &self.area_planes
        } else if floating {
            &self.area
        } else {
            &self.byte_area
        }
    }
    pub(super) fn area_pipeline(
        &self,
        floating: bool,
        kind: Option<Kind>,
    ) -> Result<&wgpu::RenderPipeline, String> {
        let slot = self.area_slot(floating, false, kind);
        if let Some(pipeline) = slot.get() {
            return Ok(pipeline);
        }
        let started = self.begin_lazy_compile()?;
        let (module, pixel) = self.area_stages(false, kind)?;
        let pipeline = vector_pipeline_stages(
            &self.device,
            &module,
            pixel.as_ref(),
            &self.area_module.1,
            VectorPipelineOptions {
                solid: false,
                over: false,
                format: if floating {
                    wgpu::TextureFormat::Rgba32Float
                } else {
                    wgpu::TextureFormat::Rgba8Unorm
                },
                area: true,
                exact_mode: None,
                cache: self.pso_handle(),
            },
        );
        self.finish_lazy_compile(if floating { "area_float" } else { "area_byte" }, started);
        self.check_errors()?;
        Ok(slot.get_or_init(|| pipeline))
    }

    pub(super) fn area_planes_pipeline(
        &self,
        kind: Option<Kind>,
    ) -> Result<&wgpu::RenderPipeline, String> {
        let slot = self.area_slot(false, true, kind);
        if let Some(pipeline) = slot.get() {
            return Ok(pipeline);
        }
        let started = self.begin_lazy_compile()?;
        let (module, pixel) = self.area_stages(true, kind)?;
        let pipeline = create_planes_entry(
            &self.device,
            (&module, pixel.as_ref()),
            &self.area_module.1,
            "areaQuad",
            "areaPlanesFragment",
            false,
            None,
            self.pso_handle(),
        );
        self.finish_lazy_compile("area_planes_byte", started);
        self.check_errors()?;
        Ok(slot.get_or_init(|| pipeline))
    }
}
#[cfg(all(windows, test))]
#[test]
fn exact_area_variants_keep_the_guard_and_the_selected_arithmetic() {
    let (_, source, _) = windows_program::sources(true, Some("fxc"), false).unwrap();
    for kind in [Kind::Rectangle, Kind::Intervals, Kind::Samples] {
        let shader = narrow(&source, kind).unwrap();
        let parsed = naga::front::wgsl::parse_str(&shader).unwrap();
        naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::all(),
        )
        .validate(&parsed)
        .unwrap();
        for name in ["fn areaCoverage(", "fn areaPlanesFragment("] {
            let (_, body) = shader.split_once(name).unwrap();
            let (body, _) = windows_program::take_block(body.split_once('{').unwrap().1).unwrap();
            assert!(body.contains("header.z") && body.contains("header.w"));
            assert_eq!(
                body.contains("sampleCoverageWithHeader("),
                kind == Kind::Samples
            );
            assert_eq!(
                body.contains("intervalCoverage(pixel,header)"),
                kind != Kind::Samples
            );
        }
    }
    assert!(
        narrow(
            &source.replace("header.x==3.", "header.x==9."),
            Kind::Samples
        )
        .is_err()
    );
    let words = [1.0f32.to_bits(), 0, 0, 0, 4.0f32.to_bits()];
    assert_eq!(classify(&words, 0.), Some(Kind::Rectangle));
    assert_eq!(classify(&words, 1.), Some(Kind::Samples));
    for bad in [-1., 0.5, 2., f32::NAN, f32::INFINITY] {
        assert!(classify(&words, bad).is_none());
    }
    assert!(classify(&[2.0f32.to_bits()], 0.).is_none());
}
