//! One parser, independent bounded ordinary/large-source lanes, and async stdio.
//! Never spawn an unbounded set of tasks waiting for a semaphore. A running job
//! owns its permit inside the blocking closure, including after caller cancellation.
use crate::{
    Backend, BackendError, MAX_FRAME_BYTES,
    protocol::{self, Request, Response},
};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::{Semaphore, mpsc},
    task::JoinHandle,
};

pub const MAX_PENDING: usize = 8;
fn large_lane(method: &str) -> bool {
    // Font enumeration is bounded per request but can still take seconds on a
    // cold cache; it rides the parallel lane so ordinary save/open requests are
    // never queued behind a scan of every installed font file.
    method == "fonts.list"
        || (method.starts_with("large.")
            && !matches!(
                method,
                "large.read"
                    | "large.children"
                    | "large.status"
                    | "large.progress"
                    | "large.openingView"
            ))
}
async fn scheduling(
    writer: &mut (impl AsyncWrite + Unpin),
    id: &Value,
    phase: &str,
) -> io::Result<()> {
    write_encoded(
        writer,
        &serde_json::to_vec(&json!({"desktopScheduling":{"id":id,"phase":phase}}))
            .map_err(io::Error::other)?,
    )
    .await
}
pub fn max_pending_bytes() -> usize {
    crate::document_transport::transfer_byte_limit().saturating_add(8 * 1024 * 1024)
}
struct Input {
    parsed: std::result::Result<Request, Response>,
    bytes: usize,
}
struct Job {
    request: Request,
    bytes: usize,
}
struct Running {
    id: Value,
    scan: bool,
    cancel: Arc<AtomicBool>,
    bytes: usize,
    join: JoinHandle<io::Result<Vec<u8>>>,
}

async fn read_frame(
    reader: &mut (impl AsyncBufRead + Unpin),
) -> io::Result<Option<(Vec<u8>, bool)>> {
    let mut frame = protocol::FrameBuffer::new(MAX_FRAME_BYTES);
    loop {
        let available = reader.fill_buf().await?;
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
fn encode(response: Response) -> io::Result<Vec<u8>> {
    let bytes = crate::bounded_json(
        &response,
        crate::document_transport::transfer_byte_limit(),
        futureox_design_foundation::error_codes::FRAME_TOO_LARGE,
    )
    .map_err(io::Error::other)?;
    Ok(bytes)
}
async fn write_encoded(writer: &mut (impl AsyncWrite + Unpin), bytes: &[u8]) -> io::Result<()> {
    if bytes.len() <= MAX_FRAME_BYTES {
        if bytes.len() <= 8 * 1024 {
            let mut line = Vec::with_capacity(bytes.len() + 1);
            line.extend_from_slice(bytes);
            line.push(b'\n');
            writer.write_all(&line).await?;
        } else {
            writer.write_all(bytes).await?;
            writer.write_all(b"\n").await?;
        }
    } else {
        let id = crate::unique_id();
        let mut frame = Vec::new();
        for offset in (0..bytes.len()).step_by(crate::document_transport::CHUNK_BYTES) {
            crate::document_transport::chunk_into(bytes, offset, &id, &mut frame)?;
            writer.write_all(&frame).await?;
        }
    }
    writer.flush().await
}
async fn reply(writer: &mut (impl AsyncWrite + Unpin), response: Response) -> io::Result<()> {
    // Control replies are small. Large document response serialization is inside
    // the single blocking worker, before its permit can be released.
    write_encoded(writer, &encode(response)?).await
}
fn failed(id: Value, code: &'static str, message: &str) -> Response {
    protocol::failed(id, BackendError::new(code, message))
}

pub async fn serve<R, W>(backend: Arc<Backend>, reader: R, writer: W) -> io::Result<()>
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin,
{
    let worker_backend = backend.clone();
    serve_impl(
        backend,
        reader,
        writer,
        MAX_PENDING,
        max_pending_bytes(),
        Arc::new(move |request, cancel| protocol::handle_request(&worker_backend, request, cancel)),
    )
    .await
}

type Handler = Arc<dyn Fn(Request, &AtomicBool) -> Response + Send + Sync>;
struct SqliteJob {
    request: Request,
    cancel: Arc<AtomicBool>,
    done: tokio::sync::oneshot::Sender<Response>,
}
async fn serve_impl<R, W>(
    backend: Arc<Backend>,
    reader: R,
    mut writer: W,
    max_pending: usize,
    max_bytes: usize,
    handler: Handler,
) -> io::Result<()>
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin,
{
    // An input task may own one parsed frame and one frame in the channel. Thus
    // input staging is at most 2*transfer_byte_limit() in complete payload bytes,
    // separately from the resource-aware admitted-work queue. Individual chunks
    // stay bounded; parsed JSON/model allocation overhead is not an RSS cap.
    let (sender, mut receiver) = mpsc::channel::<io::Result<Input>>(1);
    let (stop, mut stopped) = tokio::sync::watch::channel(false);
    let input = tokio::spawn(async move {
        let mut reader = BufReader::with_capacity(128 * 1024, reader);
        let mut assembler = crate::document_transport::Assembler::default();
        loop {
            let read = tokio::select! { biased; _=stopped.changed()=>break, read=read_frame(&mut reader)=>read };
            let frame = match read {
                Ok(Some(frame)) => frame,
                Ok(None) => {
                    if assembler.incomplete() {
                        let _ = sender
                            .send(Err(io::Error::new(
                                io::ErrorKind::UnexpectedEof,
                                "Incomplete document transfer",
                            )))
                            .await;
                    }
                    break;
                }
                Err(e) => {
                    let _ = sender.send(Err(e)).await;
                    break;
                }
            };
            let frame = if frame.1 {
                if assembler.incomplete() {
                    let _ = sender
                        .send(Err(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "Oversized frame interrupted document transfer",
                        )))
                        .await;
                    break;
                }
                (
                    Err(failed(
                        Value::Null,
                        futureox_design_foundation::error_codes::FRAME_TOO_LARGE,
                        "IPC frame exceeds 64 MiB",
                    )),
                    frame.0.len(),
                )
            } else if !assembler.incomplete()
                && frame.0.len() <= 16 * 1024
                && !frame.0.starts_with(b"{\"desktopChunk\":")
            {
                // Small single-line control/RPC frames only parse the envelope
                // header with `params` kept as RawValue, so parsing inline
                // avoids a blocking-pool hop and keeps `cancel`/`health`/
                // `large.progress` responsive even when the blocking pool is
                // saturated.
                let bytes = frame.0.len();
                (protocol::parse_admitted_frame(&frame.0), bytes)
            } else {
                // Assembly and parsing run in one blocking-pool job so ordinary
                // frames pay one worker handoff instead of two. Only one
                // transfer is staged; admission precedes each allocation.
                let limit = crate::document_transport::transfer_byte_limit();
                let joined = tokio::task::spawn_blocking(move || {
                    let mut next = assembler;
                    let accepted = next.accept(frame.0, limit)?;
                    let Some(bytes) = accepted else {
                        return Ok((next, None));
                    };
                    let len = bytes.len();
                    Ok((next, Some((protocol::parse_admitted_frame(&bytes), len))))
                })
                .await;
                match joined {
                    Ok(Ok((next, Some((parsed, bytes))))) => {
                        assembler = next;
                        (parsed, bytes)
                    }
                    Ok(Ok((next, None))) => {
                        assembler = next;
                        continue;
                    }
                    Ok(Err(e)) => {
                        let _ = sender.send(Err(e)).await;
                        break;
                    }
                    Err(e) => {
                        let _ = sender.send(Err(io::Error::other(e))).await;
                        break;
                    }
                }
            };
            let (parsed, bytes) = frame;
            tokio::select! { biased; _=stopped.changed()=>break, sent=sender.send(Ok(Input{parsed,bytes}))=>{if sent.is_err(){break;}} }
        }
    });
    let slots = Arc::new(Semaphore::new(2));
    // One ordinary-lane turn at a time, but SQLite does not take a blocking-pool
    // slot. SQLx runs statements on its own connection worker; holding a pool
    // thread across that wait left file parsing with no spare thread.
    let (sqlite_tx, sqlite_rx) = std::sync::mpsc::sync_channel::<SqliteJob>(1);
    let sqlite_backend = backend.clone();
    let sqlite_handle = tokio::runtime::Handle::current();
    let sqlite_thread = std::thread::Builder::new()
        .name("sqlite-io".into())
        .spawn(move || {
            while let Ok(job) = sqlite_rx.recv() {
                let SqliteJob {
                    request,
                    cancel,
                    done,
                } = job;
                let response = sqlite_handle.block_on(protocol::handle_sqlite_request(
                    &sqlite_backend,
                    request,
                    &cancel,
                ));
                // Hand the typed response back immediately; its JSON serialization
                // runs on the blocking pool in the awaiting task, so this driver
                // thread returns to SQLite work without doing response CPU here.
                let _ = done.send(response);
            }
        })
        .map_err(io::Error::other)?;
    let mut queue = VecDeque::<Job>::new();
    let mut running: Option<Running> = None;
    let mut large_running: Option<Running> = None;
    let mut pending_bytes = 0usize;
    let mut eof = false;
    let mut failure = None;
    loop {
        for (large, lane) in [(false, &mut running), (true, &mut large_running)] {
            if lane.is_some() {
                continue;
            }
            if let Some(index) = queue
                .iter()
                .position(|job| large_lane(&job.request.method) == large)
            {
                let job = queue.remove(index).unwrap();
                if job.request.scheduling {
                    if let Err(error) = scheduling(&mut writer, &job.request.id, "running").await {
                        failure = Some(error);
                        break;
                    }
                }
                let id = job.request.id.clone();
                let scan = job.request.method == "catalog.scan"
                    || job.request.method == "fonts.list"
                    || job.request.method == "video.encode"
                    || job.request.method.starts_with("large.");
                let cancel = Arc::new(AtomicBool::new(false));
                let worker_cancel = cancel.clone();
                let sqlite = !large && protocol::sqlite_connection_method(&job.request.method);
                let join = if sqlite {
                    let (done_tx, done_rx) = tokio::sync::oneshot::channel();
                    match sqlite_tx.try_send(SqliteJob {
                        request: job.request,
                        cancel: worker_cancel,
                        done: done_tx,
                    }) {
                        Ok(()) => tokio::spawn(async move {
                            match done_rx.await {
                                Ok(response) => {
                                    // Response JSON serialization is CPU work; keep it
                                    // off the sqlite-io driver thread on the pool.
                                    match tokio::task::spawn_blocking(move || encode(response))
                                        .await
                                    {
                                        Ok(encoded) => encoded,
                                        Err(e) => encode(failed(
                                            Value::Null,
                                            "INTERNAL_ERROR",
                                            &format!("Response encoding task failed: {e}"),
                                        )),
                                    }
                                }
                                Err(_) => encode(failed(
                                    Value::Null,
                                    "WORKSPACE_UNAVAILABLE",
                                    "SQLite worker stopped",
                                )),
                            }
                        }),
                        Err(_) => {
                            let err_id = id.clone();
                            tokio::spawn(async move {
                                encode(failed(
                                    err_id,
                                    "WORKSPACE_UNAVAILABLE",
                                    "SQLite worker is unavailable",
                                ))
                            })
                        }
                    }
                } else {
                    let permit = slots
                        .clone()
                        .try_acquire_owned()
                        .expect("at most one worker per lane");
                    let worker = handler.clone();
                    tokio::task::spawn_blocking(move || {
                        let _permit = permit;
                        encode(worker(job.request, &worker_cancel))
                    })
                };
                *lane = Some(Running {
                    id,
                    scan,
                    cancel,
                    bytes: job.bytes,
                    join,
                });
            }
        }
        if failure.is_some() {
            queue.clear();
            eof = true;
            let _ = stop.send(true);
            receiver.close();
            for job in running.as_ref().into_iter().chain(large_running.as_ref()) {
                if job.scan {
                    job.cancel.store(true, Ordering::Release);
                }
            }
        }
        if eof && running.is_none() && large_running.is_none() && queue.is_empty() {
            break;
        }
        tokio::select! {
            completed=async { (&mut running.as_mut().unwrap().join).await }, if running.is_some()=> {
                let job=running.take().unwrap(); pending_bytes-=job.bytes;
                match completed {
                    Ok(Ok(bytes))=> { if failure.is_none() { if let Err(e)=write_encoded(&mut writer,&bytes).await {failure=Some(e);} } }
                    Ok(Err(e))=>{failure=Some(e);}
                    Err(e)=>{failure=Some(io::Error::other(e));}
                }
            }
            completed=async { (&mut large_running.as_mut().unwrap().join).await }, if large_running.is_some()=> {
                let job=large_running.take().unwrap(); pending_bytes-=job.bytes;
                match completed {
                    Ok(Ok(bytes))=> { if failure.is_none() { if let Err(e)=write_encoded(&mut writer,&bytes).await {failure=Some(e);} } }
                    Ok(Err(e))=>{failure=Some(e);}
                    Err(e)=>{failure=Some(io::Error::other(e));}
                }
            }
            next=receiver.recv(), if !eof && failure.is_none()=> {
                match next {
                    None=>eof=true,
                    Some(Err(e))=>{failure=Some(e);},
                    Some(Ok(input))=> {
                        let response=match input.parsed {
                            Err(response)=>Some(response),
                            Ok(request)=> {
                                if queue.iter().any(|j|j.request.id==request.id) || running.as_ref().into_iter().chain(large_running.as_ref()).any(|j|j.id==request.id) {
                                    Some(failed(request.id,"DUPLICATE_ID","Request ID is already pending"))
                                } else if request.method=="cancel" {
                                    #[derive(serde::Deserialize)] #[serde(rename_all="camelCase",deny_unknown_fields)] struct Cancel { request_id:Value }
                                    match serde_json::from_str::<Cancel>(request.params.get()) {
                                        Ok(c) if protocol::valid_id(&c.request_id)=> {
                                            let index=queue.iter().position(|j|j.request.id==c.request_id);
                                            let mut cancelled=false; let mut active=false;
                                            if let Some(index)=index { let job=queue.remove(index).unwrap(); pending_bytes-=job.bytes; cancelled=true;
                                                if let Err(e)=reply(&mut writer,failed(job.request.id,"CANCELLED","Queued request cancelled before execution")).await {failure=Some(e);}
                                            } else if let Some(job)=running.as_ref().into_iter().chain(large_running.as_ref()).find(|j|j.id==c.request_id) { active=true; if job.scan { job.cancel.store(true,Ordering::Release); } }
                                            Some(Response{id:request.id,result:Some(json!({"requestId":c.request_id,"cancelled":cancelled,"running":active})),raw_result:None,error:None})
                                        }
                                        _=>Some(failed(request.id,"INVALID_REQUEST","cancel requires a valid requestId")),
                                    }
                                } else if matches!(request.method.as_str(), "health" | "large.progress") {
                                    Some(protocol::handle_request(&backend,request,&AtomicBool::new(false)))
                                } else if queue.len()+usize::from(running.is_some())+usize::from(large_running.is_some())>=max_pending || (large_lane(&request.method) && queue.iter().filter(|j|large_lane(&j.request.method)).count()+usize::from(large_running.is_some())>=2) || input.bytes>max_bytes.saturating_sub(pending_bytes) {
                                    Some(failed(request.id,"BUSY","Request count or aggregate wire-byte budget reached; no work started"))
                                } else {
                                    if request.scheduling { if let Err(e)=scheduling(&mut writer,&request.id,"queued").await {failure=Some(e);} }
                                    if failure.is_none(){pending_bytes+=input.bytes;queue.push_back(Job{request,bytes:input.bytes});}
                                    None
                                }
                            }
                        };
                        if let Some(response)=response && failure.is_none() && let Err(e)=reply(&mut writer,response).await {failure=Some(e);}
                    }
                }
            }
        }
        if failure.is_some() {
            // A broken transport stops unstarted writes. Running atomic work is
            // always joined; no abort/cancel falsely promises rollback.
            queue.clear();
            eof = true;
            let _ = stop.send(true);
            receiver.close();
            for job in running.as_ref().into_iter().chain(large_running.as_ref()) {
                if job.scan {
                    job.cancel.store(true, Ordering::Release);
                }
            }
        }
    }
    let _ = stop.send(true);
    receiver.close();
    let _ = input.await;
    drop(sqlite_tx);
    let _ = sqlite_thread.join();
    if let Some(e) = failure {
        Err(e)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn large_lane_does_not_block_ordered_saves_and_remains_cancellable() {
        let root = std::env::temp_dir().join(format!("large-lanes-{}", crate::unique_id()));
        let backend = Arc::new(Backend::new(&root).unwrap());
        let started = Arc::new(tokio::sync::Notify::new());
        let notify = started.clone();
        let calls = Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorded = calls.clone();
        let handler: Handler = Arc::new(move |request, cancel| {
            if request.method == "large.open" {
                notify.notify_one();
                let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
                while !cancel.load(Ordering::Acquire) && std::time::Instant::now() < until {
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
            } else {
                recorded.lock().unwrap().push(request.id.clone());
            }
            Response {
                id: request.id,
                result: Some(json!({"done":true})),
                raw_result: None,
                error: None,
            }
        });
        let (mut input, read) = tokio::io::duplex(8192);
        let (write, output) = tokio::io::duplex(8192);
        let server = tokio::spawn(serve_impl(backend, read, write, 8, 8192, handler));
        let mut output = BufReader::new(output);
        async fn send(
            input: &mut tokio::io::DuplexStream,
            id: u32,
            method: &str,
            params: Value,
            scheduling: bool,
        ) {
            input
                .write_all(
                    format!(
                        "{}\n",
                        json!({"id":id,"method":method,"params":params,"scheduling":scheduling})
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
        }
        async fn read_receipt(output: &mut BufReader<tokio::io::DuplexStream>) -> Value {
            let mut line = String::new();
            tokio::time::timeout(
                std::time::Duration::from_secs(1),
                output.read_line(&mut line),
            )
            .await
            .unwrap()
            .unwrap();
            serde_json::from_str(&line).unwrap()
        }
        send(&mut input, 1, "large.open", json!({}), true).await;
        assert_eq!(
            read_receipt(&mut output).await["desktopScheduling"]["phase"],
            "queued"
        );
        assert_eq!(
            read_receipt(&mut output).await["desktopScheduling"]["phase"],
            "running"
        );
        started.notified().await;
        send(&mut input, 2, "save", json!({}), false).await;
        send(&mut input, 3, "save", json!({}), false).await;
        assert_eq!(read_receipt(&mut output).await["id"], 2);
        assert_eq!(read_receipt(&mut output).await["id"], 3);
        assert_eq!(*calls.lock().unwrap(), vec![json!(2), json!(3)]);
        send(&mut input, 4, "large.export", json!({}), false).await;
        send(&mut input, 5, "large.open", json!({}), false).await;
        assert_eq!(read_receipt(&mut output).await["error"]["code"], "BUSY");
        send(&mut input, 6, "cancel", json!({"requestId":4}), false).await;
        assert_eq!(
            read_receipt(&mut output).await["error"]["code"],
            "CANCELLED"
        );
        assert_eq!(read_receipt(&mut output).await["result"]["cancelled"], true);
        send(&mut input, 7, "cancel", json!({"requestId":1}), false).await;
        let first = read_receipt(&mut output).await;
        let second = read_receipt(&mut output).await;
        assert!(
            [first, second]
                .iter()
                .any(|r| r["id"] == 7 && r["result"]["running"] == true)
        );
        input.shutdown().await.unwrap();
        server.await.unwrap().unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn async_multipart_failure_never_dispatches_and_releases_reader() {
        use base64::Engine as _;
        use tokio::io::AsyncReadExt;
        let root = std::env::temp_dir().join(format!("forma-chunk-runtime-{}", crate::unique_id()));
        let backend = Arc::new(Backend::new(&root).unwrap());
        let payload = br#"{"id":1,"method":"save","params":{}}"#;
        let split = 13;
        let chunk = |id: &str, offset: usize, bytes: &[u8]| {
            format!("{}\n", json!({"desktopChunk":{"version":1,"id":id,"total":payload.len(),"offset":offset,"data":base64::engine::general_purpose::STANDARD.encode(bytes)}})).into_bytes()
        };
        let first = chunk("one", 0, &payload[..split]);
        let valid_tail = chunk("one", split, &payload[split..]);
        for (tail, valid) in [
            (Vec::new(), false),
            (first.clone(), false),
            (chunk("two", split, &payload[split..]), false),
            (chunk("one", usize::MAX, &payload[split..]), false),
            (valid_tail, true),
        ] {
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let seen = calls.clone();
            let handler: Handler = Arc::new(move |request, _| {
                seen.fetch_add(1, Ordering::SeqCst);
                Response {
                    id: request.id,
                    result: Some(json!({"committed":true})),
                    raw_result: None,
                    error: None,
                }
            });
            let (mut input, read) = tokio::io::duplex(4096);
            let (write, mut output) = tokio::io::duplex(4096);
            let server = tokio::spawn(serve_impl(backend.clone(), read, write, 2, 512, handler));
            input.write_all(&first).await.unwrap();
            input.write_all(&tail).await.unwrap();
            drop(input);
            let mut response = Vec::new();
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                output.read_to_end(&mut response),
            )
            .await
            .unwrap()
            .unwrap();
            let result = server.await.unwrap();
            assert_eq!(result.is_ok(), valid);
            assert_eq!(calls.load(Ordering::SeqCst), usize::from(valid));
            assert_eq!(response.is_empty(), !valid);
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn blocking_permit_survives_waiter_abort() {
        let slots = Arc::new(Semaphore::new(1));
        let permit = slots.clone().try_acquire_owned().unwrap();
        let (started, ready) = std::sync::mpsc::channel();
        let (finish, wait) = std::sync::mpsc::channel();
        let handle = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            started.send(()).unwrap();
            wait.recv().unwrap();
        });
        ready.recv().unwrap();
        handle.abort();
        assert!(slots.clone().try_acquire_owned().is_err());
        finish.send(()).unwrap();
        let _ = handle.await;
        assert!(slots.try_acquire_owned().is_ok());
    }
    #[tokio::test]
    async fn async_frame_reader_preserves_final_unterminated_frame() {
        let mut input = BufReader::new(&b"one\ntwo"[..]);
        assert_eq!(
            read_frame(&mut input).await.unwrap(),
            Some((b"one".to_vec(), false))
        );
        assert_eq!(
            read_frame(&mut input).await.unwrap(),
            Some((b"two".to_vec(), false))
        );
        assert!(read_frame(&mut input).await.unwrap().is_none());
    }
    #[tokio::test]
    async fn bounded_queue_bytes_cancel_health_and_eof_drain() {
        use tokio::io::AsyncBufReadExt;
        let root = std::env::temp_dir().join(format!("forma-runtime-{}", crate::unique_id()));
        let backend = Arc::new(Backend::new(&root).unwrap());
        let started = Arc::new(tokio::sync::Notify::new());
        let notify = started.clone();
        let (release, wait) = std::sync::mpsc::channel();
        let wait = std::sync::Mutex::new(wait);
        let calls = Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorded = calls.clone();
        let handler: Handler = Arc::new(move |request, _| {
            if request.id == 1 {
                notify.notify_one();
                wait.lock().unwrap().recv().unwrap();
            }
            recorded.lock().unwrap().push(request.id.clone());
            Response {
                id: request.id,
                result: Some(json!({"committed":true})),
                raw_result: None,
                error: None,
            }
        });
        let (mut input, read) = tokio::io::duplex(4096);
        let (write, output) = tokio::io::duplex(4096);
        let server = tokio::spawn(serve_impl(backend, read, write, 2, 512, handler));
        async fn send(input: &mut tokio::io::DuplexStream, id: i64, method: &str, params: Value) {
            input
                .write_all(
                    format!("{}\n", json!({"id":id,"method":method,"params":params})).as_bytes(),
                )
                .await
                .unwrap();
        }
        send(&mut input, 1, "save", json!({})).await;
        started.notified().await;
        send(&mut input, 3, "save", json!({"large":"x".repeat(800)})).await;
        send(&mut input, 2, "save", json!({})).await;
        send(&mut input, 4, "save", json!({})).await;
        send(&mut input, 10, "cancel", json!({"requestId":2})).await;
        send(&mut input, 11, "cancel", json!({"requestId":1})).await;
        send(&mut input, 12, "health", json!({})).await;
        let mut output = BufReader::new(output);
        let mut responses = Vec::<Value>::new();
        for _ in 0..6 {
            let mut line = String::new();
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                output.read_line(&mut line),
            )
            .await
            .unwrap()
            .unwrap();
            responses.push(serde_json::from_str(&line).unwrap());
        }
        assert_eq!(
            responses.iter().find(|r| r["id"] == 3).unwrap()["error"]["code"],
            "BUSY"
        );
        assert_eq!(
            responses.iter().find(|r| r["id"] == 4).unwrap()["error"]["code"],
            "BUSY"
        );
        assert_eq!(
            responses.iter().find(|r| r["id"] == 2).unwrap()["error"]["code"],
            "CANCELLED"
        );
        assert_eq!(
            responses.iter().find(|r| r["id"] == 11).unwrap()["result"]["running"],
            true
        );
        assert_eq!(
            responses.iter().find(|r| r["id"] == 11).unwrap()["result"]["cancelled"],
            false
        );
        // Released queue capacity is reusable. EOF drains this admitted request.
        send(&mut input, 5, "save", json!({})).await;
        input.shutdown().await.unwrap();
        release.send(()).unwrap();
        for _ in 0..2 {
            let mut line = String::new();
            output.read_line(&mut line).await.unwrap();
            let r: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(r["result"]["committed"], true);
        }
        server.await.unwrap().unwrap();
        assert_eq!(*calls.lock().unwrap(), vec![json!(1), json!(5)]);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// SQLite waits on its connection worker. A saturated blocking pool must
    /// still have a slot for other file work while that wait continues.
    #[test]
    fn sqlite_wait_does_not_consume_a_blocking_slot() {
        use std::sync::{Arc, Barrier};
        use std::time::{Duration, Instant};
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        const ID: &str = "10000000-0000-0000-0000-000000000001";
        struct Release(Option<Arc<Barrier>>);
        impl Drop for Release {
            fn drop(&mut self) {
                if let Some(barrier) = self.0.take() {
                    barrier.wait();
                }
            }
        }
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .max_blocking_threads(4)
            .enable_all()
            .build()
            .unwrap();
        let handle = runtime.handle().clone();
        let root = std::env::temp_dir().join(format!("sqlite-slot-{}", crate::unique_id()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let db = root.join("workspace.sqlite3");
        let document = json!({"schemaVersion":6,"id":ID,"name":"local design",
            "pages":[{"id":"10000000-0000-0000-0000-000000000002","name":"Page","background":"#ffffff","children":[]}],"nodes":{},
            "extensionData":{"nested":[1.23456789012345,{"future-field":"preserve"}]}});
        let (mut input, mut output, server, backend) = handle.block_on(async {
            let workspace = crate::workspace::WorkspaceStore::open(&db).await.unwrap();
            workspace
                .commit(&document, None, "create-slot")
                .await
                .unwrap();
            let backend = Arc::new(Backend::new(&root).unwrap().with_workspace(workspace));
            let (mut input, read) = tokio::io::duplex(64 * 1024);
            let (write, output) = tokio::io::duplex(64 * 1024);
            let server = tokio::spawn(serve(backend.clone(), read, write));
            let mut output = BufReader::new(output);
            input
                .write_all(
                    format!(
                        "{}\n",
                        json!({"id":1,"method":"workspace.list","params":{}})
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            let mut line = String::new();
            output.read_line(&mut line).await.unwrap();
            let listed: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(listed["result"]["documents"][0]["id"], ID);
            assert_eq!(listed["result"]["documents"][0]["revision"], 1);
            (input, output, server, backend)
        });
        let entered = Arc::new(Barrier::new(4));
        let release = Arc::new(Barrier::new(4));
        let mut blockers = Vec::new();
        for _ in 0..3 {
            let entered = entered.clone();
            let release = release.clone();
            blockers.push(handle.spawn_blocking(move || {
                entered.wait();
                release.wait();
            }));
        }
        entered.wait();
        let release_guard = Release(Some(release));
        let (delay, committed) = handle.block_on(async {
            use sqlx::{Connection, Executor, sqlite::{SqliteConnectOptions, SqliteConnection}};
            // Build options from the path: a `sqlite://` URL parses Windows
            // drive paths as a query parameter.
            let mut external = SqliteConnection::connect_with(
                &SqliteConnectOptions::new().filename(&db),
            )
            .await
            .unwrap();
            external.execute("BEGIN IMMEDIATE").await.unwrap();
            let mut next = document.clone();
            next["name"] = json!("after the lock");
            input
                .write_all(
                    format!(
                        "{}\n",
                        json!({"id":2,"method":"workspace.commit","params":{"document":next,"expectedRevision":1,"mutationId":"pool-wait"},"scheduling":true})
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            let mut running = false;
            for _ in 0..4 {
                let mut line = String::new();
                tokio::time::timeout(Duration::from_secs(3), output.read_line(&mut line))
                    .await
                    .unwrap()
                    .unwrap();
                let value: Value = serde_json::from_str(&line).unwrap();
                if value["desktopScheduling"]["phase"] == "running" {
                    running = true;
                    break;
                }
            }
            assert!(running, "SQLite commit did not start");
            tokio::time::sleep(Duration::from_millis(40)).await;
            let (tx, rx) = tokio::sync::oneshot::channel();
            let sent = Instant::now();
            let probe = tokio::task::spawn_blocking(move || {
                let _ = tx.send(Instant::now());
            });
            let delay = match tokio::time::timeout(Duration::from_millis(200), rx).await {
                Ok(Ok(started)) => started.saturating_duration_since(sent),
                _ => Duration::from_millis(200),
            };
            external.execute("ROLLBACK").await.unwrap();
            external.close().await.unwrap();
            let mut committed = None;
            for _ in 0..4 {
                let mut line = String::new();
                tokio::time::timeout(Duration::from_secs(3), output.read_line(&mut line))
                    .await
                    .unwrap()
                    .unwrap();
                let value: Value = serde_json::from_str(&line).unwrap();
                if value["id"] == 2 && value.get("result").is_some() {
                    committed = Some(value);
                    break;
                }
            }
            probe.await.unwrap();
            input.shutdown().await.unwrap();
            server.await.unwrap().unwrap();
            backend.close_stores().await;
            (delay, committed)
        });
        drop(release_guard);
        for blocker in blockers {
            handle.block_on(blocker).unwrap();
        }
        let committed = committed.expect("commit result missing");
        assert_eq!(committed["result"]["revision"], 2);
        assert!(
            delay < Duration::from_millis(150),
            "SQLite busy wait occupied the last blocking slot: {delay:?}"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn small_control_frames_stay_responsive_when_blocking_pool_is_saturated() {
        use std::sync::{Arc, Barrier};
        use std::time::Duration;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        struct Release(Option<Arc<Barrier>>);
        impl Drop for Release {
            fn drop(&mut self) {
                if let Some(barrier) = self.0.take() {
                    barrier.wait();
                }
            }
        }

        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .max_blocking_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let handle = runtime.handle().clone();
        let root = std::env::temp_dir().join(format!("fo-ctrl-sat-{}", crate::unique_id()));
        std::fs::create_dir_all(&root).unwrap();
        let backend = Arc::new(Backend::new(&root).unwrap());

        // Saturate every blocking-pool thread before sending control RPCs.
        let entered = Arc::new(Barrier::new(3));
        let release = Arc::new(Barrier::new(3));
        let mut blockers = Vec::new();
        for _ in 0..2 {
            let entered = Arc::clone(&entered);
            let release = Arc::clone(&release);
            blockers.push(handle.spawn_blocking(move || {
                entered.wait();
                release.wait();
            }));
        }
        entered.wait();
        let release_guard = Release(Some(release));

        handle.block_on(async {
            let (mut input, read) = tokio::io::duplex(8192);
            let (write, output) = tokio::io::duplex(8192);
            let server = tokio::spawn(serve(Arc::clone(&backend), read, write));
            let mut output = BufReader::new(output);
            input
                .write_all(b"{\"id\":1,\"method\":\"health\",\"params\":{}}\n")
                .await
                .unwrap();
            input
                .write_all(b"{\"id\":2,\"method\":\"cancel\",\"params\":{\"requestId\":\"absent\"}}\n")
                .await
                .unwrap();
            let mut first = String::new();
            let mut second = String::new();
            tokio::time::timeout(Duration::from_millis(500), output.read_line(&mut first))
                .await
                .expect("health must not stall behind a saturated blocking pool")
                .unwrap();
            tokio::time::timeout(Duration::from_millis(500), output.read_line(&mut second))
                .await
                .expect("cancel must not stall behind a saturated blocking pool")
                .unwrap();
            let v1: Value = serde_json::from_str(&first).unwrap();
            let v2: Value = serde_json::from_str(&second).unwrap();
            assert_eq!(v1["id"], 1);
            assert_eq!(v1["result"]["protocolVersion"], 1);
            assert_eq!(v2["id"], 2);
            assert_eq!(v2["result"]["cancelled"], false);
            input.shutdown().await.unwrap();
            server.await.unwrap().unwrap();
        });

        drop(release_guard);
        for blocker in blockers {
            handle.block_on(blocker).unwrap();
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
