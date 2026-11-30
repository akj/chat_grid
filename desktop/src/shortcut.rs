//! Spoken key names share the browser's punctuation vocabulary.
use std::{collections::BTreeMap, sync::OnceLock};

/// Describe one character while preserving unknown characters and ordinary words.
pub fn describe_character(character: &str) -> &str {
    static NAMES: OnceLock<BTreeMap<String, String>> = OnceLock::new();
    NAMES
        .get_or_init(|| {
            serde_json::from_str(include_str!("../../client/src/input/characterNames.json"))
                .expect("checked-in character names")
        })
        .get(character)
        .map(String::as_str)
        .unwrap_or(character)
}

/// Format a shortcut for a menu, retaining modifier names and matching key spelling.
pub fn format_shortcut(shortcut: &str) -> String {
    shortcut
        .split('+')
        .map(|token| describe_character(token.trim()))
        .collect::<Vec<_>>()
        .join("+")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spoken_punctuation_preserves_modifiers_and_ordinary_labels() {
        assert_eq!(format_shortcut("Shift+,"), "Shift+comma");
        assert_eq!(format_shortcut("'"), "apostrophe");
        assert_eq!(format_shortcut("Shift+A"), "Shift+A");
        assert_eq!(describe_character("__proto__"), "__proto__");
    }
}
