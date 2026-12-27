//! What an attachment really is, and the text inside the ones the model reads as text (S8 of
//! vantios-knowledge). Pure functions over bytes: no I/O, no state.
//!
//! The type comes from the BYTES (magic numbers), never from the file name or the declared media
//! type; the extension only has to agree with what the bytes are, so a `.png` that is a PDF, or a
//! `.pdf` that is a script, is refused. Accepted: PNG, JPEG, WebP (images), PDF, Word `.docx` and
//! plain text `.txt` / `.md`, and spreadsheets `.xlsx` / `.csv`.
//!
//! `.docx` is a zip of XML. This workspace has no zip or XML dependency to spend on it, so the
//! reader here is deliberately small and strict: it reads the zip central directory, takes the one
//! entry `word/document.xml` (stored or deflated), inflates it with a hard output limit (a zip
//! bomb is cut off, never allocated) and pulls the text out of the `w:t` runs. Zip64, encryption
//! and any other compression method are refused.

use crate::media_image::{Sniffed, sniff};
use crate::sellium_import::{is_csv, is_old_excel};

/// Largest `word/document.xml` we inflate. Real documents are far smaller; a bomb stops here.
const DOCX_XML_LIMIT: usize = 32 * 1024 * 1024;
/// How far back from the end of a zip file the end-of-central-directory record can start.
const ZIP_EOCD_SEARCH: usize = 22 + 65_535;

pub const PNG: &str = "image/png";
pub const JPEG: &str = "image/jpeg";
pub const WEBP: &str = "image/webp";
pub const PDF: &str = "application/pdf";
pub const DOCX: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
pub const TXT: &str = "text/plain";
pub const MARKDOWN: &str = "text/markdown";
pub const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
pub const CSV: &str = "text/csv";

/// Every media type an attachment can be stored as.
pub const CONTENT_TYPES: [&str; 9] = [PNG, JPEG, WEBP, PDF, DOCX, TXT, MARKDOWN, XLSX, CSV];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Image,
    Pdf,
    Docx,
    Text,
    Sheet,
}

impl Kind {
    /// The value of `ai_attachments.kind`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Pdf => "pdf",
            Self::Docx => "docx",
            Self::Text => "text",
            Self::Sheet => "sheet",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Detected {
    pub kind: Kind,
    pub content_type: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The bytes are not one of the accepted formats (or are damaged).
    Unsupported,
    /// The bytes are an accepted format but the file name says another one.
    ExtensionMismatch,
    /// The old binary Excel.
    OldExcel,
}

fn extension(file_name: &str) -> String {
    file_name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}

/// A file name that is safe to store and show: the last path segment, without control
/// characters, trimmed, at most 200 characters. `None` when nothing is left.
pub fn clean_file_name(raw: &str) -> Option<String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = base.chars().filter(|c| !c.is_control()).collect();
    let name: String = name.trim().chars().take(200).collect();
    (!name.is_empty()).then_some(name)
}

/// Decides what the bytes are. `file_name` only has to agree with the answer.
pub fn detect(file_name: &str, bytes: &[u8]) -> Result<Detected, Refusal> {
    let ext = extension(file_name);
    let agrees = |allowed: &[&str]| allowed.contains(&ext.as_str());
    let answer = |kind, content_type, allowed: &[&str]| {
        if agrees(allowed) {
            Ok(Detected { kind, content_type })
        } else {
            Err(Refusal::ExtensionMismatch)
        }
    };
    if bytes.is_empty() {
        return Err(Refusal::Unsupported);
    }
    if is_old_excel(file_name, bytes) {
        return Err(Refusal::OldExcel);
    }
    match sniff(bytes) {
        Sniffed::Image(info) => {
            return match info.content_type {
                PNG => answer(Kind::Image, PNG, &["png"]),
                JPEG => answer(Kind::Image, JPEG, &["jpg", "jpeg"]),
                WEBP => answer(Kind::Image, WEBP, &["webp"]),
                // GIF and AVIF are images, but not ones VantiOS takes.
                _ => Err(Refusal::Unsupported),
            };
        }
        Sniffed::Unreadable(_) => return Err(Refusal::Unsupported),
        Sniffed::NotAnImage => {}
    }
    if bytes.starts_with(b"%PDF-") {
        return answer(Kind::Pdf, PDF, &["pdf"]);
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return if docx_xml(bytes).is_some() {
            answer(Kind::Docx, DOCX, &["docx"])
        } else if zip_entry(bytes, b"xl/workbook.xml").is_some() {
            answer(Kind::Sheet, XLSX, &["xlsx"])
        } else {
            Err(Refusal::Unsupported)
        };
    }
    if ext == "csv" && is_csv(bytes) {
        return answer(Kind::Sheet, CSV, &["csv"]);
    }
    if matches!(ext.as_str(), "txt" | "md") && plain_text(bytes).is_some() {
        let content_type = if ext == "md" { MARKDOWN } else { TXT };
        return Ok(Detected {
            kind: Kind::Text,
            content_type,
        });
    }
    Err(Refusal::Unsupported)
}

/// The text of a `.txt` / `.md` file: valid UTF-8 (a BOM is dropped) with no control characters
/// other than tab, line breaks and form feed. `None` for anything else (it is binary).
pub fn plain_text(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).ok()?;
    text.chars()
        .all(|c| !c.is_control() || matches!(c, '\t' | '\n' | '\r' | '\u{0c}'))
        .then(|| text.to_string())
}

/// The text a Word document holds, paragraphs separated by line breaks. `None` when the bytes are
/// not a readable `.docx`.
pub fn docx_text(bytes: &[u8]) -> Option<String> {
    Some(xml_text(&docx_xml(bytes)?))
}

/// Keeps at most `max` characters; says whether it cut.
pub fn clip_chars(text: &str, max: usize) -> (String, bool) {
    match text.char_indices().nth(max) {
        Some((at, _)) => (text[..at].to_string(), true),
        None => (text.to_string(), false),
    }
}

// ── zip ────────────────────────────────────────────────────────────────────────────────────────

fn u16_at(b: &[u8], at: usize) -> Option<usize> {
    Some(usize::from(u16::from_le_bytes(
        b.get(at..at + 2)?.try_into().ok()?,
    )))
}

fn u32_at(b: &[u8], at: usize) -> Option<usize> {
    usize::try_from(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?)).ok()
}

/// Where the central directory record of the entry `wanted` starts.
fn zip_entry(zip: &[u8], wanted: &[u8]) -> Option<usize> {
    let tail_from = zip.len().saturating_sub(ZIP_EOCD_SEARCH);
    let eocd = (tail_from..zip.len().checked_sub(21)?)
        .rev()
        .find(|&i| zip[i..].starts_with(b"PK\x05\x06"))?;
    let entries = u16_at(zip, eocd + 10)?;
    let mut at = u32_at(zip, eocd + 16)?;
    for _ in 0..entries {
        if zip.get(at..at + 4)? != b"PK\x01\x02" {
            return None;
        }
        let name_len = u16_at(zip, at + 28)?;
        if zip.get(at + 46..at + 46 + name_len)? == wanted {
            return Some(at);
        }
        at += 46 + name_len + u16_at(zip, at + 30)? + u16_at(zip, at + 32)?;
    }
    None
}

/// The inflated `word/document.xml` of a zip, `None` when there is no such entry or the archive
/// is not one we read.
fn docx_xml(zip: &[u8]) -> Option<Vec<u8>> {
    let at = zip_entry(zip, b"word/document.xml")?;
    let flags = u16_at(zip, at + 8)?;
    let method = u16_at(zip, at + 10)?;
    let compressed = u32_at(zip, at + 20)?;
    let size = u32_at(zip, at + 24)?;
    let local = u32_at(zip, at + 42)?;
    // Zip64 sizes and encrypted entries are not read.
    if flags & 1 != 0 || compressed == 0xFFFF_FFFF || size == 0xFFFF_FFFF || local == 0xFFFF_FFFF {
        return None;
    }
    if size > DOCX_XML_LIMIT {
        return None;
    }
    if zip.get(local..local + 4)? != b"PK\x03\x04" {
        return None;
    }
    let start = local + 30 + u16_at(zip, local + 26)? + u16_at(zip, local + 28)?;
    let data = zip.get(start..start.checked_add(compressed)?)?;
    match method {
        0 => (data.len() == size).then(|| data.to_vec()),
        8 => inflate(data, DOCX_XML_LIMIT),
        _ => None,
    }
}

// ── DEFLATE (RFC 1951) ─────────────────────────────────────────────────────────────────────────

/// Inflates a raw DEFLATE stream with `miniz_oxide` (pure Rust). `None` for a corrupt or
/// truncated stream, or one that would produce more than `limit` bytes (the decoder stops at the
/// limit, so a bomb is never allocated).
pub fn inflate(data: &[u8], limit: usize) -> Option<Vec<u8>> {
    miniz_oxide::inflate::decompress_to_vec_with_limit(data, limit).ok()
}

// ── WordprocessingML ───────────────────────────────────────────────────────────────────────────

/// The text of the `w:t` runs of a `document.xml`; `w:p` ends a paragraph (line break), `w:tab`
/// is a tab and `w:br` / `w:cr` a line break. Everything else (styles, deleted text, fields) is
/// ignored.
fn xml_text(xml: &[u8]) -> String {
    let xml = String::from_utf8_lossy(xml);
    let mut out = String::new();
    let mut in_text = false;
    let mut rest: &str = &xml;
    while let Some(open) = rest.find('<') {
        if in_text {
            push_decoded(&mut out, &rest[..open]);
        }
        rest = &rest[open + 1..];
        let Some(close) = rest.find('>') else {
            break;
        };
        let tag = &rest[..close];
        rest = &rest[close + 1..];
        let closing = tag.starts_with('/');
        let self_closing = tag.ends_with('/');
        let name = tag
            .trim_start_matches('/')
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .unwrap_or_default();
        match (name, closing) {
            ("w:t", false) if !self_closing => in_text = true,
            ("w:t", true) => in_text = false,
            ("w:p", true) => out.push('\n'),
            ("w:tab", false) => out.push('\t'),
            ("w:br" | "w:cr", false) => out.push('\n'),
            _ => {}
        }
    }
    out
}

fn push_decoded(out: &mut String, text: &str) {
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        // An entity is at most 10 bytes: look for `;` only there, never in the whole remainder
        // (a run of `&` without `;` would otherwise be quadratic).
        let window = &rest.as_bytes()[..rest.len().min(11)];
        let decoded = window.iter().position(|&b| b == b';').and_then(|end| {
            let entity = &rest[1..end];
            let ch = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ => entity
                    .strip_prefix('#')
                    .and_then(|n| match n.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok(),
                        None => n.parse().ok(),
                    })
                    .and_then(char::from_u32),
            };
            ch.map(|c| (c, end))
        });
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A zip with one entry, stored (method 0) or with the given deflate bytes (method 8).
    #[test]
    fn many_ampersands_without_semicolon_extract_in_linear_time() {
        // An entity is at most 10 bytes, so the `;` search must not rescan the whole remainder.
        let xml = format!("<w:t>{}</w:t>", "&".repeat(1_000_000));
        let zip = zip_with(
            "word/document.xml",
            0,
            xml.as_bytes(),
            u32::try_from(xml.len()).unwrap(),
        );
        let t = std::time::Instant::now();
        assert_eq!(docx_text(&zip).unwrap().len(), 1_000_000);
        assert!(
            t.elapsed() < std::time::Duration::from_secs(2),
            "{:?}",
            t.elapsed()
        );
    }

    pub(crate) fn zip_with(name: &str, method: u16, data: &[u8], size: u32) -> Vec<u8> {
        let mut z = Vec::new();
        let local = z.len();
        z.extend_from_slice(b"PK\x03\x04");
        z.extend_from_slice(&[20, 0, 0, 0]);
        z.extend_from_slice(&method.to_le_bytes());
        z.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
        z.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
        z.extend_from_slice(&size.to_le_bytes());
        z.extend_from_slice(&u16::try_from(name.len()).unwrap().to_le_bytes());
        z.extend_from_slice(&[0, 0]);
        z.extend_from_slice(name.as_bytes());
        z.extend_from_slice(data);
        let cd = z.len();
        z.extend_from_slice(b"PK\x01\x02");
        z.extend_from_slice(&[20, 0, 20, 0, 0, 0]);
        z.extend_from_slice(&method.to_le_bytes());
        z.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
        z.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
        z.extend_from_slice(&size.to_le_bytes());
        z.extend_from_slice(&u16::try_from(name.len()).unwrap().to_le_bytes());
        z.extend_from_slice(&[0; 12]);
        z.extend_from_slice(&u32::try_from(local).unwrap().to_le_bytes());
        z.extend_from_slice(name.as_bytes());
        let cd_size = z.len() - cd;
        z.extend_from_slice(b"PK\x05\x06");
        z.extend_from_slice(&[0, 0, 0, 0, 1, 0, 1, 0]);
        z.extend_from_slice(&u32::try_from(cd_size).unwrap().to_le_bytes());
        z.extend_from_slice(&u32::try_from(cd).unwrap().to_le_bytes());
        z.extend_from_slice(&[0, 0]);
        z
    }

    pub(crate) const DOC_XML: &str = "<?xml version=\"1.0\"?><w:document><w:body>\
        <w:p><w:r><w:t>Hola </w:t></w:r><w:r><w:t xml:space=\"preserve\">mundo &amp; &lt;todos&gt;</w:t></w:r></w:p>\
        <w:p><w:r><w:t>Línea dos</w:t></w:r><w:r><w:tab/><w:t>fin &#233;&#x41;</w:t></w:r></w:p>\
        <w:p><w:r><w:delText>borrado</w:delText></w:r><w:r><w:t/></w:r></w:p>\
        </w:body></w:document>";

    #[test]
    fn a_stored_docx_gives_its_paragraphs_and_decodes_entities() {
        let zip = zip_with(
            "word/document.xml",
            0,
            DOC_XML.as_bytes(),
            u32::try_from(DOC_XML.len()).unwrap(),
        );
        let text = docx_text(&zip).unwrap();
        assert_eq!(text, "Hola mundo & <todos>\nLínea dos\tfin éA\n\n");
        let found = detect("informe.DOCX", &zip).unwrap();
        assert_eq!((found.kind, found.content_type), (Kind::Docx, DOCX));
    }

    #[test]
    fn a_deflated_entry_is_inflated_stored_blocks_fixed_and_dynamic_codes() {
        // Raw DEFLATE of "hello hello hello hello\n" with fixed Huffman codes (zlib, level 9).
        let fixed = [
            0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x57, 0xc8, 0x40, 0x27, 0xb9, 0x00,
        ];
        assert_eq!(
            inflate(&fixed, 1_000).unwrap(),
            b"hello hello hello hello\n"
        );
        // The same bytes inside a zip entry (method 8) come out through the entry reader too.
        let zipped = zip_with("word/document.xml", 8, &fixed, 24);
        assert_eq!(docx_xml(&zipped).unwrap(), b"hello hello hello hello\n");
        // One stored block holding "abc".
        let stored = [0x01, 0x03, 0x00, 0xfc, 0xff, b'a', b'b', b'c'];
        assert_eq!(inflate(&stored, 10).unwrap(), b"abc");
        // The limit cuts the output off instead of allocating it.
        assert!(inflate(&fixed, 5).is_none());
        assert!(inflate(&stored, 2).is_none());
        // Corrupt streams are refused, never panic.
        assert!(inflate(&[0x07], 10).is_none());
        assert!(inflate(&[], 10).is_none());
        assert!(inflate(&[0x01, 0x03, 0x00, 0x00, 0x00, b'a'], 10).is_none());
    }

    #[test]
    fn a_dynamic_huffman_block_inflates() {
        // Raw deflate (zlib level 9) of a Spanish sentence; its block type bits are 2 (dynamic).
        assert_eq!((DYNAMIC[0] >> 1) & 3, 2);
        let out = inflate(DYNAMIC, 10_000).unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "sin como mismo pero hasta sobre querer mismo mucho ya la querer otro también para mucho que no un más"
        );
    }

    const DYNAMIC: &[u8] = &[
        0x35, 0xcb, 0xb1, 0x0d, 0xc0, 0x20, 0x0c, 0x44, 0xd1, 0x55, 0x6e, 0x35, 0x83, 0x2c, 0x81,
        0x84, 0x6d, 0x62, 0x43, 0x91, 0x71, 0x52, 0x66, 0x0e, 0x16, 0x0b, 0x05, 0x69, 0xae, 0x79,
        0xf7, 0xa3, 0x2a, 0xb2, 0x89, 0x41, 0x6a, 0xec, 0xed, 0xec, 0x86, 0x42, 0x31, 0x08, 0x61,
        0xc9, 0x19, 0xd7, 0x64, 0x67, 0x3f, 0x2a, 0x33, 0x17, 0xc3, 0x4d, 0x68, 0xf4, 0x83, 0x8d,
        0x1d, 0x0c, 0x92, 0x54, 0xd7, 0xab, 0xe8, 0xe4, 0x74, 0x5e, 0xdb, 0xa1, 0x86, 0xa9, 0x90,
        0xf5, 0xc4, 0x07,
    ];

    #[test]
    fn hostile_bytes_never_panic_and_never_exceed_the_limit() {
        // A deterministic stream of garbage (xorshift), fed as deflate data, as a zip and as a
        // zip whose single entry is garbage: every answer is `None` or within the limit.
        let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = move || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x
        };
        for round in 0..3_000 {
            let len = usize::try_from(next() % 200).unwrap();
            let bytes: Vec<u8> = (0..len).map(|_| next().to_le_bytes()[0]).collect();
            if let Some(out) = inflate(&bytes, 512) {
                assert!(out.len() <= 512, "round {round}");
            }
            let mut zip = zip_with("word/document.xml", 8, &bytes, 100);
            if round % 2 == 0 {
                let at = usize::try_from(next()).unwrap() % zip.len();
                zip[at] ^= 0xFF;
            }
            let _ = docx_text(&zip);
            let _ = detect("x.docx", &zip);
            let _ = plain_text(&bytes);
        }
    }

    #[test]
    fn a_zip_that_is_not_a_word_document_or_is_unreadable_is_refused() {
        let other = zip_with("notes.txt", 0, b"hi", 2);
        assert_eq!(detect("a.docx", &other), Err(Refusal::Unsupported));
        let mut encrypted = zip_with("word/document.xml", 0, b"x", 1);
        // General-purpose flag bit 0 (encrypted) in the central directory entry.
        let cd = encrypted
            .windows(4)
            .position(|w| w == b"PK\x01\x02")
            .unwrap();
        encrypted[cd + 8] |= 1;
        assert_eq!(docx_text(&encrypted), None);
        // An unknown compression method.
        let exotic = zip_with("word/document.xml", 12, b"x", 1);
        assert_eq!(docx_text(&exotic), None);
        // A declared size above the limit is refused before anything is inflated.
        let bomb = zip_with("word/document.xml", 8, &[0x03, 0x00], u32::MAX - 1);
        assert_eq!(docx_text(&bomb), None);
        // Truncated archive.
        let whole = zip_with("word/document.xml", 0, b"abc", 3);
        assert_eq!(docx_text(&whole[..whole.len() - 5]), None);
        assert_eq!(docx_text(b"PK\x03\x04"), None);
    }

    #[test]
    fn the_type_comes_from_the_bytes_and_the_extension_has_to_agree() {
        let png = {
            let mut b = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
            b.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R']);
            b.extend_from_slice(&[0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0, 0, 0]);
            b
        };
        let ok = detect("foto.PNG", &png).unwrap();
        assert_eq!((ok.kind, ok.content_type), (Kind::Image, PNG));
        assert_eq!(detect("foto.jpg", &png), Err(Refusal::ExtensionMismatch));
        assert_eq!(detect("foto.txt", &png), Err(Refusal::ExtensionMismatch));
        let pdf = b"%PDF-1.7\n1 0 obj\n";
        assert_eq!(detect("a.pdf", pdf).unwrap().kind, Kind::Pdf);
        assert_eq!(detect("a.png", pdf), Err(Refusal::ExtensionMismatch));
        assert_eq!(detect("a.pdf", b"hola"), Err(Refusal::Unsupported));
        assert_eq!(detect("a.png", b"hola"), Err(Refusal::Unsupported));
        assert_eq!(detect("a.pdf", b""), Err(Refusal::Unsupported));
        // Text needs the extension (there is no magic number) and clean UTF-8.
        assert_eq!(
            detect("n.txt", "añejo\n".as_bytes()).unwrap().content_type,
            TXT
        );
        assert_eq!(detect("n.md", b"# t").unwrap().content_type, MARKDOWN);
        // Spreadsheets: a zip with a workbook, and text for a CSV.
        let book = zip_with("xl/workbook.xml", 0, b"x", 1);
        assert_eq!(detect("a.XLSX", &book).unwrap().content_type, XLSX);
        assert_eq!(detect("a.docx", &book), Err(Refusal::ExtensionMismatch));
        assert_eq!(detect("n.csv", b"a,b").unwrap().kind, Kind::Sheet);
        assert_eq!(detect("n.csv", b"Ca\xf1o;1").unwrap().content_type, CSV);
        assert_eq!(detect("n.csv", b"a\0b"), Err(Refusal::Unsupported));
        assert_eq!(detect("n.xls", b"a,b"), Err(Refusal::OldExcel));
        assert_eq!(
            detect("n.txt", &[0xff, 0xfe, b'a']),
            Err(Refusal::Unsupported)
        );
        assert_eq!(detect("n.txt", b"a\0b"), Err(Refusal::Unsupported));
        assert_eq!(detect("n.exe", b"MZ\x90\x00"), Err(Refusal::Unsupported));
        // GIF is an image but not an accepted one.
        assert_eq!(
            detect("a.gif", b"GIF89a\x01\x00\x01\x00\x00\x00\x00"),
            Err(Refusal::Unsupported)
        );
    }

    #[test]
    fn file_names_lose_their_path_and_control_characters() {
        assert_eq!(
            clean_file_name("C:\\x\\informe.pdf").as_deref(),
            Some("informe.pdf")
        );
        assert_eq!(
            clean_file_name("../../etc/pass\nwd").as_deref(),
            Some("passwd")
        );
        assert_eq!(clean_file_name("  a b.txt ").as_deref(), Some("a b.txt"));
        assert_eq!(clean_file_name("dir/"), None);
        assert_eq!(clean_file_name("\u{0}\u{1}"), None);
        assert_eq!(
            clean_file_name(&"x".repeat(300)).unwrap().chars().count(),
            200
        );
    }

    #[test]
    fn plain_text_drops_a_bom_and_clip_counts_characters_not_bytes() {
        assert_eq!(plain_text(b"\xEF\xBB\xBFhola").as_deref(), Some("hola"));
        assert_eq!(clip_chars("añoño", 3), ("año".to_string(), true));
        assert_eq!(clip_chars("año", 3), ("año".to_string(), false));
        assert_eq!(clip_chars("", 0), (String::new(), false));
    }
}
