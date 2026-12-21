//! Typed mask cache keys for the native compositor.
//!
//! The previous `format!` keys allocated and hashed strings on every mask hit,
//! miss and sample plane. These fields are the exact uniform inputs consumed by
//! the area (mode 31) and analytic (mode 20) mask draws; the analytic shader
//! consumes only `p.rule == "evenodd"`, so other rule spellings collapse.
use futureox_design_kernel::math::Rect;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum MaskKey {
    Area {
        sample: u32,
        first: u32,
        count: u32,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
    },
    Analytic {
        sample: u32,
        first: u32,
        count: u32,
        evenodd: bool,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
    },
}

impl MaskKey {
    pub(crate) fn area(sample: usize, first: u32, count: u32, rect: Rect) -> Self {
        Self::Area {
            sample: sample as u32,
            first,
            count,
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
        }
    }

    pub(crate) fn analytic(
        sample: usize,
        first: u32,
        count: u32,
        evenodd: bool,
        rect: Rect,
    ) -> Self {
        Self::Analytic {
            sample: sample as u32,
            first,
            count,
            evenodd,
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_keys_distinguish_inputs_without_allocating() {
        let rect = Rect::new(1, -2, 30, 40);
        assert_eq!(MaskKey::area(1, 7, 9, rect), MaskKey::area(1, 7, 9, rect));
        assert_ne!(MaskKey::area(1, 7, 9, rect), MaskKey::area(2, 7, 9, rect));
        assert_eq!(
            MaskKey::analytic(3, 7, 9, true, rect),
            MaskKey::analytic(3, 7, 9, true, rect)
        );
        assert_ne!(
            MaskKey::analytic(3, 7, 9, true, rect),
            MaskKey::analytic(3, 7, 9, false, rect)
        );
        assert_ne!(
            MaskKey::analytic(3, 7, 9, true, rect),
            MaskKey::analytic(3, 7, 9, true, Rect::new(1, -2, 30, 41))
        );
    }
}
