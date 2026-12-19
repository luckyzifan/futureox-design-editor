//! The same SIMD broad phase as a leaf, now for the page's top-level
//! artboards. Final f64 rejection stays in the caller. No per-query heap
//! allocation, sorting or pointer chasing for rejected clusters.
use super::{
    ArtboardClusterBlas, f64_to_f32_ceil_exact as up, f64_to_f32_floor_exact as down,
    simd_aabb_intersect_soa,
};

#[derive(Clone, Debug, Default)]
pub(super) struct RootColumns {
    lo_x: Vec<f32>,
    lo_y: Vec<f32>,
    hi_x: Vec<f32>,
    hi_y: Vec<f32>,
}

impl RootColumns {
    pub(super) fn from_clusters(clusters: &[ArtboardClusterBlas]) -> Self {
        let n = clusters.len();
        let mut columns = Self {
            lo_x: vec![0.; n],
            lo_y: vec![0.; n],
            hi_x: vec![0.; n],
            hi_y: vec![0.; n],
        };
        for (index, cluster) in clusters.iter().enumerate() {
            columns.update(index, cluster);
        }
        columns
    }
    pub(super) fn update(&mut self, i: usize, cluster: &ArtboardClusterBlas) {
        let [x, y] = cluster.translation;
        let bounds = cluster
            .local_envelope
            .map(|[a, b, c, d]| [a + x, b + y, c + x, d + y]);
        let [a, b, c, d] = bounds
            .filter(|v| v.iter().all(|x| x.is_finite()))
            .map(|[a, b, c, d]| [down(a), down(b), up(c), up(d)])
            .unwrap_or([
                f32::NEG_INFINITY,
                f32::NEG_INFINITY,
                f32::INFINITY,
                f32::INFINITY,
            ]);
        self.lo_x[i] = a;
        self.lo_y[i] = b;
        self.hi_x[i] = c;
        self.hi_y[i] = d;
    }
    pub(super) fn visit(&self, [a, b, c, d]: [f64; 4], mut hit: impl FnMut(usize)) {
        const BLOCK: usize = 128;
        let mut hits = [0; BLOCK];
        let q = [down(a), down(b), up(c), up(d)];
        for from in (0..self.lo_x.len()).step_by(BLOCK) {
            let range = from..(from + BLOCK).min(self.lo_x.len());
            let n = simd_aabb_intersect_soa(
                &self.lo_x[range.clone()],
                &self.lo_y[range.clone()],
                &self.hi_x[range.clone()],
                &self.hi_y[range],
                q,
                &mut hits,
            );
            for slot in &hits[..n] {
                hit(from + *slot as usize);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::RootColumns;
    use crate::scene_hot_soa::{ArtboardClusterBlas, FlatLbvh, NodeId, SceneHotSoA};
    #[test]
    fn hits_cross_block_boundaries_and_follow_only_the_translated_cluster() {
        let clusters: Vec<_> = (0..259)
            .map(|i| {
                let soa = SceneHotSoA::with_capacity(0);
                ArtboardClusterBlas {
                    root_id: NodeId(i),
                    translation: [i as f64, 0.],
                    local_envelope: (i != 258).then_some([0., 0., 1., 1.]),
                    blas: FlatLbvh::build(&soa),
                    soa,
                }
            })
            .collect();
        let mut columns = RootColumns::from_clusters(&clusters);
        let query = |c: &RootColumns| {
            let mut hits = Vec::new();
            c.visit([128., 1., 128., 1.], |i| hits.push(i));
            hits
        };
        assert_eq!(query(&columns), vec![127, 128, 258]);
        let mut moved = clusters[128].clone();
        moved.translation = [-128., 0.];
        columns.update(128, &moved);
        assert_eq!(query(&columns), vec![127, 258]);
    }
}
