//! Comments written into PDFs as standard annotations, in an incremental update.
//!
//! The original bytes are kept as they are and the changes are appended after
//! them (new objects, a new cross-reference section and a trailer whose /Prev
//! points at the old one), as Acrobat does when it saves comments. That keeps
//! digital signatures and everything we don't understand intact, and any PDF
//! viewer (Acrobat, Edge, Preview, pdf.js, ...) shows the comments:
//!
//! - a comment on selected text is a /Highlight with /QuadPoints,
//! - a rectangle is a /Square, a freehand area an /Ink annotation,
//! - a reply is a /Text annotation with /IRT pointing at the comment it answers
//!   (the PDF way of threading, which Acrobat reads and writes too).
//!
//! Every annotation gets an appearance stream (/AP), so viewers needn't draw it
//! themselves. Replies get an empty one: they belong in the comment list, not
//! as a note icon on the page.

use lopdf::{Dictionary, Document, Object, ObjectId, StringFormat};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;

/// An indirect object reference as pdf.js reports annotation ids ("12R", "12R3").
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash)]
pub struct RefId {
    pub num: u32,
    #[serde(default, rename = "gen")]
    pub generation: u16,
}

impl From<RefId> for ObjectId {
    fn from(r: RefId) -> Self {
        (r.num, r.generation)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CommentKind {
    Highlight,
    Rectangle,
    Freehand,
    Reply,
}

/// A new comment. Coordinates are PDF user space of its page.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewComment {
    /// 1-based page number.
    pub page: u32,
    pub kind: CommentKind,
    pub contents: String,
    pub author: String,
    /// A PDF date ("D:20261127120000+01'00'").
    pub date: String,
    /// A unique name (/NM), so other apps can tell comments apart.
    pub id: String,
    /// Stroke or highlight colour, 0..1 per channel.
    pub color: [f32; 3],
    /// Highlight: one quadrilateral per line of text, x1 y1 (top left) x2 y2 (top right) x3 y3 (bottom left) x4 y4 (bottom right).
    #[serde(default)]
    pub quads: Vec<[f32; 8]>,
    /// Rectangle: the area; reply: the comment it answers' rectangle.
    #[serde(default)]
    pub rect: Option<[f32; 4]>,
    /// Freehand: the outline's points, in order.
    #[serde(default)]
    pub path: Vec<[f32; 2]>,
    /// Reply: the comment it answers.
    #[serde(default)]
    pub in_reply_to: Option<RefId>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Edit {
    Add(NewComment),
    /// Removes annotations (and their pop-up windows) from a page.
    Delete { page: u32, refs: Vec<RefId> },
}

const LINE_WIDTH: f32 = 2.0;

/// Applies the edits and returns the updated file.
pub fn apply(original: &[u8], edits: &[Edit]) -> Result<Vec<u8>, String> {
    let doc = Document::load_mem(original).map_err(|e| format!("Couldn't read the PDF: {e}"))?;
    // lopdf decrypts what it can on load (and drops /Encrypt from its trailer); new objects
    // would have to be encrypted to match, which this writer doesn't do.
    if doc.was_encrypted() || doc.trailer.has(b"Encrypt") {
        return Err("Comments can't be saved in encrypted (password-protected) PDFs yet.".into());
    }
    let pages = doc.get_pages();
    let size = doc.trailer.get(b"Size").and_then(Object::as_i64).unwrap_or(0).max(0) as u32;
    let mut update = Update { doc: &doc, next_id: size.max(doc.max_id + 1), objects: BTreeMap::new(), annots: HashMap::new() };

    for edit in edits {
        match edit {
            Edit::Add(comment) => {
                let page_id = *pages.get(&comment.page).ok_or_else(|| format!("The document has no page {}", comment.page))?;
                let annot = update.add_comment(page_id, comment)?;
                update.annots_mut(page_id)?.push(Object::Reference(annot));
            }
            Edit::Delete { page, refs } => {
                let page_id = *pages.get(page).ok_or_else(|| format!("The document has no page {page}"))?;
                let mut gone: HashSet<ObjectId> = refs.iter().map(|&r| r.into()).collect();
                // Their pop-up windows go too.
                for &id in refs {
                    if let Ok(Object::Reference(popup)) = doc.get_dictionary(id.into()).and_then(|d| d.get(b"Popup")) {
                        gone.insert(*popup);
                    }
                }
                update.annots_mut(page_id)?.retain(|o| !matches!(o, Object::Reference(id) if gone.contains(id)));
            }
        }
    }
    update.finish(original)
}

/// Where a page's /Annots array lives.
enum AnnotsAt {
    /// Directly in the page dictionary (or missing).
    Page,
    /// In an array object of its own.
    Array(ObjectId),
}

struct Update<'a> {
    doc: &'a Document,
    next_id: u32,
    /// New and changed objects.
    objects: BTreeMap<ObjectId, Object>,
    /// Changed /Annots arrays by page.
    annots: HashMap<ObjectId, (AnnotsAt, Vec<Object>)>,
}

impl Update<'_> {
    fn add(&mut self, object: Object) -> ObjectId {
        let id = (self.next_id, 0);
        self.next_id += 1;
        self.objects.insert(id, object);
        id
    }

    fn annots_mut(&mut self, page_id: ObjectId) -> Result<&mut Vec<Object>, String> {
        if !self.annots.contains_key(&page_id) {
            let page = self.doc.get_dictionary(page_id).map_err(|e| e.to_string())?;
            let entry = match page.get(b"Annots") {
                Ok(Object::Reference(id)) => (AnnotsAt::Array(*id), self.doc.get_object(*id).and_then(Object::as_array).cloned().unwrap_or_default()),
                Ok(Object::Array(items)) => (AnnotsAt::Page, items.clone()),
                _ => (AnnotsAt::Page, Vec::new()),
            };
            self.annots.insert(page_id, entry);
        }
        Ok(&mut self.annots.get_mut(&page_id).unwrap().1)
    }

    fn add_comment(&mut self, page_id: ObjectId, c: &NewComment) -> Result<ObjectId, String> {
        let [r, g, b] = c.color.map(|v| v.clamp(0.0, 1.0));
        let mut annot = Dictionary::new();
        annot.set("Type", Object::Name(b"Annot".to_vec()));
        annot.set("Contents", text_string(&c.contents));
        annot.set("T", text_string(&c.author));
        annot.set("M", Object::String(c.date.as_bytes().to_vec(), StringFormat::Literal));
        annot.set("CreationDate", Object::String(c.date.as_bytes().to_vec(), StringFormat::Literal));
        annot.set("NM", text_string(&c.id));
        annot.set("P", Object::Reference(page_id));
        annot.set("C", Object::Array(vec![r.into(), g.into(), b.into()]));
        // Print.
        annot.set("F", 4);

        let mut resources = None;
        let (subtype, subject, rect, content) = match c.kind {
            CommentKind::Highlight => {
                if c.quads.is_empty() {
                    return Err("A highlight needs at least one line of text".into());
                }
                let points: Vec<[f32; 2]> = c.quads.iter().flat_map(|q| [[q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]]]).collect();
                let rect = bounds(&points, 0.0);
                annot.set("QuadPoints", Object::Array(c.quads.iter().flatten().map(|&v| v.into()).collect()));
                let mut ops = format!("/GS0 gs {} {} {} rg\n", num(r), num(g), num(b));
                for q in &c.quads {
                    // Top left, top right, bottom right, bottom left.
                    let _ = writeln!(ops, "{} {} m {} {} l {} {} l {} {} l h f", num(q[0]), num(q[1]), num(q[2]), num(q[3]), num(q[6]), num(q[7]), num(q[4]), num(q[5]));
                }
                let mut gs = Dictionary::new();
                gs.set("Type", Object::Name(b"ExtGState".to_vec()));
                gs.set("BM", Object::Name(b"Multiply".to_vec()));
                let mut states = Dictionary::new();
                states.set("GS0", Object::Dictionary(gs));
                let mut res = Dictionary::new();
                res.set("ExtGState", Object::Dictionary(states));
                resources = Some(res);
                ("Highlight", "Highlight", rect, ops)
            }
            CommentKind::Rectangle => {
                let [x1, y1, x2, y2] = normalized(c.rect.ok_or("A rectangle needs an area")?);
                let half = LINE_WIDTH / 2.0;
                let rect = [x1 - half, y1 - half, x2 + half, y2 + half];
                annot.set("BS", border());
                let ops = format!("{} {} {} RG {} w {} {} {} {} re S\n", num(r), num(g), num(b), num(LINE_WIDTH), num(x1), num(y1), num(x2 - x1), num(y2 - y1));
                ("Square", "Rectangle", rect, ops)
            }
            CommentKind::Freehand => {
                if c.path.len() < 2 {
                    return Err("A freehand area needs at least two points".into());
                }
                let rect = bounds(&c.path, LINE_WIDTH);
                annot.set("InkList", Object::Array(vec![Object::Array(c.path.iter().flat_map(|p| [p[0].into(), p[1].into()]).collect())]));
                annot.set("BS", border());
                let mut ops = format!("{} {} {} RG {} w 1 J 1 j\n", num(r), num(g), num(b), num(LINE_WIDTH));
                for (i, p) in c.path.iter().enumerate() {
                    let _ = writeln!(ops, "{} {} {}", num(p[0]), num(p[1]), if i == 0 { "m" } else { "l" });
                }
                ops.push_str("S\n");
                ("Ink", "Freehand", rect, ops)
            }
            CommentKind::Reply => {
                let parent = c.in_reply_to.ok_or("A reply needs the comment it answers")?;
                self.doc.get_dictionary(parent.into()).map_err(|_| "The comment being answered isn't in the document".to_string())?;
                annot.set("IRT", Object::Reference(parent.into()));
                annot.set("RT", Object::Name(b"R".to_vec()));
                annot.set("Name", Object::Name(b"Comment".to_vec()));
                // Print, NoZoom, NoRotate: as Acrobat writes its replies.
                annot.set("F", 28);
                let [x1, _, _, y2] = normalized(c.rect.unwrap_or([0.0, 0.0, 0.0, 0.0]));
                ("Text", "Reply", [x1, y2 - 1.0, x1 + 1.0, y2], String::new())
            }
        };
        annot.set("Subtype", Object::Name(subtype.as_bytes().to_vec()));
        annot.set("Subj", text_string(subject));
        annot.set("Rect", Object::Array(rect.iter().map(|&v| v.into()).collect()));

        let mut form = Dictionary::new();
        form.set("Type", Object::Name(b"XObject".to_vec()));
        form.set("Subtype", Object::Name(b"Form".to_vec()));
        form.set("BBox", Object::Array(rect.iter().map(|&v| v.into()).collect()));
        if let Some(res) = resources {
            form.set("Resources", Object::Dictionary(res));
        }
        let appearance = self.add(Object::Stream(lopdf::Stream::new(form, content.into_bytes())));
        let mut ap = Dictionary::new();
        ap.set("N", Object::Reference(appearance));
        annot.set("AP", Object::Dictionary(ap));
        Ok(self.add(Object::Dictionary(annot)))
    }

    /// Appends the changed objects, a cross-reference section and a trailer to the original bytes.
    fn finish(mut self, original: &[u8]) -> Result<Vec<u8>, String> {
        for (page_id, (at, items)) in std::mem::take(&mut self.annots) {
            match at {
                AnnotsAt::Array(id) => {
                    self.objects.insert(id, Object::Array(items));
                }
                AnnotsAt::Page => {
                    let mut page = self.doc.get_dictionary(page_id).map_err(|e| e.to_string())?.clone();
                    page.set("Annots", Object::Array(items));
                    self.objects.insert(page_id, Object::Dictionary(page));
                }
            }
        }

        // A damaged file (e.g. its line endings were changed in transit, so the offsets are
        // off) can't be chained to: readers would have to repair it every time. Write it
        // out whole instead, which repairs it.
        let Some((prev, xref_is_stream)) = last_startxref(original).and_then(|offset| xref_kind(original, offset).map(|stream| (offset, stream))) else {
            return self.rewrite();
        };

        let mut out = original.to_vec();
        if !out.ends_with(b"\n") && !out.ends_with(b"\r") {
            out.push(b'\n');
        }
        let mut offsets: BTreeMap<ObjectId, usize> = BTreeMap::new();
        for (&id, object) in &self.objects {
            offsets.insert(id, out.len());
            out.extend_from_slice(format!("{} {} obj\n", id.0, id.1).as_bytes());
            write_object(&mut out, object);
            out.extend_from_slice(b"\nendobj\n");
        }

        let mut trailer = Dictionary::new();
        for key in [&b"Root"[..], b"Info", b"ID"] {
            if let Ok(value) = self.doc.trailer.get(key) {
                trailer.set(key, value.clone());
            }
        }
        trailer.set("Prev", prev as i64);

        let xref_offset = out.len();
        if xref_is_stream {
            // The old section is a cross-reference stream, so this one is too.
            let id = (self.next_id, 0);
            offsets.insert(id, xref_offset);
            // Object 0, the head of the free list, as writers conventionally repeat it.
            let mut data = vec![0, 0, 0, 0, 0, 0xFF, 0xFF];
            for (&(_, generation), &offset) in &offsets {
                data.push(1);
                data.extend_from_slice(&(offset as u32).to_be_bytes());
                data.extend_from_slice(&generation.to_be_bytes());
            }
            trailer.set("Type", Object::Name(b"XRef".to_vec()));
            trailer.set("Size", (id.0 + 1) as i64);
            trailer.set("W", Object::Array(vec![1.into(), 4.into(), 2.into()]));
            trailer.set("Index", Object::Array([(0, 1)].iter().chain(&subsections(&offsets)).flat_map(|&(start, count)| [Object::from(start as i64), Object::from(count as i64)]).collect()));
            out.extend_from_slice(format!("{} 0 obj\n", id.0).as_bytes());
            write_object(&mut out, &Object::Stream(lopdf::Stream::new(trailer, data)));
            out.extend_from_slice(b"\nendobj\n");
        } else {
            out.extend_from_slice(b"xref\n0 1\n0000000000 65535 f\r\n");
            let ids: Vec<(ObjectId, usize)> = offsets.iter().map(|(&id, &off)| (id, off)).collect();
            let mut i = 0;
            for (start, count) in subsections(&offsets) {
                out.extend_from_slice(format!("{start} {count}\n").as_bytes());
                for &((_, generation), offset) in &ids[i..i + count] {
                    out.extend_from_slice(format!("{offset:010} {generation:05} n\r\n").as_bytes());
                }
                i += count;
            }
            trailer.set("Size", self.next_id as i64);
            out.extend_from_slice(b"trailer\n");
            write_object(&mut out, &Object::Dictionary(trailer));
            out.push(b'\n');
        }
        out.extend_from_slice(format!("startxref\n{xref_offset}\n%%EOF\n").as_bytes());
        Ok(out)
    }
}

/// Whether `offset` starts a cross-reference stream (true) or table (false); None if it's neither.
fn xref_kind(bytes: &[u8], offset: usize) -> Option<bool> {
    let rest = bytes.get(offset..)?.trim_ascii_start();
    if rest.starts_with(b"xref") {
        return Some(false);
    }
    // "12 0 obj": an object, which should be the cross-reference stream.
    let mut words = rest.split(|b| b.is_ascii_whitespace()).filter(|w| !w.is_empty());
    let numeric = |w: Option<&[u8]>| w.is_some_and(|w| w.iter().all(u8::is_ascii_digit));
    (numeric(words.next()) && numeric(words.next()) && words.next().is_some_and(|w| w.starts_with(b"obj"))).then_some(true)
}

/// Where the file's last cross-reference section starts: the number after the last
/// "startxref". (lopdf's own record of it isn't filled in when loading from memory.)
fn last_startxref(bytes: &[u8]) -> Option<usize> {
    // The whole file: some PDFs carry kilobytes of padding or junk after %%EOF.
    let at = bytes.windows(9).rposition(|w| w == b"startxref")?;
    let digits: String = bytes[at + 9..].iter().skip_while(|b| b.is_ascii_whitespace()).take_while(|b| b.is_ascii_digit()).map(|&b| b as char).collect();
    digits.parse().ok().filter(|&offset| offset < bytes.len())
}

impl Update<'_> {
    /// The whole document written anew with the changes, for files whose structure is damaged.
    /// Refused for signed documents: rewriting would invalidate their signatures.
    fn rewrite(self) -> Result<Vec<u8>, String> {
        if is_signed(self.doc) {
            return Err("This PDF is signed but its structure is damaged, so comments can't be added without breaking the signature.".into());
        }
        let mut doc = self.doc.clone();
        doc.max_id = doc.max_id.max(self.next_id.saturating_sub(1));
        doc.objects.extend(self.objects);
        for key in [&b"Prev"[..], b"XRefStm", b"Type", b"W", b"Index", b"Filter", b"DecodeParms", b"Length"] {
            doc.trailer.remove(key);
        }
        let mut out = Vec::new();
        doc.save_to(&mut out).map_err(|e| format!("Couldn't write the PDF: {e}"))?;
        Ok(out)
    }
}

/// Whether the document has signature fields (/AcroForm /SigFlags with SignaturesExist).
fn is_signed(doc: &Document) -> bool {
    let catalog = doc.trailer.get(b"Root").and_then(Object::as_reference).and_then(|id| doc.get_dictionary(id));
    let form = catalog.and_then(|c| c.get(b"AcroForm")).and_then(|f| match f {
        Object::Reference(id) => doc.get_dictionary(*id),
        Object::Dictionary(d) => Ok(d),
        _ => Err(lopdf::Error::DictType { expected: "Dictionary", found: "other".into() }),
    });
    form.and_then(|f| f.get(b"SigFlags")).and_then(Object::as_i64).is_ok_and(|flags| flags & 1 != 0)
}

/// Runs of consecutive object numbers: (first, count).
fn subsections(offsets: &BTreeMap<ObjectId, usize>) -> Vec<(u32, usize)> {
    let mut runs: Vec<(u32, usize)> = Vec::new();
    for &(num, _) in offsets.keys() {
        match runs.last_mut() {
            Some((start, count)) if *start + *count as u32 == num => *count += 1,
            _ => runs.push((num, 1)),
        }
    }
    runs
}

fn border() -> Object {
    let mut bs = Dictionary::new();
    bs.set("W", LINE_WIDTH);
    bs.set("S", Object::Name(b"S".to_vec()));
    Object::Dictionary(bs)
}

fn normalized([x1, y1, x2, y2]: [f32; 4]) -> [f32; 4] {
    [x1.min(x2), y1.min(y2), x1.max(x2), y1.max(y2)]
}

fn bounds(points: &[[f32; 2]], pad: f32) -> [f32; 4] {
    let mut r = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for p in points {
        r = [r[0].min(p[0]), r[1].min(p[1]), r[2].max(p[0]), r[3].max(p[1])];
    }
    [r[0] - pad, r[1] - pad, r[2] + pad, r[3] + pad]
}

/// A PDF text string: plain ASCII as is, anything else as UTF-16BE with a byte order mark.
fn text_string(text: &str) -> Object {
    if text.bytes().all(|b| (0x20..0x7f).contains(&b) || b == b'\n' || b == b'\r' || b == b'\t') {
        Object::String(text.as_bytes().to_vec(), StringFormat::Literal)
    } else {
        let mut bytes = vec![0xFE, 0xFF];
        for unit in text.encode_utf16() {
            bytes.extend_from_slice(&unit.to_be_bytes());
        }
        Object::String(bytes, StringFormat::Hexadecimal)
    }
}

/// A number as PDF writes it: no exponent, at most 4 decimals.
fn num(value: f32) -> String {
    if !value.is_finite() {
        return "0".into();
    }
    let s = format!("{value:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" { "0".into() } else { s.into() }
}

fn write_object(out: &mut Vec<u8>, object: &Object) {
    match object {
        Object::Null => out.extend_from_slice(b"null"),
        Object::Boolean(b) => out.extend_from_slice(if *b { b"true" } else { b"false" }),
        Object::Integer(i) => out.extend_from_slice(i.to_string().as_bytes()),
        Object::Real(f) => out.extend_from_slice(num(*f).as_bytes()),
        Object::Name(name) => write_name(out, name),
        Object::String(bytes, StringFormat::Literal) => {
            out.push(b'(');
            for &b in bytes {
                match b {
                    b'(' | b')' | b'\\' => out.extend_from_slice(&[b'\\', b]),
                    b'\r' => out.extend_from_slice(b"\\r"),
                    b'\n' => out.extend_from_slice(b"\\n"),
                    _ => out.push(b),
                }
            }
            out.push(b')');
        }
        Object::String(bytes, StringFormat::Hexadecimal) => {
            out.push(b'<');
            for b in bytes {
                out.extend_from_slice(format!("{b:02X}").as_bytes());
            }
            out.push(b'>');
        }
        Object::Array(items) => {
            out.push(b'[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                write_object(out, item);
            }
            out.push(b']');
        }
        Object::Dictionary(dict) => write_dictionary(out, dict),
        Object::Stream(stream) => {
            let mut dict = stream.dict.clone();
            dict.set("Length", stream.content.len() as i64);
            write_dictionary(out, &dict);
            out.extend_from_slice(b"\nstream\n");
            out.extend_from_slice(&stream.content);
            out.extend_from_slice(b"\nendstream");
        }
        Object::Reference((num, generation)) => out.extend_from_slice(format!("{num} {generation} R").as_bytes()),
    }
}

fn write_dictionary(out: &mut Vec<u8>, dict: &Dictionary) {
    out.extend_from_slice(b"<<");
    for (key, value) in dict.iter() {
        write_name(out, key);
        out.push(b' ');
        write_object(out, value);
    }
    out.extend_from_slice(b">>");
}

fn write_name(out: &mut Vec<u8>, name: &[u8]) {
    out.push(b'/');
    for &b in name {
        if b <= b' ' || b >= 0x7f || b"()<>[]{}/%#".contains(&b) {
            out.extend_from_slice(format!("#{b:02X}").as_bytes());
        } else {
            out.push(b);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures").join(name)).unwrap()
    }

    fn sample() -> Vec<u8> {
        fixture("sample.pdf")
    }

    fn comment(kind: CommentKind) -> NewComment {
        NewComment {
            page: 1,
            kind,
            contents: "Looks good".into(),
            author: "Ann".into(),
            date: "D:20261127120000Z".into(),
            id: "c1".into(),
            color: [1.0, 0.8, 0.0],
            quads: vec![[72.0, 700.0, 200.0, 700.0, 72.0, 688.0, 200.0, 688.0]],
            rect: Some([100.0, 100.0, 200.0, 150.0]),
            path: vec![[10.0, 10.0], [50.0, 60.0], [90.0, 10.0], [10.0, 10.0]],
            in_reply_to: None,
        }
    }

    fn page_annots(doc: &Document, page: u32) -> Vec<(ObjectId, Dictionary)> {
        let page_id = doc.get_pages()[&page];
        let annots = doc.get_dictionary(page_id).unwrap().get(b"Annots").cloned().unwrap_or(Object::Array(vec![]));
        let annots = match annots {
            Object::Reference(id) => doc.get_object(id).unwrap().clone(),
            other => other,
        };
        annots
            .as_array()
            .unwrap()
            .iter()
            .map(|o| {
                let id = o.as_reference().unwrap();
                (id, doc.get_dictionary(id).unwrap().clone())
            })
            .collect()
    }

    /// The update's trailer points back at the original's last cross-reference section,
    /// and the new section has the same form (`marker`).
    fn assert_chained(original: &[u8], updated: &[u8], marker: &[u8]) {
        let appended = &updated[original.len()..];
        let prev = format!("/Prev {}", last_startxref(original).unwrap());
        assert!(appended.windows(prev.len()).any(|w| w == prev.as_bytes()), "{prev} in {}", String::from_utf8_lossy(appended));
        assert!(appended.windows(marker.len()).any(|w| w == marker), "a {} section", String::from_utf8_lossy(marker));
        assert_eq!(last_startxref(updated).map(|o| o > original.len()), Some(true));
    }

    fn subtype(d: &Dictionary) -> String {
        String::from_utf8_lossy(d.get(b"Subtype").unwrap().as_name().unwrap()).into_owned()
    }

    #[test]
    fn appends_comments_and_keeps_the_original_bytes() {
        let original = sample();
        let before = page_annots(&Document::load_mem(&original).unwrap(), 1).len();
        let edits: Vec<Edit> = [CommentKind::Highlight, CommentKind::Rectangle, CommentKind::Freehand].into_iter().map(|k| Edit::Add(comment(k))).collect();
        let updated = apply(&original, &edits).unwrap();
        assert!(updated.starts_with(&original), "an incremental update only appends");
        assert_chained(&original, &updated, b"xref");

        let doc = Document::load_mem(&updated).unwrap();
        let annots = page_annots(&doc, 1);
        assert_eq!(annots.len(), before + 3);
        let added: Vec<String> = annots[before..].iter().map(|(_, d)| subtype(d)).collect();
        assert_eq!(added, ["Highlight", "Square", "Ink"]);
        for (_, d) in &annots[before..] {
            assert_eq!(d.get(b"Contents").unwrap().as_str().unwrap(), b"Looks good");
            assert_eq!(d.get(b"T").unwrap().as_str().unwrap(), b"Ann");
            let ap = d.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
            assert!(doc.get_object(ap).unwrap().as_stream().is_ok());
        }
    }

    #[test]
    fn replies_point_at_their_comment_and_deleting_removes_them() {
        let first = apply(&sample(), &[Edit::Add(comment(CommentKind::Rectangle))]).unwrap();
        let doc = Document::load_mem(&first).unwrap();
        let (parent, _) = *page_annots(&doc, 1).last().unwrap();
        let reply = NewComment { kind: CommentKind::Reply, contents: "Réponse ✓".into(), in_reply_to: Some(RefId { num: parent.0, generation: parent.1 }), ..comment(CommentKind::Reply) };
        let second = apply(&first, &[Edit::Add(reply)]).unwrap();
        assert!(second.starts_with(&first));

        let doc = Document::load_mem(&second).unwrap();
        let annots = page_annots(&doc, 1);
        let (reply_id, reply) = annots.last().unwrap().clone();
        assert_eq!(subtype(&reply), "Text");
        assert_eq!(reply.get(b"IRT").unwrap().as_reference().unwrap(), parent);
        let contents = reply.get(b"Contents").unwrap().as_str().unwrap();
        assert_eq!(&contents[..2], &[0xFE, 0xFF]);
        let units: Vec<u16> = contents[2..].chunks(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        assert_eq!(String::from_utf16(&units).unwrap(), "Réponse ✓");

        let refs = [parent, reply_id].map(|(num, generation)| RefId { num, generation }).to_vec();
        let third = apply(&second, &[Edit::Delete { page: 1, refs }]).unwrap();
        let doc = Document::load_mem(&third).unwrap();
        assert!(page_annots(&doc, 1).iter().all(|(id, _)| *id != parent && *id != reply_id));
    }

    #[test]
    fn updates_files_with_cross_reference_streams() {
        let mut doc = Document::load_mem(&sample()).unwrap();
        let mut modern = Vec::new();
        doc.save_with_options(&mut modern, lopdf::SaveOptions::builder().use_object_streams(true).use_xref_streams(true).build()).unwrap();
        assert!(!modern.windows(5).any(|w| w == b"\nxref"), "the test file should use an xref stream");

        let updated = apply(&modern, &[Edit::Add(comment(CommentKind::Highlight))]).unwrap();
        assert!(updated.starts_with(&modern));
        assert_chained(&modern, &updated, b"/Type /XRef");
        let doc = Document::load_mem(&updated).unwrap();
        assert_eq!(subtype(&page_annots(&doc, 1).last().unwrap().1), "Highlight");
    }

    #[test]
    fn rewrites_files_whose_offsets_are_wrong() {
        // What a text-mode transfer does to a PDF: every LF becomes CRLF, so the offsets are off.
        let original = sample();
        let mut mangled = Vec::new();
        for &b in &original {
            if b == b'\n' {
                mangled.push(b'\r');
            }
            mangled.push(b);
        }
        assert_eq!(last_startxref(&mangled).and_then(|o| xref_kind(&mangled, o)), None, "the offsets should be broken");

        let updated = apply(&mangled, &[Edit::Add(comment(CommentKind::Rectangle))]).unwrap();
        let start = last_startxref(&updated).unwrap();
        assert!(xref_kind(&updated, start).is_some(), "the rewritten file's offsets are right");
        let doc = Document::load_mem(&updated).unwrap();
        assert_eq!(doc.get_pages().len(), 5);
        assert_eq!(subtype(&page_annots(&doc, 1).last().unwrap().1), "Square");
    }

    #[test]
    fn finds_the_cross_reference_section_past_trailing_junk() {
        let mut padded = sample();
        padded.extend(std::iter::repeat_n(b' ', 10_000));
        let updated = apply(&padded, &[Edit::Add(comment(CommentKind::Rectangle))]).unwrap();
        assert!(updated.starts_with(&padded), "still an incremental update, not a rewrite");
        assert_chained(&padded, &updated, b"xref");
    }

    #[test]
    fn chains_updates_and_keeps_indirect_annots_arrays() {
        // Pages whose /Annots is an array object of its own, in a file with an xref stream.
        let mut doc = Document::load_mem(&sample()).unwrap();
        let page = doc.get_pages()[&1];
        let annots = doc.get_dictionary(page).unwrap().get(b"Annots").unwrap().clone();
        let array_id = doc.add_object(annots);
        doc.get_dictionary_mut(page).unwrap().set("Annots", Object::Reference(array_id));
        let mut modern = Vec::new();
        doc.save_with_options(&mut modern, lopdf::SaveOptions::builder().use_object_streams(true).use_xref_streams(true).build()).unwrap();
        let before = page_annots(&Document::load_mem(&modern).unwrap(), 1).len();

        let first = apply(&modern, &[Edit::Add(comment(CommentKind::Rectangle))]).unwrap();
        let second = apply(&first, &[Edit::Add(comment(CommentKind::Freehand))]).unwrap();
        assert_chained(&first, &second, b"/Type /XRef");
        let doc = Document::load_mem(&second).unwrap();
        let page = doc.get_pages()[&1];
        assert!(matches!(doc.get_dictionary(page).unwrap().get(b"Annots"), Ok(Object::Reference(_))), "the page still points at its array");
        let added: Vec<String> = page_annots(&doc, 1)[before..].iter().map(|(_, d)| subtype(d)).collect();
        assert_eq!(added, ["Square", "Ink"]);
    }

    #[test]
    fn wont_rewrite_a_damaged_signed_document() {
        let mut doc = Document::load_mem(&sample()).unwrap();
        let mut form = Dictionary::new();
        form.set("Fields", Object::Array(vec![]));
        form.set("SigFlags", 3);
        let root = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        doc.get_dictionary_mut(root).unwrap().set("AcroForm", Object::Dictionary(form));
        let mut signed = Vec::new();
        doc.save_to(&mut signed).unwrap();
        // Break the offsets, as a text-mode transfer would.
        let damaged: Vec<u8> = signed.iter().flat_map(|&b| if b == b'\n' { vec![b'\r', b] } else { vec![b] }).collect();
        let error = apply(&damaged, &[Edit::Add(comment(CommentKind::Rectangle))]).unwrap_err();
        assert!(error.contains("signed"), "{error}");
        // Intact, it's an incremental update, which keeps signatures valid.
        assert!(apply(&signed, &[Edit::Add(comment(CommentKind::Rectangle))]).unwrap().starts_with(&signed));
    }

    #[test]
    fn rejects_bad_input() {
        assert!(apply(b"not a pdf", &[]).is_err());
        let bad_page = NewComment { page: 99, ..comment(CommentKind::Rectangle) };
        assert!(apply(&sample(), &[Edit::Add(bad_page)]).unwrap_err().contains("page 99"));
        let protected = fixture("restricted-owner-only.pdf");
        let result = apply(&protected, &[Edit::Add(comment(CommentKind::Rectangle))]);
        assert!(result.as_ref().is_err_and(|e| e.contains("encrypted")), "{:?}", result.map(|b| b.len()));
    }

    #[test]
    fn writes_pdf_syntax() {
        let mut out = Vec::new();
        write_object(&mut out, &Object::Array(vec![Object::Name(b"A B#".to_vec()), Object::String(b"(x)\\".to_vec(), StringFormat::Literal), 1.5f32.into(), Object::Reference((3, 0))]));
        assert_eq!(String::from_utf8(out).unwrap(), r"[/A#20B#23 (\(x\)\\) 1.5 3 0 R]");
        assert_eq!(num(-0.00001), "0");
        assert_eq!(num(12.0), "12");
    }
}
