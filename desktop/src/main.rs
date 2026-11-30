#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod input_audio;
mod resources;
use chatgrid::sound;
mod ui;
mod updates;
mod voice;

fn main() {
    ui::run();
}
