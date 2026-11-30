use std::{env, fs, io, path::Path};

fn list(dir: &Path, root: &Path, names: &mut Vec<String>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            list(&path, root, names)?;
        } else if path.extension().is_some_and(|ext| ext == "ogg") {
            names.push(
                path.strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .replace('\\', "/"),
            );
        }
    }
    Ok(())
}

fn main() -> io::Result<()> {
    embed_manifest::embed_manifest(embed_manifest::new_manifest("ChatGrid.Windows"))
        .expect("embed the Windows common-controls manifest");
    let root = Path::new("../client/public/sounds");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut names = Vec::new();
    list(root, root, &mut names)?;
    names.sort();
    let mut output = String::from("static SOUNDS: &[(&str, &[u8])] = &[\n");
    for name in names {
        let path = format!("/../client/public/sounds/{name}");
        output.push_str(&format!(
            "({name:?}, include_bytes!(concat!(env!(\"CARGO_MANIFEST_DIR\"), {path:?}))),\n"
        ));
    }
    output.push_str("];\n");
    fs::write(
        Path::new(&env::var_os("OUT_DIR").unwrap()).join("sounds.rs"),
        output,
    )
}
