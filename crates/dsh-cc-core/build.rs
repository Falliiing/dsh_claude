fn main() {
    // Each MinGW build may use a different temporary Node import directory.
    // Refresh this crate's link search even when napi's own build is cached.
    println!("cargo:rerun-if-env-changed=LIBNODE_PATH");
    if let Some(dir) = std::env::var_os("LIBNODE_PATH") {
        println!(
            "cargo:rustc-link-search=native={}",
            std::path::Path::new(&dir).display()
        );
    }
    napi_build::setup();
}
