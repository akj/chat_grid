use std::collections::VecDeque;

const CAPACITY: usize = 300;

#[derive(Clone, Copy)]
pub(super) enum Review {
    Previous,
    Next,
    First,
    Last,
}

impl Review {
    pub fn from_key(key: char, shift: bool) -> Option<Self> {
        match (key, shift) {
            (',', false) => Some(Self::Previous),
            ('.', false) => Some(Self::Next),
            ('<', _) | (',', true) => Some(Self::First),
            ('>', _) | ('.', true) => Some(Self::Last),
            _ => None,
        }
    }
}

#[derive(Default)]
pub(super) struct Messages {
    lines: VecDeque<String>,
    cursor: usize,
}

impl Messages {
    pub(super) fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    pub fn push(&mut self, line: &str) {
        if self.lines.len() == CAPACITY {
            self.lines.pop_front();
        }
        self.lines.push_back(line.to_owned());
        self.cursor = self.lines.len() - 1;
    }

    pub fn review(&mut self, target: Review) -> Option<(&str, bool)> {
        let last = self.lines.len().checked_sub(1)?;
        self.cursor = match target {
            Review::First => 0,
            Review::Last => last,
            Review::Previous => self.cursor.saturating_sub(1),
            Review::Next => (self.cursor + 1).min(last),
        };
        let boundary = matches!(target, Review::Previous | Review::Next)
            && (self.cursor == 0 || self.cursor == last);
        Some((&self.lines[self.cursor], boundary))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_history_uses_web_cursor_and_boundary_rules() {
        let mut messages = Messages::default();
        assert!(messages.review(Review::Last).is_none());
        for i in 0..=CAPACITY {
            messages.push(&i.to_string());
        }
        assert_eq!(messages.review(Review::First), Some(("1", false)));
        assert_eq!(messages.review(Review::Previous), Some(("1", true)));
        assert_eq!(messages.review(Review::Next), Some(("2", false)));
        messages.push("incoming private message");
        assert_eq!(messages.review(Review::Previous), Some(("300", false)));
        assert_eq!(
            messages.review(Review::Next),
            Some(("incoming private message", true))
        );
        assert_eq!(
            messages.review(Review::Last),
            Some(("incoming private message", false))
        );
    }
}
