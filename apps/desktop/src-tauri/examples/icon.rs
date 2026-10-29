//! Writes the tray mark as a PNG: `cargo run --example icon -- <out.png> [size] [working] [needs]
//! [offline]`. `pnpm icons` feeds the 1024 px one to `tauri icon` for the app's icons.

use std::fs::File;
use std::io::BufWriter;

use signal_desktop::glyph::{render, Mark};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let out = args
        .first()
        .expect("usage: icon <out.png> [size] [working] [needs] [offline]");
    let num = |i: usize, d: u32| args.get(i).and_then(|s| s.parse().ok()).unwrap_or(d);
    let size = num(1, 1024);
    let mark = Mark {
        working: num(2, 1),
        needs: num(3, 0),
        live: args.get(4).map(|s| s != "offline").unwrap_or(true),
    };
    let file = BufWriter::new(File::create(out).expect("can't create the PNG"));
    let mut png = png::Encoder::new(file, size, size);
    png.set_color(png::ColorType::Rgba);
    png.set_depth(png::BitDepth::Eight);
    png.write_header()
        .and_then(|mut w| w.write_image_data(&render(mark, size)))
        .expect("can't write the PNG");
}
