//! The texts of the QR codes printed in a PDF or an image. No AI, no network, no database.
//!
//! The files come from outside (WhatsApp, mail), so whoever calls [`texts`] does it in a process of
//! its own, after [`limit_this_process`]: a file that hangs or exhausts it takes down only that
//! process.

use std::collections::BTreeSet;

use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::Pdf;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{PixmapSettings, RenderCache, RenderSettings, render};
use image::imageops::{FilterType, resize};
use image::{GrayImage, ImageReader, Luma};
use rxing::common::HybridBinarizer;
use rxing::multi::MultipleBarcodeReader;
use rxing::qrcode::cpp_port::QrReader;
use rxing::{BarcodeFormat, BinaryBitmap, DecodeHints, Luma8LuminanceSource};

#[cfg(feature = "test-util")]
pub mod test_util;

/// Pixels of the long side of a page: with less, some codes of real invoices are not found.
const PAGE_SIDE: f32 = 3000.0;
const MAX_PAGES: usize = 10;
const MAX_IMAGE_SIDE: u32 = 12_000;
const MAX_IMAGE_BYTES: u64 = 256 * 1024 * 1024;
/// Images larger than this are reduced first; smaller than the second, enlarged if nothing is found.
const LARGE_IMAGE: u32 = 4000;
const SMALL_IMAGE: u32 = 2000;

const MEMORY_LIMIT: u64 = 1024 * 1024 * 1024;
const CPU_SECONDS: u64 = 10;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum QrError {
    #[error("the content type is not one this reader opens")]
    Unsupported,
    #[error("the file cannot be opened")]
    Unreadable,
}

/// Caps the memory and the processor time of the current process. Best effort: macOS refuses the
/// memory one.
pub fn limit_this_process() {
    let _ = rlimit::Resource::AS.set(MEMORY_LIMIT, MEMORY_LIMIT);
    let _ = rlimit::Resource::CPU.set(CPU_SECONDS, CPU_SECONDS);
}

/// Gives `found` the text of every QR code, once each, as it comes across them: whoever is cut short
/// keeps what was found until then.
pub fn texts(
    file: Vec<u8>,
    content_type: &str,
    mut found: impl FnMut(&str),
) -> Result<(), QrError> {
    let mut seen = BTreeSet::new();
    let mut tell = |codes: Vec<String>| {
        for code in codes {
            if !seen.contains(&code) {
                found(&code);
                seen.insert(code);
            }
        }
    };
    match content_type {
        "application/pdf" => {
            let pdf = Pdf::new(file).map_err(|_| QrError::Unreadable)?;
            let cache = RenderCache::new();
            for page in pdf.pages().iter().take(MAX_PAGES) {
                let (width, height) = page.render_dimensions();
                let scale = PAGE_SIDE / width.max(height);
                if !scale.is_finite() || scale <= 0.0 {
                    continue;
                }
                let pixels = render(
                    page,
                    &cache,
                    &InterpreterSettings::default(),
                    &RenderSettings::default(),
                    &PixmapSettings {
                        x_scale: scale,
                        y_scale: scale,
                        bg_color: WHITE,
                    },
                );
                let (w, h) = (u32::from(pixels.width()), u32::from(pixels.height()));
                let rgba = pixels.data_as_u8_slice();
                let gray = GrayImage::from_fn(w, h, |x, y| {
                    let at = (y as usize * w as usize + x as usize) * 4;
                    let part = |i: usize, weight: u32| u32::from(rgba[at + i]) * weight;
                    Luma([((part(0, 299) + part(1, 587) + part(2, 114)) / 1000) as u8])
                });
                tell(codes(gray));
            }
        }
        "image/jpeg" | "image/png" | "image/webp" => {
            let gray = open_image(&file)?;
            let side = gray.width().max(gray.height());
            let gray = if side > LARGE_IMAGE {
                scaled(&gray, LARGE_IMAGE)
            } else {
                gray
            };
            let enlarged = (side < SMALL_IMAGE).then(|| scaled(&gray, side * 2));
            let mut read = codes(gray);
            if read.is_empty()
                && let Some(enlarged) = enlarged
            {
                read = codes(enlarged);
            }
            tell(read);
        }
        _ => return Err(QrError::Unsupported),
    }
    Ok(())
}

fn open_image(file: &[u8]) -> Result<GrayImage, QrError> {
    let mut reader = ImageReader::new(std::io::Cursor::new(file))
        .with_guessed_format()
        .map_err(|_| QrError::Unreadable)?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_IMAGE_SIDE);
    limits.max_alloc = Some(MAX_IMAGE_BYTES);
    reader.limits(limits);
    Ok(reader
        .decode()
        .map_err(|_| QrError::Unreadable)?
        .into_luma8())
}

fn scaled(image: &GrayImage, side: u32) -> GrayImage {
    let (w, h) = (u64::from(image.width()), u64::from(image.height()));
    let to = |n: u64| ((n * u64::from(side) / w.max(h)).max(1)) as u32;
    resize(image, to(w), to(h), FilterType::Triangle)
}

/// The reader that finds every code of the page: the simple one returns a single code, often the
/// payment one next to the fiscal one.
fn codes(image: GrayImage) -> Vec<String> {
    let (width, height) = image.dimensions();
    let Ok(source) = Luma8LuminanceSource::new(image.into_raw(), width, height) else {
        return Vec::new();
    };
    let hints = DecodeHints {
        TryHarder: Some(true),
        PossibleFormats: Some([BarcodeFormat::QR_CODE].into_iter().collect()),
        ..Default::default()
    };
    QrReader
        .decode_multiple_with_hints(&mut BinaryBitmap::new(HybridBinarizer::new(source)), &hints)
        .map(|found| found.iter().map(|r| r.getText().to_string()).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use vantegrate_core_qr::test_util::{pdf, png};

    const FISCAL: &str =
        "https://www.arca.gob.ar/fe/qr/?p=eyJ2ZXIiOjEsImN1aXQiOjMwNzEyMzQ1NjcxfQ==";
    const PAYMENT: &str = "https://pagos.example.test/pos/0123456789?id=servicio-0001";

    fn texts(file: Vec<u8>, content_type: &str) -> Result<Vec<String>, QrError> {
        let mut found = Vec::new();
        super::texts(file, content_type, |text| found.push(text.to_string()))?;
        found.sort();
        Ok(found)
    }

    #[test]
    fn a_pdf_gives_every_code_of_every_page() {
        assert_eq!(texts(pdf("", &[]), "application/pdf"), Ok(vec![]));
        assert_eq!(
            texts(pdf("", &[&[FISCAL]]), "application/pdf"),
            Ok(vec![FISCAL.to_string()])
        );
        let both = vec![PAYMENT.to_string(), FISCAL.to_string()];
        assert_eq!(
            texts(pdf("", &[&[PAYMENT, FISCAL]]), "application/pdf"),
            Ok(both.clone())
        );
        assert_eq!(
            texts(
                pdf("", &[&[PAYMENT], &[], &[FISCAL], &[PAYMENT]]),
                "application/pdf"
            ),
            Ok(both)
        );
    }

    #[test]
    fn an_image_gives_its_code_small_ones_included() {
        for pixels_per_module in [2, 4, 12] {
            assert_eq!(
                texts(png(FISCAL, pixels_per_module), "image/png"),
                Ok(vec![FISCAL.to_string()]),
                "{pixels_per_module}"
            );
        }
    }

    #[test]
    fn what_is_not_a_document_is_an_error_and_never_a_panic() {
        for content_type in ["application/pdf", "image/png", "image/jpeg", "image/webp"] {
            for file in [&b""[..], b"hola", b"%PDF-1.7\n", b"\x89PNG\r\n\x1a\n"] {
                assert_eq!(
                    texts(file.to_vec(), content_type),
                    Err(QrError::Unreadable),
                    "{content_type} {file:?}"
                );
            }
        }
        assert_eq!(
            texts(b"PK".to_vec(), "application/zip"),
            Err(QrError::Unsupported)
        );
    }
}
