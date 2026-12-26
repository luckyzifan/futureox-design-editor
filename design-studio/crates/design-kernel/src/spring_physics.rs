//! Pure analytical damped harmonic oscillator physics for prototype spring transitions.
//!
//! Solves `m * x''(t) + c * x'(t) + k * x(t) = 0` for the displacement error
//! `e(t) = position(t) - 1.0`, starting from `position(0) = 0.0` (`e(0) = -1.0`)
//! with initial velocity `v0 = initial_velocity.unwrap_or(0.0)` toward target `1.0`.

use crate::prototype::SpringParams;

/// Minimum settling duration in milliseconds (~1 frame at 60 Hz).
pub const MIN_SETTLING_DURATION_MS: u32 = 16;
/// Maximum settling duration in milliseconds (matches `prototype::validate` cap).
pub const MAX_SETTLING_DURATION_MS: u32 = 10_000;
/// Position tolerance for settling (`|position(t) - 1.0| <= POSITION_EPSILON`).
const POSITION_EPSILON: f64 = 0.001;
/// Velocity tolerance for settling (`|velocity(t)| <= VELOCITY_EPSILON`).
const VELOCITY_EPSILON: f64 = 0.005;

fn validated_params(params: &SpringParams) -> Option<(f64, f64, f64, f64)> {
    let m = params.mass;
    let k = params.stiffness;
    let c = params.damping;
    let v0 = params.initial_velocity.unwrap_or(0.0);
    if !m.is_finite()
        || !k.is_finite()
        || !c.is_finite()
        || !v0.is_finite()
        || !(0.01..=100.0).contains(&m)
        || !(1.0..=10_000.0).contains(&k)
        || !(0.1..=1_000.0).contains(&c)
        || v0.abs() > 1e6
    {
        return None;
    }
    Some((m, k, c, v0))
}

/// Evaluate exact `(position, velocity)` at `time_sec >= 0.0` for a unit step `0 -> 1`.
/// Returns `None` for invalid/non-finite spring parameters or negative/non-finite time.
pub fn evaluate_spring(params: &SpringParams, time_sec: f64) -> Option<(f64, f64)> {
    if !time_sec.is_finite() || time_sec < 0.0 {
        return None;
    }
    let (m, k, c, v0) = validated_params(params)?;
    if time_sec == 0.0 {
        return Some((0.0, v0));
    }
    let omega0 = (k / m).sqrt();
    let zeta = c / (2.0 * (k * m).sqrt());
    let a = -1.0_f64;

    let (err, vel) = if zeta < 1.0 - 1e-6 {
        let omega_d = omega0 * (1.0 - zeta * zeta).sqrt();
        let decay = (-zeta * omega0 * time_sec).exp();
        let b = (v0 + zeta * omega0 * a) / omega_d;
        let cos_t = (omega_d * time_sec).cos();
        let sin_t = (omega_d * time_sec).sin();
        let e = decay * (a * cos_t + b * sin_t);
        let de = decay
            * ((b * omega_d - zeta * omega0 * a) * cos_t
                - (a * omega_d + zeta * omega0 * b) * sin_t);
        (e, de)
    } else if zeta <= 1.0 + 1e-6 {
        let decay = (-omega0 * time_sec).exp();
        let b = v0 + omega0 * a;
        let e = (a + b * time_sec) * decay;
        let de = (b - omega0 * (a + b * time_sec)) * decay;
        (e, de)
    } else {
        let root = (zeta * zeta - 1.0).sqrt();
        let r1 = -omega0 * (zeta - root);
        let r2 = -omega0 * (zeta + root);
        let c1 = (v0 - r2 * a) / (r1 - r2);
        let c2 = a - c1;
        let exp1 = (r1 * time_sec).exp();
        let exp2 = (r2 * time_sec).exp();
        let e = c1 * exp1 + c2 * exp2;
        let de = c1 * r1 * exp1 + c2 * r2 * exp2;
        (e, de)
    };
    if !err.is_finite() || !vel.is_finite() {
        return None;
    }
    Some((1.0 + err, vel))
}

/// Compute the physical settling duration in milliseconds for `params`,
/// returning `None` if `params` are invalid/non-finite.
///
/// The spring is considered settled once both its remaining displacement
/// envelope and velocity stay within tolerance (`|x - 1| <= 0.001` and
/// `|v| <= 0.005`), clamped to `MIN_SETTLING_DURATION_MS..=MAX_SETTLING_DURATION_MS`.
pub fn spring_settling_duration_ms(params: &SpringParams) -> Option<u32> {
    let (m, k, c, v0) = validated_params(params)?;
    let omega0 = (k / m).sqrt();
    let zeta = c / (2.0 * (k * m).sqrt());
    let max_sec = f64::from(MAX_SETTLING_DURATION_MS) / 1000.0;

    let settled_sec = if zeta < 1.0 - 1e-6 {
        // Underdamped: exact exponential envelope for both displacement and velocity.
        let omega_d = omega0 * (1.0 - zeta * zeta).sqrt();
        let a = -1.0_f64;
        let b = (v0 + zeta * omega0 * a) / omega_d;
        let amp = a.hypot(b);
        let vel_amp = (b * omega_d - zeta * omega0 * a).hypot(a * omega_d + zeta * omega0 * b);
        let rate = zeta * omega0;
        let t_pos = if amp > POSITION_EPSILON {
            (amp / POSITION_EPSILON).ln() / rate
        } else {
            0.0
        };
        let t_vel = if vel_amp > VELOCITY_EPSILON {
            (vel_amp / VELOCITY_EPSILON).ln() / rate
        } else {
            0.0
        };
        t_pos.max(t_vel).clamp(0.0, max_sec)
    } else {
        // Critically damped or overdamped: after at most one extremum (overshoot
        // from high initial velocity), both |e(t)| and |e'(t)| decay monotonically.
        // Scan backward from max_sec in 10ms coarse steps, then refine to 1ms.
        let is_settled = |t: f64| -> bool {
            evaluate_spring(params, t).is_some_and(|(pos, vel)| {
                (pos - 1.0).abs() <= POSITION_EPSILON && vel.abs() <= VELOCITY_EPSILON
            })
        };
        if !is_settled(max_sec) {
            max_sec
        } else {
            let mut hi_ms = MAX_SETTLING_DURATION_MS;
            let mut coarse_ms = MAX_SETTLING_DURATION_MS;
            while coarse_ms >= 10 {
                let probe = coarse_ms - 10;
                if is_settled(f64::from(probe) / 1000.0) {
                    hi_ms = probe;
                    coarse_ms = probe;
                } else {
                    break;
                }
            }
            let lo_ms = hi_ms.saturating_sub(10);
            let mut best_ms = hi_ms;
            for ms in (lo_ms..=hi_ms).rev() {
                if is_settled(f64::from(ms) / 1000.0) {
                    best_ms = ms;
                } else {
                    break;
                }
            }
            f64::from(best_ms) / 1000.0
        }
    };

    let ms = (settled_sec * 1000.0).ceil();
    if !ms.is_finite() {
        return None;
    }
    let clamped = (ms as u32).clamp(MIN_SETTLING_DURATION_MS, MAX_SETTLING_DURATION_MS);
    Some(clamped)
}

#[cfg(test)]
mod tests {
    use crate::prototype::SpringParams;
    use crate::spring_physics::{
        MAX_SETTLING_DURATION_MS, MIN_SETTLING_DURATION_MS, evaluate_spring,
        spring_settling_duration_ms,
    };

    fn spring(mass: f64, stiffness: f64, damping: f64, initial_velocity: Option<f64>) -> SpringParams {
        SpringParams {
            mass,
            stiffness,
            damping,
            initial_velocity,
        }
    }

    #[test]
    fn evaluates_all_three_damping_regimes_accurately() {
        // Underdamped (gentle: zeta = 0.75)
        let gentle = spring(1.0, 100.0, 15.0, None);
        assert_eq!(evaluate_spring(&gentle, 0.0), Some((0.0, 0.0)));
        let (pos, vel) = evaluate_spring(&gentle, 2.0).unwrap();
        assert!((pos - 1.0).abs() < 1e-4, "pos={pos}");
        assert!(vel.abs() < 1e-3, "vel={vel}");

        // Critically damped (m=1, k=100, c=20 -> zeta = 1.0)
        let critical = spring(1.0, 100.0, 20.0, None);
        let (pos_c, vel_c) = evaluate_spring(&critical, 2.0).unwrap();
        assert!((pos_c - 1.0).abs() < 1e-4, "pos_c={pos_c}");
        assert!(vel_c.abs() < 1e-3, "vel_c={vel_c}");

        // Overdamped (slow: m=1, k=80, c=20 -> zeta ~ 1.118)
        let slow = spring(1.0, 80.0, 20.0, None);
        let (pos_o, vel_o) = evaluate_spring(&slow, 3.0).unwrap();
        assert!((pos_o - 1.0).abs() < 1e-4, "pos_o={pos_o}");
        assert!(vel_o.abs() < 1e-3, "vel_o={vel_o}");
    }

    #[test]
    fn settling_duration_reflects_stiffness_damping_and_initial_velocity() {
        let gentle = spring(1.0, 100.0, 15.0, None);
        let quick = spring(1.0, 300.0, 20.0, None);
        let slow = spring(1.0, 80.0, 20.0, None);
        let fast_launch = spring(1.0, 100.0, 15.0, Some(25.0));

        let d_gentle = spring_settling_duration_ms(&gentle).unwrap();
        let d_quick = spring_settling_duration_ms(&quick).unwrap();
        let d_slow = spring_settling_duration_ms(&slow).unwrap();
        let d_launch = spring_settling_duration_ms(&fast_launch).unwrap();

        assert!(d_quick < d_gentle, "quick={d_quick} gentle={d_gentle}");
        assert!(d_gentle < d_slow, "gentle={d_gentle} slow={d_slow}");
        assert!(d_launch > d_gentle, "launch={d_launch} gentle={d_gentle}");
        assert!((MIN_SETTLING_DURATION_MS..=MAX_SETTLING_DURATION_MS).contains(&d_gentle));

        // Verify the spring really is within tolerance at the reported settling time.
        for (label, sp, dur) in [
            ("gentle", &gentle, d_gentle),
            ("quick", &quick, d_quick),
            ("slow", &slow, d_slow),
            ("launch", &fast_launch, d_launch),
        ] {
            let (pos, vel) = evaluate_spring(sp, f64::from(dur) / 1000.0).unwrap();
            assert!(
                (pos - 1.0).abs() <= 0.002 && vel.abs() <= 0.01,
                "{label} not settled at {dur}ms: pos={pos}, vel={vel}"
            );
        }
    }

    #[test]
    fn rejects_invalid_or_non_finite_parameters_fail_closed() {
        for bad in [
            spring(0.0, 100.0, 15.0, None),
            spring(-1.0, 100.0, 15.0, None),
            spring(1.0, 0.0, 15.0, None),
            spring(1.0, 100.0, 0.0, None),
            spring(f64::NAN, 100.0, 15.0, None),
            spring(1.0, 100.0, 15.0, Some(f64::INFINITY)),
            spring(1.0, 100.0, 15.0, Some(f64::NAN)),
        ] {
            assert_eq!(spring_settling_duration_ms(&bad), None);
            assert_eq!(evaluate_spring(&bad, 0.1), None);
        }
        assert_eq!(evaluate_spring(&spring(1.0, 100.0, 15.0, None), -0.1), None);
    }
}
