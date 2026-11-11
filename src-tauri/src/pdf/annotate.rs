//! Writes annotations, signature/stamp images and form values into a PDF.
//!
//! Coordinates are PDF user space (points, origin bottom-left). The frontend converts from
//! screen space with pdf.js `viewport.convertToPdfPoint`, which already accounts for page rotation.
//! Rects are `[x1, y1, x2, y2]` and may be given in any corner order.
//!
//! Every annotation gets an appearance stream (AP) so it renders the same in pdf.js, Acrobat,
//! Preview and browsers. Known limit: FreeText uses the base-14 Helvetica font, so text outside
//! Latin-1 is sent by the frontend as an Image annotation instead.
use super::text_string;
use crate::error::{AppError, AppResult};
use base64::Engine as _;
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MarkupStyle {
    Highlight,
    Underline,
    Strikeout,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ShapeKind {
    Rect,
    Ellipse,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AnnotSpec {
    #[serde(rename_all = "camelCase")]
    Markup {
        page: u32,
        style: MarkupStyle,
        rects: Vec<[f64; 4]>,
        color: [f32; 3],
        opacity: Option<f32>,
        contents: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Note { page: u32, x: f64, y: f64, contents: String, color: [f32; 3] },
    #[serde(rename_all = "camelCase")]
    Ink { page: u32, strokes: Vec<Vec<[f64; 2]>>, color: [f32; 3], width: f64 },
    #[serde(rename_all = "camelCase")]
    Shape { page: u32, shape: ShapeKind, rect: [f64; 4], color: [f32; 3], width: f64, fill: Option<[f32; 3]>, rotation: Option<f64> },
    #[serde(rename_all = "camelCase")]
    Line { page: u32, from: [f64; 2], to: [f64; 2], color: [f32; 3], width: f64, arrow: bool },
    #[serde(rename_all = "camelCase")]
    FreeText { page: u32, rect: [f64; 4], text: String, font_size: f64, color: [f32; 3] },
    /// Signature or stamp. `data` is a base64 PNG or JPEG (data-URL prefix allowed).
    #[serde(rename_all = "camelCase")]
    Image { page: u32, rect: [f64; 4], data: String, label: Option<String> },
}

impl AnnotSpec {
    pub fn page(&self) -> u32 {
        match self {
            AnnotSpec::Markup { page, .. }
            | AnnotSpec::Note { page, .. }
            | AnnotSpec::Ink { page, .. }
            | AnnotSpec::Shape { page, .. }
            | AnnotSpec::Line { page, .. }
            | AnnotSpec::FreeText { page, .. }
            | AnnotSpec::Image { page, .. } => *page,
        }
    }
}

/// A clickable area that jumps to another page (a line of a contents page, say). Pages are 1-based and refer to
/// the document being written.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LinkSpec {
    pub page: u32,
    pub rect: [f64; 4],
    pub target: u32,
}

/// Add internal links. Returns how many were written.
pub fn add_links(doc: &mut Document, links: &[LinkSpec]) -> AppResult<usize> {
    let pages = doc.get_pages();
    for l in links {
        let page_id = *pages.get(&l.page).ok_or_else(|| AppError::msg(format!("Page {} does not exist.", l.page)))?;
        let target = *pages.get(&l.target).ok_or_else(|| AppError::msg(format!("Link target page {} does not exist.", l.target)))?;
        let id = doc.add_object(dictionary! {
            "Type" => "Annot",
            "Subtype" => "Link",
            "Rect" => rect_obj(norm(l.rect)),
            "Border" => vec![0.into(), 0.into(), 0.into()],
            "F" => 4,
            "Dest" => vec![Object::Reference(target), Object::Name(b"Fit".to_vec())],
        });
        push_annot(doc, page_id, id)?;
    }
    Ok(links.len())
}

#[derive(Deserialize, Clone, Debug)]
pub struct FormValue {
    /// Fully qualified field name (parent.child), as reported by pdf.js `fieldName`.
    pub name: String,
    /// string for text/choice/radio, bool for checkboxes.
    pub value: Value,
}

/// Apply annotations and form values. Returns how many annotations were written.
pub fn apply(doc: &mut Document, annots: &[AnnotSpec], forms: &[FormValue]) -> AppResult<usize> {
    let pages = doc.get_pages();
    let mut written = 0;
    for a in annots {
        let page_id = *pages
            .get(&a.page())
            .ok_or_else(|| AppError::msg(format!("Page {} does not exist.", a.page())))?;
        let annot_id = build(doc, a)?;
        push_annot(doc, page_id, annot_id)?;
        written += 1;
    }
    if !forms.is_empty() {
        set_form_values(doc, forms)?;
    }
    Ok(written)
}

// ---------------------------------------------------------------- helpers

fn f(n: f64) -> String {
    let s = format!("{n:.3}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}
fn real(n: f64) -> Object {
    Object::Real(n as f32)
}
fn rect_obj(r: [f64; 4]) -> Object {
    Object::Array(r.iter().map(|v| real(*v)).collect())
}
fn color_obj(c: [f32; 3]) -> Object {
    Object::Array(c.iter().map(|v| Object::Real(*v)).collect())
}
fn norm(r: [f64; 4]) -> [f64; 4] {
    [r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3])]
}
fn rg(c: [f32; 3]) -> String {
    format!("{} {} {}", f(c[0] as f64), f(c[1] as f64), f(c[2] as f64))
}
fn base_annot(subtype: &str, rect: [f64; 4], color: [f32; 3]) -> Dictionary {
    dictionary! {
        "Type" => "Annot",
        "Subtype" => subtype,
        "Rect" => rect_obj(rect),
        "F" => 4,
        "C" => color_obj(color),
        "NM" => text_string(&uuid::Uuid::new_v4().to_string()),
    }
}

fn form_xobject(doc: &mut Document, bbox: [f64; 4], content: Vec<u8>, resources: Dictionary) -> ObjectId {
    let dict = dictionary! {
        "Type" => "XObject", "Subtype" => "Form",
        "BBox" => rect_obj(bbox), "Resources" => resources,
    };
    let mut s = Stream::new(dict, content);
    let _ = s.compress();
    doc.add_object(s)
}

fn set_ap(annot: &mut Dictionary, ap: ObjectId) {
    annot.set("AP", dictionary! { "N" => ap });
}

fn push_annot(doc: &mut Document, page_id: ObjectId, annot_id: ObjectId) -> AppResult<()> {
    let existing = doc.get_dictionary(page_id)?.get(b"Annots").ok().cloned();
    match existing {
        Some(Object::Reference(r)) => {
            if let Ok(Object::Array(a)) = doc.get_object_mut(r) {
                a.push(Object::Reference(annot_id));
            }
        }
        Some(Object::Array(mut a)) => {
            a.push(Object::Reference(annot_id));
            doc.get_dictionary_mut(page_id)?.set("Annots", a);
        }
        _ => {
            doc.get_dictionary_mut(page_id)?.set("Annots", vec![Object::Reference(annot_id)]);
        }
    }
    Ok(())
}

fn bounds(points: impl Iterator<Item = [f64; 2]>) -> [f64; 4] {
    let (mut x1, mut y1, mut x2, mut y2) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for p in points {
        x1 = x1.min(p[0]);
        y1 = y1.min(p[1]);
        x2 = x2.max(p[0]);
        y2 = y2.max(p[1]);
    }
    [x1, y1, x2, y2]
}
fn pad(r: [f64; 4], p: f64) -> [f64; 4] {
    [r[0] - p, r[1] - p, r[2] + p, r[3] + p]
}

// ---------------------------------------------------------------- builders

fn build(doc: &mut Document, a: &AnnotSpec) -> AppResult<ObjectId> {
    match a {
        AnnotSpec::Markup { style, rects, color, opacity, contents, .. } => markup(doc, *style, rects, *color, *opacity, contents.as_deref()),
        AnnotSpec::Note { x, y, contents, color, .. } => Ok(note(doc, *x, *y, contents, *color)),
        AnnotSpec::Ink { strokes, color, width, .. } => ink(doc, strokes, *color, *width),
        AnnotSpec::Shape { shape, rect, color, width, fill, rotation, .. } => Ok(shape_annot(doc, *shape, norm(*rect), *color, *width, *fill, rotation.unwrap_or(0.0))),
        AnnotSpec::Line { from, to, color, width, arrow, .. } => Ok(line(doc, *from, *to, *color, *width, *arrow)),
        AnnotSpec::FreeText { rect, text, font_size, color, .. } => Ok(free_text(doc, norm(*rect), text, *font_size, *color)),
        AnnotSpec::Image { rect, data, label, .. } => image(doc, norm(*rect), data, label.as_deref()),
    }
}

fn markup(doc: &mut Document, style: MarkupStyle, rects: &[[f64; 4]], color: [f32; 3], opacity: Option<f32>, contents: Option<&str>) -> AppResult<ObjectId> {
    if rects.is_empty() {
        return Err(AppError::msg("Markup needs at least one rectangle."));
    }
    let rects: Vec<[f64; 4]> = rects.iter().map(|r| norm(*r)).collect();
    let all = bounds(rects.iter().flat_map(|r| [[r[0], r[1]], [r[2], r[3]]]));
    let (subtype, default_opacity) = match style {
        MarkupStyle::Highlight => ("Highlight", 0.4),
        MarkupStyle::Underline => ("Underline", 1.0),
        MarkupStyle::Strikeout => ("StrikeOut", 1.0),
    };
    let opacity = opacity.unwrap_or(default_opacity).clamp(0.05, 1.0);

    let mut c = String::from("/GS gs\n");
    match style {
        MarkupStyle::Highlight => {
            c += &format!("{} rg\n", rg(color));
            for r in &rects {
                c += &format!("{} {} {} {} re f\n", f(r[0]), f(r[1]), f(r[2] - r[0]), f(r[3] - r[1]));
            }
        }
        _ => {
            c += &format!("{} RG 1 w\n", rg(color));
            for r in &rects {
                let y = if style == MarkupStyle::Underline { r[1] + 1.0 } else { (r[1] + r[3]) / 2.0 };
                c += &format!("{} {} m {} {} l S\n", f(r[0]), f(y), f(r[2]), f(y));
            }
        }
    }
    let gs = dictionary! {
        "Type" => "ExtGState", "ca" => Object::Real(opacity), "CA" => Object::Real(opacity),
        "BM" => if style == MarkupStyle::Highlight { "Multiply" } else { "Normal" },
    };
    let ap = form_xobject(doc, pad(all, 1.0), c.into_bytes(), dictionary! { "ExtGState" => dictionary! { "GS" => gs } });

    let mut quads = vec![];
    for r in &rects {
        // Acrobat's de-facto order: top-left, top-right, bottom-left, bottom-right.
        for v in [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]] {
            quads.push(real(v));
        }
    }
    let mut d = base_annot(subtype, pad(all, 1.0), color);
    d.set("QuadPoints", quads);
    d.set("CA", Object::Real(opacity));
    if let Some(t) = contents.filter(|t| !t.is_empty()) {
        d.set("Contents", text_string(t));
    }
    set_ap(&mut d, ap);
    Ok(doc.add_object(d))
}

fn note(doc: &mut Document, x: f64, y: f64, contents: &str, color: [f32; 3]) -> ObjectId {
    let r = [x, y - 20.0, x + 20.0, y];
    let c = format!(
        "{} rg 0 0 0 RG 0.8 w {} {} 20 20 re B\n0 0 0 RG 0.8 w {} {} m {} {} l S {} {} m {} {} l S {} {} m {} {} l S\n",
        rg(color), f(r[0]), f(r[1]),
        f(r[0] + 4.0), f(r[1] + 14.0), f(r[0] + 16.0), f(r[1] + 14.0),
        f(r[0] + 4.0), f(r[1] + 10.0), f(r[0] + 16.0), f(r[1] + 10.0),
        f(r[0] + 4.0), f(r[1] + 6.0), f(r[0] + 12.0), f(r[1] + 6.0),
    );
    let ap = form_xobject(doc, r, c.into_bytes(), Dictionary::new());
    let mut d = base_annot("Text", r, color);
    d.set("Name", "Comment");
    d.set("Contents", text_string(contents));
    d.set("Open", false);
    set_ap(&mut d, ap);
    doc.add_object(d)
}

fn ink(doc: &mut Document, strokes: &[Vec<[f64; 2]>], color: [f32; 3], width: f64) -> AppResult<ObjectId> {
    let strokes: Vec<&Vec<[f64; 2]>> = strokes.iter().filter(|s| !s.is_empty()).collect();
    if strokes.is_empty() {
        return Err(AppError::msg("Drawing has no points."));
    }
    let w = width.max(0.25);
    let all = pad(bounds(strokes.iter().flat_map(|s| s.iter().copied())), w);
    let mut c = format!("{} RG {} w 1 J 1 j\n", rg(color), f(w));
    for s in &strokes {
        c += &format!("{} {} m ", f(s[0][0]), f(s[0][1]));
        if s.len() == 1 {
            c += &format!("{} {} l ", f(s[0][0] + 0.01), f(s[0][1]));
        }
        for p in &s[1..] {
            c += &format!("{} {} l ", f(p[0]), f(p[1]));
        }
        c += "S\n";
    }
    let ap = form_xobject(doc, all, c.into_bytes(), Dictionary::new());
    let ink_list: Vec<Object> = strokes
        .iter()
        .map(|s| Object::Array(s.iter().flat_map(|p| [real(p[0]), real(p[1])]).collect()))
        .collect();
    let mut d = base_annot("Ink", all, color);
    d.set("InkList", ink_list);
    d.set("BS", dictionary! { "W" => real(w) });
    set_ap(&mut d, ap);
    Ok(doc.add_object(d))
}

/// `rotation` is in degrees, clockwise as seen on the page, about the centre of `r`.
/// The annotation rectangle and appearance box become the bounds of the rotated shape.
fn shape_annot(doc: &mut Document, shape: ShapeKind, r: [f64; 4], color: [f32; 3], width: f64, fill: Option<[f32; 3]>, rotation: f64) -> ObjectId {
    let w = width.max(0.25);
    let (cx, cy) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
    let (hw, hh) = ((r[2] - r[0]) / 2.0, (r[3] - r[1]) / 2.0);
    // PDF angles run counter-clockwise, the UI's run clockwise.
    let theta = -rotation.to_radians();
    let (cs, sn) = (theta.cos(), theta.sin());
    let bounds_rect = if rotation.rem_euclid(360.0).abs() < 1e-6 {
        r
    } else {
        let (bw, bh) = match shape {
            ShapeKind::Rect => (hw * cs.abs() + hh * sn.abs(), hw * sn.abs() + hh * cs.abs()),
            ShapeKind::Ellipse => (((hw * cs).powi(2) + (hh * sn).powi(2)).sqrt(), ((hw * sn).powi(2) + (hh * cs).powi(2)).sqrt()),
        };
        [cx - bw - w / 2.0, cy - bh - w / 2.0, cx + bw + w / 2.0, cy + bh + w / 2.0]
    };
    // Path in local coordinates centred on the origin, inset by half the stroke.
    let (rx, ry) = ((hw - w / 2.0).max(0.1), (hh - w / 2.0).max(0.1));
    let mut c = format!("q {} {} {} {} {} {} cm\n{} RG {} w\n", f(cs), f(sn), f(-sn), f(cs), f(cx), f(cy), rg(color), f(w));
    if let Some(fc) = fill {
        c += &format!("{} rg\n", rg(fc));
    }
    match shape {
        ShapeKind::Rect => c += &format!("{} {} {} {} re ", f(-rx), f(-ry), f(2.0 * rx), f(2.0 * ry)),
        ShapeKind::Ellipse => {
            const K: f64 = 0.552_284_75;
            c += &format!("{} 0 m ", f(rx));
            c += &format!("{} {} {} {} 0 {} c ", f(rx), f(K * ry), f(K * rx), f(ry), f(ry));
            c += &format!("{} {} {} {} {} 0 c ", f(-K * rx), f(ry), f(-rx), f(K * ry), f(-rx));
            c += &format!("{} {} {} {} 0 {} c ", f(-rx), f(-K * ry), f(-K * rx), f(-ry), f(-ry));
            c += &format!("{} {} {} {} {} 0 c h ", f(K * rx), f(-ry), f(rx), f(-K * ry), f(rx));
        }
    }
    c += if fill.is_some() { "B\nQ\n" } else { "S\nQ\n" };
    let ap = form_xobject(doc, bounds_rect, c.into_bytes(), Dictionary::new());
    let mut d = base_annot(if shape == ShapeKind::Rect { "Square" } else { "Circle" }, bounds_rect, color);
    d.set("BS", dictionary! { "W" => real(w) });
    if let Some(fc) = fill {
        d.set("IC", color_obj(fc));
    }
    set_ap(&mut d, ap);
    doc.add_object(d)
}

fn line(doc: &mut Document, a: [f64; 2], b: [f64; 2], color: [f32; 3], width: f64, arrow: bool) -> ObjectId {
    let w = width.max(0.25);
    let head = (w * 4.0).max(7.0);
    let mut c = format!("{} RG {} w 1 J 1 j\n{} {} m {} {} l S\n", rg(color), f(w), f(a[0]), f(a[1]), f(b[0]), f(b[1]));
    if arrow {
        let ang = (b[1] - a[1]).atan2(b[0] - a[0]);
        for da in [0.45f64, -0.45] {
            let t = ang + std::f64::consts::PI + da;
            c += &format!("{} {} m {} {} l S\n", f(b[0]), f(b[1]), f(b[0] + head * t.cos()), f(b[1] + head * t.sin()));
        }
    }
    let r = pad(bounds([a, b].into_iter()), head.max(w));
    let ap = form_xobject(doc, r, c.into_bytes(), Dictionary::new());
    let mut d = base_annot("Line", r, color);
    d.set("L", vec![real(a[0]), real(a[1]), real(b[0]), real(b[1])]);
    d.set("LE", vec![Object::from("None"), Object::from(if arrow { "OpenArrow" } else { "None" })]);
    d.set("BS", dictionary! { "W" => real(w) });
    set_ap(&mut d, ap);
    doc.add_object(d)
}

fn win_ansi(s: &str) -> Vec<u8> {
    let mut out = vec![];
    for ch in s.chars() {
        let b = match ch as u32 {
            c @ 0x20..=0x7E | c @ 0xA0..=0xFF => c as u8,
            _ => b'?',
        };
        match b {
            b'(' | b')' | b'\\' => {
                out.push(b'\\');
                out.push(b);
            }
            _ => out.push(b),
        }
    }
    out
}

fn wrap(text: &str, max_chars: usize) -> Vec<String> {
    let mut lines = vec![];
    for para in text.split('\n') {
        let mut cur = String::new();
        for word in para.split_whitespace() {
            if !cur.is_empty() && cur.chars().count() + 1 + word.chars().count() > max_chars {
                lines.push(std::mem::take(&mut cur));
            }
            if !cur.is_empty() {
                cur.push(' ');
            }
            cur.push_str(word);
        }
        lines.push(cur);
    }
    lines
}

fn free_text(doc: &mut Document, r: [f64; 4], text: &str, fs: f64, color: [f32; 3]) -> ObjectId {
    let fs = fs.clamp(4.0, 144.0);
    let max_chars = (((r[2] - r[0]) - 4.0) / (fs * 0.5)).floor().max(1.0) as usize;
    let mut c: Vec<u8> = format!("BT /Helv {} Tf {} rg {} TL {} {} Td\n", f(fs), rg(color), f(fs * 1.2), f(r[0] + 2.0), f(r[3] - fs)).into_bytes();
    for (i, line) in wrap(text, max_chars).iter().enumerate() {
        if i > 0 {
            c.extend_from_slice(b"T*\n");
        }
        c.push(b'(');
        c.extend(win_ansi(line));
        c.extend_from_slice(b") Tj\n");
    }
    c.extend_from_slice(b"ET\n");
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
    let ap = form_xobject(doc, r, c, dictionary! { "Font" => dictionary! { "Helv" => font } });
    let mut d = base_annot("FreeText", r, color);
    d.set("Contents", text_string(text));
    d.set("DA", Object::String(format!("/Helv {} Tf {} rg", f(fs), rg(color)).into_bytes(), lopdf::StringFormat::Literal));
    set_ap(&mut d, ap);
    doc.add_object(d)
}

fn image(doc: &mut Document, r: [f64; 4], data: &str, label: Option<&str>) -> AppResult<ObjectId> {
    let b64 = data.split_once(',').map(|(_, b)| b).unwrap_or(data);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| AppError::msg(format!("Image data is not valid base64: {e}")))?;
    let mut img = image::load_from_memory(&bytes).map_err(|e| AppError::msg(format!("Could not read image: {e}")))?;
    if img.width() > 1200 {
        let h = (img.height() as f64 * 1200.0 / img.width() as f64).max(1.0) as u32;
        img = img.resize(1200, h, image::imageops::FilterType::Lanczos3);
    }
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb = Vec::with_capacity((w * h * 3) as usize);
    let mut alpha = Vec::with_capacity((w * h) as usize);
    for p in rgba.pixels() {
        rgb.extend_from_slice(&p.0[..3]);
        alpha.push(p.0[3]);
    }
    let mut dict = dictionary! {
        "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64,
        "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8,
    };
    if alpha.iter().any(|a| *a != 255) {
        let mut sm = Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
            alpha,
        );
        let _ = sm.compress();
        dict.set("SMask", doc.add_object(sm));
    }
    let mut s = Stream::new(dict, rgb);
    let _ = s.compress();
    let img_id = doc.add_object(s);

    let c = format!("q {} 0 0 {} {} {} cm /Im0 Do Q\n", f(r[2] - r[0]), f(r[3] - r[1]), f(r[0]), f(r[1]));
    let ap = form_xobject(doc, r, c.into_bytes(), dictionary! { "XObject" => dictionary! { "Im0" => img_id } });
    let mut d = base_annot("Stamp", r, [0.0, 0.0, 0.0]);
    d.remove(b"C");
    d.set("Name", "VellumStamp");
    if let Some(l) = label {
        d.set("Contents", text_string(l));
    }
    set_ap(&mut d, ap);
    Ok(doc.add_object(d))
}

// ---------------------------------------------------------------- forms

pub struct Field {
    pub name: String,
    pub id: ObjectId,
    pub ft: Vec<u8>,
    pub flags: i64,
}

/// All terminal form fields under the given AcroForm root field ids, with fully qualified names.
pub fn collect_form_fields(doc: &Document, roots: &[ObjectId]) -> Vec<Field> {
    let mut out = vec![];
    collect_fields(doc, roots, "", b"", 0, 0, &mut out);
    out
}

fn decode_pdf_string(o: &Object) -> Option<String> {
    match o {
        Object::String(b, _) if b.starts_with(&[0xFE, 0xFF]) => {
            let u: Vec<u16> = b[2..].chunks(2).filter(|c| c.len() == 2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
            Some(String::from_utf16_lossy(&u))
        }
        Object::String(b, _) => Some(b.iter().map(|c| *c as char).collect()),
        _ => None,
    }
}

fn collect_fields(doc: &Document, ids: &[ObjectId], prefix: &str, ft: &[u8], flags: i64, depth: u32, out: &mut Vec<Field>) {
    if depth > 32 {
        return;
    }
    for id in ids {
        let Ok(d) = doc.get_dictionary(*id) else { continue };
        let partial = d.get(b"T").ok().and_then(decode_pdf_string);
        let name = match (&partial, prefix.is_empty()) {
            (Some(p), true) => p.clone(),
            (Some(p), false) => format!("{prefix}.{p}"),
            (None, _) => prefix.to_string(),
        };
        let ft_here = d.get(b"FT").and_then(Object::as_name).map(|n| n.to_vec()).unwrap_or_else(|_| ft.to_vec());
        let flags_here = d.get(b"Ff").and_then(Object::as_i64).unwrap_or(flags);
        let kids: Vec<ObjectId> = d
            .get(b"Kids")
            .and_then(Object::as_array)
            .map(|a| a.iter().filter_map(|k| k.as_reference().ok()).collect())
            .unwrap_or_default();
        let has_field_kids = kids.iter().any(|k| doc.get_dictionary(*k).map(|kd| kd.has(b"T")).unwrap_or(false));
        if has_field_kids {
            collect_fields(doc, &kids, &name, &ft_here, flags_here, depth + 1, out);
        } else if partial.is_some() {
            out.push(Field { name, id: *id, ft: ft_here, flags: flags_here });
        }
    }
}

fn on_state(doc: &Document, widget: ObjectId) -> Option<Vec<u8>> {
    let d = doc.get_dictionary(widget).ok()?;
    let ap = match d.get(b"AP").ok()? {
        Object::Reference(r) => doc.get_dictionary(*r).ok()?,
        Object::Dictionary(x) => x,
        _ => return None,
    };
    let n = match ap.get(b"N").ok()? {
        Object::Reference(r) => doc.get_dictionary(*r).ok()?,
        Object::Dictionary(x) => x,
        _ => return None,
    };
    n.iter().map(|(k, _)| k.clone()).find(|k| k.as_slice() != b"Off")
}

pub fn set_form_values(doc: &mut Document, values: &[FormValue]) -> AppResult<usize> {
    let acro = doc.catalog()?.get(b"AcroForm").ok().cloned().ok_or_else(|| AppError::msg("This PDF has no fillable form fields."))?;
    let acro_dict = match &acro {
        Object::Reference(r) => doc.get_dictionary(*r)?.clone(),
        Object::Dictionary(d) => d.clone(),
        _ => return Err(AppError::msg("Form definition is malformed.")),
    };
    let roots: Vec<ObjectId> = acro_dict
        .get(b"Fields")
        .and_then(Object::as_array)
        .map(|a| a.iter().filter_map(|o| o.as_reference().ok()).collect())
        .unwrap_or_default();
    let fields = collect_form_fields(doc, &roots);

    let mut set = 0;
    for v in values {
        let Some(field) = fields.iter().find(|fl| fl.name == v.name) else { continue };
        let kids: Vec<ObjectId> = doc
            .get_dictionary(field.id)?
            .get(b"Kids")
            .and_then(Object::as_array)
            .map(|a| a.iter().filter_map(|k| k.as_reference().ok()).collect())
            .unwrap_or_default();
        let widgets = if kids.is_empty() { vec![field.id] } else { kids };
        match field.ft.as_slice() {
            b"Tx" | b"Ch" => {
                let s = match &v.value {
                    Value::String(s) => s.clone(),
                    Value::Null => String::new(),
                    other => other.to_string(),
                };
                doc.get_dictionary_mut(field.id)?.set("V", text_string(&s));
                set += 1;
            }
            b"Btn" => {
                let is_push = field.flags & (1 << 16) != 0;
                let is_radio = field.flags & (1 << 15) != 0;
                if is_push {
                    continue;
                }
                let chosen: Vec<u8> = if is_radio {
                    v.value.as_str().unwrap_or("Off").as_bytes().to_vec()
                } else {
                    let checked = match &v.value {
                        Value::Bool(b) => *b,
                        Value::String(s) => !matches!(s.to_lowercase().as_str(), "" | "off" | "false" | "no" | "0"),
                        _ => false,
                    };
                    if checked { on_state(doc, widgets[0]).unwrap_or_else(|| b"Yes".to_vec()) } else { b"Off".to_vec() }
                };
                for w in &widgets {
                    let state = if is_radio {
                        if on_state(doc, *w).as_deref() == Some(chosen.as_slice()) { chosen.clone() } else { b"Off".to_vec() }
                    } else {
                        chosen.clone()
                    };
                    doc.get_dictionary_mut(*w)?.set("AS", Object::Name(state));
                }
                doc.get_dictionary_mut(field.id)?.set("V", Object::Name(chosen));
                set += 1;
            }
            _ => {}
        }
    }
    // Ask viewers to regenerate field appearances from /V.
    match acro {
        Object::Reference(r) => doc.get_dictionary_mut(r)?.set("NeedAppearances", true),
        _ => doc.catalog_mut()?.get_mut(b"AcroForm").and_then(Object::as_dict_mut)?.set("NeedAppearances", true),
    }
    Ok(set)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::testutil::make_pdf;

    fn tiny_png() -> String {
        let img = image::RgbaImage::from_pixel(4, 2, image::Rgba([10, 20, 30, 128]));
        let mut buf = std::io::Cursor::new(vec![]);
        image::DynamicImage::ImageRgba8(img).write_to(&mut buf, image::ImageFormat::Png).unwrap();
        format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(buf.into_inner()))
    }

    #[test]
    fn writes_every_annotation_kind_with_appearance() {
        let mut doc = make_pdf(&["hello"]);
        let specs = vec![
            AnnotSpec::Markup { page: 1, style: MarkupStyle::Highlight, rects: vec![[72.0, 690.0, 150.0, 715.0]], color: [1.0, 0.9, 0.2], opacity: None, contents: Some("note".into()) },
            AnnotSpec::Markup { page: 1, style: MarkupStyle::Underline, rects: vec![[72.0, 690.0, 150.0, 715.0]], color: [0.0, 0.0, 1.0], opacity: None, contents: None },
            AnnotSpec::Note { page: 1, x: 300.0, y: 600.0, contents: "გამარჯობა".into(), color: [1.0, 0.85, 0.2] },
            AnnotSpec::Ink { page: 1, strokes: vec![vec![[10.0, 10.0], [20.0, 25.0], [40.0, 12.0]]], color: [0.9, 0.1, 0.1], width: 2.0 },
            AnnotSpec::Shape { page: 1, shape: ShapeKind::Ellipse, rect: [100.0, 100.0, 200.0, 160.0], color: [0.0, 0.0, 0.0], width: 1.5, fill: None, rotation: None },
            AnnotSpec::Shape { page: 1, shape: ShapeKind::Rect, rect: [220.0, 100.0, 320.0, 160.0], color: [0.0, 0.0, 0.0], width: 1.5, fill: Some([0.9, 0.9, 1.0]), rotation: Some(30.0) },
            AnnotSpec::Line { page: 1, from: [50.0, 50.0], to: [150.0, 90.0], color: [0.0, 0.5, 0.0], width: 2.0, arrow: true },
            AnnotSpec::FreeText { page: 1, rect: [72.0, 400.0, 250.0, 460.0], text: "A (typed) note\nsecond line".into(), font_size: 12.0, color: [0.0, 0.0, 0.0] },
            AnnotSpec::Image { page: 1, rect: [400.0, 100.0, 500.0, 150.0], data: tiny_png(), label: Some("Signature".into()) },
        ];
        assert_eq!(apply(&mut doc, &specs, &[]).unwrap(), specs.len());

        let mut buf = vec![];
        doc.save_to(&mut buf).unwrap();
        let re = Document::load_mem(&buf).unwrap();
        let page = re.get_pages()[&1];
        let annots = re.get_dictionary(page).unwrap().get(b"Annots").unwrap().as_array().unwrap();
        assert_eq!(annots.len(), specs.len());
        for a in annots {
            let d = re.get_dictionary(a.as_reference().unwrap()).unwrap();
            assert!(d.has(b"AP"), "annotation without appearance: {:?}", d.get(b"Subtype"));
        }
    }

    #[test]
    fn appends_to_existing_annots() {
        let mut doc = make_pdf(&["x"]);
        let one = |t: &str| AnnotSpec::Note { page: 1, x: 10.0, y: 100.0, contents: t.into(), color: [1.0, 1.0, 0.0] };
        apply(&mut doc, &[one("a")], &[]).unwrap();
        apply(&mut doc, &[one("b")], &[]).unwrap();
        let page = doc.get_pages()[&1];
        assert_eq!(doc.get_dictionary(page).unwrap().get(b"Annots").unwrap().as_array().unwrap().len(), 2);
    }

    #[test]
    fn fills_text_and_checkbox_fields() {
        let mut doc = make_pdf(&["form"]);
        let on = doc.add_object(Stream::new(dictionary! {}, vec![]));
        let off = doc.add_object(Stream::new(dictionary! {}, vec![]));
        let name_field = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => Object::string_literal("name"), "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()] });
        let agree = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Widget", "FT" => "Btn", "T" => Object::string_literal("agree"),
            "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()], "AS" => "Off",
            "AP" => dictionary! { "N" => dictionary! { "Tick" => on, "Off" => off } },
        });
        let root = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        doc.get_dictionary_mut(root).unwrap().set("AcroForm", dictionary! { "Fields" => vec![Object::Reference(name_field), Object::Reference(agree)] });

        let n = set_form_values(
            &mut doc,
            &[
                FormValue { name: "name".into(), value: Value::String("Nino".into()) },
                FormValue { name: "agree".into(), value: Value::Bool(true) },
                FormValue { name: "missing".into(), value: Value::Bool(true) },
            ],
        )
        .unwrap();
        assert_eq!(n, 2);
        assert_eq!(decode_pdf_string(doc.get_dictionary(name_field).unwrap().get(b"V").unwrap()).unwrap(), "Nino");
        assert_eq!(doc.get_dictionary(agree).unwrap().get(b"AS").unwrap().as_name().unwrap(), b"Tick");
        let acro = doc.catalog().unwrap().get(b"AcroForm").unwrap().as_dict().unwrap();
        assert_eq!(acro.get(b"NeedAppearances").unwrap().as_bool().unwrap(), true);
    }

    #[test]
    fn rejects_bad_page() {
        let mut doc = make_pdf(&["x"]);
        let r = apply(&mut doc, &[AnnotSpec::Note { page: 9, x: 0.0, y: 0.0, contents: "".into(), color: [0.0; 3] }], &[]);
        assert!(r.is_err());
    }
}
