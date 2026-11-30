use serde::Deserialize;

#[derive(Deserialize)]
struct Document<T> {
    sections: Vec<T>,
}
#[derive(Deserialize)]
struct CommandSection {
    title: String,
    items: Vec<Command>,
}
#[derive(Deserialize)]
struct Command {
    keys: String,
    description: String,
}
#[derive(Deserialize)]
struct ChangeSection {
    date: String,
    items: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Change {
    Text(String),
    Credit { text: String, thanks: String },
}

pub fn commands() -> String {
    command_document(include_str!("../../client/public/help.json"))
}

pub fn piano_commands() -> String {
    command_document(include_str!("../../client/public/piano.json"))
}

fn command_document(source: &str) -> String {
    let doc: Document<CommandSection> = serde_json::from_str(source).expect("valid shared help");
    doc.sections
        .into_iter()
        .map(|s| {
            let mut lines = vec![s.title];
            lines.extend(
                s.items
                    .into_iter()
                    .map(|c| format!("{}: {}", c.keys, c.description)),
            );
            lines.join("\r\n")
        })
        .collect::<Vec<_>>()
        .join("\r\n\r\n")
}

pub fn changelog() -> String {
    let doc: Document<ChangeSection> =
        serde_json::from_str(include_str!("../../client/public/changelog.json"))
            .expect("valid shared changelog");
    doc.sections
        .into_iter()
        .map(|s| {
            let mut lines = vec![s.date];
            lines.extend(s.items.into_iter().map(|entry| match entry {
                Change::Text(text) => text,
                Change::Credit { text, thanks } => format!("{text} Thanks @{thanks}."),
            }));
            lines.join("\r\n")
        })
        .collect::<Vec<_>>()
        .join("\r\n\r\n")
}

#[cfg(test)]
mod tests {
    #[test]
    fn shared_documents_are_readable() {
        assert!(super::commands().contains("Alt+1"));
        assert!(super::changelog().contains("November 30, 2026"));
    }
}
