//! Logical cluster boundaries and visual spacing for shaped text.
use super::{Glyph, is_cjk_justifiable, is_default_ignorable, is_ignorable_or_control};
use futureox_design_text::GlyphInfo;

/// Coalesce display-glyph advances by their authored grapheme start. Case
/// expansions such as `ß -> SS` produce several display clusters for one
/// authored cluster; keeping them in one wrap entry prevents a line break
/// from splitting that cluster and creating overlapping source line ranges.
pub(super) fn case_cluster_advances(
    glyphs: impl Iterator<Item = (usize, f64)>,
    cap_hint: usize,
    utf16: &[usize],
    source_starts: Option<&[usize]>,
) -> Vec<(usize, f64)> {
    let Some(source_starts) = source_starts else {
        return futureox_design_text::wrap::coalesce_cluster_advances(glyphs, cap_hint);
    };
    let mut groups: Vec<(usize, f64)> = Vec::with_capacity(cap_hint);
    let mut indices: rustc_hash::FxHashMap<usize, usize> = rustc_hash::FxHashMap::default();
    for (byte, advance) in glyphs {
        let raw_offset = utf16.get(byte).copied().unwrap_or(0);
        let key = source_starts.get(raw_offset).copied().unwrap_or(raw_offset);
        if let Some(index) = indices.get(&key).copied() {
            let group = &mut groups[index];
            group.0 = group.0.min(byte);
            group.1 += advance;
        } else {
            indices.insert(key, groups.len());
            groups.push((byte, advance));
        }
    }
    groups.sort_by_key(|group| group.0);
    let mut entries: Vec<(usize, f64)> = Vec::with_capacity(groups.len());
    for (byte, advance) in groups {
        if let Some(last) = entries.last_mut().filter(|last| last.0 == byte) {
            last.1 += advance;
        } else {
            entries.push((byte, advance));
        }
    }
    entries
}

/// A visible first scalar rules out both a lone tab and an entirely
/// ignorable cluster. Build the logical byte index only on the slow path.
pub(super) fn special_cluster(
    text: &str,
    infos: &[GlyphInfo],
    byte: usize,
    boundaries: &mut Option<Vec<usize>>,
) -> (bool, bool) {
    let start = byte.min(text.len());
    if !text[start..]
        .chars()
        .next()
        .is_some_and(is_ignorable_or_control)
    {
        return (false, false);
    }
    let offsets = boundaries.get_or_insert_with(|| {
        let mut offsets: Vec<_> = infos.iter().map(|info| info.cluster as usize).collect();
        offsets.sort_unstable();
        offsets.dedup();
        offsets
    });
    let end = offsets
        .get(offsets.partition_point(|offset| *offset <= start))
        .copied()
        .unwrap_or(text.len())
        .min(text.len());
    let cluster = &text[start..end];
    let tab = cluster == "\t";
    let invisible = !tab
        && cluster
            .chars()
            .all(|c| (c.is_control() && c != '\t') || is_default_ignorable(c));
    (tab, invisible)
}

/// Each run of equal UTF-16 offsets ends at the next larger offset, even for
/// right-to-left text. Mixed visual order requires a logical index.
pub(super) fn assign_ends(glyphs: &mut [Glyph], end: usize) {
    let Some(first) = glyphs.first() else { return };
    let descending = glyphs
        .last()
        .is_some_and(|last| last.cluster < first.cluster);
    let ordered = if descending {
        assign_ordered(glyphs.iter_mut(), end)
    } else {
        assign_ordered(glyphs.iter_mut().rev(), end)
    };
    if ordered {
        return;
    }
    let mut boundaries: Vec<_> = glyphs.iter().map(|g| g.cluster).collect();
    boundaries.push(end);
    boundaries.sort_unstable();
    boundaries.dedup();
    for glyph in glyphs {
        let next = boundaries.partition_point(|point| *point <= glyph.cluster);
        glyph.cluster_end = boundaries[next.min(boundaries.len() - 1)];
    }
}

fn assign_ordered<'a>(glyphs: impl Iterator<Item = &'a mut Glyph>, end: usize) -> bool {
    let mut current = end;
    let mut next = end;
    for glyph in glyphs {
        if glyph.cluster > current {
            return false;
        }
        if glyph.cluster != current {
            next = current;
            current = glyph.cluster;
        }
        glyph.cluster_end = next;
    }
    true
}

/// Mark the last visible glyph of each visual cluster adjoining an ideograph.
/// This is a dense line-local index, consumed once in the same visual order.
pub(super) fn justification_gaps(glyphs: &[Glyph], text: &str, trimmed_end: usize) -> Vec<u64> {
    let mut bits = Vec::new();
    let mut previous: Option<(usize, bool)> = None;
    for (index, glyph) in glyphs.iter().enumerate() {
        if glyph.byte >= trimmed_end {
            continue;
        }
        let ideograph = text[glyph.byte..]
            .chars()
            .next()
            .is_some_and(is_cjk_justifiable);
        if let Some((prev, was_ideograph)) = previous {
            if glyphs[prev].cluster == glyph.cluster {
                previous = Some((index, was_ideograph || ideograph));
                continue;
            }
            if was_ideograph || ideograph {
                if bits.is_empty() {
                    bits.resize(glyphs.len().div_ceil(64), 0);
                }
                bits[prev / 64] |= 1u64 << (prev % 64);
            }
        }
        previous = Some((index, ideograph));
    }
    bits
}

#[cfg(test)]
mod tests {
    use super::{assign_ends, justification_gaps};
    use crate::font::Glyph;

    fn glyph(cluster: usize, byte: usize) -> Glyph {
        Glyph {
            cluster,
            byte,
            cluster_end: usize::MAX,
            font_id: String::new(),
            id: 0,
            size: 12.,
            weight: 400.,
            x: 0.,
            y: 0.,
            advance: 1.,
            wrap_advance: 1.,
            width_scale: 1.,
            height_scale: 1.,
            ink_offset: Default::default(),
            path_transform: None,
            rtl: false,
            vars: Vec::new(),
            skip_ink: false,
            unsafe_to_break: false,
        }
    }

    #[test]
    fn utf16_ends_match_logical_successors_in_any_visual_order() {
        // Every permutation with repetition, including partially ordered runs.
        for len in 0..=6 {
            for mut code in 0..4_usize.pow(len) {
                let mut glyphs: Vec<_> = (0..len)
                    .map(|_| {
                        let offset = [1, 3, 4, 7][code % 4];
                        code /= 4;
                        glyph(offset, 0)
                    })
                    .collect();
                assign_ends(&mut glyphs, 9);
                for g in &glyphs {
                    let next = glyphs
                        .iter()
                        .map(|item| item.cluster)
                        .filter(|&offset| offset > g.cluster)
                        .min()
                        .unwrap_or(9);
                    assert_eq!(g.cluster_end, next);
                }
            }
        }
    }

    #[test]
    fn spacing_uses_the_last_glyph_per_cluster_across_words_and_skips_hanging_space() {
        let text = "a中b ";
        let mut glyphs: Vec<_> = (0..63).map(|i| glyph(i, 0)).collect();
        glyphs.extend([glyph(63, 1), glyph(63, 1), glyph(64, 4), glyph(65, 5)]);
        assert_eq!(justification_gaps(&glyphs, text, 5), vec![1 << 62, 1]);
        assert!(justification_gaps(&glyphs[..63], text, 5).is_empty());
    }
}
