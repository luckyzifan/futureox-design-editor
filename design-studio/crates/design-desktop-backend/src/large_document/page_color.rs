//! The page backing an editable material or range is owned by the session,
//! never by a renderer-supplied archive member name.
use super::*;
use futureox_design_kernel::{color::ColorSpace, interop, scene::Document};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Swatch {
    enabled: bool,
    color: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Change {
    page_id: String,
    background: String,
    value: Option<Swatch>,
}

fn read(s: &Session, p: usize) -> Result<Option<(Span, Vec<u8>)>> {
    let part = &s.parts[p];
    if !part.name.starts_with("pages/")
        || part
            .index
            .entries
            .first()
            .is_none_or(|row| row.kind != "page")
    {
        return Err(issue("This source object has no editable Sketch page"));
    }
    let entry = part.index.entry(0, &s.directory)?;
    let Some(style) = entry.fields.into_iter().find(|f| f.key == "style") else {
        return Ok(None);
    };
    let bytes = projection::read_window(s, p, style.value, 2 * 1024 * 1024)?;
    Ok(Some((style.value, bytes)))
}

fn assign(doc: &mut Document, value: Option<&Swatch>, background: &str) {
    let page = &mut doc.pages[0];
    page.background = background.into();
    if let Some(color) = value {
        let system = doc.design_system.get_or_insert_with(Default::default);
        let pages = system
            .sketch_containers
            .entry("sketchPageMetadata".into())
            .or_insert_with(|| json!({}));
        pages[&page.id]["canvasColor"] = json!(color);
        doc.schema_version = doc.schema_version.max(4);
    } else if let Some(fields) = doc
        .design_system
        .as_mut()
        .and_then(|s| s.sketch_containers.get_mut("sketchPageMetadata"))
        .and_then(|p| p.get_mut(&page.id))
        .and_then(Value::as_object_mut)
    {
        fields.remove("canvasColor");
    }
}

pub(super) fn load(s: &Session, p: usize, doc: &mut Document) -> Result<()> {
    let Some((_, bytes)) = read(s, p)? else {
        return Ok(());
    };
    let style: Value = serde_json::from_slice(&bytes).map_err(issue)?;
    let space = doc
        .color_management
        .map_or(ColorSpace::Srgb, |c| c.document_space);
    if let Some((enabled, color)) = interop::sketch_page_color(&style, space) {
        let swatch = Swatch { enabled, color };
        assign(
            doc,
            Some(&swatch),
            if enabled { &swatch.color } else { "#ffffff" },
        );
    }
    Ok(())
}

/// Emit only the style span; untouched fills, private style fields and the
/// entire cold layer array retain their source values and exact number tokens.
pub(super) fn stage(
    s: &Session,
    p: usize,
    doc: &mut Document,
    change: Change,
) -> Result<(Span, Vec<u8>)> {
    let invalid = || issue("Invalid Sketch page color edit");
    if change.page_id != doc.pages[0].id
        || change.background.len() > 256
        || change.value.as_ref().is_some_and(|c| c.color.len() > 256)
    {
        return Err(invalid());
    }
    if let Some(c) = change.value.as_ref().filter(|c| c.enabled) {
        if c.color != change.background {
            return Err(invalid());
        }
    } else if !["#ffffff", "#f5f5f5", "#eeeff3"]
        .iter()
        .any(|v| v.eq_ignore_ascii_case(&change.background))
    {
        return Err(invalid());
    }
    let source = read(s, p)?;
    let before = interop::sketch_page_style(doc, &doc.pages[0]).map_err(issue)?;
    assign(doc, change.value.as_ref(), &change.background);
    let after = interop::sketch_page_style(doc, &doc.pages[0]).map_err(issue)?;
    let Some((span, original)) = source else {
        let style = after.ok_or_else(invalid)?;
        let end = s.parts[p].index.entries[0]
            .span
            .end
            .checked_sub(1)
            .ok_or_else(invalid)?;
        return Ok((
            Span { start: end, end },
            format!(",\"style\":{style}").into_bytes(),
        ));
    };
    let mut fields: BTreeMap<String, Box<RawValue>> =
        serde_json::from_slice(&original).map_err(issue)?;
    let mut fills: Vec<Box<RawValue>> = fields
        .get("fills")
        .map(|raw| serde_json::from_str(raw.get()))
        .transpose()
        .map_err(issue)?
        .unwrap_or_default();
    if fills.len() > 1 || !fills.is_empty() && before.is_none() {
        return Err(issue(
            "Editing the page color requires a single solid Sketch page fill",
        ));
    }
    if let Some(style) = after {
        let value = &style["fills"][0];
        if let Some(fill) = fills.first_mut() {
            let previous = &before.as_ref().ok_or_else(invalid)?["fills"][0];
            let bytes = projection::raw_object_units(fill.get().as_bytes(), previous, value, None)?;
            *fill = serde_json::from_slice(&bytes).map_err(issue)?;
        } else {
            fills.push(serde_json::value::to_raw_value(value).map_err(issue)?);
        }
    } else {
        fills.clear();
    }
    fields.insert(
        "fills".into(),
        serde_json::value::to_raw_value(&fills).map_err(issue)?,
    );
    Ok((span, serde_json::to_vec(&fields).map_err(issue)?))
}
