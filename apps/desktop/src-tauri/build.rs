fn main() {
    // The one command the UI may call (#32): tray_counts. Listing it makes Tauri generate the
    // `allow-tray-counts` permission, and capabilities/signal-ui.json grants only that one to
    // the page signald serves.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["tray_counts"])),
    )
    .expect("failed to run tauri-build");
}
