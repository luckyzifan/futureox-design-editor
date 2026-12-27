//! Explicit color management. Working pixels are premultiplied, extended-range
//! linear sRGB (D65) by default. Native Sketch P3 documents can opt into
//! encoded Display P3 compositing. In either space 1.0 is reference white.
//! Matrices/transfers: W3C CSS Color 4 and CSS Color HDR, BT.2100 PQ/HLG.
//! https://www.w3.org/TR/css-color-4/#color-conversion-code
//! https://www.w3.org/TR/css-color-hdr/
//! Conversion order follows Skia/skcms: unassociate, decode, transform, encode,
//! reassociate. Alpha is coverage and never receives a transfer function.
use crate::blend::Pixel;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ColorSpace {
    #[default]
    #[serde(rename = "srgb")]
    Srgb,
    #[serde(rename = "srgb-linear")]
    LinearSrgb,
    #[serde(rename = "display-p3")]
    DisplayP3,
    #[serde(rename = "display-p3-linear")]
    LinearP3,
    #[serde(rename = "rec2020")]
    Rec2020,
    #[serde(rename = "rec2100-linear")]
    LinearRec2020,
    #[serde(rename = "rec2100-pq")]
    Pq,
    #[serde(rename = "rec2100-hlg")]
    Hlg,
    #[serde(rename = "a98-rgb")]
    A98,
    #[serde(rename = "prophoto-rgb")]
    ProPhoto,
    #[serde(rename = "xyz-d50")]
    XyzD50,
    #[serde(rename = "xyz-d65")]
    XyzD65,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ColorSettings {
    pub document_space: ColorSpace,
    pub reference_white_nits: f64,
    pub peak_luminance_nits: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compositing_space: Option<ColorSpace>,
}
fn reference_white() -> f64 {
    203.
}
fn peak_white() -> f64 {
    1000.
}
impl Default for ColorSettings {
    fn default() -> Self {
        Self {
            document_space: ColorSpace::Srgb,
            reference_white_nits: reference_white(),
            peak_luminance_nits: peak_white(),
            compositing_space: None,
        }
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ToneMap {
    #[default]
    Clip,
    Reinhard,
    None,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ColorOutput {
    pub space: ColorSpace,
    #[serde(default)]
    pub tone_map: ToneMap,
}
impl Default for ColorOutput {
    fn default() -> Self {
        Self {
            space: ColorSpace::Srgb,
            tone_map: ToneMap::Clip,
        }
    }
}
type Matrix = [[f64; 3]; 3];
const SRGB: Matrix = [
    [0.4123907992659595, 0.357584339383878, 0.1804807884018343],
    [0.2126390058715104, 0.715168678767756, 0.0721923153607337],
    [0.0193308187155919, 0.119194779794626, 0.9505321522496607],
];
const P3: Matrix = [
    [0.4865709486482162, 0.2656676931690931, 0.1982172852343625],
    [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
    [0., 0.0451133818589026, 1.043944368900976],
];
const REC2020: Matrix = [
    [0.6369580483012914, 0.1446169035862083, 0.1688809751641721],
    [0.2627002120112671, 0.6779980715188708, 0.059301716469862],
    [0., 0.0280726930490874, 1.060985057710791],
];
const A98: Matrix = [
    [0.5766690429101305, 0.1855582379065463, 0.1882286462349947],
    [0.297344975250536, 0.6273635662554661, 0.0752914584939979],
    [0.0270313613864123, 0.0706888525358272, 0.9913375368376388],
];
const PROPHOTO: Matrix = [
    [0.7977666449006423, 0.1351812974005331, 0.0313477341283922],
    [0.2880748288194013, 0.711835234241873, 0.0000899369387256],
    [0., 0., 0.8251046025104601],
];
const D50_TO_D65: Matrix = [
    [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
    [-0.0283697093338637, 1.0099953980813041, 0.02104144119191732],
    [
        0.012314014864481998,
        -0.020507649298898964,
        1.330365926242124,
    ],
];
const IDENTITY: Matrix = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
fn mul(m: Matrix, v: [f64; 3]) -> [f64; 3] {
    m.map(|r| r[0] * v[0] + r[1] * v[1] + r[2] * v[2])
}
fn inverse(m: Matrix) -> Matrix {
    let [[a, b, c], [d, e, f], [g, h, i]] = m;
    let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    [
        [e * i - f * h, c * h - b * i, b * f - c * e],
        [f * g - d * i, a * i - c * g, c * d - a * f],
        [d * h - e * g, b * g - a * h, a * e - b * d],
    ]
    .map(|r| r.map(|v| v / det))
}
// Every inverse below belongs to a constant matrix. `from_working` and the
// prepared transforms are built per pixel by the exporter and the renderer,
// so the adjoint/determinant pass used to repeat per pixel; it now runs once.
static INVERSE_SRGB: LazyLock<Matrix> = LazyLock::new(|| inverse(SRGB));
static INVERSE_P3: LazyLock<Matrix> = LazyLock::new(|| inverse(P3));
static INVERSE_REC2020: LazyLock<Matrix> = LazyLock::new(|| inverse(REC2020));
static INVERSE_A98: LazyLock<Matrix> = LazyLock::new(|| inverse(A98));
static INVERSE_PROPHOTO: LazyLock<Matrix> = LazyLock::new(|| inverse(PROPHOTO));
static INVERSE_D50_TO_D65: LazyLock<Matrix> = LazyLock::new(|| inverse(D50_TO_D65));
static INVERSE_IDENTITY: LazyLock<Matrix> = LazyLock::new(|| inverse(IDENTITY));
/// Same value as `inverse(matrix(space))`, from the cached constant inverse.
fn inverse_matrix(space: ColorSpace) -> Matrix {
    match space {
        ColorSpace::Srgb | ColorSpace::LinearSrgb => *INVERSE_SRGB,
        ColorSpace::DisplayP3 | ColorSpace::LinearP3 => *INVERSE_P3,
        ColorSpace::Rec2020 | ColorSpace::LinearRec2020 | ColorSpace::Pq | ColorSpace::Hlg => {
            *INVERSE_REC2020
        }
        ColorSpace::A98 => *INVERSE_A98,
        ColorSpace::ProPhoto => *INVERSE_PROPHOTO,
        ColorSpace::XyzD50 | ColorSpace::XyzD65 => *INVERSE_IDENTITY,
    }
}
fn matrix(space: ColorSpace) -> Matrix {
    match space {
        ColorSpace::Srgb | ColorSpace::LinearSrgb => SRGB,
        ColorSpace::DisplayP3 | ColorSpace::LinearP3 => P3,
        ColorSpace::Rec2020 | ColorSpace::LinearRec2020 | ColorSpace::Pq | ColorSpace::Hlg => {
            REC2020
        }
        ColorSpace::A98 => A98,
        ColorSpace::ProPhoto => PROPHOTO,
        ColorSpace::XyzD50 | ColorSpace::XyzD65 => IDENTITY,
    }
}
fn d50(space: ColorSpace) -> bool {
    matches!(space, ColorSpace::ProPhoto | ColorSpace::XyzD50)
}
pub fn srgb_decode(v: f64) -> f64 {
    let x = v.abs();
    v.signum()
        * if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        }
}
pub fn srgb_encode(v: f64) -> f64 {
    let x = v.abs();
    v.signum()
        * if x <= 0.0031308 {
            12.92 * x
        } else {
            1.055 * x.powf(1. / 2.4) - 0.055
        }
}

/// Every `#RRGGBB` component is one of 256 binary32 values. Both tables are
/// filled with the exact scalar expressions used by the general path, so
/// callers avoid three `powf` evaluations per parsed color without any
/// approximation or change to the resulting bits.
fn srgb8_linear_lut() -> &'static [f32; 256] {
    static LUT: LazyLock<[f32; 256]> = LazyLock::new(|| {
        std::array::from_fn(|i| srgb_decode(f64::from(i as u8 as f32 / 255.)) as f32)
    });
    &LUT
}

fn srgb8_encoded_lut() -> &'static [f32; 256] {
    static LUT: LazyLock<[f32; 256]> =
        LazyLock::new(|| std::array::from_fn(|i| i as u8 as f32 / 255.));
    &LUT
}

fn parse_hex_rgb(s: &str) -> Result<[u8; 3], String> {
    if s.len() != 7
        || !s.starts_with('#')
        || !s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
    {
        return Err("Invalid color".into());
    }
    let v = u32::from_str_radix(&s[1..], 16).map_err(|_| "Invalid color".to_string())?;
    Ok([
        ((v >> 16) & 255) as u8,
        ((v >> 8) & 255) as u8,
        (v & 255) as u8,
    ])
}

/// Encoded sRGB straight RGB to encoded Display P3. Alpha is coverage and is
/// not converted. Values inside sRGB stay inside P3; this is not a second
/// compositing space.
pub fn encoded_srgb_to_display_p3(rgb: [f64; 3]) -> [f64; 3] {
    static DISPLAY_P3: LazyLock<FromWorkingTransform> =
        LazyLock::new(|| ColorSettings::default().prepare_from_working(ColorSpace::DisplayP3));
    DISPLAY_P3.apply(rgb.map(srgb_decode))
}
fn decode(v: f64, space: ColorSpace) -> f64 {
    let x = v.abs();
    let sign = v.signum();
    match space {
        ColorSpace::Srgb | ColorSpace::DisplayP3 => srgb_decode(v),
        ColorSpace::A98 => sign * x.powf(563. / 256.),
        ColorSpace::ProPhoto => {
            sign * if x <= 16. / 512. {
                x / 16.
            } else {
                x.powf(1.8)
            }
        }
        ColorSpace::Rec2020 => {
            sign * if x < 4.5 * 0.018053968510807 {
                x / 4.5
            } else {
                ((x + 0.09929682680944) / 1.09929682680944).powf(1. / 0.45)
            }
        }
        ColorSpace::Pq => {
            let p = x.powf(32. / 2523.);
            ((p - 107. / 128.).max(0.) / (2413. / 128. - 2392. / 128. * p)).powf(8192. / 1305.)
        }
        ColorSpace::Hlg => {
            if x <= 0.5 {
                x * x / 3.
            } else {
                (((x - 0.559910729529562) / 0.17883277).exp() + 0.28466892) / 12.
            }
        }
        _ => v,
    }
}
fn encode(v: f64, space: ColorSpace) -> f64 {
    let x = v.abs();
    let sign = v.signum();
    match space {
        ColorSpace::Srgb | ColorSpace::DisplayP3 => srgb_encode(v),
        ColorSpace::A98 => sign * x.powf(256. / 563.),
        ColorSpace::ProPhoto => {
            sign * if x <= 1. / 512. {
                x * 16.
            } else {
                x.powf(1. / 1.8)
            }
        }
        ColorSpace::Rec2020 => {
            sign * if x < 0.018053968510807 {
                x * 4.5
            } else {
                1.09929682680944 * x.powf(0.45) - 0.09929682680944
            }
        }
        ColorSpace::Pq => {
            let p = v.max(0.).powf(1305. / 8192.);
            ((107. / 128. + 2413. / 128. * p) / (1. + 2392. / 128. * p)).powf(2523. / 32.)
        }
        ColorSpace::Hlg => {
            if v <= 1. / 12. {
                (3. * v.max(0.)).sqrt()
            } else {
                0.17883277 * (12. * v - 0.28466892).ln() + 0.559910729529562
            }
        }
        _ => v,
    }
}
impl ColorSettings {
    pub fn validate(&self) -> Result<(), String> {
        if self.compositing_space.is_some_and(|space| {
            space != ColorSpace::DisplayP3 || self.document_space != ColorSpace::DisplayP3
        }) {
            return Err("Unsupported color compositing space".into());
        }
        if !self.reference_white_nits.is_finite()
            || !(1. ..=1000.).contains(&self.reference_white_nits)
            || !self.peak_luminance_nits.is_finite()
            || !(self.reference_white_nits..=10000.).contains(&self.peak_luminance_nits)
            || 1.2 + 0.42 * (self.peak_luminance_nits / 1000.).log10() <= 0.
        {
            return Err("Invalid reference white / peak luminance".into());
        }
        Ok(())
    }
    pub fn uses_encoded_p3(&self) -> bool {
        self.compositing_space == Some(ColorSpace::DisplayP3)
    }

    /// Straight source components in the document's working representation.
    pub fn to_working(&self, rgb: [f64; 3], space: ColorSpace) -> [f64; 3] {
        if self.uses_encoded_p3() && space == ColorSpace::DisplayP3 {
            return rgb;
        }
        self.linear_srgb_to_working(self.to_linear_srgb(rgb, space))
    }

    pub fn linear_srgb_to_working(&self, rgb: [f64; 3]) -> [f64; 3] {
        if self.uses_encoded_p3() {
            mul(*INVERSE_P3, mul(SRGB, rgb)).map(srgb_encode)
        } else {
            rgb
        }
    }

    fn to_linear_srgb(&self, rgb: [f64; 3], space: ColorSpace) -> [f64; 3] {
        if space == ColorSpace::LinearSrgb {
            return rgb;
        }
        if space == ColorSpace::Srgb {
            return rgb.map(srgb_decode);
        }
        let mut v = rgb.map(|c| decode(c, space));
        if space == ColorSpace::Pq {
            v = v.map(|c| c * 10000. / self.reference_white_nits);
        }
        if space == ColorSpace::Hlg {
            let y = mul(REC2020, v)[1].max(0.);
            let gamma = 1.2 + 0.42 * (self.peak_luminance_nits / 1000.).log10();
            let gain = if y > 0. {
                y.powf(gamma - 1.) * self.peak_luminance_nits / self.reference_white_nits
            } else {
                0.
            };
            v = v.map(|c| c * gain);
        }
        let mut xyz = mul(matrix(space), v);
        if d50(space) {
            xyz = mul(D50_TO_D65, xyz);
        }
        mul(*INVERSE_SRGB, xyz)
    }
    pub fn prepare_from_working(&self, space: ColorSpace) -> FromWorkingTransform {
        FromWorkingTransform {
            settings: *self,
            space,
            from_encoded_p3: self.uses_encoded_p3().then(|| *INVERSE_SRGB),
            destination: if matches!(space, ColorSpace::Srgb | ColorSpace::LinearSrgb) {
                IDENTITY
            } else {
                inverse_matrix(space)
            },
            adaptation: if d50(space) {
                *INVERSE_D50_TO_D65
            } else {
                IDENTITY
            },
            hlg_gamma: if space == ColorSpace::Hlg {
                1.2 + 0.42 * (self.peak_luminance_nits / 1000.).log10()
            } else {
                0.
            },
        }
    }
    /// Frame-owned exact source-to-working transform. Fixed matrices and HDR
    /// constants are prepared once; the per-pixel path keeps the original
    /// multiply order so every f64 bit matches `to_working`.
    pub fn prepare_to_working(&self, space: ColorSpace) -> ToWorkingTransform {
        let encoded_p3 = self.uses_encoded_p3();
        ToWorkingTransform {
            settings: *self,
            space,
            encoded_p3,
            inverse_p3: if encoded_p3 { *INVERSE_P3 } else { IDENTITY },
            inverse_srgb: *INVERSE_SRGB,
            matrix_space: matrix(space),
            d50: d50(space),
            hlg_gamma: if space == ColorSpace::Hlg {
                1.2 + 0.42 * (self.peak_luminance_nits / 1000.).log10()
            } else {
                0.
            },
        }
    }
    pub fn from_working(&self, rgb: [f64; 3], space: ColorSpace) -> [f64; 3] {
        self.prepare_from_working(space).apply(rgb)
    }
    /// Working-space components before premultiplication. GPU material
    /// constants must not be reconstructed by dividing a rounded Pixel by alpha.
    pub fn parse_straight(&self, s: &str) -> Result<[f32; 4], String> {
        if !self.uses_encoded_p3()
            && s.len() == 7
            && s.starts_with('#')
            && matches!(
                self.document_space,
                ColorSpace::Srgb | ColorSpace::LinearSrgb
            )
        {
            let [r, g, b] = parse_hex_rgb(s)?;
            let lut = if self.document_space == ColorSpace::Srgb {
                srgb8_linear_lut()
            } else {
                srgb8_encoded_lut()
            };
            return Ok([
                lut[usize::from(r)],
                lut[usize::from(g)],
                lut[usize::from(b)],
                1.,
            ]);
        }
        let (space, components, alpha) = parse(s, self.document_space)?;
        let rgb = self.to_working(components, space);
        if rgb.iter().any(|v| !v.is_finite() || v.abs() > 65504.) {
            return Err("Color exceeds finite float16 working range".into());
        }
        Ok([rgb[0] as f32, rgb[1] as f32, rgb[2] as f32, alpha as f32])
    }
    /// Straight, bounded encoded components for APIs exposing SDR RGB and alpha separately.
    /// Use the renderer color transform rather than silently substituting black for a tagged space.
    pub fn project_bounded_sdr_color(
        &self,
        input: &str,
        target: ColorSpace,
    ) -> Result<[f32; 4], String> {
        if !matches!(target, ColorSpace::Srgb | ColorSpace::DisplayP3) {
            return Err("Expected an sRGB or Display P3 output profile".into());
        }
        self.validate()?;
        let [r, g, b, alpha] = self.parse_straight(input)?;
        let encoded = self.from_working([r as f64, g as f64, b as f64], target);
        if encoded.iter().any(|x| !x.is_finite()) {
            return Err("Color projection produced non-finite components".into());
        }
        Ok([
            encoded[0].clamp(0., 1.) as f32,
            encoded[1].clamp(0., 1.) as f32,
            encoded[2].clamp(0., 1.) as f32,
            alpha,
        ])
    }

    pub fn parse(&self, s: &str, opacity: f32) -> Result<Pixel, String> {
        let c = self.parse_straight(s)?;
        Ok(Pixel::rgba(c[0], c[1], c[2], c[3] * opacity))
    }
    pub fn prepare_output(&self, output: ColorOutput) -> OutputTransform {
        OutputTransform {
            transform: self.prepare_from_working(output.space),
            output,
        }
    }
    pub fn output(&self, pixel: Pixel, output: ColorOutput) -> [f32; 4] {
        self.prepare_output(output).apply(pixel)
    }
}
/// Frame-owned exact transform. Keep the separate matrix multiplies in their
/// original order: composing matrices or approximating transfer curves would
/// change rounding. No inverse or allocation occurs in the per-pixel path.
#[derive(Clone, Copy)]
pub struct ToWorkingTransform {
    settings: ColorSettings,
    space: ColorSpace,
    encoded_p3: bool,
    inverse_p3: Matrix,
    inverse_srgb: Matrix,
    matrix_space: Matrix,
    d50: bool,
    hlg_gamma: f64,
}
impl ToWorkingTransform {
    pub fn apply(&self, rgb: [f64; 3]) -> [f64; 3] {
        if self.encoded_p3 && self.space == ColorSpace::DisplayP3 {
            return rgb;
        }
        let linear = if self.space == ColorSpace::LinearSrgb {
            rgb
        } else if self.space == ColorSpace::Srgb {
            rgb.map(srgb_decode)
        } else {
            let mut v = rgb.map(|c| decode(c, self.space));
            if self.space == ColorSpace::Pq {
                v = v.map(|c| c * 10000. / self.settings.reference_white_nits);
            }
            if self.space == ColorSpace::Hlg {
                let y = mul(REC2020, v)[1].max(0.);
                let gain = if y > 0. {
                    y.powf(self.hlg_gamma - 1.) * self.settings.peak_luminance_nits
                        / self.settings.reference_white_nits
                } else {
                    0.
                };
                v = v.map(|c| c * gain);
            }
            let mut xyz = mul(self.matrix_space, v);
            if self.d50 {
                xyz = mul(D50_TO_D65, xyz);
            }
            mul(self.inverse_srgb, xyz)
        };
        self.apply_linear_srgb(linear)
    }
    pub fn apply_linear_srgb(&self, rgb: [f64; 3]) -> [f64; 3] {
        if self.encoded_p3 {
            mul(self.inverse_p3, mul(SRGB, rgb)).map(srgb_encode)
        } else {
            rgb
        }
    }
}
#[derive(Clone, Copy)]
pub struct FromWorkingTransform {
    settings: ColorSettings,
    space: ColorSpace,
    from_encoded_p3: Option<Matrix>,
    destination: Matrix,
    adaptation: Matrix,
    /// HLG system gamma, prepared with the matrices above instead of being
    /// re-derived from a `log10` on every encoded pixel.
    hlg_gamma: f64,
}
impl FromWorkingTransform {
    pub fn apply(&self, rgb: [f64; 3]) -> [f64; 3] {
        if self.from_encoded_p3.is_some() && self.space == ColorSpace::DisplayP3 {
            return rgb;
        }
        self.encode_linear(self.linear_srgb(rgb))
    }

    fn linear_srgb(&self, rgb: [f64; 3]) -> [f64; 3] {
        self.from_encoded_p3
            .map_or(rgb, |matrix| mul(matrix, mul(P3, rgb.map(srgb_decode))))
    }

    fn encode_linear(&self, rgb: [f64; 3]) -> [f64; 3] {
        let space = self.space;
        if space == ColorSpace::LinearSrgb {
            return rgb;
        }
        if space == ColorSpace::Srgb {
            return rgb.map(srgb_encode);
        }
        let mut xyz = mul(SRGB, rgb);
        if d50(space) {
            xyz = mul(self.adaptation, xyz);
        }
        let mut v = mul(self.destination, xyz);
        if space == ColorSpace::Pq {
            v = v.map(|c| c * self.settings.reference_white_nits / 10000.);
        }
        if space == ColorSpace::Hlg {
            v = v.map(|c| {
                c * self.settings.reference_white_nits / self.settings.peak_luminance_nits
            });
            let y = mul(REC2020, v)[1].max(0.);
            let gain = if y > 0. {
                y.powf(1. / self.hlg_gamma - 1.)
            } else {
                0.
            };
            v = v.map(|c| c * gain);
        }
        v.map(|c| encode(c, space))
    }
}
#[derive(Clone, Copy)]
pub struct OutputTransform {
    transform: FromWorkingTransform,
    output: ColorOutput,
}
impl OutputTransform {
    pub fn apply(&self, p: Pixel) -> [f32; 4] {
        let out = self.output;
        let rgb = p.rgb().map(f64::from);
        // Reinhard et al. (2002), equation 4, global white-point operator.
        // https://www-old.cs.utah.edu/docs/techreports/2002/pdf/UUCS-02-001.pdf
        // No automatic exposure or local dodging/burning is implied here.
        let mut v = if out.tone_map == ToneMap::Reinhard {
            let linear = self.transform.linear_srgb(rgb);
            let y = mul(SRGB, linear)[1].max(0.);
            let white = self.transform.settings.peak_luminance_nits
                / self.transform.settings.reference_white_nits;
            let gain = (1. + y / (white * white)) / (1. + y);
            self.transform.encode_linear(linear.map(|c| c * gain))
        } else {
            self.transform.apply(rgb)
        };
        if out.tone_map != ToneMap::None {
            v = v.map(|c| c.clamp(0., 1.));
        }
        [v[0] as f32, v[1] as f32, v[2] as f32, p.0[3].clamp(0., 1.)]
    }
}
/// Supported portable CSS color() forms, with optional straight alpha. This is
/// deliberately a strict numeric subset, not a browser CSS parser.
pub fn parse(s: &str, default_space: ColorSpace) -> Result<(ColorSpace, [f64; 3], f64), String> {
    if s.len() > 256 {
        return Err("Color expression too long".into());
    }
    if s.starts_with('#') {
        let p = Pixel::hex(s, 1.)?;
        return Ok((default_space, p.rgb().map(f64::from), 1.));
    }
    let body = s
        .strip_prefix("color(")
        .and_then(|s| s.strip_suffix(')'))
        .ok_or("Expected #RRGGBB or color(space r g b / alpha)")?;
    // Tokenize like the historical `replace('/', " / ")` + `split_whitespace`
    // without allocating the normalized string and vector.
    let mut parts: [&str; 6] = [""; 6];
    let mut count = 0usize;
    let mut at = 0usize;
    while at < body.len() {
        let rest = &body[at..];
        let c = rest.chars().next().expect("index on char boundary");
        if c.is_whitespace() {
            at += c.len_utf8();
            continue;
        }
        if c == '/' {
            if count == parts.len() {
                return Err("Invalid color() components".into());
            }
            parts[count] = "/";
            count += 1;
            at += 1;
            continue;
        }
        let start = at;
        at += c.len_utf8();
        while let Some(next) = body[at..].chars().next()
            && !next.is_whitespace()
            && next != '/'
        {
            at += next.len_utf8();
        }
        if count == parts.len() {
            return Err("Invalid color() components".into());
        }
        parts[count] = &body[start..at];
        count += 1;
    }
    if count != 4 && (count != 6 || parts[4] != "/") {
        return Err("Invalid color() components".into());
    }
    let space = match parts[0] {
        "srgb" => ColorSpace::Srgb,
        "srgb-linear" => ColorSpace::LinearSrgb,
        "display-p3" => ColorSpace::DisplayP3,
        "display-p3-linear" => ColorSpace::LinearP3,
        "rec2020" => ColorSpace::Rec2020,
        "rec2100-linear" => ColorSpace::LinearRec2020,
        "rec2100-pq" => ColorSpace::Pq,
        "rec2100-hlg" => ColorSpace::Hlg,
        "a98-rgb" => ColorSpace::A98,
        "prophoto-rgb" => ColorSpace::ProPhoto,
        "xyz-d50" => ColorSpace::XyzD50,
        "xyz-d65" => ColorSpace::XyzD65,
        _ => return Err("Unsupported color space".into()),
    };
    let num = |s: &str| {
        s.parse::<f64>()
            .ok()
            .filter(|x| x.is_finite())
            .ok_or_else(|| "Invalid finite color component".to_string())
    };
    let rgb = [num(parts[1])?, num(parts[2])?, num(parts[3])?];
    let a = if count == 6 { num(parts[5])? } else { 1. };
    if !(0. ..=1.).contains(&a) || rgb.iter().any(|x| x.abs() > 65504.) {
        return Err("Color components exceed limits".into());
    }
    if matches!(space, ColorSpace::Pq | ColorSpace::Hlg)
        && rgb.iter().any(|x| !(0. ..=1.).contains(x))
    {
        return Err("PQ/HLG signals must be in [0, 1]".into());
    }
    Ok((space, rgb, a))
}
/// Encoded SDR channels, without a colour-space transform or premultiplication.
/// Explicit sRGB alpha is portable even in an unmanaged document; wide-gamut
/// and extended-range expressions must still opt into colour management.
pub fn unmanaged_straight(s: &str) -> Result<[f32; 4], String> {
    if s.len() == 7 && s.starts_with('#') {
        let [r, g, b] = parse_hex_rgb(s)?;
        let lut = srgb8_encoded_lut();
        return Ok([
            lut[usize::from(r)],
            lut[usize::from(g)],
            lut[usize::from(b)],
            1.,
        ]);
    }
    let (space, rgb, alpha) = parse(s, ColorSpace::Srgb)?;
    if space != ColorSpace::Srgb || rgb.iter().any(|v| !(0. ..=1.).contains(v)) {
        return Err("Unmanaged color requires bounded sRGB components".into());
    }
    Ok([rgb[0] as f32, rgb[1] as f32, rgb[2] as f32, alpha as f32])
}
pub fn pixel(settings: Option<ColorSettings>, s: &str, opacity: f32) -> Result<Pixel, String> {
    match settings {
        Some(c) => c.parse(s, opacity),
        None => {
            let c = unmanaged_straight(s)?;
            Ok(Pixel::rgba(c[0], c[1], c[2], c[3] * opacity))
        }
    }
}

#[cfg(test)]
mod parse_tests {
    use super::*;

    fn reference(
        s: &str,
        default_space: ColorSpace,
    ) -> Result<(ColorSpace, [f64; 3], f64), String> {
        if s.len() > 256 {
            return Err("Color expression too long".into());
        }
        if s.starts_with('#') {
            let p = Pixel::hex(s, 1.)?;
            return Ok((default_space, p.rgb().map(f64::from), 1.));
        }
        let body = s
            .strip_prefix("color(")
            .and_then(|s| s.strip_suffix(')'))
            .ok_or("Expected #RRGGBB or color(space r g b / alpha)")?;
        let normalized = body.replace('/', " / ");
        let parts: Vec<_> = normalized.split_whitespace().collect();
        if parts.len() != 4 && (parts.len() != 6 || parts[4] != "/") {
            return Err("Invalid color() components".into());
        }
        let space: ColorSpace =
            serde_json::from_value(serde_json::Value::String(parts[0].to_owned()))
                .map_err(|_| "Unsupported color space")?;
        let num = |s: &str| {
            s.parse::<f64>()
                .ok()
                .filter(|x| x.is_finite())
                .ok_or_else(|| "Invalid finite color component".to_string())
        };
        let rgb = [num(parts[1])?, num(parts[2])?, num(parts[3])?];
        let a = if parts.len() == 6 { num(parts[5])? } else { 1. };
        if !(0. ..=1.).contains(&a) || rgb.iter().any(|x| x.abs() > 65504.) {
            return Err("Color components exceed limits".into());
        }
        if matches!(space, ColorSpace::Pq | ColorSpace::Hlg)
            && rgb.iter().any(|x| !(0. ..=1.).contains(x))
        {
            return Err("PQ/HLG signals must be in [0, 1]".into());
        }
        Ok((space, rgb, a))
    }

    #[test]
    fn hex_fast_paths_match_general_color_pipeline_bits() {
        let srgb = ColorSettings::default();
        let linear = ColorSettings {
            document_space: ColorSpace::LinearSrgb,
            ..ColorSettings::default()
        };
        for i in 0_u8..=255 {
            let s = format!("#{:02x}{:02x}{:02x}", i, 255 - i, i.rotate_left(3));
            for settings in [srgb, linear] {
                let (space, components, alpha) = parse(&s, settings.document_space).unwrap();
                let working = settings.to_working(components, space);
                let expected = [
                    working[0] as f32,
                    working[1] as f32,
                    working[2] as f32,
                    alpha as f32,
                ];
                let actual = settings.parse_straight(&s).unwrap();
                assert_eq!(actual.map(f32::to_bits), expected.map(f32::to_bits));
            }
            let (_, components, _) = parse(&s, ColorSpace::Srgb).unwrap();
            let expected = [
                components[0] as f32,
                components[1] as f32,
                components[2] as f32,
                1.,
            ];
            let actual = unmanaged_straight(&s).unwrap();
            assert_eq!(actual.map(f32::to_bits), expected.map(f32::to_bits));
        }
        assert_eq!(parse_hex_rgb("#12345g").unwrap_err(), "Invalid color");
        assert!(srgb.parse_straight("#12345").is_err());
        for bad in ["#+000ff", "#-000ff", "#+12345", "#12345g", "#fff"] {
            assert!(parse_hex_rgb(bad).is_err(), "parse_hex_rgb({bad:?})");
            assert!(parse(bad, ColorSpace::Srgb).is_err(), "parse({bad:?})");
            assert!(unmanaged_straight(bad).is_err(), "unmanaged_straight({bad:?})");
            assert!(srgb.parse_straight(bad).is_err(), "parse_straight({bad:?})");
            assert!(
                srgb.project_bounded_sdr_color(bad, ColorSpace::Srgb).is_err(),
                "project_bounded_sdr_color({bad:?})"
            );
            assert!(pixel(Some(srgb), bad, 1.0).is_err(), "pixel(Some, {bad:?})");
            assert!(pixel(None, bad, 1.0).is_err(), "pixel(None, {bad:?})");
        }
        assert_eq!(parse_hex_rgb("#0000ff").unwrap(), [0, 0, 255]);
        assert_eq!(parse_hex_rgb("#0000FF").unwrap(), [0, 0, 255]);
    }

    #[test]
    fn tokenized_parse_matches_historical_parser() {
        let cases = [
            "color(srgb 1 0 0)",
            "color(display-p3 0.1 0.2 0.3 / 0.5)",
            "color(srgb 1 0 0/0.5)",
            "color(srgb 1 0 0 /0.5)",
            "color(srgb 1 0 0 / 0.5)",
            "color(srgb\u{00a0}1\t0\n0)",
            "color(srgb / 1 0 0)",
            "color(srgb 1/2 3)",
            "color(srgb 1 2 3 /?)",
            "color(srgb 1 2 3 / 0.5 extra)",
            "color(srgb 1 2 3 / / 0.5)",
            "color(unknown 1 2 3)",
            "color(unknown x y z)",
            "color(rec2100-pq 0.5 0.5 0.5)",
            "color(rec2100-pq 1.5 0 0)",
            "color(rec2100-hlg 1 0 0 / 1.5)",
            "color(xyz-d50 -1 2 3)",
            "color(srgb 1 2 3 / .5)",
            "color(srgb 1 2 3/)",
            "color(srgb 1 2 3 //)",
            "color()",
            "color(srgb)",
            "color(srgb 1 2 3 4 5 6)",
            "color(srgb 1 2 3 / 0.5 ) ",
            "color(srgb 1 2 3)",
            "color(a98-rgb NaN 0 0)",
            "color(prophoto-rgb inf 0 0)",
            "#527acc",
            "#abc",
            "not-a-color",
        ];
        for input in cases {
            let expected = reference(input, ColorSpace::Srgb)
                .map(|(s, rgb, a)| (s, rgb.map(f64::to_bits), a.to_bits()));
            let actual = parse(input, ColorSpace::Srgb)
                .map(|(s, rgb, a)| (s, rgb.map(f64::to_bits), a.to_bits()));
            assert_eq!(actual, expected, "{input}");
        }
        for space in [
            ColorSpace::Srgb,
            ColorSpace::LinearSrgb,
            ColorSpace::DisplayP3,
            ColorSpace::LinearP3,
            ColorSpace::Rec2020,
            ColorSpace::LinearRec2020,
            ColorSpace::Pq,
            ColorSpace::Hlg,
            ColorSpace::A98,
            ColorSpace::ProPhoto,
            ColorSpace::XyzD50,
            ColorSpace::XyzD65,
        ] {
            let name = serde_json::to_value(space).unwrap();
            let input = format!("color({} 0.25 0.5 0.75)", name.as_str().unwrap());
            assert_eq!(parse(&input, ColorSpace::Srgb).unwrap().0, space);
        }
        assert_eq!(
            parse("color(srgb 1 2 3 0.5)", ColorSpace::Srgb).unwrap_err(),
            "Invalid color() components"
        );
        assert_eq!(
            parse("color(unknown 1 2 3)", ColorSpace::Srgb).unwrap_err(),
            "Unsupported color space"
        );
    }
}

#[cfg(test)]
#[path = "color_prepared_tests.rs"]
mod prepared_output_tests;

#[cfg(test)]
mod page_projection_tests {
    use super::*;

    #[test]
    fn page_projection_matches_p3_controls_and_rec2020_rgba() {
        let settings = ColorSettings {
            document_space: ColorSpace::DisplayP3,
            ..ColorSettings::default()
        };
        for (input, want, a) in [
            ("#808080", 128. / 255., 1.),
            ("color(display-p3 0.55 0.55 0.55 / 0.75)", 0.55, 0.75),
            ("color(rec2020 0.5 0.5 0.5 / 0.75)", 139. / 255., 0.75),
            ("color(rec2020 0.5 0.5 0.5 / 0)", 139. / 255., 0.),
        ] {
            let rgba = settings.project_bounded_sdr_color(input, ColorSpace::DisplayP3).unwrap();
            for channel in &rgba[..3] {
                assert!((channel - want).abs() < 1. / 255., "{input}: {rgba:?}");
            }
            assert_eq!(rgba[3], a, "{input}");
        }
        assert!(settings.project_bounded_sdr_color("bad color", ColorSpace::DisplayP3).is_err());
        assert!(settings.project_bounded_sdr_color("#808080", ColorSpace::Pq).is_err());
    }
}
