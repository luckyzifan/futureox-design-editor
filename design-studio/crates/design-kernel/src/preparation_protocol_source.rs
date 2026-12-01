pub(super) fn protocol_json(source: &str) -> String {
    let source = source.replace("\r\n", "\n");
    let header = "export const preparationProtocol = ";
    let footer = "\n} as const\n";
    assert!(source.starts_with(header), "preparation protocol header");
    let end = source.find(footer).expect("preparation protocol footer");
    source[header.len()..end + 2].to_string()
}
