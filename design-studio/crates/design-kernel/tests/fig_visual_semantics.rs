use futureox_design_kernel::{fig,math::Point};
use futureox_design_kernel::fig_geometry;
use serde_json::{json,Value};
use std::collections::BTreeMap;
fn import(layer:Value,blobs:Vec<Vec<u8>>)->futureox_design_kernel::scene::Document{
 import_layers(layer,blobs,vec![])
}
fn import_layers(layer:Value,blobs:Vec<Vec<u8>>,extra:Vec<Value>)->futureox_design_kernel::scene::Document{
 let mut node=json!({"guid":{"sessionID":1,"localID":3},"type":"RECTANGLE","size":{"x":548,"y":409},
  "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
  "fillPaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0,"a":1}}]});
 node.as_object_mut().unwrap().extend(layer.as_object().unwrap().clone());
 let mut input=json!({"nodeChanges":[{"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT"},
  {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},node]});
 input["nodeChanges"].as_array_mut().unwrap().extend(extra);
 let doc=fig::document_from_canvas(&input,BTreeMap::new(),blobs).unwrap();doc.validate().unwrap();doc
}
#[test]fn masks_only_affect_following_siblings_and_multiple_masks_nest(){
 let layer=|id:u32,position:&str,x:f64,w:f64,color:[f64;3],mask:bool|json!({"guid":{"sessionID":1,"localID":id},"type":"RECTANGLE",
  "parentIndex":{"guid":{"sessionID":1,"localID":3},"position":position},"size":{"x":w,"y":24},
  "transform":{"m00":1,"m01":0,"m02":x,"m10":0,"m11":1,"m12":0},"mask":mask,
  "fillPaints":[{"type":"SOLID","color":{"r":color[0],"g":color[1],"b":color[2],"a":1}}]});
 for nested in [false,true]{
  let mut extra=vec![layer(4,"!",0.,40.,[1.,0.,0.],false),layer(5,"\"",0.,20.,[1.,1.,1.],true)];
  if nested{extra.extend([layer(6,"#",0.,40.,[0.,1.,0.],false),layer(7,"$",10.,20.,[1.,1.,1.],true),layer(8,"%",0.,40.,[0.,0.,1.],false)]);}
  let doc=import_layers(json!({"type":"FRAME","resizeToFit":true,"size":{"x":40,"y":24},"fillPaints":[]}),vec![],extra);
  let original=&doc.nodes["fig-1-4"];assert_eq!(original.transform.0,[1.,0.,0.,1.,0.,0.]);assert_eq!(original.width,40.);
  let mut engine=futureox_design_kernel::Engine::new();engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
  let options=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":40,"height":24,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
  let bytes=engine.render(&options).unwrap();let pixel=|x:usize|&bytes[(12*40+x)*4..(12*40+x)*4+4];
  assert_eq!(pixel(35),[255,0,0,255]);
  assert_eq!(pixel(5),if nested{[0,255,0,255]}else{[255,0,0,255]});
  assert_eq!(pixel(15),if nested{[0,0,255,255]}else{[255,0,0,255]});
 }
}
#[test]fn linear_gradient_uses_inverse_native_coordinates(){
 let doc=import(json!({"fillPaints":[{"type":"GRADIENT_LINEAR","transform":{"m00":0,"m01":1,"m02":0,"m10":-1,"m11":0,"m12":1},
  "stops":[{"position":0,"color":{"r":1,"g":0,"b":0,"a":1}},{"position":1,"color":{"r":1,"g":0,"b":0,"a":0}}]}]}),vec![]);
 let forward=doc.nodes["fig-1-3"].fills[0].transform.unwrap();
 assert_eq!(forward.point(Point::new(0.,0.5)),Point::new(0.5,0.));
 assert_eq!(forward.point(Point::new(1.,0.5)),Point::new(0.5,1.));
}
#[test]
fn automatic_text_sizes_preserve_the_source_box_until_the_content_changes() {
    use futureox_design_kernel::{font::Fonts, layout::{self, SizeMode}};
    let mut fonts = Fonts::new();
    fonts.load(&std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"), "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    )).unwrap()).unwrap();
    for (mode, width, height) in [
        ("WIDTH_AND_HEIGHT", SizeMode::Hug, SizeMode::Hug),
        ("HEIGHT", SizeMode::Fixed, SizeMode::Hug),
        ("NONE", SizeMode::Fixed, SizeMode::Fixed),
    ] {
        let mut doc = import(json!({
            "type":"TEXT", "textAutoResize":mode, "textData":{"characters":"Completed Tasks"},
            "size":{"x":123, "y":20}, "fontSize":14
        }), vec![]);
        let id = "fig-1-3";
        let node = &doc.nodes[id];
        let sizing = node.sizing_value();
        assert_eq!((sizing.width, sizing.height), (width, height));
        assert_eq!(node.text_style.as_ref().unwrap().wrap, width != SizeMode::Hug);
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!((doc.nodes[id].width, doc.nodes[id].height), (123., 20.));
        doc.nodes.get_mut(id).unwrap().text = "This edited text has several words that are wider than the source box".into();
        layout::resolve(&mut doc, &fonts).unwrap();
        let node = &doc.nodes[id];
        if width == SizeMode::Hug { assert!(node.width > 123.); } else { assert_eq!(node.width, 123.); }
        if height == SizeMode::Hug && width == SizeMode::Fixed { assert!(node.height > 20.); }
    }
}
#[test]fn actual_card_corners_execute_in_the_native_importer(){
 let fixtures=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../testing/fixtures/design");
 let card_path=fixtures.join("fig-card-corners.bin");
 let posting_path=fixtures.join("fig-posting-corners.bin");
 if !card_path.is_file() || !posting_path.is_file() { eprintln!("fig corner fixtures not in this checkout; NOT_RUN"); return; }
 let card=std::fs::read(&card_path).unwrap();
 let doc=import(json!({"type":"VECTOR","cornerRadius":6,"vectorData":{"normalizedSize":{"x":548,"y":409},"vectorNetworkBlob":0}}),vec![card]);
 let node=&doc.nodes["fig-1-3"];assert_eq!(node.kind,"vector");assert!(node.network.is_none());assert!(node.vector_geometry.is_some());
 assert!(node.paths().unwrap().0.commands.len()>5);
}
#[test]fn actual_per_vertex_rounding_preserves_source_and_refuses_unknown_styles(){
 let fixtures=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../testing/fixtures/design");
 let card_path=fixtures.join("fig-card-corners.bin");
 let posting_path=fixtures.join("fig-posting-corners.bin");
 if !card_path.is_file() || !posting_path.is_file() { eprintln!("fig corner fixtures not in this checkout; NOT_RUN"); return; }
 let posting=std::fs::read(&posting_path).unwrap();
 let original=posting.to_vec();let styles=json!([{"styleID":1,"cornerRadius":6},{"styleID":2,"cornerRadius":6},{"styleID":3,"cornerRadius":6},{"styleID":5,"cornerRadius":6}]);
 let mut decoded=fig_geometry::decode_network(&original,1.,1.).unwrap();
 assert!(fig_geometry::round_network(&mut decoded,0.,0.,&styles).unwrap());
 assert!(decoded.vector_geometry.is_some());assert_eq!(original,posting);
 for (unknown,reason) in [(json!([{"styleID":1,"cornerRadius":6,"fillPaints":[]}]),"paint-style"),(json!([]),"missing-style")]{
  let mut decoded=fig_geometry::decode_network(&posting,1.,1.).unwrap();
  let before=serde_json::to_vec(&decoded).unwrap();assert!(!fig_geometry::round_network(&mut decoded,0.,0.,&unknown).unwrap());
  // Check the diagnostic separately, then retain the exact source-byte guard.
  assert_eq!(decoded.corner_skip.take().as_deref(),Some(reason));
  assert_eq!(before,serde_json::to_vec(&decoded).unwrap());
 }
}
