use super::*;

#[test]
fn unclipped_replay_binds_the_placeholder_without_building_the_clip_atlas() {
    let placeholder = Surface {
        id: 0,
        rect: Rect::new(0, 0, 1, 1),
    };
    let atlas = Surface {
        id: 7,
        rect: Rect::new(0, 0, 1024, 1024),
    };
    let mut builds = 0;
    let bind = |clipped: bool, builds: &mut u32| {
        replay_clip_input(clipped, placeholder, || {
            *builds += 1;
            Ok(atlas)
        })
        .unwrap()
    };
    assert_eq!(bind(false, &mut builds).id, placeholder.id);
    assert_eq!(builds, 0);
    assert_eq!(bind(true, &mut builds).id, atlas.id);
    assert_eq!(builds, 1);
    assert_eq!(bind(false, &mut builds).id, placeholder.id);
    assert_eq!(builds, 1);
}
