//! Bounded, closed prototype expression AST, parser, validator, and evaluator.
//! Runtime interpretation is local to preview.
use crate::{prototype::Action, scene::Document};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const MAX_EXPR_DEPTH: usize = 16;
pub const MAX_EXPR_NODES: usize = 256;
pub const MAX_EXEC_STEPS: usize = 512;
pub const MAX_ELSE_IF_BRANCHES: usize = 32;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConditionalBranch {
    pub condition: Expr,
    pub actions: Vec<Action>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Expr {
    Literal {
        value: Value,
    },
    Variable {
        id: String,
    },
    Unary {
        op: String,
        arg: Box<Expr>,
    },
    Binary {
        op: String,
        left: Box<Expr>,
        right: Box<Expr>,
    },
    #[serde(rename_all = "camelCase")]
    Ternary {
        cond: Box<Expr>,
        then_expr: Box<Expr>,
        else_expr: Box<Expr>,
    },
    Call {
        func: String,
        args: Vec<Expr>,
    },
}
fn scalar(value: &Value) -> Result<&'static str, String> {
    if value.is_boolean() {
        Ok("boolean")
    } else if value
        .as_f64()
        .is_some_and(|n| n.is_finite() && n.abs() <= 1e12)
    {
        Ok("number")
    } else if value.as_str().is_some_and(|s| s.len() <= 4096) {
        Ok("string")
    } else {
        Err("Prototype scalar exceeds finite number/string limits".into())
    }
}
fn finite_number(n: f64) -> Result<Value, String> {
    if !n.is_finite() || n.abs() > 1e12 {
        return Err("Prototype scalar exceeds finite number/string limits".into());
    }
    let clean = if n == 0.0 { 0.0 } else { n };
    Ok(json!(clean))
}
fn expression_type<'a>(
    doc: &Document,
    e: &'a Expr,
    depth: usize,
    nodes: &mut usize,
) -> Result<&'a str, String> {
    *nodes += 1;
    if depth > MAX_EXPR_DEPTH || *nodes > MAX_EXPR_NODES {
        return Err("Prototype expression depth/node budget".into());
    }
    match e {
        Expr::Literal { value } => scalar(value),
        Expr::Variable { id } => match doc
            .design_system
            .as_ref()
            .and_then(|s| s.variables.get(id))
            .map(|v| v.kind.as_str())
        {
            Some("number" | "timing") => Ok("number"),
            Some("string") => Ok("string"),
            Some("boolean") => Ok("boolean"),
            Some("color") => Ok("color"),
            _ => Err("Prototype expression variable missing or unsupported".into()),
        },
        Expr::Unary { op, arg } => {
            let t = expression_type(doc, arg, depth + 1, nodes)?;
            if op == "stringify" {
                if matches!(t, "number" | "string" | "boolean" | "color") {
                    return Ok("string");
                }
                return Err("Prototype unary type mismatch".into());
            }
            let want = match op.as_str() {
                "not" => "boolean",
                "negate" => "number",
                _ => "",
            };
            if t != want {
                Err("Prototype unary type mismatch".into())
            } else {
                Ok(t)
            }
        }
        Expr::Binary { op, left, right } => {
            let l = expression_type(doc, left, depth + 1, nodes)?;
            let r = expression_type(doc, right, depth + 1, nodes)?;
            let want = match op.as_str() {
                "and" | "or" => "boolean",
                "concat" => "string",
                "add" | "subtract" | "multiply" | "divide" | "mod" | "lt" | "lte" | "gt"
                | "gte" => "number",
                "eq" | "ne" => l,
                _ => "",
            };
            let color_string_eq = matches!(op.as_str(), "eq" | "ne")
                && matches!((l, r), ("color", "string") | ("string", "color"));
            if (!color_string_eq && l != r) || l != want {
                return Err("Prototype binary type mismatch".into());
            }
            if matches!(
                op.as_str(),
                "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "and" | "or"
            ) {
                Ok("boolean")
            } else {
                Ok(l)
            }
        }
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            if expression_type(doc, cond, depth + 1, nodes)? != "boolean" {
                return Err("Prototype ternary condition requires boolean".into());
            }
            let t1 = expression_type(doc, then_expr, depth + 1, nodes)?;
            let t2 = expression_type(doc, else_expr, depth + 1, nodes)?;
            if t1 == t2 {
                Ok(t1)
            } else if matches!((t1, t2), ("color", "string") | ("string", "color")) {
                Ok("color")
            } else {
                Err("Prototype ternary branch type mismatch".into())
            }
        }
        Expr::Call { func, args } => match func.as_str() {
            "round" | "floor" | "ceil" | "abs" => {
                if args.len() != 1 {
                    return Err("Prototype function arity mismatch".into());
                }
                if expression_type(doc, &args[0], depth + 1, nodes)? != "number" {
                    return Err("Prototype function argument type mismatch".into());
                }
                Ok("number")
            }
            "min" | "max" => {
                if args.len() != 2 {
                    return Err("Prototype function arity mismatch".into());
                }
                if expression_type(doc, &args[0], depth + 1, nodes)? != "number"
                    || expression_type(doc, &args[1], depth + 1, nodes)? != "number"
                {
                    return Err("Prototype function argument type mismatch".into());
                }
                Ok("number")
            }
            "length" => {
                if args.len() != 1 {
                    return Err("Prototype function arity mismatch".into());
                }
                if expression_type(doc, &args[0], depth + 1, nodes)? != "string" {
                    return Err("Prototype function argument type mismatch".into());
                }
                Ok("number")
            }
            _ => Err("Unknown prototype function".into()),
        },
    }
}

/// Evaluate a bounded prototype expression AST against a variable reader.
/// Fails closed on type mismatch, step overflow, division/modulo by zero, or non-finite numbers.
pub fn evaluate_expr<F>(expr: &Expr, read: &F, steps: &mut usize) -> Result<Value, String>
where
    F: Fn(&str) -> Result<Value, String>,
{
    *steps += 1;
    if *steps > MAX_EXEC_STEPS {
        return Err("Prototype execution step budget exceeded".into());
    }
    match expr {
        Expr::Literal { value } => {
            scalar(value)?;
            Ok(value.clone())
        }
        Expr::Variable { id } => {
            let v = read(id)?;
            scalar(&v)?;
            Ok(v)
        }
        Expr::Unary { op, arg } => {
            let val = evaluate_expr(arg, read, steps)?;
            match op.as_str() {
                "stringify" => {
                    let text = match &val {
                        Value::Bool(b) => b.to_string(),
                        Value::Number(n) => n.to_string(),
                        Value::String(s) => s.clone(),
                        _ => return Err("Prototype unary runtime type mismatch".into()),
                    };
                    let out = Value::String(text);
                    scalar(&out)?;
                    Ok(out)
                }
                "not" => {
                    let b = val
                        .as_bool()
                        .ok_or("Prototype unary runtime type mismatch")?;
                    Ok(Value::Bool(!b))
                }
                "negate" => {
                    let n = val
                        .as_f64()
                        .ok_or("Prototype unary runtime type mismatch")?;
                    finite_number(-n)
                }
                _ => Err("Unknown prototype unary operator".into()),
            }
        }
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            let c = evaluate_expr(cond, read, steps)?
                .as_bool()
                .ok_or("Prototype ternary runtime condition mismatch")?;
            evaluate_expr(if c { then_expr } else { else_expr }, read, steps)
        }
        Expr::Binary { op, left, right } => {
            let l = evaluate_expr(left, read, steps)?;
            match op.as_str() {
                "and" => {
                    let lb = l
                        .as_bool()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    if !lb {
                        return Ok(Value::Bool(false));
                    }
                    let rb = evaluate_expr(right, read, steps)?
                        .as_bool()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    Ok(Value::Bool(rb))
                }
                "or" => {
                    let lb = l
                        .as_bool()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    if lb {
                        return Ok(Value::Bool(true));
                    }
                    let rb = evaluate_expr(right, read, steps)?
                        .as_bool()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    Ok(Value::Bool(rb))
                }
                "concat" => {
                    let ls = l
                        .as_str()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    let r = evaluate_expr(right, read, steps)?;
                    let rs = r
                        .as_str()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    let combined = format!("{ls}{rs}");
                    let out = Value::String(combined);
                    scalar(&out)?;
                    Ok(out)
                }
                "eq" | "ne" => {
                    let r = evaluate_expr(right, read, steps)?;
                    let same = match (&l, &r) {
                        (Value::Bool(a), Value::Bool(b)) => a == b,
                        (Value::String(a), Value::String(b)) => a == b,
                        (Value::Number(_), Value::Number(_)) => {
                            let (Some(a), Some(b)) = (l.as_f64(), r.as_f64()) else {
                                return Err("Prototype binary runtime type mismatch".into());
                            };
                            a == b
                        }
                        _ => return Err("Prototype binary runtime type mismatch".into()),
                    };
                    Ok(Value::Bool(if op == "eq" { same } else { !same }))
                }
                "add" | "subtract" | "multiply" | "divide" | "mod" | "lt" | "lte" | "gt"
                | "gte" => {
                    let ln = l
                        .as_f64()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    let rn = evaluate_expr(right, read, steps)?
                        .as_f64()
                        .ok_or("Prototype binary runtime type mismatch")?;
                    match op.as_str() {
                        "add" => finite_number(ln + rn),
                        "subtract" => finite_number(ln - rn),
                        "multiply" => finite_number(ln * rn),
                        "divide" => {
                            if rn == 0.0 || !rn.is_finite() {
                                return Err("Prototype division by zero".into());
                            }
                            finite_number(ln / rn)
                        }
                        "mod" => {
                            if rn == 0.0 || !rn.is_finite() {
                                return Err("Prototype modulo by zero".into());
                            }
                            finite_number(ln % rn)
                        }
                        "lt" => Ok(Value::Bool(ln < rn)),
                        "lte" => Ok(Value::Bool(ln <= rn)),
                        "gt" => Ok(Value::Bool(ln > rn)),
                        "gte" => Ok(Value::Bool(ln >= rn)),
                        _ => Err("Unknown prototype binary operator".into()),
                    }
                }
                _ => Err("Unknown prototype binary operator".into()),
            }
        }
        Expr::Call { func, args } => match func.as_str() {
            "round" | "floor" | "ceil" | "abs" => {
                if args.len() != 1 {
                    return Err("Prototype function arity mismatch".into());
                }
                let n = evaluate_expr(&args[0], read, steps)?
                    .as_f64()
                    .ok_or("Prototype function argument type mismatch")?;
                let res = match func.as_str() {
                    "round" => n.round(),
                    "floor" => n.floor(),
                    "ceil" => n.ceil(),
                    _ => n.abs(),
                };
                finite_number(res)
            }
            "min" | "max" => {
                if args.len() != 2 {
                    return Err("Prototype function arity mismatch".into());
                }
                let a = evaluate_expr(&args[0], read, steps)?
                    .as_f64()
                    .ok_or("Prototype function argument type mismatch")?;
                let b = evaluate_expr(&args[1], read, steps)?
                    .as_f64()
                    .ok_or("Prototype function argument type mismatch")?;
                finite_number(if func == "min" { a.min(b) } else { a.max(b) })
            }
            "length" => {
                if args.len() != 1 {
                    return Err("Prototype function arity mismatch".into());
                }
                let v = evaluate_expr(&args[0], read, steps)?;
                let s = v
                    .as_str()
                    .ok_or("Prototype function argument type mismatch")?;
                finite_number(s.chars().count() as f64)
            }
            _ => Err("Unknown prototype function".into()),
        },
    }
}

/// Evaluate an `open-link` action's URL (dynamic `linkParam` expression or static `url`)
/// and fail closed on unsafe/unsupported URL schemes (`javascript:`, `data:`, `file:`, etc.).
pub fn evaluate_open_link_url<F>(action: &Action, read: &F, steps: &mut usize) -> Result<String, String>
where
    F: Fn(&str) -> Result<Value, String>,
{
    if action.kind != "open-link" {
        return Err("Prototype link fields require open-link action".into());
    }
    let raw = if let Some(expr) = &action.link_param {
        let evaluated = evaluate_expr(expr, read, steps)?;
        evaluated
            .as_str()
            .ok_or("Prototype linkParam expression must return string")?
            .to_string()
    } else if let Some(url) = &action.url {
        url.clone()
    } else {
        return Err("Invalid or unsafe prototype link URL".into());
    };
    crate::prototype::normalize_safe_prototype_url(&raw)
        .ok_or_else(|| "Invalid or unsafe prototype link URL".into())
}

/// Select the winning action list for an `if` / `else if` / `else` conditional action.
pub fn select_conditional_actions<'a, F>(
    action: &'a Action,
    read: &F,
    steps: &mut usize,
) -> Result<&'a [Action], String>
where
    F: Fn(&str) -> Result<Value, String>,
{
    let cond = action
        .expression
        .as_ref()
        .ok_or("Prototype if requires expression")?;
    if evaluate_expr(cond, read, steps)?
        .as_bool()
        .ok_or("Prototype if requires boolean")?
    {
        return Ok(action.then_actions.as_deref().unwrap_or(&[]));
    }
    for branch in &action.else_if_branches {
        if evaluate_expr(&branch.condition, read, steps)?
            .as_bool()
            .ok_or("Prototype if requires boolean")?
        {
            return Ok(&branch.actions);
        }
    }
    Ok(action.else_actions.as_deref().unwrap_or(&[]))
}

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Num(f64),
    Str(String),
    Bool(bool),
    Ident(String),
    LParen,
    RParen,
    Comma,
    QMark,
    Colon,
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Bang,
    EqEq,
    NotEq,
    Lt,
    Lte,
    Gt,
    Gte,
    AndAnd,
    OrOr,
}

fn tokenize_expr(input: &str) -> Result<Vec<Tok>, String> {
    if input.len() > 4096 {
        return Err("Prototype expression exceeds length limit".into());
    }
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if out.len() >= MAX_EXPR_NODES * 2 {
            return Err("Prototype expression depth/node budget".into());
        }
        match b {
            b'(' => { out.push(Tok::LParen); i += 1; }
            b')' => { out.push(Tok::RParen); i += 1; }
            b',' => { out.push(Tok::Comma); i += 1; }
            b'?' => { out.push(Tok::QMark); i += 1; }
            b':' => { out.push(Tok::Colon); i += 1; }
            b'+' => { out.push(Tok::Plus); i += 1; }
            b'-' => { out.push(Tok::Minus); i += 1; }
            b'*' => { out.push(Tok::Star); i += 1; }
            b'/' => { out.push(Tok::Slash); i += 1; }
            b'%' => { out.push(Tok::Percent); i += 1; }
            b'!' if i + 1 < bytes.len() && bytes[i + 1] == b'=' => { out.push(Tok::NotEq); i += 2; }
            b'!' => { out.push(Tok::Bang); i += 1; }
            b'=' if i + 1 < bytes.len() && bytes[i + 1] == b'=' => { out.push(Tok::EqEq); i += 2; }
            b'<' if i + 1 < bytes.len() && bytes[i + 1] == b'=' => { out.push(Tok::Lte); i += 2; }
            b'<' => { out.push(Tok::Lt); i += 1; }
            b'>' if i + 1 < bytes.len() && bytes[i + 1] == b'=' => { out.push(Tok::Gte); i += 2; }
            b'>' => { out.push(Tok::Gt); i += 1; }
            b'&' if i + 1 < bytes.len() && bytes[i + 1] == b'&' => { out.push(Tok::AndAnd); i += 2; }
            b'|' if i + 1 < bytes.len() && bytes[i + 1] == b'|' => { out.push(Tok::OrOr); i += 2; }
            b'"' | b'\'' => {
                let quote = b;
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < bytes.len() {
                    let ch = input[i..].chars().next().ok_or("Invalid UTF-8")?;
                    i += ch.len_utf8();
                    if ch as u32 == u32::from(quote) {
                        closed = true;
                        break;
                    }
                    if ch == '\\' {
                        let esc = input[i..].chars().next().ok_or("Unterminated string escape")?;
                        i += esc.len_utf8();
                        match esc {
                            'n' => s.push('\n'),
                            'r' => s.push('\r'),
                            't' => s.push('\t'),
                            '\\' => s.push('\\'),
                            '"' => s.push('"'),
                            '\'' => s.push('\''),
                            other => s.push(other),
                        }
                    } else {
                        s.push(ch);
                    }
                }
                if !closed {
                    return Err("Unterminated string literal".into());
                }
                out.push(Tok::Str(s));
            }
            b'0'..=b'9' => {
                let start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i < bytes.len() && bytes[i] == b'.' {
                    i += 1;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                let n = input[start..i]
                    .parse::<f64>()
                    .map_err(|_| "Invalid number literal".to_string())?;
                if !n.is_finite() || n.abs() > 1e12 {
                    return Err("Prototype scalar exceeds finite number/string limits".into());
                }
                out.push(Tok::Num(n));
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                let start = i;
                while i < bytes.len()
                    && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'_' | b'-' | b':'))
                {
                    i += 1;
                }
                let ident = &input[start..i];
                match ident {
                    "true" => out.push(Tok::Bool(true)),
                    "false" => out.push(Tok::Bool(false)),
                    _ => out.push(Tok::Ident(ident.to_string())),
                }
            }
            _ => return Err("Unexpected character in prototype expression".into()),
        }
    }
    Ok(out)
}

struct ExprParser {
    tokens: Vec<Tok>,
    pos: usize,
    nodes: usize,
}

impl ExprParser {
    fn peek(&self) -> Option<&Tok> {
        self.tokens.get(self.pos)
    }
    fn bump(&mut self) -> Option<Tok> {
        let tok = self.tokens.get(self.pos)?.clone();
        self.pos += 1;
        Some(tok)
    }
    fn count(&mut self, depth: usize) -> Result<(), String> {
        self.nodes += 1;
        if depth > MAX_EXPR_DEPTH || self.nodes > MAX_EXPR_NODES {
            return Err("Prototype expression depth/node budget".into());
        }
        Ok(())
    }
    fn parse_ternary(&mut self, depth: usize) -> Result<Expr, String> {
        self.count(depth)?;
        let cond = self.parse_or(depth + 1)?;
        if self.peek() == Some(&Tok::QMark) {
            self.bump();
            let then_expr = self.parse_ternary(depth + 1)?;
            if self.bump() != Some(Tok::Colon) {
                return Err("Expected ':' in ternary expression".into());
            }
            let else_expr = self.parse_ternary(depth + 1)?;
            Ok(Expr::Ternary {
                cond: Box::new(cond),
                then_expr: Box::new(then_expr),
                else_expr: Box::new(else_expr),
            })
        } else {
            Ok(cond)
        }
    }
    fn parse_or(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_and(depth)?;
        while self.peek() == Some(&Tok::OrOr) {
            self.bump();
            self.count(depth)?;
            let right = self.parse_and(depth)?;
            left = Expr::Binary {
                op: "or".into(),
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }
    fn parse_and(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_eq(depth)?;
        while self.peek() == Some(&Tok::AndAnd) {
            self.bump();
            self.count(depth)?;
            let right = self.parse_eq(depth)?;
            left = Expr::Binary {
                op: "and".into(),
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }
    fn parse_eq(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_cmp(depth)?;
        while matches!(self.peek(), Some(Tok::EqEq | Tok::NotEq)) {
            let op = if self.bump() == Some(Tok::EqEq) { "eq" } else { "ne" };
            self.count(depth)?;
            let right = self.parse_cmp(depth)?;
            left = Expr::Binary {
                op: op.into(),
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }
    fn parse_cmp(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_add(depth)?;
        while matches!(self.peek(), Some(Tok::Lt | Tok::Lte | Tok::Gt | Tok::Gte)) {
            let op = match self.bump() {
                Some(Tok::Lt) => "lt",
                Some(Tok::Lte) => "lte",
                Some(Tok::Gt) => "gt",
                _ => "gte",
            };
            self.count(depth)?;
            let right = self.parse_add(depth)?;
            left = Expr::Binary {
                op: op.into(),
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }
    fn parse_add(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_mul(depth)?;
        while matches!(self.peek(), Some(Tok::Plus | Tok::Minus)) {
            let is_plus = self.bump() == Some(Tok::Plus);
            self.count(depth)?;
            let right = self.parse_mul(depth)?;
            let op = if is_plus {
                let is_str_expr = |e: &Expr| {
                    matches!(e, Expr::Literal { value: Value::String(_) })
                        || matches!(e, Expr::Unary { op, .. } if op == "stringify")
                        || matches!(e, Expr::Binary { op, .. } if op == "concat")
                };
                if is_str_expr(&left) || is_str_expr(&right) {
                    "concat"
                } else {
                    "add"
                }
            } else {
                "subtract"
            };
            left = Expr::Binary {
                op: op.into(),
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }
    fn parse_mul(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_unary(depth)?;
        while matches!(self.peek(), Some(Tok::Star | Tok::Slash | Tok::Percent)) {
            let op = match self.bump() {
                Some(Tok::Star) => "multiply",
                Some(Tok::Slash) => "divide",
                _ => "mod",
            };
            self.count(depth)?;
            let right = self.parse_unary(depth)?;
            left = Expr::Binary {
                op: op.into(),
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }
    fn parse_unary(&mut self, depth: usize) -> Result<Expr, String> {
        match self.peek() {
            Some(Tok::Bang) => {
                self.bump();
                self.count(depth)?;
                Ok(Expr::Unary {
                    op: "not".into(),
                    arg: Box::new(self.parse_unary(depth + 1)?),
                })
            }
            Some(Tok::Minus) => {
                self.bump();
                self.count(depth)?;
                Ok(Expr::Unary {
                    op: "negate".into(),
                    arg: Box::new(self.parse_unary(depth + 1)?),
                })
            }
            _ => self.parse_primary(depth),
        }
    }
    fn parse_primary(&mut self, depth: usize) -> Result<Expr, String> {
        self.count(depth)?;
        match self.bump() {
            Some(Tok::Num(n)) => Ok(Expr::Literal { value: json!(n) }),
            Some(Tok::Str(s)) => Ok(Expr::Literal {
                value: Value::String(s),
            }),
            Some(Tok::Bool(b)) => Ok(Expr::Literal {
                value: Value::Bool(b),
            }),
            Some(Tok::Ident(name)) => {
                if self.peek() == Some(&Tok::LParen) {
                    self.bump();
                    let mut args = Vec::new();
                    if self.peek() != Some(&Tok::RParen) {
                        loop {
                            args.push(self.parse_ternary(depth + 1)?);
                            if self.peek() == Some(&Tok::Comma) {
                                self.bump();
                            } else {
                                break;
                            }
                        }
                    }
                    if self.bump() != Some(Tok::RParen) {
                        return Err("Expected ')' after function arguments".into());
                    }
                    if name == "stringify" {
                        if args.len() != 1 {
                            return Err("Prototype function arity mismatch".into());
                        }
                        return Ok(Expr::Unary {
                            op: "stringify".into(),
                            arg: Box::new(args.remove(0)),
                        });
                    }
                    if !matches!(
                        name.as_str(),
                        "round" | "floor" | "ceil" | "abs" | "min" | "max" | "length"
                    ) {
                        return Err("Unknown prototype function".into());
                    }
                    Ok(Expr::Call { func: name, args })
                } else {
                    Ok(Expr::Variable { id: name })
                }
            }
            Some(Tok::LParen) => {
                let inner = self.parse_ternary(depth + 1)?;
                if self.bump() != Some(Tok::RParen) {
                    return Err("Expected ')'".into());
                }
                Ok(inner)
            }
            _ => Err("Unexpected token in prototype expression".into()),
        }
    }
}

/// Parse a bounded expression string (supporting `%`, `round`/`floor`/`ceil`/`abs`/`min`/`max`/`length`,
/// ternary, arithmetic, comparisons, and boolean logic) into a typed `Expr` AST.
pub fn parse_expr(input: &str) -> Result<Expr, String> {
    let tokens = tokenize_expr(input)?;
    if tokens.is_empty() {
        return Err("Empty prototype expression".into());
    }
    let mut parser = ExprParser {
        tokens,
        pos: 0,
        nodes: 0,
    };
    let expr = parser.parse_ternary(0)?;
    if parser.pos != parser.tokens.len() {
        return Err("Trailing tokens in prototype expression".into());
    }
    Ok(expr)
}

pub fn validate_actions(
    doc: &Document,
    actions: &[Action],
    depth: usize,
    nodes: &mut usize,
) -> Result<(), String> {
    if actions.len() > 32 || depth > MAX_EXPR_DEPTH {
        return Err("Prototype action depth/list budget".into());
    }
    for a in actions {
        *nodes += 1;
        if *nodes > MAX_EXPR_NODES {
            return Err("Prototype action node budget".into());
        }
        let advanced = a.kind == "if"
            || a.expression.is_some()
            || a.then_actions.is_some()
            || a.else_actions.is_some()
            || !a.else_if_branches.is_empty()
            || a.link_param.is_some();
        if advanced && doc.schema_version < 15 {
            return Err("Prototype logic requires schema 15".into());
        }
        if a.kind == "if" {
            let expr = a
                .expression
                .as_ref()
                .ok_or("Prototype if requires expression")?;
            if expression_type(doc, expr, 0, nodes)? != "boolean" {
                return Err("Prototype if requires boolean".into());
            }
            validate_actions(
                doc,
                a.then_actions
                    .as_deref()
                    .ok_or("Prototype if requires thenActions")?,
                depth + 1,
                nodes,
            )?;
            if a.else_if_branches.len() > MAX_ELSE_IF_BRANCHES {
                return Err("Prototype action depth/list budget".into());
            }
            for branch in &a.else_if_branches {
                *nodes += 1;
                if *nodes > MAX_EXPR_NODES {
                    return Err("Prototype action node budget".into());
                }
                if expression_type(doc, &branch.condition, 0, nodes)? != "boolean" {
                    return Err("Prototype if requires boolean".into());
                }
                validate_actions(doc, &branch.actions, depth + 1, nodes)?;
            }
            validate_actions(
                doc,
                a.else_actions
                    .as_deref()
                    .ok_or("Prototype if requires elseActions")?,
                depth + 1,
                nodes,
            )?;
        } else {
            if a.then_actions.is_some()
                || a.else_actions.is_some()
                || !a.else_if_branches.is_empty()
            {
                return Err("Branches require if action".into());
            }
            if let Some(link_expr) = &a.link_param {
                if a.kind != "open-link" {
                    return Err("Prototype linkParam requires open-link action".into());
                }
                if expression_type(doc, link_expr, 0, nodes)? != "string" {
                    return Err("Prototype linkParam expression must return string".into());
                }
                if let Expr::Literal { value } = link_expr
                    && !value
                        .as_str()
                        .is_some_and(crate::prototype::valid_prototype_link_url)
                {
                    return Err("Invalid or unsafe prototype link URL".into());
                }
            }
            if let Some(e) = &a.expression {
                if a.kind != "set-variable" || a.value.is_some() {
                    return Err("Expression requires assignment without literal value".into());
                }
                let id = a
                    .target_variable
                    .as_deref()
                    .or_else(|| a.target_variable_data.as_ref()?.get("id")?.as_str())
                    .or(a.target.as_deref())
                    .ok_or("Missing prototype variable")?;
                let variable = doc
                    .design_system
                    .as_ref()
                    .and_then(|s| s.variables.get(id))
                    .ok_or("Missing prototype variable")?;
                let expr_t = expression_type(doc, e, 0, nodes)?;
                if expr_t != variable.kind
                    && !(variable.kind == "color" && expr_t == "string")
                    && !(variable.kind == "timing" && expr_t == "number")
                {
                    return Err("Prototype assignment expression type mismatch".into());
                }
                if variable.kind == "color"
                    && expr_t == "string"
                    && let Expr::Literal { value } = e
                    && let Some(color) = value.as_str()
                    && crate::color::pixel(doc.color_management, color, 1.).is_err()
                {
                    return Err("Prototype value type mismatch".into());
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn document(action: Value) -> Document {
        serde_json::from_value(json!({"schemaVersion":15,"id":"d","name":"Logic","pages":[{"id":"p","name":"P","background":"#fff","children":["a"]}],"nodes":{"a":{"id":"a","kind":"frame","width":10,"height":10}},"designSystem":{"collections":{"c":{"name":"C","modes":["m"],"defaultMode":"m"}},"variables":{"count":{"name":"Count","collection":"c","kind":"number","values":{"m":0}}}},"prototype":{"interactions":{"a":[{"trigger":"click","actions":[action]}]}}})).unwrap()
    }
    fn branch() -> Value {
        json!({"kind":"if","expression":{"kind":"literal","value":true},"thenActions":[{"kind":"set-variable","target":"count","expression":{"kind":"binary","op":"add","left":{"kind":"variable","id":"count"},"right":{"kind":"literal","value":1}}}],"elseActions":[]})
    }
    #[test]
    fn nested_logic_roundtrip_and_schema_gate() {
        let d = document(branch());
        assert!(crate::prototype::validate(&d).is_ok());
        let loaded: Document = serde_json::from_str(&serde_json::to_string(&d).unwrap()).unwrap();
        assert_eq!(loaded.prototype, d.prototype);
        let bytes = crate::binfmt::encode(&d);
        let reopened = crate::binfmt::decode(&bytes).unwrap();
        assert_eq!(reopened.prototype, d.prototype);
        assert!(crate::prototype::validate(&reopened).is_ok());
        let mut legacy = d.clone();
        legacy.schema_version = 14;
        assert!(
            crate::prototype::validate(&legacy)
                .unwrap_err()
                .contains("schema 15")
        );
    }
    #[test]
    fn unselected_bad_types_and_unknown_ids_fail() {
        let mut a = branch();
        a["thenActions"][0]["expression"] = json!({"kind":"literal","value":false});
        assert!(
            crate::prototype::validate(&document(a))
                .unwrap_err()
                .contains("type")
        );
        let mut a = branch();
        a["thenActions"][0]["expression"] = json!({"kind":"variable","id":"missing"});
        assert!(crate::prototype::validate(&document(a)).is_err());
    }
    #[test]
    fn finite_scalar_depth_and_action_limits() {
        for value in [json!(1e13), json!("x".repeat(4097)), json!(null)] {
            let a = json!({"kind":"set-variable","target":"count","expression":{"kind":"literal","value":value}});
            assert!(crate::prototype::validate(&document(a)).is_err());
        }
        let mut a = branch();
        for _ in 0..18 {
            a = json!({"kind":"if","expression":{"kind":"literal","value":true},"thenActions":[a],"elseActions":[]});
        }
        assert!(crate::prototype::validate(&document(a)).is_err());
        let mut a = branch();
        a["thenActions"] = json!(vec![json!({"kind":"back"}); 33]);
        assert!(crate::prototype::validate(&document(a)).is_err());
    }
    #[test]
    fn unknown_ast_fields_and_ops_fail() {
        let mut a = branch();
        a["expression"]["source"] = json!("alert(1)");
        assert!(serde_json::from_value::<Action>(a).is_err());
        let a = json!({"kind":"set-variable","target":"count","expression":{"kind":"binary","op":"eval","left":{"kind":"literal","value":1},"right":{"kind":"literal","value":2}}});
        assert!(crate::prototype::validate(&document(a)).is_err());
    }

    #[test]
    fn modulo_and_math_string_functions_validate_parse_and_evaluate() {
        let mut doc = document(json!({"kind": "back"}));
        doc.design_system.as_mut().unwrap().variables.insert(
            "label".into(),
            serde_json::from_value(json!({
                "name": "Label",
                "collection": "c",
                "kind": "string",
                "values": { "m": "hello 😀" }
            }))
            .unwrap(),
        );
        let read = |id: &str| -> Result<Value, String> {
            match id {
                "count" => Ok(json!(10.0)),
                "label" => Ok(json!("hello 😀")),
                _ => Err("missing".into()),
            }
        };

        let mod_expr = parse_expr("count % 3").unwrap();
        assert_eq!(expression_type(&doc, &mod_expr, 0, &mut 0).unwrap(), "number");
        assert_eq!(evaluate_expr(&mod_expr, &read, &mut 0).unwrap(), json!(1.0));

        // Fail closed on modulo by zero
        let mod_zero = parse_expr("count % 0").unwrap();
        assert_eq!(
            evaluate_expr(&mod_zero, &read, &mut 0).unwrap_err(),
            "Prototype modulo by zero"
        );

        // Built-in pure functions
        assert_eq!(evaluate_expr(&parse_expr("round(3.6)").unwrap(), &read, &mut 0).unwrap(), json!(4.0));
        assert_eq!(evaluate_expr(&parse_expr("round(-2.5)").unwrap(), &read, &mut 0).unwrap(), json!(-3.0));
        assert_eq!(evaluate_expr(&parse_expr("floor(3.9)").unwrap(), &read, &mut 0).unwrap(), json!(3.0));
        assert_eq!(evaluate_expr(&parse_expr("ceil(3.1)").unwrap(), &read, &mut 0).unwrap(), json!(4.0));
        assert_eq!(evaluate_expr(&parse_expr("abs(-9.5)").unwrap(), &read, &mut 0).unwrap(), json!(9.5));
        assert_eq!(evaluate_expr(&parse_expr("min(count, 4)").unwrap(), &read, &mut 0).unwrap(), json!(4.0));
        assert_eq!(evaluate_expr(&parse_expr("max(count, 25)").unwrap(), &read, &mut 0).unwrap(), json!(25.0));
        assert_eq!(evaluate_expr(&parse_expr("length(label)").unwrap(), &read, &mut 0).unwrap(), json!(7.0));

        let composed = parse_expr("min(round(count % 4 + 2.6), length(label))").unwrap();
        assert_eq!(expression_type(&doc, &composed, 0, &mut 0).unwrap(), "number");
        assert_eq!(evaluate_expr(&composed, &read, &mut 0).unwrap(), json!(5.0));

        // Invalid arity, wrong type, unknown function fail closed
        assert!(expression_type(&doc, &Expr::Call { func: "length".into(), args: vec![Expr::Literal { value: json!(1) }] }, 0, &mut 0).is_err());
        assert!(expression_type(&doc, &Expr::Call { func: "min".into(), args: vec![Expr::Literal { value: json!(1) }] }, 0, &mut 0).is_err());
        assert!(expression_type(&doc, &Expr::Call { func: "eval".into(), args: vec![] }, 0, &mut 0).is_err());
        assert!(parse_expr("eval(1)").is_err());
    }

    #[test]
    fn else_if_chain_and_dynamic_open_link_validate_and_evaluate_fail_closed() {
        let mut doc = document(json!({"kind": "back"}));
        let vars = &mut doc.design_system.as_mut().unwrap().variables;
        vars.insert(
            "slug".into(),
            serde_json::from_value(json!({
                "name": "Slug",
                "collection": "c",
                "kind": "string",
                "values": { "m": "docs" }
            }))
            .unwrap(),
        );
        let chain: Action = serde_json::from_value(json!({
            "kind": "if",
            "expression": { "kind": "binary", "op": "eq", "left": { "kind": "variable", "id": "count" }, "right": { "kind": "literal", "value": 1 } },
            "thenActions": [{ "kind": "back" }],
            "elseIf": [
                {
                    "condition": { "kind": "binary", "op": "eq", "left": { "kind": "variable", "id": "count" }, "right": { "kind": "literal", "value": 2 } },
                    "actions": [{ "kind": "close-overlay" }]
                }
            ],
            "elseActions": [{
                "kind": "open-link",
                "linkParam": {
                    "kind": "binary",
                    "op": "concat",
                    "left": { "kind": "literal", "value": "https://example.com/" },
                    "right": { "kind": "variable", "id": "slug" }
                }
            }]
        }))
        .unwrap();
        doc.prototype.as_mut().unwrap().interactions.get_mut("a").unwrap()[0].actions = vec![chain.clone()];
        assert!(crate::prototype::validate(&doc).is_ok());

        let selected_1 = select_conditional_actions(&chain, &|_| Ok(json!(1.0)), &mut 0).unwrap();
        assert_eq!(selected_1[0].kind, "back");
        let selected_2 = select_conditional_actions(&chain, &|_| Ok(json!(2.0)), &mut 0).unwrap();
        assert_eq!(selected_2[0].kind, "close-overlay");
        let selected_else = select_conditional_actions(&chain, &|_| Ok(json!(9.0)), &mut 0).unwrap();
        assert_eq!(selected_else[0].kind, "open-link");
        let url = evaluate_open_link_url(&selected_else[0], &|_| Ok(json!("guide")), &mut 0).unwrap();
        assert_eq!(url, "https://example.com/guide");

        // Dynamic unsafe scheme fails closed at runtime
        let unsafe_action: Action = serde_json::from_value(json!({
            "kind": "open-link",
            "linkParam": { "kind": "variable", "id": "slug" }
        }))
        .unwrap();
        for bad in ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd"] {
            assert_eq!(
                evaluate_open_link_url(&unsafe_action, &|_| Ok(json!(bad)), &mut 0).unwrap_err(),
                "Invalid or unsafe prototype link URL"
            );
        }

        // Static unsafe scheme literal in linkParam fails validation
        let mut static_bad = doc.clone();
        static_bad.prototype.as_mut().unwrap().interactions.get_mut("a").unwrap()[0].actions = vec![
            serde_json::from_value(json!({
                "kind": "open-link",
                "linkParam": { "kind": "literal", "value": "javascript:alert(1)" }
            }))
            .unwrap(),
        ];
        assert!(crate::prototype::validate(&static_bad).is_err());
    }
}
