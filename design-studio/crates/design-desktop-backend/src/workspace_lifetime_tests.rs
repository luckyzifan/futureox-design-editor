//! Scoped ownership probe, not an allocator/RSS measurement. No unsafe code.
//! The wrapper moves the actual head returned by SQLite, never a clone. Its
//! destructor drops that exact Value before recording the ownership-release event.
use super::*;
use std::{
    cell::RefCell,
    ops::Deref,
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};
const ID: &str = "30000000-0000-0000-0000-000000000001";
const MARKER: &str = "lifetimeProbeExtension";
#[derive(Default, Debug)]
struct Probe {
    enabled: bool,
    armed: Option<usize>,
    dropped: Option<usize>,
    encodes: Vec<bool>,
}
thread_local! { static PROBE: RefCell<Probe> = RefCell::new(Probe::default()); }
struct Scope;
impl Scope {
    fn new() -> Self {
        PROBE.with(|p| {
            *p.borrow_mut() = Probe {
                enabled: true,
                ..Probe::default()
            }
        });
        Self
    }
}
impl Drop for Scope {
    fn drop(&mut self) {
        PROBE.with(|p| *p.borrow_mut() = Probe::default());
    }
}
pub(super) struct TrackedHead {
    value: Option<Opened>,
    identity: Option<usize>,
}
impl TrackedHead {
    pub(super) fn new(value: Option<Opened>) -> Self {
        let identity = PROBE.with(|p| {
            let mut p = p.borrow_mut();
            if !p.enabled {
                return None;
            }
            let identity = value
                .as_ref()
                .filter(|o| o.entry.id == ID)
                .and_then(|o| o.document.get(MARKER))
                .and_then(Value::as_str)
                .map(|s| s.as_ptr() as usize);
            if let Some(identity) = identity {
                p.armed = Some(identity);
                p.dropped = None;
            }
            identity
        });
        Self { value, identity }
    }
}
impl Deref for TrackedHead {
    type Target = Option<Opened>;
    fn deref(&self) -> &Self::Target {
        &self.value
    }
}
impl Drop for TrackedHead {
    fn drop(&mut self) {
        if let Some(identity) = self.identity {
            // Compare only while live. No freed pointer is dereferenced, and the
            // pointer is a label, not an allocator address-reuse detector.
            assert_eq!(
                self.value.as_ref().unwrap().document[MARKER]
                    .as_str()
                    .unwrap()
                    .as_ptr() as usize,
                identity
            );
        }
        drop(self.value.take());
        if let Some(identity) = self.identity {
            PROBE.with(|p| p.borrow_mut().dropped = Some(identity));
        }
    }
}
pub(super) fn before_encode(document: &Value) {
    if document["id"] != ID {
        return;
    }
    PROBE.with(|p| {
        let mut p = p.borrow_mut();
        if p.enabled && p.armed.is_some() {
            let released = p.armed == p.dropped;
            p.encodes.push(released);
        }
    });
}
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "save-lifetime-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
    fn db(&self) -> PathBuf {
        self.0.join("workspace.sqlite3")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn document(name: &str) -> Value {
    json!({"schemaVersion":6,"id":ID,"name":name,"pages":[{"id":"30000000-0000-0000-0000-000000000002","name":"Page","background":"#ffffff","children":[]}],"nodes":{},"lifetimeProbeExtension":"owned-old-head-".repeat(4096),"unknownExtension":{"null":null,"text":"雪\\\"","array":[1,true,null]}})
}
#[tokio::test(flavor = "current_thread")]
async fn old_head_is_released_before_new_snapshot_encode() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = document("first");
    store.commit(&first, None, "first").await.unwrap();
    let _scope = Scope::new();
    let second = document("second");
    assert_eq!(
        store
            .commit(&second, Some(1), "second")
            .await
            .unwrap()
            .revision,
        2
    );
    PROBE.with(|p| {
        let p = p.borrow();
        assert!(p.armed.is_some(), "real SQLite old head was not observed");
        assert_eq!(
            p.encodes,
            vec![true],
            "old SQLite Opened was still alive at snapshot encoding"
        );
        assert_eq!(p.armed, p.dropped);
    });
    assert_eq!(store.read(ID, None).await.unwrap().document, second);
    store.close().await;
}
#[tokio::test(flavor = "current_thread")]
async fn release_preserves_conflict_replay_rollback_deleted_and_unknown_fields() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = document("first");
    let entry = store.commit(&first, None, "first").await.unwrap();
    assert_eq!(store.commit(&first, None, "first").await.unwrap(), entry);
    assert!(
        store
            .commit(&document("changed"), None, "first")
            .await
            .is_err()
    );
    assert!(
        store
            .commit(&document("stale"), Some(99), "stale")
            .await
            .is_err()
    );
    sqlx::query("CREATE TRIGGER fail_receipt BEFORE INSERT ON mutations WHEN new.mutation_id='fail' BEGIN SELECT RAISE(ABORT,'test rollback'); END").execute(&store.sqlite().await).await.unwrap();
    assert!(
        store
            .commit(&document("failed"), Some(1), "fail")
            .await
            .is_err()
    );
    assert_eq!(store.read(ID, None).await.unwrap().document, first);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM revisions")
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM mutations")
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap(),
        1
    );
    let second = document("second");
    let saved = store.commit(&second, Some(1), "second").await.unwrap();
    assert_eq!(
        store.commit(&second, Some(1), "second").await.unwrap(),
        saved
    );
    store.trash(ID, 2, "trash", true).await.unwrap();
    assert_eq!(
        store
            .commit(&document("deleted"), Some(3), "deleted")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_DELETED"
    );
    store.close().await;
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    assert_eq!(store.read(ID, Some(2)).await.unwrap().document, second);
    store.close().await;
}
#[tokio::test(flavor = "current_thread")]
async fn delta_commit_plain_document_roundtrips_and_replays() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let first = document("first");
    let entry = store.commit(&first, None, "first").await.unwrap();
    let delta = WorkspaceDelta {
        name: Some("delta-name".into()),
        schema_version: None,
        pages: None,
        nodes: BTreeMap::new(),
        upserted_nodes: None,
        deleted_nodes: None,
    };
    let saved = store
        .commit_delta(ID, entry.revision, "delta-one", delta)
        .await
        .unwrap();
    assert_eq!(saved.revision, 2);
    assert_eq!(saved.name, "delta-name");
    let read = store.read(ID, None).await.unwrap();
    assert_eq!(read.document["name"], "delta-name");
    assert_eq!(
        read.document["lifetimeProbeExtension"],
        first["lifetimeProbeExtension"]
    );
    assert_eq!(read.entry.hash, saved.hash);
    let replay = WorkspaceDelta {
        name: Some("delta-name".into()),
        schema_version: None,
        pages: None,
        nodes: BTreeMap::new(),
        upserted_nodes: None,
        deleted_nodes: None,
    };
    assert_eq!(
        store
            .commit_delta(ID, entry.revision, "delta-one", replay)
            .await
            .unwrap(),
        saved
    );
    assert_eq!(
        store.read(ID, None).await.unwrap().document["name"],
        "delta-name"
    );
    store.close().await;
}

#[tokio::test(flavor = "current_thread")]
async fn delta_commit_resource_document_roundtrips_with_precomputed_paths() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let mut first = document("first");
    first["fonts"] = json!({"a/~font": {"family": "Embedded", "data": "A".repeat(1024)}});
    let entry = store.commit(&first, None, "first").await.unwrap();
    let delta = WorkspaceDelta {
        name: Some("delta-resource".into()),
        schema_version: None,
        pages: None,
        nodes: BTreeMap::new(),
        upserted_nodes: None,
        deleted_nodes: None,
    };
    let saved = store
        .commit_delta(ID, entry.revision, "delta-resource", delta)
        .await
        .unwrap();
    assert_eq!(saved.revision, 2);
    let read = store.read(ID, None).await.unwrap();
    assert_eq!(read.document["name"], "delta-resource");
    assert_eq!(read.document["fonts"], first["fonts"]);
    assert_eq!(
        read.document["lifetimeProbeExtension"],
        first["lifetimeProbeExtension"]
    );
    assert_eq!(read.entry.hash, saved.hash);
    let snapshot: Vec<u8> = sqlx::query_scalar("SELECT snapshot FROM revisions WHERE revision=2")
        .fetch_one(&store.sqlite().await)
        .await
        .unwrap();
    let envelope: Value = serde_json::from_slice(&snapshot).unwrap();
    assert_eq!(envelope["resources"].as_array().unwrap().len(), 1);
    assert_eq!(envelope["resources"][0]["pointer"], "/fonts/a~1~0font/data");
    store.close().await;
}

#[tokio::test(flavor = "current_thread")]
async fn release_keeps_old_head_integrity_check_before_any_write() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    store
        .commit(&document("first"), None, "first")
        .await
        .unwrap();
    sqlx::query("UPDATE revisions SET hash=? WHERE revision=1")
        .bind("0".repeat(64))
        .execute(&store.sqlite().await)
        .await
        .unwrap();
    assert_eq!(
        store
            .commit(&document("next"), Some(1), "next")
            .await
            .unwrap_err()
            .code,
        "WORKSPACE_CORRUPT"
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT head_revision FROM documents WHERE id=?")
            .bind(ID)
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM mutations")
            .fetch_one(&store.sqlite().await)
            .await
            .unwrap(),
        1
    );
    store.close().await;
}

#[tokio::test(flavor = "current_thread")]
async fn delta_cache_keeps_multiple_documents_and_lru_evicts_within_budget() {
    let f = Fixture::new();
    let store = WorkspaceStore::open(&f.db()).await.unwrap();
    let id_b = "30000000-0000-0000-0000-000000000003";
    let mut first_b = document("B");
    first_b["id"] = json!(id_b);
    let a = store
        .commit(&document("A"), None, "create-a")
        .await
        .unwrap();
    let b = store.commit(&first_b, None, "create-b").await.unwrap();
    let delta = |name: &str| WorkspaceDelta {
        name: Some(name.into()),
        schema_version: None,
        pages: None,
        nodes: BTreeMap::new(),
        upserted_nodes: None,
        deleted_nodes: None,
    };
    let saved_a = store
        .commit_delta(ID, a.revision, "delta-a-1", delta("A1"))
        .await
        .unwrap();
    let saved_b = store
        .commit_delta(id_b, b.revision, "delta-b-1", delta("B1"))
        .await
        .unwrap();
    {
        let cache = store.delta_head.lock().await;
        assert_eq!(cache.entries.len(), 2);
        assert_eq!(cache.misses, 2);
        assert_eq!(cache.hits, 0);
        assert!(cache.bytes > 0 && cache.bytes <= crate::workspace::delta_head_cache_limit_bytes());
    }
    store
        .commit_delta(ID, saved_a.revision, "delta-a-2", delta("A2"))
        .await
        .unwrap();
    store
        .commit_delta(id_b, saved_b.revision, "delta-b-2", delta("B2"))
        .await
        .unwrap();
    {
        let cache = store.delta_head.lock().await;
        assert_eq!(cache.hits, 2, "both alternating documents reuse their base");
        assert_eq!(cache.misses, 2);
        assert_eq!(cache.entries.len(), 2);
        assert!(cache.bytes <= crate::workspace::delta_head_cache_limit_bytes());
    }
    assert_eq!(store.read(ID, None).await.unwrap().document["name"], "A2");
    assert_eq!(store.read(id_b, None).await.unwrap().document["name"], "B2");

    let head = |id: &str| CachedDeltaHead {
        encoded_size: 0,
        encoding: None,
        directory: None,
        opened: Opened {
            entry: Entry {
                id: id.into(),
                name: String::new(),
                revision: 1,
                hash: String::new(),
                updated_at: 0,
                deleted: false,
            },
            document: json!({}),
        },
        verified_assets: BTreeSet::new(),
        pointer_assets: BTreeMap::new(),
    };
    let mut cache = DeltaHeadCache::default();
    cache.insert("a".into(), 60, head("a"), 100);
    cache.insert("b".into(), 40, head("b"), 100);
    assert_eq!((cache.bytes, cache.evictions), (100, 0));
    // Touching a moves it to MRU so b is the next victim.
    let a = cache.take("a").unwrap();
    cache.insert("a".into(), 60, a, 100);
    cache.insert("c".into(), 40, head("c"), 100);
    assert_eq!((cache.bytes, cache.evictions), (100, 1));
    assert!(cache.take("b").is_none());
    assert!(cache.take("a").is_some());
    assert!(cache.take("c").is_some());
    cache.insert("too-large".into(), 101, head("too-large"), 100);
    assert!(cache.take("too-large").is_none());
    assert_eq!(cache.bytes, 0);
    store.close().await;
}
