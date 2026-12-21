//! Trusted volume-space derived workspace retention and cache limits.
use super::{MAX_AUTO_REVISIONS, MAX_AUTO_REVISIONS_CEILING, MAX_DOCUMENTS,
    MAX_DOCUMENTS_CEILING, MAX_MILESTONE_REVISIONS, MAX_MILESTONE_REVISIONS_CEILING,
    RetentionPolicy};
use std::path::Path;

const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;

pub(crate) fn volume_available(path: &Path) -> u64 {
    path.parent()
        .and_then(|parent| fs2::available_space(parent).ok())
        .or_else(|| fs2::available_space(path).ok())
        .unwrap_or(0)
}

pub(crate) fn document_limit_for_available(available: u64) -> i64 {
    (available / (4 * MIB)).clamp(MAX_DOCUMENTS as u64, MAX_DOCUMENTS_CEILING as u64) as i64
}

pub(crate) fn retention_ceilings_for_available(available: u64) -> (i64, i64) {
    (
        (available / GIB)
            .clamp(MAX_AUTO_REVISIONS as u64, MAX_AUTO_REVISIONS_CEILING as u64) as i64,
        (available / (512 * MIB))
            .clamp(
                MAX_MILESTONE_REVISIONS as u64,
                MAX_MILESTONE_REVISIONS_CEILING as u64,
            ) as i64,
    )
}

pub(crate) fn retention_policy_for_available(available: u64) -> RetentionPolicy {
    let (max_auto_revisions, max_milestone_revisions) =
        retention_ceilings_for_available(available);
    RetentionPolicy { max_auto_revisions, max_milestone_revisions }
}

pub(crate) fn retention_valid_for_available(policy: RetentionPolicy, available: u64) -> bool {
    let (auto, milestone) = retention_ceilings_for_available(available);
    (1..=auto).contains(&policy.max_auto_revisions)
        && (1..=milestone).contains(&policy.max_milestone_revisions)
}

pub(crate) fn heads_cache_limit_bytes() -> usize {
    futureox_design_kernel::capacity::heads_cache_limit()
}

pub(crate) fn delta_head_cache_limit_bytes() -> usize {
    futureox_design_kernel::capacity::delta_head_cache_limit()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volume_limits_scale_with_available_disk_and_fail_closed_at_zero() {
        assert_eq!(document_limit_for_available(0), MAX_DOCUMENTS);
        assert_eq!(retention_ceilings_for_available(0), (50, 100));
        assert_eq!(document_limit_for_available(64 * 1024 * 1024 * 1024), 16_384);
        let (auto, milestone) = retention_ceilings_for_available(1024 * 1024 * 1024 * 1024);
        assert_eq!((auto, milestone), (1024, 2048));
        let policy = retention_policy_for_available(1024 * 1024 * 1024 * 1024);
        assert_eq!(policy.max_auto_revisions, 1024);
        assert!(retention_valid_for_available(policy, 1024 * 1024 * 1024 * 1024));
        assert!(!retention_valid_for_available(policy, 32 * 1024 * 1024 * 1024));
        assert!(retention_valid_for_available(
            RetentionPolicy { max_auto_revisions: 1, max_milestone_revisions: 1 },
            64 * 1024 * 1024,
        ));
    }
}
