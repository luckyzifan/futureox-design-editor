use super::*;
use serde_json::json;

type Decorate = fn(&mut Document);
type Edit = fn(&mut Document);

/// Page `p` holding `a` (x = 10..70, y = 10..50) and `b` (x = 120..180).
fn scene(decorate: Decorate) -> Document {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 20, "id": "facts", "name": "facts",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a", "b"]}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "width": 60, "height": 40,
                  "transform": [1, 0, 0, 1, 10, 10], "fills": [{"kind": "solid", "color": "#4477dd"}]},
            "b": {"id": "b", "kind": "rectangle", "width": 60, "height": 40,
                  "transform": [1, 0, 0, 1, 120, 10], "fills": [{"kind": "solid", "color": "#44aa77"}]}
        }
    })).unwrap();
    decorate(&mut doc);
    doc
}

fn plain(_: &mut Document) {}

/// An ordinary effect: not a backdrop, so it revokes no proof.
fn shadow(doc: &mut Document) {
    doc.nodes.get_mut("a").unwrap().effects = serde_json::from_value(json!([
        {"kind": "shadow", "radius": 4, "x": 2, "y": 3, "color": "#000000"}
    ]))
    .unwrap();
}

/// `count` backdrop readers, `spacing` apart, each spanning the page width.
fn add_blurs(doc: &mut Document, count: usize, spacing: f64) {
    for index in 0..count {
        let id = format!("lens{index}");
        doc.nodes.insert(
            id.clone(),
            serde_json::from_value(json!({
                "id": id, "kind": "rectangle", "width": 240, "height": 60,
                "transform": [1, 0, 0, 1, 0, index as f64 * spacing],
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                "effects": [{"kind": "background-blur", "radius": 8, "color": "#000000"}]
            }))
            .unwrap(),
        );
        doc.pages[0].children.push(id);
    }
}

fn blur(doc: &mut Document) {
    add_blurs(doc, 1, 0.);
}

fn glass(doc: &mut Document) {
    blur(doc);
    let effect = &mut doc.nodes.get_mut("lens0").unwrap().effects[0];
    effect.kind = "glass".into();
    effect.amount = 2.;
}

fn connector(doc: &mut Document) {
    doc.nodes.insert(
        "wire".into(),
        serde_json::from_value(json!({
            "id":"wire","kind":"rectangle","width":60.,"height":4.,
            "transform":[1.,0.,0.,1.,200.,200.],
            "connector":{"from":{"point":{"x":10.,"y":10.},"nodeId":"a"},
                         "to":{"point":{"x":90.,"y":10.},"nodeId":"b"},"style":"straight"}
        }))
        .unwrap(),
    );
    doc.pages[0].children.push("wire".into());
}

/// One of each dependency: a connector, a glass lens and a blur lens.
fn everything(doc: &mut Document) {
    connector(doc);
    add_blurs(doc, 2, 300.);
    let effect = &mut doc.nodes.get_mut("lens0").unwrap().effects[0];
    effect.kind = "glass".into();
    effect.amount = 2.;
}

/// A node consuming `a` as a pattern source.
fn pattern(doc: &mut Document) {
    doc.nodes.insert(
        "swatch".into(),
        serde_json::from_value(json!({
            "id":"swatch","kind":"rectangle","width":40,"height":40,
            "transform":[1,0,0,1,220,80],
            "fills":[{"kind":"pattern","color":"#ffffff","sourceNodeId":"a"}]
        }))
        .unwrap(),
    );
    doc.pages[0].children.push("swatch".into());
}

fn edits() -> Vec<(&'static str, Edit)> {
    let translate: Edit = |doc| doc.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
    let resize: Edit = |doc| doc.nodes.get_mut("a").unwrap().width += 10.;
    let fill: Edit = |doc| doc.nodes.get_mut("a").unwrap().fills[0].color = "#aa3366".into();
    let shadow_edit: Edit = shadow;
    let add_blur: Edit = |doc| {
        doc.nodes.get_mut("b").unwrap().effects = serde_json::from_value(
            json!([{"kind":"background-blur","radius":8,"color":"#000000"}]),
        )
        .unwrap();
    };
    // A validated removal takes the node out of the page graph as well;
    // a document that still lists a missing child is not an input the
    // Engine can produce (see the note on `no_background_blurs`).
    let remove: Edit = |doc| {
        drop(doc.nodes.remove("a"));
        doc.pages[0].children.retain(|id| id != "a");
    };
    let insert: Edit = |doc| {
        doc.nodes.insert(
            "c".into(),
            serde_json::from_value(json!({
                "id":"c","kind":"rectangle","width":30,"height":30,
                "transform":[1,0,0,1,50,50],"fills":[{"kind":"solid","color":"#aa3366"}]
            }))
            .unwrap(),
        );
        doc.pages[0].children.push("c".into());
    };
    vec![
        ("translate", translate),
        ("resize", resize),
        ("fill", fill),
        ("shadow", shadow_edit),
        ("add blur", add_blur),
        ("remove", remove),
        ("insert", insert),
    ]
}

/// Keep only the proofs selected by `mask`, so every gate is also exercised
/// on its own.
fn masked(facts: DamageFacts, mask: u8) -> DamageFacts {
    DamageFacts {
        no_connectors: facts.no_connectors && mask & 1 != 0,
        no_glass: facts.no_glass && mask & 2 != 0,
        no_background_blurs: facts.no_background_blurs && mask & 4 != 0,
        no_patterns: facts.no_patterns && mask & 8 != 0,
        no_repeats: facts.no_repeats && mask & 16 != 0,
    }
}

#[test]
fn proofs_of_absence_never_change_an_answer() {
    let fonts = Fonts::new();
    let scenes: [(&str, Decorate); 7] = [
        ("plain", plain),
        ("shadow", shadow),
        ("connector", connector),
        ("blur", blur),
        ("glass", glass),
        ("everything", everything),
        ("pattern", pattern),
    ];
    for (name, decorate) in scenes {
        let before = scene(decorate);
        let exact = DamageFacts::of_document(&before);
        for (edit, apply) in edits() {
            let mut after = before.clone();
            apply(&mut after);
            let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
            assert_eq!(
                exact.admitting_patch(&patch),
                DamageFacts::of_document(&after),
                "{name} / {edit}: the nodes a patch installs are its whole change to the facts"
            );
            let reference = patch_damage_with_fonts(&before, &after, &patch, &fonts);
            for mask in 0..32 {
                let facts = masked(exact.admitting_patch(&patch), mask);
                assert_eq!(
                    patch_damage_indexed(&before, &after, &patch, &fonts, facts),
                    reference,
                    "{name} / {edit} / two revisions / mask {mask}"
                );
            }
            // One revision on both sides.
            let same = patch_damage_with_fonts(&before, &before, &patch, &fonts);
            for mask in 0..32 {
                let facts = masked(exact, mask);
                assert_eq!(
                    patch_damage_indexed(&before, &before, &patch, &fonts, facts),
                    same,
                    "{name} / {edit} / one revision / mask {mask}"
                );
            }
            assert_eq!(
                resolved_material_damage_indexed(&before, &patch, &fonts, exact),
                resolved_material_damage(&before, &patch, &fonts),
                "{name} / {edit} / resolved material"
            );
        }
    }
}

#[test]
fn one_revision_keeps_the_reader_budget_of_two() {
    let fonts = Fonts::new();
    for count in [0usize, 1, 255, 256, 257, 300, 512, 513, 600] {
        let mut before = scene(plain);
        add_blurs(&mut before, count, 90.);
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
        let two = patch_damage_with_fonts(&before, &after, &patch, &fonts);
        let one = resolved_material_damage(&before, &patch, &fonts);
        // Two traversals of the same readers used to fill one 512-candidate
        // budget; the single traversal keeps the half it used to fill.
        assert_eq!(one.full, count >= 257, "{count} readers");
        assert_eq!(
            (one.full, one.reason),
            (two.full, two.reason),
            "{count} readers"
        );
    }
}

#[test]
fn pattern_consumer_edits_match_the_general_path() {
    let fonts = Fonts::new();
    let before = scene(pattern);
    let exact = DamageFacts::of_document(&before);
    assert!(!exact.no_patterns);
    let edits: [(&str, Edit); 2] = [
        ("source translate", |doc| {
            doc.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        }),
        ("consumer fill", |doc| {
            doc.nodes.get_mut("swatch").unwrap().fills[0].color = "#112233".into();
        }),
    ];
    for (name, apply) in edits {
        let mut after = before.clone();
        apply(&mut after);
        let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
        let facts = exact.admitting_patch(&patch);
        assert!(!facts.no_patterns, "{name}");
        let reference = patch_damage_with_fonts(&before, &after, &patch, &fonts);
        let indexed = patch_damage_indexed(&before, &after, &patch, &fonts, facts);
        assert_eq!(indexed, reference, "{name}");
        assert_eq!(
            indexed,
            patch_damage_indexed(&before, &after, &patch, &fonts, DamageFacts::UNKNOWN),
            "{name}"
        );
        assert!(!indexed.full, "{name}");
        let [x, _, width, _] = indexed.bounds.unwrap();
        assert!(x + width >= 260., "{name}: pattern consumer stays painted");
    }
    // Installing the first pattern consumer revokes the proof for the patch.
    let mut after = scene(plain);
    let patch = {
        let before = after.clone();
        pattern(&mut after);
        crate::editing::DocumentPatch::between(&before, &after).unwrap()
    };
    let facts = DamageFacts::of_document(&scene(plain)).admitting_patch(&patch);
    assert!(!facts.no_patterns);
    assert_eq!(
        patch_damage_indexed(&scene(plain), &after, &patch, &fonts, facts),
        patch_damage_with_fonts(&scene(plain), &after, &patch, &fonts)
    );
}

#[test]
fn facts_agree_with_the_index() {
    let decorates: [Decorate; 7] = [plain, shadow, connector, blur, glass, everything, pattern];
    for decorate in decorates {
        let doc = scene(decorate);
        let index = crate::render_index::RenderIndex::new(&doc);
        let facts = DamageFacts::of_document(&doc);
        assert_eq!(facts.no_connectors, !index.has_connectors);
        assert_eq!(facts.no_glass, !index.has_glass_backdrop);
        assert_eq!(facts.no_background_blurs, index.background_blurs.is_empty());
    }
    assert!(!DamageFacts::of_document(&scene(pattern)).no_patterns);
    assert_eq!(
        DamageFacts::of_document(&scene(everything)),
        DamageFacts::UNKNOWN
    );
    assert_eq!(
        DamageFacts::of_document(&scene(plain)),
        DamageFacts {
            no_connectors: true,
            no_glass: true,
            no_background_blurs: true,
            no_patterns: true,
            no_repeats: true,
        }
    );
    assert!(
        DamageFacts::of_document(&scene(shadow)).no_glass,
        "an ordinary effect is not a backdrop"
    );
}
