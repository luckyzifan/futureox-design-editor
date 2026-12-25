//! Modeled Sketch source-storage regressions, not real-device/GPU acceptance.
use super::*;
use crate::digest_hex;
use std::sync::atomic::AtomicUsize;

const RECT: &str = "10000000-0000-4000-8000-000000000001";
const OTHER: &str = "10000000-0000-4000-8000-000000000002";
const PAGE: &str = "10000000-0000-4000-8000-000000000010";
const SOURCE_PAGE: &str = r#"{
  "_class":"page", "do_objectID":"10000000-0000-4000-8000-000000000010",
  "name":"source page", "privatePage": { "number":1e+02, "signedZero":-0.0 },
  "layers":[
    {"_class":"rectangle","do_objectID":"10000000-0000-4000-8000-000000000001","name":"original rectangle","frame":{"x":0,"y":0,"width":100,"height":80},"fixedRadius":0,"userInfo": { "com.vendor.raw": { "bytes":1e+02, "zero":-0.0 }, "com.futureox.design-kernel": { "unknownFutureField": [ 1, 2, 3 ] } }},
    {"_class":"rectangle","do_objectID":"10000000-0000-4000-8000-000000000002","name":"cold sibling","frame":{"x":120,"y":0,"width":20,"height":20},"privateUnknown": { "bytes":1e+02 }}
  ]
}"#;

#[test]
fn session_reads_run_concurrently_while_mutations_stay_exclusive() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    std::thread::scope(|scope| {
        let guard = f.sessions.current.read().unwrap();
        let sessions = &f.sessions;
        let pending = Fixture::request(&status, json!({}));
        let reply = scope
            .spawn(move || sessions.dispatch("large.status", pending, &AtomicBool::new(false)))
            .join()
            .unwrap()
            .unwrap();
        assert_eq!(reply["revision"], status["revision"]);
        drop(guard);
    });
    let blocked = std::thread::scope(|scope| {
        let guard = f.sessions.current.write().unwrap();
        let sessions = &f.sessions;
        let pending = Fixture::request(&status, json!({}));
        let error = scope
            .spawn(move || sessions.dispatch("large.status", pending, &AtomicBool::new(false)))
            .join()
            .unwrap()
            .unwrap_err();
        drop(guard);
        error
    });
    assert_eq!(blocked.code, "BUSY");
    assert_eq!(
        f.call(&status, "large.status", json!({})).unwrap()["revision"],
        status["revision"]
    );
}

#[test]
fn indexed_spool_preserves_exact_bytes_and_hash_across_short_reads() {
    struct Short(std::io::Cursor<Vec<u8>>);
    impl Read for Short {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            let n = b.len().min(3);
            self.0.read(&mut b[..n])
        }
    }
    let bytes = SOURCE_PAGE.as_bytes();
    let mut output = Vec::new();
    let mut hash = Sha256::new();
    let mut count = 0;
    let mut tee = IndexedSpool {
        inner: Short(std::io::Cursor::new(bytes.to_vec())),
        output: &mut output,
        hash: &mut hash,
        bytes: &mut count,
    };
    let index = large_json::scan(&mut tee, 1024 * 1024, |_, _| Ok(())).unwrap();
    assert_eq!(count, bytes.len() as u64);
    assert_eq!(index.bytes, count);
    assert_eq!(output, bytes);
    assert_eq!(digest_hex(&hash.finalize()[..]), digest(bytes));
}

struct Fixture {
    root: PathBuf,
    source: PathBuf,
    members: BTreeMap<String, Vec<u8>>,
    sessions: Sessions,
}
impl Fixture {
    fn new(page: &str) -> (Self, Value) {
        Self::with_metadata(page, br#"{"version":136,"unknownMeta": [ 1, 2 ]}"#)
    }

    fn with_metadata(page: &str, metadata: &[u8]) -> (Self, Value) {
        Self::with_assets(page, metadata, BTreeMap::new())
    }

    fn with_assets(
        page: &str,
        metadata: &[u8],
        assets: BTreeMap<String, Vec<u8>>,
    ) -> (Self, Value) {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "futureox-source-roundtrip-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let source = root.join("modeled.sketch");
        let mut members = BTreeMap::from([
            ("meta.json".into(), metadata.to_vec()),
            (
                "document.json".into(),
                format!(r#"{{"colorSpace":1,"pages":[{{"_ref":"pages/{PAGE}"}}]}}"#).into_bytes(),
            ),
            (format!("pages/{PAGE}.json"), page.as_bytes().to_vec()),
            ("user.json".into(), br#"{ "opaque": -0.0 }"#.to_vec()),
            ("previews/preview.png".into(), vec![0, 1, 255, 128, 17]),
        ]);
        members.extend(assets);
        let mut zip = zip::ZipWriter::new(File::create(&source).unwrap());
        for (name, bytes) in &members {
            zip.start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        let sessions = Sessions::new(root.join("cache"));
        let status = sessions
            .open(
                Open {
                    opening_preview: false,
                    path: source.clone(),
                    document_id: "source-test".into(),
                    session_epoch: 1,
                },
                &AtomicBool::new(false),
            )
            .unwrap();
        (
            Self {
                root,
                source,
                members,
                sessions,
            },
            status,
        )
    }
    fn request(status: &Value, extra: Value) -> Request {
        let mut request = json!({"owner":status["owner"], "expectedRevision":status["revision"]});
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(request).unwrap()
    }
    fn call(&self, status: &Value, method: &str, extra: Value) -> Result<Value> {
        self.sessions.dispatch(
            method,
            Self::request(status, extra),
            &AtomicBool::new(false),
        )
    }
    fn key(&self, id: &str) -> String {
        let slot = self.sessions.current.write().unwrap();
        let session = slot.as_ref().unwrap();
        let matches = session
            .parts
            .iter()
            .enumerate()
            .flat_map(|(p, part)| {
                part.index
                    .entries
                    .iter()
                    .enumerate()
                    .filter(move |(_, e)| e.id == id)
                    .map(move |(n, _)| format!("{p}:{n}"))
            })
            .collect::<Vec<_>>();
        assert_eq!(matches.len(), 1);
        matches[0].clone()
    }
    fn snapshot(
        &self,
    ) -> (
        Vec<u8>,
        BTreeMap<PathBuf, Vec<u8>>,
        Value,
        Option<projection::Projection>,
    ) {
        fn collect(root: &Path, directory: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) {
            for entry in fs::read_dir(directory).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    collect(root, &path, files);
                } else {
                    files.insert(
                        path.strip_prefix(root).unwrap().to_owned(),
                        fs::read(path).unwrap(),
                    );
                }
            }
        }
        let slot = self.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        // Include index/checkpoint/spill files, not only the original part spools.
        let mut files = BTreeMap::new();
        collect(&s.directory, &s.directory, &mut files);
        let scene = s
            .scene
            .as_ref()
            .map(|scene| {
                json!({"key":scene.key,"revision":scene.revision,
            "document":scene.document,"bytes":scene.bytes,"hash":scene.hash,
            "initialDto":fs::read(&scene.path).unwrap()})
            })
            .unwrap_or(Value::Null);
        (
            serde_json::to_vec(s).unwrap(),
            files,
            scene,
            s.projection.clone(),
        )
    }
    fn export_members(&self, status: &Value, name: &str) -> BTreeMap<String, Vec<u8>> {
        let output = self.root.join(name);
        self.call(status, "large.export", json!({"path":output}))
            .unwrap();
        let mut archive = zip::ZipArchive::new(File::open(output).unwrap()).unwrap();
        (0..archive.len())
            .map(|i| {
                let mut member = archive.by_index(i).unwrap();
                let name = String::from_utf8_lossy(member.name_raw()).into_owned();
                let mut bytes = Vec::new();
                member.read_to_end(&mut bytes).unwrap();
                (name, bytes)
            })
            .collect()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn duplicate_file_backed_bitmap_keeps_the_original_member() {
    const GROUP: &str = "10000000-0000-4000-8000-000000000030";
    const COPY: &str = "10000000-0000-4000-8000-000000000031";
    const MEMBER: &str = "images/source-photo.png";
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 1, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[11, 67, 139, 255]).unwrap();
        writer.finish().unwrap();
    }
    let export_options = json!({"_class":"exportOptions","exportFormats":[{
        "_class":"exportFormat","fileFormat":"png","scale":2.,"name":"@2x",
        "originalVendorPreset":42
    }]});
    let bitmap_options = json!({"_class":"exportOptions","shouldTrim":true,"exportFormats":[{
        "_class":"exportFormat","fileFormat":"png","scale":1.25,"name":"-proof",
        "originalVendorPreset":7
    }]});
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    page["layers"][0] = json!({
        "_class":"group","do_objectID":GROUP,"name":"bitmap working set",
        "exportOptions":export_options,
        "frame":{"x":0,"y":0,"width":32,"height":32},
        "layers":[{
            "_class":"bitmap","do_objectID":RECT,"name":"owned bitmap",
            "frame":{"x":0,"y":0,"width":32,"height":32},
            "exportOptions":bitmap_options,
            "image":{"_class":"MSJSONFileReference","_ref_class":"MSImageData","_ref":MEMBER}
        }],
    });
    let (fixture, status) = Fixture::with_assets(
        &page.to_string(),
        br#"{"version":136}"#,
        BTreeMap::from([
            (MEMBER.into(), png.clone()),
            // A large unrelated ZIP member selects the file-backed bitmap path.
            (
                "images/cold-payload.bin".into(),
                vec![0x7b; 17 * 1024 * 1024],
            ),
        ]),
    );
    let working_key = fixture.key(GROUP);
    fixture
        .call(&status, "large.scene", json!({"key":working_key}))
        .unwrap();
    let (mut children, mut duplicate, preset_bindings) = {
        let lock = fixture.sessions.current.write().unwrap();
        let doc = &lock.as_ref().unwrap().scene.as_ref().unwrap().document;
        assert!(!doc.nodes[GROUP].export_settings.is_empty());
        let bindings = &doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"][RECT]
            ["bindings"];
        let preset_bindings: BTreeMap<_, _> = interop::SKETCH_EXPORT_PRESET_BINDINGS
            .into_iter()
            .map(|key| (key, bindings[key].as_str().unwrap().to_owned()))
            .collect();
        (
            doc.nodes[GROUP].children.clone(),
            doc.nodes[RECT].clone(),
            preset_bindings,
        )
    };
    let original_uri = duplicate.fills[0].image.as_deref().unwrap().to_owned();
    assert!(original_uri.starts_with("design-app://app/source-image/"));
    duplicate.id = COPY.into();
    duplicate.transform.0[4] = 48.;
    duplicate.export_settings[0].id = "copied-preset".into();
    children.push(COPY.into());

    duplicate.fills[0].image = Some("design-app://app/source-image/foreign/foreign.png".into());
    let before = fixture.snapshot();
    let rejected = fixture.call(&status, "large.sceneCommit", json!({
        "key":working_key, "requestId":"outside-source-bitmap",
        "json":json!({"subtree":{COPY:duplicate},"nodePatches":{GROUP:{"set":{"children":children}}},
            "copiedExportMetadata":{COPY:preset_bindings}}).to_string(),
    }));
    assert!(rejected.is_err());
    assert_eq!(
        fixture.snapshot(),
        before,
        "rejection kept the working copy and history"
    );

    duplicate.fills[0].image = Some(original_uri.into());
    let mut forged_preset = preset_bindings.clone();
    forged_preset.insert("sketchTrimTransparentPixels", "false".into());
    let rejected = fixture.call(&status, "large.sceneCommit", json!({
        "key":working_key, "requestId":"unproven-bitmap-preset",
        "json":json!({"subtree":{COPY:duplicate},"nodePatches":{GROUP:{"set":{"children":children}}},
            "copiedExportMetadata":{COPY:forged_preset}}).to_string(),
    }));
    assert!(rejected.is_err());
    assert_eq!(
        fixture.snapshot(),
        before,
        "unproven preset kept the working copy and history"
    );

    let committed = fixture.call(&status, "large.sceneCommit", json!({
        "key":working_key, "requestId":"duplicate-source-bitmap",
        "json":json!({"subtree":{COPY:duplicate},"nodePatches":{GROUP:{"set":{"children":children}}},
            "copiedExportMetadata":{COPY:preset_bindings}}).to_string(),
    })).unwrap();
    assert_eq!(committed["revision"], 1);
    let members = fixture.export_members(&committed, "duplicated.sketch");
    let page: Value = serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    assert_eq!(page["layers"][0]["exportOptions"], export_options);
    let layers = page["layers"][0]["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 2);
    assert_eq!(layers[0]["image"]["_ref"], MEMBER);
    let exported_link = layers[1]["image"]["_ref"].as_str().or_else(|| {
        layers[1]
            .pointer("/style/fills")
            .and_then(Value::as_array)?
            .iter()
            .find_map(|fill| fill["image"]["_ref"].as_str())
    });
    assert_eq!(
        exported_link,
        Some(MEMBER),
        "duplicate class: {}",
        layers[1]["_class"]
    );
    assert_eq!(layers[1]["frame"]["x"], 48.);
    let exported_options = &layers[1]["exportOptions"];
    assert_eq!(exported_options["shouldTrim"], true);
    let copied_preset = &exported_options["exportFormats"][0];
    for (key, original) in bitmap_options["exportFormats"][0].as_object().unwrap() {
        assert_eq!(&copied_preset[key], original, "preset field {key}");
    }
    assert_eq!(members[MEMBER], png);
    assert_eq!(
        members["images/cold-payload.bin"],
        fixture.members["images/cold-payload.bin"]
    );
}

#[test]
fn source_working_group_transform_survives_reopen_and_full_canvas_without_touching_original() {
    use futureox_design_kernel::{Engine, RenderOptions, math::Transform};
    const GROUP: &str = "10000000-0000-4000-8000-000000000030";
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let mut child = page["layers"][0].take();
    child["style"] = json!({"fills":[{"_class":"fill","isEnabled":true,"fillType":0,
        "color":{"_class":"color","red":0.2,"green":0.6,"blue":0.8,"alpha":1.0}}]});
    page["layers"][0] = json!({"_class":"group","do_objectID":GROUP,"name":"scaled group",
        "frame":{"x":0,"y":0,"width":100,"height":80},"layers":[child]});
    let (f, status) = Fixture::new(&page.to_string());
    let original_bytes = fs::read(&f.source).unwrap();
    let key = f.key(GROUP);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let mut expected = f
        .sessions
        .current.write()
        .unwrap()
        .as_ref()
        .unwrap()
        .scene
        .as_ref()
        .unwrap()
        .document
        .clone();
    let transform = Transform([1.25, 0., 0., 1.125, 3.125, -2.5]);
    expected.nodes.get_mut(GROUP).unwrap().transform = transform;
    let saved = f
        .call(
            &status,
            "large.sceneCommit",
            json!({"key":key,"requestId":"group-scale",
        "json":json!({GROUP:{"patch":{"transform":transform}}}).to_string()}),
        )
        .unwrap();
    assert_eq!(saved["revision"], 1);
    f.call(&saved, "large.scene", json!({"key":saved["key"]}))
        .unwrap();
    let reopened = f
        .sessions
        .current.write()
        .unwrap()
        .as_ref()
        .unwrap()
        .scene
        .as_ref()
        .unwrap()
        .document
        .clone();
    assert_eq!(reopened.nodes[GROUP].transform, transform);
    let options: RenderOptions = serde_json::from_value(json!({"pageId":expected.pages[0].id,
        "width":180,"height":120,"view":{"x":10,"y":10,"zoom":1},"rasterProfile":"figma"}))
    .unwrap();
    let render = |doc: &futureox_design_kernel::scene::Document| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        engine.render(&options).unwrap()
    };
    assert_eq!(render(&reopened), render(&expected));
    let snapshot = f.call(&saved, "large.canvasSnapshot", json!({})).unwrap();
    let (full, _) = futureox_design_kernel::scene_store::Reader::open(
        Path::new(snapshot["path"].as_str().unwrap()),
        &serde_json::from_value(snapshot["store"].clone()).unwrap(),
        &AtomicBool::new(false),
    )
    .unwrap()
    .into_document(&AtomicBool::new(false))
    .unwrap();
    assert_eq!(full.nodes[GROUP].transform, transform);
    assert!(full.nodes.contains_key(OTHER));
    let output = f.root.join("refused-lossy-export.sketch");
    assert!(
        f.call(&saved, "large.export", json!({"path":output}))
            .is_err()
    );
    assert!(!output.exists());
    f.call(&saved, "large.close", json!({})).unwrap();
    let reopened_status = f
        .sessions
        .open(
            Open {
                opening_preview: false,
                path: f.source.clone(),
                document_id: "group-reopen".into(),
                session_epoch: 2,
            },
            &AtomicBool::new(false),
        )
        .unwrap();
    assert_eq!(reopened_status["revision"], 1);
    assert_eq!(reopened_status["bitmapScope"], status["bitmapScope"]);
    assert_ne!(reopened_status["owner"], status["owner"]);
    let key = f.key(GROUP);
    f.call(&reopened_status, "large.scene", json!({"key":key}))
        .unwrap();
    assert_eq!(
        f.sessions
            .current.write()
            .unwrap()
            .as_ref()
            .unwrap()
            .scene
            .as_ref()
            .unwrap()
            .document
            .nodes[GROUP]
            .transform,
        transform
    );
    let undone = f.call(&reopened_status, "large.undo", json!({})).unwrap();
    assert_eq!(f.export_members(&undone, "undone-group.sketch"), f.members);
    let redone = f.call(&undone, "large.redo", json!({})).unwrap();
    f.call(&redone, "large.scene", json!({"key":f.key(GROUP)}))
        .unwrap();
    assert_eq!(
        f.sessions
            .current.write()
            .unwrap()
            .as_ref()
            .unwrap()
            .scene
            .as_ref()
            .unwrap()
            .document
            .nodes[GROUP]
            .transform,
        transform
    );
    assert_eq!(fs::read(&f.source).unwrap(), original_bytes);
}

#[test]
fn source_working_group_retains_matrix_across_property_edits_and_validates_checkpoint_owner() {
    use futureox_design_kernel::math::Transform;
    const GROUP: &str = "10000000-0000-4000-8000-000000000031";
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let child = page["layers"][0].take();
    page["layers"][0] = json!({"_class":"group","do_objectID":GROUP,"name":"group",
        "frame":{"x":0,"y":0,"width":100,"height":80},"layers":[child]});
    let (f, status) = Fixture::new(&page.to_string());
    let key = f.key(GROUP);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let transform = Transform([1.25, 0.1, 0.125, 1.125, 3.125, -2.5]);
    let saved = f
        .call(
            &status,
            "large.sceneCommit",
            json!({"key":key,"requestId":"matrix",
        "json":json!({GROUP:{"patch":{"transform":transform}}}).to_string()}),
        )
        .unwrap();
    let next = f
        .call(
            &saved,
            "large.sceneCommit",
            json!({"key":saved["key"],"requestId":"opacity",
        "json":json!({GROUP:{"patch":{"opacity":0.75}}}).to_string()}),
        )
        .unwrap();
    f.call(&next, "large.scene", json!({"key":next["key"]}))
        .unwrap();
    let journal = {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let doc = &s.scene.as_ref().unwrap().document;
        assert_eq!(doc.nodes[GROUP].transform, transform);
        assert_eq!(doc.nodes[GROUP].opacity, 0.75);
        s.directory.join("journal.json")
    };
    let before = f.snapshot();
    let bad = f.call(
        &next,
        "large.sceneCommit",
        json!({"key":next["key"],"requestId":"invalid",
        "json":json!({GROUP:{"patch":{"transform":[null,0,0,1,0,0]}}}).to_string()}),
    );
    assert!(bad.is_err());
    let after = f.snapshot();
    assert_eq!(before.0, after.0);
    assert_eq!(before.1, after.1);
    assert_eq!(before.2, after.2);
    let mut checkpoint: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    assert_eq!(checkpoint["version"], 2);
    checkpoint["state"]["group_placements"][GROUP]["part"] = json!(usize::MAX);
    fs::write(&journal, serde_json::to_vec(&checkpoint).unwrap()).unwrap();
    f.call(&next, "large.close", json!({})).unwrap();
    let error = f
        .sessions
        .open(
            Open {
                opening_preview: false,
                path: f.source.clone(),
                document_id: "bad-group".into(),
                session_epoch: 2,
            },
            &AtomicBool::new(false),
        )
        .unwrap_err();
    assert!(
        error
            .message
            .contains("Invalid working-copy group placement")
    );
}

#[test]
fn native_sketch_snapshots_keep_the_archive_background_semantics() {
    let page = json!({
        "_class": "page", "do_objectID": PAGE, "name": "Source page",
        "layers": [{
            "_class": "artboard", "do_objectID": RECT, "name": "Outer",
            "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
            "layers": [{
                "_class": "group", "do_objectID": "10000000-0000-4000-8000-000000000003",
                "name": "Group", "frame": {"x": 0, "y": 0, "width": 40, "height": 40},
                "layers": [{
                    "_class": "artboard", "do_objectID": OTHER, "name": "Nested",
                    "frame": {"x": 4, "y": 4, "width": 24, "height": 24},
                    "hasBackgroundColor": false, "includeBackgroundColorInExport": false,
                    "backgroundColor": {"red": 1, "green": 1, "blue": 1, "alpha": 1},
                    "layers": []
                }]
            }]
        }]
    })
    .to_string();
    let cancel = AtomicBool::new(false);
    // A nested artboard paints its archived background in every document
    // version: Sketch 2025.1.3 exports the legacy 117 artboard that way.
    for version in ["101.9", "2025.1", "101..9"] {
        let metadata = serde_json::to_vec(&json!({
            "app": "com.bohemiancoding.sketch3", "version": 144, "appVersion": version,
        }))
        .unwrap();
        let (fixture, status) = Fixture::with_metadata(&page, &metadata);
        let full = futureox_design_kernel::interop::import_sketch_report(
            &fs::read(&fixture.source).unwrap(),
        )
        .unwrap()
        .document;
        let rendered = fixture
            .call(&status, "large.canvasSnapshot", json!({}))
            .unwrap();
        let slot = fixture.sessions.current.write().unwrap();
        let early = opening::selected_snapshot_for_test(slot.as_ref().unwrap(), RECT, &cancel)
            .unwrap()
            .unwrap();
        assert_eq!(full.nodes[OTHER].fills.len(), 1, "saved by {version}");
        for snapshot in [rendered, early] {
            let path = PathBuf::from(snapshot["path"].as_str().unwrap());
            let store = serde_json::from_value(snapshot["store"].clone()).unwrap();
            let (loaded, _) =
                futureox_design_kernel::scene_store::Reader::open(&path, &store, &cancel)
                    .unwrap()
                    .into_document(&cancel)
                    .unwrap();
            assert_eq!(loaded.nodes[OTHER].clip, full.nodes[OTHER].clip);
            assert_eq!(loaded.nodes[OTHER].fills, full.nodes[OTHER].fills);
        }
    }
}

#[test]
fn native_canvas_snapshot_has_one_artboard_and_keeps_all_original_subtrees() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let before = f.snapshot();
    let layout = f.call(&status, "large.canvasLayout", json!({})).unwrap();
    let result = f.call(&status, "large.canvasSnapshot", json!({})).unwrap();
    assert_eq!(result["roots"], 2);
    let path = PathBuf::from(result["path"].as_str().unwrap());
    let bytes = fs::read(&path).unwrap();
    assert_eq!(bytes.len() as u64, result["bytes"].as_u64().unwrap());
    assert_eq!(&bytes[..8], b"FXSCENE4");
    let store = serde_json::from_value(result["store"].clone()).unwrap();
    let (doc, _) =
        futureox_design_kernel::scene_store::Reader::open(&path, &store, &AtomicBool::new(false))
            .unwrap()
            .into_document(&AtomicBool::new(false))
            .unwrap();
    let stage = result["stageId"].as_str().unwrap();
    assert_eq!(doc.pages[0].children, vec![stage]);
    assert_eq!(doc.nodes[stage].children, vec![RECT, OTHER]);
    assert_eq!(doc.nodes[stage].kind, "frame");
    assert!(!doc.nodes[stage].clip);
    assert_eq!(doc.nodes[RECT].name, "original rectangle");
    assert_eq!(doc.nodes[OTHER].name, "cold sibling");
    for item in layout["items"].as_array().unwrap() {
        let node = &doc.nodes[item["id"].as_str().unwrap()];
        assert_eq!(node.transform.0[4], item["placed"]["x"].as_f64().unwrap());
        assert_eq!(node.transform.0[5], item["placed"]["y"].as_f64().unwrap());
    }
    let layout_pointer = {
        let slot = f.sessions.current.read().unwrap();
        std::sync::Arc::as_ptr(slot.as_ref().unwrap().canvas_layout.as_ref().unwrap()) as usize
    };
    assert_eq!(
        f.call(&status, "large.canvasSnapshot", json!({})).unwrap(),
        result
    );
    {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let layout = s.canvas_layout.as_ref().unwrap();
        assert_eq!(std::sync::Arc::as_ptr(layout) as usize, layout_pointer);
        assert_eq!(std::sync::Arc::strong_count(layout), 1);
        assert_eq!(s.snapshot_account.builds, 1);
        assert_eq!(s.snapshot_account.scene_writes, 1);
        assert_eq!(s.snapshot_account.descriptor_hits, 1);
        assert_eq!(s.snapshot_account.layout_reuses, 1);
        assert_eq!(s.snapshot_account.layout_builds, 0);
        assert_eq!(
            s.snapshot_account
                .source_batches
                .load(std::sync::atomic::Ordering::Relaxed),
            1
        );
        let windows = s.converted_windows.lock().unwrap();
        assert_eq!(windows.conversions, 0);
        assert_eq!(windows.retained_reads, 0);
    }
    let cancelled = f.sessions.dispatch(
        "large.canvasSnapshot",
        Fixture::request(&status, json!({})),
        &AtomicBool::new(true),
    );
    assert!(cancelled.unwrap_err().message.contains("cancelled"));
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert_eq!(
        f.export_members(&status, "native-canvas-original.sketch"),
        f.members
    );
    // A render projection cannot become the source edit baseline or history.
    let after = f.snapshot();
    assert_eq!(before.0, after.0);
    assert_eq!(before.2, after.2);
    assert_eq!(before.3, after.3);
}

#[test]
fn canvas_display_store_omits_only_opaque_export_receipts() {
    use futureox_design_kernel::{Engine, RenderOptions};
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    page["layers"][0]["style"] = json!({"fills":[{"_class":"fill","isEnabled":true,"fillType":0,
        "color":{"_class":"color","red":0.2,"green":0.6,"blue":0.8,"alpha":0.7}}],
        "shadows":[{"_class":"shadow","isEnabled":true,"blurRadius":3,"offsetX":2,"offsetY":1,
        "color":{"_class":"color","red":0.1,"green":0.1,"blue":0.1,"alpha":0.4}}]});
    let (f, status) = Fixture::new(&page.to_string());
    let cancel = AtomicBool::new(false);
    let mut original = {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let layout = canvas_layout::build(s, &cancel).unwrap();
        canvas_snapshot::build(s, &layout, &cancel).unwrap().0
    };
    assert!(
        !original
            .design_system
            .as_ref()
            .unwrap()
            .sketch_containers
            .is_empty()
    );
    let snapshot = f.call(&status, "large.canvasSnapshot", json!({})).unwrap();
    let (display, _) = futureox_design_kernel::scene_store::Reader::open(
        Path::new(snapshot["path"].as_str().unwrap()),
        &serde_json::from_value(snapshot["store"].clone()).unwrap(),
        &cancel,
    )
    .unwrap()
    .into_document(&cancel)
    .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":display.pages[0].id,
        "width":192,"height":128,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"figma"}))
    .unwrap();
    let render = |doc: &futureox_design_kernel::scene::Document| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        engine.render(&options).unwrap()
    };
    assert_eq!(render(&original), render(&display));
    original
        .design_system
        .as_mut()
        .unwrap()
        .sketch_containers
        .clear();
    // Compare all persisted modeled fields, not runtime-only derived caches.
    assert_eq!(
        serde_json::to_value(original).unwrap(),
        serde_json::to_value(display).unwrap()
    );
    assert_eq!(
        f.export_members(&status, "display-receipts-original.sketch"),
        f.members
    );
}

#[test]
fn batched_source_canvas_matches_individual_conversion_and_keeps_source_unchanged() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let before = f.snapshot();
    {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let cancel = AtomicBool::new(false);
        let layout = canvas_layout::build(s, &cancel).unwrap();
        let old = canvas_snapshot::build_individual(s, &layout, &cancel).unwrap();
        let new = canvas_snapshot::build(s, &layout, &cancel).unwrap();
        assert_eq!(new, old);
        assert!(canvas_snapshot::build(s, &layout, &AtomicBool::new(true)).is_err());
    }
    let after = f.snapshot();
    assert_eq!(before.0, after.0);
    assert_eq!(before.2, after.2);
    assert_eq!(before.3, after.3);
    assert_eq!(
        f.export_members(&status, "batched-original.sketch"),
        f.members
    );
}

#[test]
fn batching_does_not_add_component_keys_to_unrelated_plain_roots() {
    let page=json!({"_class":"page","do_objectID":PAGE,"layers":[
        {"_class":"rectangle","do_objectID":RECT,"frame":{"x":0,"y":0,"width":20,"height":20}},
        {"_class":"symbolMaster","do_objectID":OTHER,"symbolID":"20000000-0000-4000-8000-000000000001","frame":{"x":50,"y":0,"width":20,"height":20},"layers":[]}
    ]}).to_string();
    let (f, _) = Fixture::new(&page);
    let slot = f.sessions.current.write().unwrap();
    let s = slot.as_ref().unwrap();
    let cancel = AtomicBool::new(false);
    let layout = canvas_layout::build(s, &cancel).unwrap();
    let old = canvas_snapshot::build_individual(s, &layout, &cancel).unwrap();
    let new = canvas_snapshot::build(s, &layout, &cancel).unwrap();
    assert_eq!(old, new);
    assert!(new.0.nodes[RECT].component_key.is_none());
}

#[test]
#[ignore = "Complete user topology source; run explicitly with TOPOLOGY_SKETCH"]
fn complete_topology_batched_canvas_matches_individual_conversion() {
    let source = std::env::var_os("TOPOLOGY_SKETCH")
        .map(PathBuf::from)
        .expect("TOPOLOGY_SKETCH");
    let root = std::env::temp_dir().join(format!("topology-batched-oracle-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let sessions = Sessions::new(root.join("cache"));
    let cancel = AtomicBool::new(false);
    let at = std::time::Instant::now();
    sessions
        .open(
            Open {
                opening_preview: false,
                path: source,
                document_id: "topology-batch-oracle".into(),
                session_epoch: 1,
            },
            &cancel,
        )
        .unwrap();
    eprintln!("topology open seconds {}", at.elapsed().as_secs_f64());
    let slot = sessions.current.write().unwrap();
    let s = slot.as_ref().unwrap();
    let layout = canvas_layout::build(s, &cancel).unwrap();
    assert_eq!(layout.items.len(), 306);
    let at = std::time::Instant::now();
    let old = canvas_snapshot::build_individual(s, &layout, &cancel).unwrap();
    eprintln!("topology individual seconds {}", at.elapsed().as_secs_f64());
    let at = std::time::Instant::now();
    let new = canvas_snapshot::build(s, &layout, &cancel).unwrap();
    eprintln!("topology batched seconds {}", at.elapsed().as_secs_f64());
    assert_eq!(old.0.nodes.len(), 124447);
    assert_eq!(new.0.nodes.len(), 124447);
    assert_eq!(new.1, old.1);
    assert_eq!(new.2, old.2);
    if new.0 != old.0 {
        eprintln!(
            "model differences pages={} nodes={} designSystem={} prototype={} fonts={}",
            new.0.pages != old.0.pages,
            new.0.nodes != old.0.nodes,
            new.0.design_system != old.0.design_system,
            new.0.prototype != old.0.prototype,
            new.0.fonts != old.0.fonts
        );
        let changed: Vec<_> = old
            .0
            .nodes
            .iter()
            .filter(|(id, node)| new.0.nodes.get(*id) != Some(*node))
            .map(|(id, _)| id.clone())
            .collect();
        eprintln!("changed nodes {}", changed.len());
        for id in changed.iter().take(3) {
            let a = serde_json::to_value(&old.0.nodes[id]).unwrap();
            let b = serde_json::to_value(&new.0.nodes[id]).unwrap();
            eprintln!(
                "node {} fields {:?}",
                id,
                a.as_object()
                    .unwrap()
                    .keys()
                    .filter(|k| a.get(*k) != b.get(*k))
                    .collect::<Vec<_>>()
            );
        }
        if let (Some(a), Some(b)) = (&old.0.design_system, &new.0.design_system) {
            eprintln!(
                "designSystem changed containers {:?}",
                a.sketch_containers
                    .keys()
                    .filter(|k| a.sketch_containers.get(*k) != b.sketch_containers.get(*k))
                    .collect::<Vec<_>>()
            );
        }
    }
    // Snapshot consumers deserialize authored records and resolve runtime
    // paths again. Compare EVERY persisted byte, not disposable skipped
    // runtime caches or only the first few differing Node allocations.
    struct JsonHash(Sha256);
    impl Write for JsonHash {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.0.update(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let hash = |doc: &Document| {
        let mut h = JsonHash(Sha256::new());
        serde_json::to_writer(&mut h, doc).unwrap();
        digest_hex(&h.0.finalize()[..])
    };
    let before = hash(&old.0);
    let after = hash(&new.0);
    eprintln!("full authored model sha256 before={before} after={after}");
    if before != after {
        let mut serialized_changes = 0;
        for (id, node) in &old.0.nodes {
            let a = serde_json::to_vec(node).unwrap();
            let b = serde_json::to_vec(&new.0.nodes[id]).unwrap();
            if a != b {
                serialized_changes += 1;
                if serialized_changes <= 3 {
                    let at = a
                        .iter()
                        .zip(&b)
                        .position(|(a, b)| a != b)
                        .unwrap_or(a.len().min(b.len()));
                    let begin = at.saturating_sub(60);
                    eprintln!(
                        "serialized node {} kind={} first-byte={} before={:?} after={:?}",
                        id,
                        node.kind,
                        at,
                        String::from_utf8_lossy(&a[begin..(at + 100).min(a.len())]),
                        String::from_utf8_lossy(&b[begin..(at + 100).min(b.len())])
                    );
                }
            }
        }
        eprintln!("serialized changed nodes {serialized_changes}");
    }
    assert_eq!(
        after, before,
        "batched persisted model differs from individual conversion"
    );
    drop(slot);
    drop(sessions);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn converted_source_windows_reuse_exact_values_recover_corruption_and_follow_revisions() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(RECT);
    let first = f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let (files, initial) = {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        (
            s.converted_windows.lock().unwrap().files(),
            s.scene.as_ref().unwrap().document.clone(),
        )
    };
    assert_eq!(files.len(), 1);
    // Exercise the real conversion-cache adapter, not only the standalone store.
    let mut magic = [0; 8];
    File::open(&files[0])
        .unwrap()
        .read_exact(&mut magic)
        .unwrap();
    assert_eq!(&magic, b"FXSCENE4");
    let second = f.call(&status, "large.scene", json!({"key":key})).unwrap();
    assert_eq!(second["hash"], first["hash"]);
    {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let windows = s.converted_windows.lock().unwrap();
        assert_eq!(windows.hits, 1);
        assert_eq!(windows.retained_reads, 1);
        assert_eq!(windows.conversions, 1);
        assert_eq!(s.scene.as_ref().unwrap().document, initial);
    }
    fs::write(&files[0], b"corrupt disposable cache").unwrap();
    let repaired = f.call(&status, "large.scene", json!({"key":key})).unwrap();
    assert_eq!(repaired["hash"], first["hash"]);
    {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let windows = s.converted_windows.lock().unwrap();
        assert_eq!(windows.hits, 1);
        assert_eq!(windows.retained_reads, 1);
        assert_eq!(windows.conversions, 2);
        assert_eq!(s.scene.as_ref().unwrap().document, initial);
    }
    let cancelled = f.sessions.dispatch(
        "large.scene",
        Fixture::request(&status, json!({"key":key})),
        &AtomicBool::new(true),
    );
    assert!(cancelled.unwrap_err().message.contains("cancelled"));
    let changed=f.call(&status,"large.sceneCommit",json!({"key":key,"json":json!({RECT:{"patch":{"name":"new name"}}}).to_string(),"requestId":"cache-edit"})).unwrap();
    f.call(&changed, "large.scene", json!({"key":changed["key"]}))
        .unwrap();
    assert!(files.iter().all(|path| !path.exists()));
    {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        assert_eq!(
            s.scene.as_ref().unwrap().document.nodes[RECT].name,
            "new name"
        );
        assert_eq!(s.converted_windows.lock().unwrap().hits, 1);
    }
    // Conversion cache files neither alter nor omit cold source members.
    let exported = f.export_members(&changed, "cache-edited.sketch");
    for (name, bytes) in &f.members {
        if !name.starts_with("pages/") {
            assert_eq!(&exported[name], bytes);
        }
    }
}

#[test]
fn canvas_catalog_filters_metadata_before_pagination_and_searches_current_scope() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let all = f.call(&status, "large.children", json!({})).unwrap();
    assert!(all["total"].as_u64().unwrap() > 1);
    let pages = f
        .call(
            &status,
            "large.children",
            json!({"canvasOnly":true,"limit":1}),
        )
        .unwrap();
    assert_eq!(pages["total"], 1);
    assert_eq!(pages["items"][0]["kind"], "page");
    assert_eq!(pages["hasMore"], false);
    assert_eq!(
        f.call(
            &status,
            "large.children",
            json!({"canvasOnly":true,"offset":1})
        )
        .unwrap()["items"],
        json!([])
    );
    let key = f.key(PAGE);
    let first = f
        .call(
            &status,
            "large.children",
            json!({"canvasOnly":true,"key":key,"limit":1}),
        )
        .unwrap();
    assert_eq!(first["total"], 2);
    assert_eq!(first["items"][0]["id"], RECT);
    assert_eq!(first["hasMore"], true);
    let second = f
        .call(
            &status,
            "large.children",
            json!({"canvasOnly":true,"key":key,"limit":1,"offset":1}),
        )
        .unwrap();
    assert_eq!(second["items"][0]["id"], OTHER);
    let query = f
        .call(
            &status,
            "large.children",
            json!({"canvasOnly":true,"key":key,"query":"cold"}),
        )
        .unwrap();
    assert_eq!(query["total"], 1);
    assert_eq!(query["items"][0]["id"], OTHER);
    assert_eq!(
        f.call(
            &status,
            "large.children",
            json!({"canvasOnly":true,"query":"cold"})
        )
        .unwrap()["total"],
        0
    );
    assert_eq!(
        f.call(
            &status,
            "large.children",
            json!({"canvasOnly":true,"key":f.key(RECT)})
        )
        .unwrap()["total"],
        0
    );
    assert_eq!(
        f.export_members(&status, "catalog-unchanged.sketch"),
        f.members
    );
}

#[test]
fn page_ranges_cover_every_source_root_in_order_and_reject_cancelled_or_invalid_requests() {
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let rectangle = page["layers"][0].clone();
    page["layers"] = Value::Array(
        (0..7)
            .map(|n| {
                let mut layer = rectangle.clone();
                layer["do_objectID"] = json!(format!("10000000-0000-4000-8000-{n:012}"));
                layer["name"] = json!(format!("Root {n}"));
                layer
            })
            .collect(),
    );
    let (f, status) = Fixture::new(&page.to_string());
    let key = f.key(PAGE);
    let mut narrowed_roots = Vec::new();
    for offset in [0, 2, 4, 6] {
        let result = f
            .call(
                &status,
                "large.scene",
                json!({"key":key,"offset":offset,"limit":2}),
            )
            .unwrap();
        assert_eq!(result["pageRange"]["end"], (offset + 2).min(7));
        assert_eq!(result["pageRange"]["totalRoots"], 7);
        let slot = f.sessions.current.write().unwrap();
        narrowed_roots.extend(
            slot.as_ref()
                .unwrap()
                .scene
                .as_ref()
                .unwrap()
                .document
                .pages[0]
                .children
                .clone(),
        );
    }
    assert_eq!(narrowed_roots.len(), 7);
    assert_eq!(
        narrowed_roots
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len(),
        7
    );
    assert!(
        f.call(&status, "large.scene", json!({"key":key,"limit":0}))
            .is_err()
    );
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let snapshot = f.snapshot();
    {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let (p, n) = location(s, Some(&key)).unwrap();
        let (full, _) = scene::build(s, p, n, &AtomicBool::new(false)).unwrap();
        let limit = serde_json::to_vec(&full).unwrap().len() / 2;
        let mut offset = 0;
        let mut roots = Vec::new();
        let mut segments = 0;
        loop {
            let (doc, _, range) =
                scene::build_range(s, p, n, &AtomicBool::new(false), offset, true, limit, None)
                    .unwrap();
            let range = range.unwrap();
            assert_eq!(range.offset, offset);
            assert_eq!(range.total_roots, 7);
            assert!(range.end > offset);
            assert!(serde_json::to_vec(&doc).unwrap().len() <= limit);
            for (id, node) in &doc.nodes {
                assert_eq!(full.nodes[id], *node);
            }
            roots.extend(doc.pages[0].children.clone());
            segments += 1;
            match range.next_offset {
                Some(next) => offset = next,
                None => break,
            }
        }
        assert!(segments > 1);
        assert_eq!(roots, full.pages[0].children);
        assert!(
            scene::build_range(s, p, n, &AtomicBool::new(false), 7, true, limit, None).is_err()
        );
        assert!(scene::build_range(s, p, n, &AtomicBool::new(true), 0, true, limit, None).is_err());
        assert!(
            scene::build_range(s, p, n, &AtomicBool::new(false), 0, false, limit, None).is_err()
        );
    }
    assert_eq!(snapshot, f.snapshot());
    assert_eq!(f.export_members(&status, "complete.sketch"), f.members);
}

#[test]
fn later_page_range_edits_preserve_cold_roots_and_reopen_all_members() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(PAGE);
    let loaded = f
        .call(&status, "large.scene", json!({"key":key,"offset":1}))
        .unwrap();
    assert_eq!(
        loaded["pageRange"],
        json!({"offset":1,"end":2,"totalRoots":2,"nextOffset":null})
    );
    let changed = f.call(&status, "large.sceneCommit", json!({"key":key,"requestId":"range-edit","json":json!({OTHER:{"patch":{"name":"edited later range"}}}).to_string()})).unwrap();
    let members = f.export_members(&changed, "range-edit.sketch");
    for (name, bytes) in &f.members {
        if !name.starts_with("pages/") {
            assert_eq!(&members[name], bytes);
        }
    }
    let original: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let edited: Value = serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    assert_eq!(original["layers"][0], edited["layers"][0]);
    assert_eq!(edited["layers"][1]["name"], "edited later range");
    f.call(&changed, "large.close", json!({})).unwrap();
    let reopened = f
        .sessions
        .open(
            Open {
                opening_preview: false,
                path: f.root.join("range-edit.sketch"),
                document_id: "range-reopen".into(),
                session_epoch: 2,
            },
            &AtomicBool::new(false),
        )
        .unwrap();
    let key = f.key(PAGE);
    let loaded = f
        .call(&reopened, "large.scene", json!({"key":key}))
        .unwrap();
    assert_eq!(loaded["pageRange"]["end"], 2);
    let slot = f.sessions.current.write().unwrap();
    let doc = &slot.as_ref().unwrap().scene.as_ref().unwrap().document;
    assert_eq!(doc.nodes[RECT].name, "original rectangle");
    assert_eq!(doc.nodes[OTHER].name, "edited later range");
}

#[test]
fn rejected_scene_edits_keep_source_revision_history_and_initial_dto_exact() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(PAGE);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let original_archive = fs::read(&f.source).unwrap();
    for (case, updates) in [
        json!({RECT:{"patch":{"smoothing":0.4}}}),
        json!({RECT:{"patch":{"name":"must not save","smoothing":0.4}}}),
        json!({RECT:{"patch":{"name":"first staged edit"}},OTHER:{"patch":{"smoothing":0.4}}}),
    ]
    .into_iter()
    .enumerate()
    {
        let before = f.snapshot();
        let error = f
            .call(
                &status,
                "large.sceneCommit",
                json!({"key":key,
            "requestId":"reject-source-edit","json":updates.to_string()}),
            )
            .unwrap_err();
        assert!(
            error.to_string().contains("Source field smoothing"),
            "{error}"
        );
        assert_eq!(
            f.snapshot(),
            before,
            "Rejection must not mutate any source/scene/history state"
        );
        assert_eq!(fs::read(&f.source).unwrap(), original_archive);
        assert_eq!(
            f.export_members(&status, &format!("rejected-{case}.sketch")),
            f.members
        );
    }
}

#[test]
fn no_op_returns_current_key_without_invalidating_scene_reads() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(RECT);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let before = f.snapshot();
    let result = f.call(&status, "large.sceneCommit", json!({"key":key,
        "requestId":"no-op-source-edit","json":json!({RECT:{"patch":{"smoothing":0}}}).to_string()})).unwrap();
    assert_eq!(result["key"], key);
    assert_eq!(result["revision"], status["revision"]);
    assert_eq!(f.snapshot(), before);
}

#[test]
fn native_edit_preserves_all_untouched_bytes_and_undo_redo_roundtrips() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(RECT);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let original_archive = fs::read(&f.source).unwrap();
    let next = f
        .call(
            &status,
            "large.sceneCommit",
            json!({"key":key,"requestId":"rename-source-edit",
        "json":json!({RECT:{"patch":{"name":"saved rectangle"}}}).to_string()}),
        )
        .unwrap();
    assert_eq!(next["revision"], 1);
    assert_eq!(next["undoCount"], 1);
    assert_eq!(next["key"], f.key(RECT));
    let mut expected = f.members.clone();
    expected.insert(
        format!("pages/{PAGE}.json"),
        SOURCE_PAGE
            .replace("original rectangle", "saved rectangle")
            .into_bytes(),
    );
    let saved = f.export_members(&next, "saved.sketch");
    assert_eq!(
        saved, expected,
        "Every unaffected source byte/member must remain exact"
    );
    assert_eq!(fs::read(&f.source).unwrap(), original_archive);
    let undone = f.call(&next, "large.undo", json!({})).unwrap();
    assert_eq!(f.export_members(&undone, "undone.sketch"), f.members);
    let redone = f.call(&undone, "large.redo", json!({})).unwrap();
    assert_eq!(f.export_members(&redone, "redone.sketch"), expected);
    let bytes = fs::read(f.root.join("redone.sketch")).unwrap();
    let reopened = futureox_design_kernel::interop::import_sketch_report(&bytes)
        .unwrap()
        .document;
    assert_eq!(reopened.nodes[RECT].name, "saved rectangle");
}

#[test]
fn legacy_subtree_commit_rejects_the_same_false_save_atomically() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(RECT);
    let projection = f
        .call(
            &status,
            "large.project",
            json!({"key":key,
        "workingDocumentId":"10000000-0000-4000-8000-000000000099"}),
        )
        .unwrap();
    let mut document: Document =
        serde_json::from_str(projection["json"].as_str().unwrap()).unwrap();
    let node = document.nodes.get_mut(RECT).unwrap();
    node.smoothing = 0.5;
    node.name = "must not save".into();
    document.validate().unwrap();
    let before = f.snapshot();
    let error = f
        .call(
            &status,
            "large.commitCanvas",
            json!({"key":key,
        "requestId":"legacy-rejected-edit","json":serde_json::to_string(&document).unwrap()}),
        )
        .unwrap_err();
    assert!(
        error.to_string().contains("Source field smoothing"),
        "{error}"
    );
    assert_eq!(f.snapshot(), before);
    assert_eq!(
        f.export_members(&status, "legacy-rejected.sketch"),
        f.members
    );
}

#[test]
fn source_working_copy_edits_a_valid_layer_while_preserving_a_dangling_symbol_override() {
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let layers = page["layers"].as_array_mut().unwrap();
    layers.push(json!({
        "_class":"symbolMaster", "do_objectID":"10000000-0000-4000-8000-000000000041",
        "name":"Button", "symbolID":"BUTTON", "frame":{"x":0,"y":150,"width":80,"height":32}, "layers":[]
    }));
    layers.push(json!({
        "_class":"symbolInstance", "do_objectID":"10000000-0000-4000-8000-000000000042",
        "name":"Button instance", "symbolID":"BUTTON", "frame":{"x":0,"y":200,"width":80,"height":32},
        "overrideValues":[{"_class":"overrideValue","overrideName":"OLD-LABEL_stringValue","value":"Legacy label"}]
    }));
    let (fixture, status) = Fixture::new(&page.to_string());
    let original = fs::read(&fixture.source).unwrap();
    let report = futureox_design_kernel::interop::import_sketch_report(&original).unwrap();
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("OLD-LABEL_stringValue"))
    );

    let key = fixture.key(RECT);
    fixture
        .call(&status, "large.scene", json!({"key":key}))
        .unwrap();
    let saved = fixture
        .call(
            &status,
            "large.sceneCommit",
            json!({
                "key":key, "requestId":"rename-after-recovery",
                "json":json!({RECT:{"patch":{"name":"Recovered rectangle"}}}).to_string()
            }),
        )
        .unwrap();
    let undone = fixture.call(&saved, "large.undo", json!({})).unwrap();
    assert_eq!(
        fixture.export_members(&undone, "undone.sketch"),
        fixture.members
    );
    let redone = fixture.call(&undone, "large.redo", json!({})).unwrap();
    let output = fixture.export_members(&redone, "recovered.sketch");
    let mut expected = fixture.members.clone();
    let page_path = format!("pages/{PAGE}.json");
    let mut edited = String::from_utf8(expected[&page_path].clone()).unwrap();
    edited = edited.replace("original rectangle", "Recovered rectangle");
    expected.insert(page_path, edited.into_bytes());
    assert_eq!(output, expected);
    assert_eq!(fs::read(&fixture.source).unwrap(), original);
}

#[test]
fn supported_dependency_edit_returns_the_selected_identity_for_the_next_save() {
    let page = json!({"_class":"page","do_objectID":PAGE,"layers":[
        {"_class":"symbolMaster","do_objectID":RECT,"symbolID":"10000000-0000-4000-8000-000000000020",
         "name":"dependency","frame":{"x":0,"y":0,"width":100,"height":80},"layers":[]},
        {"_class":"symbolInstance","do_objectID":OTHER,"symbolID":"10000000-0000-4000-8000-000000000020",
         "name":"selected instance","frame":{"x":120,"y":0,"width":100,"height":80}}
    ]}).to_string();
    let (f, status) = Fixture::new(&page);
    let key = f.key(OTHER);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let next = f
        .call(
            &status,
            "large.sceneCommit",
            json!({"key":key,"requestId":"rename-dependency",
        "json":json!({RECT:{"patch":{"name":"renamed dependency"}}}).to_string()}),
        )
        .unwrap();
    let actual = f.key(OTHER);
    // Property-only edits retain indexed object cardinality at this baseline.
    // This test proves receipt identity, not an invented ordinal shift.
    assert_eq!(actual, key);
    assert_eq!(next["key"], actual);
    let noop = f
        .call(
            &next,
            "large.sceneCommit",
            json!({"key":actual,
        "requestId":"after-rebind-noop","json":"{}"}),
        )
        .unwrap();
    assert_eq!(noop["key"], actual);
}

#[test]
fn json_subtree_commit_rebinds_root_after_a_preceding_indexed_child_is_removed() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    f.call(&status, "large.close", json!({})).unwrap();
    let mut child = futureox_design_kernel::facet::sample_node(RECT, "rectangle");
    child.name = "preceding child".into();
    let mut root = futureox_design_kernel::facet::sample_node(OTHER, "group");
    root.children.push(RECT.into());
    let source = json!({"schemaVersion":8,"id":"json-source","name":"JSON source",
        "pages":[{"id":PAGE,"name":"page","background":"#ffffff","children":[OTHER]}],
        "nodes":{RECT:child,OTHER:root},"fonts":{}});
    let path = f.root.join("source.json");
    fs::write(&path, serde_json::to_vec(&source).unwrap()).unwrap();
    let opened = f
        .sessions
        .open(
            Open {
                opening_preview: false,
                path,
                document_id: "json-source".into(),
                session_epoch: 2,
            },
            &AtomicBool::new(false),
        )
        .unwrap();
    let key = f.key(OTHER);
    let projected = f
        .call(
            &opened,
            "large.project",
            json!({"key":key,
        "workingDocumentId":"10000000-0000-4000-8000-000000000099"}),
        )
        .unwrap();
    let mut document: Document = serde_json::from_str(projected["json"].as_str().unwrap()).unwrap();
    // The shared JSON nodes collection is physically keyed in BTree order:
    // RECT precedes OTHER. Deleting this indexed child changes the root ordinal.
    document.nodes.remove(RECT);
    document.nodes.get_mut(OTHER).unwrap().children.clear();
    document.validate().unwrap();
    let next = f
        .call(
            &opened,
            "large.commitCanvas",
            json!({"key":key,"requestId":"json-remove-child",
        "json":serde_json::to_string(&document).unwrap()}),
        )
        .unwrap();
    let actual = f.key(OTHER);
    assert_ne!(actual, key);
    assert_eq!(next["key"], actual);
    let again = f
        .call(
            &next,
            "large.commitCanvas",
            json!({"key":actual,"requestId":"json-after-rebind",
        "json":serde_json::to_string(&document).unwrap()}),
        )
        .unwrap();
    assert_eq!(again["key"], actual);
}

#[test]
fn partial_source_page_edits_can_insert_reorder_and_clear_the_live_window() {
    const ADDED: &str = "10000000-0000-4000-8000-000000000091";
    const LATER: &str = "10000000-0000-4000-8000-000000000092";
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(PAGE);
    f.call(
        &status,
        "large.scene",
        json!({"key":key,"offset":1,"limit":1}),
    )
    .unwrap();
    let rectangle =
        |id: &str| json!({"id":id,"name":"new root","kind":"rectangle","width":10,"height":20});
    let commit = |status: &Value, key: &Value, id: &str, delta: Value| {
        f.call(
            status,
            "large.sceneCommit",
            json!({"key":key,"requestId":id,"json":delta.to_string()}),
        )
        .unwrap()
    };
    let inserted = commit(
        &status,
        &json!(key),
        "page-window-insert",
        json!({"subtree": {ADDED:rectangle(ADDED)},"pageRoots":[ADDED,OTHER]}),
    );
    assert_eq!(
        inserted["pageRange"],
        json!({"offset":1,"end":3,"totalRoots":3,"nextOffset":null})
    );
    let swapped = commit(
        &inserted,
        &inserted["key"],
        "page-window-reorder",
        json!({"subtree":{},"pageRoots":[OTHER,ADDED]}),
    );
    let saved = f.export_members(&swapped, "page-window-reorder.sketch");
    let page = std::str::from_utf8(&saved[&format!("pages/{PAGE}.json")]).unwrap();
    assert!(page.contains(r#"{ "bytes":1e+02, "zero":-0.0 }"#));
    let value: Value = serde_json::from_str(page).unwrap();
    let ids = value["layers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|layer| layer["do_objectID"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(ids, [RECT, OTHER, ADDED]);
    let empty = commit(
        &swapped,
        &swapped["key"],
        "page-window-clear",
        json!({"subtree":{OTHER:null,ADDED:null},"pageRoots":[]}),
    );
    assert_eq!(
        empty["pageRange"],
        json!({"offset":1,"end":1,"totalRoots":1,"nextOffset":null})
    );
    let rebuilt = commit(
        &empty,
        &empty["key"],
        "page-window-append",
        json!({"subtree":{LATER:rectangle(LATER)},"pageRoots":[LATER]}),
    );
    assert_eq!(
        rebuilt["pageRange"],
        json!({"offset":1,"end":2,"totalRoots":2,"nextOffset":null})
    );
    let latest = f.export_members(&rebuilt, "page-window-append.sketch");
    let page = std::str::from_utf8(&latest[&format!("pages/{PAGE}.json")]).unwrap();
    let value: Value = serde_json::from_str(page).unwrap();
    let ids = value["layers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|layer| layer["do_objectID"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(ids, [RECT, LATER]);
}
#[test]
fn source_subtree_edits_preserve_raw_children_across_regrouping() {
    const GROUP: &str = "10000000-0000-4000-8000-000000000095";
    const DUPLICATE: &str = "10000000-0000-4000-8000-000000000096";
    let page = format!(
        r#"{{"_class":"page","do_objectID":"{PAGE}","layers":[
          {{"_class":"group","do_objectID":"{OTHER}","name":"root","frame":{{"x":0,"y":0,"width":120,"height":80}},
            "layers":[{{"_class":"rectangle","do_objectID":"{RECT}","name":"keep","frame":{{"x":2,"y":4,"width":20,"height":20}},
              "vendorInk": {{ "scaled":1e+02, "zero":-0.0 }} }}]}}
        ]}}"#,
    );
    let (f, status) = Fixture::new(&page);
    let key = f.key(OTHER);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let baseline = f
        .sessions
        .current.write()
        .unwrap()
        .as_ref()
        .unwrap()
        .scene
        .as_ref()
        .unwrap()
        .document
        .clone();
    let mut root = baseline.nodes[OTHER].clone();
    root.children = vec![GROUP.into(), DUPLICATE.into()];
    let mut duplicate = baseline.nodes[RECT].clone();
    duplicate.id = DUPLICATE.into();
    duplicate.name = "duplicated child".into();
    let group = json!({"id":GROUP,"kind":"group","name":"regrouped", "width":40.,"height":40.,
        "children":[RECT],"transform":[1.,0.,0.,1.,4.,6.]});
    let request = json!({"key":key,"requestId":"native-subtree-edit","json":
        json!({"subtree": {OTHER:root,GROUP:group,DUPLICATE:duplicate}}).to_string()});
    let next = f.call(&status, "large.sceneCommit", request).unwrap();
    assert_eq!(next["revision"], 1);
    assert_eq!(next["key"], f.key(OTHER));
    let saved = f.export_members(&next, "native-subtree-edit.sketch");
    let page = std::str::from_utf8(&saved[&format!("pages/{PAGE}.json")]).unwrap();
    assert_eq!(page.matches("vendorInk").count(), 1);
    assert!(page.contains(r#"{ "scaled":1e+02, "zero":-0.0 }"#));
    let exported = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(f.root.join("native-subtree-edit.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    assert_eq!(exported.nodes[OTHER].children, [GROUP, DUPLICATE]);
    assert_eq!(exported.nodes[GROUP].children, [RECT]);

    let mut group = exported.nodes[GROUP].clone();
    group.children.clear();
    let delete = json!({"key":next["key"],"requestId":"native-delete-child","json":
        json!({"subtree": {GROUP:group,RECT:null}}).to_string()});
    let deleted = f.call(&next, "large.sceneCommit", delete).unwrap();
    let property = f
        .call(
            &deleted,
            "large.sceneCommit",
            json!({"key":deleted["key"],"requestId":"native-property-after-topology",
        "json":json!({DUPLICATE:{"patch":{"name":"property after delete"}}}).to_string()}),
        )
        .unwrap();
    let newest = f.export_members(&property, "native-post-topology.sketch");
    let latest = std::str::from_utf8(&newest[&format!("pages/{PAGE}.json")]).unwrap();
    assert!(!latest.contains("vendorInk"));
    assert!(latest.contains("property after delete"));
    let undo_property = f.call(&property, "large.undo", json!({})).unwrap();
    let undo_delete = f.call(&undo_property, "large.undo", json!({})).unwrap();
    assert_eq!(
        f.export_members(&undo_delete, "native-undo-delete.sketch"),
        saved
    );
    let undo_group = f.call(&undo_delete, "large.undo", json!({})).unwrap();
    assert_eq!(
        f.export_members(&undo_group, "native-undo-group.sketch"),
        f.members
    );
}

#[test]
fn legacy_subtree_keeps_actual_ui_rectangle_creation_and_reopen_behavior() {
    let page = json!({"_class":"page","do_objectID":PAGE,"layers":[
        {"_class":"group","do_objectID":OTHER,"name":"selected group",
         "frame":{"x":0,"y":0,"width":100,"height":80},"layers":[
            {"_class":"rectangle","do_objectID":RECT,"name":"original child",
             "frame":{"x":0,"y":0,"width":20,"height":20}}
         ]}
    ]})
    .to_string();
    let (f, status) = Fixture::new(&page);
    let key = f.key(OTHER);
    let projected = f
        .call(
            &status,
            "large.project",
            json!({"key":key,
        "workingDocumentId":"10000000-0000-4000-8000-000000000098"}),
        )
        .unwrap();
    let mut document: Document = serde_json::from_str(projected["json"].as_str().unwrap()).unwrap();
    let id = "10000000-0000-4000-8000-000000000099";
    // Exact constructor defaults from frontend/design-client/src/model.ts
    // node('rectangle') + paint(), baseline f03197e; UUIDs fixed for repeatability.
    // These intentionally differ from Rust sample_node's inactive defaults.
    let node = serde_json::from_value(json!({
        "id":id,"kind":"rectangle","name":"矩形","transform":[1,0,0,1,0,0],
        "width":160,"height":120,"children":[],"visible":true,"locked":false,
        "opacity":1,"blend":"normal","fills":[{
            "id":"10000000-0000-4000-8000-000000000097","kind":"solid",
            "color":"#818cf8","opacity":1,"visible":true,"angle":90,
            "stops":[{"offset":0,"color":"#818cf8"},{"offset":1,"color":"#f5b8dc"}],
            "fit":"cover","blend":"normal"
        }],"strokes":[],"effects":[],"radii":[0,0,0,0],"smoothing":0,
        "clip":false,"mask":false,"points":3,"innerRadius":0.45,
        "text":"双击编辑文字","fontSize":28
    }))
    .unwrap();
    document.nodes.insert(id.into(), node);
    document
        .nodes
        .get_mut(OTHER)
        .unwrap()
        .children
        .push(id.into());
    document.validate().unwrap();
    let next = f
        .call(
            &status,
            "large.commitCanvas",
            json!({"key":key,"requestId":"add-rectangle",
        "json":serde_json::to_string(&document).unwrap()}),
        )
        .unwrap();
    assert_eq!(next["key"], f.key(OTHER));
    assert_eq!(next["revision"], 1);
    f.export_members(&next, "added-rectangle.sketch");
    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(f.root.join("added-rectangle.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    assert_eq!(
        reopened.nodes[OTHER].children,
        vec![RECT.to_owned(), id.to_owned()]
    );
    let added = &reopened.nodes[id];
    assert_eq!(added.name, "矩形");
    assert_eq!(added.kind, "rectangle");
    assert_eq!((added.width, added.height), (160., 120.));
    assert_eq!(added.fills.len(), 1);
    assert_eq!(added.fills[0].color, "#818cf8");
    // Deliberately not a byte-identical/new-node-losslessness assertion:
    // legacy interchange canonicalizes these inactive defaults/paint identity.
}

#[test]
fn scene_commit_keeps_actual_ui_fill_and_stroke_insertion_working() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let key = f.key(RECT);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let paint = |id: &str, color: &str| {
        json!({"id":id,"kind":"solid","color":color,
        "opacity":1,"visible":true,"angle":90,"stops":[
            {"offset":0,"color":color},{"offset":1,"color":"#f5b8dc"}],
        "fit":"cover","blend":"normal"})
    };
    let next = f
        .call(
            &status,
            "large.sceneCommit",
            json!({"key":key,"requestId":"ui-fill-stroke",
        "json":json!({RECT:{"patch":{
            "fills":[paint("ui-fill", "#818cf8")],
            "strokes":[{"id":"ui-stroke","paint":paint("ui-stroke-paint", "#303344"),
                "width":2,"align":"center","cap":"round","join":"round","dash":"","visible":true}]
        }}}).to_string()}),
        )
        .unwrap();
    assert_eq!(next["revision"], 1);
    assert_eq!(next["key"], f.key(RECT));
    let parts = f.export_members(&next, "ui-fill-stroke.sketch");
    let page = std::str::from_utf8(&parts[&format!("pages/{PAGE}.json")]).unwrap();
    assert!(page.contains(r#""privateUnknown": { "bytes":1e+02 }"#));
    assert!(page.contains(r#""com.vendor.raw": { "bytes":1e+02, "zero":-0.0 }"#));
    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(f.root.join("ui-fill-stroke.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    let node = &reopened.nodes[RECT];
    assert_eq!(node.fills.len(), 1);
    assert_eq!(node.fills[0].color, "#818cf8");
    assert_eq!(node.strokes.len(), 1);
    assert_eq!(node.strokes[0].paint.color, "#303344");
    assert_eq!(node.strokes[0].width, 2.);
}

#[test]
fn scene_commit_persists_prototype_interactions_and_scroll_behavior() {
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    page["layers"][1] = json!({"_class":"artboard","do_objectID":OTHER,"name":"destination",
        "frame":{"x":240,"y":0,"width":320,"height":480},"layers":[],"privateUnknown":{"bytes":1e+02}});
    let (f, status) = Fixture::new(&page.to_string());
    let key = f.key(PAGE);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    let interactions = json!([
        {"trigger":"click","actions":[{"kind":"navigate","target":OTHER,
            "transitionStyle":"none","transitionPreserveScroll":true}]},
        {"trigger":"while-hovering","actions":[{"kind":"set-visibility","target":RECT,"value":"hide"}]}
    ]);
    let before = f.snapshot();
    let rejected = f.call(
        &status,
        "large.sceneCommit",
        json!({"key":key,"requestId":"prototype-wrong-owner",
        "json":json!({"nodes":{OTHER:{"patch":{"name":"unrelated edit"}}},
            "prototypeInteractions":{RECT:interactions}}).to_string()}),
    );
    assert!(rejected.is_err());
    assert_eq!(f.snapshot(), before);
    let next = f
        .call(
            &status,
            "large.sceneCommit",
            json!({"key":key,"requestId":"prototype-interactions",
        "json":json!({"nodes":{RECT:{"patch":{"fixedToViewport":true}}},
            "prototypeInteractions":{RECT:interactions}}).to_string()}),
        )
        .unwrap();
    let parts = f.export_members(&next, "prototype-interactions.sketch");
    let raw = std::str::from_utf8(&parts[&format!("pages/{PAGE}.json")]).unwrap();
    assert!(raw.contains(r#""privateUnknown""#));
    let page: Value = serde_json::from_str(raw).unwrap();
    assert_eq!(page["layers"][0]["flow"]["destinationArtboardID"], OTHER);
    assert_eq!(page["layers"][0]["flow"]["maintainScrollPosition"], true);
    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(f.root.join("prototype-interactions.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    let events = &reopened.prototype.as_ref().unwrap().interactions[RECT];
    assert!(
        events
            .iter()
            .flat_map(|event| &event.actions)
            .any(|action| action.kind == "navigate"
                && action.target.as_deref() == Some(OTHER)
                && action.transition_preserve_scroll == Some(true))
    );
    assert!(
        events
            .iter()
            .flat_map(|event| &event.actions)
            .any(|action| action.kind == "set-visibility"
                && action.target.as_deref() == Some(RECT)
                && action.value == Some(json!("hide")))
    );
    assert_eq!(reopened.nodes[RECT].fixed_to_viewport, Some(true));

    let cleared = f
        .call(
            &next,
            "large.sceneCommit",
            json!({"key":next["key"],"requestId":"prototype-clear",
        "json":json!({"nodes":{RECT:{"patch":{"fixedToViewport":null}}},
            "prototypeInteractions":{}}).to_string()}),
        )
        .unwrap();
    let parts = f.export_members(&cleared, "prototype-cleared.sketch");
    let page: Value = serde_json::from_slice(&parts[&format!("pages/{PAGE}.json")]).unwrap();
    assert!(page["layers"][0].get("flow").is_none());
    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(f.root.join("prototype-cleared.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    assert!(
        !reopened
            .prototype
            .as_ref()
            .is_some_and(|prototype| prototype.interactions.contains_key(RECT))
    );
    assert_eq!(reopened.nodes[RECT].fixed_to_viewport, None);
}

#[test]
fn json_case_distinct_node_ids_keep_exact_identity_across_noop_and_edit() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    f.call(&status, "large.close", json!({})).unwrap();
    let mut selected = futureox_design_kernel::facet::sample_node("node", "rectangle");
    selected.name = "selected lowercase".into();
    let mut other = futureox_design_kernel::facet::sample_node("Node", "rectangle");
    other.name = "untouched uppercase".into();
    let source = json!({"schemaVersion":1,"id":"case-source","name":"Case-sensitive JSON",
        "pages":[{"id":PAGE,"name":"page","background":"#ffffff","children":["node","Node"]}],
        "nodes":{"node":selected,"Node":other},"fonts":{}});
    let source_bytes = serde_json::to_vec(&source).unwrap();
    let untouched_bytes = serde_json::to_vec(&source["nodes"]["Node"]).unwrap();
    let path = f.root.join("case-source.json");
    fs::write(&path, &source_bytes).unwrap();
    let opened = f
        .sessions
        .open(
            Open {
                opening_preview: false,
                path: path.clone(),
                document_id: "case-source".into(),
                session_epoch: 2,
            },
            &AtomicBool::new(false),
        )
        .unwrap();
    let key = f.key("node");
    let other_key = f.key("Node");
    assert_ne!(key, other_key);
    let projected = f
        .call(
            &opened,
            "large.project",
            json!({"key":key,
        "workingDocumentId":"10000000-0000-4000-8000-000000000099"}),
        )
        .unwrap();
    let mut document: Document = serde_json::from_str(projected["json"].as_str().unwrap()).unwrap();
    assert!(document.nodes.contains_key("node"));
    assert!(!document.nodes.contains_key("Node"));
    let noop = f
        .call(
            &opened,
            "large.commitCanvas",
            json!({"key":key,"requestId":"case-noop",
        "json":serde_json::to_string(&document).unwrap()}),
        )
        .unwrap();
    assert_eq!(noop["key"], f.key("node"));
    assert_ne!(noop["key"], f.key("Node"));
    let noop_path = f.root.join("case-noop.json");
    f.call(&noop, "large.export", json!({"path":noop_path}))
        .unwrap();
    assert_eq!(fs::read(noop_path).unwrap(), source_bytes);
    document.nodes.get_mut("node").unwrap().name = "edited lowercase".into();
    let edited = f
        .call(
            &noop,
            "large.commitCanvas",
            json!({"key":noop["key"],"requestId":"case-edit",
        "json":serde_json::to_string(&document).unwrap()}),
        )
        .unwrap();
    assert_eq!(edited["key"], f.key("node"));
    assert_ne!(edited["key"], f.key("Node"));
    let edited_path = f.root.join("case-edited.json");
    f.call(&edited, "large.export", json!({"path":edited_path}))
        .unwrap();
    let bytes = fs::read(edited_path).unwrap();
    let reopened: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(reopened["nodes"]["node"]["name"], "edited lowercase");
    assert_eq!(reopened["nodes"]["Node"], source["nodes"]["Node"]);
    assert!(
        bytes
            .windows(untouched_bytes.len())
            .any(|window| window == untouched_bytes.as_slice())
    );
    assert_eq!(fs::read(path).unwrap(), source_bytes);
    let again = f
        .call(
            &edited,
            "large.commitCanvas",
            json!({"key":edited["key"],"requestId":"case-after-edit-noop",
        "json":serde_json::to_string(&document).unwrap()}),
        )
        .unwrap();
    assert_eq!(again["key"], f.key("node"));
    assert_ne!(again["key"], f.key("Node"));
}

const NEW_NODE: &str = "10000000-0000-4000-8000-000000000099";
const NEW_SIBLING: &str = "10000000-0000-4000-8000-000000000095";
const NEW_PARENT: &str = "10000000-0000-4000-8000-000000000096";
const NEW_NODE_SOURCE: &str = include_str!("fixtures/new_node_source_page.json");
const NEW_ROUNDED_RECTANGLE: &str = include_str!("fixtures/new_node_rounded_rectangle.json");

fn project_new_node_fixture(f: &Fixture, status: &Value) -> (String, Document) {
    let key = f.key(OTHER);
    f.call(status, "large.scene", json!({"key":key})).unwrap();
    let projected = f
        .call(
            status,
            "large.project",
            json!({"key":key,
        "workingDocumentId":"10000000-0000-4000-8000-000000000098"}),
        )
        .unwrap();
    let document: Document = serde_json::from_str(projected["json"].as_str().unwrap()).unwrap();
    // The actual original archive contains a slice BEFORE import/projection.
    // Never raise schemaVersion in the submitted draft: that exercises the
    // unrelated document-metadata refusal instead of the new-node save guard.
    assert_eq!(document.nodes[RECT].kind, "slice");
    assert!(document.schema_version >= 10);
    (key, document)
}

fn ui_new_source_node(id: &str, kind: &str) -> futureox_design_kernel::scene::Node {
    // Same node()/paint() defaults as f03197e model.ts, with fixed UUIDs. The
    // supplied meaningful smoothing fixture becomes the actual constructor
    // default here only by restoring its two deliberately authored properties.
    let mut node: futureox_design_kernel::scene::Node =
        serde_json::from_str(NEW_ROUNDED_RECTANGLE).unwrap();
    node.id = id.into();
    node.kind = kind.into();
    node.name = format!("new {kind}");
    node.radii = [0.; 4];
    node.smoothing = 0.;
    node.clip = kind == "frame";
    node.points = if kind == "star" { 5 } else { 3 };
    if matches!(kind, "slice" | "group") {
        node.fills.clear();
    } else if kind == "frame" {
        node.fills[0].color = "#ffffff".into();
        node.fills[0].stops[0].color = "#ffffff".into();
    } else if kind == "section" {
        node.fills[0].color = "#e7e8ef".into();
        node.fills[0].stops[0].color = "#e7e8ef".into();
    }
    node
}

fn add_new_source_node(
    document: &mut Document,
    parent: &str,
    node: futureox_design_kernel::scene::Node,
) {
    let id = node.id.clone();
    assert!(!document.nodes.contains_key(&id));
    document.nodes.insert(id.clone(), node);
    document.nodes.get_mut(parent).unwrap().children.push(id);
}

fn assert_new_source_rejection(
    f: &Fixture,
    status: &Value,
    key: &str,
    document: &Document,
    field: &str,
    export_name: &str,
) {
    document.validate().unwrap();
    let text = serde_json::to_string(document).unwrap();
    // The same production JSON validator must admit the input before the
    // missing-field guard is expected to refuse source serialization.
    futureox_design_kernel::validate_document_json(&text).unwrap();
    let dto = f
        .call(status, "large.sceneRead", json!({"key":key}))
        .unwrap();
    let source_dto = f.call(status, "large.read", json!({"key":key})).unwrap();
    let original_archive = fs::read(&f.source).unwrap();
    let status_before = f.call(status, "large.status", json!({})).unwrap();
    let before = f.snapshot();
    let error = f
        .call(
            status,
            "large.commitCanvas",
            json!({"key":key,
        "requestId":"new-source-rejection","json":text}),
        )
        .unwrap_err();
    assert_eq!(error.code, "LARGE_DOCUMENT_ERROR");
    assert_eq!(
        error.message,
        format!(
            "unsupported lossless conversion: Source field {field} is not supported by the Sketch save codec; keep the draft or save a native document"
        )
    );
    assert_eq!(
        f.snapshot(),
        before,
        "Session, every spool/index/checkpoint, scene DTO and projection must remain unchanged"
    );
    assert_eq!(
        f.call(status, "large.status", json!({})).unwrap(),
        status_before
    );
    assert_eq!(
        f.call(status, "large.sceneRead", json!({"key":key}))
            .unwrap(),
        dto
    );
    assert_eq!(
        f.call(status, "large.read", json!({"key":key})).unwrap(),
        source_dto
    );
    assert_eq!(f.key(OTHER), key);
    assert_eq!(fs::read(&f.source).unwrap(), original_archive);
    assert_eq!(f.export_members(status, export_name), f.members);
}

#[test]
fn new_source_nodes_reject_all_six_omissions_atomically_without_schema_edits() {
    let (f, status) = Fixture::new(NEW_NODE_SOURCE);
    let (key, baseline) = project_new_node_fixture(&f, &status);
    for (case, (kind, field, value)) in [
        ("rectangle", "smoothing", json!(0.4)),
        ("section", "smoothing", json!(0.6)),
        ("slice", "smoothing", json!(0.6)),
        ("group", "clip", json!(true)),
        (
            "ellipse",
            "arc",
            json!({"startAngle":0.25,"sweepAngle":1.5,"innerRadius":0.25}),
        ),
        (
            "ellipse",
            "arc",
            json!({"startAngle":0.,"sweepAngle":std::f64::consts::TAU,"innerRadius":0.}),
        ),
        (
            "ellipse",
            "arc",
            json!({"startAngle":0.,"sweepAngle":0.,"innerRadius":0.}),
        ),
        ("polygon", "cornerRadius", json!(4.)),
        ("star", "cornerRadius", json!(4.)),
        ("slice", "radii", json!([1., 2., 3., 4.])),
        (
            "rectangle",
            "exportSettings",
            json!([{"id":"export","format":"avif","scale":2.,"suffix":"@2x"}]),
        ),
        (
            "slice",
            "exportSettings",
            json!([{"id":"export","format":"png","scale":1.,"suffix":"","includeBoundingBox":true}]),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        for visible in [true, false] {
            let mut document = baseline.clone();
            document.schema_version = document.schema_version.max(10);
            let mut value_node = serde_json::to_value(ui_new_source_node(NEW_NODE, kind)).unwrap();
            value_node["clip"] = json!(false); // isolate each field, not a hidden UI default whitelist
            value_node[field] = value.clone();
            value_node["visible"] = json!(visible);
            if kind == "rectangle" && field == "smoothing" {
                value_node["radii"] = json!([8., 8., 8., 8.]); // visibly meaningful unsaturated corners
            }
            add_new_source_node(
                &mut document,
                OTHER,
                serde_json::from_value(value_node).unwrap(),
            );
            assert_eq!(document.schema_version, baseline.schema_version);
            assert_new_source_rejection(
                &f,
                &status,
                &key,
                &document,
                field,
                &format!("new-rejected-{case}-{visible}.sketch"),
            );
        }
    }
}

#[test]
fn new_source_rejection_is_atomic_for_mixed_batches_and_new_grandchildren() {
    let (f, status) = Fixture::new(NEW_NODE_SOURCE);
    let (key, baseline) = project_new_node_fixture(&f, &status);
    for mode in 0..3 {
        let mut document = baseline.clone();
        let mut bad: futureox_design_kernel::scene::Node =
            serde_json::from_str(NEW_ROUNDED_RECTANGLE).unwrap();
        bad.smoothing = 0.4;
        if mode == 0 {
            document.nodes.get_mut(OTHER).unwrap().name =
                "must not save this supported rename".into();
            add_new_source_node(&mut document, OTHER, bad);
        } else if mode == 1 {
            // A lexically earlier new ID is valid, but no portion may publish.
            add_new_source_node(
                &mut document,
                OTHER,
                ui_new_source_node(NEW_SIBLING, "ellipse"),
            );
            add_new_source_node(&mut document, OTHER, bad);
        } else {
            add_new_source_node(
                &mut document,
                OTHER,
                ui_new_source_node(NEW_PARENT, "group"),
            );
            add_new_source_node(&mut document, NEW_PARENT, bad);
        }
        assert_new_source_rejection(
            &f,
            &status,
            &key,
            &document,
            "smoothing",
            &format!("new-rejected-mixed-{mode}.sketch"),
        );
    }
}

#[test]
fn new_source_clipped_ui_frames_reject_even_when_empty_or_invisible() {
    let (f, status) = Fixture::new(NEW_NODE_SOURCE);
    let (key, baseline) = project_new_node_fixture(&f, &status);
    for visible in [true, false] {
        for overflow in [true, false] {
            let mut document = baseline.clone();
            let mut frame = ui_new_source_node(NEW_PARENT, "frame");
            assert!(
                frame.clip,
                "Retain the real UI default instead of whitelisting or clearing it"
            );
            frame.visible = visible;
            add_new_source_node(&mut document, OTHER, frame);
            if overflow {
                let mut child = ui_new_source_node(NEW_NODE, "rectangle");
                child.transform.0[4] = 140.;
                child.width = 100.;
                add_new_source_node(&mut document, NEW_PARENT, child);
            }
            assert_new_source_rejection(
                &f,
                &status,
                &key,
                &document,
                "clip",
                &format!("new-clipped-{visible}-{overflow}.sketch"),
            );
        }
    }
}

#[test]
fn new_source_supported_ui_insertions_export_and_reopen() {
    for (case, kind) in [
        "rectangle",
        "ellipse",
        "slice",
        "frame",
        "rectangle",
        "rectangle",
        "rectangle",
        "frame",
    ]
    .into_iter()
    .enumerate()
    {
        let (f, status) = Fixture::new(NEW_NODE_SOURCE);
        let (key, mut document) = project_new_node_fixture(&f, &status);
        let mut node = ui_new_source_node(NEW_NODE, kind);
        if kind == "frame" {
            node.clip = false;
        } // explicitly unclipped, not the UI default
        if case == 4 || case == 7 {
            node.radii = [1., 2., 3., 4.];
        }
        if case == 7 {
            node.smoothing = 0.45;
        }
        if case == 6 {
            node.radii = [8., 8., 8., 8.];
            node.smoothing = 0.6;
        }
        if case == 5 {
            let paint = |id: &str, color: &str| {
                json!({"id":id,"kind":"solid","color":color,
                "opacity":1,"visible":true,"angle":90,"stops":[
                    {"offset":0,"color":color},{"offset":1,"color":"#f5b8dc"}],
                "fit":"cover","blend":"normal"})
            };
            node.strokes.push(
                serde_json::from_value(json!({"id":"ui-stroke",
                "paint":paint("ui-stroke-paint", "#303344"),"width":2,"align":"center",
                "cap":"round","join":"round","dash":"","visible":true}))
                .unwrap(),
            );
            node.effects.push(
                serde_json::from_value(json!({"id":"ui-shadow","kind":"shadow",
                "visible":true,"radius":8,"x":0,"y":8,"spread":0,"color":"#172033",
                "opacity":0.25,"amount":0.65}))
                .unwrap(),
            );
        }
        let expected = node.clone();
        add_new_source_node(&mut document, OTHER, node);
        document.validate().unwrap();
        let original_archive = fs::read(&f.source).unwrap();
        let next = f
            .call(
                &status,
                "large.commitCanvas",
                json!({"key":key,
            "requestId":"new-supported-source","json":serde_json::to_string(&document).unwrap()}),
            )
            .unwrap();
        assert_eq!(next["key"], f.key(OTHER));
        assert_eq!(next["revision"], 1);
        assert_eq!(next["undoCount"], 1);
        let filename = format!("new-supported-{case}.sketch");
        let saved = f.export_members(&next, &filename);
        for (member, bytes) in &f.members {
            if member != &format!("pages/{PAGE}.json") {
                assert_eq!(&saved[member], bytes);
            }
        }
        assert_eq!(fs::read(&f.source).unwrap(), original_archive);
        let reopened = futureox_design_kernel::interop::import_sketch_report(
            &fs::read(f.root.join(filename)).unwrap(),
        )
        .unwrap()
        .document;
        assert_eq!(
            reopened.nodes[OTHER].children,
            vec![RECT.to_owned(), NEW_NODE.to_owned()]
        );
        let added = &reopened.nodes[NEW_NODE];
        assert_eq!(added.kind, expected.kind);
        assert_eq!(added.name, expected.name);
        assert_eq!(
            (added.width, added.height),
            (expected.width, expected.height)
        );
        assert_eq!(added.radii, expected.radii);
        assert_eq!(added.smoothing, expected.smoothing);
        assert!(!added.clip);
        assert!(added.arc.is_none());
        assert_eq!(added.corner_radius, 0.);
        assert!(added.export_settings.is_empty());
        assert_eq!(added.fills.len(), expected.fills.len());
        if let Some(fill) = expected.fills.first() {
            assert_eq!(added.fills[0].color, fill.color);
        }
        if case == 5 {
            assert_eq!(added.strokes.len(), 1);
            assert_eq!(added.strokes[0].width, 2.);
            assert_eq!(added.strokes[0].paint.color, "#303344");
            assert_eq!(added.effects.len(), 1);
            assert_eq!(added.effects[0].kind, "shadow");
            assert_eq!(
                (
                    added.effects[0].radius,
                    added.effects[0].y,
                    added.effects[0].opacity
                ),
                (8., 8., 0.25)
            );
        }
        // Assert active supported fields, never transient paint IDs, dormant
        // points/text/innerRadius, native-preview equivalence or whole-node losslessness.
        let undone = f.call(&next, "large.undo", json!({})).unwrap();
        assert_eq!(
            f.export_members(&undone, &format!("new-undone-{case}.sketch")),
            f.members
        );
        let redone = f.call(&undone, "large.redo", json!({})).unwrap();
        assert_eq!(
            f.export_members(&redone, &format!("new-redone-{case}.sketch")),
            saved
        );
    }
}

#[test]
fn new_source_refusal_preserves_populated_undo_and_redo_history() {
    let (mut f, status) = Fixture::new(NEW_NODE_SOURCE);
    let (key, _) = project_new_node_fixture(&f, &status);
    let first = f.call(&status, "large.sceneCommit", json!({"key":key,
        "requestId":"history-first","json":json!({OTHER:{"patch":{"name":"first rename"}}}).to_string()})).unwrap();
    let second = f.call(&first, "large.sceneCommit", json!({"key":first["key"],
        "requestId":"history-second","json":json!({OTHER:{"patch":{"name":"second rename"}}}).to_string()})).unwrap();
    let undone = f.call(&second, "large.undo", json!({})).unwrap();
    assert_eq!(undone["revision"], 3);
    assert_eq!(undone["undoCount"], 1);
    assert_eq!(undone["redoCount"], 1);
    // This case's source baseline is an already-edited archive, not the
    // original fixture. The common rejection helper must preserve that state.
    f.members = f.export_members(&undone, "new-history-baseline.sketch");
    let (key, mut document) = project_new_node_fixture(&f, &undone);
    assert_eq!(document.nodes[OTHER].name, "first rename");
    document.nodes.get_mut(OTHER).unwrap().name = "must not overwrite history".into();
    let mut bad_rect: futureox_design_kernel::scene::Node =
        serde_json::from_str(NEW_ROUNDED_RECTANGLE).unwrap();
    bad_rect.smoothing = 0.4;
    add_new_source_node(&mut document, OTHER, bad_rect);
    assert_new_source_rejection(
        &f,
        &undone,
        &key,
        &document,
        "smoothing",
        "new-history-rejected.sketch",
    );
    // An actual redo remains available after rejection and restores the prior
    // supported second rename, never the rejected draft.
    let redone = f.call(&undone, "large.redo", json!({})).unwrap();
    f.export_members(&redone, "new-history-redone.sketch");
    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(f.root.join("new-history-redone.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    assert_eq!(reopened.nodes[OTHER].name, "second rename");
    assert!(!reopened.nodes.contains_key(NEW_NODE));
}

#[test]
fn mixed_name_and_unsupported_smoothing_edit_never_partially_commits() {
    let (f, status) = Fixture::new(NEW_NODE_SOURCE);
    let (key, mut document) = project_new_node_fixture(&f, &status);
    let n = document.nodes.get_mut(RECT).unwrap();
    n.name = "must not partially save".into();
    n.smoothing = 0.6;
    assert_new_source_rejection(
        &f,
        &status,
        &key,
        &document,
        "smoothing",
        "mixed-edit-refused.sketch",
    );
}

#[test]
fn material_snapshot_converts_only_requested_roots_and_keeps_full_source_placement() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let layout = f.call(&status, "large.canvasLayout", json!({})).unwrap();
    let both = f.call(&status, "large.canvasSnapshot", json!({})).unwrap();
    let load = |v: &Value| {
        let store = serde_json::from_value(v["store"].clone()).unwrap();
        futureox_design_kernel::scene_store::Reader::open(
            &PathBuf::from(v["path"].as_str().unwrap()),
            &store,
            &AtomicBool::new(false),
        )
        .unwrap()
        .into_document(&AtomicBool::new(false))
        .unwrap()
        .0
    };
    let full = load(&both);
    let key = &layout["items"][0]["key"];
    let scoped = f
        .call(
            &status,
            "large.canvasSnapshot",
            json!({"materialKeys":[key]}),
        )
        .unwrap();
    assert_eq!(scoped["roots"], 1);
    assert_ne!(scoped["path"], both["path"]);
    assert_ne!(scoped["store"]["generation"], both["store"]["generation"]);
    let doc = load(&scoped);
    let id = layout["items"][0]["id"].as_str().unwrap();
    {
        let guard = f.sessions.current.write().unwrap();
        let s = guard.as_ref().unwrap();
        let early = opening::selected_snapshot_for_test(s, id, &AtomicBool::new(false))
            .unwrap()
            .unwrap();
        assert_ne!(early["store"]["generation"], scoped["store"]["generation"]);
        assert_eq!(
            serde_json::to_value(load(&early)).unwrap(),
            serde_json::to_value(&doc).unwrap()
        );
        assert_eq!(early["bounds"], scoped["bounds"]);
        assert!(opening::selected_snapshot_for_test(s, id, &AtomicBool::new(true)).is_err());
    }
    assert_eq!(doc.nodes[id], full.nodes[id]);
    assert_eq!(
        doc.nodes[scoped["stageId"].as_str().unwrap()].children,
        vec![id]
    );
    assert!(!doc.nodes.contains_key(OTHER));
    assert_eq!(
        f.call(
            &status,
            "large.canvasSnapshot",
            json!({"materialKeys":[key]})
        )
        .unwrap(),
        scoped
    );
    assert!(
        f.call(
            &status,
            "large.canvasSnapshot",
            json!({"materialKeys":["0:999999"]})
        )
        .is_err()
    );
    assert!(
        f.call(
            &status,
            "large.canvasSnapshot",
            json!({"materialKeys":[key,key]})
        )
        .is_err()
    );
    assert_eq!(
        f.call(&status, "large.canvasLayout", json!({})).unwrap(),
        layout
    );
    let hits = || {
        f.sessions
            .current.write()
            .unwrap()
            .as_ref()
            .unwrap()
            .converted_windows
            .lock()
            .unwrap()
            .hits
    };
    let previous = hits();
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    assert_eq!(
        hits(),
        previous + 1,
        "editing reuses the exact converted material"
    );
    assert_eq!(
        f.call(&status, "large.canvasSnapshot", json!({})).unwrap()["roots"],
        2
    );
    assert_eq!(
        f.export_members(&status, "isolated-display.sketch"),
        f.members
    );
}

#[test]
fn revisiting_a_material_uses_the_same_scene_store_and_repairs_a_missing_optional_file() {
    let (f, status) = Fixture::new(SOURCE_PAGE);
    let layout = f.call(&status, "large.canvasLayout", json!({})).unwrap();
    let first = &layout["items"][0]["key"];
    let second = &layout["items"][1]["key"];
    let get = |key: &Value| {
        f.call(
            &status,
            "large.canvasSnapshot",
            json!({"materialKeys":[key]}),
        )
        .unwrap()
    };
    let a = get(first);
    let file = PathBuf::from(a["path"].as_str().unwrap());
    let stamp = fs::metadata(&file).unwrap().modified().unwrap();
    let b = get(second);
    assert_ne!(a["scope"], b["scope"]);
    assert!(file.is_file());
    assert_eq!(get(first), a);
    assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), stamp);
    get(second);
    fs::remove_file(&file).unwrap();
    let repaired = get(first);
    assert_eq!(repaired["roots"], 1);
    let descriptor = serde_json::from_value(repaired["store"].clone()).unwrap();
    futureox_design_kernel::scene_store::Reader::open(&file, &descriptor, &AtomicBool::new(false))
        .unwrap()
        .into_document(&AtomicBool::new(false))
        .unwrap();
}

#[test]
fn unresolved_source_symbol_must_wait_for_the_authoritative_dependency_index() {
    let mut source: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let layer = &mut source["layers"][0];
    layer["_class"] = json!("symbolInstance");
    layer["symbolID"] = json!("external-symbol");
    let id = layer["do_objectID"].as_str().unwrap().to_owned();
    let (fixture, _) = Fixture::new(&source.to_string());
    let session = fixture.sessions.current.write().unwrap();
    let early = opening::selected_snapshot_for_test(
        session.as_ref().unwrap(),
        &id,
        &AtomicBool::new(false),
    )
    .unwrap();
    assert!(early.is_none());
}

#[test]
fn source_layer_move_reparents_and_reorders_raw_objects_with_one_history_entry() {
    let a = "10000000-0000-4000-8000-000000000031";
    let b = "10000000-0000-4000-8000-000000000032";
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let mut children = page["layers"].take().as_array().unwrap().clone();
    let group = |id: &str, children: Vec<Value>| json!({"_class":"group","do_objectID":id,"name":"g","frame":{"x":0,"y":0,"width":200,"height":200},"layers":children});
    page["layers"] = json!([group(a, vec![children.remove(0)]), group(b, children)]);
    let raw = page.to_string().replace(
        "\"privateUnknown\":{\"bytes\":100.0}",
        "\"privateUnknown\": { \"bytes\" : 1e+02 }",
    );
    let (f, status) = Fixture::new(&raw);
    let key = f.key(PAGE);
    f.call(&status, "large.scene", json!({"key":key})).unwrap();
    // A one-sided move would lose a child or duplicate its identity.
    assert!(f.call(&status,"large.sceneCommit",json!({"key":key,"requestId":"bad-move","json":json!({(a):{"patch":{"children":[]}}}).to_string()})).is_err());
    let change = json!({(a):{"patch":{"children":[]}},(b):{"patch":{"children":[OTHER,RECT]}},(RECT):{"patch":{"name":"moved"}}});
    let next = f
        .call(
            &status,
            "large.sceneCommit",
            json!({"key":key,"requestId":"move","json":change.to_string()}),
        )
        .unwrap();
    assert_eq!(next["undoCount"], 1);
    let archive = f.export_members(&next, "moved.sketch");
    let name = format!("pages/{PAGE}.json");
    let moved: Value = serde_json::from_slice(&archive[&name]).unwrap();
    assert_eq!(moved["layers"][0]["layers"], json!([]));
    assert_eq!(
        moved["layers"][1]["layers"][0],
        page["layers"][1]["layers"][0]
    );
    assert_eq!(moved["layers"][1]["layers"][1]["name"], "moved");
    for (k, v) in &f.members {
        if k != &name {
            assert_eq!(&archive[k], v)
        }
    }
    let undone = f
        .call(&next, "large.undo", json!({"requestId":"undo-move"}))
        .unwrap();
    assert_eq!(f.export_members(&undone, "undo.sketch"), f.members);
    let redone = f
        .call(&undone, "large.redo", json!({"requestId":"redo-move"}))
        .unwrap();
    assert_eq!(f.export_members(&redone, "redo.sketch"), archive);
}

#[test]
fn selection_export_promotes_roots_keeps_required_masters_and_does_not_save_the_document() {
    let group = "20000000-0000-4000-8000-000000000003";
    let master = "20000000-0000-4000-8000-000000000004";
    let symbol = "20000000-0000-4000-8000-000000000005";
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let frame = json!({"_class":"rect","x":0,"y":0,"width":100,"height":100});
    let instance = json!({"_class":"symbolInstance","name":"Badge","do_objectID":RECT,"symbolID":symbol,
        "frame":{"x":40,"y":20,"width":20,"height":10},"userInfo":{"plugin":{"custom":777}}});
    page["layers"] = json!([
        {"_class":"group","name":"Ancestor","do_objectID":group,"frame":frame,"rotation":90,"layers":[instance]},
        page["layers"][1],
        {"_class":"symbolMaster","name":"Badge symbol","do_objectID":master,"symbolID":symbol,"frame":frame,"layers":[]}
    ]);
    let (f, status) = Fixture::new(&page.to_string());
    let request = |ids: Value, path: &str| json!({"path":f.root.join(path),"requestId":"20000000-0000-4000-8000-000000000000","selection":{"pageId":PAGE,"nodeIds":ids}});
    let before = f.snapshot();
    let result = f
        .call(
            &status,
            "large.export",
            request(json!([RECT]), "selected.sketch"),
        )
        .unwrap();
    assert_eq!(result["exported"], true);
    assert_eq!(f.snapshot(), before);
    let mut archive =
        zip::ZipArchive::new(File::open(f.root.join("selected.sketch")).unwrap()).unwrap();
    assert!(archive.by_name("previews/preview.png").is_err());
    let doc: Value = serde_json::from_reader(archive.by_name("document.json").unwrap()).unwrap();
    let pages = doc["pages"].as_array().unwrap();
    assert_eq!(pages.len(), 2);
    let read = |arc: &mut zip::ZipArchive<File>, i: usize| -> Value {
        serde_json::from_reader(
            arc.by_name(&format!("{}.json", pages[i]["_ref"].as_str().unwrap()))
                .unwrap(),
        )
        .unwrap()
    };
    let output = read(&mut archive, 0);
    let root = &output["layers"][0];
    assert_eq!(output["layers"].as_array().unwrap().len(), 1);
    assert_eq!(root["do_objectID"], RECT);
    assert_eq!(root["userInfo"]["plugin"]["custom"], 777);
    assert_eq!(root["rotation"].as_f64(), Some(90.));
    assert_eq!(
        root["symbolID"],
        read(&mut archive, 1)["layers"][0]["symbolID"]
    );
    for ids in [json!([]), json!([OTHER, OTHER]), json!(["missing"])] {
        assert!(
            f.call(&status, "large.export", request(ids, "invalid.sketch"))
                .is_err()
        );
        assert!(!f.root.join("invalid.sketch").exists());
    }
    f.call(
        &status,
        "large.export",
        request(json!([RECT, group]), "parent.sketch"),
    )
    .unwrap();
    let mut nested =
        zip::ZipArchive::new(File::open(f.root.join("parent.sketch")).unwrap()).unwrap();
    let grouped = read(&mut nested, 0);
    assert_eq!(grouped["layers"].as_array().unwrap().len(), 1);
    assert_eq!(grouped["layers"][0]["layers"][0]["do_objectID"], RECT);
}

fn sha256_file(path: &Path) -> String {
    let mut file = File::open(path).unwrap();
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 1024 * 1024];
    loop {
        let n = std::io::Read::read(&mut file, &mut buffer).unwrap();
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    digest_hex(&hasher.finalize()[..])
}

/// Cold production entries for issue #70: `large.canvasSnapshot` then
/// `load_source_snapshot`. One sample is one process when SNAPSHOT_SAMPLES=1.
/// navigationPreview stays false so the optional overview raster does not run
/// beside the load. Requires TOPOLOGY_SKETCH. Does not change admission.
#[test]
#[ignore = "Complete user topology source; run explicitly with TOPOLOGY_SKETCH"]
fn topology_source_snapshot_load_measures_production_entries() {
    let source = PathBuf::from(std::env::var_os("TOPOLOGY_SKETCH").expect("TOPOLOGY_SKETCH"));
    let source = source
        .canonicalize()
        .unwrap_or_else(|e| panic!("topology source {}: {e}", source.display()));
    let samples: usize = std::env::var("SNAPSHOT_SAMPLES")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|n| (1..=3).contains(n))
        .unwrap_or(1);
    let font_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let font = fs::read(&font_path).unwrap_or_else(|e| panic!("font {}: {e}", font_path.display()));
    let source_bytes = fs::read(&source).unwrap();
    let source_sha = digest(&source_bytes);
    let meta = fs::symlink_metadata(&source).unwrap();
    let budget = futureox_design_kernel::capacity::memory_budget_bytes();
    eprintln!(
        "topologyMeasure debugAssertions={} samples={samples} budgetBytes={budget} sourceBytes={} sourceSha={source_sha}",
        cfg!(debug_assertions),
        source_bytes.len()
    );
    let root = std::env::temp_dir().join("topology-snapshot-cold");
    for sample in 0..samples {
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        let sessions = Sessions::new(root.join("cache"));
        let cancel = AtomicBool::new(false);
        let opened = std::time::Instant::now();
        let status = sessions
            .open(
                Open {
                    opening_preview: false,
                    path: source.clone(),
                    document_id: "topology-snapshot-cold".into(),
                    session_epoch: 1,
                },
                &cancel,
            )
            .unwrap();
        let open_ms = opened.elapsed().as_secs_f64() * 1000.0;
        let snap = std::time::Instant::now();
        let snapshot = sessions
            .dispatch(
                "large.canvasSnapshot",
                Fixture::request(&status, json!({"navigationPreview": false})),
                &cancel,
            )
            .unwrap();
        let snapshot_ms = snap.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(snapshot["roots"], 306);
        assert_eq!(snapshot["nodes"], 124447);
        let scene_bytes = snapshot["bytes"].as_u64().unwrap();
        assert!(scene_bytes > 0);
        let scene_path = PathBuf::from(snapshot["path"].as_str().unwrap());
        assert_eq!(fs::metadata(&scene_path).unwrap().len(), scene_bytes);
        let descriptor = json!({
            "path": snapshot["path"],
            "store": snapshot["store"],
            "documentId": snapshot["owner"]["documentId"],
            "pageId": snapshot["pageId"],
            "stageId": snapshot["stageId"],
            "nodes": snapshot["nodes"],
        });
        let mut native = futureox_design_kernel::preparation::Preparation::new(&font).unwrap();
        let loading = std::time::Instant::now();
        let loaded = native
            .request("canvas", "load_source_snapshot", &[descriptor])
            .unwrap();
        let load_ms = loading.elapsed().as_secs_f64() * 1000.0;
        let identity = &loaded.metadata["value"];
        assert_eq!(identity["documentId"], snapshot["owner"]["documentId"]);
        assert_eq!(identity["pageId"], snapshot["pageId"]);
        assert_eq!(identity["stageId"], snapshot["stageId"]);
        assert_eq!(identity["nodes"], snapshot["nodes"]);
        let warm = std::time::Instant::now();
        let again = sessions
            .dispatch(
                "large.canvasSnapshot",
                Fixture::request(&status, json!({"navigationPreview": false})),
                &cancel,
            )
            .unwrap();
        let warm_ms = warm.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(again["path"], snapshot["path"]);
        assert_eq!(again["bytes"], snapshot["bytes"]);
        assert_eq!(again["store"], snapshot["store"]);
        let (
            builds,
            scene_writes,
            descriptor_hits,
            source_batches,
            conversions,
            retained_reads,
            convert_width,
        ) = {
            let slot = sessions.current.write().unwrap();
            let s = slot.as_ref().unwrap();
            let windows = s.converted_windows.lock().unwrap();
            (
                s.snapshot_account.builds,
                s.snapshot_account.scene_writes,
                s.snapshot_account.descriptor_hits,
                s.snapshot_account.source_batches.load(Ordering::Relaxed),
                windows.conversions,
                windows.retained_reads,
                s.snapshot_account.convert_width.load(Ordering::Relaxed),
            )
        };
        assert_eq!(builds, 1);
        assert_eq!(scene_writes, 1);
        assert_eq!(descriptor_hits, 1);
        let scene_sha = sha256_file(&scene_path);
        let phase_ms = snapshot_ms + load_ms;
        eprintln!(
            "sample={sample} openMs={open_ms:.2} snapshotMs={snapshot_ms:.2} loadMs={load_ms:.2} phaseMs={phase_ms:.2} warmMs={warm_ms:.2} sceneBytes={scene_bytes} sceneSha={scene_sha} convertWidth={convert_width} sourceBatches={source_batches} windowConversions={conversions} windowReads={retained_reads}"
        );
        drop(native);
        drop(sessions);
        let _ = fs::remove_dir_all(&root);
    }
    let after = fs::read(&source).unwrap();
    assert_eq!(after, source_bytes, "original sketch bytes changed");
    let after_meta = fs::symlink_metadata(&source).unwrap();
    assert_eq!(after_meta.len(), meta.len());
    assert_eq!(after_meta.modified().ok(), meta.modified().ok());
}

/// Production preview open, snapshot, load, and two adjacent tile compiles.
/// One cold process. Requires TOPOLOGY_SKETCH. Does not change admission.
#[test]
#[ignore = "Complete user topology source; run explicitly with TOPOLOGY_SKETCH"]
fn measure_preview_open_snapshot_tiles() {
    let source = PathBuf::from(std::env::var_os("TOPOLOGY_SKETCH").expect("TOPOLOGY_SKETCH"));
    let source = source
        .canonicalize()
        .unwrap_or_else(|e| panic!("topology source {}: {e}", source.display()));
    let font_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let font = fs::read(&font_path).unwrap_or_else(|e| panic!("font {}: {e}", font_path.display()));
    let source_bytes = fs::read(&source).unwrap();
    let source_sha = digest(&source_bytes);
    let meta = fs::symlink_metadata(&source).unwrap();
    eprintln!(
        "measurePreview debugAssertions={} budgetBytes={} sourceBytes={} sourceSha={source_sha}",
        cfg!(debug_assertions),
        futureox_design_kernel::capacity::memory_budget_bytes(),
        source_bytes.len()
    );
    let root = std::env::temp_dir().join("topology-preview-measure");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir(&root).unwrap();
    let sessions = Sessions::new(root.join("cache"));
    let cancel = AtomicBool::new(false);
    let opened = std::time::Instant::now();
    let status = sessions
        .open(
            Open {
                opening_preview: true,
                path: source.clone(),
                document_id: "topology-preview-measure".into(),
                session_epoch: 1,
            },
            &cancel,
        )
        .unwrap();
    let open_ms = opened.elapsed().as_secs_f64() * 1000.0;
    let snap = std::time::Instant::now();
    let snapshot = sessions
        .dispatch(
            "large.canvasSnapshot",
            Fixture::request(&status, json!({"navigationPreview": false})),
            &cancel,
        )
        .unwrap();
    let snapshot_ms = snap.elapsed().as_secs_f64() * 1000.0;
    let scene_bytes = snapshot["bytes"].as_u64().unwrap();
    let scene_path = PathBuf::from(snapshot["path"].as_str().unwrap());
    assert_eq!(fs::metadata(&scene_path).unwrap().len(), scene_bytes);
    let scene_sha = sha256_file(&scene_path);
    let descriptor = json!({
        "path": snapshot["path"],
        "store": snapshot["store"],
        "documentId": snapshot["owner"]["documentId"],
        "pageId": snapshot["pageId"],
        "stageId": snapshot["stageId"],
        "nodes": snapshot["nodes"],
    });
    let mut native = futureox_design_kernel::preparation::Preparation::new(&font).unwrap();
    let loading = std::time::Instant::now();
    let loaded = native
        .request("canvas", "load_source_snapshot", &[descriptor])
        .unwrap();
    let load_ms = loading.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(loaded.metadata["value"]["nodes"], snapshot["nodes"]);
    let bounds = &snapshot["bounds"];
    let page = snapshot["pageId"].as_str().unwrap();
    let origin_x = bounds["x"].as_f64().unwrap();
    let origin_y = bounds["y"].as_f64().unwrap();
    let mut tiles = Vec::new();
    for (name, dx) in [("first", 0.0), ("adjacent", 512.0)] {
        let x = origin_x.floor() as i32 + dx as i32;
        let y = origin_y.floor() as i32;
        let options = json!({
            "pageId": page, "width": 1024, "height": 768,
            "view": {"x": origin_x, "y": origin_y, "zoom": 1.0},
            "rasterProfile": "figmaSubpixel", "gpuPageBackground": true,
            "gpuViewport": {"x": x, "y": y, "w": 514, "h": 514},
            "prepareViewport": {"x": x, "y": y, "w": 1026, "h": 514},
        });
        let started = std::time::Instant::now();
        let reply = native
            .request(
                "canvas",
                "compile_gpu_packet",
                &[json!(options.to_string())],
            )
            .unwrap();
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        let demand = &reply.metadata["compileStats"]["sourceDemand"];
        tiles.push(json!({
            "name": name, "compileMs": ms, "packetBytes": reply.bytes.len(),
            "packetSha256": digest(&reply.bytes),
            "mode": demand["mode"], "resolvedCompileNodes": demand["resolvedCompileNodes"],
            "projectionRebuilds": demand["projectionRebuilds"], "projectionReuses": demand["projectionReuses"],
            "sourceNodes": demand["sourceNodes"],
        }));
        eprintln!(
            "tile {name} ms={ms:.2} bytes={} mode={} nodes={}",
            reply.bytes.len(),
            demand["mode"],
            demand["resolvedCompileNodes"]
        );
    }
    let (builds, scene_writes, source_batches, conversions, retained_reads) = {
        let slot = sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let windows = s.converted_windows.lock().unwrap();
        (
            s.snapshot_account.builds,
            s.snapshot_account.scene_writes,
            s.snapshot_account.source_batches.load(Ordering::Relaxed),
            windows.conversions,
            windows.retained_reads,
        )
    };
    eprintln!(
        "{}",
        json!({
            "kind": "preview-open-snapshot-tiles",
            "openMs": open_ms, "snapshotMs": snapshot_ms, "loadMs": load_ms,
            "roots": snapshot["roots"], "nodes": snapshot["nodes"], "sceneBytes": scene_bytes, "sceneSha": scene_sha,
            "builds": builds, "sceneWrites": scene_writes, "sourceBatches": source_batches,
            "windowConversions": conversions, "windowReads": retained_reads, "tiles": tiles,
        })
    );
    drop(native);
    drop(sessions);
    let _ = fs::remove_dir_all(&root);
    let after = fs::read(&source).unwrap();
    assert_eq!(after, source_bytes, "original sketch bytes changed");
    let after_meta = fs::symlink_metadata(&source).unwrap();
    assert_eq!(after_meta.len(), meta.len());
    assert_eq!(after_meta.modified().ok(), meta.modified().ok());
}

fn ghent_variants_page() -> Value {
    let frame = json!({"x":0,"y":0,"width":32,"height":24});
    let master = |id: &str, sym: &str, state: &str| {
        json!({"_class":"symbolMaster","name":state,
        "do_objectID":id,"symbolID":sym,"frame":frame,"layers":[],"variantSpecs":{AXIS:state}})
    };
    json!({"_class":"page","do_objectID":PAGE,"name":"Sources","layers":[
        {"_class":"group","do_objectID":SET,"name":"Button","frame":frame,
         "groupBehavior":3,"groupLayout":{"_class":"MSImmutableSectionGroupLayout"},
         "variantProperties":[{"_class":"variantProperty","name":"State","do_objectID":AXIS,"values":[
          {"_class":"variantPropertyValue","do_objectID":OFF,"name":"Off"},
          {"_class":"variantPropertyValue","do_objectID":ON,"name":"On"}]}],
         "layers":[master(RECT,SYMA,OFF),{"_class":"group","do_objectID":GROUP,"frame":frame,"name":"More","groupBehavior":4,
               "layers":[master(OTHER,SYMB,ON)]}]},
        {"_class":"symbolInstance","do_objectID":USE,"name":"Use","symbolID":SYMA,"frame":frame},
        {"_class":"rectangle","do_objectID":"cold","name":"Keep","frame":frame}
    ]})
}
const SET: &str = "10000000-0000-4000-8000-000000000300";
const GROUP: &str = "10000000-0000-4000-8000-000000000301";
const AXIS: &str = "10000000-0000-4000-8000-000000000302";
const ON: &str = "10000000-0000-4000-8000-000000000303";
const OFF: &str = "10000000-0000-4000-8000-000000000304";
const USE: &str = "10000000-0000-4000-8000-000000000305";
const SYMA: &str = "10000000-0000-4000-8000-000000000306";
const SYMB: &str = "10000000-0000-4000-8000-000000000307";

#[test]
fn ghent_source_variants_preserve_catalog_and_members_through_history() {
    let page = ghent_variants_page();
    let (f, opened) = Fixture::with_metadata(
        &page.to_string(),
        br#"{"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}"#,
    );
    let key = f.key(PAGE);
    f.call(&opened, "large.scene", json!({"key":key})).unwrap();
    let result=f.call(&opened,"large.sceneCommit",json!({"key":key,"requestId":"edit-variant",
        "json":json!({OTHER:{"patch":{"name":"Hovered","component":{"variants":{"State":"Hovered"}}}}}).to_string()})).unwrap();
    let members = f.export_members(&result, "updated.sketch");
    let new: Value = serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    let set = &new["layers"][0];
    let catalog = &set["variantProperties"][0];
    assert_eq!(catalog["do_objectID"], AXIS);
    assert_eq!(catalog["values"][1]["do_objectID"], ON);
    assert_eq!(catalog["values"][2]["name"], "Hovered");
    assert_eq!(
        set["layers"][1]["layers"][0]["variantSpecs"][AXIS],
        catalog["values"][2]["do_objectID"]
    );
    assert_eq!(new["layers"][2], page["layers"][2]);
    let unchanged = f.snapshot();
    assert!(
        f.call(
            &result,
            "large.sceneCommit",
            json!({"key":result["key"],"requestId":"duplicate",
        "json":json!({OTHER:{"patch":{"component":{"variants":{"State":"Off"}}}}}).to_string()})
        )
        .is_err()
    );
    assert_eq!(unchanged, f.snapshot());
    let undo = f
        .call(&result, "large.undo", json!({"requestId":"undo-variant"}))
        .unwrap();
    assert_eq!(f.export_members(&undo, "undo.sketch"), f.members);
    let redo = f
        .call(&undo, "large.redo", json!({"requestId":"redo-variant"}))
        .unwrap();
    assert_eq!(f.export_members(&redo, "redo.sketch"), members);
}

#[test]
fn ghent_source_can_activate_partial_variants_and_switch_a_placed_instance() {
    let mut page = ghent_variants_page();
    page["layers"][0]["layers"][1]["layers"][0]["variantSpecs"] = json!({});
    let (f, opened) = Fixture::with_metadata(
        &page.to_string(),
        br#"{"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}"#,
    );
    let key = f.key(SET);
    f.call(&opened, "large.scene", json!({"key":key})).unwrap();
    let patch = json!({
        SET:{"patch":{"componentSet":true},"variantCatalog":{"properties":page["layers"][0]["variantProperties"].to_string()}},
        RECT:{"patch":{"component":{"variants":{"State":"Off"}}}},
        OTHER:{"patch":{"component":{"variants":{"State":"On"}}}}
    });
    let result = f
        .call(
            &opened,
            "large.sceneCommit",
            json!({"key":key,"requestId":"repair",
        "json":patch.to_string()}),
        )
        .unwrap();
    let placed = f.key(USE);
    f.call(&result, "large.scene", json!({"key":placed}))
        .unwrap();
    let slot = f.sessions.current.write().unwrap();
    let scene = &slot.as_ref().unwrap().scene.as_ref().unwrap().document;
    assert!(scene.nodes[SET].component_set);
    let mut instance = serde_json::to_value(&scene.nodes[USE].instance).unwrap();
    drop(slot);
    instance["componentId"] = json!(OTHER);
    let updated = f
        .call(
            &result,
            "large.sceneCommit",
            json!({"key":placed,"requestId":"switch",
        "json":json!({USE:{"patch":{"instance":instance}}}).to_string()}),
        )
        .unwrap();
    let members = f.export_members(&updated, "switched.sketch");
    let new: Value = serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    assert_eq!(new["layers"][1]["symbolID"], SYMB);
    assert_eq!(
        new["layers"][0]["layers"][1]["layers"][0]["variantSpecs"][AXIS],
        ON
    );
    assert_eq!(new["layers"][2], page["layers"][2]);
}

#[test]
fn ghent_page_color_persists_in_partial_source_without_rewriting_cold_roots() {
    let source = SOURCE_PAGE.replace(
        r#""name":"source page","#,
        r#""name":"source page","style":{"_class":"style","unknown":1.2300e+2,
      "fills":[{"_class":"fill","fillType":0,"isEnabled":false,
      "color":{"_class":"color","alpha":0.5,"red":1,"green":0.13,"blue":0},
      "unknownFill":123456789012345678901234}]},"#,
    );
    let (f, opened) = Fixture::with_metadata(
        &source,
        br#"{"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}"#,
    );
    let key = f.key(PAGE);
    f.call(&opened, "large.scene", json!({"key":key,"limit":1}))
        .unwrap();
    let slot = f.sessions.current.write().unwrap();
    let doc = &slot.as_ref().unwrap().scene.as_ref().unwrap().document;
    let working_id = doc.pages[0].id.clone();
    let color = &doc.design_system.as_ref().unwrap().sketch_containers["sketchPageMetadata"]
        [&working_id]["canvasColor"];
    assert_eq!(color["enabled"], false);
    assert!(color["color"].as_str().unwrap().contains("0.13"));
    drop(slot);
    let mut patch = json!({"nodes":{RECT:{"patch":{"name":"Warm root"}}},
        "pageColor":{"pageId":working_id,"background":"#123456","value":{"enabled":true,"color":"#123456"}}});
    let apply = |v: &Value| {
        f.call(
            &opened,
            "large.sceneCommit",
            json!({"key":key,"requestId":"set-canvas","json":v.to_string()}),
        )
    };
    let before = f.snapshot();
    patch["pageColor"]["pageId"] = json!("other");
    assert!(apply(&patch).is_err());
    assert_eq!(f.snapshot(), before);
    patch["pageColor"]["pageId"] = json!(working_id);
    let updated = apply(&patch).unwrap();
    let members = f.export_members(&updated, "canvas.sketch");
    let page = std::str::from_utf8(&members[&format!("pages/{PAGE}.json")]).unwrap();
    assert!(page.contains("1.2300e+2") && page.contains("123456789012345678901234"));
    assert!(page.contains(r#""privateUnknown": { "bytes":1e+02 }"#));
    let parsed: Value = serde_json::from_str(page).unwrap();
    assert_eq!(parsed["style"]["fills"][0]["isEnabled"], true);
    assert_eq!(parsed["layers"][0]["name"], "Warm root");
    assert_eq!(
        parsed["style"]["fills"][0]["color"]["red"]
            .as_f64()
            .unwrap(),
        18. / 255.
    );
    assert!(apply(&patch).is_err());
    let undo = f
        .call(&updated, "large.undo", json!({"requestId":"undo-color"}))
        .unwrap();
    assert_eq!(f.export_members(&undo, "before.sketch"), f.members);
    let redo = f
        .call(&undo, "large.redo", json!({"requestId":"redo-color"}))
        .unwrap();
    assert_eq!(f.export_members(&redo, "after.sketch"), members);
    let key = f.key(OTHER);
    f.call(&redo, "large.scene", json!({"key":key})).unwrap();
    let slot = f.sessions.current.write().unwrap();
    assert_eq!(
        slot.as_ref()
            .unwrap()
            .scene
            .as_ref()
            .unwrap()
            .document
            .pages[0]
            .background,
        "#123456"
    );
}

#[test]
fn source_set_under_an_outer_section_is_not_also_a_dependency_page_root() {
    let mut page = ghent_variants_page();
    let set = page["layers"][0].take();
    page["layers"][0] = json!({"_class":"group","groupBehavior":4,"do_objectID":"outer",
        "frame":{"x":0,"y":0,"width":100,"height":80},"layers":[set]});
    let (f, opened) = Fixture::with_metadata(
        &page.to_string(),
        br#"{"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}"#,
    );
    f.call(&opened, "large.scene", json!({"key":f.key(PAGE)}))
        .unwrap();
    let slot = f.sessions.current.write().unwrap();
    let doc = &slot.as_ref().unwrap().scene.as_ref().unwrap().document;
    assert!(doc.nodes[SET].component_set);
    assert!(doc.pages[1].children.is_empty());
}

const TARGET: &str = "10000000-0000-4000-8000-000000000801";
const SYMBOL: &str = "10000000-0000-4000-8000-000000000802";
fn two_local_sets() -> Value {
    let mut page = ghent_variants_page();
    let mut target = page["layers"][0].clone();
    target["do_objectID"] = json!("second-set");
    let prop = "10000000-0000-4000-8000-000000000803";
    let value = "10000000-0000-4000-8000-000000000804";
    target["variantProperties"][0]["do_objectID"] = json!(prop);
    target["variantProperties"][0]["values"]
        .as_array_mut()
        .unwrap()
        .pop();
    target["variantProperties"][0]["values"][0]["do_objectID"] = json!(value);
    target["layers"].as_array_mut().unwrap().pop();
    target["layers"][0]["variantSpecs"] = json!({prop:value});
    target["layers"][0]["do_objectID"] = json!(TARGET);
    target["layers"][0]["symbolID"] = json!(SYMBOL);
    page["layers"].as_array_mut().unwrap().insert(2, target);
    page
}

#[test]
fn ghent_source_cross_set_swap_requires_complete_local_families() {
    let page = two_local_sets();
    let (f, opened) = Fixture::with_metadata(
        &page.to_string(),
        br#"{"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}"#,
    );
    let key = f.key(PAGE);
    f.call(&opened, "large.scene", json!({"key":key,"limit":2}))
        .unwrap();
    let swap = json!({"key":key,"requestId":"cross-set","json":json!({USE:{"patch":{"instance":{"componentId":TARGET}}}}).to_string()});
    let snapshot = f.snapshot();
    assert!(f.call(&opened, "large.sceneCommit", swap.clone()).is_err());
    assert_eq!(f.snapshot(), snapshot);
    f.call(&opened, "large.scene", json!({"key":key,"limit":3}))
        .unwrap();
    let updated = f.call(&opened, "large.sceneCommit", swap).unwrap();
    let members = f.export_members(&updated, "cross-set.sketch");
    let saved: Value = serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    for index in [0, 2, 3] {
        assert_eq!(saved["layers"][index], page["layers"][index]);
    }
    assert_eq!(saved["layers"][1]["symbolID"], SYMBOL);
    let undo = f
        .call(&updated, "large.undo", json!({"requestId":"undo-swap"}))
        .unwrap();
    assert_eq!(f.export_members(&undo, "undo-swap.sketch"), f.members);
}

#[test]
fn ghent_source_swaps_preserve_raw_overrides_and_refuse_ambiguous_or_disabled_targets() {
    const TEXT: &str = "10000000-0000-4000-8000-000000000901";
    const LABEL: &str = "10000000-0000-4000-8000-000000000902";
    const FIRST: &str = "10000000-0000-4000-8000-000000000903";
    const SECOND: &str = "10000000-0000-4000-8000-000000000904";
    let mut page = two_local_sets();
    for (i, group, child) in [(0, FIRST, TEXT), (2, SECOND, LABEL)] {
        let master = &mut page["layers"][i]["layers"][0];
        master["layers"] = json!([{"_class":"group","name":"Body","do_objectID":group,
            "frame":master["frame"],"layers":[{"_class":"text","name":"Label","do_objectID":child,
            "frame":master["frame"],"attributedString":{"_class":"attributedString","string":"Base","attributes":[]}}]}]);
    }
    page["layers"][1]["overrideValues"] = json!([
        {"_class":"overrideValue","overrideName":format!("{FIRST}_isVisible"),"value":false,"vendor":999},
        {"_class":"overrideValue","overrideName":format!("{TEXT}_stringValue"),"value":"Ada"}]);
    let swap = |key: &String, label: &str| {
        json!({"key":key,"requestId":"with-overrides","json":json!({
        USE:{"patch":{"instance":{"componentId":TARGET,"overrides":{SECOND:{"visible":false},LABEL:{"text":label}}}}}
    }).to_string()})
    };
    for case in [
        "local",
        "numeric",
        "missing",
        "disabled",
        "disabled field",
        "same name twice",
        "different path",
        "changed value",
    ] {
        let mut input = page.clone();
        if case == "numeric" {
            input["layers"][1]["overrideValues"][0]["value"] = json!(0);
        }
        let master = &mut input["layers"][2]["layers"][0];
        match case {
            "missing" => master["layers"][0]["layers"] = json!([]),
            "disabled" => master["allowsOverrides"] = json!(false),
            "disabled field" => {
                master["overrideProperties"] =
                    json!([{"overrideName":format!("{LABEL}_stringValue"),"canOverride":false}])
            }
            "same name twice" => {
                let mut extra = master["layers"][0]["layers"][0].clone();
                extra["do_objectID"] = json!("10000000-0000-4000-8000-000000000905");
                master["layers"][0]["layers"]
                    .as_array_mut()
                    .unwrap()
                    .push(extra);
            }
            "different path" => master["layers"][0]["name"] = json!("Other"),
            _ => {}
        }
        let raw = input
            .to_string()
            .replace("\"vendor\":999", "\"vendor\":9.99e+2");
        let (f, opened) = Fixture::with_metadata(
            &raw,
            br#"{"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}"#,
        );
        let key = f.key(PAGE);
        f.call(&opened, "large.scene", json!({"key":key,"limit":3}))
            .unwrap();
        let before = f.snapshot();
        let change = f.call(
            &opened,
            "large.sceneCommit",
            swap(
                &key,
                if case == "changed value" {
                    "Other"
                } else {
                    "Ada"
                },
            ),
        );
        if case != "local" && case != "numeric" {
            assert!(change.is_err(), "{case}");
            assert_eq!(before, f.snapshot());
            continue;
        }
        let updated = change.unwrap();
        let members = f.export_members(&updated, "swapped.sketch");
        let text = std::str::from_utf8(&members[&format!("pages/{PAGE}.json")]).unwrap();
        assert!(text.contains("9.99e+2"));
        let saved: Value = serde_json::from_str(text).unwrap();
        let overrides = &saved["layers"][1]["overrideValues"];
        assert_eq!(overrides[0]["overrideName"], format!("{SECOND}_isVisible"));
        assert_eq!(
            overrides[0]["value"],
            input["layers"][1]["overrideValues"][0]["value"]
        );
        assert_eq!(overrides[1]["overrideName"], format!("{LABEL}_stringValue"));
        assert_eq!(overrides[1]["value"], "Ada");
        assert_eq!(saved["layers"][1]["symbolID"], SYMBOL);
        for i in [0, 2, 3] {
            assert_eq!(saved["layers"][i], page["layers"][i]);
        }
        let undo = f
            .call(
                &updated,
                "large.undo",
                json!({"requestId":"undo-overrides"}),
            )
            .unwrap();
        assert_eq!(f.export_members(&undo, "before.sketch"), f.members);
    }
}

#[test]
fn ghent_source_swap_rebases_nested_overrides_only_with_locally_owned_dependencies() {
    let id = |n: u32| format!("11000000-0000-4000-8000-{n:012}");
    let mut page = two_local_sets();
    let frame = &json!({"x":0,"y":0,"width":28,"height":10});
    for (set, child) in [(0, 75), (2, 77)] {
        page["layers"][set]["layers"][0]["layers"] = json!([{
            "_class":"symbolInstance","do_objectID":id(child),"name":"Badge","symbolID":id(161),"frame":frame
        }]);
    }
    for n in [160, 170] {
        let component = json!({"_class":"symbolMaster","do_objectID":id(n),"name":if n==160 {"Badge"} else {"Accent"},
            "symbolID":id(n+1),"frame":frame,"layers":[{"_class":"text","do_objectID":id(n+2),
            "name":"Code","frame":frame,"attributedString":{"_class":"attributedString","string":"Base","attributes":[]}}]});
        page["layers"].as_array_mut().unwrap().push(component);
    }
    let overrides = |n| {
        json!([
            {"_class":"overrideValue","overrideName":format!("{}_symbolID",id(n)),"value":id(171)},
            {"_class":"overrideValue","overrideName":format!("{}/{}_stringValue",id(n),id(172)),"value":"Tag"},
        ])
    };
    page["layers"][1]["overrideValues"] = overrides(75);
    let (f, opened) = Fixture::with_metadata(
        &page.to_string(),
        br#"{"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}"#,
    );
    let key = f.key(PAGE);
    let nested = id(77);
    let path = format!("{nested}/{}", id(172));
    let request = json!({"requestId":"nested","key":key,"json":json!({USE:{"patch":{
        "instance":{"componentId":TARGET,"overrides":{nested:{"swapComponent":id(170)},path:{"text":"Tag"}}}
    }}}).to_string()});
    f.call(&opened, "large.scene", json!({"key":key,"limit":3}))
        .unwrap();
    let before = f.snapshot();
    assert!(
        f.call(&opened, "large.sceneCommit", request.clone())
            .is_err()
    );
    assert_eq!(f.snapshot(), before);
    f.call(&opened, "large.scene", json!({"key":key,"limit":6}))
        .unwrap();
    let updated = f.call(&opened, "large.sceneCommit", request).unwrap();
    let members = f.export_members(&updated, "nested-override.sketch");
    let saved: Value = serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    assert_eq!(saved["layers"][1]["overrideValues"], overrides(77));
    assert_eq!(saved["layers"][1]["symbolID"], SYMBOL);
    for i in [0, 2, 3, 4, 5] {
        assert_eq!(saved["layers"][i], page["layers"][i]);
    }
}

#[test]
fn duplicate_inline_jpeg_and_small_png_keeps_exact_archive_ref_and_bitmap_class() {
    use base64::Engine as _;
    const GROUP: &str = "10000000-0000-4000-8000-000000000040";
    const JPG_LAYER: &str = "10000000-0000-4000-8000-000000000041";
    const JPG_COPY: &str = "10000000-0000-4000-8000-000000000042";
    const PNG_LAYER: &str = "10000000-0000-4000-8000-000000000043";
    const PNG_COPY: &str = "10000000-0000-4000-8000-000000000044";
    const JPG_MEMBER: &str = "images/photo.jpg";
    const PNG_MEMBER: &str = "images/small.png";
    let jpg = base64::engine::general_purpose::STANDARD
        .decode("/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A+mKKKK/Kz/QA/9k=")
        .unwrap();
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 2, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&[10, 20, 30, 255].repeat(4))
            .unwrap();
        writer.finish().unwrap();
    }
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    page["layers"][0] = json!({
        "_class": "group", "do_objectID": GROUP, "name": "inline bitmaps",
        "frame": {"x": 0, "y": 0, "width": 64, "height": 64},
        "layers": [
            {
                "_class": "bitmap", "do_objectID": JPG_LAYER, "name": "jpeg photo",
                "frame": {"x": 0, "y": 0, "width": 32, "height": 32},
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": JPG_MEMBER}
            },
            {
                "_class": "bitmap", "do_objectID": PNG_LAYER, "name": "small png",
                "frame": {"x": 32, "y": 0, "width": 32, "height": 32},
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": PNG_MEMBER}
            }
        ]
    });
    let (fixture, status) = Fixture::with_assets(
        &page.to_string(),
        br#"{"version":136}"#,
        BTreeMap::from([
            (JPG_MEMBER.into(), jpg.clone()),
            (PNG_MEMBER.into(), png.clone()),
        ]),
    );
    let working_key = fixture.key(GROUP);
    fixture
        .call(&status, "large.scene", json!({"key": working_key}))
        .unwrap();
    let (mut children, mut jpg_dup, mut png_dup) = {
        let lock = fixture.sessions.current.write().unwrap();
        let doc = &lock.as_ref().unwrap().scene.as_ref().unwrap().document;
        assert!(
            doc.nodes[JPG_LAYER].fills[0]
                .image
                .as_deref()
                .unwrap()
                .starts_with("data:image/jpeg;base64,")
        );
        assert!(
            doc.nodes[PNG_LAYER].fills[0]
                .image
                .as_deref()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        (
            doc.nodes[GROUP].children.clone(),
            doc.nodes[JPG_LAYER].clone(),
            doc.nodes[PNG_LAYER].clone(),
        )
    };
    jpg_dup.id = JPG_COPY.into();
    jpg_dup.transform.0[5] = 32.;
    png_dup.id = PNG_COPY.into();
    png_dup.transform.0[5] = 32.;
    children.push(JPG_COPY.into());
    children.push(PNG_COPY.into());

    // Brand-new inline data URI not present in the archive must fail closed.
    let mut forged = png_dup.clone();
    forged.fills[0].image =
        Some(futureox_design_kernel::interop::image_data_uri_public(&[1, 2, 3, 4]).into());
    let before = fixture.snapshot();
    assert!(fixture.call(&status, "large.sceneCommit", json!({
        "key": working_key, "requestId": "forged-inline-image",
        "json": json!({
            "subtree": { PNG_COPY: forged },
            "nodePatches": { GROUP: { "set": { "children": [JPG_LAYER, PNG_LAYER, PNG_COPY] } } },
            "copiedExportMetadata": { PNG_COPY: { "sketchSourceBitmap": "true" } }
        }).to_string()
    })).is_err());
    assert_eq!(fixture.snapshot(), before);

    let committed = fixture
        .call(
            &status,
            "large.sceneCommit",
            json!({
                "key": working_key, "requestId": "dup-inline-bitmaps",
                "json": json!({
                    "subtree": { JPG_COPY: jpg_dup, PNG_COPY: png_dup },
                    "nodePatches": { GROUP: { "set": { "children": children } } },
                    "copiedExportMetadata": {
                        JPG_COPY: { "sketchSourceBitmap": "true" },
                        PNG_COPY: { "sketchSourceBitmap": "true" }
                    }
                }).to_string()
            }),
        )
        .unwrap();
    let exported_path = fixture.root.join("dup-inline.sketch");
    fixture
        .call(&committed, "large.export", json!({"path": exported_path}))
        .unwrap();
    let members = fixture.export_members(&committed, "dup-inline-check.sketch");
    let exported_page: Value =
        serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    let layers = exported_page["layers"][0]["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 4);
    assert_eq!(layers[2]["_class"], "bitmap");
    assert_eq!(layers[2]["image"]["_ref"], JPG_MEMBER);
    assert_eq!(layers[3]["_class"], "bitmap");
    assert_eq!(layers[3]["image"]["_ref"], PNG_MEMBER);
    assert!(members.contains_key(JPG_MEMBER));
    assert!(members.contains_key(PNG_MEMBER));

    // Reopening the exported .sketch archive must succeed with zero missing ZIP members.
    let reopen_sessions = Sessions::new(fixture.root.join("reopen-cache"));
    let reopened = reopen_sessions
        .open(
            Open {
                opening_preview: false,
                path: exported_path,
                document_id: "reopen-inline".into(),
                session_epoch: 1,
            },
            &AtomicBool::new(false),
        )
        .unwrap();
    let reopen_key = {
        let slot = reopen_sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        s.parts
            .iter()
            .enumerate()
            .flat_map(|(p, part)| {
                part.index
                    .entries
                    .iter()
                    .enumerate()
                    .filter(|(_, e)| e.id == GROUP)
                    .map(move |(n, _)| format!("{p}:{n}"))
            })
            .next()
            .unwrap()
    };
    reopen_sessions
        .dispatch(
            "large.scene",
            Fixture::request(&reopened, json!({"key": reopen_key})),
            &AtomicBool::new(false),
        )
        .unwrap();
}

#[test]
fn property_edits_on_file_backed_image_fills_and_disabled_paints_succeed_losslessly() {
    const MEMBER: &str = "images/hero.png";
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 4, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&[25, 100, 200, 255].repeat(8))
            .unwrap();
        writer.finish().unwrap();
    }
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    page["layers"][0]["style"] = json!({
        "fills": [
            {
                "_class": "fill", "isEnabled": true, "fillType": 4,
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": MEMBER},
                "patternFillType": 1, "patternTileScale": 1.0,
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.0},
                "vendorTag": "keep-me"
            },
            {
                "_class": "fill", "isEnabled": false, "fillType": 0,
                "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0},
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.0},
                "vendorDisabled": "preserved"
            }
        ]
    });
    let (fixture, status) = Fixture::with_assets(
        &page.to_string(),
        br#"{"version":136}"#,
        BTreeMap::from([
            (MEMBER.into(), png.clone()),
            ("images/cold-large.bin".into(), vec![0x55; 17 * 1024 * 1024]),
        ]),
    );
    let key = fixture.key(RECT);
    fixture
        .call(&status, "large.scene", json!({"key": key}))
        .unwrap();
    let mut fills = {
        let lock = fixture.sessions.current.write().unwrap();
        let doc = &lock.as_ref().unwrap().scene.as_ref().unwrap().document;
        assert!(
            doc.nodes[RECT].fills[0]
                .image
                .as_deref()
                .unwrap()
                .starts_with("design-app://app/source-image/")
        );
        assert!(!doc.nodes[RECT].fills[1].visible);
        doc.nodes[RECT].fills.clone()
    };

    // Edit opacity, blend, tiling on file-backed image fill + enable the disabled fill + stack a new solid fill.
    fills[0].opacity = 0.5;
    fills[0].blend = "multiply".into();
    fills[0].tile = Some(serde_json::from_value(json!({
        "mode": "grid", "size": [2.0, 1.0], "offset": [0.0, 0.0], "alignment": ["start", "start"]
    })).unwrap());
    fills[1].visible = true;
    fills.push(
        serde_json::from_value(json!({
            "kind": "solid", "color": "#00ff00", "opacity": 1.0, "visible": true, "blend": "normal"
        }))
        .unwrap(),
    );
    let saved1 = fixture
        .call(
            &status,
            "large.sceneCommit",
            json!({
                "key": key, "requestId": "edit-file-backed-fill",
                "json": json!({ RECT: { "patch": { "fills": fills } } }).to_string()
            }),
        )
        .unwrap();
    assert_eq!(saved1["revision"], 1);

    // Disable fill 1, commit, then re-enable fill 1 (uncheck -> autosave -> undo).
    fills[1].visible = false;
    let saved2 = fixture
        .call(
            &saved1,
            "large.sceneCommit",
            json!({
                "key": saved1["key"], "requestId": "disable-fill",
                "json": json!({ RECT: { "patch": { "fills": fills } } }).to_string()
            }),
        )
        .unwrap();
    fills[1].visible = true;
    let saved3 = fixture
        .call(
            &saved2,
            "large.sceneCommit",
            json!({
                "key": saved2["key"], "requestId": "reenable-fill",
                "json": json!({ RECT: { "patch": { "fills": fills } } }).to_string()
            }),
        )
        .unwrap();

    let members = fixture.export_members(&saved3, "edited-file-backed.sketch");
    let exported_page: Value =
        serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    let exported_fills = exported_page["layers"][0]["style"]["fills"]
        .as_array()
        .unwrap();
    assert_eq!(exported_fills.len(), 3);
    assert_eq!(exported_fills[0]["image"]["_ref"], MEMBER);
    assert_eq!(exported_fills[0]["vendorTag"], "keep-me");
    assert_eq!(exported_fills[0]["patternFillType"], 0);
    assert_eq!(exported_fills[0]["patternTileScale"], 0.5);
    assert_eq!(exported_fills[0]["contextSettings"]["opacity"], 0.5);
    assert_eq!(exported_fills[1]["isEnabled"], true);
    assert_eq!(exported_fills[1]["vendorDisabled"], "preserved");
}

#[test]
fn delete_autosave_undo_restores_bitmaps_presets_and_updates_undo_indexed_objects() {
    const GROUP: &str = "10000000-0000-4000-8000-000000000050";
    const MEMBER: &str = "images/undo-photo.png";
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 1, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[99, 120, 140, 255]).unwrap();
        writer.finish().unwrap();
    }
    let bitmap_options = json!({"_class":"exportOptions","shouldTrim":true,"exportFormats":[{
        "_class":"exportFormat","fileFormat":"png","scale":2.0,"name":"@2x","vendorFlag":99
    }]});
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    page["layers"][0] = json!({
        "_class": "group", "do_objectID": GROUP, "name": "undo group",
        "frame": {"x": 0, "y": 0, "width": 32, "height": 32},
        "layers": [{
            "_class": "bitmap", "do_objectID": RECT, "name": "bitmap to delete",
            "frame": {"x": 0, "y": 0, "width": 32, "height": 32},
            "exportOptions": bitmap_options,
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": MEMBER}
        }]
    });
    let (fixture, status) = Fixture::with_assets(
        &page.to_string(),
        br#"{"version":136}"#,
        BTreeMap::from([
            (MEMBER.into(), png.clone()),
            ("images/cold-pad.bin".into(), vec![0x33; 17 * 1024 * 1024]),
        ]),
    );
    let initial_indexed = status["indexedObjects"].as_u64().unwrap();
    let working_key = fixture.key(GROUP);
    fixture
        .call(&status, "large.scene", json!({"key": working_key}))
        .unwrap();
    let (original_node, original_meta) = {
        let lock = fixture.sessions.current.write().unwrap();
        let doc = &lock.as_ref().unwrap().scene.as_ref().unwrap().document;
        let meta =
            doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"][RECT].clone();
        (doc.nodes[RECT].clone(), meta)
    };

    // Delete bitmap and autosave.
    let deleted = fixture
        .call(
            &status,
            "large.sceneCommit",
            json!({
                "key": working_key, "requestId": "delete-bitmap",
                "json": json!({
                    "subtree": { RECT: null },
                    "nodePatches": { GROUP: { "set": { "children": [] } } }
                }).to_string()
            }),
        )
        .unwrap();
    let deleted_indexed = deleted["indexedObjects"].as_u64().unwrap();
    assert!(deleted_indexed < initial_indexed);

    // Forged restoredNodeMetadata must fail closed.
    let mut forged_meta = original_meta.clone();
    forged_meta["bindings"]["sketchTrimTransparentPixels"] = json!("false");
    assert!(
        fixture
            .call(
                &deleted,
                "large.sceneCommit",
                json!({
                    "key": deleted["key"], "requestId": "forged-restore",
                    "json": json!({
                        "subtree": { RECT: original_node },
                        "nodePatches": { GROUP: { "set": { "children": [RECT] } } },
                        "restoredNodeMetadata": { RECT: forged_meta }
                    }).to_string()
                })
            )
            .is_err()
    );

    // Canvas Cmd+Z restore -> autosave succeeds with retained links, presets, and nodeMetadata.
    let restored = fixture
        .call(
            &deleted,
            "large.sceneCommit",
            json!({
                "key": deleted["key"], "requestId": "undo-restore-bitmap",
                "json": json!({
                    "subtree": { RECT: original_node },
                    "nodePatches": { GROUP: { "set": { "children": [RECT] } } },
                    "restoredNodeMetadata": { RECT: original_meta }
                }).to_string()
            }),
        )
        .unwrap();
    let members = fixture.export_members(&restored, "restored.sketch");
    let exported_page: Value =
        serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    let restored_layer = &exported_page["layers"][0]["layers"][0];
    assert_eq!(restored_layer["_class"], "bitmap");
    assert_eq!(restored_layer["image"]["_ref"], MEMBER);
    assert_eq!(restored_layer["exportOptions"]["shouldTrim"], true);
    assert_eq!(
        restored_layer["exportOptions"]["exportFormats"][0]["vendorFlag"],
        99
    );

    // large.undo must immediately report updated indexedObjects (matching post-delete count).
    let undone = fixture.call(&restored, "large.undo", json!({})).unwrap();
    assert_eq!(undone["indexedObjects"].as_u64().unwrap(), deleted_indexed);
    let redone = fixture.call(&undone, "large.redo", json!({})).unwrap();
    assert_eq!(redone["indexedObjects"], restored["indexedObjects"]);
}

#[test]
fn stage_subtree_promotes_schema_version_and_rejects_materialized_instance_origin() {
    const GROUP: &str = "10000000-0000-4000-8000-000000000060";
    const ADDED: &str = "10000000-0000-4000-8000-000000000061";
    const SYNTH: &str = "10000000-0000-4000-8000-000000000062";
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    let child = page["layers"][0].take();
    page["layers"][0] = json!({
        "_class": "group", "do_objectID": GROUP, "name": "schema group",
        "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
        "layers": [child]
    });
    let (fixture, status) = Fixture::new(&page.to_string());
    let key = fixture.key(GROUP);
    fixture
        .call(&status, "large.scene", json!({"key": key}))
        .unwrap();

    // Materialized instanceOrigin node must be rejected fail-closed in subtree commits.
    let synth_node = json!({
        "id": SYNTH, "kind": "rectangle", "name": "synthetic", "width": 10, "height": 10,
        "instanceOrigin": { "owner": RECT, "source": RECT, "key": RECT }
    });
    assert!(
        fixture
            .call(
                &status,
                "large.sceneCommit",
                json!({
                    "key": key, "requestId": "reject-instance-origin",
                    "json": json!({
                        "subtree": { SYNTH: synth_node },
                        "nodePatches": { GROUP: { "set": { "children": [RECT, SYNTH] } } }
                    }).to_string()
                })
            )
            .is_err()
    );

    // Adding a node with schema-38 individual stroke sideWeights must promote schema_version automatically.
    let side_weight_rect = json!({
        "id": ADDED, "kind": "rectangle", "name": "individual border", "width": 20, "height": 20,
        "strokes": [{
            "id": "s1", "width": 2.0, "sideWeights": [1.0, 2.0, 3.0, 4.0],
            "paint": { "kind": "solid", "color": "#112233", "opacity": 1.0, "visible": true, "blend": "normal" }
        }]
    });
    let saved = fixture
        .call(
            &status,
            "large.sceneCommit",
            json!({
                "key": key, "requestId": "promote-schema-38",
                "json": json!({
                    "subtree": { ADDED: side_weight_rect },
                    "nodePatches": { GROUP: { "set": { "children": [RECT, ADDED] } } }
                }).to_string()
            }),
        )
        .unwrap();
    assert_eq!(saved["revision"], 1);
    let lock = fixture.sessions.current.write().unwrap();
    assert!(
        lock.as_ref()
            .unwrap()
            .scene
            .as_ref()
            .unwrap()
            .document
            .schema_version
            >= 38
    );
}

#[test]
fn stage_subtree_persists_duplicated_prototype_interactions() {
    const GROUP: &str = "10000000-0000-4000-8000-000000000070";
    const COPY: &str = "10000000-0000-4000-8000-000000000071";
    let mut page: Value = serde_json::from_str(SOURCE_PAGE).unwrap();
    page["layers"][1] = json!({
        "_class": "artboard", "do_objectID": OTHER, "name": "destination",
        "frame": {"x": 240, "y": 0, "width": 320, "height": 480}, "layers": []
    });
    let interactions = json!([
        {"trigger":"click","actions":[{"kind":"navigate","target":OTHER,
            "transitionStyle":"none","transitionPreserveScroll":true}]},
        {"trigger":"while-hovering","actions":[{"kind":"set-visibility","target":RECT,"value":"hide"}]}
    ]);
    let mut child = page["layers"][0].take();
    child["userInfo"] = json!({
        "com.futureox.design-kernel": {"prototypeInteractions": interactions}
    });
    let other = page["layers"][1].take();
    page["layers"][0] = json!({
        "_class": "group", "do_objectID": GROUP, "name": "prototype group",
        "frame": {"x": 0, "y": 0, "width": 400, "height": 480},
        "layers": [child, other]
    });
    page["layers"].as_array_mut().unwrap().truncate(1);
    let (fixture, status) = Fixture::new(&page.to_string());
    let key = fixture.key(GROUP);
    fixture
        .call(&status, "large.scene", json!({"key": key}))
        .unwrap();
    let duplicate = json!({
        "id": COPY, "kind": "rectangle", "name": "copied prototype layer",
        "width": 100, "height": 80, "transform": [1, 0, 0, 1, 120, 0],
        "fills": [{"id": "f1", "kind": "solid", "color": "#00cc00", "opacity": 1.0, "visible": true}]
    });
    let before = fixture.snapshot();
    let rejected = fixture.call(&status, "large.sceneCommit", json!({
        "key": key, "requestId": "unrelated-prototype-edit",
        "json": json!({
            "subtree": { COPY: duplicate },
            "nodePatches": { GROUP: { "set": { "children": [RECT, OTHER, COPY] } } },
            "prototypeInteractions": { OTHER: interactions }
        }).to_string()
    }));
    assert!(rejected.is_err());
    assert_eq!(fixture.snapshot(), before);
    let committed = fixture.call(&status, "large.sceneCommit", json!({
        "key": key, "requestId": "duplicate-prototype-interactions",
        "json": json!({
            "subtree": { COPY: duplicate },
            "nodePatches": { GROUP: { "set": { "children": [RECT, OTHER, COPY] } } },
            "prototypeInteractions": { RECT: interactions, COPY: interactions }
        }).to_string()
    })).unwrap();
    assert_eq!(committed["revision"], 1);
    let members = fixture.export_members(&committed, "duplicated-prototype.sketch");
    let exported: Value = serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    let layers = exported["layers"][0]["layers"].as_array().unwrap();
    let copy = layers
        .iter()
        .find(|layer| layer["do_objectID"].as_str() == Some(COPY.to_ascii_uppercase().as_str()))
        .expect("duplicated layer exported");
    assert_eq!(copy["flow"]["destinationArtboardID"], OTHER);
    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(fixture.root.join("duplicated-prototype.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    let events = reopened
        .prototype
        .as_ref()
        .unwrap()
        .interactions
        .get(COPY)
        .unwrap();
    assert!(events.iter().flat_map(|event| &event.actions).any(|action| {
        action.kind == "navigate"
            && action.target.as_deref() == Some(OTHER)
            && action.transition_preserve_scroll == Some(true)
    }));
}

#[test]
fn issue_6775_text_layer_default_png_and_export_settings_autosave_roundtrip_preserving_other_pages() {
    const ARTBOARD: &str = "10000000-0000-4000-8000-000000000070";
    const TEXT_ID: &str = "10000000-0000-4000-8000-000000000071";
    const SECOND_PAGE: &str = "20000000-0000-4000-8000-000000000072";
    const SECOND_RECT: &str = "20000000-0000-4000-8000-000000000073";

    let page_one = json!({
        "_class": "page",
        "do_objectID": PAGE,
        "name": "S7 Dual Plus",
        "layers": [{
            "_class": "artboard",
            "do_objectID": ARTBOARD,
            "name": "S7 Dual Plus",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 320, "height": 240},
            "exportOptions": {"_class": "exportOptions", "exportFormats": [], "includedLayerIds": [], "layerOptions": 0, "shouldTrim": false},
            "layers": [{
                "_class": "text",
                "do_objectID": TEXT_ID,
                "name": "室外安装",
                "frame": {"_class": "rect", "x": 20, "y": 30, "width": 120, "height": 28},
                "exportOptions": {"_class": "exportOptions", "exportFormats": [], "includedLayerIds": [], "layerOptions": 0, "shouldTrim": false},
                "attributedString": {
                    "_class": "attributedString",
                    "string": "室外安装",
                    "attributes": [{
                        "_class": "stringAttribute",
                        "location": 0,
                        "length": 4,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {
                                "_class": "fontDescriptor",
                                "attributes": {"name": "Helvetica", "size": 16.0}
                            }
                        }
                    }]
                }
            }]
        }]
    });
    let page_two = json!({
        "_class": "page",
        "do_objectID": SECOND_PAGE,
        "name": "Other Page",
        "layers": [{
            "_class": "rectangle",
            "do_objectID": SECOND_RECT,
            "name": "Untouched Layer",
            "frame": {"_class": "rect", "x": 10, "y": 10, "width": 80, "height": 40}
        }]
    });
    let page_two_bytes = serde_json::to_vec(&page_two).unwrap();
    let doc_json = json!({
        "colorSpace": 1,
        "pages": [
            {"_ref": format!("pages/{PAGE}")},
            {"_ref": format!("pages/{SECOND_PAGE}")}
        ]
    });
    let (fixture, status) = Fixture::with_assets(
        &page_one.to_string(),
        br#"{"version":136}"#,
        BTreeMap::from([
            ("document.json".into(), serde_json::to_vec(&doc_json).unwrap()),
            (format!("pages/{SECOND_PAGE}.json"), page_two_bytes.clone()),
        ]),
    );
    let key = fixture.key(ARTBOARD);
    fixture.call(&status, "large.scene", json!({"key": key})).unwrap();

    // Step 1: Nudge text layer once (like pressing Right arrow), autosave succeeds.
    let nudged = fixture
        .call(
            &status,
            "large.sceneCommit",
            json!({
                "key": key,
                "requestId": "nudge-text",
                "json": json!({ TEXT_ID: { "patch": { "transform": [1, 0, 0, 1, 21, 30] } } }).to_string()
            }),
        )
        .unwrap();

    // Step 2: Add default 1x PNG export setting on the existing text layer -> autosave succeeds!
    let with_png = fixture
        .call(
            &nudged,
            "large.sceneCommit",
            json!({
                "key": nudged["key"],
                "requestId": "add-default-png",
                "json": json!({
                    TEXT_ID: {
                        "patch": {
                            "exportSettings": [{"id": "exp-1", "format": "png", "scale": 1.0, "suffix": ""}]
                        }
                    }
                }).to_string()
            }),
        )
        .unwrap();

    // Step 3: Edit further (add SVG + JPEG + prefix/trim binding), then nudge again after export.
    let with_multi = fixture
        .call(
            &with_png,
            "large.sceneCommit",
            json!({
                "key": with_png["key"],
                "requestId": "add-svg-jpg-and-trim",
                "json": json!({
                    TEXT_ID: {
                        "patch": {
                            "transform": [1, 0, 0, 1, 22, 30],
                            "exportSettings": [
                                {"id": "exp-1", "format": "png", "scale": 1.0, "suffix": ""},
                                {"id": "exp-2", "format": "svg", "scale": 1.0, "suffix": ""},
                                {"id": "exp-3", "format": "jpeg", "scale": 2.0, "suffix": "@2x"}
                            ]
                        },
                        "exportBindings": {
                            "sketchTrimTransparentPixels": "true",
                            "sketchExportFormatFields": "[{\"index\":0,\"fields\":{\"namingScheme\":1}}]"
                        }
                    }
                }).to_string()
            }),
        )
        .unwrap();

    // Step 4: Unsupported format (AVIF) must still fail closed atomically without corrupting state.
    let snapshot_before_bad = fixture.snapshot();
    let bad = fixture
        .call(
            &with_multi,
            "large.sceneCommit",
            json!({
                "key": with_multi["key"],
                "requestId": "reject-avif",
                "json": json!({
                    TEXT_ID: {
                        "patch": {
                            "exportSettings": [{"id": "bad", "format": "avif", "scale": 1.0, "suffix": ""}]
                        }
                    }
                }).to_string()
            }),
        )
        .unwrap_err();
    assert!(
        bad.message.contains("Source field exportSettings is not supported"),
        "{}",
        bad.message
    );
    assert_eq!(fixture.snapshot(), snapshot_before_bad);

    // Step 5: Export full .sketch, reopen, verify exportFormats + other page untouched.
    let members = fixture.export_members(&with_multi, "saved-6775.sketch");
    assert_eq!(
        members[&format!("pages/{SECOND_PAGE}.json")],
        page_two_bytes,
        "Sibling page must remain byte-for-byte untouched"
    );
    let exported_page: Value =
        serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    let text_layer = &exported_page["layers"][0]["layers"][0];
    assert_eq!(text_layer["frame"]["x"], 22.0);
    assert_eq!(text_layer["exportOptions"]["shouldTrim"], true);
    let formats = text_layer["exportOptions"]["exportFormats"].as_array().unwrap();
    assert_eq!(formats.len(), 3);
    assert_eq!(formats[0]["fileFormat"], "png");
    assert_eq!(formats[0]["scale"], 1.0);
    assert_eq!(formats[0]["namingScheme"], 1);
    assert_eq!(formats[1]["fileFormat"], "svg");
    assert_eq!(formats[2]["fileFormat"], "jpg");
    assert_eq!(formats[2]["scale"], 2.0);
    assert_eq!(formats[2]["name"], "@2x");

    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(fixture.root.join("saved-6775.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    assert_eq!(reopened.pages.len(), 2);
    let reopened_text = &reopened.nodes[TEXT_ID];
    assert_eq!(reopened_text.export_settings.len(), 3);
    assert_eq!(reopened_text.export_settings[0].format, "png");
    assert_eq!(reopened_text.export_settings[1].format, "svg");
    assert_eq!(reopened_text.export_settings[2].format, "jpg");
    assert_eq!(reopened_text.export_settings[2].scale, 2.0);

    // Step 6: Undo back to 1x PNG only, then redo cleanly.
    let undone = fixture.call(&with_multi, "large.undo", json!({})).unwrap();
    let undone_members = fixture.export_members(&undone, "undone-6775.sketch");
    let undone_page: Value =
        serde_json::from_slice(&undone_members[&format!("pages/{PAGE}.json")]).unwrap();
    let undone_formats = undone_page["layers"][0]["layers"][0]["exportOptions"]["exportFormats"]
        .as_array()
        .unwrap();
    assert_eq!(undone_formats.len(), 1);
    assert_eq!(undone_formats[0]["fileFormat"], "png");
    assert_eq!(undone_formats[0]["scale"], 1.0);
}

#[test]
fn issue_7274_undo_last_export_preset_saves_cleanly_and_fails_closed_on_invalid_types() {
    const ARTBOARD: &str = "10000000-0000-4000-8000-000000000080";
    const TEXT_ID: &str = "10000000-0000-4000-8000-000000000081";
    const SECOND_PAGE: &str = "20000000-0000-4000-8000-000000000082";
    const SECOND_RECT: &str = "20000000-0000-4000-8000-000000000083";

    let page_one = json!({
        "_class": "page",
        "do_objectID": PAGE,
        "name": "S7 Dual Plus",
        "layers": [{
            "_class": "artboard",
            "do_objectID": ARTBOARD,
            "name": "S7 Dual Plus",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 320, "height": 240},
            "exportOptions": {"_class": "exportOptions", "exportFormats": [], "includedLayerIds": [], "layerOptions": 0, "shouldTrim": false},
            "layers": [{
                "_class": "text",
                "do_objectID": TEXT_ID,
                "name": "室外安装",
                "frame": {"_class": "rect", "x": 20, "y": 30, "width": 120, "height": 28},
                "exportOptions": {"_class": "exportOptions", "exportFormats": [], "includedLayerIds": [], "layerOptions": 0, "shouldTrim": false},
                "attributedString": {
                    "_class": "attributedString",
                    "string": "室外安装",
                    "attributes": [{
                        "_class": "stringAttribute",
                        "location": 0,
                        "length": 4,
                        "attributes": {
                            "MSAttributedStringFontAttribute": {
                                "_class": "fontDescriptor",
                                "attributes": {"name": "Helvetica", "size": 16.0}
                            }
                        }
                    }]
                }
            }]
        }]
    });
    let page_two = json!({
        "_class": "page",
        "do_objectID": SECOND_PAGE,
        "name": "Untouched Page",
        "layers": [{
            "_class": "rectangle",
            "do_objectID": SECOND_RECT,
            "name": "Keep Me",
            "frame": {"_class": "rect", "x": 12, "y": 14, "width": 80, "height": 40}
        }]
    });
    let page_two_bytes = serde_json::to_vec(&page_two).unwrap();
    let doc_json = json!({
        "colorSpace": 1,
        "pages": [
            {"_ref": format!("pages/{PAGE}")},
            {"_ref": format!("pages/{SECOND_PAGE}")}
        ]
    });
    let (fixture, status) = Fixture::with_assets(
        &page_one.to_string(),
        br#"{"version":136}"#,
        BTreeMap::from([
            ("document.json".into(), serde_json::to_vec(&doc_json).unwrap()),
            (format!("pages/{SECOND_PAGE}.json"), page_two_bytes.clone()),
        ]),
    );
    let key = fixture.key(ARTBOARD);
    fixture.call(&status, "large.scene", json!({"key": key})).unwrap();

    // Step 1: Nudge text layer right once (x: 20 -> 21), autosave succeeds.
    let nudged = fixture
        .call(
            &status,
            "large.sceneCommit",
            json!({
                "key": key,
                "requestId": "nudge-7274",
                "json": json!({ TEXT_ID: { "patch": { "transform": [1, 0, 0, 1, 21, 30] } } }).to_string()
            }),
        )
        .unwrap();

    // Step 2: Add default PNG 1x export preset -> autosave succeeds.
    let with_png = fixture
        .call(
            &nudged,
            "large.sceneCommit",
            json!({
                "key": nudged["key"],
                "requestId": "add-png-7274",
                "json": json!({
                    TEXT_ID: {
                        "patch": {
                            "exportSettings": [{"id": "exp-1", "format": "png", "scale": 1.0, "suffix": ""}]
                        }
                    }
                }).to_string()
            }),
        )
        .unwrap();

    // Step 3: Undo sole export preset using typed empty sequence `[]` (fixed producer).
    let cleared_vec = fixture
        .call(
            &with_png,
            "large.sceneCommit",
            json!({
                "key": with_png["key"],
                "requestId": "undo-to-empty-vec-7274",
                "json": json!({
                    TEXT_ID: { "patch": { "exportSettings": [] } }
                }).to_string()
            }),
        )
        .unwrap();

    // Step 4: Redo PNG 1x with export binding metadata, then undo via defensive `null`
    // patch to guarantee Rust backend never fails with `invalid type: null, expected a sequence`.
    let redone_with_binding = fixture
        .call(
            &cleared_vec,
            "large.sceneCommit",
            json!({
                "key": cleared_vec["key"],
                "requestId": "redo-png-with-binding-7274",
                "json": json!({
                    TEXT_ID: {
                        "patch": {
                            "exportSettings": [{"id": "exp-1", "format": "png", "scale": 1.0, "suffix": ""}]
                        },
                        "exportBindings": {
                            "sketchTrimTransparentPixels": "true"
                        }
                    }
                }).to_string()
            }),
        )
        .unwrap();
    let cleared_null = fixture
        .call(
            &redone_with_binding,
            "large.sceneCommit",
            json!({
                "key": redone_with_binding["key"],
                "requestId": "undo-to-null-7274",
                "json": json!({
                    TEXT_ID: {
                        "patch": { "exportSettings": null },
                        "exportBindings": { "sketchTrimTransparentPixels": null }
                    }
                }).to_string()
            }),
        )
        .unwrap();

    // Step 5: Fail-closed checks for genuine invalid types & required non-nullable fields.
    let snapshot_before_bad = fixture.snapshot();
    for (req_id, bad_patch) in [
        ("bad-export-str", json!({ "exportSettings": "not-a-sequence" })),
        ("bad-export-num", json!({ "exportSettings": 123 })),
        ("bad-width-null", json!({ "width": null })),
        ("bad-fills-null", json!({ "fills": null })),
        ("bad-opacity-null", json!({ "opacity": null })),
    ] {
        let err = fixture
            .call(
                &cleared_null,
                "large.sceneCommit",
                json!({
                    "key": cleared_null["key"],
                    "requestId": req_id,
                    "json": json!({ TEXT_ID: { "patch": bad_patch } }).to_string()
                }),
            )
            .unwrap_err();
        assert!(
            err.message.contains("invalid type"),
            "{req_id} unexpected error: {}",
            err.message
        );
        assert_eq!(fixture.snapshot(), snapshot_before_bad, "{req_id} mutated state");
    }

    // Step 6: Export full .sketch, verify sibling page untouched and reopened document
    // preserves the prior nudge (x: 21) AND empty export_settings list.
    let members = fixture.export_members(&cleared_null, "saved-7274.sketch");
    assert_eq!(
        members[&format!("pages/{SECOND_PAGE}.json")],
        page_two_bytes,
        "Sibling page must remain byte-for-byte untouched"
    );
    let exported_page: Value =
        serde_json::from_slice(&members[&format!("pages/{PAGE}.json")]).unwrap();
    let text_layer = &exported_page["layers"][0]["layers"][0];
    assert_eq!(text_layer["frame"]["x"], 21.0);
    assert_eq!(text_layer["exportOptions"]["shouldTrim"], false);
    assert_eq!(
        text_layer["exportOptions"]["exportFormats"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    let reopened = futureox_design_kernel::interop::import_sketch_report(
        &fs::read(fixture.root.join("saved-7274.sketch")).unwrap(),
    )
    .unwrap()
    .document;
    let reopened_text = &reopened.nodes[TEXT_ID];
    assert_eq!(reopened_text.transform.0[4], 21.0);
    assert!(reopened_text.export_settings.is_empty());
}
