//! Multi-call binary role dispatch shared by the native executables.
//!
//! One physical binary can host several process roles so the OS shares its
//! code pages across the backend, prepare, and render children instead of
//! mapping three separate ~162 MiB images. The role is chosen by, in order:
//!
//! 1. an explicit `--role=<backend|prepare|render>` (or `--role <name>`) as the
//!    **first** argument — later positions are never inspected so a role flag
//!    can never be confused with a value belonging to another option;
//! 2. the executable's own file name (`design-render` / `design-prepare`), so a
//!    hard link or renamed copy of the multi-call binary keeps its legacy name;
//! 3. the caller's default role for that binary.
//!
//! A role the binary does not link is a structured startup error, never a
//! silent substitution (fail closed). Arguments stay `OsString` end-to-end so
//! non-UTF-8 app-owned paths survive dispatch; parsing is pure and bounded.

use std::ffi::{OsStr, OsString};

/// The process roles a multi-call native binary can host.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Backend,
    Prepare,
    Render,
}

impl Role {
    /// Parse a role name. Unknown names fail closed (`None`), never wildcard.
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "backend" => Some(Self::Backend),
            "prepare" => Some(Self::Prepare),
            "render" => Some(Self::Render),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Backend => "backend",
            Self::Prepare => "prepare",
            Self::Render => "render",
        }
    }
}

/// The outcome of resolving a role: the chosen role plus the remaining argv
/// (everything after the consumed role flag), ready for the role's own parser.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Dispatch {
    pub role: Role,
    pub rest: Vec<OsString>,
}

/// Resolve the role from the full argv (including argv[0]).
///
/// `default` is the role this binary takes when neither an explicit first-arg
/// role flag nor a recognized executable name selects one.
pub fn resolve<I>(argv: I, default: Role) -> Result<Dispatch, String>
where
    I: IntoIterator<Item = OsString>,
{
    let mut argv: Vec<OsString> = argv.into_iter().collect();
    if argv.is_empty() {
        return Err("Missing argv[0]".into());
    }
    let argv0 = argv.remove(0);
    let mut role = role_from_argv0(&argv0).unwrap_or(default);
    // Only the first argument may carry the role flag.
    if let Some(first) = argv.first() {
        if first.as_encoded_bytes().starts_with(b"--role=") {
            let value = first
                .to_str()
                .and_then(|s| s.strip_prefix("--role="))
                .ok_or_else(|| "Invalid non-UTF-8 role value".to_string())?;
            role = Role::parse(value).ok_or_else(|| format!("Unknown role {value}"))?;
            argv.remove(0);
        } else if first == OsStr::new("--role") {
            let raw = argv
                .get(1)
                .ok_or_else(|| "--role requires a value".to_string())?;
            let value = raw
                .to_str()
                .ok_or_else(|| "Invalid non-UTF-8 role value".to_string())?;
            role = Role::parse(value).ok_or_else(|| format!("Unknown role {value}"))?;
            argv.drain(0..2);
        }
    }
    Ok(Dispatch { role, rest: argv })
}

/// Convert dispatched arguments for a role whose parser is String-based.
/// Non-UTF-8 arguments fail closed with a structured error instead of being
/// lossily rewritten into a different path.
pub fn string_args(rest: Vec<OsString>) -> Result<Vec<String>, String> {
    rest.into_iter()
        .map(|arg| {
            arg.into_string()
                .map_err(|_| "Arguments must be valid UTF-8 for this role".to_string())
        })
        .collect()
}

/// Infer a role from the invoked executable's file name, if it is one of the
/// legacy single-role names. The backend's own name maps to no role here so the
/// caller's default applies.
fn role_from_argv0(argv0: &OsStr) -> Option<Role> {
    let name = argv0.to_string_lossy();
    let name = name.rsplit(['/', '\\']).next().unwrap_or(&name);
    let lower = name.to_ascii_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    match stem {
        "design-render" => Some(Role::Render),
        "design-prepare" => Some(Role::Prepare),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(items: &[&str]) -> Vec<OsString> {
        items.iter().map(OsString::from).collect()
    }

    #[test]
    fn explicit_first_arg_role_wins_and_is_consumed() {
        let d = resolve(argv(&["backend", "--role=render", "--serve"]), Role::Backend).unwrap();
        assert_eq!(d.role, Role::Render);
        assert_eq!(d.rest, argv(&["--serve"]));

        let d = resolve(argv(&["backend", "--role", "prepare", "--font", "f"]), Role::Backend).unwrap();
        assert_eq!(d.role, Role::Prepare);
        assert_eq!(d.rest, argv(&["--font", "f"]));
    }

    #[test]
    fn argv0_legacy_name_selects_role_without_a_flag() {
        let d = resolve(argv(&["/x/bin/design-render", "--serve"]), Role::Backend).unwrap();
        assert_eq!(d.role, Role::Render);
        let d = resolve(argv(&["C:\\y\\design-prepare.exe", "--font", "f"]), Role::Backend).unwrap();
        assert_eq!(d.role, Role::Prepare);
    }

    #[test]
    fn default_applies_when_nothing_selects_a_role() {
        let d = resolve(argv(&["futureox-design-desktop-backend", "--recovery-dir", "d"]), Role::Backend).unwrap();
        assert_eq!(d.role, Role::Backend);
        assert_eq!(d.rest, argv(&["--recovery-dir", "d"]));
    }

    #[test]
    fn unknown_or_malformed_role_fails_closed() {
        assert!(resolve(argv(&["b", "--role=gpu"]), Role::Backend).is_err());
        assert!(resolve(argv(&["b", "--role="]), Role::Backend).is_err());
        assert!(resolve(argv(&["b", "--role"]), Role::Backend).is_err());
        assert!(resolve(argv(&["b", "--role", ""]), Role::Backend).is_err());
    }

    #[test]
    fn role_flag_after_the_first_argument_is_left_for_the_role_parser() {
        // A later `--role=` is not consumed here; the role's own parser rejects
        // it as an unknown option rather than this layer silently re-dispatching.
        let d = resolve(argv(&["design-render", "--serve", "--role=backend"]), Role::Render).unwrap();
        assert_eq!(d.role, Role::Render);
        assert_eq!(d.rest, argv(&["--serve", "--role=backend"]));
    }

    #[test]
    #[cfg(unix)]
    fn non_utf8_arguments_survive_dispatch_and_fail_closed_for_string_roles() {
        use std::os::unix::ffi::OsStringExt;
        let raw = OsString::from_vec(vec![b'-', b'-', 0xff]);
        let d = resolve(vec![OsString::from("backend"), raw.clone()], Role::Backend).unwrap();
        assert_eq!(d.role, Role::Backend);
        assert_eq!(d.rest, vec![raw.clone()]);
        assert!(string_args(vec![raw]).is_err());
        assert_eq!(string_args(argv(&["--font", "f"])).unwrap(), vec!["--font", "f"]);
    }

    #[test]
    fn issue_8016_windows_uppercase_exe_and_mixed_case_argv0_dispatch() {
        for (exe, expected) in [
            (r"C:\Program Files\Futureox\DESIGN-RENDER.EXE", Role::Render),
            (r"C:\Program Files\Futureox\design-prepare.EXE", Role::Prepare),
            (r"D:\Tools\Design-Render.Exe", Role::Render),
            ("DESIGN-PREPARE", Role::Prepare),
        ] {
            let d = resolve(argv(&[exe, "--serve"]), Role::Backend).unwrap();
            assert_eq!(d.role, expected, "argv0={exe}");
            assert_eq!(d.rest, argv(&["--serve"]));
        }
    }

    #[test]
    #[cfg(unix)]
    fn issue_8016_non_utf8_role_flag_fails_closed() {
        use std::os::unix::ffi::OsStringExt;
        let bad_inline = OsString::from_vec(b"--role=\xff".to_vec());
        assert!(resolve(vec![OsString::from("backend"), bad_inline], Role::Backend).is_err());
        let bad_separate = OsString::from_vec(vec![0xff]);
        assert!(
            resolve(
                vec![
                    OsString::from("backend"),
                    OsString::from("--role"),
                    bad_separate,
                ],
                Role::Backend,
            )
            .is_err()
        );
    }
}
