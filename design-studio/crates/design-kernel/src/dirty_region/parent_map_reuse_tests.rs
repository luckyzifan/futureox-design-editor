use super::*;
use serde_json::json;

fn source() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 2, "id": "map-reuse", "name": "map-reuse",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["frame", "blur"]}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 80, "height": 60,
                "children": ["leaf"], "effects": [{"kind": "blur", "radius": 4, "visible": true, "color": "#000000"}]},
            "leaf": {"id": "leaf", "kind": "rectangle", "width": 16, "height": 20,
                "transform": [1, 0, 0, 1, 10, 10], "fills": [{"kind": "solid", "color": "#cc3366"}]},
            "blur": {"id": "blur", "kind": "frame", "width": 48, "height": 48,
                "transform": [1, 0, 0, 1, 20, 0],
                "effects": [{"kind": "background-blur", "radius": 6, "visible": true, "color": "#000000"}]}
        }
    })).unwrap()
}

fn constructions() -> usize {
    PARENT_MAP_CONSTRUCTIONS.with(|count| count.get())
}
fn reset_constructions() {
    PARENT_MAP_CONSTRUCTIONS.with(|count| count.set(0));
}

#[test]
fn bounded_patch_builds_only_its_existing_parent_map_pair() {
    let before = source();
    before.validate().unwrap();
    let mut after = before.clone();
    after.nodes.get_mut("leaf").unwrap().transform.0[4] = 14.375;
    let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
    reset_constructions();
    let damage = patch_damage(&before, &after, &patch);
    assert!(
        !damage.full,
        "this case must reach bounded background-read propagation"
    );
    assert_eq!(
        constructions(),
        2,
        "parent_index has distinct semantics and is not counted"
    );
}

#[test]
fn supplied_maps_match_owned_maps_for_background_closure_and_empty_damage() {
    let before = source();
    let mut after = before.clone();
    after.nodes.get_mut("leaf").unwrap().transform.0[4] = 14.375;
    let ops = [Op::SetTransform {
        id: "leaf".into(),
        matrix: after.nodes["leaf"].transform.0,
    }];
    let before_parents = parent_map(&before);
    let after_parents = parent_map(&after);
    for rects in [vec![[10., 10., 20., 24.]], Vec::new()] {
        let mut owned = full();
        for rect in rects {
            let bounds = [rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]];
            add_paint_rect(&mut owned, bounds);
            union_box(owned.world_bounds.as_mut().unwrap(), bounds);
        }
        let mut supplied = owned.clone();
        let owned_result = propagate_background_reads(
            &before,
            &after,
            &mut owned,
            None,
            &ops,
            &mut Default::default(),
            None,
            None,
        );
        reset_constructions();
        let supplied_result = propagate_background_reads(
            &before,
            &after,
            &mut supplied,
            None,
            &ops,
            &mut Default::default(),
            Some([&before_parents, &after_parents]),
            None,
        );
        assert_eq!(supplied_result, owned_result);
        assert_eq!(
            supplied, owned,
            "same arithmetic, activation order and output damage"
        );
        assert_eq!(
            constructions(),
            0,
            "borrowed exact maps are not reconstructed"
        );
    }
}

#[test]
fn standalone_clipped_translation_reuses_one_scoped_parent_map() {
    let document = source();
    let fonts = Fonts::new();
    reset_constructions();
    let damage = clipped_translation_damage(
        &document,
        vec![[0., 0., 30., 30.]],
        vec!["frame".into()],
        &fonts,
    );
    assert!(!damage.full);
    assert_eq!(
        constructions(),
        1,
        "before and after use the same document hierarchy"
    );
    let bounds = damage.bounds.unwrap();
    assert!(
        bounds[0] <= 0. && bounds[0] + bounds[2] >= 68.,
        "damage includes the overlapping backdrop reader: {bounds:?}"
    );
}

#[test]
fn page_parent_sentinels_are_not_replaced_by_parent_index() {
    let document = source();
    let map = parent_map(&document);
    let index = parent_index(&document);
    assert_eq!(map.get("frame"), Some(&"p"));
    assert_eq!(index.get("frame"), None);
    assert_eq!(map.get("leaf"), Some(&"frame"));
    assert_eq!(index.get("leaf"), Some(&"frame"));
}
