//! Removes the metadata of a photo (phone photos carry their location) without decoding it and
//! without an image library: the file is rebuilt from an allow list of its parts, and anything
//! after the end of the image (second images, motion photos) goes. A JPEG keeps only its EXIF
//! orientation, so a phone photo does not lie on its side.

/// The cleaned image of `content_type`, or `None` when its structure cannot be read to the end.
pub fn clean(content_type: &str, bytes: &[u8]) -> Option<Vec<u8>> {
    match content_type {
        "image/jpeg" => jpeg(bytes),
        "image/png" => png(bytes),
        "image/webp" => webp(bytes),
        _ => None,
    }
}

/// The orientation (2..=8; 1 is the default) of an `Exif\0\0` + TIFF block.
fn orientation(exif: &[u8]) -> Option<u16> {
    let tiff = exif.strip_prefix(b"Exif\0\0")?;
    let little = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |at: usize| {
        let b: [u8; 2] = tiff.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        })
    };
    let u32_at = |at: usize| {
        let b: [u8; 4] = tiff.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    };
    let ifd = usize::try_from(u32_at(4)?).ok()?;
    // The file says how many entries there are: never walk more than fit in the block.
    let fit = tiff.len().saturating_sub(ifd.saturating_add(2)) / 12;
    let count = usize::from(u16_at(ifd)?).min(fit);
    (0..count)
        .map(|i| ifd.saturating_add(2 + i * 12))
        .find(|&at| u16_at(at) == Some(0x0112))
        .and_then(|at| u16_at(at + 8))
        .filter(|v| (2..=8).contains(v))
}

/// An APP1 segment that says nothing but the orientation.
fn orientation_segment(value: u16) -> Vec<u8> {
    let mut out = vec![0xFF, 0xE1, 0, 34];
    out.extend_from_slice(b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01");
    out.extend_from_slice(&value.to_be_bytes());
    out.extend_from_slice(&[0; 6]);
    out
}

fn jpeg(b: &[u8]) -> Option<Vec<u8>> {
    if !b.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut kept = Vec::with_capacity(b.len());
    let mut turned = None;
    let mut i = 2;
    loop {
        if *b.get(i)? != 0xFF {
            return None;
        }
        while *b.get(i)? == 0xFF {
            i += 1;
        }
        let marker = *b.get(i)?;
        i += 1;
        match marker {
            0xD9 => break,
            0x01 | 0xD0..=0xD7 => {
                kept.extend_from_slice(&[0xFF, marker]);
                continue;
            }
            0x00 | 0xD8 => return None,
            _ => {}
        }
        let len = usize::from(u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?]));
        if len < 2 {
            return None;
        }
        let segment = b.get(i..i.checked_add(len)?)?;
        let body = &segment[2..];
        i += len;
        let keep = match marker {
            0xE0 => body.starts_with(b"JFIF\0"),
            0xE1 => {
                turned = turned.or_else(|| orientation(body));
                false
            }
            0xE2 => body.starts_with(b"ICC_PROFILE\0"),
            0xEE => body.starts_with(b"Adobe"),
            0xE3..=0xEF | 0xFE => false,
            _ => true,
        };
        if keep {
            kept.extend_from_slice(&[0xFF, marker]);
            kept.extend_from_slice(segment);
        }
        if marker == 0xDA {
            // Entropy-coded data: up to the next marker that is not a stuffed byte or a restart.
            let start = i;
            while !(*b.get(i)? == 0xFF && !matches!(*b.get(i + 1)?, 0x00 | 0xD0..=0xD7 | 0xFF)) {
                i += 1;
            }
            kept.extend_from_slice(&b[start..i]);
        }
    }
    let mut out = vec![0xFF, 0xD8];
    if let Some(value) = turned {
        out.extend(orientation_segment(value));
    }
    out.extend(kept);
    out.extend_from_slice(&[0xFF, 0xD9]);
    Some(out)
}

fn png(b: &[u8]) -> Option<Vec<u8>> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if !b.starts_with(&SIGNATURE) {
        return None;
    }
    let mut out = SIGNATURE.to_vec();
    let mut i = SIGNATURE.len();
    let mut data = false;
    loop {
        let len = u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?);
        let kind = b.get(i + 4..i + 8)?;
        // Length, type, data and CRC.
        let end = i.checked_add(usize::try_from(len).ok()?.checked_add(12)?)?;
        let chunk = b.get(i..end)?;
        i = end;
        data |= kind == b"IDAT";
        if matches!(
            kind,
            b"IHDR"
                | b"PLTE"
                | b"IDAT"
                | b"IEND"
                | b"tRNS"
                | b"gAMA"
                | b"cHRM"
                | b"sRGB"
                | b"iCCP"
                | b"sBIT"
                | b"pHYs"
                | b"bKGD"
        ) {
            out.extend_from_slice(chunk);
        }
        if kind == b"IEND" {
            return data.then_some(out);
        }
    }
}

fn webp(b: &[u8]) -> Option<Vec<u8>> {
    if b.get(..4)? != b"RIFF" || b.get(8..12)? != b"WEBP" {
        return None;
    }
    let size = usize::try_from(u32::from_le_bytes(b.get(4..8)?.try_into().ok()?)).ok()?;
    let body = b.get(12..size.checked_add(8)?)?;
    let mut out = b"RIFF\0\0\0\0WEBP".to_vec();
    let mut i = 0;
    let mut image = false;
    while i < body.len() {
        let kind = body.get(i..i + 4)?;
        let len = usize::try_from(u32::from_le_bytes(body.get(i + 4..i + 8)?.try_into().ok()?));
        let len = len.ok()?;
        let data = body.get(i + 8..(i + 8).checked_add(len)?)?;
        i += 8 + len + (len & 1);
        image |= matches!(kind, b"VP8 " | b"VP8L" | b"ANMF");
        if matches!(
            kind,
            b"VP8 " | b"VP8L" | b"VP8X" | b"ALPH" | b"ANIM" | b"ANMF" | b"ICCP"
        ) {
            out.extend_from_slice(kind);
            out.extend_from_slice(&u32::try_from(len).ok()?.to_le_bytes());
            let at = out.len();
            out.extend_from_slice(data);
            if kind == b"VP8X" {
                // No EXIF and no XMP any more.
                *out.get_mut(at)? &= !0x0C;
            }
            if len & 1 == 1 {
                out.push(0);
            }
        }
    }
    let riff = u32::try_from(out.len() - 8).ok()?;
    out[4..8].copy_from_slice(&riff.to_le_bytes());
    image.then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn has(bytes: &[u8], needle: &[u8]) -> bool {
        bytes.windows(needle.len()).any(|w| w == needle)
    }

    fn chunk(kind: &[u8], data: &[u8]) -> Vec<u8> {
        let mut out = u32::try_from(data.len()).unwrap().to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        out.extend_from_slice(&[0; 4]);
        out
    }

    #[test]
    fn a_png_keeps_its_picture_and_loses_text_exif_and_what_follows_the_end() {
        let mut input = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let mut want = input.clone();
        for (kind, data, stays) in [
            (b"IHDR", b"head".as_slice(), true),
            (b"eXIf", b"SECRET-exif", false),
            (b"tEXt", b"SECRET-text", false),
            (b"IDAT", b"pixels", true),
            (b"IEND", b"", true),
        ] {
            input.extend(chunk(kind, data));
            if stays {
                want.extend(chunk(kind, data));
            }
        }
        input.extend_from_slice(b"SECRET-after");
        assert_eq!(clean("image/png", &input), Some(want));
        assert_eq!(clean("image/png", &input[..30]), None, "cut short");
    }

    #[test]
    fn a_webp_loses_exif_and_xmp_and_says_so() {
        let riff = |chunks: &[(&[u8], &[u8])]| {
            let mut body = b"WEBP".to_vec();
            for (kind, data) in chunks {
                body.extend_from_slice(kind);
                body.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
                body.extend_from_slice(data);
                if data.len() % 2 == 1 {
                    body.push(0);
                }
            }
            let mut out = b"RIFF".to_vec();
            out.extend_from_slice(&u32::try_from(body.len()).unwrap().to_le_bytes());
            out.extend(body);
            out
        };
        let input = riff(&[
            (b"VP8X", &[0x0C, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
            (b"VP8 ", b"pic"),
            (b"EXIF", b"SECRET-exif"),
            (b"XMP ", b"SECRET-xmp"),
        ]);
        let want = riff(&[(b"VP8X", &[0; 10]), (b"VP8 ", b"pic")]);
        assert_eq!(clean("image/webp", &input), Some(want));
        assert_eq!(clean("image/webp", &input[..40]), None, "cut short");
    }

    #[test]
    fn exif_blocks_that_claim_entries_they_do_not_have_cost_nothing() {
        // 22 bytes each, claiming 65,535 entries: walking them all would take about a minute.
        let mut file = vec![0xFF, 0xD8];
        for _ in 0..20_000 {
            file.extend_from_slice(b"\xFF\xE1\0\x12Exif\0\0MM\0\x2a\0\0\0\x08\xFF\xFF");
        }
        file.extend_from_slice(&[0xFF, 0xD9]);
        let started = std::time::Instant::now();
        assert_eq!(
            clean("image/jpeg", &file).unwrap(),
            [0xFF, 0xD8, 0xFF, 0xD9]
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        // A wrong count does not hide an entry that is there.
        let mut turned =
            b"Exif\0\0MM\0\x2a\0\0\0\x08\xFF\xFF\x01\x12\0\x03\0\0\0\x01\0\x06".to_vec();
        turned.extend_from_slice(&[0; 2]);
        assert_eq!(orientation(&turned), Some(6));
    }

    #[test]
    fn a_jpeg_keeps_only_the_orientation_of_its_exif() {
        let mut exif =
            b"Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0".to_vec();
        exif.extend_from_slice(b"SECRET-gps");
        let mut input = vec![
            0xFF,
            0xD8,
            0xFF,
            0xE1,
            0,
            u8::try_from(exif.len() + 2).unwrap(),
        ];
        input.extend(exif);
        // A scan with a stuffed byte and a restart marker, then the end and a second image.
        let scan = [0xFF, 0xDA, 0, 2, 1, 0xFF, 0x00, 0xFF, 0xD0, 2];
        input.extend_from_slice(&scan);
        input.extend_from_slice(&[0xFF, 0xD9, 0xFF, 0xD8, b'S', b'E', b'C', 0xFF, 0xD9]);
        let out = clean("image/jpeg", &input).unwrap();
        let mut want = vec![0xFF, 0xD8];
        want.extend(orientation_segment(6));
        want.extend_from_slice(&scan);
        want.extend_from_slice(&[0xFF, 0xD9]);
        assert_eq!(out, want);
        assert!(!has(&out, b"SECRET"));
        assert_eq!(clean("image/jpeg", &out), Some(want), "stable");
        assert_eq!(clean("image/jpeg", &input[..20]), None, "cut short");
    }

    #[test]
    fn damaged_input_never_panics() {
        for head in [
            &[0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF][..],
            &[
                0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0xFF, 0xFF, 0xFF, 0xFF,
            ],
            b"RIFF\xff\xff\xff\xffWEBPVP8 \xff\xff\xff\xff",
        ] {
            for n in 0..=head.len() {
                for kind in ["image/jpeg", "image/png", "image/webp"] {
                    let _ = clean(kind, &head[..n]);
                }
            }
        }
    }

    /// Mutated small images in a fixed-seed loop: whatever the bytes, `clean` answers.
    #[test]
    fn mutated_images_never_panic() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        for (kind, data) in [
            (b"IHDR", &[0u8; 13][..]),
            (b"IDAT", b"pixels"),
            (b"IEND", b""),
        ] {
            png.extend(chunk(kind, data));
        }
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE1, 0, 30];
        jpeg.extend_from_slice(
            b"Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0",
        );
        jpeg.extend_from_slice(&[0xFF, 0xC0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
        jpeg.extend_from_slice(&[0xFF, 0xDA, 0, 2, 1, 0xFF, 0x00, 0xFF, 0xD0, 2, 0xFF, 0xD9]);
        let mut webp = b"RIFF\x22\0\0\0WEBPVP8X\x0a\0\0\0\x0c\0\0\0\0\0\0\0\0\0".to_vec();
        webp.extend_from_slice(b"VP8 \x03\0\0\0pic\0");
        let mut seed: u64 = 0x5eed_cafe_f00d_d00d;
        let mut next = move |below: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % below as u64) as usize
        };
        for (kind, base) in [
            ("image/png", png),
            ("image/jpeg", jpeg),
            ("image/webp", webp),
        ] {
            assert!(
                clean(kind, &base).is_some(),
                "{kind}: the seed input is valid"
            );
            for _ in 0..20_000 {
                let mut bytes = base.clone();
                for _ in 0..=next(6) {
                    let at = next(bytes.len().max(1));
                    match next(5) {
                        0 => bytes[at] = next(256) as u8,
                        // Lengths live in runs of four bytes: push them to the edges.
                        1 => {
                            let edge = [0x00, 0xFF, 0x7F, 0x80][next(4)];
                            let end = (at + 4).min(bytes.len());
                            bytes[at..end].fill(edge);
                        }
                        2 => bytes.truncate(at.max(1)),
                        3 => bytes.insert(at, next(256) as u8),
                        _ => {
                            let copy = bytes[at..].to_vec();
                            bytes.extend(copy.into_iter().take(32));
                        }
                    }
                }
                let _ = clean(kind, &bytes);
            }
        }
    }
}
