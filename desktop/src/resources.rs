use serde::Deserialize;
use std::{sync::mpsc, time::Duration};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum HelpDocument {
    Commands,
    Piano,
    Changelog,
}

impl HelpDocument {
    pub fn title(self) -> &'static str {
        match self {
            Self::Commands => "Commands",
            Self::Piano => "Piano commands",
            Self::Changelog => "Changelog",
        }
    }

    fn filename(self) -> &'static str {
        match self {
            Self::Commands => "help.json",
            Self::Piano => "piano.json",
            Self::Changelog => "changelog.json",
        }
    }

    pub fn bundled(self) -> String {
        let source = match self {
            Self::Commands => include_str!("../../client/public/help.json"),
            Self::Piano => include_str!("../../client/public/piano.json"),
            Self::Changelog => include_str!("../../client/public/changelog.json"),
        };
        self.render(source).expect("valid bundled Help document")
    }

    fn render(self, source: &str) -> Option<String> {
        let body = match self {
            Self::Commands | Self::Piano => command_document(source)?,
            Self::Changelog => change_document(source)?,
        };
        (!body.trim().is_empty()).then_some(body)
    }

    fn fetch(self, grid: &str) -> Option<String> {
        let url = url::Url::parse(grid).ok()?.join(self.filename()).ok()?;
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(4)))
            .build()
            .into();
        let mut response = agent.get(url.as_str()).call().ok()?;
        if !response.status().is_success() {
            return None;
        }
        let source = response
            .body_mut()
            .with_config()
            .limit(1024 * 1024)
            .read_to_string()
            .ok()?;
        self.render(&source)
    }
}

pub struct HelpRequest {
    pub kind: HelpDocument,
    grid: String,
    result: mpsc::Receiver<String>,
}

impl HelpRequest {
    pub fn start(grid: &str, kind: HelpDocument) -> Self {
        let (sender, result) = mpsc::channel();
        let url = grid.to_owned();
        std::thread::spawn(move || {
            let body = kind.fetch(&url).unwrap_or_else(|| kind.bundled());
            let _ = sender.send(body);
        });
        Self {
            kind,
            grid: grid.into(),
            result,
        }
    }

    pub fn belongs_to(&self, grid: Option<&str>) -> bool {
        grid == Some(self.grid.as_str())
    }

    pub fn poll(&self) -> Option<String> {
        match self.result.try_recv() {
            Ok(body) => Some(body),
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => Some(self.kind.bundled()),
        }
    }
}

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

fn command_document(source: &str) -> Option<String> {
    let doc: Document<CommandSection> = serde_json::from_str(source).ok()?;
    Some(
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
            .join("\r\n\r\n"),
    )
}

fn change_document(source: &str) -> Option<String> {
    let doc: Document<ChangeSection> = serde_json::from_str(source).ok()?;
    Some(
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
            .join("\r\n\r\n"),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn shared_documents_are_readable() {
        use super::HelpDocument::*;
        assert!(Commands.bundled().contains("Alt+1"));
        assert!(!Piano.bundled().is_empty());
        assert!(Changelog.bundled().contains("November 30, 2026"));
    }

    #[test]
    fn grid_document_uses_base_path_and_scoped_result() {
        use super::*;
        use std::io::{BufRead, BufReader, Write};
        let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let grid = format!("http://{}/custom/", socket.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = socket.accept().unwrap();
            let request = BufReader::new(stream.try_clone().unwrap())
                .lines()
                .next()
                .unwrap()
                .unwrap();
            assert_eq!(request, "GET /custom/help.json HTTP/1.1");
            let body = r#"{"sections":[{"title":"Grid help","items":[]}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            )
            .unwrap();
        });
        let request = HelpRequest::start(&grid, HelpDocument::Commands);
        assert!(!request.belongs_to(Some("https://another.example/")));
        assert_eq!(
            request.result.recv_timeout(Duration::from_secs(6)).unwrap(),
            "Grid help"
        );
        handle.join().unwrap();
        assert!(HelpDocument::Commands.render("bad document").is_none());
    }
}
