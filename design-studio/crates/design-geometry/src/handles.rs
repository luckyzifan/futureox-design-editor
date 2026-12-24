//! Generational handle arena shared by the graph, tile and snapshot APIs.
//!
//! Handles stay plain `u32` values across the wasm boundary so the JS side can
//! hold them cheaply; stale handles are rejected instead of aliasing freed
//! slots. Layout: index in the low 24 bits, generation in the high 8 bits.
use std::fmt;

pub const INVALID: u32 = 0;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Handle(u32);

impl Handle {
    pub const fn from_raw(raw: u32) -> Self {
        Handle(raw)
    }
    pub const fn raw(self) -> u32 {
        self.0
    }
    pub const fn is_valid(self) -> bool {
        self.0 != INVALID
    }
}

impl fmt::Debug for Handle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_valid() {
            write!(f, "Handle({}, gen {})", self.0 & 0xff_ff_ff, self.0 >> 24)
        } else {
            write!(f, "Handle(INVALID)")
        }
    }
}

#[derive(Clone)]
struct Slot<T> {
    generation: u8,
    live: bool,
    value: Option<T>,
}

/// Arena handing out generational handles; frees bump the generation so a
/// recycled index never validates an old handle.
/// Maintains an `O(1)` live counter and a compact `u64` occupancy bitset
/// (512 slots per 64B cache line, TAOCP Vol. 4A §7.1.3) so sparse handle
/// scans skip 64 dead slots per cycle using `trailing_zeros` / `w &= w - 1`.
pub struct Arena<T> {
    slots: Vec<Slot<T>>,
    live_bits: Vec<u64>,
    live_count: usize,
    free: Vec<u32>,
}

impl<T> Default for Arena<T> {
    fn default() -> Self {
        Arena {
            slots: Vec::new(),
            live_bits: Vec::new(),
            live_count: 0,
            free: Vec::new(),
        }
    }
}

impl<T> Arena<T> {
    pub fn alloc(&mut self, value: T) -> Handle {
        let index = match self.free.pop() {
            Some(index) => {
                let idx = index as usize;
                let slot = &mut self.slots[idx];
                slot.live = true;
                slot.value = Some(value);
                slot.generation += 1;
                self.live_bits[idx >> 6] |= 1u64 << (idx & 63);
                self.live_count += 1;
                (index & 0xff_ff_ff) | ((slot.generation as u32) << 24)
            }
            None => {
                let idx = self.slots.len();
                let index = idx as u32;
                debug_assert!(index < 0x80_00_00, "handle index space exhausted");
                self.slots.push(Slot {
                    generation: 1,
                    live: true,
                    value: Some(value),
                });
                let word_idx = idx >> 6;
                if word_idx >= self.live_bits.len() {
                    self.live_bits.push(0);
                }
                self.live_bits[word_idx] |= 1u64 << (idx & 63);
                self.live_count += 1;
                index | (1 << 24)
            }
        };
        Handle::from_raw(index)
    }

    pub fn free(&mut self, handle: Handle) -> Option<T> {
        let (index, generation) = split(handle);
        let slot = self.slots.get_mut(index)?;
        if !slot.live || slot.generation != generation {
            return None;
        }
        slot.live = false;
        self.live_bits[index >> 6] &= !(1u64 << (index & 63));
        self.live_count -= 1;
        let value = slot.value.take();
        // Exhausted slots are retired; wrapping would resurrect stale handles.
        if slot.generation < u8::MAX {
            self.free.push(index as u32);
        }
        value
    }

    pub fn get(&self, handle: Handle) -> Option<&T> {
        let (index, generation) = split(handle);
        let slot = self.slots.get(index)?;
        if slot.live && slot.generation == generation {
            slot.value.as_ref()
        } else {
            None
        }
    }

    pub fn get_mut(&mut self, handle: Handle) -> Option<&mut T> {
        let (index, generation) = split(handle);
        let slot = self.slots.get_mut(index)?;
        if slot.live && slot.generation == generation {
            slot.value.as_mut()
        } else {
            None
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.live_count
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.live_count == 0
    }

    pub fn handles(&self) -> impl Iterator<Item = Handle> + '_ {
        HandleBitIter {
            slots: &self.slots,
            bits: &self.live_bits,
            word_idx: 0,
            current_word: self.live_bits.first().copied().unwrap_or(0),
            remaining: self.live_count,
        }
    }
}

struct HandleBitIter<'a, T> {
    slots: &'a [Slot<T>],
    bits: &'a [u64],
    word_idx: usize,
    current_word: u64,
    remaining: usize,
}

impl<T> Iterator for HandleBitIter<'_, T> {
    type Item = Handle;

    #[inline]
    fn next(&mut self) -> Option<Handle> {
        if self.remaining == 0 {
            return None;
        }
        while self.current_word == 0 {
            self.word_idx += 1;
            if self.word_idx >= self.bits.len() {
                return None;
            }
            self.current_word = self.bits[self.word_idx];
        }
        let bit = self.current_word.trailing_zeros() as usize;
        self.current_word &= self.current_word - 1;
        self.remaining -= 1;
        let index = (self.word_idx << 6) | bit;
        let generation = self.slots[index].generation;
        Some(Handle::from_raw(
            (index as u32 & 0xff_ff_ff) | ((generation as u32) << 24),
        ))
    }

    #[inline]
    fn size_hint(&self) -> (usize, Option<usize>) {
        (self.remaining, Some(self.remaining))
    }
}

impl<T> ExactSizeIterator for HandleBitIter<'_, T> {}

fn split(handle: Handle) -> (usize, u8) {
    let raw = handle.raw();
    ((raw & 0xff_ff_ff) as usize, (raw >> 24) as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alloc_get_free() {
        let mut arena = Arena::default();
        let a = arena.alloc(10u32);
        let b = arena.alloc(20u32);
        assert_eq!(arena.get(a), Some(&10));
        assert_eq!(arena.get(b), Some(&20));
        assert_eq!(arena.free(a), Some(10));
        assert_eq!(arena.get(a), None);
        assert_eq!(arena.len(), 1);
    }

    #[test]
    fn stale_handles_rejected_after_recycle() {
        let mut arena = Arena::default();
        let a = arena.alloc(1u8);
        arena.free(a);
        let b = arena.alloc(2u8);
        assert_ne!(a, b, "recycled slot must carry a new generation");
        assert_eq!(arena.get(a), None, "old handle must not see the new value");
        assert_eq!(arena.get(b), Some(&2));
    }

    #[test]
    fn invalid_handle_is_falsy() {
        assert!(!Handle::from_raw(INVALID).is_valid());
        assert!(Handle::from_raw(INVALID | (1 << 24)).is_valid());
    }
    #[test]
    fn generations_never_wrap_back_to_a_stale_handle() {
        let mut arena = Arena::default();
        let first = arena.alloc(1);
        let mut current = first;
        for _ in 0..1000 {
            arena.free(current);
            current = arena.alloc(2);
            assert!(arena.get(first).is_none());
        }
    }
}
