//! Generates the TypeScript IPC bindings from the command registry.

use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/lib/bindings.ts");
    rametto_lib::export_bindings(&path)?;
    println!("generated {}", path.display());
    Ok(())
}
