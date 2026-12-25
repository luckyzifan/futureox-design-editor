//! Switch the design agent's AI endpoint. Adapted from the provider row in
//! farion1231/cc-switch `b184a88c99428571d718d10d1a1403e9502cd28b`
//! (MIT, Copyright (c) 2025 Jason Young).
//!
//! A saved profile is a base URL, a key, and whether that key is an API key or
//! a token plan. Selecting one profile is the whole switch: the next design
//! turn calls that endpoint. Failover queues, the local proxy, circuit
//! breakers, OAuth, and the CC Switch app UI are not included.
//!
//! Reads go through the bundled SQLite library in this process, so no host has
//! to ship a `sqlite3` command-line tool.

#[cfg(unix)]
use std::collections::HashMap;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::sync::{OnceLock, RwLock};
#[cfg(unix)]
use std::time::Duration;

use serde::Serialize;
use serde_json::{Map, Value};
#[cfg(any(test, not(unix)))]
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqliteRow};
#[cfg(unix)]
use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
use sqlx::{AssertSqlSafe, Column, Row, Sqlite, TypeInfo, ValueRef};

use crate::providers::{Provider, ProviderKind, Wire};

/// Warm connections can only be reused while the database still has the same file identity.
#[cfg(unix)]
struct CachedPool {
    identity: (u64, u64),
    pool: SqlitePool,
}

#[cfg(unix)]
static POOL_CACHE: OnceLock<RwLock<HashMap<PathBuf, CachedPool>>> = OnceLock::new();
#[cfg(unix)]
const MAX_CACHED_POOLS: usize = 4;

#[cfg(unix)]
async fn database_identity(db: &Path) -> Result<(u64, u64), String> {
    let path = db.to_path_buf();
    tokio::task::spawn_blocking(move || {
        std::fs::metadata(path).map(|metadata| (metadata.dev(), metadata.ino()))
    })
    .await
    .map_err(|error| format!("sqlite: {error}"))?
    .map_err(|error| format!("sqlite: {error}"))
}

#[cfg(unix)]
async fn read_pool_with_identity(db: &Path, identity: (u64, u64)) -> Result<SqlitePool, String> {
    let cache = POOL_CACHE.get_or_init(|| RwLock::new(HashMap::new()));
    // Shared read lock lets concurrent catalog reads reuse cached pools without
    // serializing. A poisoned optional cache is bypassed rather than masking
    // potentially inconsistent map state.
    if let Ok(guard) = cache.read()
        && let Some(existing) = guard.get(db)
        && existing.identity == identity
    {
        return Ok(existing.pool.clone());
    }
    let options = SqliteConnectOptions::new()
        .filename(db)
        .read_only(true)
        .create_if_missing(false);
    let pool = SqlitePoolOptions::new()
        .max_connections(2)
        .min_connections(1)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with(options)
        .await
        .map_err(|error| format!("sqlite: {error}"))?;
    if database_identity(db).await? != identity {
        return Ok(pool);
    }
    let (result_pool, dropped_pools) = match cache.write() {
        Ok(mut guard) => {
            if let Some(existing) = guard.get(db)
                && existing.identity == identity
            {
                (existing.pool.clone(), (None, None))
            } else {
                let replaced = guard.remove(db);
                let evicted = if guard.len() >= MAX_CACHED_POOLS {
                    let key = guard.keys().next().cloned();
                    key.and_then(|path| guard.remove(&path))
                } else {
                    None
                };
                guard.insert(
                    db.to_path_buf(),
                    CachedPool {
                        identity,
                        pool: pool.clone(),
                    },
                );
                (pool, (replaced, evicted))
            }
        }
        // Bypass a poisoned cache cleanly without failing the read-only query.
        Err(_) => (pool, (None, None)),
    };
    // Active snapshots keep their pool alive until the current read completes.
    drop(dropped_pools);
    Ok(result_pool)
}

#[cfg(all(unix, test))]
async fn read_pool(db: &Path) -> Result<SqlitePool, String> {
    let identity = database_identity(db).await?;
    read_pool_with_identity(db, identity).await
}

#[derive(Clone)]
pub struct Profile {
    pub id: String,
    pub app_type: String,
    pub name: String,
    pub current: bool,
    pub base_url: String,
    pub secret: String,
    pub model: String,
    pub wire: Wire,
    pub kind: ProviderKind,
}

impl Profile {
    pub fn key(&self) -> String {
        format!("{}:{}", self.app_type, self.id)
    }

    pub fn routed(&self) -> bool {
        !self.base_url.is_empty() && !self.secret.is_empty()
    }

    pub fn as_provider(&self) -> Provider {
        Provider {
            id: format!("ccswitch-{}", self.key().replace(':', "-")),
            name: self.name.clone(),
            kind: self.kind,
            base_url: self.base_url.clone(),
            secret: self.secret.clone(),
            model: self.model.clone(),
            wire: self.wire,
            profile_id: self.key(),
            ..Provider::default()
        }
    }
}

#[derive(Clone, Default)]
pub struct Catalog {
    pub database: String,
    pub profiles: Vec<Profile>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SwitchView {
    pub id: String,
    pub app_type: String,
    pub name: String,
    pub current: bool,
    pub kind: String,
    pub model: String,
    pub base_url: String,
    pub has_secret: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SwitchSnapshot {
    pub database: String,
    pub present: bool,
    pub providers: Vec<SwitchView>,
    pub detail: String,
}

impl Catalog {
    pub fn snapshot(&self) -> SwitchSnapshot {
        SwitchSnapshot {
            database: self.database.clone(),
            present: self.detail.is_empty() || !self.profiles.is_empty(),
            providers: self
                .profiles
                .iter()
                .map(|profile| SwitchView {
                    id: profile.id.clone(),
                    app_type: profile.app_type.clone(),
                    name: profile.name.clone(),
                    current: profile.current,
                    kind: match profile.kind {
                        ProviderKind::TokenPlan => "token_plan".into(),
                        ProviderKind::Api => "api".into(),
                        ProviderKind::CcSwitch => "ccswitch".into(),
                        ProviderKind::Local => "local".into(),
                    },
                    model: profile.model.clone(),
                    base_url: profile.base_url.clone(),
                    has_secret: !profile.secret.is_empty(),
                })
                .collect(),
            detail: self.detail.clone(),
        }
    }
}

pub async fn default_db() -> PathBuf {
    if let Ok(path) = std::env::var("CCSWITCH_DB") {
        return PathBuf::from(path);
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let legacy = home
        .clone()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".cc-switch")
        .join("cc-switch.db");
    let mut candidates = vec![legacy.clone()];
    #[cfg(windows)]
    for key in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(dir) = std::env::var_os(key) {
            candidates.push(PathBuf::from(dir).join("cc-switch").join("cc-switch.db"));
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = home {
        candidates.push(
            home.join("Library")
                .join("Application Support")
                .join("cc-switch")
                .join("cc-switch.db"),
        );
    }
    // Filesystem existence probing is blocking I/O; keep it off the async workers.
    let fallback = legacy.clone();
    tokio::task::spawn_blocking(move || {
        candidates
            .iter()
            .find(|path| path.exists())
            .cloned()
            .unwrap_or(legacy)
    })
    .await
    .unwrap_or(fallback)
}

pub async fn load_catalog(db: &Path) -> Catalog {
    let database = db.display().to_string();
    let owned = db.to_path_buf();
    #[cfg(unix)]
    let identity = tokio::task::spawn_blocking(move || {
        std::fs::metadata(owned)
            .ok()
            .map(|metadata| (metadata.dev(), metadata.ino()))
    })
    .await
    .ok()
    .flatten();
    #[cfg(unix)]
    let Some(identity) = identity else {
        return Catalog {
            database,
            detail: format!("CC Switch database is not at {}", db.display()),
            ..Catalog::default()
        };
    };
    #[cfg(not(unix))]
    {
        let exists = tokio::task::spawn_blocking(move || owned.exists())
            .await
            .unwrap_or(false);
        if !exists {
            return Catalog {
                database,
                detail: format!("CC Switch database is not at {}", db.display()),
                ..Catalog::default()
            };
        }
    }
    #[cfg(unix)]
    let rows = read_rows_with_identity(db, identity).await;
    #[cfg(not(unix))]
    let rows = read_rows(db).await;
    match rows {
        Ok(profiles) => Catalog {
            database,
            profiles,
            detail: String::new(),
        },
        Err(detail) => Catalog {
            database,
            detail,
            ..Catalog::default()
        },
    }
}

/// One endpoint. A named profile wins. Otherwise the current row that has an address and a key.
pub fn select_profile<'a>(catalog: &'a Catalog, profile_id: &str) -> Option<&'a Profile> {
    if !profile_id.is_empty() {
        return catalog
            .profiles
            .iter()
            .find(|profile| profile.key() == profile_id && profile.routed());
    }
    catalog
        .profiles
        .iter()
        .find(|profile| profile.current && profile.routed())
}

/// Resolved upstream candidate from CC Switch plus whether it falls back to
/// the local CC Switch forwarding proxy (`via_proxy = true`, which still relays
/// traffic to remote cloud models and must never skip outbound privacy checks).
#[derive(Clone)]
pub struct ResolvedSwitchCandidate {
    pub provider: Provider,
    pub via_proxy: bool,
}

pub async fn candidate_providers_with_meta(active: &Provider, db: &Path) -> Vec<ResolvedSwitchCandidate> {
    let catalog = load_catalog(db).await;
    if let Some(profile) = select_profile(&catalog, &active.profile_id) {
        return vec![ResolvedSwitchCandidate {
            provider: profile.as_provider(),
            via_proxy: false,
        }];
    }
    if active.profile_id.is_empty() && !active.base_url.is_empty() && !active.secret.is_empty() {
        return vec![ResolvedSwitchCandidate {
            provider: Provider {
                kind: ProviderKind::Api,
                ..active.clone()
            },
            via_proxy: true,
        }];
    }
    Vec::new()
}

pub async fn candidate_providers(active: &Provider, db: &Path) -> Vec<Provider> {
    candidate_providers_with_meta(active, db)
        .await
        .into_iter()
        .map(|entry| entry.provider)
        .collect()
}

#[cfg(unix)]
async fn read_rows_with_identity(db: &Path, identity: (u64, u64)) -> Result<Vec<Profile>, String> {
    let pool = read_pool_with_identity(db, identity).await?;
    read_rows_from_pool(&pool).await
}

#[cfg(all(unix, test))]
async fn read_rows(db: &Path) -> Result<Vec<Profile>, String> {
    let pool = read_pool(db).await?;
    read_rows_from_pool(&pool).await
}

#[cfg(unix)]
async fn read_rows_from_pool(pool: &SqlitePool) -> Result<Vec<Profile>, String> {
    // Inspect and query the same read-only snapshot, even if CC Switch updates
    // the schema or replaces the database while a catalog is loading.
    let transaction = pool.begin().await;
    read_rows_from_tx(transaction).await
}

#[cfg(not(unix))]
async fn read_rows(db: &Path) -> Result<Vec<Profile>, String> {
    // Inspect and query the same read-only snapshot, even if CC Switch updates
    // the schema or replaces the database while a catalog is loading.
    let mut connection = open(db).await?;
    let transaction = connection.begin().await;
    read_rows_from_tx(transaction).await
}

async fn read_rows_from_tx<'a>(
    transaction: Result<sqlx::Transaction<'a, Sqlite>, sqlx::Error>,
) -> Result<Vec<Profile>, String> {
    let mut snapshot = transaction.map_err(|error| error.to_string())?;
    let columns =
        sqlx::query_scalar::<Sqlite, String>("SELECT name FROM pragma_table_info('providers')")
            .fetch_all(&mut *snapshot)
            .await
            .map_err(|error| error.to_string())?
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>();
    if !columns.contains("id") || !columns.contains("name") {
        return Err("providers table is missing id and name".into());
    }
    let settings = if columns.contains("settings_config") {
        "settings_config"
    } else {
        "''"
    };
    let meta = if columns.contains("meta") {
        "meta"
    } else {
        "''"
    };
    let app = if columns.contains("app_type") {
        "app_type"
    } else {
        "''"
    };
    let current = if columns.contains("is_current") {
        "is_current"
    } else {
        "0"
    };
    let sql = format!(
        "SELECT id, {app} AS app_type, name, {settings} AS settings_config, {meta} AS meta, {current} AS is_current FROM providers ORDER BY app_type, name LIMIT 80"
    );
    let rows = sqlite_json(&mut snapshot, &sql).await?;
    snapshot.commit().await.map_err(|error| error.to_string())?;
    let mut profiles = Vec::new();
    for row in rows {
        let settings = parse_json_cell(row.get("settings_config"));
        let meta = parse_json_cell(row.get("meta"));
        let resolved = resolve_route(&settings, &meta);
        profiles.push(Profile {
            id: text(&row, "id"),
            app_type: text(&row, "app_type"),
            name: text(&row, "name"),
            current: flag(&row, "is_current"),
            base_url: resolved.base_url,
            secret: resolved.secret,
            model: resolved.model,
            wire: resolved.wire,
            kind: resolved.kind,
        });
    }
    Ok(profiles)
}

struct Resolved {
    base_url: String,
    secret: String,
    model: String,
    wire: Wire,
    kind: ProviderKind,
}

fn resolve_route(settings: &Value, meta: &Value) -> Resolved {
    let env = settings.get("env");
    let pick = |keys: &[&str]| -> String {
        for key in keys {
            if let Some(value) = env
                .and_then(|env| env.get(*key))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                return value.to_string();
            }
            if let Some(value) = settings
                .get(*key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                return value.to_string();
            }
        }
        String::new()
    };
    let mut base_url = pick(&[
        "ANTHROPIC_BASE_URL",
        "OPENAI_BASE_URL",
        "base_url",
        "baseUrl",
    ]);
    let mut secret = pick(&[
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "api_key",
        "apiKey",
    ]);
    if base_url.is_empty() {
        base_url = settings
            .pointer("/options/baseURL")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .trim_end_matches('/')
            .to_string();
    }
    if secret.is_empty() {
        secret = settings
            .pointer("/options/apiKey")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
    }
    base_url = base_url.trim_end_matches('/').to_string();
    let model = ["model", "ANTHROPIC_MODEL", "OPENAI_MODEL"]
        .iter()
        .find_map(|key| {
            settings
                .get(*key)
                .or_else(|| env.and_then(|env| env.get(*key)))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "design".into());
    let anthropic =
        secret_from_anthropic(settings) || base_url.to_ascii_lowercase().contains("anthropic");
    let token_plan = meta
        .pointer("/usageScript/templateType")
        .and_then(Value::as_str)
        == Some("token_plan")
        || meta.get("templateType").and_then(Value::as_str) == Some("token_plan")
        || meta.get("category").and_then(Value::as_str) == Some("token_plan");
    Resolved {
        base_url,
        secret,
        model,
        wire: if anthropic {
            Wire::Anthropic
        } else {
            Wire::OpenaiChat
        },
        kind: if token_plan {
            ProviderKind::TokenPlan
        } else {
            ProviderKind::Api
        },
    }
}

fn secret_from_anthropic(settings: &Value) -> bool {
    settings
        .pointer("/env/ANTHROPIC_AUTH_TOKEN")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.trim().is_empty())
        || settings
            .pointer("/env/ANTHROPIC_API_KEY")
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
}

fn parse_json_cell(value: Option<&Value>) -> Value {
    let Some(value) = value else {
        return Value::Null;
    };
    if let Some(text) = value.as_str() {
        return serde_json::from_str(text).unwrap_or(Value::Null);
    }
    value.clone()
}

fn text(row: &Value, key: &str) -> String {
    row.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn flag(row: &Value, key: &str) -> bool {
    row.get(key).and_then(Value::as_i64).unwrap_or(0) == 1
        || row.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// Rows as JSON objects, matching what `sqlite3 -json` printed: an empty
/// result is an empty list, and a SQL failure is the readable error text.
async fn sqlite_json(connection: &mut SqliteConnection, sql: &str) -> Result<Vec<Value>, String> {
    // The statement is built only from fixed column names, never from caller input.
    let rows = sqlx::query::<Sqlite>(AssertSqlSafe(sql))
        .fetch_all(connection)
        .await
        .map_err(|error| error.to_string())?;
    Ok(rows.iter().map(row_json).collect())
}

/// Read the existing catalog without creating or changing its database.
#[cfg(any(test, not(unix)))]
async fn open(db: &Path) -> Result<SqliteConnection, String> {
    let options = SqliteConnectOptions::new()
        .filename(db)
        .read_only(true)
        .create_if_missing(false);
    SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| format!("sqlite: {error}"))
}

fn row_json(row: &SqliteRow) -> Value {
    let mut object = Map::new();
    for (index, column) in row.columns().iter().enumerate() {
        object.insert(column.name().to_string(), cell(row, index));
    }
    Value::Object(object)
}

fn cell(row: &SqliteRow, index: usize) -> Value {
    let Ok(value) = row.try_get_raw(index) else {
        return Value::Null;
    };
    if value.is_null() {
        return Value::Null;
    }
    match value.type_info().name() {
        "INTEGER" | "BOOLEAN" => row
            .try_get::<i64, _>(index)
            .map(Value::from)
            .unwrap_or(Value::Null),
        "REAL" => row
            .try_get::<f64, _>(index)
            .map(Value::from)
            .unwrap_or(Value::Null),
        _ => row
            .try_get::<String, _>(index)
            .map(Value::String)
            .unwrap_or(Value::Null),
    }
}

/// Test-only: build a fixture database with the same bundled SQLite.
#[cfg(test)]
pub(crate) async fn write_test_db(db: &Path, sql: &str) {
    let options = SqliteConnectOptions::new()
        .filename(db)
        .create_if_missing(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    sqlx::raw_sql(AssertSqlSafe(sql))
        .execute(&mut connection)
        .await
        .unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn token_plan_and_api_credentials_resolve_without_keeping_the_secret_in_the_view() {
        let plan = resolve_route(
            &json!({"base_url":"https://plan.example.test/v1","api_key":"plan-secret","model":"plan-model"}),
            &json!({"usageScript":{"templateType":"token_plan"}}),
        );
        assert_eq!(plan.kind, ProviderKind::TokenPlan);
        assert_eq!(plan.wire, Wire::OpenaiChat);
        assert_eq!(plan.base_url, "https://plan.example.test/v1");
        assert_eq!(plan.secret, "plan-secret");
        let api = resolve_route(
            &json!({"env":{"ANTHROPIC_BASE_URL":"https://api.anthropic.com","ANTHROPIC_AUTH_TOKEN":"sk-ant","ANTHROPIC_MODEL":"claude"}}),
            &json!({}),
        );
        assert_eq!(api.kind, ProviderKind::Api);
        assert_eq!(api.wire, Wire::Anthropic);
        assert_eq!(api.model, "claude");
    }

    #[test]
    fn switching_selects_only_the_named_endpoint() {
        let plan = Profile {
            id: "plan".into(),
            app_type: "codex".into(),
            name: "Plan".into(),
            current: false,
            base_url: "https://plan".into(),
            secret: "p".into(),
            model: "m".into(),
            wire: Wire::OpenaiChat,
            kind: ProviderKind::TokenPlan,
        };
        let api = Profile {
            id: "api".into(),
            app_type: "codex".into(),
            name: "API".into(),
            current: true,
            base_url: "https://api".into(),
            secret: "a".into(),
            model: "m".into(),
            wire: Wire::OpenaiChat,
            kind: ProviderKind::Api,
        };
        let catalog = Catalog {
            profiles: vec![plan, api],
            ..Catalog::default()
        };
        assert_eq!(select_profile(&catalog, "codex:plan").unwrap().id, "plan");
        assert_eq!(select_profile(&catalog, "").unwrap().id, "api");
        let view = serde_json::to_string(&catalog.snapshot()).unwrap();
        assert!(!view.contains("\"p\"") && !view.contains("plan-secret"));
        assert!(view.contains("token_plan"));
    }

    #[tokio::test]
    async fn a_database_lists_profiles_and_hides_the_stored_key() {
        let dir = std::env::temp_dir().join(format!("ccswitch-route-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("cc-switch.db");
        let sql = r#"CREATE TABLE providers (
            id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL,
            meta TEXT NOT NULL DEFAULT '{}', is_current INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (id, app_type));
        INSERT INTO providers VALUES ('api','codex','Shop API','{"env":{"OPENAI_BASE_URL":"https://api.example/v1","OPENAI_API_KEY":"do-not-leak"}}','{}',1);
        INSERT INTO providers VALUES ('plan','codex','Shop plan','{"base_url":"https://plan.example/v1","api_key":"plan-secret","model":"plan-model"}','{"usageScript":{"templateType":"token_plan"}}',0);"#;
        write_test_db(&db, sql).await;
        let catalog = load_catalog(&db).await;
        let snapshot = catalog.snapshot();
        let dumped = serde_json::to_string(&snapshot).unwrap();
        assert!(!dumped.contains("do-not-leak"));
        assert!(!dumped.contains("plan-secret"));
        assert_eq!(
            snapshot
                .providers
                .iter()
                .find(|item| item.id == "plan")
                .unwrap()
                .kind,
            "token_plan"
        );
        assert_eq!(
            select_profile(&catalog, "codex:plan").unwrap().name,
            "Shop plan"
        );
        assert_eq!(select_profile(&catalog, "").unwrap().name, "Shop API");
        assert!(snapshot.providers.iter().all(|item| item.has_secret));
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn catalog_opens_read_only_and_supports_legacy_columns() {
        let dir = std::env::temp_dir().join(format!("ccswitch-legacy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("cc-switch.db");
        assert!(open(&db).await.is_err());
        assert!(!db.exists());
        write_test_db(
            &db,
            "CREATE TABLE providers (id TEXT, name TEXT);
            INSERT INTO providers VALUES ('p', 'Legacy');",
        )
        .await;
        let mut connection = open(&db).await.unwrap();
        assert!(
            sqlx::query("DELETE FROM providers")
                .execute(&mut connection)
                .await
                .is_err()
        );
        connection.close().await.unwrap();
        let profiles = read_rows(&db).await.unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].name, "Legacy");
        assert!(!profiles[0].current);
        assert!(!profiles[0].routed());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cached_catalog_reads_the_replaced_database() {
        let dir = std::env::temp_dir().join(format!("ccswitch-replace-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("cc-switch.db");
        let replacement = dir.join("replacement.db");
        write_test_db(
            &db,
            "CREATE TABLE providers (id TEXT, name TEXT); INSERT INTO providers VALUES ('a', 'First');",
        ).await;
        write_test_db(
            &replacement,
            "CREATE TABLE providers (id TEXT, name TEXT); INSERT INTO providers VALUES ('b', 'Second');",
        ).await;
        assert_eq!(read_rows(&db).await.unwrap()[0].id, "a");
        std::fs::rename(&replacement, &db).unwrap();
        assert_eq!(read_rows(&db).await.unwrap()[0].id, "b");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn empty_results_are_empty_and_sql_errors_stay_readable() {
        let dir = std::env::temp_dir().join(format!("ccswitch-empty-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("cc-switch.db");
        write_test_db(
            &db,
            "CREATE TABLE providers (id TEXT NOT NULL, name TEXT NOT NULL);",
        )
        .await;
        let mut connection = open(&db).await.unwrap();
        assert!(
            sqlite_json(&mut connection, "SELECT id, name FROM providers")
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            sqlite_json(&mut connection, "PRAGMA table_info(absent)")
                .await
                .unwrap()
                .is_empty()
        );
        let error = sqlite_json(&mut connection, "SELECT id FROM absent")
            .await
            .unwrap_err();
        assert!(error.contains("no such table"), "{error}");
        connection.close().await.unwrap();
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn concurrent_catalog_loads_reuse_cached_pool_and_preserve_missing_db_detail() {
        let dir = std::env::temp_dir().join(format!("ccswitch-conc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let missing = dir.join("absent.db");
        let absent = load_catalog(&missing).await;
        assert!(absent.profiles.is_empty());
        assert!(absent.detail.contains("CC Switch database is not at"));

        let db = dir.join("cc-switch.db");
        let sql = r#"CREATE TABLE providers (
            id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL,
            meta TEXT NOT NULL DEFAULT '{}', is_current INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (id, app_type));
        INSERT INTO providers VALUES ('api','codex','Shop API','{"env":{"OPENAI_BASE_URL":"https://api.example/v1","OPENAI_API_KEY":"secret-value"}}','{}',1);"#;
        write_test_db(&db, sql).await;

        let mut handles = Vec::new();
        for _ in 0..4 {
            let db = db.clone();
            handles.push(tokio::spawn(async move {
                for _ in 0..10 {
                    let catalog = load_catalog(&db).await;
                    assert!(catalog.detail.is_empty(), "{}", catalog.detail);
                    assert_eq!(catalog.profiles.len(), 1);
                    assert_eq!(catalog.profiles[0].id, "api");
                }
            }));
        }
        for h in handles {
            h.await.unwrap();
        }
        std::fs::remove_dir_all(dir).ok();
    }
}
