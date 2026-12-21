//! Document JSON boundary costs by node count: decode, encode and a structural
//! patch, whose byte admission counts the whole document. Compare rows on an
//! idle machine; absolute numbers are specific to the machine.
use futureox_design_kernel::{
    editing::{DocumentEditor, DocumentPatch},
    scene::Document,
};
use std::{collections::BTreeMap, time::Instant};

fn node(id: String) -> serde_json::Value {
    serde_json::json!({"id":id,"kind":"rectangle","width":100,"height":100})
}

fn document_json(count: usize) -> String {
    let nodes: BTreeMap<_, _> = (0..count)
        .map(|i| {
            let id = i.to_string();
            (id.clone(), node(id))
        })
        .collect();
    serde_json::to_string(&serde_json::json!({
        "schemaVersion":2,"id":"bench","name":"bench","nodes":nodes,
        "pages":[{"id":"page","name":"Page","background":"#ffffff","children":(0..count).map(|i| i.to_string()).collect::<Vec<_>>()}]
    }))
    .unwrap()
}

/// Median of the timed runs after one untimed warm-up run.
fn median_ms(mut sample: impl FnMut() -> f64) -> f64 {
    let mut samples = Vec::new();
    for run in 0..11 {
        let ms = sample();
        if run > 0 {
            samples.push(ms);
        }
    }
    samples.sort_by(f64::total_cmp);
    samples[samples.len() / 2]
}

fn timed(run: impl FnOnce()) -> f64 {
    let start = Instant::now();
    run();
    start.elapsed().as_secs_f64() * 1000.
}

/// A new child under the first page layer: a structural change, so the editor
/// leaves its incremental property path and byte admission counts the document.
fn structural_patch(document: &Document) -> DocumentPatch {
    let mut parent = serde_json::to_value(&document.nodes["0"]).unwrap();
    parent["children"] = serde_json::json!(["added"]);
    DocumentPatch {
        nodes: BTreeMap::from([
            (
                "0".to_owned(),
                Some(serde_json::from_value(parent).unwrap()),
            ),
            (
                "added".to_owned(),
                Some(serde_json::from_value(node("added".to_owned())).unwrap()),
            ),
        ]),
        fields: BTreeMap::new(),
    }
}

fn main() {
    for count in [1_000, 10_000, 50_000] {
        let json = document_json(count);
        let document: Document = serde_json::from_str(&json).unwrap();
        let decode_ms = median_ms(|| timed(|| drop(serde_json::from_str::<Document>(&json).unwrap())));
        let encode_ms = median_ms(|| timed(|| drop(serde_json::to_string(&document).unwrap())));
        // Every run needs an editor that has not applied the patch yet.
        let structural_ms = median_ms(|| {
            let mut editor = DocumentEditor::new(document.clone()).unwrap();
            let patch = structural_patch(&document);
            timed(|| drop(editor.apply(editor.revision(), patch).unwrap()))
        });
        println!(
            "nodes={count} document_bytes={} decode_median_ms={decode_ms:.3} encode_median_ms={encode_ms:.3} structural_patch_median_ms={structural_ms:.3}",
            json.len()
        );
    }
}
