fn main() {
    println!("cargo:rerun-if-changed=src/rtc/bridge.cpp");
    cc::Build::new()
        .cpp(true)
        .file("src/rtc/bridge.cpp")
        .include("src/rtc/high_level_api/include")
        .flag("/std:c++17")
        .flag("/EHsc")
        .warnings(false)
        .compile("fluent_rtc");
    println!("cargo:rerun-if-changed=src/logo.cpp");
    println!("cargo:rustc-link-lib=dwmapi");
    cc::Build::new()
        .cpp(true)
        .file("src/logo.cpp")
        .flag("/std:c++17")
        .compile("fluent_logo");
    println!("cargo:rerun-if-changed=src/legacy-seal.cpp");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let source = std::env::current_dir().unwrap().join("src/legacy-seal.cpp");
    let status = cc::Build::new()
        .cpp(true)
        .get_compiler()
        .to_command()
        .current_dir(out)
        .args(["/nologo", "/std:c++17", "/LD", "/EHsc", "/MT", "/O2"])
        .arg(source)
        .args(["/link", "crypt32.lib", "/OUT:seal.node"])
        .status()
        .expect("compile Windows migration adapter");
    assert!(status.success(), "Windows migration adapter build failed");
    tauri_build::build()
}
