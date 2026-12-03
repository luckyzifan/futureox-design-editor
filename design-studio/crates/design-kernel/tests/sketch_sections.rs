use futureox_design_kernel::interop::{export_sketch, import_sketch_report, read_zip_public};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

const STATE: &str = "F9FD9D13-D3EE-48AA-B6B1-1BE8A0F04ECF";
const OFF: &str = "F7261BBA-E7BB-4140-B690-AF3EEDE0BF0D";
const ON: &str = "846DB725-A80F-4F08-99B5-BD37B9273BC9";
const HOVER: &str = "5A543883-32C9-494B-9A55-22B88252BB72";
const SIZE: &str = "285FE8D6-A308-4B81-8BF8-950D1FE27DB4";
const SMALL: &str = "C8B04571-7A1B-4124-BD1E-51A383B5D3B1";
const LARGE: &str = "C749F6D2-E4B5-4DF5-96C1-F99946319A28";

// Reduced from Sketch 2026.4.1 (238420) export of a detached Group.Section
// containing a Group.VariantSet with two SymbolMasters. Order and unused
// values belong to the set. A master refers to IDs, never to name prefixes.
fn section() -> Value {
    let value = |id, name| json!({"_class":"variantPropertyValue","do_objectID":id,"name":name});
    let properties = json!([
        {"_class":"variantProperty","do_objectID":STATE,"name":"State",
            "values":[value(OFF,"Off"),value(ON,"On"),value(HOVER,"Hover")]},
        {"_class":"variantProperty","do_objectID":SIZE,"name":"Size",
            "values":[value(SMALL,"Small"),value(LARGE,"Large")]}
    ]);
    let master = |id, symbol_id, name, x, state| {
        json!({
            "_class":"symbolMaster", "do_objectID":id, "name":name, "symbolID":symbol_id,
            "frame":{"x":x,"y":0,"width":50,"height":32}, "variantSpecs":{STATE:state,SIZE:SMALL}, "layers":[]
        })
    };
    json!({
        "_class":"group", "do_objectID":"outer", "name":"Outer", "groupBehavior":4,
        "groupLayout":{"_class":"MSImmutableSectionGroupLayout"},
        "frame":{"x":5,"y":9,"width":300,"height":150},
        "layers":[
            {"_class":"group", "do_objectID":"buttons", "name":"Buttons", "groupBehavior":3,
                "groupLayout":{"_class":"MSImmutableSectionGroupLayout"},
                "frame":{"x":0,"y":0,"width":125,"height":32}, "variantProperties":properties,
                "layers":[master("a","5A044D5A-9AB7-4EFB-AE24-B0ACCDDD7F93","Off/Small",0,OFF),
                          master("b","5C616847-3ECA-4565-9F87-E534C98815E4","On/Small",75,ON)]},
            {"_class":"group", "do_objectID":"art", "name":"Frame", "groupBehavior":1,
                "frame":{"x":0,"y":50,"width":125,"height":32},"layers":[
                    {"_class":"rectangle","do_objectID":"leaf","name":"Pinned",
                     "frame":{"x":16,"y":8,"width":20,"height":16},
                     "horizontalPins":4,"verticalPins":1,"horizontalSizing":0,"verticalSizing":0}
            ]},
            {"_class":"symbolInstance", "do_objectID":"use", "name":"Use", "symbolID":"5C616847-3ECA-4565-9F87-E534C98815E4",
                "frame":{"x":150,"y":0,"width":50,"height":32}}
        ]
    })
}

fn archive(section: &Value) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, part) in [
        (
            "meta.json",
            json!({"version":197,"app":"com.bohemiancoding.sketch3","appVersion":"2026.4.1"}),
        ),
        ("document.json", json!({"pages":[{"_ref":"pages/p"}]})),
        (
            "pages/p.json",
            json!({"_class":"page","do_objectID":"p","layers":[section]}),
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&part).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn native(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    assert_eq!(meta["version"], 197);
    let (_, bytes) = files
        .iter()
        .find(|(path, _)| path.starts_with("pages/"))
        .unwrap();
    let page: Value = serde_json::from_slice(bytes).unwrap();
    let index = &meta["pagesAndArtboards"][page["do_objectID"].as_str().unwrap()]["artboards"];
    assert_eq!(index.as_object().unwrap().len(), 3);
    page["layers"][0].clone()
}

#[test]
fn ghent_sections_and_variant_ids_survive_edit_and_reopen() {
    let source = section();
    let mut doc = import_sketch_report(&archive(&source)).unwrap().document;
    assert_eq!(doc.nodes["outer"].kind, "section");
    assert!(!doc.nodes["outer"].clip && !doc.nodes["outer"].component_set);
    assert_eq!(doc.nodes["buttons"].kind, "section");
    assert!(doc.nodes["buttons"].component_set);
    assert_eq!(
        doc.nodes["a"].component.as_ref().unwrap().variants["State"],
        "Off"
    );
    assert_eq!(
        doc.nodes["use"].instance.as_ref().unwrap().component_id,
        "b"
    );
    let variants = &mut doc
        .nodes
        .get_mut("b")
        .unwrap()
        .component
        .as_mut()
        .unwrap()
        .variants;
    variants.insert("State".into(), "Hover".into());
    variants.insert("Size".into(), "Extra Large".into());
    doc.validate().unwrap();
    let bytes = export_sketch(&doc).unwrap();
    let written = native(&bytes);
    let set = &written["layers"][0];
    assert_eq!(written["groupBehavior"], 4);
    assert_eq!(set["groupBehavior"], 3);
    assert_eq!(
        set["groupLayout"]["_class"],
        "MSImmutableSectionGroupLayout"
    );
    assert_eq!(
        set["variantProperties"][0],
        source["layers"][0]["variantProperties"][0]
    );
    assert_eq!(
        set["variantProperties"][1]["values"][1]["do_objectID"],
        LARGE
    );
    assert_eq!(set["layers"][0]["variantSpecs"][STATE], OFF);
    assert_eq!(set["layers"][1]["variantSpecs"][STATE], HOVER);
    let added = &set["variantProperties"][1]["values"][2];
    assert_eq!(added["name"], "Extra Large");
    assert_eq!(set["layers"][1]["variantSpecs"][SIZE], added["do_objectID"]);
    let mut native_edit = written.clone();
    native_edit["layers"][0]["layers"][1]["variantSpecs"][SIZE] = json!(LARGE);
    let reopened = import_sketch_report(&archive(&native_edit))
        .unwrap()
        .document;
    // An edit in Sketch supersedes a stale private component payload.
    assert_eq!(
        reopened.nodes["b"].component.as_ref().unwrap().variants["Size"],
        "Large"
    );
    assert_eq!(
        reopened.nodes["use"]
            .instance
            .as_ref()
            .unwrap()
            .component_id,
        "b"
    );
}

#[test]
fn partial_variant_specs_preserve_native_ids_without_inventing_combinations() {
    let mut source = section();
    source["layers"][0]["layers"][0]["variantSpecs"]
        .as_object_mut()
        .unwrap()
        .remove(SIZE);
    let report = import_sketch_report(&archive(&source)).unwrap();
    assert!(!report.document.nodes["buttons"].component_set);
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("cannot be switched"))
    );
    let result = native(&export_sketch(&report.document).unwrap());
    let set = &result["layers"][0];
    assert_eq!(set["groupBehavior"], 3);
    assert_eq!(
        set["variantProperties"],
        source["layers"][0]["variantProperties"]
    );
    assert_eq!(set["layers"][0]["variantSpecs"], json!({STATE:OFF}));
}

#[test]
fn removing_a_live_axis_does_not_reinstate_it_on_export() {
    let mut doc = import_sketch_report(&archive(&section())).unwrap().document;
    for id in ["a", "b"] {
        doc.nodes
            .get_mut(id)
            .unwrap()
            .component
            .as_mut()
            .unwrap()
            .variants
            .remove("Size");
    }
    doc.validate().unwrap();
    let result = native(&export_sketch(&doc).unwrap());
    let set = &result["layers"][0];
    assert_eq!(set["variantProperties"].as_array().unwrap().len(), 1);
    assert_eq!(set["layers"][1]["variantSpecs"], json!({STATE:ON}));
}

#[test]
#[ignore = "Run under scripts/run-test.mjs with SKETCHTOOL set to Sketch 2026.4.1"]
fn ghent_native_reader_recognizes_the_exported_set_and_adjacent_frame() {
    use std::{env, fs, path::PathBuf, process::Command};
    let tool = env::var_os("SKETCHTOOL").unwrap();
    let version = Command::new(&tool).arg("--version").output().unwrap();
    assert!(version.status.success());
    assert!(String::from_utf8_lossy(&version.stdout).contains("2026.4.1 (238420)"));
    let path = PathBuf::from(env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap()).join("section.sketch");
    let mut doc = import_sketch_report(&archive(&section())).unwrap().document;
    doc.nodes
        .get_mut("a")
        .unwrap()
        .component
        .as_mut()
        .unwrap()
        .variants
        .insert("State".into(), "Hover".into());
    fs::write(&path, export_sketch(&doc).unwrap()).unwrap();
    assert!(
        Command::new(&tool)
            .arg("migrate")
            .arg(&path)
            .status()
            .unwrap()
            .success()
    );
    let saved = fs::read(&path).unwrap();
    let files = read_zip_public(&saved).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    assert_eq!(meta["app"], "com.bohemiancoding.sketchtool");
    let root = native(&saved);
    assert_eq!(root["groupBehavior"], 4);
    let set = &root["layers"][0];
    assert_eq!(set["groupBehavior"], 3);
    assert_eq!(set["layers"][0]["variantSpecs"][STATE], HOVER);
    assert_eq!(set["layers"][1]["symbolID"], root["layers"][2]["symbolID"]);
    assert_eq!(root["layers"][1]["groupBehavior"], 1);
    assert_eq!(root["layers"][1]["layers"][0]["horizontalPins"], 4);
    let imported = import_sketch_report(&saved).unwrap().document;
    assert!(imported.nodes["buttons"].component_set);
    assert_eq!(
        imported.nodes["a"].component.as_ref().unwrap().variants["State"],
        "Hover"
    );
}

fn nested_section() -> Value {
    let mut root = section();
    let second = root["layers"][0]["layers"][1].take();
    root["layers"][0]["layers"][1] = json!({
        "_class": "group", "groupBehavior": 4, "do_objectID":"nested", "name":"More",
        "groupLayout":{"_class":"MSImmutableSectionGroupLayout"},
        "frame":{"x":0,"y":0,"width":125,"height":32},"layers":[second]
    });
    root
}

#[test]
fn nested_sections_share_the_parent_catalog_and_uniqueness_check() {
    let mut doc = import_sketch_report(&archive(&nested_section()))
        .unwrap()
        .document;
    assert!(doc.nodes["buttons"].component_set);
    assert_eq!(doc.nodes["nested"].kind, "section");
    assert_eq!(
        doc.nodes["b"].component.as_ref().unwrap().variants["State"],
        "On"
    );
    let exported = native(&export_sketch(&doc).unwrap());
    let nested = &exported["layers"][0]["layers"][1];
    assert_eq!(nested["groupBehavior"], 4);
    assert_eq!(nested["layers"][0]["variantSpecs"][STATE], ON);
    doc.nodes
        .get_mut("b")
        .unwrap()
        .component
        .as_mut()
        .unwrap()
        .variants
        .insert("State".into(), "Off".into());
    assert!(doc.validate().unwrap_err().contains("unique"));
}

// Sketch 2026.4.1 stores external variants outside both page.layers and
// foreignSymbols. The original set is an update baseline, not a second
// definition that may participate in identity resolution.
#[test]
fn foreign_variant_sets_are_resolved_once_and_preserve_the_native_library_record() {
    let mut outer=section();
    let set=outer["layers"].as_array_mut().unwrap().remove(0);
    let mut foreign=json!({"_class":"MSImmutableForeignVariantSet",
        "do_objectID":"15799DFC-26B1-446F-A114-7CD34D602E15",
        "libraryID":"5B5A5B40-BCA3-41EC-9458-EFECC8C1724B","sourceLibraryName":"Controls",
        "originalVariantSet":set,"variantSet":set,"remoteToLocalIDMap":{},"custom":42});
    let package=|entry:&Value| {
        let mut files=read_zip_public(&archive(&outer)).unwrap();
        let mut doc:Value=serde_json::from_slice(&files["document.json"]).unwrap();
        doc["foreignVariantSets"]=json!([entry]);
        files.insert("document.json".into(),serde_json::to_vec(&doc).unwrap());
        let mut zip=zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name,bytes) in files {
            zip.start_file(name,zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(&bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    };
    let imported=import_sketch_report(&package(&foreign)).unwrap().document;
    assert!(imported.nodes["buttons"].component_set);
    assert_eq!(imported.nodes["use"].instance.as_ref().unwrap().component_id,"b");
    let bytes=export_sketch(&imported).unwrap();
    let files=read_zip_public(&bytes).unwrap();
    let doc:Value=serde_json::from_slice(&files["document.json"]).unwrap();
    assert_eq!(doc["pages"].as_array().unwrap().len(),1);
    assert!(doc.get("sketchAuxiliaryPages").is_none());
    let item=&doc["foreignVariantSets"][0];
    assert_eq!(item["libraryID"],foreign["libraryID"]);
    assert_eq!(item["custom"],42);
    assert_eq!(item["originalVariantSet"],set);
    assert_eq!(item["variantSet"]["groupBehavior"],3);
    assert_eq!(item["variantSet"]["layers"][1]["variantSpecs"][STATE],ON);
    assert!(doc["foreignSymbols"].is_null() || doc["foreignSymbols"].as_array().unwrap().is_empty());
    let again=import_sketch_report(&bytes).unwrap().document;
    assert_eq!(again.nodes["use"].instance.as_ref().unwrap().component_id,"b");
    let mut ordered=imported.clone();
    let mut user=ordered.pages[1].clone();
    user.id="user-page".into();
    user.children.clear();
    ordered.pages.swap(0,1);
    ordered.pages.insert(0,user);
    let active=ordered.pages[2].id.clone();
    ordered.design_system.as_mut().unwrap().sketch_containers.insert("sketchCurrentPageId".into(),json!(active));
    let inspect=|d:&futureox_design_kernel::scene::Document|{
        let files=read_zip_public(&export_sketch(d).unwrap()).unwrap();
        let meta:Value=serde_json::from_slice(&files["document.json"]).unwrap();
        let pages:Vec<Value>=meta["pages"].as_array().unwrap().iter().map(|p|
            serde_json::from_slice(&files[&format!("{}.json",p["_ref"].as_str().unwrap())]).unwrap()).collect();
        (meta,pages)
    };
    let (meta,pages)=inspect(&ordered);
    assert_eq!(pages.len(),2);
    assert_eq!(pages[0]["name"],"Library Symbols");
    assert_eq!(pages[0]["userInfo"]["com.futureox.design-kernel"]["originalId"],"user-page");
    assert_eq!(pages[1]["userInfo"]["com.futureox.design-kernel"]["originalId"],active);
    assert_eq!(meta["currentPageIndex"],1);
    ordered.pages[1].background="#123456".into();
    let (meta,pages)=inspect(&ordered);
    assert_eq!(pages.len(),3,"an edited auxiliary page must be retained");
    assert_eq!(meta["currentPageIndex"],2);
    foreign.as_object_mut().unwrap().remove("variantSet");
    assert!(import_sketch_report(&package(&foreign)).is_err(),"original-only snapshots must not supply instances");
}
