pub(super) fn parse_cubic_bezier(text: &str) -> Option<[f64; 4]> {
    let body = text.strip_prefix("cubic-bezier(")?.strip_suffix(')')?;
    let mut parts = body.split(',');
    let points = [
        parts.next()?.trim().parse::<f64>().ok()?,
        parts.next()?.trim().parse::<f64>().ok()?,
        parts.next()?.trim().parse::<f64>().ok()?,
        parts.next()?.trim().parse::<f64>().ok()?,
    ];
    if parts.next().is_some()
        || !points.iter().all(|value| value.is_finite())
        || !(0. ..=1.).contains(&points[0])
        || !(-10. ..=10.).contains(&points[1])
        || !(0. ..=1.).contains(&points[2])
        || !(-10. ..=10.).contains(&points[3])
    {
        return None;
    }
    Some(points)
}

/// Local prototype easing name -> Kiwi `EasingType` and optional cubic points.
pub(super) fn transition_wire(
    curve: Option<&str>,
) -> Option<(&'static str, Option<[f64; 4]>)> {
    Some(match curve {
        None | Some("linear") => ("LINEAR", None),
        Some("ease-in") => ("IN_CUBIC", None),
        Some("ease-out") => ("OUT_CUBIC", None),
        Some("ease-in-out") => ("INOUT_CUBIC", None),
        Some("spring") => ("SPRING", None),
        Some("gentle-spring") => ("GENTLE_SPRING", None),
        Some("quick-spring") => ("SPRING_PRESET_ONE", None),
        Some("bouncy-spring") => ("SPRING_PRESET_TWO", None),
        Some("slow-spring") => ("SPRING_PRESET_THREE", None),
        Some("custom-spring") => ("CUSTOM_SPRING", None),
        Some(curve) => ("CUSTOM_CUBIC", Some(parse_cubic_bezier(curve)?)),
    })
}
