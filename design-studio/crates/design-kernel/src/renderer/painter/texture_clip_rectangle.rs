use super::{Coverage, Rect};

/// Replay is restricted to one axis-aligned rectangular root clip. Retain the
/// renderer's actual per-AA coverage instead of clipping to the leaf or using
/// the root's conservative integer AABB at fractional frame boundaries.
pub(super) fn texture_clip_rectangle(mask: &impl Coverage, viewport: Rect) -> Result<Rect, String> {
    let region = mask.rect().intersect(viewport);
    let mut bounds = None::<Rect>;
    let mut count = 0;
    for y in region.y..region.bottom() {
        for x in region.x..region.right() {
            match mask.at(x, y) {
                0. => (),
                1. => {
                    count += 1;
                    let pixel = Rect::new(x, y, 1, 1);
                    bounds = Some(bounds.map_or(pixel, |b| b.union(pixel)));
                }
                _ => return Err("Texture replay requires a binary rectangular parent clip".into()),
            }
        }
    }
    let result = bounds.unwrap_or(Rect::new(region.x, region.y, 0, 0));
    if result.pixels() != count {
        return Err("Texture replay parent clip is not rectangular".into());
    }
    Ok(result)
}
