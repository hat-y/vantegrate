//! Documents with QR codes, drawn from scratch: nothing here comes from a real invoice.

use rxing::{BarcodeFormat, Writer, common::BitMatrix, qrcode::QRCodeWriter};

fn matrix(text: &str) -> BitMatrix {
    QRCodeWriter
        .encode(text, &BarcodeFormat::QR_CODE, 0, 0)
        .expect("a QR code of this text")
}

/// A PNG with the code of `text`, its margin included.
pub fn png(text: &str, pixels_per_module: u32) -> Vec<u8> {
    let m = matrix(text);
    let n = pixels_per_module;
    let image = image::GrayImage::from_fn(m.width() * n, m.height() * n, |x, y| {
        image::Luma([if m.get(x / n, y / n) { 0 } else { 255 }])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut out, image::ImageFormat::Png)
        .expect("png");
    out.into_inner()
}

/// A PDF with one A4 page per entry of `pages`, each with the codes of its texts one under the
/// other. `comment` goes in the file as is, where nothing draws it.
pub fn pdf(comment: &str, pages: &[&[&str]]) -> Vec<u8> {
    let blank: &[&[&str]] = &[&[]];
    let pages = if pages.is_empty() { blank } else { pages };
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        format!(
            "<< /Type /Pages /Count {} /Kids [{}] >>",
            pages.len(),
            (0..pages.len())
                .map(|i| format!("{} 0 R ", 3 + i * 2))
                .collect::<String>()
        ),
    ];
    for (i, texts) in pages.iter().enumerate() {
        let mut drawing = String::from("0 g\n");
        for (row, text) in texts.iter().enumerate() {
            let m = matrix(text);
            let module = 120.0 / f64::from(m.width());
            let top = 780.0 - row as f64 * 180.0;
            for y in 0..m.height() {
                for x in 0..m.width() {
                    if m.get(x, y) {
                        drawing.push_str(&format!(
                            "{:.3} {:.3} {module:.3} {module:.3} re\n",
                            40.0 + f64::from(x) * module,
                            top - f64::from(y + 1) * module,
                        ));
                    }
                }
            }
        }
        drawing.push('f');
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {} 0 R >>",
            4 + i * 2
        ));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{drawing}\nendstream",
            drawing.len()
        ));
    }
    let mut out = format!("%PDF-1.4\n%{comment}\n");
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}
