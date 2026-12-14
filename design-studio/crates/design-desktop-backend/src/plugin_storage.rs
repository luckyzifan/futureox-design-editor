//! Local plugin preferences. The desktop main process owns scope admission.
//! The worker validates byte/key quotas and applies one key operation atomically.
use crate::{BackendError, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{
    QueryBuilder, SqliteConnection, SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use std::{path::Path, time::Duration};

const APPLICATION_ID: i64 = 0x46585053;
const STORAGE_BYTES: usize = 5 * 1024 * 1024;
const STORAGE_KEYS: i64 = 10_000;
const DATABASE_BYTES: i64 = 256 * 1024 * 1024;
const WAL_BUSY_BUDGET: Duration = Duration::from_secs(2);
const WAL_BUSY_RETRY: Duration = Duration::from_millis(20);

fn invalid(message: &str) -> BackendError {
    BackendError::new("PLUGIN_STORAGE_INVALID", message)
}

fn limit() -> BackendError {
    BackendError::new("PLUGIN_STORAGE_LIMIT", "Plugin storage quota exceeded")
}

fn busy() -> BackendError {
    BackendError::new("PLUGIN_STORAGE_BUSY", "Plugin storage is busy")
}

fn database(error: sqlx::Error) -> BackendError {
    let code = error.as_database_error().and_then(|error| error.code());
    match code
        .as_deref()
        .and_then(|code| code.parse::<i32>().ok())
        .map(|code| code & 255)
    {
        Some(5 | 6) => busy(),
        Some(13) => limit(),
        _ => BackendError::new("PLUGIN_STORAGE_FAILED", "Plugin storage is unavailable"),
    }
}

async fn storage_schema(connection: &mut SqliteConnection) -> Result<bool> {
    let application: i64 = sqlx::query_scalar("PRAGMA application_id")
        .fetch_one(&mut *connection)
        .await
        .map_err(database)?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut *connection)
        .await
        .map_err(database)?;
    if application == APPLICATION_ID && version == 1 {
        return Ok(true);
    }
    if application == 0 && version == 0 {
        let objects: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")
                .fetch_one(&mut *connection)
                .await
                .map_err(database)?;
        if objects == 0 {
            return Ok(false);
        }
    }
    Err(BackendError::new(
        "PLUGIN_STORAGE_FAILED",
        "Unsupported plugin storage database. Its contents were retained.",
    ))
}

/// The wire key is lowercase hex over UTF-16 code units. This retains keys
/// containing isolated surrogates and gives Rust the same UTF-8 quota as JS.
fn key_bytes(key: &str) -> Result<usize> {
    if key.is_empty()
        || key.len() > 800
        || !key.len().is_multiple_of(4)
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(invalid("Invalid plugin storage key"));
    }
    let code_units = key.as_bytes().chunks_exact(4).map(|bytes| {
        u16::from_str_radix(std::str::from_utf8(bytes).expect("checked hex"), 16)
            .expect("checked hex")
    });
    let decoded: String = char::decode_utf16(code_units)
        .map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect();
    if decoded.bytes().any(|byte| byte < 0x20)
        || matches!(decoded.as_str(), "__proto__" | "constructor" | "prototype")
    {
        return Err(invalid("Invalid plugin storage key"));
    }
    Ok(decoded.len())
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Entry {
    Json {
        json: String,
    },
    Undefined,
    Bytes {
        raw_bytes: usize,
        parts: Vec<String>,
    },
}

impl Entry {
    fn cost(&self) -> Result<usize> {
        match self {
            // This is a raw serialization of a guest value. The renderer
            // does JSON admission, including JS's escaped UTF-16 strings.
            Self::Json { json } if !json.is_empty() && json.len() <= STORAGE_BYTES => {
                Ok(json.len())
            }
            Self::Json { .. } => Err(limit()),
            Self::Undefined => Ok(0),
            Self::Bytes { raw_bytes, parts } => {
                if *raw_bytes > STORAGE_BYTES || parts.is_empty() || parts.len() > 48 {
                    return Err(limit());
                }
                let mut length = 0;
                for part in parts {
                    if part.len() > 200_000 {
                        return Err(limit());
                    }
                    length += STANDARD
                        .decode(part)
                        .map_err(|_| invalid("Invalid plugin storage bytes"))?
                        .len();
                    if length > *raw_bytes {
                        return Err(invalid("Incorrect plugin storage byte length"));
                    }
                }
                if length != *raw_bytes {
                    return Err(invalid("Incorrect plugin storage byte length"));
                }
                Ok(length)
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Operation {
    Get { key: String },
    Keys,
    Set { key: String, value: Entry },
    Delete { key: String },
}

pub struct PluginStorage {
    pool: SqlitePool,
}

async fn configure_connection(
    connection: &mut SqliteConnection,
) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("PRAGMA synchronous=FULL")
        .execute(&mut *connection)
        .await?;
    let page_size: i64 = sqlx::query_scalar("PRAGMA page_size")
        .fetch_one(&mut *connection)
        .await?;
    if page_size <= 0 {
        return Err(sqlx::Error::Protocol(
            "Invalid plugin storage page size".into(),
        ));
    }
    // PRAGMA assignment does not accept bind parameters. Choose reviewed static
    // SQL matching the fixed 256 MiB budget and verify the readback value.
    let pragma = match page_size {
        512 => "PRAGMA max_page_count=524288",
        1024 => "PRAGMA max_page_count=262144",
        2048 => "PRAGMA max_page_count=131072",
        4096 => "PRAGMA max_page_count=65536",
        8192 => "PRAGMA max_page_count=32768",
        16384 => "PRAGMA max_page_count=16384",
        32768 => "PRAGMA max_page_count=8192",
        65536 => "PRAGMA max_page_count=4096",
        _ => {
            return Err(sqlx::Error::Protocol(
                "Unsupported plugin storage page size".into(),
            ));
        }
    };
    let limit = DATABASE_BYTES / page_size;
    let effective: i64 = sqlx::query_scalar(pragma)
        .fetch_one(&mut *connection)
        .await?;
    // SQLite cannot lower max_page_count below existing page_count; a larger
    // readback means the bound was not enforced.
    if limit <= 0 || effective != limit {
        return Err(sqlx::Error::Protocol(
            "Plugin storage page limit could not be enforced; database preserved".into(),
        ));
    }
    Ok(())
}

async fn enable_wal(pool: &SqlitePool, budget: Duration) -> Result<()> {
    let deadline = tokio::time::Instant::now() + budget;
    loop {
        // Switching from DELETE to WAL needs an exclusive lock. SQLite can
        // return BUSY immediately here while another process is still opening
        // the same file, even with a connection-level busy timeout.
        let mode = tokio::time::timeout_at(
            deadline,
            sqlx::query_scalar::<_, String>("PRAGMA journal_mode=WAL").fetch_one(pool),
        )
        .await
        .map_err(|_| busy())?;
        match mode {
            Ok(mode) if mode.eq_ignore_ascii_case("wal") => return Ok(()),
            Ok(_) => {
                return Err(BackendError::new(
                    "PLUGIN_STORAGE_JOURNAL_UNAVAILABLE",
                    "This location cannot provide the write-ahead journal plugin storage requires. Use a local disk.",
                ));
            }
            Err(error) => {
                let error = database(error);
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if error.code != "PLUGIN_STORAGE_BUSY" || remaining.is_zero() {
                    return Err(error);
                }
                tokio::time::sleep(WAL_BUSY_RETRY.min(remaining)).await;
            }
        }
    }
}

impl PluginStorage {
    pub async fn open(path: &Path) -> Result<Self> {
        let path_owned = path.to_owned();
        tokio::task::spawn_blocking(move || crate::workspace::prepare_database_file(&path_owned))
            .await
            .map_err(|_| invalid("Could not prepare plugin storage"))?
            .map_err(|_| invalid("Could not prepare plugin storage"))?;
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(false)
            .busy_timeout(Duration::from_secs(2));
        let preflight = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone().read_only(true))
            .await
            .map_err(database)?;
        // Another process can initialize the file between schema reads.
        // A read transaction keeps both header fields and sqlite_schema on
        // the same snapshot before this process acquires its write lock.
        let checked = async {
            let mut reader = preflight.begin().await.map_err(database)?;
            let quick_check: String = sqlx::query_scalar("PRAGMA quick_check")
                .fetch_one(&mut *reader)
                .await
                .map_err(database)?;
            if quick_check != "ok" {
                return Err(invalid("Plugin storage failed integrity check"));
            }
            storage_schema(&mut reader).await?;
            reader.commit().await.map_err(database)
        }.await;
        preflight.close().await;
        checked?;

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .acquire_timeout(Duration::from_secs(4))
            .after_connect(|connection, _| Box::pin(configure_connection(connection)))
            .connect_with(options)
            .await
            .map_err(database)?;
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(database)?;
        if !storage_schema(&mut tx).await? {
            sqlx::query("CREATE TABLE plugin_values (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, cost INTEGER NOT NULL CHECK(cost >= 0), PRIMARY KEY(scope, key)) WITHOUT ROWID")
                .execute(&mut *tx).await.map_err(database)?;
            QueryBuilder::new("PRAGMA application_id=")
                .push(APPLICATION_ID)
                .build()
                .execute(&mut *tx)
                .await
                .map_err(database)?;
            sqlx::query("PRAGMA user_version=1")
                .execute(&mut *tx)
                .await
                .map_err(database)?;
        }
        tx.commit().await.map_err(database)?;
        if let Err(error) = enable_wal(&pool, WAL_BUSY_BUDGET).await {
            pool.close().await;
            return Err(error);
        }
        Ok(Self { pool })
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }

    pub(crate) async fn perform(&self, scope: &str, op: Operation, write: bool) -> Result<Value> {
        if scope.len() != 64
            || !scope
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(invalid("Invalid plugin storage scope"));
        }
        match (op, write) {
            (Operation::Get { key }, false) => {
                key_bytes(&key)?;
                let value: Option<String> = sqlx::query_scalar(
                    "SELECT value FROM plugin_values WHERE scope = ? AND key = ?",
                )
                .bind(scope)
                .bind(key)
                .fetch_optional(&self.pool)
                .await
                .map_err(database)?;
                value.map_or(Ok(Value::Null), |value| {
                    serde_json::from_str::<Entry>(&value)
                        .map(|entry| json!(entry))
                        .map_err(|_| invalid("Invalid stored plugin value"))
                })
            }
            (Operation::Keys, false) => {
                let keys: Vec<String> = sqlx::query_scalar(
                    "SELECT key FROM plugin_values WHERE scope = ? ORDER BY key",
                )
                .bind(scope)
                .fetch_all(&self.pool)
                .await
                .map_err(database)?;
                Ok(json!(keys))
            }
            (Operation::Delete { key }, true) => {
                key_bytes(&key)?;
                sqlx::query("DELETE FROM plugin_values WHERE scope = ? AND key = ?")
                    .bind(scope)
                    .bind(key)
                    .execute(&self.pool)
                    .await
                    .map_err(database)?;
                Ok(Value::Null)
            }
            (Operation::Set { key, value }, true) => {
                let cost = (key_bytes(&key)? + value.cost()?) as i64;
                let serialized = serde_json::to_string(&value)
                    .map_err(|_| invalid("Invalid plugin storage value"))?;
                let mut tx = self
                    .pool
                    .begin_with("BEGIN IMMEDIATE")
                    .await
                    .map_err(database)?;
                let (count, total): (i64, i64) = sqlx::query_as("SELECT COUNT(*), COALESCE(SUM(cost), 0) FROM plugin_values WHERE scope = ? AND key != ?")
                    .bind(scope).bind(&key).fetch_one(&mut *tx).await.map_err(database)?;
                if count >= STORAGE_KEYS || total.saturating_add(cost) > STORAGE_BYTES as i64 {
                    return Err(limit());
                }
                sqlx::query("INSERT INTO plugin_values(scope, key, value, cost) VALUES(?, ?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value=excluded.value, cost=excluded.cost")
                    .bind(scope).bind(key).bind(serialized).bind(cost).execute(&mut *tx).await.map_err(database)?;
                tx.commit().await.map_err(database)?;
                Ok(Value::Null)
            }
            _ => Err(invalid("Invalid plugin storage operation")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::Connection;
    use std::fs;

    #[tokio::test]
    async fn wal_activation_retries_transient_locks_and_remains_required() {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("futureox-plugin-storage-wal-{}", crate::unique_id()));
        fs::create_dir(&dir).unwrap();
        let options = SqliteConnectOptions::new()
            .filename(dir.join("prefs.sqlite3"))
            .create_if_missing(true)
            .busy_timeout(Duration::ZERO);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone())
            .await
            .unwrap();
        sqlx::query("CREATE TABLE value (value TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO value VALUES ('retained')")
            .execute(&pool)
            .await
            .unwrap();
        let mut reader = SqliteConnection::connect_with(&options).await.unwrap();
        let mut held = reader.begin().await.unwrap();
        let value: String = sqlx::query_scalar("SELECT value FROM value")
            .fetch_one(&mut *held)
            .await
            .unwrap();
        assert_eq!(value, "retained");

        let immediate_error = sqlx::query_scalar::<_, String>("PRAGMA journal_mode=WAL")
            .fetch_one(&pool)
            .await
            .expect_err("the old one-shot WAL switch must observe the lock");
        assert_eq!(database(immediate_error).code, "PLUGIN_STORAGE_BUSY");

        let busy_error = enable_wal(&pool, Duration::from_millis(60)).await.unwrap_err();
        assert_eq!(busy_error.code, "PLUGIN_STORAGE_BUSY");
        let mode: String = sqlx::query_scalar("PRAGMA journal_mode")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(mode, "delete");

        let (activated, released) = tokio::join!(
            enable_wal(&pool, WAL_BUSY_BUDGET),
            async {
                tokio::time::sleep(Duration::from_millis(60)).await;
                held.commit().await
            }
        );
        released.unwrap();
        activated.unwrap();
        let mode: String = sqlx::query_scalar("PRAGMA journal_mode")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(mode, "wal");
        let value: String = sqlx::query_scalar("SELECT value FROM value")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(value, "retained");
        pool.close().await;
        reader.close().await.unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn enforces_max_page_count_readback_and_quick_check_on_open() {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("futureox-plugin-storage-2767-{}", crate::unique_id()));
        fs::create_dir(&dir).unwrap();
        let db = dir.join("plugin-storage-v1.sqlite3");

        let storage = PluginStorage::open(&db).await.unwrap();
        let mut conn = storage.pool.acquire().await.unwrap();
        let page_size: i64 = sqlx::query_scalar("PRAGMA page_size")
            .fetch_one(&mut *conn)
            .await
            .unwrap();
        let effective: i64 = sqlx::query_scalar("PRAGMA max_page_count")
            .fetch_one(&mut *conn)
            .await
            .unwrap();
        assert_eq!(effective, DATABASE_BYTES / page_size);
        drop(conn);
        let scope = "a".repeat(64);
        storage
            .perform(
                &scope,
                Operation::Set {
                    key: "006b".into(),
                    value: Entry::Json { json: "\"v\"".into() },
                },
                true,
            )
            .await
            .unwrap();
        storage.close().await;

        // Corrupt a database page inside the existing SQLite file (leaving the
        // 100-byte header intact so quick_check detects the B-tree corruption).
        let mut bytes = fs::read(&db).unwrap();
        assert!(bytes.len() >= page_size as usize * 2);
        let second_page = page_size as usize;
        for b in &mut bytes[second_page..second_page + 64] {
            *b = 0xFF;
        }
        fs::write(&db, &bytes).unwrap();
        let err = PluginStorage::open(&db).await.err().expect("corrupt DB must fail quick_check");
        assert!(
            matches!(err.code, "PLUGIN_STORAGE_INVALID" | "PLUGIN_STORAGE_FAILED"),
            "unexpected error code: {}",
            err.code
        );
        // Original corrupt bytes remain preserved on disk.
        assert_eq!(fs::read(&db).unwrap(), bytes);

        let _ = fs::remove_dir_all(&dir);
    }
}
