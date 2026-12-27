//! Content-free panic classification and hook for native desktop executables.
//!
//! Emits a single bounded ASCII token line to stderr (`FUTUREOX_NATIVE_PANIC
//! role=<role> code=<category>`) without ever printing raw panic messages,
//! document/node identifiers, source file paths, or payloads.
#![forbid(unsafe_code)]

use std::any::Any;
use std::io::Write;
use std::panic::PanicHookInfo;

pub const NATIVE_PANIC_PREFIX: &str = "FUTUREOX_NATIVE_PANIC";

fn classify_text(text: &str) -> &'static str {
    let lower = text.to_ascii_lowercase();
    if lower.contains("out of bounds") || lower.contains("slice index") || lower.contains("index len") {
        "bounds"
    } else if lower.contains("capacity overflow")
        || lower.contains("memory allocation")
        || lower.contains("out of memory")
    {
        "oom"
    } else if lower.contains("stack") || lower.contains("recursion") {
        "stack"
    } else if lower.contains("overflow")
        || lower.contains("underflow")
        || lower.contains("divide by zero")
        || lower.contains("zero divisor")
    {
        "arithmetic"
    } else if lower.contains("poison") {
        "lock_poison"
    } else if lower.contains("already borrowed") || lower.contains("already mutably borrowed") {
        "borrow"
    } else if lower.contains("unreachable") {
        "unreachable"
    } else if lower.contains("unwrap") || lower.contains("expect") {
        "unwrap"
    } else {
        "panic"
    }
}

/// Classify a panic payload into a fixed, content-free ASCII category token.
/// Never echoes or retains any substring of the payload.
pub fn classify_payload(payload: &(dyn Any + Send)) -> &'static str {
    if let Some(text) = payload.downcast_ref::<&str>() {
        return classify_text(text);
    }
    if let Some(text) = payload.downcast_ref::<String>() {
        return classify_text(text);
    }
    "panic"
}

fn sanitize_role(role: &str) -> &str {
    if !role.is_empty()
        && role.len() <= 32
        && role
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        role
    } else {
        "native"
    }
}

/// Format a strictly content-free diagnostic line for a native panic.
pub fn format_panic_line(role: &str, category: &'static str) -> String {
    let safe_role = sanitize_role(role);
    format!("{NATIVE_PANIC_PREFIX} role={safe_role} code={category}")
}

fn write_line(line: &str) {
    let mut stderr = std::io::stderr().lock();
    let _ = writeln!(stderr, "{line}");
}

/// Emit a content-free structured diagnostic line for a panic caught via `catch_unwind`.
pub fn report_caught_panic(role: &'static str, payload: &(dyn Any + Send)) {
    let category = classify_payload(payload);
    write_line(&format_panic_line(role, category));
}

/// Install a process-wide content-free panic hook for the given native executable role.
pub fn install(role: &'static str) {
    std::panic::set_hook(Box::new(move |info: &PanicHookInfo<'_>| {
        let category = classify_payload(info.payload());
        write_line(&format_panic_line(role, category));
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_known_panic_categories_without_leaking_payloads() {
        let secret = "index out of bounds: /Users/alice/secret.fd node-999 token=xyz".to_string();
        let cat = classify_payload(&secret);
        assert_eq!(cat, "bounds");
        let line = format_panic_line("desktop-backend", cat);
        assert_eq!(line, "FUTUREOX_NATIVE_PANIC role=desktop-backend code=bounds");
        assert!(!line.contains("alice"));
        assert!(!line.contains("secret"));
        assert!(!line.contains("node-999"));

        assert_eq!(classify_payload(&"attempt to add with overflow"), "arithmetic");
        assert_eq!(classify_payload(&"attempt to divide by zero"), "arithmetic");
        assert_eq!(
            classify_payload(&"attempt to calculate the remainder with a zero divisor"),
            "arithmetic"
        );
        assert_eq!(classify_payload(&"stack overflow"), "stack");
        assert_eq!(
            classify_payload(&"thread 'worker' has overflowed its stack"),
            "stack"
        );
        assert_eq!(classify_payload(&"capacity overflow"), "oom");
        assert_eq!(classify_payload(&"called `Option::unwrap()` on a `None` value"), "unwrap");
        assert_eq!(classify_payload(&"entered unreachable code"), "unreachable");
        assert_eq!(classify_payload(&"mutex poisoned"), "lock_poison");
        assert_eq!(classify_payload(&"already mutably borrowed"), "borrow");
        assert_eq!(classify_payload(&"custom secret error /tmp/private"), "panic");
        assert_eq!(classify_payload(&42usize), "panic");
    }

    #[test]
    fn sanitizes_invalid_role_tokens() {
        assert_eq!(
            format_panic_line("../evil/path with spaces", "panic"),
            "FUTUREOX_NATIVE_PANIC role=native code=panic"
        );
        assert_eq!(
            format_panic_line("navigation-image", "unwrap"),
            "FUTUREOX_NATIVE_PANIC role=navigation-image code=unwrap"
        );
    }
}
