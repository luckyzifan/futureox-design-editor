use super::*;
use std::collections::HashMap;

impl Fonts {
    /// Caret geometry at one UTF-16 offset. Offsets normally sit on grapheme
    /// boundaries (the grid `TextRun` ranges are validated against); an
    /// offset inside a grapheme snaps to that grapheme's start. A wrap
    /// boundary places the caret at the end of the earlier line.
    pub fn caret_at(&self, node: &Node, utf16_offset: usize) -> Result<Caret, String> {
        validate_node_for_layout(node)?;
        if utf16_offset > node.text.encode_utf16().count() {
            return Err("Caret offset exceeds text length".into());
        }
        let style = node.text_style.clone().unwrap_or_default();
        let vertical = style.writing_mode == "vertical";
        let wrapped = vertical_wrap_engaged(&style, node);
        let layout = if node.text_path.is_none() {
            self.node_outline_layout(node, node_wrap_limit(node), OutlineOutput::None)?
        } else {
            self.node_layout(node, node_wrap_limit(node))?
        };
        let line_index = layout
            .lines
            .partition_point(|l| l.end < utf16_offset)
            .min(layout.lines.len().saturating_sub(1));
        let Some(line) = layout.lines.get(line_index) else {
            return Ok(Caret {
                x: 0.,
                y: 0.,
                height: 0.,
                tilt: false,
            });
        };
        let glyphs: Vec<&Glyph> = layout
            .glyphs
            .iter()
            .filter(|g| line.start <= g.cluster && g.cluster < line.end)
            .collect();
        if !vertical {
            let clusters = line_caret_clusters(&glyphs);
            let covering = clusters
                .iter()
                .copied()
                .find(|c| c.cluster <= utf16_offset && utf16_offset < c.cluster_end);
            let previous = clusters
                .iter()
                .copied()
                .filter(|c| c.cluster_end <= utf16_offset)
                .max_by_key(|c| c.cluster_end);
            let x = if let Some(c) = covering {
                c.leading_x()
            } else if let Some(prev) = previous {
                prev.trailing_x()
            } else if let Some(first) = clusters.iter().copied().min_by_key(|c| c.cluster) {
                first.leading_x()
            } else {
                let rtl = style.direction == "rtl";
                match style.align.as_str() {
                    "center" => node.width / 2.,
                    "end" if !rtl => node.width,
                    "start" if rtl => node.width,
                    _ => 0.,
                }
            };
            let pose = covering
                .and_then(|c| c.pose.map(|matrix| (matrix, c.baseline_y)))
                .or_else(|| previous.and_then(|c| c.pose.map(|matrix| (matrix, c.baseline_y))))
                .or_else(|| {
                    clusters
                        .iter()
                        .min_by_key(|c| c.cluster)
                        .and_then(|c| c.pose.map(|matrix| (matrix, c.baseline_y)))
                });
            if let Some((matrix, baseline_y)) = pose {
                // Path carets sit at the glyph top along the path normal, just
                // like flat horizontal carets use the line box top.
                let ascent = line
                    .baseline_offset
                    .map(|offset| (line.height - offset).max(0.))
                    .unwrap_or_else(|| (baseline_y - line.y).max(0.));
                let p = matrix.point(crate::math::Point::new(x, baseline_y - ascent));
                return Ok(Caret {
                    x: p.x,
                    y: p.y,
                    height: line.height,
                    tilt: true,
                });
            }
            return Ok(Caret {
                x,
                y: line.y,
                height: line.height,
                tilt: false,
            });
        }
        // The covering glyph is the first whose cluster ends after the
        // offset; interior offsets of a multi-glyph cluster resolve to the
        // cluster start.
        let covering = glyphs
            .iter()
            .copied()
            .find(|g| g.cluster_end > utf16_offset);
        let anchor = covering.or_else(|| glyphs.last().copied());
        let boundary = covering.map_or_else(|| anchor.map_or(line.y, flow_end), flow_start);
        let column_x = if wrapped {
            layout.lines[..line_index].iter().map(|l| l.width).sum()
        } else {
            0.
        };
        Ok(Caret {
            x: column_x + line.width / 2.,
            y: boundary - line.width / 2.,
            height: line.width,
            tilt: anchor.is_some_and(|g| g.path_transform.is_some()),
        })
    }
    /// UTF-16 offset whose caret is nearest to a node-local point.
    /// Horizontal text selects the line by the point's y and the nearest
    /// boundary by x; vertical text scores columns on both axes (Chebyshev)
    /// because wrapped columns spread in x while unwrapped paragraphs stack
    /// in y. Offsets inside a grapheme never surface: hits resolve to
    /// cluster boundaries.
    pub fn hit_caret(&self, node: &Node, x: f64, y: f64) -> Result<usize, String> {
        validate_node_for_layout(node)?;
        if !x.is_finite() || !y.is_finite() {
            return Err("Invalid caret hit point".into());
        }
        let style = node.text_style.clone().unwrap_or_default();
        let vertical = style.writing_mode == "vertical";
        let wrapped = vertical_wrap_engaged(&style, node);
        let layout = if node.text_path.is_none() {
            self.node_outline_layout(node, node_wrap_limit(node), OutlineOutput::None)?
        } else {
            self.node_layout(node, node_wrap_limit(node))?
        };
        if layout.lines.is_empty() {
            return Ok(0);
        }
        let line_index = if vertical {
            let mut column_x = 0.;
            let mut best = (f64::INFINITY, 0);
            for (index, line) in layout.lines.iter().enumerate() {
                let left = column_x;
                if wrapped {
                    column_x += line.width;
                }
                let dx = (left - x).max(x - left - line.width).max(0.);
                let dy = (line.y - y).max(y - line.y - line.height).max(0.);
                let score = dx.max(dy);
                if score < best.0 {
                    best = (score, index);
                }
            }
            best.1
        } else {
            layout
                .lines
                .partition_point(|l| l.y + l.height <= y)
                .min(layout.lines.len() - 1)
        };
        let line = &layout.lines[line_index];
        let glyphs: Vec<&Glyph> = layout
            .glyphs
            .iter()
            .filter(|g| line.start <= g.cluster && g.cluster < line.end)
            .collect();
        if !vertical {
            let clusters = line_caret_clusters(&glyphs);
            if clusters.is_empty() {
                return Ok(line.start);
            }
            if clusters.iter().any(|c| c.pose.is_some()) {
                // Compare both cluster edges in rendered path space. A click on
                // the visible curve must not resolve against the flat baseline.
                let mut best = (f64::INFINITY, line.end);
                for c in &clusters {
                    for (offset, edge) in
                        [(c.cluster, c.leading_x()), (c.cluster_end, c.trailing_x())]
                    {
                        let p = c
                            .pose
                            .map(|matrix| matrix.point(crate::math::Point::new(edge, c.baseline_y)))
                            .unwrap_or_else(|| crate::math::Point::new(edge, line.y));
                        let distance = (p.x - x).hypot(p.y - y);
                        if distance < best.0 {
                            best = (distance, offset);
                        }
                    }
                }
                return Ok(best.1);
            }
            let mut inside: Option<(f64, usize)> = None;
            for c in &clusters {
                if c.left <= x && x <= c.right {
                    let dl = (x - c.left).abs();
                    let dr = (x - c.right).abs();
                    let (dist, offset) = if dl <= dr {
                        (dl, if c.rtl { c.cluster_end } else { c.cluster })
                    } else {
                        (dr, if c.rtl { c.cluster } else { c.cluster_end })
                    };
                    let caret_matches = clusters
                        .iter()
                        .find(|k| k.cluster <= offset && offset < k.cluster_end)
                        .map_or_else(
                            || {
                                clusters
                                    .iter()
                                    .filter(|k| k.cluster_end <= offset)
                                    .max_by_key(|k| k.cluster_end)
                                    .is_some_and(|k| (k.trailing_x() - x).abs() <= 1e-6)
                            },
                            |k| (k.leading_x() - x).abs() <= 1e-6,
                        );
                    let score = if caret_matches { dist - 1e-9 } else { dist };
                    if inside.is_none_or(|(best_d, _)| score < best_d) {
                        inside = Some((score, offset));
                    }
                }
            }
            if let Some((_, offset)) = inside {
                return Ok(offset);
            }
            let mut best = (f64::INFINITY, line.end);
            for c in &clusters {
                for (offset, pos) in [(c.cluster, c.leading_x()), (c.cluster_end, c.trailing_x())] {
                    let distance = (pos - x).abs();
                    if distance < best.0 {
                        best = (distance, offset);
                    }
                }
            }
            return Ok(best.1);
        }
        let mut best = (f64::INFINITY, line.end);
        let mut consider = |offset: usize, position: f64| {
            let distance = (position - y).abs();
            if distance < best.0 {
                best = (distance, offset);
            }
        };
        for glyph in &glyphs {
            consider(glyph.cluster, flow_start(glyph));
        }
        if let Some(last) = glyphs.last() {
            consider(line.end, flow_end(last));
        }
        Ok(best.1)
    }

    /// Distance from the current pen to the glyph ink's right edge.
    pub(super) fn glyph_ink_right(&self, glyph: &Glyph) -> f64 {
        let Ok(face) = self.face_with(&glyph.font_id, glyph.weight, &glyph.vars) else {
            return glyph.advance;
        };
        let face = face.borrow_face();
        let Some(bounds) = face.glyph_bounding_box(futureox_design_text::GlyphId16(glyph.id))
        else {
            return glyph.advance;
        };
        glyph.x + f64::from(bounds.x_max) * glyph.size / f64::from(face.units_per_em())
    }

    /// Drop lines that do not fit in a fixed text box and end the last visible
    /// line with an ellipsis. The authored string stays intact; only this
    /// layout's glyphs change, so a later width edit lays the full text out again.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn apply_ending_truncation(
        &self,
        text: &str,
        utf16: &[usize],
        size: f64,
        style: &TextStyle,
        runs: &[TextRun],
        box_width: Option<f64>,
        max_height: Option<f64>,
        max_lines: Option<usize>,
        lines: &mut Vec<TextLine>,
        line_baselines: &mut Vec<f64>,
        cap_top_trim: Option<f64>,
        glyphs: &mut Vec<Glyph>,
        list_marker_glyphs: &mut Vec<Glyph>,
        list_markers: &mut Vec<ListMarker>,
        paragraph_list_indents: &[(usize, f64)],
        height: &mut f64,
        measurement: &mut Option<TextVerticalMeasurement>,
        sketch_display_fallback: bool,
    ) -> Result<(), String> {
        if lines.is_empty() {
            return Ok(());
        }
        const EPS: f64 = 1e-3;
        let line_cap = max_lines.unwrap_or(usize::MAX).max(1);
        // The first line stays even when its box is taller than the frame.
        // Later lines stay only when the whole line box is inside the frame
        // and within `max_lines`, so overflow lines never leave a sliver.
        let mut keep = 0usize;
        for (index, line) in lines.iter().enumerate().skip(1) {
            let line_bottom = match cap_top_trim {
                Some(top_trim) => line_baselines
                    .get(index)
                    .map(|b| (*b - top_trim).max(0.))
                    .unwrap_or(line.y + line.height),
                None => line.y + line.height,
            };
            let fits_height = max_height.is_none_or(|limit| line_bottom <= limit + EPS);
            if index < line_cap && fits_height {
                keep = index;
            } else {
                break;
            }
        }
        // A single unbreakable word can overflow a fixed-width line without
        // producing a second wrapped line. Ending truncation still has to cut
        // it and add the ellipsis, exactly like a hidden later line.
        let single_line_overflow = lines.len() == keep + 1
            && box_width.is_some_and(|width| lines[keep].width > width + EPS);
        if !single_line_overflow && lines.len() <= keep + 1 {
            return Ok(());
        }
        let hidden = single_line_overflow
            || lines
                .iter()
                .skip(keep + 1)
                .any(|line| line.end > line.start)
            || lines.len() > keep + 2;
        let visible_lines = &lines[..=keep];
        // Layout emits line ranges in increasing UTF-16 order, so both ends
        // are non-decreasing: the first line whose `end` passes the cluster
        // is the only candidate. Keep the former scan for unexpected input.
        let lines_ordered = line_ranges_are_ordered(visible_lines);
        debug_assert!(
            lines_ordered,
            "ending truncation expects non-decreasing line ranges"
        );
        glyphs.retain(|glyph| {
            ending_truncation_keeps_cluster(visible_lines, lines_ordered, glyph.cluster)
        });
        lines.truncate(keep + 1);
        line_baselines.truncate(keep + 1);
        let marker_limit = lines[keep].y + lines[keep].height;
        list_markers.retain(|marker| marker.y <= marker_limit + EPS);
        list_marker_glyphs.retain(|glyph| glyph.y <= marker_limit + EPS);
        if !hidden {
            *height = marker_limit;
            return Ok(());
        }
        let line_start = lines[keep].start;
        let line_end = lines[keep].end;
        let split = glyphs
            .iter()
            .position(|glyph| line_start <= glyph.cluster && glyph.cluster < line_end)
            .unwrap_or(glyphs.len());
        let line_glyphs = glyphs.split_off(split);
        let baseline_y = line_glyphs.first().map(|glyph| glyph.y).unwrap_or_else(|| {
            let prev_offset = keep
                .checked_sub(1)
                .and_then(|prev| glyphs.last().map(|glyph| (glyph.y - lines[prev].y).max(0.)))
                .unwrap_or(size * 0.8);
            lines[keep].y + prev_offset
        });
        let origin = line_glyphs.first().map(|glyph| glyph.x).unwrap_or(0.);
        let ink_y = line_glyphs
            .first()
            .map(|glyph| glyph.ink_offset.y)
            .unwrap_or(0.);
        let start_byte = utf16
            .iter()
            .position(|&index| index == line_start)
            .unwrap_or(0);
        let paragraph_start = text[..start_byte]
            .rfind(['\n', '\r', '\u{2028}', '\u{2029}'])
            .map(|offset| {
                let ch = text[offset..].chars().next().unwrap();
                offset + ch.len_utf8()
            })
            .unwrap_or(0);
        let paragraph_end = text[start_byte..]
            .find(['\n', '\r', '\u{2028}', '\u{2029}'])
            .map(|offset| start_byte + offset)
            .unwrap_or(text.len());
        let paragraph_rtl = match style.direction.as_str() {
            "rtl" => true,
            "ltr" => false,
            _ => {
                let s = &text[paragraph_start..paragraph_end];
                !s.is_ascii()
                    && unicode_bidi::BidiInfo::new(s, None)
                        .paragraphs
                        .first()
                        .is_some_and(|p| p.level.is_rtl())
            }
        };
        let para_level = Some(if paragraph_rtl {
            unicode_bidi::Level::rtl()
        } else {
            unicode_bidi::Level::ltr()
        });
        let list_indent = paragraph_list_indents
            .iter()
            .find(|(p_start, _)| *p_start == paragraph_start)
            .map_or(0., |(_, indent)| *indent);
        let first_indent = if start_byte == paragraph_start {
            run_covering(runs, utf16[paragraph_start])
                .and_then(|run| run.paragraph.as_ref())
                .map_or(style.paragraph_indent, |p| p.indent)
        } else {
            0.
        };
        let line_align = run_covering(runs, utf16[paragraph_start])
            .and_then(|run| run.paragraph.as_ref())
            .map_or(style.align.as_str(), |p| p.align.as_str());
        // The greedy break can stop before the box is full. Ending truncation
        // keeps filling that last visible line until the ellipsis no longer fits.
        let mut shaped = self.shape(
            &text[start_byte..paragraph_end],
            start_byte,
            size,
            style,
            runs,
            utf16,
            sketch_display_fallback,
            para_level,
        )?;
        clusters::assign_ends(&mut shaped, utf16[paragraph_end]);
        let available_box = box_width.map(|w| (w - list_indent).max(0.));
        let budget = match box_width {
            Some(width) if !paragraph_rtl && line_align == "start" => (width - origin).max(0.),
            Some(width) if paragraph_rtl => (width - list_indent - first_indent.max(0.)).max(0.),
            Some(width) => (width - list_indent).max(0.),
            None => f64::MAX / 4.,
        };
        let sample = if paragraph_rtl {
            shaped.iter().min_by_key(|glyph| glyph.cluster)
        } else {
            shaped.first()
        };
        let mut ellipsis_style = style.clone();
        let ellipsis_size = sample.map(|glyph| glyph.size).unwrap_or(size);
        if let Some(glyph) = sample {
            ellipsis_style.font_id.clone_from(&glyph.font_id);
            ellipsis_style.weight = glyph.weight;
        }
        // The ellipsis ends the truncated line; never add trailing letter spacing
        // after it so right/center alignment and truncation budgets stay exact (#4952).
        ellipsis_style.letter_spacing = 0.;
        let ellipsis_text = "…";
        let mut ellipsis_utf16 = vec![0; ellipsis_text.len() + 1];
        let mut position = 0usize;
        for (byte, ch) in ellipsis_text.char_indices() {
            ellipsis_utf16[byte] = position;
            position += ch.len_utf16();
        }
        ellipsis_utf16[ellipsis_text.len()] = position;
        let mut ellipsis_glyphs = self.shape(
            ellipsis_text,
            0,
            ellipsis_size,
            &ellipsis_style,
            &[],
            &ellipsis_utf16,
            sketch_display_fallback,
            para_level,
        )?;
        // The ellipsis may hang its right side bearing. Figma's fixed box keeps
        // the visible dots inside the width and still fits the last letter.
        let ellipsis_ink = {
            let mut pen: f64 = 0.;
            let mut right: f64 = 0.;
            for glyph in &ellipsis_glyphs {
                right = right.max(pen + self.glyph_ink_right(glyph));
                pen += glyph.advance;
            }
            if right > 0. { right } else { pen }
        };
        let ellipsis_advance = ellipsis_glyphs
            .iter()
            .map(|glyph| glyph.advance)
            .sum::<f64>();
        if paragraph_rtl {
            // Keep the longest logical prefix of the RTL line that fits with the
            // ellipsis, then re-shape that prefix so Arabic contextual forms and
            // bidi visual ordering are exact, placing the ellipsis on the visual left.
            let mut logical_clusters = BTreeMap::<usize, f64>::new();
            for glyph in &shaped {
                *logical_clusters.entry(glyph.byte).or_default() += glyph.advance;
            }
            let logical_entries: Vec<(usize, f64)> = logical_clusters.into_iter().collect();
            let mut keep_count = 0usize;
            let mut acc = 0.;
            for &(_, adv) in &logical_entries {
                if acc + adv + ellipsis_ink > budget + EPS {
                    break;
                }
                acc += adv;
                keep_count += 1;
            }
            let trim_trailing_ws = |mut count: usize| -> usize {
                while count > 0 {
                    let byte = logical_entries[count - 1].0;
                    if text
                        .get(byte..)
                        .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('\t'))
                    {
                        count -= 1;
                    } else {
                        break;
                    }
                }
                count
            };
            keep_count = trim_trailing_ws(keep_count);
            let mut cut_byte = logical_entries
                .get(keep_count)
                .map_or(paragraph_end, |&(byte, _)| byte);
            let mut kept = if cut_byte > start_byte {
                self.shape(
                    &text[start_byte..cut_byte],
                    start_byte,
                    size,
                    style,
                    runs,
                    utf16,
                    sketch_display_fallback,
                    para_level,
                )?
            } else {
                Vec::new()
            };
            loop {
                let span: f64 = kept.iter().map(|g| g.advance).sum();
                if keep_count == 0 || span + ellipsis_ink <= budget + EPS {
                    break;
                }
                keep_count = trim_trailing_ws(keep_count - 1);
                cut_byte = logical_entries
                    .get(keep_count)
                    .map_or(paragraph_end, |&(byte, _)| byte);
                kept = if cut_byte > start_byte {
                    self.shape(
                        &text[start_byte..cut_byte],
                        start_byte,
                        size,
                        style,
                        runs,
                        utf16,
                        sketch_display_fallback,
                        para_level,
                    )?
                } else {
                    Vec::new()
                };
            }
            let mut kept_bounds: Vec<usize> = kept.iter().map(|g| g.cluster).collect();
            kept_bounds.push(utf16[cut_byte]);
            kept_bounds.sort_unstable();
            kept_bounds.dedup();
            for glyph in &mut kept {
                glyph.cluster_end = kept_bounds[kept_bounds
                    .partition_point(|point| *point <= glyph.cluster)
                    .min(kept_bounds.len() - 1)];
            }
            let kept_span: f64 = kept.iter().map(|g| g.advance).sum();
            let new_span = kept_span + ellipsis_advance;
            let start_x = match available_box {
                Some(avail) => match line_align {
                    "center" => (avail - first_indent - new_span) / 2.,
                    "end" => 0.,
                    _ => avail - first_indent - new_span,
                },
                None => origin,
            };
            let (cluster, cluster_end) = kept
                .iter()
                .max_by_key(|g| g.cluster)
                .map(|g| (g.cluster, g.cluster_end))
                .unwrap_or((line_start, line_start));
            let mut pen = start_x;
            for glyph in &mut ellipsis_glyphs {
                let local_x = glyph.x;
                let local_y = glyph.y;
                glyph.cluster = cluster;
                glyph.cluster_end = cluster_end;
                glyph.x = pen + local_x;
                glyph.y = baseline_y + local_y;
                if glyph.ink_offset == Point::default() {
                    glyph.ink_offset.y = ink_y;
                }
                pen += glyph.advance;
            }
            for glyph in &mut kept {
                let local_x = glyph.x;
                let local_y = glyph.y;
                glyph.x = pen + local_x;
                glyph.y = baseline_y + local_y;
                if glyph.ink_offset.y == 0. {
                    glyph.ink_offset.y = ink_y;
                }
                pen += glyph.advance;
            }
            lines[keep].end = utf16[cut_byte];
            lines[keep].width = new_span.max(0.);
            glyphs.extend(ellipsis_glyphs);
            glyphs.extend(kept);
            *height = lines[keep].y + lines[keep].height;
            if let Some(measurement) = measurement {
                if measurement.baseline_y > baseline_y {
                    measurement.baseline_y = baseline_y;
                }
            }
            return Ok(());
        }
        if !shaped
            .windows(2)
            .all(|pair| pair[0].cluster <= pair[1].cluster)
        {
            // Embedded BiDi runs reorder glyphs visually. Select the longest
            // logical prefix that fits with the ellipsis, then re-shape that
            // prefix so the visible glyphs, line range and ellipsis stay in
            // logical/visual agreement.
            let mut logical_clusters = BTreeMap::<usize, f64>::new();
            for glyph in &shaped {
                *logical_clusters.entry(glyph.byte).or_default() += glyph.advance;
            }
            let logical_entries: Vec<(usize, f64)> = logical_clusters.into_iter().collect();
            let mut keep_count = 0usize;
            let mut acc = 0.;
            for &(_, adv) in &logical_entries {
                if acc + adv + ellipsis_ink > budget + EPS {
                    break;
                }
                acc += adv;
                keep_count += 1;
            }
            let trim_trailing_ws = |mut count: usize| -> usize {
                while count > 0 {
                    let byte = logical_entries[count - 1].0;
                    if text
                        .get(byte..)
                        .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('\t'))
                    {
                        count -= 1;
                    } else {
                        break;
                    }
                }
                count
            };
            keep_count = trim_trailing_ws(keep_count);
            let mut cut_byte = logical_entries
                .get(keep_count)
                .map_or(paragraph_end, |&(byte, _)| byte);
            let mut kept = if cut_byte > start_byte {
                self.shape(
                    &text[start_byte..cut_byte],
                    start_byte,
                    size,
                    style,
                    runs,
                    utf16,
                    sketch_display_fallback,
                    para_level,
                )?
            } else {
                Vec::new()
            };
            loop {
                let span: f64 = kept.iter().map(|g| g.advance).sum();
                if keep_count == 0 || span + ellipsis_ink <= budget + EPS {
                    break;
                }
                keep_count = trim_trailing_ws(keep_count - 1);
                cut_byte = logical_entries
                    .get(keep_count)
                    .map_or(paragraph_end, |&(byte, _)| byte);
                kept = if cut_byte > start_byte {
                    self.shape(
                        &text[start_byte..cut_byte],
                        start_byte,
                        size,
                        style,
                        runs,
                        utf16,
                        sketch_display_fallback,
                        para_level,
                    )?
                } else {
                    Vec::new()
                };
            }
            clusters::assign_ends(&mut kept, utf16[cut_byte]);
            let kept_span: f64 = kept.iter().map(|g| g.advance).sum();
            let new_span = kept_span + ellipsis_advance;
            let start_x = match line_align {
                "center" => available_box
                    .map(|avail| list_indent + (avail - new_span) / 2.)
                    .unwrap_or(origin),
                "end" => available_box
                    .map(|avail| list_indent + avail - new_span)
                    .unwrap_or(origin),
                _ => origin,
            };
            let mut pen = start_x;
            for glyph in &mut kept {
                let local_x = glyph.x;
                let local_y = glyph.y;
                glyph.x = pen + local_x;
                glyph.y = baseline_y + local_y;
                if glyph.ink_offset.y == 0. {
                    glyph.ink_offset.y = ink_y;
                }
                pen += glyph.advance;
            }
            let (cluster, cluster_end) = kept
                .iter()
                .max_by_key(|g| g.cluster)
                .map(|g| (g.cluster, g.cluster_end))
                .unwrap_or((line_start, line_start));
            for glyph in &mut ellipsis_glyphs {
                let local_x = glyph.x;
                let local_y = glyph.y;
                glyph.cluster = cluster;
                glyph.cluster_end = cluster_end;
                glyph.x = pen + local_x;
                glyph.y = baseline_y + local_y;
                if glyph.ink_offset == Point::default() {
                    glyph.ink_offset.y = ink_y;
                }
                pen += glyph.advance;
            }
            lines[keep].end = utf16[cut_byte];
            lines[keep].width = new_span.max(0.);
            glyphs.extend(kept);
            glyphs.extend(ellipsis_glyphs);
            *height = lines[keep].y + lines[keep].height;
            if let Some(measurement) = measurement {
                if measurement.baseline_y > baseline_y {
                    measurement.baseline_y = baseline_y;
                }
            }
            return Ok(());
        }
        let mut keep_glyphs = 0usize;
        let mut index = 0usize;
        let mut acc = 0.;
        while index < shaped.len() {
            let cluster = shaped[index].cluster;
            let mut next = index;
            let mut cluster_advance = 0.;
            while next < shaped.len() && shaped[next].cluster == cluster {
                cluster_advance += shaped[next].advance;
                next += 1;
            }
            if acc + cluster_advance + ellipsis_ink > budget + EPS {
                break;
            }
            acc += cluster_advance;
            keep_glyphs = next;
            index = next;
        }
        // Shaped glyphs follow bidi visual runs, so equal clusters need not be
        // adjacent. Record each cluster's forward first index once: it is the
        // exact index the former per-cluster `position` scan returned.
        let first_glyph_index = first_glyph_index_by_cluster(&shaped);
        while keep_glyphs > 0 {
            let cluster = shaped[keep_glyphs - 1].cluster;
            let start = first_glyph_index.get(&cluster).copied().unwrap_or(0);
            let whitespace = shaped[start..keep_glyphs].iter().all(|glyph| {
                text.get(glyph.byte..)
                    .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('\t'))
            });
            if !whitespace {
                break;
            }
            keep_glyphs = start;
        }
        let kept_span = shaped[..keep_glyphs]
            .iter()
            .map(|glyph| glyph.advance)
            .sum::<f64>();
        let new_span = kept_span + ellipsis_advance;
        let start_x = match line_align {
            "center" => available_box
                .map(|avail| list_indent + (avail - new_span) / 2.)
                .unwrap_or(origin),
            "end" => available_box
                .map(|avail| list_indent + avail - new_span)
                .unwrap_or(origin),
            _ => origin,
        };
        let mut pen = start_x;
        for glyph in &mut shaped[..keep_glyphs] {
            let local_x = glyph.x;
            let local_y = glyph.y;
            glyph.x = pen + local_x;
            glyph.y = baseline_y + local_y;
            if glyph.ink_offset.y == 0. {
                glyph.ink_offset.y = ink_y;
            }
            pen += glyph.advance;
        }
        let (cluster, cluster_end) = if keep_glyphs > 0 {
            let glyph = &shaped[keep_glyphs - 1];
            (glyph.cluster, glyph.cluster_end)
        } else {
            (line_start, line_start)
        };
        for glyph in &mut ellipsis_glyphs {
            let local_x = glyph.x;
            let local_y = glyph.y;
            glyph.cluster = cluster;
            glyph.cluster_end = cluster_end;
            glyph.x = pen + local_x;
            glyph.y = baseline_y + local_y;
            if glyph.ink_offset == Point::default() {
                glyph.ink_offset.y = ink_y;
            }
            pen += glyph.advance;
        }
        lines[keep].end = if keep_glyphs < shaped.len() {
            shaped[keep_glyphs].cluster
        } else {
            utf16[paragraph_end]
        };
        lines[keep].width = new_span.max(0.);
        shaped.truncate(keep_glyphs);
        glyphs.extend(shaped);
        glyphs.extend(ellipsis_glyphs);
        *height = lines[keep].y + lines[keep].height;
        if let Some(measurement) = measurement {
            if measurement.baseline_y > baseline_y {
                measurement.baseline_y = baseline_y;
            }
        }
        Ok(())
    }
}

/// Whether any visible line contains `cluster` as a half-open interval
/// (`start <= cluster < end`). With non-decreasing `start` and `end`, the first
/// line whose `end` exceeds the cluster is the only candidate. Fall back to the
/// full scan when a future layout does not preserve that ordering.
pub(super) fn ending_truncation_keeps_cluster(
    lines: &[TextLine],
    ordered: bool,
    cluster: usize,
) -> bool {
    if ordered {
        let index = lines.partition_point(|line| line.end <= cluster);
        lines.get(index).is_some_and(|line| line.start <= cluster)
    } else {
        lines
            .iter()
            .any(|line| line.start <= cluster && cluster < line.end)
    }
}

pub(super) fn line_ranges_are_ordered(lines: &[TextLine]) -> bool {
    lines
        .windows(2)
        .all(|pair| pair[0].start <= pair[1].start && pair[0].end <= pair[1].end)
}

/// First glyph index for every cluster in forward order. This is the index the
/// old `position` scan returned, including repeated clusters that shaping placed
/// non-contiguously in visual order. Built once, so trimming is linear.
pub(super) fn first_glyph_index_by_cluster(glyphs: &[Glyph]) -> HashMap<usize, usize> {
    let mut first = HashMap::with_capacity(glyphs.len());
    for (index, glyph) in glyphs.iter().enumerate() {
        first.entry(glyph.cluster).or_insert(index);
    }
    first
}

/// Visual cluster span on one horizontal line for direction-aware caret and hit-testing.
#[derive(Clone, Copy)]
pub(super) struct CaretCluster {
    pub(super) cluster: usize,
    pub(super) cluster_end: usize,
    pub(super) rtl: bool,
    pub(super) left: f64,
    pub(super) right: f64,
    /// Baseline used by text-path carets; the path pose already cancels the
    /// glyph baseline, so the top of the line box is not a valid path point.
    pub(super) baseline_y: f64,
    /// Text-path glyphs carry their path pose. Caret geometry and hit testing
    /// must travel with the rendered glyphs instead of the flat flow line.
    pub(super) pose: Option<crate::math::Transform>,
}
impl CaretCluster {
    pub(super) fn leading_x(self) -> f64 {
        if self.rtl { self.right } else { self.left }
    }
    pub(super) fn trailing_x(self) -> f64 {
        if self.rtl { self.left } else { self.right }
    }
}
pub(super) fn line_caret_clusters(glyphs: &[&Glyph]) -> Vec<CaretCluster> {
    let mut clusters: Vec<CaretCluster> = Vec::new();
    for glyph in glyphs {
        if let Some(last) = clusters.last_mut().filter(|c| {
            c.cluster == glyph.cluster && c.cluster_end == glyph.cluster_end && c.rtl == glyph.rtl
        }) {
            last.left = last.left.min(glyph.x);
            last.right = last.right.max(glyph.x + glyph.advance);
        } else {
            let left = glyph.x;
            let right = glyph.x + glyph.advance;
            clusters.push(CaretCluster {
                cluster: glyph.cluster,
                cluster_end: glyph.cluster_end,
                rtl: glyph.rtl,
                left: left.min(right),
                right: left.max(right),
                baseline_y: glyph.y,
                pose: glyph.path_transform,
            });
        }
    }
    clusters
}
