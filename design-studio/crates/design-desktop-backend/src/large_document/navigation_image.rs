//! The exact store owns the document until publication. Its disposable
//! display copy can then seed otherwise empty regions of the source canvas.
use super::*;
use std::sync::{
    Arc, OnceLock, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};

type Completion = Arc<OnceLock<Option<Value>>>;
struct Work {bytes:u64,run:Option<Box<dyn FnOnce()+Send>>,result:Completion}
impl Drop for Work {
    fn drop(&mut self){let _=self.result.set(None);}
}
struct Queue {running_bytes:u64,next:Option<Work>}
static QUEUE:Mutex<Queue>=Mutex::new(Queue{running_bytes:0,next:None});

fn packaged_fallback_font() -> Option<Arc<Vec<u8>>> {
    static FALLBACK_FONT: OnceLock<Option<Arc<Vec<u8>>>> = OnceLock::new();
    FALLBACK_FONT
        .get_or_init(|| {
            // Same packaged fallback font used by design-prepare.
            let executable = std::env::current_exe().ok()?;
            let font = executable.parent()?.parent()?.join("fonts/NotoSansSC.ttf");
            if fs::metadata(&font).ok()?.len() > 48 * 1024 * 1024 {
                return None;
            }
            fs::read(font).ok().map(Arc::new)
        })
        .clone()
}

fn enqueue(work:Work,material:bool,budget:u64)->bool {
    let (accepted, dropped_work) = {
        let mut queue=QUEUE.lock().unwrap_or_else(|e|e.into_inner());
        if queue.running_bytes!=0 {
            if !material||queue.running_bytes.saturating_add(work.bytes)>budget{
                // Drop rejected Work (which captures a full Document) outside QUEUE.
                (false, Some(work))
            } else {
                // Drop replaced pending Work outside QUEUE to avoid freeing a large Document under lock.
                let replaced = queue.next.replace(work);
                (true, replaced)
            }
        } else {
            queue.running_bytes=work.bytes;
            let spawned=std::thread::Builder::new().name("source navigation image".into()).spawn(move||{
                let mut work=work;
                loop {
                    if let Some(run)=work.run.take(){
                        if let Err(payload)=std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)){
                            futureox_design_foundation::panic_hook::report_caught_panic("navigation-image", payload.as_ref());
                        }
                    }
                    drop(work);
                    let mut q=QUEUE.lock().unwrap_or_else(|e|e.into_inner());
                    let Some(next)=q.next.take() else {q.running_bytes=0;return};
                    q.running_bytes=next.bytes;work=next;
                }
            });
            if spawned.is_err(){
                queue.running_bytes=0;
                (false, None)
            } else {
                (true, None)
            }
        }
    };
    drop(dropped_work);
    accepted
}


// Only the disposable navigation copy may inline a bounded original bitmap.
// Source paths are granted by the native session, never by document data.
fn materialize_source_bitmaps(
    mut document: futureox_design_kernel::scene::Document,
    source_directory: &Path,
) -> std::result::Result<futureox_design_kernel::scene::Document, String> {
    use futureox_design_kernel::{source_bitmap_pixels::{Access, Directory, is_source}, render_cancellation};
    let owner = source_directory.file_name().and_then(|v| v.to_str()).ok_or("Invalid navigation source owner")?;
    let directory: Directory = serde_json::from_value(json!({
        "owner":owner, "directory":source_directory.join("bitmaps"),
    })).map_err(|e| e.to_string())?;
    let access = Access::new(directory);
    let mut cache: BTreeMap<Arc<str>, Arc<str>> = BTreeMap::new();
    let mut encoded_bytes = 0usize;
    // Smaller than the renderer's 32 MiB URI allowance, including base64.
    const MAX_ENCODED: usize = 24 * 1024 * 1024;
    for node in document.nodes.values_mut() {
        render_cancellation::checkpoint()?;
        for paint in node.fills.iter_mut().chain(node.strokes.iter_mut().map(|s| &mut s.paint)) {
            let Some(uri) = paint.image.as_mut() else { continue };
            if !is_source(uri) { continue }
            if let Some(value) = cache.get(uri) {
                *uri = value.clone();
                continue
            }
            if cache.len() >= 512 { return Err("Navigation bitmap working set exceeded".into()) }
            let bitmap = access.resolve(uri)?;
            let [width,height] = bitmap.size();
            if width.max(height) > 8192 || u64::from(width)*u64::from(height)>16_777_216 {
                return Err("Navigation source bitmap is too large".into());
            }
            let png = bitmap.png()?;
            // Preflight expansion before allocating the new base64 string.
            let estimate = png.len().checked_add(2).and_then(|v| (v/3).checked_mul(4)).and_then(|v| v.checked_add(22))
                .ok_or("Navigation bitmap budget overflow")?;
            encoded_bytes = encoded_bytes.checked_add(estimate).ok_or("Navigation bitmap budget overflow")?;
            if encoded_bytes > MAX_ENCODED { return Err("Navigation bitmap working set exceeded".into()) }
            let inline: Arc<str> = futureox_design_kernel::interop::image_data_uri_public(&png).into();
            cache.insert(uri.clone(), inline.clone());
            *uri = inline;
        }
    }
    Ok(document)
}

pub(super) struct NavigationImage {
    cancel: Arc<AtomicBool>,
    result: Completion,
}
impl Drop for NavigationImage {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}
impl NavigationImage {
    pub(super) fn start(
        document: futureox_design_kernel::scene::Document,
        page: String,
        bounds: canvas_layout::Box2,
        store_bytes: u64,
        material_window:bool,
        source_directory: PathBuf,
    ) -> Option<Self> {
        // This is an allowance for one optional concurrent copy, not a limit
        // on the original document, its authoritative snapshot or exports.
        let budget=(384*1024*1024).min(futureox_design_kernel::capacity::memory_budget_bytes()/4);
        if (!material_window&&document.nodes.len()<20_000)||store_bytes==0||store_bytes>budget||
            std::env::var("CORE_SOURCE_OVERVIEW").as_deref()==Ok("0"){return None;}
        let cancel = Arc::new(AtomicBool::new(false));
        let result = Arc::new(OnceLock::new());
        let interrupted = cancel.clone();
        let completion=result.clone();
        let run=move||{
                if interrupted.load(Ordering::Acquire){return;}
                let started = Instant::now();
                let render = || {
                    let font = packaged_fallback_font()?;
                    let image = futureox_design_kernel::render_cancellation::with_probe(
                        move || {
                            interrupted.load(Ordering::Acquire)
                                || started.elapsed() >= Duration::from_secs(30)
                        },
                        || {
                            let document = materialize_source_bitmaps(document, &source_directory)?;
                            let world=[bounds.x,bounds.y,bounds.width,bounds.height];
                            if material_window{
                                let mut engine=futureox_design_kernel::Engine::new();engine.load_font(&font)?;
                                futureox_design_kernel::navigation_image::render_overview_window(&mut engine,document,page,world)
                            }else{futureox_design_kernel::navigation_image::render(document,page,world,&font)}
                        },
                    )
                    .ok()?;
                    Some(
                        json!({"bounds":bounds,"width":image.width,"height":image.height,"scale":image.scale,
                    "png":futureox_design_runtime::native_accel::base64_encode(&image.png)}),
                    )
                };
                let _=completion.set(render());
        };
        if !enqueue(Work{bytes:store_bytes,result:result.clone(),run:Some(Box::new(run))},material_window,budget){return None;}
        Some(Self { cancel, result })
    }
    pub(super) fn pending(&self)->bool {self.result.get().is_none()}
    pub(super) fn poll(&self) -> Value {
        match self.result.get() {
            Some(Some(image)) => json!({"phase":"ready","image":image}),
            None => json!({"phase":"pending"}),
            Some(None) => json!({"phase":"unavailable"}),
        }
    }
}

#[cfg(test)]
mod source_navigation_tests {
    use super::*;
    use futureox_design_kernel::scene::Document;

    fn document(uri: &str) -> Document {
        serde_json::from_value(json!({
            "schemaVersion":7,"id":"d","name":"Bitmap",
            "pages":[{"id":"p","name":"p","children":["b"],"background":"#ffffff"}],
            "nodes":{"b":{"id":"b","kind":"rectangle","width":1,"height":1,
                "fills":[{"kind":"image","color":"#000000","image":uri,"fit":"stretch"},
                         {"kind":"image","color":"#000000","image":uri,"fit":"stretch"}]}}
        })).unwrap()
    }

    #[test]
    fn navigation_inlines_only_immutable_owned_source_bitmap() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source-owner");
        let bitmaps = source.join("bitmaps");
        fs::create_dir_all(&bitmaps).unwrap();
        let name = format!("{}-1x1.png", "ab".repeat(32));
        let path = bitmaps.join(&name);
        let mut encoded = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut encoded, 1, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.write_header().unwrap().write_image_data(&[10, 20, 30, 255]).unwrap();
        }
        fs::write(&path, &encoded).unwrap();
        let uri = format!("design-app://app/source-image/source-owner/{name}");
        let original = document(&uri);
        let copy = materialize_source_bitmaps(original.clone(), &source).unwrap();
        let expected = futureox_design_kernel::interop::image_data_uri_public(&encoded);
        let fills = &copy.nodes["b"].fills;
        assert_eq!(fills[0].image.as_deref(), Some(expected.as_str()));
        assert!(Arc::ptr_eq(fills[0].image.as_ref().unwrap(), fills[1].image.as_ref().unwrap()));
        assert_eq!(original.nodes["b"].fills[0].image.as_deref(), Some(uri.as_str()));
        assert_eq!(fs::read(&path).unwrap(), encoded);
        for rejected in [
            uri.replace("source-owner", "foreign-owner"),
            uri.replace(&name, "../secret.png"),
            uri.replace("-1x1.png", "-8193x1.png"),
            uri.replace("ab", "cd"),
        ] {
            assert!(materialize_source_bitmaps(document(&rejected), &source).is_err());
        }
        assert!(futureox_design_kernel::render_cancellation::with_probe(
            || true, || materialize_source_bitmaps(original.clone(), &source),
        ).is_err());

        #[cfg(unix)]
        {
            fs::remove_file(&path).unwrap();
            let outside = temp.path().join("outside.png");
            fs::write(&outside, &encoded).unwrap();
            std::os::unix::fs::symlink(&outside, &path).unwrap();
            assert!(materialize_source_bitmaps(original, &source).is_err());
        }
    }
}
