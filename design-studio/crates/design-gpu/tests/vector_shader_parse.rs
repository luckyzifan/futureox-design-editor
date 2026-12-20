//! Native WGSL modules must parse, validate, and keep heavy private scratch
//! arrays (`cvWords[35]`, `words[44]` / `divisor[44]`) physically isolated from
//! ordinary compositor and sampled solid-batch modules.

fn validate(label: &str, source: &str) -> naga::Module {
    let module = naga::front::wgsl::parse_str(source)
        .unwrap_or_else(|error| panic!("{label} failed to parse: {error:?}"));
    naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&module)
    .unwrap_or_else(|error| panic!("{label} failed to validate: {error:?}"));
    module
}

#[test]
fn float_and_byte_vector_shaders_parse() {
    let float_module = validate(
        "float vector shader",
        futureox_design_kernel::gpu::VECTOR_SHADER,
    );
    let byte_module = validate(
        "byte vector shader",
        futureox_design_kernel::gpu::BYTE_VECTOR_SHADER,
    );
    let solid_module = validate(
        "instanced solid-batch shader",
        futureox_design_kernel::gpu::SOLID_BATCH_SHADER,
    );
    let area = futureox_design_kernel::gpu::area_shader();
    let area_module = validate("analytic area shader", &area);
    let filter = futureox_design_kernel::gpu::exact_filter_shader();
    let filter_module = validate("exact rational filter shader", &filter);

    for (label, source) in [
        (
            "float vector shader",
            futureox_design_kernel::gpu::VECTOR_SHADER,
        ),
        (
            "byte vector shader",
            futureox_design_kernel::gpu::BYTE_VECTOR_SHADER,
        ),
    ] {
        for forbidden in [
            "cvWords",
            "cvWidth",
            "areaCoverage",
            "rfChannel",
            "solidData",
            "solidFragment",
        ] {
            assert!(
                !source.contains(forbidden),
                "{label} still retains unisolated symbol `{forbidden}`"
            );
        }
    }
    for forbidden in [
        "cvWords",
        "cvWidth",
        "areaCoverage",
        "rfChannel",
        "bsCompact",
        "bsBilinear",
    ] {
        assert!(
            !futureox_design_kernel::gpu::SOLID_BATCH_SHADER.contains(forbidden),
            "solid-batch shader still retains unisolated symbol `{forbidden}`"
        );
    }
    // Byte compositor, float compositor, area, and exact filter modules allocate zero
    // module-scope var<private> scratch arrays; solid-batch keeps only its constant descriptor.
    assert!(
        byte_module
            .global_variables
            .iter()
            .all(|(_, var)| var.space != naga::AddressSpace::Private),
        "byte vector shader unexpectedly declares module-scope var<private>"
    );
    let solid_private: Vec<&str> = solid_module
        .global_variables
        .iter()
        .filter(|(_, var)| var.space == naga::AddressSpace::Private)
        .filter_map(|(_, var)| var.name.as_deref())
        .collect();
    assert_eq!(solid_private, vec!["solidAreaProgram"]);
    let float_private: Vec<&str> = float_module
        .global_variables
        .iter()
        .filter(|(_, var)| var.space == naga::AddressSpace::Private)
        .filter_map(|(_, var)| var.name.as_deref())
        .collect();
    assert!(
        float_private.is_empty(),
        "float vector shader unexpectedly declares module-scope var<private>: {float_private:?}"
    );
    let area_private: Vec<&str> = area_module
        .global_variables
        .iter()
        .filter(|(_, var)| var.space == naga::AddressSpace::Private)
        .filter_map(|(_, var)| var.name.as_deref())
        .collect();
    assert!(
        area_private.is_empty(),
        "analytic area shader unexpectedly declares module-scope var<private>: {area_private:?}"
    );
    let filter_private: Vec<&str> = filter_module
        .global_variables
        .iter()
        .filter(|(_, var)| var.space == naga::AddressSpace::Private)
        .filter_map(|(_, var)| var.name.as_deref())
        .collect();
    assert!(
        filter_private.is_empty(),
        "exact rational filter shader unexpectedly declares module-scope var<private>: {filter_private:?}"
    );
}

#[test]
fn coverage64_and_prefix_shaders_keep_register_only_arithmetic_and_reuse_pairs() {
    let coverage64_wgsl = include_str!("../../design-gpu-packet/shaders/coverage64.wgsl");
    let coverage64_glsl =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/coverage64.glsl");
    let prefix128 =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/prefix-int128.wgsl");
    let prefix256 =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/prefix-int256.wgsl");
    let certified_prefix =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/certified-prefix.wgsl");

    assert!(
        !coverage64_wgsl.contains("array<u32,4>"),
        "coverage64.wgsl cvProduct must stay register-only without local array<u32,4>"
    );
    assert!(
        !coverage64_wgsl.contains("for(var i:u32=0u;i<4u"),
        "coverage64.wgsl must avoid dynamic vec4 indexing loops"
    );
    assert!(
        !coverage64_glsl.contains("uint words[4]"),
        "generated coverage64.glsl must match register-only cvProduct"
    );
    assert!(
        !prefix128.contains("for(var i=0u;i<4u"),
        "prefix-int128.wgsl must use straight-line register component ops"
    );
    assert!(
        !certified_prefix.contains("prefixValueAt(base,x)"),
        "certified-prefix.wgsl must reuse afterCenter.sum - middle.sum"
    );
    assert!(
        !prefix256.contains("prefixValueAt(base,x)"),
        "prefix-int256.wgsl must reuse afterCenter.sum - middle.sum"
    );
}
