use crate::{Backend, BackendError, MAX_FRAME_BYTES, Result, document_byte_limit};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json, value::RawValue};
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub id: Value,
    pub method: String,
    /// Raw JSON text of the params object. Keeping it unparsed here avoids a
    /// second full `Value` tree: the frame is deserialized once, and each method
    /// parses its params directly into the typed struct it actually needs.
    pub params: Box<RawValue>,
    #[serde(default)]
    pub scheduling: bool,
}

#[derive(Debug, Serialize)]
pub struct Response {
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(rename = "result", skip_serializing_if = "Option::is_none")]
    pub(crate) raw_result: Option<Box<RawValue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<BackendError>,
}

pub(crate) fn failed(id: Value, error: BackendError) -> Response {
    Response {
        id,
        result: None,
        raw_result: None,
        error: Some(error),
    }
}

fn parse_params<T: DeserializeOwned>(params: &RawValue) -> Result<T> {
    serde_json::from_str(params.get())
        .map_err(|e| BackendError::new("INVALID_REQUEST", format!("Invalid parameters: {e}")))
}

fn parse_borrowed_params<'a, T: Deserialize<'a>>(params: &'a RawValue) -> Result<T> {
    serde_json::from_str(params.get())
        .map_err(|e| BackendError::new("INVALID_REQUEST", format!("Invalid parameters: {e}")))
}

fn output(value: impl Serialize) -> Result<Value> {
    serde_json::to_value(value).map_err(|e| BackendError::new("INTERNAL_ERROR", e.to_string()))
}

fn output_opened(opened: crate::workspace::Opened) -> Result<Value> {
    let crate::workspace::Opened { entry, document } = opened;
    let mut value = output(entry)?;
    value
        .as_object_mut()
        .ok_or_else(|| BackendError::new("INTERNAL_ERROR", "Opened result is not an object"))?
        .insert("document".into(), document);
    Ok(value)
}

fn output_opened_document(opened: crate::OpenedDocument) -> Result<Value> {
    let crate::OpenedDocument {
        document,
        hash,
        path,
        readonly,
        immutable,
        external_lock,
    } = opened;
    fn skip_false(value: &bool) -> bool {
        !*value
    }
    #[derive(Serialize)]
    struct OpenedMeta {
        hash: String,
        path: PathBuf,
        #[serde(skip_serializing_if = "skip_false")]
        readonly: bool,
        #[serde(skip_serializing_if = "skip_false")]
        immutable: bool,
        #[serde(rename = "externalLock", skip_serializing_if = "skip_false")]
        external_lock: bool,
    }
    let mut value = output(OpenedMeta {
        hash,
        path,
        readonly,
        immutable,
        external_lock,
    })?;
    value
        .as_object_mut()
        .ok_or_else(|| BackendError::new("INTERNAL_ERROR", "Opened document is not an object"))?
        .insert("document".into(), document);
    Ok(value)
}

fn output_recovery_record(record: crate::RecoveryRecord) -> Result<Value> {
    let crate::RecoveryRecord { entry, document } = record;
    let mut value = output(entry)?;
    value
        .as_object_mut()
        .ok_or_else(|| BackendError::new("INTERNAL_ERROR", "Recovery record is not an object"))?
        .insert("document".into(), document);
    Ok(value)
}

pub(crate) fn valid_id(id: &Value) -> bool {
    match id {
        Value::String(s) => !s.is_empty() && s.len() <= 128,
        Value::Number(n) => n
            .as_i64()
            .is_some_and(|i| (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&i)),
        _ => false,
    }
}

pub(crate) fn parse_frame(frame: &[u8]) -> std::result::Result<Request, Response> {
    if frame.len() > MAX_FRAME_BYTES {
        return Err(failed(
            Value::Null,
            BackendError::new(
                futureox_design_foundation::error_codes::FRAME_TOO_LARGE,
                "IPC frame exceeds 64 MiB",
            ),
        ));
    }
    parse_admitted_frame(frame)
}
/// Called only after private desktop transport resource admission.
pub(crate) fn parse_admitted_frame(frame: &[u8]) -> std::result::Result<Request, Response> {
    if frame.len() > crate::document_transport::transfer_byte_limit() {
        return Err(failed(
            Value::Null,
            BackendError::new(
                futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
                "Document transfer exceeds available working memory",
            ),
        ));
    }
    // Single pass: `params` is captured as raw JSON text, so no intermediate
    // `Value` tree is built for the whole frame. A syntax/EOF fault is invalid
    // JSON; a data fault (wrong type, missing/unknown field) is an invalid
    // request, matching the previous two-stage classification.
    let request: Request = match serde_json::from_slice(frame) {
        Ok(request) => request,
        Err(e) => {
            if e.is_syntax() || e.is_eof() {
                return Err(failed(
                    Value::Null,
                    BackendError::new("INVALID_JSON", e.to_string()),
                ));
            }
            // Recover a bounded request id for the error envelope without
            // materializing the document tree.
            #[derive(Deserialize)]
            struct FrameId {
                id: Value,
            }
            let id = serde_json::from_slice::<FrameId>(frame)
                .ok()
                .map(|head| head.id)
                .filter(|id| valid_id(id))
                .unwrap_or(Value::Null);
            return Err(failed(
                id,
                BackendError::new("INVALID_REQUEST", e.to_string()),
            ));
        }
    };
    if !valid_id(&request.id) {
        return Err(failed(
            Value::Null,
            BackendError::new(
                "INVALID_REQUEST",
                "Request ID must be a bounded string or safe integer",
            ),
        ));
    }
    Ok(request)
}
pub fn handle_frame(backend: &Backend, frame: &[u8]) -> Response {
    let mut response = match parse_frame(frame) {
        Ok(request) => handle_request(backend, request, &std::sync::atomic::AtomicBool::new(false)),
        Err(response) => response,
    };
    if response.result.is_none()
        && let Some(raw) = response.raw_result.take()
    {
        match serde_json::from_str::<Value>(raw.get()) {
            Ok(value) => response.result = Some(value),
            Err(error) => {
                response.error = Some(BackendError::new("INTERNAL_ERROR", error.to_string()));
            }
        }
    }
    response
}

fn dispatch_open_raw(backend: &Backend, params: &RawValue) -> Result<Box<RawValue>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct OpenPathParams {
        path: PathBuf,
        directory_id: Option<String>,
    }
    let request = parse_params::<OpenPathParams>(params)?;
    check_directory(backend, request.directory_id.as_deref(), &request.path)?;
    let mut opened = backend.open_raw(&request.path)?;
    check_directory(backend, request.directory_id.as_deref(), &request.path)?;
    if let Err(error) = touch_catalog(backend, request.directory_id.as_deref(), &request.path) {
        opened.warning = Some(format!(
            "File opened; recent metadata could not be updated: {error}"
        ));
    }
    serde_json::value::to_raw_value(&opened)
        .map_err(|e| BackendError::new("INTERNAL_ERROR", e.to_string()))
}

pub(crate) fn handle_request(
    backend: &Backend,
    request: Request,
    cancel: &std::sync::atomic::AtomicBool,
) -> Response {
    if request.method == "open" {
        return match dispatch_open_raw(backend, &request.params) {
            Ok(raw) => Response {
                id: request.id,
                result: None,
                raw_result: Some(raw),
                error: None,
            },
            Err(error) => failed(request.id, error),
        };
    }
    match dispatch(backend, &request.method, &request.params, cancel) {
        Ok(result) => Response {
            id: request.id,
            result: Some(result),
            raw_result: None,
            error: None,
        },
        Err(error) => failed(request.id, error),
    }
}

pub(crate) fn sqlite_connection_method(method: &str) -> bool {
    method.starts_with("workspace.")
        || method.starts_with("automation.")
        || matches!(
            method,
            "catalog.list"
                | "catalog.register"
                | "catalog.scan"
                | "plugin.storage.read"
                | "plugin.storage.write"
        )
}

/// Drive a SQLite future from a synchronous caller. The desktop runtime does
/// not use this for production reads and writes: those run on the dedicated
/// SQLite thread so the call does not nest `block_on`.
fn drive_sqlite(
    method: &str,
    future: impl std::future::Future<Output = Result<Value>>,
) -> Result<Value> {
    let (code, message) = if method.starts_with("catalog.") {
        ("CATALOG_UNAVAILABLE", "Catalog requires the Tokio worker")
    } else {
        (
            "WORKSPACE_UNAVAILABLE",
            "Workspace requires the Tokio worker",
        )
    };
    tokio::runtime::Handle::try_current()
        .map_err(|_| BackendError::new(code, message))?
        .block_on(future)
}

pub(crate) async fn handle_sqlite_request(
    backend: &Backend,
    request: Request,
    cancel: &std::sync::atomic::AtomicBool,
) -> Response {
    match dispatch_sqlite(backend, &request.method, &request.params, cancel).await {
        Ok(result) => Response {
            id: request.id,
            result: Some(result),
            raw_result: None,
            error: None,
        },
        Err(error) => failed(request.id, error),
    }
}

async fn dispatch_sqlite(
    backend: &Backend,
    method: &str,
    params: &RawValue,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<Value> {
    match method {
        "plugin.storage.read" | "plugin.storage.write" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request {
                scope: String,
                operation: crate::plugin_storage::Operation,
            }
            let request = parse_params::<Request>(params)?;
            backend
                .plugin_storage()?
                .perform(
                    &request.scope,
                    request.operation,
                    method == "plugin.storage.write",
                )
                .await
        }
        method if method.starts_with("automation.") => {
            let method = method.to_owned();
            crate::automation::dispatch(backend.workspace()?, &method, params).await
        }
        "workspace.observe" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Observe {
                control: futureox_design_kernel::protocol::Envelope,
                presence: crate::workspace::LocalPresence,
            }
            let request = parse_params::<Observe>(params)?;
            backend
                .workspace()?
                .observe(request.control, request.presence)
                .await
        }
        "workspace.claimWrite" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Claim {
                id: String,
                document_id: String,
            }
            let request = parse_params::<Claim>(params)?;
            let writable = backend
                .workspace()?
                .claim_write(&request.document_id, &request.id)
                .await?;
            Ok(json!({"writable": writable}))
        }
        "workspace.leave" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Leave {
                id: String,
            }
            let request = parse_params::<Leave>(params)?;
            backend.workspace()?.leave_session(&request.id).await?;
            Ok(json!({"left":true}))
        }
        "workspace.list" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct List {
                #[serde(default)]
                include_deleted: bool,
                limit: Option<i64>,
                before_updated_at: Option<i64>,
                before_id: Option<String>,
                #[serde(default)]
                deleted_only: bool,
            }
            let request = parse_params::<List>(params)?;
            backend
                .workspace()?
                .list_request(crate::workspace::list::ListRequest {
                    include_deleted: request.include_deleted,
                    limit: request.limit,
                    before_updated_at: request.before_updated_at,
                    before_id: request.before_id,
                    deleted_only: request.deleted_only,
                })
                .await
        }
        "workspace.head" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Head {
                id: String,
            }
            let request = parse_params::<Head>(params)?;
            output(
                backend
                    .workspace()?
                    .head_metadata(&request.id)
                    .await?
                    .ok_or_else(|| {
                        BackendError::new("WORKSPACE_NOT_FOUND", "Local document not found")
                    })?,
            )
        }
        "workspace.nodes" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct ReadNodes {
                id: String,
                revision: i64,
                node_ids: Vec<String>,
            }
            let req = parse_params::<ReadNodes>(params)?;
            backend
                .workspace()?
                .read_nodes(&req.id, req.revision, req.node_ids)
                .await
        }
        "workspace.open" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Open {
                id: String,
                revision: Option<i64>,
            }
            let request = parse_params::<Open>(params)?;
            output_opened(
                backend
                    .workspace()?
                    .read(&request.id, request.revision)
                    .await?,
            )
        }
        "workspace.openCurrent" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct OpenCurrent {
                id: String,
                revision: i64,
                hash: String,
            }
            let request = parse_params::<OpenCurrent>(params)?;
            let workspace = backend.workspace()?;
            if let Some(entry) = workspace
                .unchanged_head(&request.id, request.revision, &request.hash)
                .await?
            {
                output(entry)
            } else {
                output_opened(workspace.read(&request.id, None).await?)
            }
        }
        "workspace.mutationRevision" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Mutation {
                id: String,
                mutation_id: String,
            }
            let request = parse_params::<Mutation>(params)?;
            let revision = backend
                .workspace()?
                .mutation_revision(&request.id, &request.mutation_id)
                .await?;
            Ok(json!({"revision": revision}))
        }
        "workspace.commitDelta" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct CommitDelta {
                id: String,
                expected_revision: i64,
                mutation_id: String,
                delta: crate::workspace::WorkspaceDelta,
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<CommitDelta>(params)?;
            backend
                .workspace()?
                .authorize_document_write(&request.id, request.session_id.as_deref())
                .await?;
            output(
                backend
                    .workspace()?
                    .commit_delta(
                        &request.id,
                        request.expected_revision,
                        &request.mutation_id,
                        request.delta,
                    )
                    .await?,
            )
        }
        "workspace.commit" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Commit {
                document: Value,
                expected_revision: Value,
                mutation_id: String,
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<Commit>(params)?;
            if let Some(id) = request.document.get("id").and_then(Value::as_str) {
                backend
                    .workspace()?
                    .authorize_document_write(id, request.session_id.as_deref())
                    .await?;
            }
            let expected = if request.expected_revision.is_null() {
                None
            } else {
                Some(request.expected_revision.as_i64().ok_or_else(|| {
                    BackendError::new(
                        "INVALID_REQUEST",
                        "expectedRevision must be an integer or explicit null",
                    )
                })?)
            };
            output(
                backend
                    .workspace()?
                    .commit_owned(request.document, expected, &request.mutation_id)
                    .await?,
            )
        }
        "workspace.trash" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Trash {
                id: String,
                expected_revision: i64,
                mutation_id: String,
                deleted: Option<bool>,
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<Trash>(params)?;
            backend
                .workspace()?
                .authorize_document_write(&request.id, request.session_id.as_deref())
                .await?;
            output(
                backend
                    .workspace()?
                    .trash(
                        &request.id,
                        request.expected_revision,
                        &request.mutation_id,
                        request.deleted.unwrap_or(true),
                    )
                    .await?,
            )
        }
        "workspace.purge" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Purge {
                id: String,
                expected_revision: i64,
                mutation_id: String,
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<Purge>(params)?;
            backend
                .workspace()?
                .authorize_document_write(&request.id, request.session_id.as_deref())
                .await?;
            output(
                backend
                    .workspace()?
                    .purge(&request.id, request.expected_revision, &request.mutation_id)
                    .await?,
            )
        }
        "workspace.emptyTrash" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct EmptyTrash {
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<EmptyTrash>(params)?;
            output(
                backend
                    .workspace()?
                    .empty_trash_with_session(request.session_id.as_deref())
                    .await?,
            )
        }
        "workspace.revisions" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Revisions {
                id: String,
                before_revision: Option<i64>,
                #[serde(default)]
                milestones_only: bool,
            }
            let request = parse_params::<Revisions>(params)?;
            backend
                .workspace()?
                .revisions_filtered(
                    &request.id,
                    request.before_revision,
                    request.milestones_only,
                )
                .await
        }
        "workspace.restore" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Restore {
                id: String,
                revision: i64,
                expected_revision: i64,
                mutation_id: String,
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<Restore>(params)?;
            backend
                .workspace()?
                .authorize_document_write(&request.id, request.session_id.as_deref())
                .await?;
            output_opened(
                backend
                    .workspace()?
                    .restore(
                        &request.id,
                        request.revision,
                        request.expected_revision,
                        &request.mutation_id,
                    )
                    .await?,
            )
        }
        "workspace.labelRevision" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct LabelRevision {
                id: String,
                revision: i64,
                title: String,
                note: Option<String>,
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<LabelRevision>(params)?;
            backend
                .workspace()?
                .authorize_document_write(&request.id, request.session_id.as_deref())
                .await?;
            backend
                .workspace()?
                .label_revision(
                    &request.id,
                    request.revision,
                    &request.title,
                    request.note.as_deref(),
                )
                .await
        }
        "workspace.createMilestone" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct CreateMilestone {
                document_json: String,
                expected_revision: Option<i64>,
                mutation_id: String,
                title: String,
                note: Option<String>,
                #[serde(default)]
                session_id: Option<String>,
            }
            let request = parse_params::<CreateMilestone>(params)?;
            let document: Value = serde_json::from_str(&request.document_json).map_err(|_| {
                BackendError::new("INVALID_REQUEST", "documentJson must be valid JSON")
            })?;
            let document_id = document.get("id").and_then(Value::as_str).ok_or_else(|| {
                BackendError::new("INVALID_REQUEST", "Milestone document must include an ID")
            })?;
            backend
                .workspace()?
                .authorize_document_write(document_id, request.session_id.as_deref())
                .await?;
            output(
                backend
                    .workspace()?
                    .create_milestone(
                        &document,
                        request.expected_revision,
                        &request.mutation_id,
                        &request.title,
                        request.note.as_deref(),
                    )
                    .await?,
            )
        }
        "workspace.duplicateRevision" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct DuplicateRevision {
                source_id: String,
                revision: i64,
                new_id: String,
                new_name: String,
                mutation_id: String,
            }
            let request = parse_params::<DuplicateRevision>(params)?;
            output_opened(
                backend
                    .workspace()?
                    .duplicate_revision(
                        &request.source_id,
                        request.revision,
                        &request.new_id,
                        &request.new_name,
                        &request.mutation_id,
                    )
                    .await?,
            )
        }
        "catalog.list" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Empty {}
            parse_params::<Empty>(params)?;
            backend.catalog()?.list().await
        }
        "catalog.register" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Register {
                path: PathBuf,
                name: Option<String>,
            }
            let r = parse_params::<Register>(params)?;
            backend
                .catalog()?
                .register(&r.path, r.name.as_deref())
                .await
        }
        "catalog.scan" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Scan {
                directory_id: String,
                path: PathBuf,
            }
            let r = parse_params::<Scan>(params)?;
            backend
                .catalog()?
                .scan(&r.directory_id, &r.path, cancel)
                .await
        }
        _ => Err(BackendError::new(
            "UNKNOWN_METHOD",
            "Unknown desktop backend method",
        )),
    }
}

fn encode_video(params: &RawValue, cancel: &std::sync::atomic::AtomicBool) -> Result<Value> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Params {
        ffmpeg_path: PathBuf,
        frames_dir: PathBuf,
        output_path: PathBuf,
        container: String,
        fps: u32,
        frame_count: u32,
        audio_path: Option<PathBuf>,
    }
    let request = parse_params::<Params>(params)?;
    let container = match request.container.as_str() {
        "mp4" => futureox_design_kernel::ffmpeg_encode::VideoContainer::Mp4,
        "webm" => futureox_design_kernel::ffmpeg_encode::VideoContainer::Webm,
        _ => {
            return Err(BackendError::new(
                "INVALID_REQUEST",
                "container must be mp4 or webm",
            ));
        }
    };
    let receipt = futureox_design_kernel::ffmpeg_encode::encode_png_sequence_with_audio(
        &futureox_design_kernel::ffmpeg_encode::EncodePngSequence {
            ffmpeg: &request.ffmpeg_path,
            frames_dir: &request.frames_dir,
            output: &request.output_path,
            container,
            fps: request.fps,
            frame_count: request.frame_count,
            timeout: std::time::Duration::from_secs(180),
        },
        request.audio_path.as_deref(),
        cancel,
    )
    .map_err(|message| BackendError::new("VIDEO_ENCODE_FAILED", message))?;
    output(receipt)
}

fn dispatch(
    backend: &Backend,
    method: &str,
    params: &RawValue,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<Value> {
    if sqlite_connection_method(method) {
        return drive_sqlite(method, dispatch_sqlite(backend, method, params, cancel));
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Empty {}
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct PathParams {
        path: PathBuf,
        directory_id: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct SaveParams<'a> {
        path: PathBuf,
        directory_id: Option<String>,
        // Set only by the desktop host when issuing a new saved-file grant.
        #[serde(default)]
        retain_handle: bool,
        // Borrow the raw document span from the request frame instead of
        // copying the whole document into a second Box<RawValue>.
        #[serde(borrow)]
        document: &'a RawValue,
        // Value rather than Option makes an omitted baseline an invalid request.
        expected_hash: Value,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct RecoveryId {
        recovery_id: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct RecoveryWrite {
        recovery_id: String,
        document: Value,
        #[serde(default)]
        source_path: Option<String>,
        #[serde(default)]
        source_hash: Option<String>,
    }
    match method {
        "large.open" => backend.large_documents.open(parse_params(params)?, cancel),
        "large.openingView" => backend.large_documents.opening_view(parse_params(params)?),
        method if method.starts_with("large.") => {
            backend
                .large_documents
                .dispatch(method, parse_params(params)?, cancel)
        }
        "sketch.session.textTargets" => output(
            backend
                .sketch_sessions
                .text_targets(parse_params(params)?)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.textValue" => output(
            backend
                .sketch_sessions
                .text_value(parse_params(params)?)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.resizeLegacyContainer" => output(
            backend
                .sketch_sessions
                .resize_legacy_container(parse_params(params)?, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.setTextOverride" => output(
            backend
                .sketch_sessions
                .set_text_override(parse_params(params)?, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.leafFrame" => output(
            backend
                .sketch_sessions
                .leaf_frame(parse_params(params)?)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.setLeafFrame" => output(
            backend
                .sketch_sessions
                .set_leaf_frame(parse_params(params)?, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.preview" => {
            let request = parse_params::<crate::sketch_preview::Request>(params)?;
            output(
                backend
                    .sketch_sessions
                    .with_snapshot(&request.owner, request.expected_revision, |session| {
                        crate::sketch_preview::snapshot(session, &request)
                    })
                    .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
            )
        }
        "sketch.session.saveAs" => output(
            backend
                .sketch_sessions
                .save_as(parse_params(params)?, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.undo" => output(
            backend
                .sketch_sessions
                .history(parse_params(params)?, false, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.redo" => output(
            backend
                .sketch_sessions
                .history(parse_params(params)?, true, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.status" => output(
            backend
                .sketch_sessions
                .status(parse_params(params)?)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.open" => output(
            backend
                .sketch_sessions
                .open(parse_params(params)?, cancel)?,
        ),
        "sketch.session.rename" => output(
            backend
                .sketch_sessions
                .rename(parse_params(params)?, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.session.close" => output(
            backend
                .sketch_sessions
                .close(parse_params(params)?, cancel)
                .map_err(|e| BackendError::new("SKETCH_SESSION_FAILED", e))?,
        ),
        "sketch.inspect" => {
            let request = parse_params::<crate::sketch_inspect::InspectRequest>(params)?;
            output(crate::sketch_inspect::inspect(
                &backend.sketch_sessions.2,
                request,
                cancel,
            )?)
        }
        "video.encode" => encode_video(params, cancel),
        "health" => {
            parse_params::<Empty>(params)?;
            Ok(
                json!({"protocolVersion":1,"documentTransferVersion":1,"documentCapacity":{"memoryBytes":futureox_design_kernel::capacity::memory_budget_bytes()},"maxDocumentBytes":document_byte_limit(),"maxFrameBytes":MAX_FRAME_BYTES,"maxRecoveries":backend.recovery_limit(),"catalogVersion":1,"catalogAvailable":backend.catalog.is_some(),"catalogError":if backend.catalog.is_none(){Some(backend.catalog_unavailable())}else{None},"workspaceVersion":backend.workspace.as_ref().map_or(crate::workspace::SCHEMA_VERSION, |store| store.schema_version),"workspaceAvailable":backend.workspace.is_some(),"workspaceError":if backend.workspace.is_none(){Some(backend.workspace_unavailable())}else{None},"fileRecoveryAvailable":true,"maxPendingRequests":crate::runtime::MAX_PENDING,"maxPendingBytes":crate::runtime::max_pending_bytes()}),
            )
        }
        "file.poll" => {
            let request = parse_params::<PathParams>(params)?;
            output(backend.poll_file(&request.path)?)
        }
        "file.release" => {
            let request = parse_params::<PathParams>(params)?;
            backend.release_file(&request.path)?;
            Ok(json!({"released": true}))
        }
        "open" | "stat" => {
            let request = parse_params::<PathParams>(params)?;
            check_directory(backend, request.directory_id.as_deref(), &request.path)?;
            let mut result = if method == "open" {
                output_opened_document(backend.open(&request.path)?)?
            } else {
                output(backend.stat(&request.path)?)?
            };
            check_directory(backend, request.directory_id.as_deref(), &request.path)?;
            if method == "open"
                && let Err(error) =
                    touch_catalog(backend, request.directory_id.as_deref(), &request.path)
            {
                result["warning"] = json!(format!(
                    "File opened; recent metadata could not be updated: {error}"
                ));
            }
            Ok(result)
        }
        "save" => {
            let request = parse_borrowed_params::<SaveParams<'_>>(params)?;
            if !request.expected_hash.is_null() && !request.expected_hash.is_string() {
                return Err(BackendError::new(
                    "INVALID_REQUEST",
                    "expectedHash must be a SHA-256 string or explicit null",
                ));
            }
            check_directory(backend, request.directory_id.as_deref(), &request.path)?;
            let held_lock = backend.begin_file_save(&request.path)?;
            let mut saved = crate::storage::save_raw_guarded(
                &request.path,
                request.document,
                request.expected_hash.as_str(),
                || check_directory(backend, request.directory_id.as_deref(), &request.path),
            )?;
            if let Err(error) =
                check_directory(backend, request.directory_id.as_deref(), &request.path)
            {
                let warning = format!("File commit completed; directory grant changed: {error}");
                saved.warning = Some(match saved.warning {
                    Some(old) => format!("{old}; {warning}"),
                    None => warning,
                });
            }
            if let Err(error) =
                backend.finish_file_save(&saved.path, &saved.hash, held_lock, request.retain_handle)
            {
                let warning = format!("File saved; the edit lock could not be refreshed: {error}");
                saved.warning = Some(match saved.warning {
                    Some(old) => format!("{old}; {warning}"),
                    None => warning,
                });
            }
            if let Err(error) =
                touch_catalog(backend, request.directory_id.as_deref(), &request.path)
            {
                let warning = format!("File saved; recent metadata could not be updated: {error}");
                saved.warning = Some(match saved.warning {
                    Some(old) => format!("{old}; {warning}"),
                    None => warning,
                });
            }
            output(saved)
        }
        "recovery.write" => {
            let request = parse_params::<RecoveryWrite>(params)?;
            output(backend.recovery_write(
                &request.recovery_id,
                &request.document,
                request.source_path.as_deref(),
                request.source_hash.as_deref(),
            )?)
        }
        "recovery.configure" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct ConfigureRecovery {
                limit: usize,
            }
            let request = parse_params::<ConfigureRecovery>(params)?;
            output(json!({"limit": backend.recovery_set_limit(request.limit)?}))
        }
        "recovery.list" => {
            parse_params::<Empty>(params)?;
            output(backend.recovery_list()?)
        }
        "recovery.read" => output_recovery_record(
            backend.recovery_read(&parse_params::<RecoveryId>(params)?.recovery_id)?,
        ),
        "recovery.remove" => Ok(
            json!({"removed":backend.recovery_remove(&parse_params::<RecoveryId>(params)?.recovery_id)?}),
        ),
        "fonts.list" => {
            // Additive chunked enumeration: `{}` resumes (or starts) a bounded
            // scan and reports the accumulated page plus `complete`. `fresh`
            // restarts from the first root for an explicit refresh action.
            // Passing `scanId` binds continuation to that specific scan session.
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct ListFonts {
                fresh: Option<bool>,
                scan_id: Option<String>,
            }
            let request = parse_params::<ListFonts>(params)?;
            output(backend.fonts.list_page(
                request.fresh.unwrap_or(false),
                request.scan_id.as_deref(),
                cancel,
            )?)
        }
        "fonts.read" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct ReadFont {
                id: String,
            }
            let request = parse_params::<ReadFont>(params)?;
            output(backend.fonts.read(&request.id)?)
        }
        "catalog.register" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Register {
                path: PathBuf,
                name: Option<String>,
            }
            let r = parse_params::<Register>(params)?;
            let catalog = backend.catalog()?;
            tokio::runtime::Handle::try_current()
                .map_err(|_| {
                    BackendError::new("CATALOG_UNAVAILABLE", "Catalog requires the Tokio worker")
                })?
                .block_on(catalog.register(&r.path, r.name.as_deref()))
        }
        "catalog.scan" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Scan {
                directory_id: String,
                path: PathBuf,
            }
            let r = parse_params::<Scan>(params)?;
            let catalog = backend.catalog()?;
            tokio::runtime::Handle::try_current()
                .map_err(|_| {
                    BackendError::new("CATALOG_UNAVAILABLE", "Catalog requires the Tokio worker")
                })?
                .block_on(catalog.scan(&r.directory_id, &r.path, cancel))
        }
        _ => Err(BackendError::new(
            "UNKNOWN_METHOD",
            "Unknown desktop backend method",
        )),
    }
}

fn touch_catalog(backend: &Backend, id: Option<&str>, path: &std::path::Path) -> Result<()> {
    if let Some(id) = id {
        let catalog = backend.catalog()?;
        tokio::runtime::Handle::try_current()
            .map_err(|_| {
                BackendError::new("CATALOG_UNAVAILABLE", "Catalog requires the Tokio worker")
            })?
            .block_on(catalog.touch(id, path))?;
    }
    Ok(())
}
fn check_directory(backend: &Backend, id: Option<&str>, path: &std::path::Path) -> Result<()> {
    if let Some(id) = id {
        backend.catalog()?.validate_file(id, path)?;
    }
    Ok(())
}
/// State machine shared by the blocking and async frame readers.
pub(crate) struct FrameBuffer {
    bytes: Vec<u8>,
    oversized: bool,
    saw_data: bool,
    limit: usize,
}

/// First `\n` byte index, scanning eight bytes per iteration. Supported
/// targets are little-endian, so trailing zeros selects the first lane.
fn find_newline(bytes: &[u8]) -> Option<usize> {
    const LANES: u64 = 0x0101_0101_0101_0101;
    const HIGHS: u64 = 0x8080_8080_8080_8080;
    let mut chunks = bytes.chunks_exact(8);
    for (index, chunk) in (&mut chunks).enumerate() {
        let word = u64::from_le_bytes(chunk.try_into().unwrap());
        let x = word ^ 0x0a0a_0a0a_0a0a_0a0a;
        let zero = x.wrapping_sub(LANES) & !x & HIGHS;
        if zero != 0 {
            return Some(index * 8 + (zero.trailing_zeros() as usize >> 3));
        }
    }
    let remainder = chunks.remainder();
    remainder
        .iter()
        .position(|&byte| byte == b'\n')
        .map(|index| bytes.len() - remainder.len() + index)
}

impl FrameBuffer {
    pub(crate) fn new(limit: usize) -> Self {
        Self {
            bytes: Vec::new(),
            oversized: false,
            saw_data: false,
            limit,
        }
    }

    /// Process one `fill_buf` chunk. Returns the bytes to consume and whether
    /// the newline-terminated frame is complete.
    pub(crate) fn feed(&mut self, available: &[u8]) -> (usize, bool) {
        self.saw_data = true;
        let newline = find_newline(available);
        let length = newline.unwrap_or(available.len());
        if !self.oversized {
            if length > self.limit.saturating_sub(self.bytes.len()) {
                self.oversized = true;
                self.bytes.clear();
            } else {
                self.bytes.extend_from_slice(&available[..length]);
            }
        }
        (length + usize::from(newline.is_some()), newline.is_some())
    }

    pub(crate) fn finish(self) -> Option<(Vec<u8>, bool)> {
        self.saw_data.then_some((self.bytes, self.oversized))
    }

    pub(crate) fn into_frame(self) -> (Vec<u8>, bool) {
        (self.bytes, self.oversized)
    }
}

/// Reads at most limit bytes into memory. An oversized line is drained without
/// allocating it, then one error is emitted and the next request remains usable.
fn read_frame(reader: &mut impl BufRead, limit: usize) -> io::Result<Option<(Vec<u8>, bool)>> {
    let mut frame = FrameBuffer::new(limit);
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(frame.finish());
        }
        let (consumed, complete) = frame.feed(available);
        reader.consume(consumed);
        if complete {
            return Ok(Some(frame.into_frame()));
        }
    }
}

pub fn serve(
    backend: &Backend,
    reader: &mut impl BufRead,
    writer: &mut impl Write,
) -> io::Result<()> {
    let mut assembler = crate::document_transport::Assembler::default();
    while let Some((frame, oversized)) = read_frame(reader, MAX_FRAME_BYTES)? {
        let response = if oversized {
            if assembler.incomplete() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Oversized frame interrupted document transfer",
                ));
            }
            failed(
                Value::Null,
                BackendError::new(
                    futureox_design_foundation::error_codes::FRAME_TOO_LARGE,
                    "IPC frame exceeds 64 MiB",
                ),
            )
        } else {
            let Some(frame) =
                assembler.accept(frame, crate::document_transport::transfer_byte_limit())?
            else {
                continue;
            };
            match parse_admitted_frame(&frame) {
                Ok(request) => {
                    handle_request(backend, request, &std::sync::atomic::AtomicBool::new(false))
                }
                Err(response) => response,
            }
        };
        let bytes = crate::bounded_json(
            &response,
            crate::document_transport::transfer_byte_limit(),
            futureox_design_foundation::error_codes::FRAME_TOO_LARGE,
        )
        .map_err(io::Error::other)?;
        if bytes.len() <= MAX_FRAME_BYTES {
            writer.write_all(&bytes)?;
            writer.write_all(b"\n")?;
        } else {
            let id = crate::unique_id();
            for offset in (0..bytes.len()).step_by(crate::document_transport::CHUNK_BYTES) {
                writer.write_all(&crate::document_transport::chunk(&bytes, offset, &id)?)?;
            }
        }
        writer.flush()?;
    }
    if assembler.incomplete() {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "Incomplete document transfer",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sqlite_request(method: &str, params: Value) -> Request {
        Request {
            id: json!(1),
            method: method.into(),
            params: serde_json::value::to_raw_value(&params).unwrap(),
            scheduling: false,
        }
    }

    #[tokio::test]
    async fn milestone_and_label_writes_require_the_document_write_lease() {
        let root = std::env::temp_dir().join(format!("milestone-lease-{}", crate::unique_id()));
        std::fs::create_dir_all(root.join("recovery")).unwrap();
        let id = "10000000-0000-0000-0000-000000000001";
        let writer = "20000000-0000-0000-0000-000000000001";
        let observer = "20000000-0000-0000-0000-000000000002";
        let workspace = crate::workspace::WorkspaceStore::open(&root.join("workspace.sqlite3"))
            .await
            .unwrap();
        let document = json!({
            "schemaVersion": 6,
            "id": id,
            "name": "Design",
            "pages": [{"id": "10000000-0000-0000-0000-000000000002", "name": "Page", "background": "#ffffff", "children": []}],
            "nodes": {}
        });
        workspace.commit(&document, None, "seed").await.unwrap();
        let presence = crate::workspace::LocalPresence {
            id: writer.into(),
            name: "Writer".into(),
            document_id: id.into(),
            page_id: "10000000-0000-0000-0000-000000000002".into(),
            view: [0.0, 0.0, 1.0],
            cursor: None,
            selection: Vec::new(),
            writing: false,
        };
        let observed = workspace
            .observe(
                futureox_design_kernel::protocol::Envelope::Subscribe {
                    view_name: "workspace".into(),
                    view_hash: String::new(),
                },
                presence,
            )
            .await
            .unwrap();
        assert_eq!(observed["writable"], true);
        let backend = Backend::new(&root.join("recovery"))
            .unwrap()
            .with_workspace(workspace);
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let label = sqlite_request(
            "workspace.labelRevision",
            json!({"id": id, "revision": 1, "title": "Release", "sessionId": observer}),
        );
        let denied = handle_sqlite_request(&backend, label, &cancel).await;
        assert_eq!(denied.error.unwrap().code, "WORKSPACE_LOCKED");
        let document_json = serde_json::to_string(&json!({
            "schemaVersion": 6,
            "id": id,
            "name": "Milestone",
            "pages": [{"id": "10000000-0000-0000-0000-000000000002", "name": "Page", "background": "#ffffff", "children": []}],
            "nodes": {}
        }))
        .unwrap();
        let milestone = sqlite_request(
            "workspace.createMilestone",
            json!({"documentJson": document_json, "expectedRevision": 1, "mutationId": "milestone-denied", "title": "Release", "sessionId": observer}),
        );
        let denied = handle_sqlite_request(&backend, milestone, &cancel).await;
        assert_eq!(denied.error.unwrap().code, "WORKSPACE_LOCKED");
        let milestone = sqlite_request(
            "workspace.createMilestone",
            json!({"documentJson": document_json, "expectedRevision": 1, "mutationId": "milestone-allowed", "title": "Release", "sessionId": writer}),
        );
        let allowed = handle_sqlite_request(&backend, milestone, &cancel).await;
        assert!(allowed.error.is_none(), "{:?}", allowed.error);
        assert_eq!(allowed.result.unwrap()["revision"], 2);
        let label = sqlite_request(
            "workspace.labelRevision",
            json!({"id": id, "revision": 1, "title": "Release", "sessionId": writer}),
        );
        let allowed = handle_sqlite_request(&backend, label, &cancel).await;
        assert!(allowed.error.is_none(), "{:?}", allowed.error);
        assert_eq!(allowed.result.unwrap()["isMilestone"], true);
        let trash = sqlite_request(
            "workspace.trash",
            json!({"id": id, "expectedRevision": 2, "mutationId": "trash-for-empty", "deleted": true, "sessionId": writer}),
        );
        let trashed = handle_sqlite_request(&backend, trash, &cancel).await;
        assert!(trashed.error.is_none(), "{:?}", trashed.error);
        let empty_denied = handle_sqlite_request(
            &backend,
            sqlite_request("workspace.emptyTrash", json!({})),
            &cancel,
        )
        .await;
        assert_eq!(empty_denied.error.unwrap().code, "WORKSPACE_LOCKED");
        let empty_observer = handle_sqlite_request(
            &backend,
            sqlite_request("workspace.emptyTrash", json!({"sessionId": observer})),
            &cancel,
        )
        .await;
        assert_eq!(empty_observer.error.unwrap().code, "WORKSPACE_LOCKED");
        let empty_allowed = handle_sqlite_request(
            &backend,
            sqlite_request("workspace.emptyTrash", json!({"sessionId": writer})),
            &cancel,
        )
        .await;
        assert!(empty_allowed.error.is_none(), "{:?}", empty_allowed.error);
        assert_eq!(
            empty_allowed.result.unwrap()["documents"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        backend.close_stores().await;
        drop(backend);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn frame_limit_drains_and_resynchronizes() {
        let mut reader = io::Cursor::new(b"123456789\nok\nlast");
        assert_eq!(read_frame(&mut reader, 4).unwrap(), Some((vec![], true)));
        assert_eq!(
            read_frame(&mut reader, 4).unwrap(),
            Some((b"ok".to_vec(), false))
        );
        assert_eq!(
            read_frame(&mut reader, 4).unwrap(),
            Some((b"last".to_vec(), false))
        );
        assert_eq!(read_frame(&mut reader, 4).unwrap(), None);
    }
}

#[cfg(test)]
mod multipart_tests {
    use super::*;
    #[test]
    fn incomplete_replayed_and_interleaved_transfers_never_publish_a_file() {
        let root =
            std::env::temp_dir().join(format!("desktop-transfer-test-{}", crate::unique_id()));
        std::fs::create_dir(&root).unwrap();
        let backend = Backend::new(&root.join("recovery")).unwrap();
        let path = root.join("test.fd");
        let doc = json!({"schemaVersion":6,"id":"10000000-0000-0000-0000-000000000001","name":"chunked","pages":[{"id":"10000000-0000-0000-0000-000000000002","name":"Page","background":"#ffffff","children":[]}],"nodes":{},"extra":"x".repeat(crate::document_transport::CHUNK_BYTES)});
        let payload=serde_json::to_vec(&json!({"id":"save","method":"save","params":{"path":path,"expectedHash":null,"document":doc}})).unwrap();
        let first = crate::document_transport::chunk(&payload, 0, "one").unwrap();
        for suffix in [
            Vec::new(),
            first.clone(),
            crate::document_transport::chunk(
                &payload,
                crate::document_transport::CHUNK_BYTES,
                "two",
            )
            .unwrap(),
        ] {
            let mut input = first.clone();
            input.extend(suffix);
            let mut output = Vec::new();
            assert!(serve(&backend, &mut io::Cursor::new(input), &mut output).is_err());
            assert!(!path.exists());
            assert!(output.is_empty());
        }
        let mut input = first;
        input.extend(
            crate::document_transport::chunk(
                &payload,
                crate::document_transport::CHUNK_BYTES,
                "one",
            )
            .unwrap(),
        );
        let mut output = Vec::new();
        serve(&backend, &mut io::Cursor::new(input), &mut output).unwrap();
        assert!(
            serde_json::from_slice::<Value>(&output)
                .unwrap()
                .get("error")
                .is_none(),
            "{}",
            String::from_utf8_lossy(&output)
        );
        assert_eq!(backend.open(&path).unwrap().document, doc);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(all(test, unix))]
mod video_encode_tests {
    use super::handle_frame;
    use crate::Backend;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn video_encode_method_spawns_the_supplied_binary() {
        let root = std::env::temp_dir().join(format!("desktop-ffmpeg-{}", crate::unique_id()));
        std::fs::create_dir_all(&root).unwrap();
        let backend = Backend::new(&root.join("recovery")).unwrap();
        let frames = root.join("frames");
        std::fs::create_dir(&frames).unwrap();
        std::fs::write(frames.join("frame_000001.png"), b"\x89PNG\r\n\x1a\nrest").unwrap();
        let ffmpeg = root.join("ffmpeg");
        std::fs::write(
            &ffmpeg,
            r#"#!/bin/sh
out=
for arg in "$@"; do
  out=$arg
done
printf '\000\000\000\030ftypisom\000\000\000\000isomavc1' > "$out"
"#,
        )
        .unwrap();
        std::fs::set_permissions(&ffmpeg, std::fs::Permissions::from_mode(0o755)).unwrap();
        let output = root.join("motion.mp4");
        let frame = serde_json::to_vec(&json!({
            "id": "video-1",
            "method": "video.encode",
            "params": {
                "ffmpegPath": ffmpeg,
                "framesDir": frames,
                "outputPath": output,
                "container": "mp4",
                "fps": 12,
                "frameCount": 1
            }
        }))
        .unwrap();
        let response = handle_frame(&backend, &frame);
        assert!(response.error.is_none(), "{:?}", response.error);
        assert_eq!(response.result.unwrap()["container"], "mp4");
        assert!(output.is_file());
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod newline_scan_tests {
    use super::find_newline;

    #[test]
    fn swar_newline_index_matches_scalar_scan_for_every_offset_and_pattern() {
        let scalar = |bytes: &[u8]| bytes.iter().position(|&byte| byte == b'\n');
        for len in 0..=80usize {
            for newline in 0..=len {
                let mut bytes = vec![0x41u8; len];
                if newline < len {
                    bytes[newline] = b'\n';
                }
                assert_eq!(
                    find_newline(&bytes),
                    scalar(&bytes),
                    "len={len} newline={newline}"
                );
            }
        }
        let mut seed = 0x1234_5678u32;
        let alphabet = [0u8, 1, 0x0a, 0x0b, 0x80, 0xff];
        for len in 0..=96usize {
            let mut bytes = Vec::with_capacity(len);
            for _ in 0..len {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                bytes.push(alphabet[seed as usize % alphabet.len()]);
            }
            assert_eq!(
                find_newline(&bytes),
                scalar(&bytes),
                "adversarial len={len}"
            );
        }
    }
}
