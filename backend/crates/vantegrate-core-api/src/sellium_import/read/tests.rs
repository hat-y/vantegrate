use std::io::{Cursor, Write};

use rust_xlsxwriter::{Formula, Workbook};
use serde_json::{Value, json};

use super::*;

fn cells(sheet: &Sheet) -> Vec<(u32, Value)> {
    sheet
        .rows
        .iter()
        .map(|r| (r.n, Value::Array(r.cells.clone())))
        .collect()
}

#[test]
fn csv_takes_any_separator_and_windows_1252_and_keeps_line_numbers() {
    for sep in [';', ',', '\t'] {
        let text = format!("Nombre{sep}Precio\r\n\r\n\"Caño {sep} 1\"{sep}10\r\n'+54 11{sep}\r\n");
        let (latin, _, _) = encoding_rs::WINDOWS_1252.encode(&text);
        // Excel for Mac ends its lines in CR alone.
        let (mac, unix) = (text.replace("\r\n", "\r"), text.replace("\r\n", "\n"));
        let lines = [text.clone().into_bytes(), mac.into(), unix.into()];
        for bytes in lines.into_iter().chain([latin.into_owned()]) {
            let sheets = read("a.csv", &bytes).unwrap();
            assert_eq!(
                cells(&sheets[0]),
                [
                    (1, json!(["Nombre", "Precio"])),
                    (3, json!([format!("Caño {sep} 1"), "10"])),
                    (4, json!(["+54 11"])),
                ],
                "{sep:?}"
            );
        }
    }
}

#[test]
fn xlsx_reads_stored_values_merged_blocks_and_every_sheet() {
    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_name("Lista").unwrap();
    sheet.write_string(2, 0, "Código").unwrap();
    sheet.write_string(2, 1, "Precio").unwrap();
    sheet.write_string(2, 2, "Rubro").unwrap();
    sheet.write_number(3, 0, 20_123_456_789.0).unwrap();
    sheet
        .write_formula(3, 1, Formula::new("=1+1").set_result("12.5"))
        .unwrap();
    sheet
        .merge_range(3, 2, 4, 2, "Herramientas", &Default::default())
        .unwrap();
    sheet.write_number(4, 0, 2.0).unwrap();
    book.add_worksheet().set_name("Vacía").unwrap();
    let sheets = read("a.xlsx", &book.save_to_buffer().unwrap()).unwrap();
    assert_eq!(sheets.len(), 2);
    assert_eq!(
        cells(&sheets[0]),
        [
            (3, json!(["Código", "Precio", "Rubro"])),
            (4, json!([20_123_456_789i64, 12.5, "Herramientas"])),
            (5, json!([2, null, "Herramientas"])),
        ]
    );
    assert!(sheets[1].rows.is_empty());
}

#[test]
fn too_many_columns_rows_or_sheets_are_said_and_never_built() {
    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.write_string(0, MAX_COLUMNS as u16, "x").unwrap();
    let sheets = read("a.xlsx", &book.save_to_buffer().unwrap()).unwrap();
    assert!(sheets[0].over && sheets[0].rows.is_empty());

    let text = "a;b\n".repeat(MAX_ROWS + HEADER_WINDOW + 1);
    assert!(read("a.csv", text.as_bytes()).unwrap()[0].over);

    let mut book = Workbook::new();
    for _ in 0..=MAX_SHEETS {
        book.add_worksheet();
    }
    let err = read("a.xlsx", &book.save_to_buffer().unwrap()).unwrap_err();
    assert_eq!(err.code, "FILE_TOO_MANY_SHEETS");
}

fn zip_of(name: &str, size: usize) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    zip.start_file(name, options).unwrap();
    let block = vec![b'a'; 1024 * 1024];
    for _ in 0..size {
        zip.write_all(&block).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn hostile_and_broken_files_are_refused_in_words() {
    let bomb = zip_of("xl/worksheets/sheet1.xml", 100);
    assert!(bomb.len() < MAX_FILE_BYTES);
    assert_eq!(read("a.xlsx", &bomb).unwrap_err().code, "FILE_TOO_LARGE");
    for (bytes, code) in [
        (Vec::new(), "FILE_EMPTY"),
        (b"\n;\n".to_vec(), "FILE_EMPTY"),
        (b"PK\x03\x04garbage".to_vec(), "FILE_UNREADABLE"),
        (CFB_MAGIC.to_vec(), "FILE_UNREADABLE"),
        (b"\x89PNG\r\n\x1a\n\0\0\0".to_vec(), "FILE_UNSUPPORTED"),
        (vec![b'a'; MAX_FILE_BYTES + 1], "FILE_TOO_LARGE"),
    ] {
        let err = read("a.xlsx", &bytes).unwrap_err();
        assert_eq!(err.code, code);
        assert!(
            err.message.ends_with("No se guardó nada."),
            "{}",
            err.message
        );
    }
}

/// An OLE file whose directory names `entry`: names are stored as UTF-16.
fn ole(entry: &str) -> Vec<u8> {
    let mut out = CFB_MAGIC.to_vec();
    out.resize(512, 0);
    out.extend(
        format!("{entry}\0")
            .encode_utf16()
            .flat_map(u16::to_le_bytes),
    );
    out
}

#[test]
fn an_old_xls_is_refused_by_content_and_by_name_and_told_how_to_save_it() {
    let said = "Este Excel es del formato viejo (.xls). Abrilo, guardalo como .xlsx y volvé a \
                subirlo. No se guardó nada.";
    for (name, bytes) in [
        ("a.xls", ole("Workbook")),
        ("a.xlsx", ole("Workbook")),
        ("a.csv", ole("Book")),
        ("A.XLS", b"a;b\n1;2\n".to_vec()),
        ("a.xls", b"PK\x03\x04".to_vec()),
    ] {
        let err = read(name, &bytes).unwrap_err();
        assert_eq!(
            (err.code, err.message.as_str()),
            ("FILE_UNSUPPORTED", said),
            "{name}"
        );
    }
}

#[test]
fn an_encrypted_xlsx_is_told_apart() {
    for name in ["a.xlsx", "a.xls"] {
        let err = read(name, &ole("EncryptedPackage")).unwrap_err();
        assert_eq!(err.code, "FILE_PASSWORD", "{name}");
    }
}

#[test]
fn a_blank_line_under_the_separator_line_keeps_its_place() {
    for eol in ["\r\n", "\n", "\r"] {
        let text = format!("sep=;{eol}{eol}a;b{eol}");
        let sheets = read("a.csv", text.as_bytes()).unwrap();
        assert_eq!(cells(&sheets[0]), [(2, json!(["a", "b"]))], "{eol:?}");
    }
}

/// A workbook of `sheets` sheets that are all the one part holding `body`.
fn one_part(sheets: usize, body: &str) -> Vec<u8> {
    let main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    let office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let package = "http://schemas.openxmlformats.org/package/2006/relationships";
    let names: String = (0..sheets)
        .map(|i| format!("<sheet name=\"S{i}\" sheetId=\"{}\" r:id=\"r{i}\"/>", i + 1))
        .collect();
    let rels: String = (0..sheets)
        .map(|i| {
            format!(
                "<Relationship Id=\"r{i}\" Type=\"{office}/worksheet\" Target=\"worksheets/s.xml\"/>"
            )
        })
        .collect();
    let parts = [
        (
            "_rels/.rels",
            format!(
                "<Relationships xmlns=\"{package}\"><Relationship Id=\"w\" \
                 Type=\"{office}/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>"
            ),
        ),
        (
            "xl/workbook.xml",
            format!(
                "<workbook xmlns=\"{main}\" xmlns:r=\"{office}\"><sheets>{names}</sheets></workbook>"
            ),
        ),
        (
            "xl/_rels/workbook.xml.rels",
            format!("<Relationships xmlns=\"{package}\">{rels}</Relationships>"),
        ),
        (
            "xl/worksheets/s.xml",
            format!("<worksheet xmlns=\"{main}\">{body}</worksheet>"),
        ),
    ];
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, text) in parts {
        zip.start_file(name, options).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn declared_dimensions_and_huge_merges_build_nothing() {
    let body = "<dimension ref=\"A1:XFD1048576\"/><sheetData><row r=\"1\"><c r=\"A1\"><v>7</v></c>\
                </row></sheetData><mergeCells><mergeCell ref=\"A1:XFD1048576\"/></mergeCells>";
    let sheets = read("a.xlsx", &one_part(1, body)).unwrap();
    assert_eq!(cells(&sheets[0]), [(1, json!([7]))]);
}

#[test]
fn sheets_that_repeat_one_part_share_the_limits() {
    let row = |r: usize| {
        let cells: String = (0..100).map(|_| "<c><v>1</v></c>").collect();
        format!("<row r=\"{r}\">{cells}</row>")
    };
    let rows: String = (1..=1_000).map(row).collect();
    let body = format!("<sheetData>{rows}</sheetData>");
    // 100.000 cells: fine once, too many twenty times.
    assert!(read("a.xlsx", &one_part(1, &body)).is_ok());
    let err = read("a.xlsx", &one_part(20, &body)).unwrap_err();
    assert_eq!(err.code, "FILE_TOO_LARGE");
    // Cells with nothing in them take no room, but reading them is counted too.
    let empty: String = (0..300_000).map(|_| "<c/>").collect();
    let body = format!("<sheetData><row><c><v>1</v></c>{empty}</row></sheetData>");
    let err = read("a.xlsx", &one_part(20, &body)).unwrap_err();
    assert_eq!(err.code, "FILE_TOO_LARGE");
}

/// Every size the zip declares for an entry, rewritten to ten bytes.
fn lying(mut bytes: Vec<u8>) -> Vec<u8> {
    for i in 0..bytes.len().saturating_sub(30) {
        let at = match bytes[i..i + 4] {
            [b'P', b'K', 3, 4] => i + 22,
            [b'P', b'K', 1, 2] => i + 24,
            _ => continue,
        };
        bytes[at..at + 4].copy_from_slice(&10u32.to_le_bytes());
    }
    bytes
}

#[test]
fn an_entry_that_lies_about_its_size_is_not_taken() {
    let bomb = lying(zip_of("xl/worksheets/sheet1.xml", 100));
    let code = read("a.xlsx", &bomb).unwrap_err().code;
    assert!(
        ["FILE_TOO_LARGE", "FILE_UNREADABLE"].contains(&code),
        "{code}"
    );
    let small = lying(one_part(
        1,
        "<sheetData><row><c><v>1</v></c></row></sheetData>",
    ));
    assert_eq!(read("a.xlsx", &small).unwrap_err().code, "FILE_UNREADABLE");
}

#[test]
fn a_cell_with_line_breaks_does_not_move_the_rows_under_it() {
    for eol in ["\r\n", "\n", "\r"] {
        let text = format!("a;b{eol}\"1{eol}{eol}2\";x{eol}{eol}3;y{eol}");
        let sheets = read("a.csv", text.as_bytes()).unwrap();
        let rows: Vec<u32> = sheets[0].rows.iter().map(|r| r.n).collect();
        assert_eq!(rows, [1, 2, 4], "{eol:?}");
    }
}

/// Junk the parser walks before it gets to the cells: nothing of it takes a place in the sheet.
fn junk(element: &str, bytes: usize) -> String {
    let junk = element.repeat(bytes / element.len());
    format!("{junk}<sheetData><row><c><v>1</v></c></row></sheetData>")
}

#[test]
fn two_sheets_on_one_part_are_refused_whatever_they_hold() {
    for body in [junk("<a/>", 4 * 1024 * 1024), junk("<row/>", 64)] {
        assert!(read("a.xlsx", &one_part(1, &body)).is_ok());
        for sheets in [2, 20] {
            let err = read("a.xlsx", &one_part(sheets, &body)).unwrap_err();
            assert_eq!(err.code, "FILE_TOO_LARGE", "{sheets}");
        }
    }
}

#[test]
fn a_reading_nobody_waits_for_stops() {
    let gone = AtomicBool::new(true);
    let book = one_part(1, &junk("<a/>", 64));
    for (name, bytes) in [
        ("a.xlsx", book),
        ("a.csv", "a;b\n".repeat(5_000).into_bytes()),
    ] {
        let err = read_while(name, &bytes, &gone).unwrap_err();
        assert_eq!(err.code, "FILE_ABANDONED", "{name}");
    }
}

/// The styles and the shared texts are held whole in memory: each has a limit of its own.
#[test]
fn styles_and_shared_texts_far_beyond_any_honest_file_are_refused() {
    for (part, megabytes) in [("xl/styles.xml", 9), ("xl/SharedStrings.xml", 49)] {
        let err = read("a.xlsx", &zip_of(part, megabytes)).unwrap_err();
        assert_eq!(err.code, "FILE_TOO_LARGE", "{part}");
    }
}
