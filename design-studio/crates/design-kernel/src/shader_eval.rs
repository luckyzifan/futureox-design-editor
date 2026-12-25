//! Bounded CPU reference evaluator for the restricted local WGSL shader
//! subset. Used by the software/native reference renderer when a shader fill
//! or effect is exported or displayed without a GPU pipeline. It never reads
//! network, files or document content beyond the validated shader record.
use crate::shader::{ShaderDefinition, ShaderUniform};
use std::collections::HashMap;

const MAX_STEPS: usize = 4096;
const MAX_DEPTH: usize = 32;

#[derive(Clone, Debug, PartialEq)]
enum Value {
    Num(f64),
    Bool(bool),
    Vec(Vec<f64>),
    Params(Vec<[f64; 4]>),
    Fx,
}

type Env = HashMap<String, Value>;

#[derive(Clone, Debug)]
enum Expr {
    Num(f64),
    Bool(bool),
    Ident(String),
    Unary(String, Box<Expr>),
    Binary(String, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
    VecCtor(usize, Vec<Expr>),
    Member(Box<Expr>, String),
    Index(Box<Expr>, Box<Expr>),
}

#[derive(Clone, Debug)]
enum AssignTarget {
    Var(String),
    Swizzle(String, String),
    Index(String, Expr),
}

#[derive(Clone, Debug)]
enum Stmt {
    Let(String, Expr),
    Return(Option<Expr>),
    If(Expr, Vec<Stmt>, Option<Vec<Stmt>>),
    Assign(AssignTarget, String, Expr),
    Expr(Expr),
}

#[derive(Clone, Debug)]
struct Function {
    params: Vec<String>,
    body: Vec<Stmt>,
}

#[derive(Clone, Debug)]
pub struct CompiledShader {
    functions: HashMap<String, Function>,
    entry: String,
    uniforms: Vec<[f64; 4]>,
}

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Ident(String),
    Num(f64),
    Sym(String),
}

fn tokenize(source: &str) -> Option<Vec<Tok>> {
    let chars: Vec<char> = source.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && chars.get(i + 1) == Some(&'*') {
            let mut depth = 1;
            i += 2;
            while i < chars.len() && depth > 0 {
                if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                    depth += 1;
                    i += 2;
                } else if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if depth != 0 {
                return None;
            }
            continue;
        }
        if ch.is_ascii_digit() || (ch == '.' && chars.get(i + 1).is_some_and(|c| c.is_ascii_digit())) {
            let start = i;
            let is_hex = ch == '0' && matches!(chars.get(i + 1), Some('x' | 'X'));
            if is_hex {
                i += 2;
                while i < chars.len() && chars[i].is_ascii_hexdigit() {
                    i += 1;
                }
            } else {
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
                if chars.get(i) == Some(&'.') {
                    i += 1;
                    while i < chars.len() && chars[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                if matches!(chars.get(i), Some('e' | 'E')) {
                    i += 1;
                    if matches!(chars.get(i), Some('+' | '-')) {
                        i += 1;
                    }
                    while i < chars.len() && chars[i].is_ascii_digit() {
                        i += 1;
                    }
                }
            }
            let raw: String = chars[start..i].iter().collect();
            if matches!(chars.get(i), Some('f' | 'u' | 'i')) {
                i += 1;
            }
            let value = if is_hex {
                let hex = raw.split_at(2).1;
                i64::from_str_radix(hex, 16).ok()? as f64
            } else {
                raw.parse::<f64>().ok()?
            };
            if !value.is_finite() {
                return None;
            }
            out.push(Tok::Num(value));
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            out.push(Tok::Ident(chars[start..i].iter().collect()));
            continue;
        }
        let two: String = chars[i..(i + 2).min(chars.len())].iter().collect();
        if [
            "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", "*=", "/=", "%=", "->", "++", "--",
            "<<", ">>",
        ]
        .contains(&two.as_str())
        {
            out.push(Tok::Sym(two));
            i += 2;
            continue;
        }
        if "+-*/%<>=!&|^~?:@".contains(ch) || "()[]{}.,;:".contains(ch) {
            out.push(Tok::Sym(ch.to_string()));
            i += 1;
            continue;
        }
        return None;
    }
    Some(out)
}

struct Parser {
    toks: Vec<Tok>,
    at: usize,
    functions: HashMap<String, Function>,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> { self.toks.get(self.at) }
    fn next(&mut self) -> Option<Tok> {
        let tok = self.toks.get(self.at).cloned();
        if tok.is_some() { self.at += 1; }
        tok
    }
    fn sym(&mut self, value: &str) -> bool {
        if matches!(self.peek(), Some(Tok::Sym(s)) if s == value) {
            self.at += 1;
            true
        } else {
            false
        }
    }
    fn expect_sym(&mut self, value: &str) -> Option<()> {
        self.sym(value).then_some(())
    }
    fn expect_ident(&mut self) -> Option<String> {
        match self.next()? {
            Tok::Ident(name) => Some(name),
            _ => None,
        }
    }
    fn skip_annotation(&mut self) -> Option<()> {
        if !self.sym("@") {
            return Some(());
        }
        self.expect_ident()?;
        if self.sym("(") {
            let mut depth = 1;
            while depth > 0 {
                match self.next()? {
                    Tok::Sym(s) if s == "(" => depth += 1,
                    Tok::Sym(s) if s == ")" => depth -= 1,
                    _ => {}
                }
            }
        }
        Some(())
    }
    fn parse_type(&mut self) -> Option<usize> {
        let name = self.expect_ident()?;
        let vector_size = match name.as_str() {
            "vec2" | "vec2f" => 2,
            "vec3" | "vec3f" => 3,
            "vec4" | "vec4f" => 4,
            _ => 0,
        };
        if self.sym("<") {
            let mut depth = 1;
            while depth > 0 {
                match self.next()? {
                    Tok::Sym(s) if s == "<" => depth += 1,
                    Tok::Sym(s) if s == ">" => depth -= 1,
                    _ => {}
                }
            }
        }
        Some(vector_size)
    }
    fn parse(&mut self) -> Option<()> {
        while self.peek().is_some() {
            while matches!(self.peek(), Some(Tok::Sym(s)) if s == "@") {
                self.skip_annotation()?;
            }
            if self.expect_ident()?.as_str() != "fn" {
                return None;
            }
            let name = self.expect_ident()?;
            self.expect_sym("(")?;
            let mut params = Vec::new();
            while !matches!(self.peek(), Some(Tok::Sym(s)) if s == ")") {
                while matches!(self.peek(), Some(Tok::Sym(s)) if s == "@") {
                    self.skip_annotation()?;
                }
                let param = self.expect_ident()?;
                self.expect_sym(":")?;
                self.parse_type()?;
                params.push(param);
                if self.sym(",") {
                    continue;
                }
                break;
            }
            self.expect_sym(")")?;
            if self.sym("->") {
                while matches!(self.peek(), Some(Tok::Sym(s)) if s == "@") {
                    self.skip_annotation()?;
                }
                self.parse_type()?;
            }
            let body = self.parse_block()?;
            if self.functions.contains_key(&name) {
                return None;
            }
            self.functions.insert(name, Function { params, body });
        }
        Some(())
    }
    fn parse_block(&mut self) -> Option<Vec<Stmt>> {
        self.expect_sym("{")?;
        let mut out = Vec::new();
        while !matches!(self.peek(), Some(Tok::Sym(s)) if s == "}") {
            out.push(self.parse_stmt()?);
        }
        self.expect_sym("}")?;
        Some(out)
    }
    fn parse_stmt(&mut self) -> Option<Stmt> {
        if matches!(self.peek(), Some(Tok::Sym(s)) if s == "{") {
            return Some(Stmt::If(Expr::Bool(true), self.parse_block()?, None));
        }
        if let Some(Tok::Ident(word)) = self.peek().cloned() {
            if matches!(word.as_str(), "let" | "var" | "const") {
                self.at += 1;
                let name = self.expect_ident()?;
                let vector_size = if self.sym(":") { self.parse_type()? } else { 0 };
                let expr = if self.sym("=") {
                    let value = self.parse_expr()?;
                    self.expect_sym(";")?;
                    value
                } else {
                    self.expect_sym(";")?;
                    if vector_size > 0 {
                        Expr::VecCtor(vector_size, Vec::new())
                    } else {
                        Expr::Num(0.)
                    }
                };
                return Some(Stmt::Let(name, expr));
            }
            if word == "return" {
                self.at += 1;
                if self.sym(";") {
                    return Some(Stmt::Return(None));
                }
                let value = self.parse_expr()?;
                self.expect_sym(";")?;
                return Some(Stmt::Return(Some(value)));
            }
            if word == "if" {
                self.at += 1;
                self.expect_sym("(")?;
                let test = self.parse_expr()?;
                self.expect_sym(")")?;
                let then = if matches!(self.peek(), Some(Tok::Sym(s)) if s == "{") {
                    self.parse_block()?
                } else {
                    vec![self.parse_stmt()?]
                };
                let otherwise = if matches!(self.peek(), Some(Tok::Ident(s)) if s == "else") {
                    self.at += 1;
                    if matches!(self.peek(), Some(Tok::Ident(s)) if s == "if") {
                        Some(vec![self.parse_stmt()?])
                    } else {
                        Some(self.parse_block()?)
                    }
                } else {
                    None
                };
                return Some(Stmt::If(test, then, otherwise));
            }
            if matches!(word.as_str(), "for" | "while" | "loop" | "switch") {
                return None;
            }
        }
        let lhs = self.parse_expr()?;
        if let Some(Tok::Sym(op)) = self.peek().cloned()
            && matches!(op.as_str(), "=" | "+=" | "-=" | "*=" | "/=" | "%=")
        {
            self.at += 1;
            let target = match lhs {
                Expr::Ident(name) if name != "futureox" => AssignTarget::Var(name),
                Expr::Member(base, swizzle) => match *base {
                    Expr::Ident(name) if name != "futureox" => AssignTarget::Swizzle(name, swizzle),
                    _ => return None,
                },
                Expr::Index(base, index) => match *base {
                    Expr::Ident(name) if name != "futureox" => AssignTarget::Index(name, *index),
                    _ => return None,
                },
                _ => return None,
            };
            let expr = self.parse_expr()?;
            self.expect_sym(";")?;
            return Some(Stmt::Assign(target, op, expr));
        }
        self.expect_sym(";")?;
        Some(Stmt::Expr(lhs))
    }
    fn parse_expr(&mut self) -> Option<Expr> { self.parse_binary(1) }
    fn precedence(op: &str) -> u8 {
        match op {
            "||" => 1,
            "&&" => 2,
            "==" | "!=" => 3,
            "<" | ">" | "<=" | ">=" => 4,
            "+" | "-" => 5,
            "*" | "/" | "%" => 6,
            _ => 0,
        }
    }
    fn parse_binary(&mut self, min: u8) -> Option<Expr> {
        let mut left = self.parse_unary()?;
        while let Some(Tok::Sym(op)) = self.peek().cloned() {
            let prec = Self::precedence(&op);
            if prec < min {
                break;
            }
            self.at += 1;
            let right = self.parse_binary(prec + 1)?;
            left = Expr::Binary(op, Box::new(left), Box::new(right));
        }
        Some(left)
    }
    fn parse_unary(&mut self) -> Option<Expr> {
        if let Some(Tok::Sym(op)) = self.peek().cloned()
            && matches!(op.as_str(), "-" | "+" | "!" | "~")
        {
            self.at += 1;
            return Some(Expr::Unary(op, Box::new(self.parse_unary()?)));
        }
        let mut expr = self.parse_primary()?;
        loop {
            if self.sym(".") {
                let name = self.expect_ident()?;
                expr = Expr::Member(Box::new(expr), name);
            } else if self.sym("[") {
                let index = self.parse_expr()?;
                self.expect_sym("]")?;
                expr = Expr::Index(Box::new(expr), Box::new(index));
            } else {
                return Some(expr);
            }
        }
    }
    fn parse_primary(&mut self) -> Option<Expr> {
        match self.next()? {
            Tok::Num(value) => Some(Expr::Num(value)),
            Tok::Ident(name) => {
                if name == "true" || name == "false" {
                    return Some(Expr::Bool(name == "true"));
                }
                let is_ctor = matches!(
                    name.as_str(),
                    "f32" | "i32" | "u32" | "bool" | "vec2" | "vec3" | "vec4" | "vec2f" | "vec3f" | "vec4f"
                );
                if is_ctor {
                    let mut vector = 0usize;
                    if name.starts_with("vec") {
                        vector = name[3..4].parse().ok()?;
                    }
                    if self.sym("<") {
                        let mut depth = 1;
                        while depth > 0 {
                            match self.next()? {
                                Tok::Sym(s) if s == "<" => depth += 1,
                                Tok::Sym(s) if s == ">" => depth -= 1,
                                _ => {}
                            }
                        }
                    }
                    if self.sym("(") {
                        let args = self.parse_args()?;
                        return Some(if vector > 0 { Expr::VecCtor(vector, args) } else { Expr::Call(name, args) });
                    }
                    return Some(Expr::Ident(name));
                }
                if self.sym("(") {
                    let args = self.parse_args()?;
                    return Some(Expr::Call(name, args));
                }
                Some(Expr::Ident(name))
            }
            Tok::Sym(s) if s == "(" => {
                let expr = self.parse_expr()?;
                self.expect_sym(")")?;
                Some(expr)
            }
            _ => None,
        }
    }
    fn parse_args(&mut self) -> Option<Vec<Expr>> {
        let mut args = Vec::new();
        while !matches!(self.peek(), Some(Tok::Sym(s)) if s == ")") {
            args.push(self.parse_expr()?);
            if !self.sym(",") {
                break;
            }
        }
        self.expect_sym(")")?;
        Some(args)
    }
}

fn hex_rgba(value: &str) -> [f64; 4] {
    let hex = value.trim_start_matches('#');
    let part = |s: &str| u8::from_str_radix(s, 16).map(|v| f64::from(v) / 255.).unwrap_or(1.);
    match hex.len() {
        3 | 4 => [
            part(&hex[0..1].repeat(2)),
            part(&hex[1..2].repeat(2)),
            part(&hex[2..3].repeat(2)),
            if hex.len() == 4 { part(&hex[3..4].repeat(2)) } else { 1. },
        ],
        6 | 8 => [
            part(&hex[0..2]),
            part(&hex[2..4]),
            part(&hex[4..6]),
            if hex.len() == 8 { part(&hex[6..8]) } else { 1. },
        ],
        _ => [1., 1., 1., 1.],
    }
}

fn pack_uniform(uniform: &ShaderUniform) -> [f64; 4] {
    match uniform.kind.as_str() {
        "bool" => [if uniform.value.as_bool().unwrap_or(false) { 1. } else { 0. }, 0., 0., 0.],
        "color" => hex_rgba(uniform.value.as_str().unwrap_or("#ffffff")),
        "vec2" | "vec3" | "vec4" => {
            let mut out = [0.; 4];
            if let Some(values) = uniform.value.as_array() {
                for (slot, value) in out.iter_mut().zip(values.iter()) {
                    *slot = value.as_f64().unwrap_or(0.);
                }
            }
            out
        }
        _ => [uniform.value.as_f64().unwrap_or(0.), 0., 0., 0.],
    }
}

impl CompiledShader {
    pub fn compile(shader: &ShaderDefinition) -> Option<Self> {
        shader.validate().ok()?;
        let mut parser = Parser { toks: tokenize(&shader.source)?, at: 0, functions: HashMap::new() };
        parser.parse()?;
        let entry = shader.entry_point.clone().unwrap_or_else(|| "main".into());
        if !parser.functions.contains_key(&entry) {
            return None;
        }
        let uniforms = shader.uniforms.iter().map(pack_uniform).collect();
        Some(Self { functions: parser.functions, entry, uniforms })
    }

    pub fn sample(&self, uv: [f64; 2], resolution: [f64; 2], time: f64) -> Option<[f32; 4]> {
        let mut env = Env::new();
        if let Some(fn_def) = self.functions.get(&self.entry)
            && let Some(first) = fn_def.params.first()
        {
            env.insert(first.clone(), Value::Vec(vec![uv[0], uv[1]]));
        }
        let mut state = EvalState { steps: 0 };
        let params = (0..16)
            .map(|i| self.uniforms.get(i).copied().unwrap_or([0.; 4]))
            .collect();
        let value = eval_fn(self, &self.entry, env, params, resolution, time, 0, &mut state)?;
        let Value::Vec(values) = value else { return None };
        if values.len() != 4 {
            return None;
        }
        let mut out = [0f32; 4];
        for (slot, value) in out.iter_mut().zip(values) {
            if !value.is_finite() {
                return None;
            }
            *slot = value.clamp(0., 1.) as f32;
        }
        Some(out)
    }
}

struct EvalState {
    steps: usize,
}

fn eval_fn(
    shader: &CompiledShader,
    name: &str,
    mut env: Env,
    params: Vec<[f64; 4]>,
    resolution: [f64; 2],
    time: f64,
    depth: usize,
    state: &mut EvalState,
) -> Option<Value> {
    if depth > MAX_DEPTH {
        return None;
    }
    let function = shader.functions.get(name)?;
    let context = EvalContext { shader, params, resolution, time };
    exec_block(&function.body, &mut env, &context, depth, state)
}

struct EvalContext<'a> {
    shader: &'a CompiledShader,
    params: Vec<[f64; 4]>,
    resolution: [f64; 2],
    time: f64,
}

fn exec_block(stmts: &[Stmt], env: &mut Env, ctx: &EvalContext, depth: usize, state: &mut EvalState) -> Option<Value> {
    let mut saved: Vec<(String, Option<Value>)> = Vec::new();
    let result = exec_stmts(stmts, env, &mut saved, ctx, depth, state);
    for (name, previous) in saved.into_iter().rev() {
        match previous {
            Some(value) => {
                env.insert(name, value);
            }
            None => {
                env.remove(&name);
            }
        }
    }
    result
}

fn exec_stmts(
    stmts: &[Stmt],
    env: &mut Env,
    saved: &mut Vec<(String, Option<Value>)>,
    ctx: &EvalContext,
    depth: usize,
    state: &mut EvalState,
) -> Option<Value> {
    for stmt in stmts {
        state.steps += 1;
        if state.steps > MAX_STEPS {
            return None;
        }
        match stmt {
            Stmt::Let(name, expr) => {
                let value = eval_expr(expr, env, ctx, depth, state)?;
                if !saved.iter().any(|(key, _)| key == name) {
                    saved.push((name.clone(), env.get(name).cloned()));
                }
                env.insert(name.clone(), value);
            }
            Stmt::Assign(target, op, expr) => {
                let next = eval_expr(expr, env, ctx, depth, state)?;
                match target {
                    AssignTarget::Var(name) => {
                        let current = env.get(name).cloned().unwrap_or(Value::Num(0.));
                        let value = if op == "=" { next } else { binary_numeric(&op[..1], &current, &next)? };
                        env.insert(name.clone(), value);
                    }
                    AssignTarget::Swizzle(name, swizzle) => {
                        let Some(Value::Vec(mut vec)) = env.get(name).cloned() else {
                            return None;
                        };
                        let indices = swizzle_write_indices(swizzle, vec.len())?;
                        if indices.len() == 1 {
                            let idx = indices[0];
                            let updated = if op == "=" {
                                next
                            } else {
                                binary_numeric(&op[..1], &Value::Num(vec[idx]), &next)?
                            };
                            let Value::Num(scalar_val) = updated else {
                                return None;
                            };
                            vec[idx] = scalar_val;
                        } else {
                            let current = Value::Vec(indices.iter().map(|&idx| vec[idx]).collect());
                            let updated = if op == "=" {
                                next
                            } else {
                                binary_numeric(&op[..1], &current, &next)?
                            };
                            let Value::Vec(values) = updated else {
                                return None;
                            };
                            if values.len() != indices.len() {
                                return None;
                            }
                            for (&idx, value) in indices.iter().zip(values) {
                                vec[idx] = value;
                            }
                        }
                        env.insert(name.clone(), Value::Vec(vec));
                    }
                    AssignTarget::Index(name, index_expr) => {
                        let index = scalar(&eval_expr(index_expr, env, ctx, depth, state)?)?.trunc();
                        if !index.is_finite() || index < 0. {
                            return None;
                        }
                        let idx = index as usize;
                        let Some(Value::Vec(mut vec)) = env.get(name).cloned() else {
                            return None;
                        };
                        if idx >= vec.len() {
                            return None;
                        }
                        let updated = if op == "=" {
                            next
                        } else {
                            binary_numeric(&op[..1], &Value::Num(vec[idx]), &next)?
                        };
                        let Value::Num(scalar_val) = updated else {
                            return None;
                        };
                        vec[idx] = scalar_val;
                        env.insert(name.clone(), Value::Vec(vec));
                    }
                }
            }
            Stmt::Return(expr) => {
                return match expr {
                    Some(expr) => Some(eval_expr(expr, env, ctx, depth, state)?),
                    None => Some(Value::Bool(false)),
                };
            }
            Stmt::If(test, then, otherwise) => {
                let cond = eval_expr(test, env, ctx, depth, state)?;
                let branch = if truthy(&cond) { Some(then) } else { otherwise.as_ref() };
                if let Some(branch) = branch {
                    let value = exec_block(branch, env, ctx, depth, state)?;
                    if !matches!(value, Value::Bool(false)) {
                        return Some(value);
                    }
                }
            }
            Stmt::Expr(expr) => {
                eval_expr(expr, env, ctx, depth, state)?;
            }
        }
    }
    Some(Value::Bool(false))
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Bool(v) => *v,
        Value::Num(v) => *v != 0.,
        Value::Vec(values) => values.iter().any(|v| *v != 0.),
        _ => false,
    }
}

fn scalar(value: &Value) -> Option<f64> {
    match value {
        Value::Num(v) => Some(*v),
        Value::Bool(v) => Some(if *v { 1. } else { 0. }),
        _ => None,
    }
}

fn components(value: &Value) -> Option<Vec<f64>> {
    match value {
        Value::Num(v) => Some(vec![*v]),
        Value::Vec(values) => Some(values.clone()),
        _ => None,
    }
}

fn swizzle_write_indices(swizzle: &str, vec_len: usize) -> Option<Vec<usize>> {
    if swizzle.is_empty() || swizzle.len() > 4 {
        return None;
    }
    let mut indices = Vec::with_capacity(swizzle.len());
    for ch in swizzle.chars() {
        let index = match ch {
            'x' | 'r' => 0,
            'y' | 'g' => 1,
            'z' | 'b' => 2,
            'w' | 'a' => 3,
            _ => return None,
        };
        if index >= vec_len || indices.contains(&index) {
            return None;
        }
        indices.push(index);
    }
    Some(indices)
}

fn binary_numeric(op: &str, a: &Value, b: &Value) -> Option<Value> {
    let av = components(a)?;
    let bv = components(b)?;
    let size = av.len().max(bv.len());
    if av.len() != 1 && av.len() != size || bv.len() != 1 && bv.len() != size {
        return None;
    }
    let pick = |list: &[f64], i: usize| list[if list.len() == 1 { 0 } else { i }];
    let out: Vec<f64> = (0..size)
        .map(|i| {
            let (x, y) = (pick(&av, i), pick(&bv, i));
            match op {
                "+" => Some(x + y),
                "-" => Some(x - y),
                "*" => Some(x * y),
                "/" => Some(x / y),
                "%" => Some(x - y * (x / y).trunc()),
                "<" => Some(if x < y { 1. } else { 0. }),
                ">" => Some(if x > y { 1. } else { 0. }),
                "<=" => Some(if x <= y { 1. } else { 0. }),
                ">=" => Some(if x >= y { 1. } else { 0. }),
                "==" => Some(if x == y { 1. } else { 0. }),
                "!=" => Some(if x != y { 1. } else { 0. }),
                _ => None,
            }
        })
        .collect::<Option<Vec<f64>>>()?;
    Some(if out.len() == 1 { Value::Num(out[0]) } else { Value::Vec(out) })
}

fn map_unary(value: &Value, f: impl Fn(f64) -> f64) -> Option<Value> {
    match value {
        Value::Num(v) => Some(Value::Num(f(*v))),
        Value::Vec(values) => Some(Value::Vec(values.iter().map(|v| f(*v)).collect())),
        _ => None,
    }
}

fn map_binary(a: &Value, b: &Value, f: impl Fn(f64, f64) -> f64) -> Option<Value> {
    let av = components(a)?;
    let bv = components(b)?;
    let size = av.len().max(bv.len());
    let pick = |list: &[f64], i: usize| list[if list.len() == 1 { 0 } else { i }];
    let out: Vec<f64> = (0..size).map(|i| f(pick(&av, i), pick(&bv, i))).collect();
    Some(if out.len() == 1 { Value::Num(out[0]) } else { Value::Vec(out) })
}

fn builtin(name: &str, args: &[Value]) -> Option<Value> {
    let arg = |i: usize| args.get(i).ok_or(());
    match name {
        "f32" => Some(Value::Num(scalar(arg(0).ok()?)?)),
        "i32" => Some(Value::Num(scalar(arg(0).ok()?)?.trunc())),
        "u32" => Some(Value::Num(scalar(arg(0).ok()?)?.trunc().rem_euclid(4294967296.))),
        "bool" => Some(Value::Bool(truthy(arg(0).ok()?))),
        "select" => {
            let cond = truthy(arg(2).ok()?);
            Some(if cond { arg(1).ok()?.clone() } else { arg(0).ok()?.clone() })
        }
        "dot" => {
            let a = components(arg(0).ok()?)?;
            let b = components(arg(1).ok()?)?;
            if a.len() != b.len() { return None; }
            Some(Value::Num(a.iter().zip(&b).map(|(x, y)| x * y).sum()))
        }
        "length" => Some(Value::Num(components(arg(0).ok()?)?.iter().map(|v| v * v).sum::<f64>().sqrt())),
        "distance" => {
            let a = components(arg(0).ok()?)?;
            let b = components(arg(1).ok()?)?;
            if a.len() != b.len() { return None; }
            Some(Value::Num(a.iter().zip(&b).map(|(x, y)| (x - y) * (x - y)).sum::<f64>().sqrt()))
        }
        "normalize" => {
            let a = components(arg(0).ok()?)?;
            let len = a.iter().map(|v| v * v).sum::<f64>().sqrt();
            let out: Vec<f64> = a.iter().map(|v| if len > 0. { v / len } else { 0. }).collect();
            Some(if out.len() == 1 { Value::Num(out[0]) } else { Value::Vec(out) })
        }
        "atan2" => map_binary(arg(0).ok()?, arg(1).ok()?, f64::atan2),
        "pow" => map_binary(arg(0).ok()?, arg(1).ok()?, f64::powf),
        "mod" => map_binary(arg(0).ok()?, arg(1).ok()?, |x, y| x - y * (x / y).floor()),
        "min" => map_binary(arg(0).ok()?, arg(1).ok()?, f64::min),
        "max" => map_binary(arg(0).ok()?, arg(1).ok()?, f64::max),
        "step" => map_binary(arg(0).ok()?, arg(1).ok()?, |edge, x| if x < edge { 0. } else { 1. }),
        "clamp" => {
            let x = arg(0).ok()?;
            let lo = arg(1).ok()?;
            let hi = arg(2).ok()?;
            let lower = map_binary(x, lo, f64::max)?;
            map_binary(&lower, hi, f64::min)
        }
        "reflect" => {
            let incident = components(arg(0).ok()?)?;
            let normal = components(arg(1).ok()?)?;
            if incident.len() != normal.len() || incident.len() == 1 {
                return None;
            }
            let dot = incident.iter().zip(&normal).map(|(a, b)| a * b).sum::<f64>();
            Some(Value::Vec(incident.iter().zip(&normal).map(|(i, n)| i - 2. * dot * n).collect()))
        }
        "smoothstep" => {
            let e0 = components(arg(0).ok()?)?;
            let e1 = components(arg(1).ok()?)?;
            let x = components(arg(2).ok()?)?;
            let size = e0.len().max(e1.len()).max(x.len());
            let pick = |list: &[f64], i: usize| list[if list.len() == 1 { 0 } else { i }];
            let out: Vec<f64> = (0..size)
                .map(|i| {
                    let edge0 = pick(&e0, i);
                    let edge1 = pick(&e1, i);
                    let t = if edge1 == edge0 { 0. } else { ((pick(&x, i) - edge0) / (edge1 - edge0)).clamp(0., 1.) };
                    t * t * (3. - 2. * t)
                })
                .collect();
            Some(if out.len() == 1 { Value::Num(out[0]) } else { Value::Vec(out) })
        }
        "mix" => {
            let a = components(arg(0).ok()?)?;
            let b = components(arg(1).ok()?)?;
            let t = components(arg(2).ok()?)?;
            let size = a.len().max(b.len()).max(t.len());
            let pick = |list: &[f64], i: usize| list[if list.len() == 1 { 0 } else { i }];
            let out: Vec<f64> = (0..size).map(|i| {
                let w = pick(&t, i);
                pick(&a, i) * (1. - w) + pick(&b, i) * w
            }).collect();
            Some(if out.len() == 1 { Value::Num(out[0]) } else { Value::Vec(out) })
        }
        "fma" => {
            let a = components(arg(0).ok()?)?;
            let b = components(arg(1).ok()?)?;
            let c = components(arg(2).ok()?)?;
            let size = a.len().max(b.len()).max(c.len());
            let pick = |list: &[f64], i: usize| list[if list.len() == 1 { 0 } else { i }];
            let out: Vec<f64> = (0..size).map(|i| pick(&a, i) * pick(&b, i) + pick(&c, i)).collect();
            Some(if out.len() == 1 { Value::Num(out[0]) } else { Value::Vec(out) })
        }
        "abs" => map_unary(arg(0).ok()?, f64::abs),
        "sign" => map_unary(arg(0).ok()?, f64::signum),
        "floor" => map_unary(arg(0).ok()?, f64::floor),
        "ceil" => map_unary(arg(0).ok()?, f64::ceil),
        "round" => map_unary(arg(0).ok()?, f64::round),
        "trunc" => map_unary(arg(0).ok()?, f64::trunc),
        "fract" => map_unary(arg(0).ok()?, |x| x - x.floor()),
        "sqrt" => map_unary(arg(0).ok()?, f64::sqrt),
        "inverseSqrt" => map_unary(arg(0).ok()?, |x| 1. / x.sqrt()),
        "sin" => map_unary(arg(0).ok()?, f64::sin),
        "cos" => map_unary(arg(0).ok()?, f64::cos),
        "tan" => map_unary(arg(0).ok()?, f64::tan),
        "asin" => map_unary(arg(0).ok()?, f64::asin),
        "acos" => map_unary(arg(0).ok()?, f64::acos),
        "atan" => map_unary(arg(0).ok()?, f64::atan),
        "exp" => map_unary(arg(0).ok()?, f64::exp),
        "exp2" => map_unary(arg(0).ok()?, |x| 2f64.powf(x)),
        "log" => map_unary(arg(0).ok()?, f64::ln),
        "log2" => map_unary(arg(0).ok()?, f64::log2),
        "saturate" => map_unary(arg(0).ok()?, |x| x.clamp(0., 1.)),
        "degrees" => map_unary(arg(0).ok()?, |x| x * 180. / std::f64::consts::PI),
        "radians" => map_unary(arg(0).ok()?, |x| x * std::f64::consts::PI / 180.),
        _ => None,
    }
}

fn eval_expr(expr: &Expr, env: &Env, ctx: &EvalContext, depth: usize, state: &mut EvalState) -> Option<Value> {
    state.steps += 1;
    if state.steps > MAX_STEPS {
        return None;
    }
    match expr {
        Expr::Num(value) => Some(Value::Num(*value)),
        Expr::Bool(value) => Some(Value::Bool(*value)),
        Expr::Ident(name) => {
            if let Some(value) = env.get(name) {
                return Some(value.clone());
            }
            if name == "futureox" {
                return Some(Value::Fx);
            }
            None
        }
        Expr::Unary(op, value) => {
            let value = eval_expr(value, env, ctx, depth, state)?;
            match op.as_str() {
                "-" => map_unary(&value, |x| -x),
                "+" => Some(value),
                "!" => Some(Value::Bool(!truthy(&value))),
                "~" => map_unary(&value, |x| (x as i64 ^ -1) as f64),
                _ => None,
            }
        }
        Expr::Binary(op, left, right) => {
            let a = eval_expr(left, env, ctx, depth, state)?;
            if op == "&&" {
                return if !truthy(&a) { Some(Value::Bool(false)) } else {
                    let b = eval_expr(right, env, ctx, depth, state)?;
                    Some(Value::Bool(truthy(&b)))
                };
            }
            if op == "||" {
                return if truthy(&a) { Some(Value::Bool(true)) } else {
                    let b = eval_expr(right, env, ctx, depth, state)?;
                    Some(Value::Bool(truthy(&b)))
                };
            }
            let b = eval_expr(right, env, ctx, depth, state)?;
            binary_numeric(op, &a, &b)
        }
        Expr::VecCtor(size, args) => {
            if args.is_empty() {
                return Some(Value::Vec(vec![0.; *size]));
            }
            let mut out = Vec::new();
            let mut single_scalar = args.len() == 1;
            for arg in args {
                let value = eval_expr(arg, env, ctx, depth, state)?;
                match value {
                    Value::Vec(values) => {
                        single_scalar = false;
                        out.extend(values);
                    }
                    Value::Num(value) => out.push(value),
                    _ => return None,
                }
            }
            if single_scalar && out.len() == 1 {
                return Some(Value::Vec(vec![out[0]; *size]));
            }
            (out.len() == *size).then_some(Value::Vec(out))
        }
        Expr::Call(name, args) => {
            let mut values = Vec::with_capacity(args.len());
            for arg in args {
                values.push(eval_expr(arg, env, ctx, depth, state)?);
            }
            if let Some(value) = builtin(name, &values) {
                return Some(value);
            }
            let function = ctx.shader.functions.get(name)?;
            let mut fn_env = Env::new();
            for (param, value) in function.params.iter().zip(values) {
                fn_env.insert(param.clone(), value);
            }
            let result = exec_block(&function.body, &mut fn_env, ctx, depth + 1, state)?;
            if matches!(result, Value::Bool(false)) { None } else { Some(result) }
        }
        Expr::Member(target, name) => {
            let target = eval_expr(target, env, ctx, depth, state)?;
            match target {
                Value::Fx => match name.as_str() {
                    "resolution" => Some(Value::Vec(vec![ctx.resolution[0], ctx.resolution[1]])),
                    "time" => Some(Value::Num(ctx.time)),
                    "params" => Some(Value::Params(ctx.params.clone())),
                    _ => None,
                },
                Value::Vec(values) => {
                    let mut out = Vec::new();
                    for ch in name.chars() {
                        let index = match ch {
                            'x' | 'r' => 0,
                            'y' | 'g' => 1,
                            'z' | 'b' => 2,
                            'w' | 'a' => 3,
                            _ => return None,
                        };
                        out.push(*values.get(index)?);
                    }
                    Some(if out.len() == 1 { Value::Num(out[0]) } else { Value::Vec(out) })
                }
                _ => None,
            }
        }
        Expr::Index(target, index) => {
            let target = eval_expr(target, env, ctx, depth, state)?;
            let index = scalar(&eval_expr(index, env, ctx, depth, state)?)?.trunc();
            if !index.is_finite() || index < 0. { return None; }
            let index = index as usize;
            match target {
                Value::Params(params) => params.get(index).map(|values| Value::Vec(values.to_vec())),
                Value::Vec(values) => values.get(index).copied().map(Value::Num),
                _ => None,
            }
        }
    }
}

/// Sample one validated shader at normalized uv. Returns encoded sRGB-ish
/// straight RGBA in 0..1; the caller converts to the working pixel domain.
pub fn sample(shader: &ShaderDefinition, uv: [f64; 2], resolution: [f64; 2], time: f64) -> Option<[f32; 4]> {
    CompiledShader::compile(shader)?.sample(uv, resolution, time)
}

/// CPU effect helper: composite the shader output over an existing surface
/// using premultiplied source-over within the bounded layer rectangle.
pub fn apply_effect(
    layer: &mut crate::blend::Surface,
    shader: &ShaderDefinition,
    opacity: f64,
    matrix: crate::math::Transform,
    size: [f64; 2],
) -> Result<(), String> {
    let compiled = CompiledShader::compile(shader).ok_or("Shader cannot be evaluated on the CPU reference")?;
    let inverse = matrix.inverse().map_err(|_| "Invalid shader effect transform".to_string())?;
    let rect = layer.rect;
    if !size.iter().all(|v| v.is_finite() && *v > 0.) {
        return Ok(());
    }
    let opacity = opacity.clamp(0., 1.);
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            let device_point = crate::math::Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5);
            let local = inverse.point(device_point);
            let uv = [local.x / size[0], local.y / size[1]];
            let Some(sample) = compiled.sample(uv, size, 0.) else {
                continue;
            };
            let index = rect.index(x, y).ok_or("Missing shader effect pixel")?;
            let existing = layer.pixels[index].0;
            let keep = f64::from(existing[3]).clamp(0., 1.);
            let amount = f64::from(sample[3]) * opacity;
            let alpha = amount * keep;
            let source = [
                f64::from(sample[0]) * alpha,
                f64::from(sample[1]) * alpha,
                f64::from(sample[2]) * alpha,
                alpha,
            ];
            let output = std::array::from_fn::<f32, 4, _>(|channel| {
                (source[channel] + f64::from(existing[channel]) * (1. - amount)) as f32
            });
            layer.pixels[index] = crate::blend::Pixel(output);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shader::ShaderDefinition;

    fn make_shader(source: &str) -> ShaderDefinition {
        ShaderDefinition {
            id: "test-6859".into(),
            name: "Test 6859".into(),
            version: None,
            language: "wgsl".into(),
            entry_point: Some("main".into()),
            source: source.into(),
            uniforms: Vec::new(),
        }
    }

    #[test]
    fn issue_6859_scalar_broadcast_vector_constructors() {
        let broadcast_vec3 = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { let c = vec3f(0.5); return vec4f(c, 1.0); }",
        );
        let px = sample(&broadcast_vec3, [0.5, 0.5], [16., 16.], 0.).expect("vec3f(0.5)");
        assert_eq!(px, [0.5, 0.5, 0.5, 1.0]);

        let broadcast_all = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { let a = vec2f(0.25); let b = vec4<f32>(0.75); return vec4<f32>(a.x, a.y, b.z, 1.0); }",
        );
        let px = sample(&broadcast_all, [0.5, 0.5], [16., 16.], 0.).expect("vec2f/vec4<f32>");
        assert_eq!(px, [0.25, 0.25, 0.75, 1.0]);

        let zero_ctor = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c = vec4f(); c.w = 1.0; return c; }",
        );
        assert_eq!(
            sample(&zero_ctor, [0.5, 0.5], [16., 16.], 0.),
            Some([0.0, 0.0, 0.0, 1.0])
        );

        // Non-scalar arity mismatch must still fail closed.
        let bad_vec = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { let c = vec3f(vec2f(0.5, 0.5)); return vec4f(c, 1.0); }",
        );
        assert!(sample(&bad_vec, [0.5, 0.5], [16., 16.], 0.).is_none());

        let bad_arity = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { let c = vec3f(0.5, 0.5); return vec4f(c, 1.0); }",
        );
        assert!(sample(&bad_arity, [0.5, 0.5], [16., 16.], 0.).is_none());
    }

    #[test]
    fn issue_6859_component_swizzle_and_index_assignments() {
        let single = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c = vec4f(0.0, 0.0, 0.0, 1.0); c.x = 1.0; return c; }",
        );
        assert_eq!(
            sample(&single, [0.5, 0.5], [16., 16.], 0.),
            Some([1.0, 0.0, 0.0, 1.0])
        );

        let multi_and_compound = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c: vec4<f32>; c.rg = vec2f(0.2, 0.4); c.b = 0.8; c.a = 1.0; c.rg += vec2f(0.3, 0.1); c.rgb *= 0.5; c[0] += 0.25; return c; }",
        );
        let px = sample(&multi_and_compound, [0.5, 0.5], [16., 16.], 0.).expect("compound");
        assert!((px[0] - 0.5).abs() < 1e-6);
        assert!((px[1] - 0.25).abs() < 1e-6);
        assert!((px[2] - 0.4).abs() < 1e-6);
        assert!((px[3] - 1.0).abs() < 1e-6);

        let reordered = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c = vec4f(0.0, 0.0, 0.0, 1.0); c.bgr = vec3f(0.1, 0.2, 0.3); return c; }",
        );
        let px = sample(&reordered, [0.5, 0.5], [16., 16.], 0.).expect("reordered");
        assert!((px[0] - 0.3).abs() < 1e-6);
        assert!((px[1] - 0.2).abs() < 1e-6);
        assert!((px[2] - 0.1).abs() < 1e-6);
        assert!((px[3] - 1.0).abs() < 1e-6);

        // Value semantics: mutating a copy must not mutate the source vector.
        let value_copy = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var a = vec4f(0.0, 0.0, 0.0, 1.0); var b = a; b.x = 1.0; return a; }",
        );
        assert_eq!(
            sample(&value_copy, [0.5, 0.5], [16., 16.], 0.),
            Some([0.0, 0.0, 0.0, 1.0])
        );

        // Fail closed on duplicate swizzle channels, out-of-range swizzle, wrong arity, and host uniform writes.
        for bad in [
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c = vec4f(0.0); c.xx = vec2f(1.0, 0.5); return c; }",
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var v = vec3f(0.0); v.w = 1.0; return vec4f(v, 1.0); }",
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c = vec4f(0.0); c.rg = 0.5; return c; }",
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { futureox.time = 1.0; return vec4f(1.0); }",
        ] {
            assert!(
                sample(&make_shader(bad), [0.5, 0.5], [16., 16.], 0.).is_none(),
                "expected failure for {bad}"
            );
        }
    }

    #[test]
    fn issue_6859_wgsl_8_5_truncated_remainder_for_negative_operands() {
        let neg_mod = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { let r = -1.0 % 2.0; return vec4f(r + 1.0, 0.0, 0.0, 1.0); }",
        );
        assert_eq!(
            sample(&neg_mod, [0.5, 0.5], [16., 16.], 0.),
            Some([0.0, 0.0, 0.0, 1.0])
        );

        // Verify all sign combinations: -5%2 = -1, 5%-2 = 1, -5%-2 = -1, vector % and %=
        let signs = make_shader(
            "@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var v = vec2f(-5.0, 5.0); v %= vec2f(2.0, -2.0); let both_neg = -5.0 % -2.0; return vec4f((v.x + 1.0) * 0.5, v.y * 0.5, (both_neg + 1.0) * 0.5, 1.0); }",
        );
        let px = sample(&signs, [0.5, 0.5], [16., 16.], 0.).expect("signs");
        assert!((px[0] - 0.0).abs() < 1e-6);
        assert!((px[1] - 0.5).abs() < 1e-6);
        assert!((px[2] - 0.0).abs() < 1e-6);
        assert!((px[3] - 1.0).abs() < 1e-6);
    }
}
