// No console window behind Signal's own in a release build.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    signal_desktop::run();
}
