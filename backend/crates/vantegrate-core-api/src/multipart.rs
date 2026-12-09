//! A small `multipart/form-data` reader (RFC 7578) for the product media upload (T45, ADR-0001
//! D62). It works on a body that is already in memory and bounded by the route's body limit, so it
//! needs no streaming and no new dependency (axum's `multipart` feature pulls in `multer`, which
//! this workspace does not otherwise use). Strict on purpose: anything it cannot read is an error
//! the route answers with 400.

const MAX_PARTS: usize = 8;
const MAX_HEADER_BYTES: usize = 8 * 1024;

/// One field of the form: its `name`, the `filename` of a file field and the raw `data`.
#[derive(Debug, PartialEq, Eq)]
pub struct Part<'a> {
    pub name: String,
    pub filename: Option<String>,
    pub data: &'a [u8],
}

/// The `boundary` parameter of a `multipart/form-data` Content-Type (quoted or not).
pub fn boundary(content_type: &str) -> Option<String> {
    let mut params = content_type.split(';');
    let essence = params.next()?.trim();
    if !essence.eq_ignore_ascii_case("multipart/form-data") {
        return None;
    }
    params.find_map(|p| {
        let (k, v) = p.split_once('=')?;
        k.trim()
            .eq_ignore_ascii_case("boundary")
            .then(|| v.trim().trim_matches('"').to_string())
            // RFC 2046: 1..=70 characters.
            .filter(|b| (1..=70).contains(&b.len()))
    })
}

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    hay.get(from..)?
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|p| p + from)
}

/// The value of parameter `key` in a `Content-Disposition` value (`name="a"; filename="b"`).
fn disposition_param(value: &str, key: &str) -> Option<String> {
    value.split(';').skip(1).find_map(|p| {
        let (k, v) = p.split_once('=')?;
        k.trim()
            .eq_ignore_ascii_case(key)
            .then(|| v.trim().trim_matches('"').to_string())
    })
}

fn headers(raw: &[u8]) -> Result<(String, Option<String>), &'static str> {
    let text = std::str::from_utf8(raw).map_err(|_| "part headers are not UTF-8")?;
    let disposition = text
        .split("\r\n")
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            k.trim()
                .eq_ignore_ascii_case("content-disposition")
                .then(|| v.trim().to_string())
        })
        .ok_or("a part has no Content-Disposition")?;
    if !disposition
        .split(';')
        .next()
        .is_some_and(|t| t.trim().eq_ignore_ascii_case("form-data"))
    {
        return Err("a part is not form-data");
    }
    let name = disposition_param(&disposition, "name").ok_or("a part has no name")?;
    Ok((name, disposition_param(&disposition, "filename")))
}

/// Splits `body` into its parts. The body must start with the first delimiter and end with the
/// closing one; at most 8 parts and 8 KiB of headers per part.
pub fn parse<'a>(body: &'a [u8], boundary: &str) -> Result<Vec<Part<'a>>, &'static str> {
    let delim = [b"--", boundary.as_bytes()].concat();
    let next_delim = [b"\r\n".as_slice(), &delim].concat();
    if !body.starts_with(&delim) {
        return Err("the body does not start with the multipart boundary");
    }
    let mut pos = delim.len();
    let mut parts = Vec::new();
    loop {
        match body.get(pos..pos + 2) {
            Some(b"--") => return Ok(parts),
            Some(b"\r\n") => pos += 2,
            _ => return Err("malformed multipart boundary line"),
        }
        if parts.len() == MAX_PARTS {
            return Err("too many parts");
        }
        let header_end = find(body, b"\r\n\r\n", pos).ok_or("unterminated part headers")?;
        if header_end - pos > MAX_HEADER_BYTES {
            return Err("part headers are too large");
        }
        let (name, filename) = headers(&body[pos..header_end])?;
        let data_start = header_end + 4;
        let end = find(body, &next_delim, data_start).ok_or("the closing boundary is missing")?;
        parts.push(Part {
            name,
            filename,
            data: &body[data_start..end],
        });
        pos = end + next_delim.len();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(parts: &[(&str, Option<&str>, &[u8])]) -> Vec<u8> {
        let mut b = Vec::new();
        for (name, file, data) in parts {
            b.extend_from_slice(b"--XyZ\r\n");
            let f = file.map_or(String::new(), |f| format!("; filename=\"{f}\""));
            b.extend_from_slice(
                format!("Content-Disposition: form-data; name=\"{name}\"{f}\r\n").as_bytes(),
            );
            if file.is_some() {
                b.extend_from_slice(b"Content-Type: image/png\r\n");
            }
            b.extend_from_slice(b"\r\n");
            b.extend_from_slice(data);
            b.extend_from_slice(b"\r\n");
        }
        b.extend_from_slice(b"--XyZ--\r\n");
        b
    }

    #[test]
    fn boundary_is_read_from_the_content_type_quoted_or_not() {
        assert_eq!(
            boundary("multipart/form-data; boundary=abc").as_deref(),
            Some("abc")
        );
        assert_eq!(
            boundary("Multipart/Form-Data; charset=x; boundary=\"a b\"").as_deref(),
            Some("a b")
        );
        for bad in [
            "application/json",
            "multipart/form-data",
            "multipart/form-data; boundary=",
            &format!("multipart/form-data; boundary={}", "x".repeat(71)),
            "multipart/mixed; boundary=abc",
        ] {
            assert_eq!(boundary(bad), None, "{bad}");
        }
    }

    #[test]
    fn parts_keep_binary_data_with_crlf_and_dashes_inside_untouched() {
        let tricky: &[u8] = b"\x00\r\n--Xy\r\n\r\n\xFF--XyZ-\r";
        let body = form(&[
            ("metadata", None, br#"{"altText":"x"}"#),
            ("file", Some("a.png"), tricky),
            ("empty", None, b""),
        ]);
        let parts = parse(&body, "XyZ").unwrap();
        assert_eq!(parts.len(), 3);
        assert_eq!(
            (parts[0].name.as_str(), parts[0].filename.as_deref()),
            ("metadata", None)
        );
        assert_eq!(parts[0].data, br#"{"altText":"x"}"#);
        assert_eq!(
            (parts[1].name.as_str(), parts[1].filename.as_deref()),
            ("file", Some("a.png"))
        );
        assert_eq!(parts[1].data, tricky);
        assert_eq!(parts[2].data, b"");
    }

    #[test]
    fn filename_does_not_shadow_name() {
        let body = form(&[("file", Some("name=evil"), b"x")]);
        assert_eq!(parse(&body, "XyZ").unwrap()[0].name, "file");
    }

    #[test]
    fn malformed_bodies_are_errors_never_panics() {
        let good = form(&[("file", Some("a.png"), b"abc")]);
        let truncated = &good[..good.len() - 9]; // loses the closing boundary
        for bad in [
            &b""[..],
            b"--XyZ",
            b"garbage",
            b"--XyZ\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\nno end",
            b"--XyZ\r\nContent-Type: text/plain\r\n\r\nx\r\n--XyZ--",
            b"--XyZ\r\nContent-Disposition: attachment; name=\"a\"\r\n\r\nx\r\n--XyZ--",
            b"--XyZ\r\nContent-Disposition: form-data\r\n\r\nx\r\n--XyZ--",
            b"--XyZ\nX",
            truncated,
        ] {
            assert!(
                parse(bad, "XyZ").is_err(),
                "{:?}",
                String::from_utf8_lossy(bad)
            );
        }
        let many: Vec<(&str, Option<&str>, &[u8])> = vec![("a", None, b"1"); 9];
        assert_eq!(parse(&form(&many), "XyZ"), Err("too many parts"));
        let eight: Vec<(&str, Option<&str>, &[u8])> = vec![("a", None, b"1"); 8];
        assert_eq!(parse(&form(&eight), "XyZ").unwrap().len(), 8);
    }
}
