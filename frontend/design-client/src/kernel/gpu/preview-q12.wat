;; Two owners share a private per-frame memory. Byte 0 is an atomic block
;; cursor, bytes 4..63 pad the header, pixels start at 64. No document state.
(module
  (import "env" "memory" (memory 1 257 shared))
  (func $straight (param $v i32) (param $a i32) (result i32)
    (if (i32.eqz (local.get $a)) (then (return (i32.const 0))))
    (if (i32.ge_u (local.get $v) (local.get $a)) (then (return (i32.const 255))))
    (i32.div_u
      (i32.add (i32.mul (local.get $v) (i32.const 510)) (local.get $a))
      (i32.mul (local.get $a) (i32.const 2))))
  (func (export "resolve") (param $end i32) (result i32)
    (local $at i32) (local $limit i32) (local $a i32) (local $done i32)
    (if (i32.or (i32.and (local.get $end) (i32.const 3))
        (i32.gt_u (local.get $end) (i32.shl (memory.size) (i32.const 16))))
        (then unreachable))
    (loop $batch
      (local.set $at (i32.atomic.rmw.add (i32.const 0) (i32.const 16384)))
      (if (i32.ge_u (local.get $at) (local.get $end)) (then (return (local.get $done))))
      (local.set $limit (i32.add (local.get $at) (i32.const 16384)))
      (if (i32.gt_u (local.get $limit) (local.get $end)) (then (local.set $limit (local.get $end))))
      (local.set $done (i32.add (local.get $done) (i32.sub (local.get $limit) (local.get $at))))
      (loop $pixel
        (local.set $a (i32.load8_u offset=3 (local.get $at)))
        (i32.store8 (local.get $at) (call $straight (i32.load8_u (local.get $at)) (local.get $a)))
        (i32.store8 offset=1 (local.get $at) (call $straight (i32.load8_u offset=1 (local.get $at)) (local.get $a)))
        (i32.store8 offset=2 (local.get $at) (call $straight (i32.load8_u offset=2 (local.get $at)) (local.get $a)))
        (local.set $at (i32.add (local.get $at) (i32.const 4)))
        (br_if $pixel (i32.lt_u (local.get $at) (local.get $limit))))
      (br $batch))
    unreachable))
