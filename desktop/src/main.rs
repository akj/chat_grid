#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod resources;
mod sound;
mod ui;
mod updates;

fn main() {
    ui::run();
}
