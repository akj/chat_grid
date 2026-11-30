//! Reservations follow actual decoder lifetimes, including stopped sources awaiting cleanup.
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
const MAX_BYTES: usize = 128 * 1024 * 1024;
#[derive(Clone, Default)]
pub(super) struct Budget(Arc<AtomicUsize>);
pub(super) struct Reservation {
    used: Arc<AtomicUsize>,
    bytes: usize,
}
impl Budget {
    pub fn reserve(&self, bytes: usize) -> Option<Reservation> {
        self.0
            .try_update(Ordering::AcqRel, Ordering::Acquire, |used| {
                used.checked_add(bytes).filter(|total| *total <= MAX_BYTES)
            })
            .ok()?;
        Some(Reservation {
            used: self.0.clone(),
            bytes,
        })
    }
}
impl Drop for Reservation {
    fn drop(&mut self) {
        self.used.fetch_sub(self.bytes, Ordering::AcqRel);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retiring_a_decoder_does_not_release_its_bytes_until_it_actually_drops() {
        let budget = Budget::default();
        let old = budget.reserve(MAX_BYTES).unwrap();
        let next = budget.clone();
        assert!(next.reserve(1).is_none());
        drop(old);
        assert!(next.reserve(MAX_BYTES).is_some());
    }
}
