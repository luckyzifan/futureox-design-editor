#[test]
fn sliding_box_shader_parses() {
    let source = include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl");
    naga::front::wgsl::parse_str(source).expect("slide-blur.wgsl");
}
