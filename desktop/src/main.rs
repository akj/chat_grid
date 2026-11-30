#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod resources;
use chatgrid::sound;
mod ui;
mod updates;

fn main() {
    ui::run();
}
