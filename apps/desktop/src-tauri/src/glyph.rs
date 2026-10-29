//! The tray icon, drawn rather than shipped (#32). One mark in Glass colors: a beacon (a dot under
//! two arcs) on a dark plate. The dot is lime while an agent is working and cyan while none is;
//! an amber badge carries the number that needs Chris; with the line to signald down the whole
//! mark goes grey. It is drawn by distance per sample, 4×4 samples a pixel, so the same code
//! makes the 32 px tray icon and the 1024 px source for the app icons.

/// What the icon shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mark {
    pub working: u32,
    pub needs: u32,
    pub live: bool,
}

type Rgb = [f32; 3];

const fn hex(c: u32) -> Rgb {
    [
        ((c >> 16) & 0xff) as f32 / 255.0,
        ((c >> 8) & 0xff) as f32 / 255.0,
        (c & 0xff) as f32 / 255.0,
    ]
}

// apps/web/src/styles/tokens.css
const GROUND: Rgb = hex(0x03060b);
const GROUND_GLOW: Rgb = hex(0x0b1a26);
const SIGNAL: Rgb = hex(0x5ce1ff);
const LIVE: Rgb = hex(0xb6ff5c);
const ATTENTION: Rgb = hex(0xff9f43);
const MUTED: Rgb = hex(0x7f96ab);

/// 3×5 digits for the badge, a row a nibble (top bit is the left column). `+` is index 10.
const DIGITS: [[u8; 5]; 11] = [
    [7, 5, 5, 5, 7],
    [2, 6, 2, 2, 7],
    [7, 1, 7, 4, 7],
    [7, 1, 3, 1, 7],
    [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7],
    [7, 4, 7, 5, 7],
    [7, 1, 1, 1, 1],
    [7, 5, 7, 5, 7],
    [7, 5, 7, 1, 7],
    [0, 2, 7, 2, 0],
];

/// Coverage of a shape at signed distance `d` (negative inside), `aa` wide at the edge.
fn cover(d: f32, aa: f32) -> f32 {
    (0.5 - d / aa).clamp(0.0, 1.0)
}

fn rounded_rect(x: f32, y: f32, inset: f32, r: f32) -> f32 {
    let h = 0.5 - inset - r;
    let qx = (x - 0.5).abs() - h;
    let qy = (y - 0.5).abs() - h;
    let outside = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
    outside + qx.max(qy).min(0.0) - r
}

/// An arc of a ring around (cx, cy), `half` radians either side of straight up.
fn arc(x: f32, y: f32, cx: f32, cy: f32, radius: f32, width: f32, half: f32) -> f32 {
    let (dx, dy) = (x - cx, y - cy);
    let angle = dx.atan2(-dy).abs();
    if angle <= half {
        ((dx * dx + dy * dy).sqrt() - radius).abs() - width / 2.0
    } else {
        // Round caps: the distance to the nearer end. The arc is symmetric, so fold x over.
        let (ex, ey) = (radius * half.sin(), -radius * half.cos());
        ((dx.abs() - ex).powi(2) + (dy - ey).powi(2)).sqrt() - width / 2.0
    }
}

fn circle(x: f32, y: f32, cx: f32, cy: f32, r: f32) -> f32 {
    ((x - cx).powi(2) + (y - cy).powi(2)).sqrt() - r
}

/// Whether (x, y) falls on a lit cell of `glyph`, drawn in a box `h` tall centred on (cx, cy).
fn on_digit(x: f32, y: f32, glyph: usize, cx: f32, cy: f32, h: f32) -> bool {
    let cell = h / 5.0;
    let (left, top) = (cx - cell * 1.5, cy - h / 2.0);
    let (col, row) = ((x - left) / cell, (y - top) / cell);
    if !(0.0..3.0).contains(&col) || !(0.0..5.0).contains(&row) {
        return false;
    }
    DIGITS[glyph][row as usize] & (4 >> col as usize) != 0
}

fn mix(under: [f32; 4], color: Rgb, alpha: f32) -> [f32; 4] {
    // Straight "over" onto a premultiplied accumulator.
    let a = alpha.clamp(0.0, 1.0);
    [
        color[0] * a + under[0] * (1.0 - a),
        color[1] * a + under[1] * (1.0 - a),
        color[2] * a + under[2] * (1.0 - a),
        a + under[3] * (1.0 - a),
    ]
}

fn grey(c: Rgb, live: bool) -> Rgb {
    if live {
        return c;
    }
    let l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    let m = 0.35 + 0.65 * l;
    [m * MUTED[0], m * MUTED[1], m * MUTED[2]]
}

/// One sample of the mark at (x, y) in the unit square; `aa` is the edge width in those units.
fn sample(m: Mark, x: f32, y: f32, aa: f32) -> [f32; 4] {
    let mut px = [0.0f32; 4];
    let live = m.live;

    // The plate: a lit-from-above ground with a thin cyan edge.
    let plate = rounded_rect(x, y, 0.035, 0.2);
    let glow = (1.0 - ((x - 0.45).powi(2) + (y - 0.3).powi(2)).sqrt() * 1.6).clamp(0.0, 1.0);
    let ground = [
        GROUND[0] + (GROUND_GLOW[0] - GROUND[0]) * glow,
        GROUND[1] + (GROUND_GLOW[1] - GROUND[1]) * glow,
        GROUND[2] + (GROUND_GLOW[2] - GROUND[2]) * glow,
    ];
    px = mix(px, ground, cover(plate, aa));
    let edge = plate.abs() - 0.016;
    px = mix(px, grey(SIGNAL, live), cover(edge, aa) * 0.6);

    // The beacon: two arcs over a dot, centred a little low so the arcs have room.
    let (cx, cy) = (0.5, 0.6);
    let half = 0.92;
    let arcs = grey(SIGNAL, live);
    px = mix(
        px,
        arcs,
        cover(arc(x, y, cx, cy, 0.17, 0.07, half), aa) * 0.95,
    );
    px = mix(
        px,
        arcs,
        cover(arc(x, y, cx, cy, 0.3, 0.07, half), aa) * 0.6,
    );
    let dot = grey(if m.working > 0 { LIVE } else { SIGNAL }, live);
    // A soft halo round the dot while something works.
    if m.working > 0 && live {
        let halo = circle(x, y, cx, cy, 0.0);
        px = mix(
            px,
            LIVE,
            ((0.2 - halo) / 0.2).clamp(0.0, 1.0).powi(2) * 0.35,
        );
    }
    px = mix(px, dot, cover(circle(x, y, cx, cy, 0.085), aa));

    // The badge: what needs Chris, amber, bottom right, cut out of the plate by a ground ring.
    if m.needs > 0 {
        let (bx, by, br) = (0.785, 0.785, 0.205);
        px = mix(px, GROUND, cover(circle(x, y, bx, by, br + 0.04), aa));
        px = mix(
            px,
            grey(ATTENTION, live),
            cover(circle(x, y, bx, by, br), aa),
        );
        let glyph = if m.needs > 9 { 10 } else { m.needs as usize };
        if on_digit(x, y, glyph, bx, by, 0.22) {
            px = mix(px, GROUND, 1.0);
        }
    }
    px
}

/// The mark as straight-alpha RGBA, `size` × `size`.
pub fn render(m: Mark, size: u32) -> Vec<u8> {
    const SS: u32 = 4;
    let n = size as f32;
    let aa = 1.0 / n;
    let mut out = Vec::with_capacity((size * size * 4) as usize);
    for py in 0..size {
        for px in 0..size {
            let mut acc = [0.0f32; 4];
            for sy in 0..SS {
                for sx in 0..SS {
                    let x = (px as f32 + (sx as f32 + 0.5) / SS as f32) / n;
                    let y = (py as f32 + (sy as f32 + 0.5) / SS as f32) / n;
                    let s = sample(m, x, y, aa);
                    for (a, v) in acc.iter_mut().zip(s) {
                        *a += v;
                    }
                }
            }
            let k = (SS * SS) as f32;
            let a = acc[3] / k;
            let un = |c: f32| {
                if a > 0.0 {
                    (c / k / a).clamp(0.0, 1.0)
                } else {
                    0.0
                }
            };
            out.extend_from_slice(&[
                (un(acc[0]) * 255.0).round() as u8,
                (un(acc[1]) * 255.0).round() as u8,
                (un(acc[2]) * 255.0).round() as u8,
                (a * 255.0).round() as u8,
            ]);
        }
    }
    out
}

/// The tray's hover text.
pub fn tooltip(m: Mark) -> String {
    if !m.live {
        return "Signal · signald is not answering".into();
    }
    format!(
        "Signal · {} working · {} {}",
        m.working,
        m.needs,
        if m.needs == 1 {
            "needs you"
        } else {
            "need you"
        }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(rgba: &[u8], size: u32, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * size + x) * 4) as usize;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    }

    #[test]
    fn renders_the_asked_size() {
        let m = Mark {
            working: 0,
            needs: 0,
            live: true,
        };
        assert_eq!(render(m, 32).len(), 32 * 32 * 4);
    }

    #[test]
    fn the_dot_is_lime_while_working_and_cyan_while_not() {
        let size = 64;
        let (x, y) = (32, (0.6 * 64.0) as u32);
        let busy = at(
            &render(
                Mark {
                    working: 2,
                    needs: 0,
                    live: true,
                },
                size,
            ),
            size,
            x,
            y,
        );
        let quiet = at(
            &render(
                Mark {
                    working: 0,
                    needs: 0,
                    live: true,
                },
                size,
            ),
            size,
            x,
            y,
        );
        assert_eq!(&busy[..3], &[0xb6, 0xff, 0x5c]);
        assert_eq!(&quiet[..3], &[0x5c, 0xe1, 0xff]);
    }

    #[test]
    fn the_badge_appears_only_when_something_needs_chris() {
        let size = 64;
        // Inside the badge, off the digit's cells.
        let (x, y) = ((0.785 * 64.0) as u32 + 8, (0.785 * 64.0) as u32);
        let none = at(
            &render(
                Mark {
                    working: 0,
                    needs: 0,
                    live: true,
                },
                size,
            ),
            size,
            x,
            y,
        );
        let some = at(
            &render(
                Mark {
                    working: 0,
                    needs: 3,
                    live: true,
                },
                size,
            ),
            size,
            x,
            y,
        );
        assert_ne!(&none[..3], &[0xff, 0x9f, 0x43]);
        assert_eq!(&some[..3], &[0xff, 0x9f, 0x43]);
    }

    #[test]
    fn offline_has_no_color_of_its_own() {
        let size = 64;
        let px = at(
            &render(
                Mark {
                    working: 1,
                    needs: 1,
                    live: false,
                },
                size,
            ),
            size,
            32,
            38,
        );
        let spread = px[..3].iter().max().unwrap() - px[..3].iter().min().unwrap();
        // Muted is a cool grey; nothing lime or amber survives.
        assert!(spread < 60, "{px:?}");
    }

    #[test]
    fn tooltips_say_the_counts() {
        assert_eq!(
            tooltip(Mark {
                working: 2,
                needs: 1,
                live: true
            }),
            "Signal · 2 working · 1 needs you"
        );
        assert_eq!(
            tooltip(Mark {
                working: 0,
                needs: 4,
                live: true
            }),
            "Signal · 0 working · 4 need you"
        );
        assert_eq!(
            tooltip(Mark {
                working: 0,
                needs: 0,
                live: false
            }),
            "Signal · signald is not answering"
        );
    }
}
