//! Desktop releases come from ChatGrid's distribution channel, independent of the connected grid.
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    process::Command,
    sync::mpsc,
    time::Duration,
};

const REPO: &str = "https://github.com/jage9/chat_grid";
const FEED: &str = "https://api.github.com/repos/jage9/chat_grid/releases?per_page=100";
const MAX_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Deserialize)]
struct Entry {
    tag_name: String,
    prerelease: bool,
    draft: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    digest: Option<String>,
    size: u64,
}

pub struct Release {
    pub version: String,
    digest: [u8; 32],
    size: u64,
}

pub struct UpdateCheck {
    result: mpsc::Receiver<Result<Option<Release>, String>>,
    pub manual: bool,
}

impl UpdateCheck {
    pub fn start(manual: bool) -> Self {
        let (sender, result) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = sender.send(check());
        });
        Self { result, manual }
    }

    pub fn poll(&self, idle: bool) -> Option<Result<Option<Release>, String>> {
        if !self.manual && !idle {
            return None;
        }
        match self.result.try_recv() {
            Ok(result) => Some(result),
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => Some(Err("Update check interrupted.".into())),
        }
    }
}

fn latest(entries: Vec<Entry>, current: &Version) -> Result<Option<Release>, String> {
    let Some((version, entry)) = entries
        .into_iter()
        .filter(|e| !e.prerelease && !e.draft)
        .filter_map(|e| {
            Some((
                Version::parse(e.tag_name.strip_prefix("windows-v")?).ok()?,
                e,
            ))
        })
        .filter(|(v, _)| v > current && v.pre.is_empty() && v.build.is_empty())
        .max_by(|a, b| a.0.cmp(&b.0))
    else {
        return Ok(None);
    };
    let asset = entry
        .assets
        .into_iter()
        .find(|a| a.name == filename(&version.to_string()))
        .ok_or("The Windows release has no installer.")?;
    let digest = asset
        .digest
        .as_deref()
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or("The installer has no valid SHA-256 digest.")?;
    if !(1..=MAX_BYTES).contains(&asset.size) {
        return Err("Unexpected installer size.".into());
    }
    let digest =
        std::array::from_fn(|i| u8::from_str_radix(&digest[2 * i..2 * i + 2], 16).unwrap());
    Ok(Some(Release {
        version: version.to_string(),
        digest,
        size: asset.size,
    }))
}

fn filename(version: &str) -> String {
    format!("ChatGrid-{version}-windows-x64.exe")
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(120)))
        .user_agent(concat!("ChatGrid/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

pub fn check() -> Result<Option<Release>, String> {
    let entries = agent()
        .get(FEED)
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .with_config()
        .limit(4 * 1024 * 1024)
        .read_json()
        .map_err(|e| e.to_string())?;
    latest(entries, &Version::parse(env!("CARGO_PKG_VERSION")).unwrap())
}

impl Release {
    fn copy_verified(&self, reader: impl Read, writer: &mut impl Write) -> Result<(), String> {
        let mut reader = reader.take(self.size + 1);
        let mut hash = Sha256::new();
        let mut buf = [0; 65536];
        let mut len = 0;
        loop {
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            hash.update(&buf[..n]);
            len += n as u64;
        }
        if len != self.size || hash.finalize().as_slice() != self.digest {
            return Err("Installer verification failed.".into());
        }
        Ok(())
    }

    pub fn install(&self) -> Result<(), String> {
        let name = filename(&self.version);
        let url = format!("{REPO}/releases/download/windows-v{}/{name}", self.version);
        let dir = tempfile::Builder::new()
            .prefix("ChatGrid-update-")
            .tempdir()
            .map_err(|e| e.to_string())?;
        let path = dir.path().join(name);
        let mut response = agent().get(url).call().map_err(|e| e.to_string())?;
        let partial = path.with_extension("part");
        let mut file = std::fs::File::create_new(&partial).map_err(|e| e.to_string())?;
        self.copy_verified(response.body_mut().as_reader(), &mut file)?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(partial, &path).map_err(|e| e.to_string())?;
        launch_installer(&path).map_err(|e| e.to_string())?;
        let _ = dir.keep();
        Ok(())
    }
}

#[cfg(windows)]
fn launch_installer(path: &std::path::Path) -> std::io::Result<()> {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn GetProcessTimes(
            process: *mut c_void,
            creation: *mut u64,
            exit: *mut u64,
            kernel: *mut u64,
            user: *mut u64,
        ) -> i32;
    }
    let (mut creation, mut exit, mut kernel, mut user) = (0, 0, 0, 0);
    // FILETIME contains two little-endian u32 values. The creation time lets setup
    // distinguish this process from a later process that reuses the same PID.
    let ok = unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut creation,
            &mut exit,
            &mut kernel,
            &mut user,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Command::new(path)
        .arg(format!("/UPDATEPID={}", std::process::id()))
        .arg(format!("/UPDATESTART={creation}"))
        .spawn()?;
    Ok(())
}

#[cfg(not(windows))]
fn launch_installer(_: &std::path::Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Windows is required to install this update.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn startup_preserves_the_result_until_idle_or_explicitly_requested() {
        let (sender, result) = mpsc::channel();
        let mut check = UpdateCheck {
            result,
            manual: false,
        };
        sender.send(Ok(None)).unwrap();
        assert!(check.poll(false).is_none());
        check.manual = true;
        assert!(matches!(check.poll(false), Some(Ok(None))));

        check.manual = false;
        sender.send(Err("Offline".into())).unwrap();
        assert!(matches!(check.poll(true), Some(Err(_))));
    }
    #[test]
    fn checks_the_actual_download_before_making_it_executable() {
        let bytes = b"expected installer";
        let release = Release {
            version: "1.0.0".into(),
            digest: Sha256::digest(bytes).into(),
            size: bytes.len() as u64,
        };
        let mut written = Vec::new();
        release
            .copy_verified(bytes.as_slice(), &mut written)
            .unwrap();
        assert_eq!(written, bytes);
        for invalid in [
            b"changed! installer".as_slice(),
            b"expected",
            b"expected installer extra",
        ] {
            assert!(release.copy_verified(invalid, &mut Vec::new()).is_err());
        }
    }
    #[test]
    fn selects_verified_newer_desktop_channel_only() {
        let entry = |tag: &str, digest: Option<String>| Entry {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: vec![Asset {
                name: filename("0.2.0"),
                size: 100,
                digest,
            }],
        };
        let current = Version::new(0, 1, 0);
        assert!(
            latest(
                vec![entry("v4.0.0", None), entry("windows-v0.1.0", None)],
                &current
            )
            .unwrap()
            .is_none()
        );
        assert!(latest(vec![entry("windows-v0.2.0", None)], &current).is_err());
        let release = latest(
            vec![entry(
                "windows-v0.2.0",
                Some(format!("sha256:{}", "ac".repeat(32))),
            )],
            &current,
        )
        .unwrap()
        .unwrap();
        assert_eq!(release.version, "0.2.0");
    }
}
