//! Scan cleanup: background flattening, deskew, and rebuilding a page as a PDF around the cleaned image.
use crate::error::{AppError, AppResult};
use image::{imageops::FilterType, DynamicImage, GrayImage, Luma};
use lopdf::{dictionary, Document, Object, Stream};
use serde::Deserialize;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct CleanOptions {
    pub deskew: bool,
    pub flatten_background: bool,
    /// Largest correction in degrees.
    pub max_skew: f32,
}

impl Default for CleanOptions {
    fn default() -> Self {
        CleanOptions { deskew: true, flatten_background: true, max_skew: 7.0 }
    }
}

/// Divide by a heavily blurred copy to whiten the paper and even out lighting, then stretch levels.
pub fn flatten_background(gray: &GrayImage) -> GrayImage {
    let (w, h) = gray.dimensions();
    if w < 32 || h < 32 {
        return gray.clone();
    }
    let sw = (w / 16).max(8);
    let sh = (h / 16).max(8);
    // Downscale with a box-ish filter, then upscale smoothly: a cheap large-radius blur.
    let small = image::imageops::resize(gray, sw, sh, FilterType::Triangle);
    let bg = image::imageops::resize(&small, w, h, FilterType::CatmullRom);
    let mut out = GrayImage::new(w, h);
    for (x, y, p) in gray.enumerate_pixels() {
        let b = bg.get_pixel(x, y).0[0].max(1) as f32;
        let v = (p.0[0] as f32 / b * 255.0).clamp(0.0, 255.0);
        out.put_pixel(x, y, Luma([v as u8]));
    }
    // Levels: send the 1st percentile to black and everything above 92% of white to white.
    let mut hist = [0u64; 256];
    for p in out.pixels() {
        hist[p.0[0] as usize] += 1;
    }
    let total = (w as u64) * (h as u64);
    let (mut acc, mut lo) = (0u64, 0u8);
    for (i, c) in hist.iter().enumerate() {
        acc += c;
        if acc * 100 >= total {
            lo = i as u8;
            break;
        }
    }
    let hi = 235u8;
    for p in out.pixels_mut() {
        let v = p.0[0];
        let n = if v >= hi { 255.0 } else { ((v.saturating_sub(lo)) as f32 / (hi - lo).max(1) as f32 * 255.0).clamp(0.0, 255.0) };
        p.0[0] = n as u8;
    }
    out
}

fn otsu(gray: &GrayImage) -> u8 {
    let mut hist = [0f64; 256];
    for p in gray.pixels() {
        hist[p.0[0] as usize] += 1.0;
    }
    let total: f64 = hist.iter().sum();
    let sum_all: f64 = hist.iter().enumerate().map(|(i, c)| i as f64 * c).sum();
    let (mut sum_b, mut w_b, mut best, mut thr) = (0.0, 0.0, 0.0, 128u8);
    for (t, c) in hist.iter().enumerate() {
        w_b += c;
        if w_b == 0.0 {
            continue;
        }
        let w_f = total - w_b;
        if w_f == 0.0 {
            break;
        }
        sum_b += t as f64 * c;
        let (m_b, m_f) = (sum_b / w_b, (sum_all - sum_b) / w_f);
        let between = w_b * w_f * (m_b - m_f) * (m_b - m_f);
        if between > best {
            best = between;
            thr = t as u8;
        }
    }
    thr
}

/// Degrees to pass to `rotate` so that text lines become horizontal. Projection-profile search.
pub fn estimate_skew(gray: &GrayImage, max_deg: f32) -> f32 {
    let (w, h) = gray.dimensions();
    let scale = (900.0 / w.max(h) as f32).min(1.0);
    let small = if scale < 1.0 {
        image::imageops::resize(gray, ((w as f32 * scale) as u32).max(1), ((h as f32 * scale) as u32).max(1), FilterType::Triangle)
    } else {
        gray.clone()
    };
    let thr = otsu(&small);
    let (sw, sh) = small.dimensions();
    let mut pts: Vec<(f32, f32)> = small
        .enumerate_pixels()
        .filter(|(_, _, p)| p.0[0] < thr.saturating_sub(10))
        .map(|(x, y, _)| (x as f32 - sw as f32 / 2.0, y as f32 - sh as f32 / 2.0))
        .collect();
    if pts.len() < 200 {
        return 0.0;
    }
    if pts.len() > 150_000 {
        let step = pts.len() / 150_000 + 1;
        pts = pts.into_iter().step_by(step).collect();
    }
    let bins = (sw.max(sh) as usize) * 2;
    let score = |deg: f32| -> f64 {
        let (s, c) = (deg.to_radians().sin(), deg.to_radians().cos());
        let mut hist = vec![0f64; bins];
        let off = bins as f32 / 2.0;
        for (x, y) in &pts {
            let yy = y * c + x * s; // row coordinate after rotating the content by `deg`
            let i = (yy + off) as isize;
            if i >= 0 && (i as usize) < bins {
                hist[i as usize] += 1.0;
            }
        }
        // Sharp, alternating text-line/gap rows maximise the sum of squared differences.
        hist.windows(2).map(|p| (p[1] - p[0]) * (p[1] - p[0])).sum()
    };
    let mut best = (0.0f32, f64::MIN);
    let mut d = -max_deg;
    while d <= max_deg {
        let s = score(d);
        if s > best.1 {
            best = (d, s);
        }
        d += 0.5;
    }
    let (mut centre, mut best_s) = best;
    let mut d = centre - 0.5;
    while d <= centre + 0.5 {
        let s = score(d);
        if s > best_s {
            best_s = s;
            centre = d;
        }
        d += 0.1;
    }
    // Don't "correct" when there is no clear winner (photos, blank pages).
    if score(0.0) >= best_s * 0.995 {
        return 0.0;
    }
    centre
}

/// Rotate content by `deg` (positive = clockwise on screen), keeping canvas size, filling with white.
pub fn rotate(gray: &GrayImage, deg: f32) -> GrayImage {
    let (w, h) = gray.dimensions();
    let (cx, cy) = (w as f32 / 2.0, h as f32 / 2.0);
    let (s, c) = (deg.to_radians().sin(), deg.to_radians().cos());
    let mut out = GrayImage::from_pixel(w, h, Luma([255]));
    for y in 0..h {
        for x in 0..w {
            let (dx, dy) = (x as f32 - cx, y as f32 - cy);
            // inverse mapping: destination → source
            let sx = dx * c + dy * s + cx;
            let sy = -dx * s + dy * c + cy;
            if sx < 0.0 || sy < 0.0 || sx >= (w - 1) as f32 || sy >= (h - 1) as f32 {
                continue;
            }
            let (x0, y0) = (sx.floor() as u32, sy.floor() as u32);
            let (fx, fy) = (sx - x0 as f32, sy - y0 as f32);
            let p = |xx: u32, yy: u32| gray.get_pixel(xx, yy).0[0] as f32;
            let v = p(x0, y0) * (1.0 - fx) * (1.0 - fy) + p(x0 + 1, y0) * fx * (1.0 - fy) + p(x0, y0 + 1) * (1.0 - fx) * fy + p(x0 + 1, y0 + 1) * fx * fy;
            out.put_pixel(x, y, Luma([v as u8]));
        }
    }
    out
}

pub struct Cleaned {
    pub image: GrayImage,
    pub skew_corrected: f32,
}

pub fn clean(img: &DynamicImage, opt: &CleanOptions) -> Cleaned {
    let mut g = img.to_luma8();
    if opt.flatten_background {
        g = flatten_background(&g);
    }
    let mut skew = 0.0;
    if opt.deskew {
        skew = estimate_skew(&g, opt.max_skew);
        if skew.abs() >= 0.15 {
            g = rotate(&g, skew);
        } else {
            skew = 0.0;
        }
    }
    Cleaned { image: g, skew_corrected: skew }
}

pub fn encode_jpeg(gray: &GrayImage, quality: u8) -> AppResult<Vec<u8>> {
    let mut buf = vec![];
    let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality);
    gray.write_with_encoder(enc).map_err(|e| AppError::msg(format!("JPEG encoding failed: {e}")))?;
    Ok(buf)
}

/// A one-page PDF showing `jpeg` (grayscale) at `dpi`.
pub fn page_pdf(jpeg: Vec<u8>, w_px: u32, h_px: u32, dpi: f64) -> Document {
    let (w_pt, h_pt) = (w_px as f64 * 72.0 / dpi, h_px as f64 * 72.0 / dpi);
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let img = doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => w_px as i64, "Height" => h_px as i64, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8, "Filter" => "DCTDecode" },
        jpeg,
    ));
    let content = doc.add_object(Stream::new(dictionary! {}, format!("q {w_pt} 0 0 {h_pt} 0 0 cm /Im0 Do Q\n").into_bytes()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "MediaBox" => vec![0.into(), 0.into(), Object::Real(w_pt as f32), Object::Real(h_pt as f32)],
        "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => img } },
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![Object::Reference(page)], "Count" => 1 }));
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    doc
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A page of dark horizontal "text lines" on a light background.
    fn lined_page() -> GrayImage {
        let mut g = GrayImage::from_pixel(600, 800, Luma([235]));
        for row in 0..30u32 {
            let y0 = 60 + row * 22;
            for y in y0..y0 + 8 {
                for x in 60..540 {
                    g.put_pixel(x, y, Luma([30]));
                }
            }
        }
        g
    }

    #[test]
    fn deskew_recovers_a_known_tilt() {
        let tilted = rotate(&lined_page(), 3.0);
        let est = estimate_skew(&tilted, 7.0);
        assert!((est + 3.0).abs() <= 0.6, "estimated {est}, expected about -3");
        let fixed = rotate(&tilted, est);
        assert!(estimate_skew(&fixed, 7.0).abs() <= 0.6);
    }

    #[test]
    fn straight_page_is_left_alone() {
        assert_eq!(estimate_skew(&lined_page(), 7.0), 0.0);
    }

    #[test]
    fn blank_page_is_left_alone() {
        assert_eq!(estimate_skew(&GrayImage::from_pixel(300, 300, Luma([250])), 7.0), 0.0);
    }

    #[test]
    fn background_becomes_white() {
        // Uneven lighting: left half darker paper.
        let mut g = GrayImage::from_pixel(400, 400, Luma([200]));
        for y in 0..400 {
            for x in 0..200 {
                g.put_pixel(x, y, Luma([150]));
            }
        }
        for x in 50..350 {
            for y in 100..104 {
                g.put_pixel(x, y, Luma([20]));
            }
        }
        let out = flatten_background(&g);
        assert!(out.get_pixel(20, 300).0[0] > 240 && out.get_pixel(380, 300).0[0] > 240);
        assert!(out.get_pixel(200, 102).0[0] < 100, "ink must survive");
    }

    #[test]
    fn page_pdf_is_a_valid_one_page_document() {
        let jpeg = encode_jpeg(&lined_page(), 80).unwrap();
        let mut doc = page_pdf(jpeg, 600, 800, 150.0);
        let mut buf = vec![];
        doc.save_to(&mut buf).unwrap();
        let re = Document::load_mem(&buf).unwrap();
        assert_eq!(re.get_pages().len(), 1);
    }
}
