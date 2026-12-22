#[derive(Clone)]
enum PsToken {
    Num(f64),
    Bool(bool),
    Op(String),
    Proc(Vec<PsToken>),
}

fn tokenize_ps_type4(bytes: &[u8]) -> Option<Vec<PsToken>> {
    let text = std::str::from_utf8(bytes).ok()?;
    let raw_bytes = text.as_bytes();
    let mut pos = 0usize;
    let mut stack: Vec<Vec<PsToken>> = vec![Vec::new()];
    let mut tokens_seen = 0usize;
    while pos < raw_bytes.len() {
        let b = raw_bytes[pos];
        if b.is_ascii_whitespace() {
            pos += 1;
            continue;
        }
        if b == b'%' {
            while pos < raw_bytes.len() && raw_bytes[pos] != b'\n' && raw_bytes[pos] != b'\r' {
                pos += 1;
            }
            continue;
        }
        tokens_seen += 1;
        if tokens_seen > 1024 {
            return None;
        }
        if b == b'{' {
            if stack.len() >= 16 {
                return None;
            }
            stack.push(Vec::new());
            pos += 1;
            continue;
        }
        if b == b'}' {
            if stack.len() <= 1 {
                return None;
            }
            let proc_tokens = stack.pop()?;
            stack.last_mut()?.push(PsToken::Proc(proc_tokens));
            pos += 1;
            continue;
        }
        let start = pos;
        while pos < raw_bytes.len()
            && !raw_bytes[pos].is_ascii_whitespace()
            && !matches!(raw_bytes[pos], b'{' | b'}' | b'%')
        {
            pos += 1;
        }
        let word = &text[start..pos];
        let tok = if word == "true" {
            PsToken::Bool(true)
        } else if word == "false" {
            PsToken::Bool(false)
        } else if let Ok(v) = word.parse::<f64>()
            && v.is_finite()
        {
            PsToken::Num(v)
        } else {
            PsToken::Op(word.to_owned())
        };
        stack.last_mut()?.push(tok);
    }
    if stack.len() != 1 {
        return None;
    }
    let root = stack.pop()?;
    if root.len() == 1
        && let PsToken::Proc(inner) = &root[0]
    {
        Some(inner.clone())
    } else {
        Some(root)
    }
}

#[derive(Clone)]
enum PsVal {
    Num(f64),
    Bool(bool),
    Proc(Vec<PsToken>),
}

pub(super) fn eval_ps_type4_function(bytes: &[u8], inputs: &[f64]) -> Option<Vec<f64>> {
    let tokens = tokenize_ps_type4(bytes)?;
    let mut stack: Vec<PsVal> = inputs.iter().copied().map(PsVal::Num).collect();
    let mut steps = 0usize;
    fn run(tokens: &[PsToken], stack: &mut Vec<PsVal>, steps: &mut usize) -> Option<()> {
        for tok in tokens {
            *steps += 1;
            if *steps > 2048 || stack.len() > 64 {
                return None;
            }
            match tok {
                PsToken::Num(v) => stack.push(PsVal::Num(*v)),
                PsToken::Bool(b) => stack.push(PsVal::Bool(*b)),
                PsToken::Proc(p) => stack.push(PsVal::Proc(p.clone())),
                PsToken::Op(op) => {
                    let pop_num = |s: &mut Vec<PsVal>| -> Option<f64> {
                        match s.pop()? {
                            PsVal::Num(v) if v.is_finite() => Some(v),
                            _ => None,
                        }
                    };
                    match op.as_str() {
                        "dup" => {
                            let top = stack.last()?.clone();
                            stack.push(top);
                        }
                        "exch" => {
                            let b = stack.pop()?;
                            let a = stack.pop()?;
                            stack.push(b);
                            stack.push(a);
                        }
                        "pop" => {
                            stack.pop()?;
                        }
                        "index" => {
                            let n = pop_num(stack)?.trunc() as isize;
                            if n < 0 || (n as usize) >= stack.len() {
                                return None;
                            }
                            let idx = stack.len() - 1 - (n as usize);
                            let v = stack[idx].clone();
                            stack.push(v);
                        }
                        "copy" => {
                            let n = pop_num(stack)?.trunc() as isize;
                            if n < 0 || (n as usize) > stack.len() {
                                return None;
                            }
                            let n = n as usize;
                            let start = stack.len() - n;
                            let slice: Vec<PsVal> = stack[start..].to_vec();
                            stack.extend(slice);
                        }
                        "roll" => {
                            let j = pop_num(stack)?.trunc() as isize;
                            let n = pop_num(stack)?.trunc() as isize;
                            if n < 0 || (n as usize) > stack.len() {
                                return None;
                            }
                            let n = n as usize;
                            if n > 0 {
                                let start = stack.len() - n;
                                let shift = j.rem_euclid(n as isize) as usize;
                                stack[start..].rotate_right(shift);
                            }
                        }
                        "add" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a + b));
                        }
                        "sub" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a - b));
                        }
                        "mul" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a * b));
                        }
                        "div" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            if b == 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a / b));
                        }
                        "idiv" => {
                            let b = pop_num(stack)?.trunc() as i64;
                            let a = pop_num(stack)?.trunc() as i64;
                            if b == 0 {
                                return None;
                            }
                            stack.push(PsVal::Num((a / b) as f64));
                        }
                        "mod" => {
                            let b = pop_num(stack)?.trunc() as i64;
                            let a = pop_num(stack)?.trunc() as i64;
                            if b == 0 {
                                return None;
                            }
                            stack.push(PsVal::Num((a % b) as f64));
                        }
                        "neg" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(-a));
                        }
                        "abs" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.abs()));
                        }
                        "ceiling" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.ceil()));
                        }
                        "floor" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.floor()));
                        }
                        "round" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num((a + 0.5).floor()));
                        }
                        "truncate" | "cvi" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.trunc()));
                        }
                        "cvr" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a));
                        }
                        "sqrt" => {
                            let a = pop_num(stack)?;
                            if a < 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a.sqrt()));
                        }
                        "exp" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            let r = a.powf(b);
                            if !r.is_finite() {
                                return None;
                            }
                            stack.push(PsVal::Num(r));
                        }
                        "ln" => {
                            let a = pop_num(stack)?;
                            if a <= 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a.ln()));
                        }
                        "log" => {
                            let a = pop_num(stack)?;
                            if a <= 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a.log10()));
                        }
                        "sin" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.to_radians().sin()));
                        }
                        "cos" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.to_radians().cos()));
                        }
                        "atan" => {
                            let den = pop_num(stack)?;
                            let num = pop_num(stack)?;
                            let mut deg = num.atan2(den).to_degrees();
                            if deg < 0. {
                                deg += 360.;
                            }
                            stack.push(PsVal::Num(deg));
                        }
                        "min" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.min(b)));
                        }
                        "max" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.max(b)));
                        }
                        "eq" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool((a - b).abs() <= 1e-12));
                        }
                        "ne" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool((a - b).abs() > 1e-12));
                        }
                        "gt" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a > b));
                        }
                        "ge" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a >= b));
                        }
                        "lt" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a < b));
                        }
                        "le" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a <= b));
                        }
                        "not" => match stack.pop()? {
                            PsVal::Bool(b) => stack.push(PsVal::Bool(!b)),
                            PsVal::Num(v) => stack.push(PsVal::Num((!(v.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "and" => match (stack.pop()?, stack.pop()?) {
                            (PsVal::Bool(b), PsVal::Bool(a)) => stack.push(PsVal::Bool(a && b)),
                            (PsVal::Num(b), PsVal::Num(a)) => stack
                                .push(PsVal::Num(((a.trunc() as i64) & (b.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "or" => match (stack.pop()?, stack.pop()?) {
                            (PsVal::Bool(b), PsVal::Bool(a)) => stack.push(PsVal::Bool(a || b)),
                            (PsVal::Num(b), PsVal::Num(a)) => stack
                                .push(PsVal::Num(((a.trunc() as i64) | (b.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "xor" => match (stack.pop()?, stack.pop()?) {
                            (PsVal::Bool(b), PsVal::Bool(a)) => stack.push(PsVal::Bool(a ^ b)),
                            (PsVal::Num(b), PsVal::Num(a)) => stack
                                .push(PsVal::Num(((a.trunc() as i64) ^ (b.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "if" => {
                            let PsVal::Proc(then_proc) = stack.pop()? else {
                                return None;
                            };
                            let PsVal::Bool(cond) = stack.pop()? else {
                                return None;
                            };
                            if cond {
                                run(&then_proc, stack, steps)?;
                            }
                        }
                        "ifelse" => {
                            let PsVal::Proc(else_proc) = stack.pop()? else {
                                return None;
                            };
                            let PsVal::Proc(then_proc) = stack.pop()? else {
                                return None;
                            };
                            let PsVal::Bool(cond) = stack.pop()? else {
                                return None;
                            };
                            if cond {
                                run(&then_proc, stack, steps)?;
                            } else {
                                run(&else_proc, stack, steps)?;
                            }
                        }
                        _ => return None,
                    }
                }
            }
        }
        Some(())
    }
    run(&tokens, &mut stack, &mut steps)?;
    let mut out = Vec::with_capacity(stack.len());
    for val in stack {
        match val {
            PsVal::Num(v) if v.is_finite() => out.push(v),
            _ => return None,
        }
    }
    Some(out)
}
