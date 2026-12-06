//! Prepare the native render CLI request from a real Figma or Sketch file.
use futureox_design_kernel::interop::{import_fig, import_sketch_report};
use serde_json::json;
use std::{env, fs, path::PathBuf};

const WIDTH: u32 = 640;
const HEIGHT: u32 = 480;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<PathBuf> = env::args_os().skip(1).map(PathBuf::from).collect();
    let [source, output] = args.as_slice() else {
        return Err("Usage: fixture_render_request INPUT.fig|INPUT.sketch REQUEST.json".into());
    };
    let bytes = fs::read(source)?;
    let extension = source.extension().and_then(|suffix| suffix.to_str());
    let document = match extension {
        Some("fig") => import_fig(&bytes)?,
        Some("sketch") => import_sketch_report(&bytes)?.document,
        _ => return Err("Expected a Figma or Sketch file".into()),
    };
    document.validate()?;
    let nodes = &document.nodes;
    let (page, root) = document
        .pages
        .iter()
        .flat_map(|page| {
            page.children
                .iter()
                .filter_map(move |id| nodes.get(id).map(|node| (page, node)))
        })
        .filter(|(_, node)| node.visible && node.width > 0. && node.height > 0.)
        .max_by_key(|(_, node)| node.children.len())
        .ok_or("No visible content on any page")?;
    let zoom = (f64::from(WIDTH - 32) / root.width)
        .min(f64::from(HEIGHT - 32) / root.height)
        .min(1.);
    let request = json!({
        "document": document,
        "options": {
            "pageId": page.id,
            "width": WIDTH,
            "height": HEIGHT,
            "view": {
                "x": 16. - root.transform.0[4] * zoom,
                "y": 16. - root.transform.0[5] * zoom,
                "zoom": zoom,
            }
        }
    });
    fs::write(output, serde_json::to_vec(&request)?)?;
    println!(
        "imported nodes={} pages={}",
        document.nodes.len(),
        document.pages.len()
    );
    Ok(())
}
