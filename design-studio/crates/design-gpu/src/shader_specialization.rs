//! Specialize the shared compositor before the driver sees its control flow.
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{Arena, Block, Constant, Expression, Handle, Literal, Module, Statement};

const MODE_OVERRIDE: &str = "override COMPOSITOR_MODE:i32=-1;";
const MODE_EXPRESSION: &str = "let mode=select(i32(u(4).x),COMPOSITOR_MODE,COMPOSITOR_MODE>=0);";

pub(crate) fn vector_shader(source: &str, mode: usize, fragment: &str) -> Result<String, String> {
    let module = vector_module(source, mode, fragment)?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map_err(|error| format!("Invalid specialized native compositor: {error}"))?;
    naga::back::wgsl::write_string(
        &module,
        &info,
        naga::back::wgsl::WriterFlags::EXPLICIT_TYPES,
    )
    .map_err(|error| format!("Could not emit specialized native compositor: {error}"))
}

fn vector_module(source: &str, mode: usize, fragment: &str) -> Result<Module, String> {
    if source.matches(MODE_OVERRIDE).count() != 1 || source.matches(MODE_EXPRESSION).count() != 1 {
        return Err("Unrecognized native compositor shader".into());
    }
    let source = source
        .replacen(
            MODE_OVERRIDE,
            &format!("const COMPOSITOR_MODE:i32={mode};"),
            1,
        )
        .replacen(MODE_EXPRESSION, "const mode=COMPOSITOR_MODE;", 1);
    let mut module = naga::front::wgsl::parse_str(&source)
        .map_err(|error| format!("Could not specialize native compositor: {error}"))?;
    module
        .entry_points
        .retain(|entry| entry.name == "quad" || entry.name == fragment);
    if module.entry_points.len() != 2 {
        return Err("Missing specialized native compositor entries".into());
    }
    let (_, function) = module
        .functions
        .iter_mut()
        .find(|(_, function)| function.name.as_deref() == Some("shade"))
        .ok_or("Missing native compositor entry body")?;
    BranchPruner {
        expressions: &function.expressions,
        constants: &module.constants,
        globals: &module.global_expressions,
    }
    .prune(
        &mut function.body,
        &mut Facts {
            locals: vec![None; function.local_variables.len()],
            emitted: vec![None; function.expressions.len()],
        },
    );
    // The name table can still refer to a result from a call removed with
    // its branch. The writer can recover names for the surviving code.
    function.named_expressions.clear();
    naga::compact::compact(&mut module, naga::compact::KeepUnused::No);
    Ok(module)
}

#[derive(Clone)]
struct Facts {
    locals: Vec<Option<bool>>,
    emitted: Vec<Option<bool>>,
}

struct BranchPruner<'a> {
    expressions: &'a Arena<Expression>,
    constants: &'a Arena<Constant>,
    globals: &'a Arena<Expression>,
}

impl BranchPruner<'_> {
    fn value(&self, facts: &Facts, handle: Handle<Expression>) -> Option<bool> {
        match self.expressions[handle] {
            Expression::Literal(Literal::Bool(value)) => Some(value),
            Expression::Constant(constant) => match self.globals[self.constants[constant].init] {
                Expression::Literal(Literal::Bool(value)) => Some(value),
                _ => None,
            },
            _ => facts.emitted[handle.index()],
        }
    }

    fn local(&self, pointer: Handle<Expression>) -> Option<usize> {
        match self.expressions[pointer] {
            Expression::LocalVariable(local) => Some(local.index()),
            _ => None,
        }
    }

    fn prune(&self, block: &mut Block, facts: &mut Facts) {
        for statement in block.iter_mut() {
            match statement {
                Statement::Emit(range) => {
                    // A load sees the value when Naga emits it, even if a
                    // later statement stores a different value to the local.
                    for handle in range.clone() {
                        if let Expression::Load { pointer } = self.expressions[handle] {
                            facts.emitted[handle.index()] =
                                self.local(pointer).and_then(|local| facts.locals[local]);
                        }
                    }
                }
                Statement::Store { pointer, value } => {
                    if let Some(local) = self.local(*pointer) {
                        facts.locals[local] = self.value(facts, *value);
                    } else {
                        facts.locals.fill(None);
                    }
                }
                Statement::If {
                    condition,
                    accept,
                    reject,
                } => match self.value(facts, *condition) {
                    Some(true) => {
                        *reject = Block::new();
                        self.prune(accept, facts);
                    }
                    Some(false) => {
                        *accept = Block::new();
                        self.prune(reject, facts);
                    }
                    None => {
                        let mut yes = facts.clone();
                        let mut no = facts.clone();
                        self.prune(accept, &mut yes);
                        self.prune(reject, &mut no);
                        // Naga lowers short-circuit conditions through a
                        // temporary. Keep its value only if both paths agree.
                        for ((local, yes), no) in
                            facts.locals.iter_mut().zip(yes.locals).zip(no.locals)
                        {
                            *local = if yes == no { yes } else { None };
                        }
                    }
                },
                Statement::Block(body) => self.prune(body, facts),
                Statement::Loop {
                    body, continuing, ..
                } => {
                    facts.locals.fill(None);
                    self.prune(body, &mut facts.clone());
                    self.prune(continuing, &mut facts.clone());
                }
                Statement::Switch { cases, .. } => {
                    facts.locals.fill(None);
                    for case in cases {
                        self.prune(&mut case.body, &mut facts.clone());
                    }
                }
                // Calls and writes through opaque pointers can change locals.
                _ => facts.locals.fill(None),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futureox_design_kernel::gpu::{BYTE_VECTOR_SHADER, VECTOR_SHADER};

    fn validate(module: &Module) {
        Validator::new(ValidationFlags::all(), Capabilities::all())
            .validate(module)
            .unwrap();
    }

    #[test]
    fn background_compiles_without_unrelated_effects() {
        let module = vector_module(BYTE_VECTOR_SHADER, 12, "fragmentPlanes").unwrap();
        validate(&module);
        assert!(!module.functions.iter().any(|(_, function)| {
            matches!(
                function.name.as_deref(),
                Some("motionBlurPixel" | "curveMask" | "textureReplayEffect" | "linearImage")
            )
        }));
    }

    #[test]
    fn chosen_modes_keep_valid_texture_and_float_paths() {
        for (source, mode) in [
            (BYTE_VECTOR_SHADER, 2),
            (VECTOR_SHADER, 25),
            (VECTOR_SHADER, 61),
        ] {
            validate(&vector_module(source, mode, "fragment").unwrap());
        }
    }
}
