//! Writes the targa-qr-rs test images to files, with what the Rust crate reads
//! in each, for the JavaScript port's tests.
//!
//!     cargo run --release -- <out-dir> [hard | scan]
#[allow(dead_code, unused_imports)]
mod common;

use common::{photo, qr, qr_bytes, Rgb, Rng, BLACK, WHITE};
use qrcode::EcLevel;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};
use targa_qr::{scan_with, Options};

const LINK: &str = "https://example.com/join?ref=4417";

fn ext(bytes: &[u8]) -> &'static str {
    match image::guess_format(bytes) {
        Ok(image::ImageFormat::Png) => "png",
        Ok(image::ImageFormat::Jpeg) => "jpg",
        Ok(image::ImageFormat::Gif) => "gif",
        Ok(image::ImageFormat::WebP) => "webp",
        _ => "bin",
    }
}

fn rust(bytes: &[u8], budget: Duration) -> Value {
    let start = Instant::now();
    match scan_with(bytes, &Options::new().time_budget(budget)) {
        Ok(report) => json!({
            "texts": report.codes.iter().map(|c| c.text.clone()).collect::<Vec<_>>(),
            "steps": report.codes.iter().map(|c| c.steps.iter().map(|s| s.as_str()).collect::<Vec<_>>()).collect::<Vec<_>>(),
            "rects": report.codes.iter().map(|c| { let r = c.rect(); vec![r.0, r.1, r.2, r.3] }).collect::<Vec<_>>(),
            "passes": report.passes,
            "timed_out": report.timed_out,
            "ms": start.elapsed().as_millis() as u64,
        }),
        Err(e) => json!({ "error": e.to_string() }),
    }
}

struct Out {
    dir: std::path::PathBuf,
    items: Vec<Value>,
}

impl Out {
    fn put(&mut self, name: &str, bytes: &[u8], expect: &[&str], extra: Value) {
        let file = format!("{name}.{}", ext(bytes));
        std::fs::write(self.dir.join(&file), bytes).unwrap();
        let mut item = json!({
            "name": name,
            "file": file,
            "expect": expect,
            "rust": rust(bytes, Duration::from_secs(10)),
        });
        if let Value::Object(map) = extra {
            for (k, v) in map {
                item[k] = v;
            }
        }
        self.items.push(item);
    }
    fn save(&self, json_name: &str) {
        let text = serde_json::to_string_pretty(&self.items).unwrap();
        std::fs::write(self.dir.parent().unwrap().join(json_name), text + "\n").unwrap();
    }
}

fn png_of(w: usize, h: usize, px: Vec<u8>, color: image::ColorType) -> Vec<u8> {
    let mut out = std::io::Cursor::new(Vec::new());
    image::write_buffer_with_format(&mut out, &px, w as u32, h as u32, color, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

fn hard(root: &Path) {
    let dir = root.join("hard");
    std::fs::create_dir_all(&dir).unwrap();
    let mut items = Vec::new();
    for case in common::hard_set() {
        let file = format!("{}.{}", case.name, ext(&case.bytes));
        std::fs::write(dir.join(&file), &case.bytes).unwrap();
        let patient = rust(&case.bytes, Duration::from_secs(3));
        let default = rust(&case.bytes, Duration::from_millis(250));
        eprintln!("{} {}", case.name, patient["texts"]);
        items.push(json!({
            "family": case.family,
            "name": case.name,
            "file": file,
            "bytes": case.bytes.len(),
            "expect": case.expect,
            "rust": patient,
            "rust_default": default,
        }));
    }
    std::fs::write(root.join("hard.json"), serde_json::to_string_pretty(&items).unwrap() + "\n").unwrap();
}

fn scan_cases(root: &Path) {
    let dir = root.join("scan");
    std::fs::create_dir_all(&dir).unwrap();
    let mut out = Out { dir, items: Vec::new() };
    let code = || qr(LINK, EcLevel::M, 4, 4);
    let none = json!({});

    let image = code();
    out.put("plain-png", &image.png(), &[LINK], none.clone());
    out.put("plain-jpeg", &image.jpeg(85), &[LINK], none.clone());
    out.put("plain-gif", &image.gif(), &[LINK], none.clone());
    out.put("plain-webp", &image.webp(), &[LINK], none.clone());

    for (i, (payload, label)) in [
        ("https://t.me/+AbCdEfGh", "link"),
        ("t.me/+AbCdEfGh", "link"),
        ("mailto:deals@example.org", "email"),
        ("MATMSG:TO:deals@example.org;SUB:Offer;BODY:Write me;;", "email"),
        ("tel:+15550100", "phone"),
        ("SMSTO:+15550100:Hi", "phone"),
        ("WIFI:T:WPA;S:CafeGuest;P:correct-horse;;", "wifi"),
        ("BEGIN:VCARD\nVERSION:3.0\nFN:Jo Doe\nTEL:+15550100\nEND:VCARD", "contact_card"),
        ("MECARD:N:Doe,Jo;TEL:+15550100;;", "contact_card"),
        ("Add me on the other app: jo_8842", "text"),
    ]
    .iter()
    .enumerate()
    {
        out.put(&format!("label-{i}"), &qr(payload, EcLevel::M, 4, 4).png(), &[payload], json!({ "label": label }));
    }

    out.put("inverted-white-on-black", &code().invert().png(), &[LINK], none.clone());
    out.put("inverted-cream-on-navy", &code().recolor([255, 230, 150], [30, 20, 80]).png(), &[LINK], none.clone());

    let mut rng = Rng::new(1);
    for (w, h, module) in [(1500usize, 1100usize, 3usize), (2600, 1900, 3), (3600, 2700, 4)] {
        let mut canvas = photo(w, h, &mut rng);
        let small = qr(LINK, EcLevel::M, module, 3);
        let (x, y) = (w * 2 / 3, h / 5);
        canvas.paste(&small, x, y);
        out.put(
            &format!("small-in-large-{w}x{h}"),
            &canvas.jpeg(92),
            &[LINK],
            json!({ "pasted": [x, y, small.w, small.h], "module": module }),
        );
    }

    for (dark, light) in [(110u8, 140u8), (60, 78), (200, 214), (128, 138)] {
        out.put(
            &format!("low-contrast-{dark}-{light}"),
            &code().recolor([dark; 3], [light; 3]).png(),
            &[LINK],
            json!({ "gap": light - dark }),
        );
    }

    for (i, (dark, light)) in [
        ([255, 235, 0], WHITE),
        ([220, 40, 40], [40, 150, 40]),
        ([40, 90, 255], [200, 60, 40]),
        ([255, 190, 200], WHITE),
        ([120, 120, 0], [0, 120, 240]),
        ([0, 60, 120], [255, 240, 220]),
    ]
    .iter()
    .enumerate()
    {
        out.put(&format!("coloured-{i}"), &code().recolor(*dark, *light).png(), &[LINK], none.clone());
    }

    for (i, (level, fraction)) in [(EcLevel::H, 0.24), (EcLevel::H, 0.18), (EcLevel::Q, 0.18), (EcLevel::M, 0.12)]
        .iter()
        .enumerate()
    {
        out.put(&format!("logo-{i}"), &qr(LINK, *level, 5, 4).logo(*fraction, [230, 30, 60]).png(), &[LINK], none.clone());
    }

    for degrees in [90.0f32, 180.0, 270.0, 3.0, 8.0, 15.0, 30.0, 45.0, 77.0] {
        out.put(&format!("rotated-{degrees}"), &code().rotate(degrees, WHITE).png(), &[LINK], none.clone());
    }
    for (i, slope) in [0.1f32, -0.2, 0.3].iter().enumerate() {
        out.put(&format!("sheared-{i}"), &code().shear(*slope, WHITE).png(), &[LINK], none.clone());
    }
    let mut rng = Rng::new(2);
    let mut canvas = photo(500, 500, &mut rng);
    canvas.paste(&code().shear(0.2, WHITE).rotate(12.0, WHITE), 120, 110);
    out.put("sheared-turned-on-photo", &canvas.png(), &[LINK], none.clone());

    for (module, radius) in [(4usize, 1usize), (6, 2), (8, 3), (8, 2)] {
        out.put(&format!("blurred-{module}-{radius}"), &qr(LINK, EcLevel::M, module, 4).blur(radius).png(), &[LINK], none.clone());
    }

    let mut rng = Rng::new(3);
    for (module, quality) in [(3usize, 10u8), (4, 5), (2, 20), (3, 3)] {
        let mut canvas = photo(420, 360, &mut rng);
        canvas.paste(&qr(LINK, EcLevel::M, module, 4), 90, 70);
        out.put(&format!("jpeg-{module}-q{quality}"), &canvas.jpeg(quality), &[LINK], none.clone());
    }

    let bare = qr(LINK, EcLevel::M, 4, 0);
    out.put("no-margin", &bare.png(), &[LINK], none.clone());
    out.put("one-module-margin", &qr(LINK, EcLevel::M, 4, 1).png(), &[LINK], none.clone());
    let mut dark = Rgb::filled(bare.w + 100, bare.h + 60, [25, 25, 30]);
    dark.paste(&bare, 60, 20);
    out.put("no-margin-dark-banner", &dark.png(), &[LINK], json!({ "pasted": [60, 20, bare.w, bare.h] }));
    let mut light = Rgb::filled(bare.w + 100, bare.h + 60, [240, 240, 235]);
    light.paste(&bare.invert(), 30, 30);
    out.put("no-margin-inverted-light-page", &light.png(), &[LINK], none.clone());

    let big = qr(LINK, EcLevel::M, 6, 4);
    for shrink in [3.0f32, 3.6, 4.2] {
        let side = (big.w as f32 / shrink) as usize;
        out.put(&format!("tiny-{shrink}"), &big.resize(side, side).png(), &[LINK], none.clone());
    }

    let payloads = ["https://example.com/a", "tel:+15550100", "WIFI:T:WPA;S:Net;P:pw;;", "plain words"];
    let mut rng = Rng::new(4);
    for count in 2..=4usize {
        let mut canvas = if count == 3 { photo(800, 640, &mut rng) } else { Rgb::filled(800, 640, [246, 246, 240]) };
        for (k, payload) in payloads.iter().take(count).enumerate() {
            let mut one = qr(payload, EcLevel::M, 3 + k % 2, 3);
            if k == 1 {
                one = one.invert();
            }
            if k == 2 {
                one = one.rotate(20.0, WHITE);
            }
            canvas.paste(&one, [20, 430, 40, 440][k], [20, 30, 330, 340][k]);
        }
        out.put(&format!("several-{count}"), &canvas.png(), &payloads[..count], none.clone());
    }

    let one = qr(LINK, EcLevel::M, 3, 4);
    let mut canvas = Rgb::filled(one.w * 2 + 60, one.h + 40, WHITE);
    canvas.paste(&one, 10, 20);
    canvas.paste(&one, one.w + 40, 20);
    out.put("same-code-twice", &canvas.png(), &[LINK, LINK], json!({ "code_w": one.w }));
    out.put("same-code-once", &one.png(), &[LINK], none.clone());

    let mut canvas = Rgb::filled(700, 300, WHITE);
    canvas.paste(&qr("first", EcLevel::M, 4, 4), 10, 10);
    canvas.paste(&qr("second", EcLevel::M, 4, 4), 360, 10);
    out.put("two-codes", &canvas.png(), &["first", "second"], none.clone());

    let payload = b"\xFF\xFE binary \x00\x01\x02 payload \xC3";
    out.put(
        "binary-payload",
        &qr_bytes(payload, EcLevel::M, 4, 4).png(),
        &[],
        json!({ "payload": payload.to_vec(), "text": String::from_utf8_lossy(payload) }),
    );
    let latin1 = b"caf\xE9 at 5";
    out.put("latin1-payload", &qr_bytes(latin1, EcLevel::M, 3, 4).png(), &[], json!({ "payload": latin1.to_vec() }));

    for (i, payload) in ["Привет, напиши мне: @user_8842", "加我微信 abc12345", "https://пример.рф/вход", "🙂 emoji"].iter().enumerate() {
        out.put(&format!("script-{i}"), &qr(payload, EcLevel::M, 4, 4).png(), &[payload], none.clone());
    }

    for length in [1usize, 20, 60, 150, 400, 900] {
        let payload: String = (0..length).map(|i| (b'a' + (i % 26) as u8) as char).collect();
        out.put(&format!("version-{length}"), &qr(&payload, EcLevel::L, 3, 4).png(), &[payload.as_str()], none.clone());
    }

    for ink in [0u8, 255] {
        let art = code();
        let mut rgba = Vec::new();
        for p in &art.px {
            let dark = *p == BLACK;
            rgba.extend_from_slice(&[ink, ink, ink, if dark { 255 } else { 0 }]);
        }
        out.put(&format!("transparent-{ink}"), &png_of(art.w, art.h, rgba, image::ColorType::Rgba8), &[LINK], none.clone());
    }

    let frame = |payload: &str| {
        let art = qr(payload, EcLevel::M, 4, 4);
        let rgba: Vec<u8> = art.px.iter().flat_map(|p| [p[0], p[1], p[2], 255]).collect();
        image::Frame::new(image::RgbaImage::from_raw(art.w as u32, art.h as u32, rgba).unwrap())
    };
    let mut gif = Vec::new();
    image::codecs::gif::GifEncoder::new(&mut gif)
        .encode_frames([frame("first frame"), frame("later frame")])
        .unwrap();
    out.put("animated", &gif, &["first frame"], none.clone());

    let art = code();
    let grey = image::GrayImage::from_raw(art.w as u32, art.h as u32, art.luma()).unwrap();
    let deep = image::DynamicImage::ImageLuma8(grey.clone()).into_rgb16();
    for (what, picture) in [("grey", image::DynamicImage::ImageLuma8(grey)), ("16-bit", image::DynamicImage::ImageRgb16(deep))] {
        let mut png = std::io::Cursor::new(Vec::new());
        picture.write_to(&mut png, image::ImageFormat::Png).unwrap();
        out.put(&format!("{what}-png"), &png.into_inner(), &[LINK], none.clone());
    }

    let big = qr(LINK, EcLevel::M, 24, 4);
    out.put("large-24px-modules", &big.png(), &[LINK], json!({ "side": big.w }));

    let mut rng = Rng::new(5);
    let mut canvas = photo(640, 480, &mut rng);
    canvas.paste(&code().invert(), 200, 150);
    let luma = canvas.luma();
    out.put("luma-photo-grey", &png_of(640, 480, luma, image::ColorType::L8), &[LINK], none.clone());

    let mut rng = Rng::new(6);
    for (i, image) in [
        Rgb::filled(300, 200, WHITE),
        Rgb::filled(300, 200, BLACK),
        Rgb::filled(1, 1, [9, 9, 9]),
        Rgb::filled(2000, 3, [200, 0, 0]),
        photo(700, 500, &mut rng),
        Rgb::filled(400, 400, [128, 128, 128]).noise(120.0, &mut rng),
    ]
    .iter()
    .enumerate()
    {
        out.put(&format!("no-code-{i}"), &image.png(), &[], none.clone());
    }

    // For the limits tests.
    out.put("hello", &qr("hello", EcLevel::M, 4, 4).png(), &["hello"], none.clone());
    out.put("tel", &qr("tel:+15550100", EcLevel::M, 4, 4).png(), &["tel:+15550100"], none.clone());
    out.put("sheet-cell", &qr("https://example.com/x", EcLevel::L, 2, 2).png(), &["https://example.com/x"], none.clone());
    out.put("white-8x8", &Rgb::filled(8, 8, WHITE).png(), &[], none.clone());
    let white = image::GrayImage::from_pixel(6_000, 6_000, image::Luma([255]));
    let mut png = std::io::Cursor::new(Vec::new());
    white.write_to(&mut png, image::ImageFormat::Png).unwrap();
    out.put("bomb-6000", &png.into_inner(), &[], none.clone());
    let wide = Rgb::filled(3_000, 20, WHITE);
    out.put("wide-jpeg", &wide.jpeg(50), &[], none.clone());
    out.put("wide-gif", &wide.gif(), &[], none.clone());
    out.put("wide-webp", &wide.webp(), &[], none.clone());
    let mut rng = Rng::new(11);
    let mut canvas = photo(96, 80, &mut rng);
    canvas.paste(&qr("https://example.com", EcLevel::M, 2, 2), 10, 8);
    out.put("broken-base-png", &canvas.png(), &["https://example.com"], none.clone());
    out.put("broken-base-jpeg", &canvas.jpeg(70), &["https://example.com"], none.clone());
    out.put("broken-base-gif", &canvas.gif(), &["https://example.com"], none.clone());
    out.put("broken-base-webp", &canvas.webp(), &["https://example.com"], none.clone());
    out.put("blank-4000x3000", &Rgb::filled(4000, 3000, [250, 250, 250]).png(), &[], none.clone());

    out.save("scan.json");
}

fn main() {
    let root = std::env::args().nth(1).expect("out dir");
    let root = Path::new(&root);
    std::fs::create_dir_all(root).unwrap();
    let which = std::env::args().nth(2).unwrap_or_default();
    if which != "scan" {
        hard(root);
    }
    if which != "hard" {
        scan_cases(root);
    }
}
