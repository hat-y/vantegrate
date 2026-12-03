// Re-embed migrations when a file under backend/migrations changes.
fn main() {
    println!("cargo:rerun-if-changed=../../migrations");
}
