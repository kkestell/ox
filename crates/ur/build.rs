//! Embeds the build identifier passed by `make bundle`.

fn main() {
    println!("cargo::rerun-if-env-changed=UR_BUILD_ID");
    let id = std::env::var("UR_BUILD_ID").unwrap_or_else(|_| "dev".to_owned());
    println!("cargo::rustc-env=UR_BUILD_ID={id}");
}
