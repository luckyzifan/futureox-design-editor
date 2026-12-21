use super::*;
use std::os::unix::fs::PermissionsExt;

struct Directory(std::path::PathBuf);
impl Drop for Directory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn directory() -> Directory {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let p = std::env::temp_dir().join(format!(
        "fxdk-converter-test-{}-{nonce}",
        std::process::id()
    ));
    std::fs::create_dir(&p).unwrap();
    Directory(p)
}

fn script(dir: &Directory, name: &str, source: &str) -> std::path::PathBuf {
    let p = dir.0.join(name);
    std::fs::write(&p, source).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
    p
}

#[test]
fn concurrent_conversions_have_private_files_and_publish_admitted_documents() {
    let dir = directory();
    let helper = script(&dir, "copy-converter", "#!/bin/sh\ncp \"$1\" \"$2\"\n");
    std::thread::scope(|scope| {
        let jobs = (0..8)
            .map(|i| {
                let helper = &helper;
                scope.spawn(move || {
                    let name = format!("source-{i}");
                    let doc: Document = serde_json::from_value(json!({
                        "schemaVersion": 4,
                        "id": "d",
                        "name": "source",
                        "pages": [{"id": "p", "name": name, "children": ["n"], "background": "#ffffff"}],
                        "nodes": {"n": {"id": "n", "kind": "rectangle", "name": name, "width": 10, "height": 10, "fills": [{"kind": "solid", "color": "#ff0000"}]}}
                    }))
                    .unwrap();
                    let report =
                        import_fig_via_converter_at(&export_sketch(&doc).unwrap(), helper).unwrap();
                    report.document.validate().unwrap();
                    assert_eq!(report.document.pages[0].name, name);
                    assert_eq!(report.document.nodes["n"].name, name);
                })
            })
            .collect::<Vec<_>>();
        for job in jobs {
            job.join().unwrap();
        }
    });
}

#[test]
fn failed_converter_retains_exit_and_stderr_without_requiring_an_output_file() {
    let dir = directory();
    let helper = script(
        &dir,
        "failed-converter",
        "#!/bin/sh\nprintf 'intentional converter failure' >&2\nexit 7\n",
    );
    let error = import_fig_via_converter_at(b"fig-kiwi", &helper)
        .err()
        .unwrap()
        .to_string();
    assert!(
        error.contains("7") && error.contains("intentional converter failure"),
        "{error}"
    );
}
