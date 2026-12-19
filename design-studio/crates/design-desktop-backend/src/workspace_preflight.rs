use super::{
    Result, SCHEMA_VERSION, SqliteConnectOptions, SqlitePoolOptions, WorkspaceStore,
    performance_pragmas, preflight_connect,
};

impl WorkspaceStore {
    /// A current schema can defer its scan to the writable pool. The pool
    /// always checks the file it actually opened before migration or WAL setup.
    /// Older schemas, recovery and read-only opens retain full preflight checks.
    pub(super) async fn preflight(
        options: SqliteConnectOptions,
        defer_current: bool,
    ) -> Result<i64> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .after_connect(|connection, _| {
                Box::pin(async move { performance_pragmas(connection).await })
            })
            .connect_with(options)
            .await
            .map_err(preflight_connect)?;
        let result = async {
            if defer_current {
                let version: i64 = sqlx::query_scalar("PRAGMA user_version")
                    .fetch_one(&pool)
                    .await
                    .map_err(preflight_connect)?;
                if (super::COMPATIBLE_SCHEMA_VERSION..=SCHEMA_VERSION).contains(&version) {
                    return Ok(version);
                }
            }
            Self::inspect(&pool).await
        }
        .await;
        pool.close().await;
        result
    }
}
