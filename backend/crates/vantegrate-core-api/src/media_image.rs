//! What the upload accepts as an image (T45, ADR-0001 D62): the type is decided from the BYTES
//! (TS `sniffImageMime`, `media.dimensions.ts`), never from the client's header, and the pixel
//! size is read from the header of the format (TS `extractDimensions`). No decoding, no new
//! dependency: only the few header fields of JPEG, PNG, WebP, GIF and AVIF are read, and a
//! truncated or inconsistent header is "unreadable".

/// The sniffed type and size of an image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageInfo {
    pub content_type: &'static str,
    pub width: u32,
    pub height: u32,
}

/// What the bytes are.
#[derive(Debug, PartialEq, Eq)]
pub enum Sniffed {
    /// Not one of the allowed image formats.
    NotAnImage,
    /// An allowed format whose header does not give a size.
    Unreadable(&'static str),
    Image(ImageInfo),
}

fn be16(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_be_bytes([
        *b.get(at)?,
        *b.get(at + 1)?,
    ])))
}

fn le16(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_le_bytes([
        *b.get(at)?,
        *b.get(at + 1)?,
    ])))
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn le24(b: &[u8], at: usize) -> Option<u32> {
    let s = b.get(at..at + 3)?;
    Some(u32::from(s[0]) | u32::from(s[1]) << 8 | u32::from(s[2]) << 16)
}

fn png(b: &[u8]) -> Option<(u32, u32)> {
    // Signature, then the IHDR chunk (length 13): width and height are its first two u32.
    (b.get(12..16)? == b"IHDR").then_some(())?;
    Some((be32(b, 16)?, be32(b, 20)?))
}

fn jpeg(b: &[u8]) -> Option<(u32, u32)> {
    // Walk the marker segments up to the first start-of-frame (SOF0..SOF15 except DHT, JPG, DAC).
    let mut i = 2;
    loop {
        while *b.get(i)? != 0xFF {
            i += 1;
        }
        while *b.get(i)? == 0xFF {
            i += 1;
        }
        let marker = *b.get(i)?;
        i += 1;
        match marker {
            // Standalone markers (no length): TEM, RSTn, SOI.
            0x01 | 0xD0..=0xD8 => continue,
            // End of image / start of scan before any frame header: no size.
            0xD9 | 0xDA => return None,
            0xC0..=0xCF if !matches!(marker, 0xC4 | 0xC8 | 0xCC) => {
                return Some((be16(b, i + 5)?, be16(b, i + 3)?));
            }
            _ => {
                let len = be16(b, i)? as usize;
                if len < 2 {
                    return None;
                }
                i += len;
            }
        }
    }
}

fn gif(b: &[u8]) -> Option<(u32, u32)> {
    Some((le16(b, 6)?, le16(b, 8)?))
}

fn webp(b: &[u8]) -> Option<(u32, u32)> {
    match b.get(12..16)? {
        b"VP8 " => {
            // Frame header after the 3-byte tag: start code 9D 01 2A, then 14-bit sizes.
            (b.get(23..26)? == [0x9D, 0x01, 0x2A]).then_some(())?;
            Some((le16(b, 26)? & 0x3FFF, le16(b, 28)? & 0x3FFF))
        }
        b"VP8L" => {
            (*b.get(20)? == 0x2F).then_some(())?;
            let bits = u32::from_le_bytes(b.get(21..25)?.try_into().ok()?);
            Some(((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1))
        }
        b"VP8X" => Some((le24(b, 24)? + 1, le24(b, 27)? + 1)),
        _ => None,
    }
}

fn avif(b: &[u8]) -> Option<(u32, u32)> {
    // The first image spatial extents property (`ispe`): version/flags, width, height.
    let at = b.windows(4).position(|w| w == b"ispe")? + 4;
    Some((be32(b, at + 4)?, be32(b, at + 8)?))
}

fn is_avif(b: &[u8]) -> bool {
    b.get(4..8) == Some(b"ftyp") && matches!(b.get(8..12), Some(b"avif" | b"avis"))
}

/// Sniffs `bytes`: the type from the magic numbers and the size from the format header (a zero
/// side is unreadable).
pub fn sniff(bytes: &[u8]) -> Sniffed {
    let (content_type, size) =
        if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
            ("image/png", png(bytes))
        } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            ("image/jpeg", jpeg(bytes))
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            ("image/gif", gif(bytes))
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            ("image/webp", webp(bytes))
        } else if is_avif(bytes) {
            ("image/avif", avif(bytes))
        } else {
            return Sniffed::NotAnImage;
        };
    match size {
        Some((width, height)) if width > 0 && height > 0 => Sniffed::Image(ImageInfo {
            content_type,
            width,
            height,
        }),
        _ => Sniffed::Unreadable(content_type),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(bytes: &[u8]) -> (&'static str, u32, u32) {
        match sniff(bytes) {
            Sniffed::Image(i) => (i.content_type, i.width, i.height),
            other => panic!("{other:?}"),
        }
    }

    fn png_bytes(w: u32, h: u32) -> Vec<u8> {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0]);
        b
    }

    fn jpeg_bytes(w: u16, h: u16) -> Vec<u8> {
        // SOI, APP0 (16 bytes of payload incl. the length), SOF0.
        let mut b = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        b.extend_from_slice(b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");
        b.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&[3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
        b
    }

    #[test]
    fn every_allowed_format_is_recognized_with_its_size() {
        assert_eq!(image(&png_bytes(640, 480)), ("image/png", 640, 480));
        assert_eq!(image(&jpeg_bytes(16, 8)), ("image/jpeg", 16, 8));
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&[0x20, 0x00, 0x10, 0x00]);
        assert_eq!(image(&gif), ("image/gif", 32, 16));
        // WebP: VP8X (24-bit size - 1), lossy VP8 (14-bit) and lossless VP8L (14-bit - 1).
        let mut x = b"RIFF\0\0\0\0WEBPVP8X".to_vec();
        x.extend_from_slice(&[10, 0, 0, 0, 0, 0, 0, 0, 0x1F, 0x03, 0x00, 0xC7, 0x01, 0x00]);
        assert_eq!(image(&x), ("image/webp", 800, 456));
        let mut lossy = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
        lossy.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0x9D, 0x01, 0x2A]);
        lossy.extend_from_slice(&[0x40, 0x01, 0xF0, 0x00]);
        assert_eq!(image(&lossy), ("image/webp", 320, 240));
        let mut lossless = b"RIFF\0\0\0\0WEBPVP8L".to_vec();
        lossless.extend_from_slice(&[0, 0, 0, 0, 0x2F]);
        lossless.extend_from_slice(&(99u32 | 49 << 14).to_le_bytes());
        assert_eq!(image(&lossless), ("image/webp", 100, 50));
        let mut avif = vec![0, 0, 0, 0x1C];
        avif.extend_from_slice(b"ftypavif");
        avif.extend_from_slice(&[0; 8]);
        avif.extend_from_slice(b"\0\0\0\x14ispe\0\0\0\0\0\0\x02\x00\0\0\x01\x00");
        assert_eq!(image(&avif), ("image/avif", 512, 256));
    }

    #[test]
    fn things_that_are_not_allowed_images_are_not_images() {
        for bytes in [
            &b""[..],
            b"hello world, definitely not an image",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
            b"%PDF-1.7",
            b"RIFF\0\0\0\0WAVEfmt ",
            b"BM\x00\x00",
        ] {
            assert_eq!(sniff(bytes), Sniffed::NotAnImage, "{bytes:?}");
        }
    }

    #[test]
    fn a_known_format_with_a_truncated_or_empty_header_is_unreadable_not_a_panic() {
        let png = png_bytes(1, 1);
        for cut in [8, 12, 16, 20, 23] {
            assert_eq!(
                sniff(&png[..cut]),
                Sniffed::Unreadable("image/png"),
                "png {cut}"
            );
        }
        assert_eq!(sniff(&png_bytes(0, 5)), Sniffed::Unreadable("image/png"));
        assert_eq!(sniff(&png_bytes(5, 0)), Sniffed::Unreadable("image/png"));
        let jpeg = jpeg_bytes(4, 4);
        for cut in [3, 4, 10, 20, 25] {
            assert_eq!(
                sniff(&jpeg[..cut]),
                Sniffed::Unreadable("image/jpeg"),
                "jpeg {cut}"
            );
        }
        // End of image before any frame header, and a segment with an impossible length.
        assert_eq!(
            sniff(&[0xFF, 0xD8, 0xFF, 0xD9]),
            Sniffed::Unreadable("image/jpeg")
        );
        assert_eq!(
            sniff(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x01, 0xFF, 0xC0]),
            Sniffed::Unreadable("image/jpeg")
        );
        assert_eq!(sniff(b"GIF89a\x01"), Sniffed::Unreadable("image/gif"));
        assert_eq!(
            sniff(b"RIFF\0\0\0\0WEBPVP8X"),
            Sniffed::Unreadable("image/webp")
        );
        assert_eq!(
            sniff(b"\0\0\0\x1Cftypavif"),
            Sniffed::Unreadable("image/avif")
        );
    }
}
