//! Grid addresses are persisted separately from credentials.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use url::Url;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedServer {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
pub struct SavedServers {
    pub entries: Vec<SavedServer>,
}

impl SavedServers {
    pub fn load(path: &Path) -> Result<Self, String> {
        let contents = match fs::read(path) {
            Ok(contents) => contents,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            Err(error) => return Err(format!("Could not read saved servers: {error}")),
        };
        let saved: Self =
            serde_json::from_slice(&contents).map_err(|_| "Saved server list is invalid.")?;
        let mut clean = Self::default();
        for entry in saved.entries.into_iter().rev() {
            clean.remember(&entry.url)?;
            clean.entries[0].username = entry.username;
        }
        Ok(clean)
    }

    /// Canonical addresses prevent separate entries for equivalent grid URLs.
    pub fn remember(&mut self, url: &str) -> Result<(), String> {
        let url = normalize_server_url(url)?;
        let username = self
            .entries
            .iter()
            .find(|entry| entry.url == url)
            .and_then(|entry| entry.username.clone());
        self.entries.retain(|entry| entry.url != url);
        self.entries.insert(0, SavedServer { url, username });
        Ok(())
    }

    /// Remember a non-secret login name for this grid without persisting credentials.
    pub fn remember_username(&mut self, url: &str, username: &str) -> Result<(), String> {
        self.remember(url)?;
        self.entries[0].username = Some(username.to_owned());
        Ok(())
    }

    pub fn username(&self, url: &str) -> Option<&str> {
        let url = normalize_server_url(url).ok()?;
        self.entries
            .iter()
            .find(|entry| entry.url == url)?
            .username
            .as_deref()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create settings folder: {error}"))?;
        }
        let contents = serde_json::to_vec_pretty(self).map_err(|error| error.to_string())?;
        let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&temporary, contents)
            .map_err(|error| format!("Could not save server list: {error}"))?;
        fs::rename(&temporary, path)
            .map_err(|error| format!("Could not replace server list: {error}"))
    }
}

/// A grid URL includes its deployment path. Insecure transport is local-development only.
pub fn normalize_server_url(input: &str) -> Result<String, String> {
    if input.len() > 4096 {
        return Err("Server URL is too long.".into());
    }
    let mut url = Url::parse(input.trim())
        .map_err(|_| "Enter a full grid URL, such as https://example.com/grid/.".to_owned())?;
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Server URL must contain only the grid address and path.".into());
    }
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("Use an HTTPS grid URL. HTTP is supported for localhost testing.".into()),
    }
    let mut path = url.path().to_owned();
    if !path.ends_with('/') {
        path.push('/');
    }
    url.set_path(&path);
    Ok(url.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_grid_path_without_losing_the_mount() {
        assert_eq!(
            normalize_server_url(" HTTPS://Example.com/ttgrid ").unwrap(),
            "https://example.com/ttgrid/"
        );
        assert_eq!(
            normalize_server_url("http://localhost:8765/").unwrap(),
            "http://localhost:8765/"
        );
        for input in [
            "http://example.com/",
            "https://user:pass@example.com",
            "https://example.com/?token=secret",
            "https://example.com/#fragment",
            "file:///tmp/a",
        ] {
            assert!(normalize_server_url(input).is_err(), "{input}");
        }
    }

    #[test]
    fn remembers_each_grid_separately_and_without_credentials() {
        let mut servers = SavedServers::default();
        servers.remember("https://example.com/grid").unwrap();
        servers.remember("https://example.com/other").unwrap();
        servers.remember("https://EXAMPLE.com/grid/").unwrap();
        assert_eq!(servers.entries.len(), 2);
        assert_eq!(servers.entries[0].url, "https://example.com/grid/");
        assert!(
            serde_json::to_string(&servers)
                .unwrap()
                .contains("https://example.com/grid/")
        );
    }

    #[test]
    fn saved_order_survives_restart_and_replace() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("servers.json");
        let mut servers = SavedServers::load(&path).unwrap();
        assert!(servers.entries.is_empty());
        servers.remember("https://example.com/first").unwrap();
        servers.remember("https://example.com/second").unwrap();
        servers.save(&path).unwrap();
        let mut loaded = SavedServers::load(&path).unwrap();
        assert_eq!(loaded.entries, servers.entries);
        loaded.remember("https://example.com/third").unwrap();
        loaded.save(&path).unwrap();
        assert_eq!(SavedServers::load(&path).unwrap().entries, loaded.entries);
    }

    #[test]
    fn login_names_survive_reordering_and_restart_with_grid_scoping() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("servers.json");
        let mut servers = SavedServers::default();
        servers
            .remember_username("https://example.com/first", "alice")
            .unwrap();
        servers
            .remember_username("https://example.com/second", "bob")
            .unwrap();
        servers.remember("https://EXAMPLE.com/first/").unwrap();
        servers.save(&path).unwrap();
        let loaded = SavedServers::load(&path).unwrap();
        assert_eq!(loaded.username("https://example.com/first"), Some("alice"));
        assert_eq!(loaded.username("https://example.com/second"), Some("bob"));
        assert_eq!(loaded.username("https://example.com/third"), None);
        assert_eq!(loaded.entries[0].url, "https://example.com/first/");
        let contents = fs::read_to_string(&path).unwrap();
        assert!(!contents.contains("password"));
        assert!(!contents.contains("token"));
    }
}
