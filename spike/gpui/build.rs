fn main() {
    println!("cargo:rerun-if-changed=measure.m");
    if cfg!(feature = "measure") {
        let object = format!("{}/measure.o", std::env::var("OUT_DIR").unwrap());
        assert!(
            std::process::Command::new("clang")
                .args(["-O2", "-fobjc-arc", "-c", "measure.m", "-o", &object])
                .status()
                .unwrap()
                .success()
        );
        println!("cargo:rustc-link-arg={object}");
    }
}
