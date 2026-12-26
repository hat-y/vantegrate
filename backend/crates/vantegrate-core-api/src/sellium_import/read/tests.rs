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

fn record(out: &mut Vec<u8>, kind: u16, body: &[u8]) {
    out.extend_from_slice(&kind.to_le_bytes());
    out.extend_from_slice(&(body.len() as u16).to_le_bytes());
    out.extend_from_slice(body);
}

fn bof(out: &mut Vec<u8>, kind: u16) {
    let mut body = vec![0x00, 0x06];
    body.extend_from_slice(&kind.to_le_bytes());
    body.extend_from_slice(&[0; 12]);
    record(out, 0x0809, &body);
}

/// A minimal BIFF8 workbook with one sheet holding `numbers` (row, column, value).
fn xls(numbers: &[(u16, u16, f64)], extra: Option<(u16, &[u8])>) -> Vec<u8> {
    let mut globals = Vec::new();
    bof(&mut globals, 0x0005);
    if let Some((kind, body)) = extra {
        record(&mut globals, kind, body);
    }
    let mut bound = vec![0; 6];
    bound.extend_from_slice(&[1, 0, b'A']);
    // The sheet starts after this record and the end of the globals.
    let offset = (globals.len() + 4 + bound.len() + 4) as u32;
    bound[..4].copy_from_slice(&offset.to_le_bytes());
    record(&mut globals, 0x0085, &bound);
    record(&mut globals, 0x000A, &[]);
    bof(&mut globals, 0x0010);
    for (row, col, value) in numbers {
        let mut body = Vec::new();
        body.extend_from_slice(&row.to_le_bytes());
        body.extend_from_slice(&col.to_le_bytes());
        body.extend_from_slice(&[0, 0]);
        body.extend_from_slice(&value.to_le_bytes());
        record(&mut globals, 0x0203, &body);
    }
    record(&mut globals, 0x000A, &[]);
    let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
    file.create_stream("/Workbook")
        .unwrap()
        .write_all(&globals)
        .unwrap();
    file.flush().unwrap();
    file.into_inner().into_inner()
}

#[test]
fn xls_is_read_and_a_password_or_a_huge_rectangle_is_refused() {
    let sheets = read("a.xls", &xls(&[(0, 0, 1.0), (1, 1, 2.5)], None)).unwrap();
    assert_eq!(
        cells(&sheets[0]),
        [(1, json!([1])), (2, json!([null, 2.5]))]
    );
    let secret = xls(&[(0, 0, 1.0)], Some((0x002F, &[0, 0, 1, 1, 2, 2])));
    assert_eq!(read("a.xls", &secret).unwrap_err().code, "FILE_PASSWORD");
    let spread = xls(&[(0, 0, 1.0), (65_535, 255, 2.0)], None);
    assert_eq!(read("a.xls", &spread).unwrap_err().code, "FILE_TOO_LARGE");
}

#[test]
fn an_encrypted_xlsx_is_told_apart() {
    let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
    file.create_stream("/EncryptedPackage")
        .unwrap()
        .write_all(b"x")
        .unwrap();
    file.flush().unwrap();
    let bytes = file.into_inner().into_inner();
    assert_eq!(read("a.xlsx", &bytes).unwrap_err().code, "FILE_PASSWORD");
}

/// The fixture was written by `easyexcel-xls`, not by this crate.
#[test]
fn an_xls_from_another_writer_keeps_accents_and_dates() {
    let bytes = include_bytes!("../../../../../tests/sellium_excel_rust/fixtures/precios.xls");
    let sheets = read("precios.xls", bytes).unwrap();
    assert_eq!(sheets[0].name, "Lista de precios");
    assert_eq!(
        cells(&sheets[0])[1],
        (
            2,
            json!([
                "AÑ-001",
                "Cañería de 1/2\" — presión",
                1234.5,
                7,
                "2025-12-31"
            ])
        )
    );
}

/// One long shared text named by thousands of cells.
#[test]
fn an_xls_that_repeats_a_long_text_is_refused() {
    let mut sst = Vec::new();
    sst.extend_from_slice(&1u32.to_le_bytes());
    sst.extend_from_slice(&1u32.to_le_bytes());
    sst.extend_from_slice(&8_000u16.to_le_bytes());
    sst.push(0);
    sst.extend_from_slice(&[b'a'; 8_000]);
    let cells: Vec<(u16, u16)> = (0..200)
        .flat_map(|r| (0..20).map(move |c| (r, c)))
        .collect();
    let mut globals = Vec::new();
    bof(&mut globals, 0x0005);
    record(&mut globals, 0x00FC, &sst);
    let mut bound = vec![0; 6];
    bound.extend_from_slice(&[1, 0, b'A']);
    let offset = (globals.len() + 4 + bound.len() + 4) as u32;
    bound[..4].copy_from_slice(&offset.to_le_bytes());
    record(&mut globals, 0x0085, &bound);
    record(&mut globals, 0x000A, &[]);
    bof(&mut globals, 0x0010);
    for (row, col) in cells {
        let mut body = Vec::new();
        body.extend_from_slice(&row.to_le_bytes());
        body.extend_from_slice(&col.to_le_bytes());
        body.extend_from_slice(&[0; 6]);
        record(&mut globals, 0x00FD, &body);
    }
    record(&mut globals, 0x000A, &[]);
    let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
    file.create_stream("/Workbook")
        .unwrap()
        .write_all(&globals)
        .unwrap();
    file.flush().unwrap();
    let bytes = file.into_inner().into_inner();
    assert_eq!(read("a.xls", &bytes).unwrap_err().code, "FILE_TOO_LARGE");
}

/// A workbook whose `entries` sheets all start `into` bytes after the globals, where `body` is.
fn pointing(entries: usize, into: usize, body: &[u8]) -> Vec<u8> {
    let mut stream = Vec::new();
    bof(&mut stream, 0x0005);
    let start = stream.len() + entries * 13 + 4 + into;
    for name in 0..entries {
        let mut bound = (start as u32).to_le_bytes().to_vec();
        bound.extend_from_slice(&[0, 0, 1, 0, b'A' + name as u8]);
        record(&mut stream, 0x0085, &bound);
    }
    record(&mut stream, 0x000A, &[]);
    stream.extend_from_slice(body);
    let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
    let mut workbook = file.create_stream("/Workbook").unwrap();
    workbook.write_all(&stream).unwrap();
    drop(workbook);
    file.flush().unwrap();
    file.into_inner().into_inner()
}

#[test]
fn an_xls_is_measured_from_where_each_sheet_is_read() {
    // A sheet with two cells, `rows` apart and 256 columns wide.
    let sheet = |rows: u16| {
        let mut out = Vec::new();
        bof(&mut out, 0x0010);
        for (row, col) in [(0u16, 0u16), (rows, 255)] {
            let mut cell = [row.to_le_bytes(), col.to_le_bytes()].concat();
            cell.extend_from_slice(&[0; 10]);
            record(&mut out, 0x0203, &cell);
        }
        record(&mut out, 0x000A, &[]);
        out
    };
    // Twenty entries over one sheet that is within the limit by itself.
    let repeated = pointing(20, 0, &sheet(7_499));
    assert_eq!(read("a.xls", &repeated).unwrap_err().code, "FILE_TOO_LARGE");
    // A sheet inside the body of a record that means nothing to the reader.
    let mut hidden = Vec::new();
    record(&mut hidden, 0x1234, &sheet(65_535));
    let hidden = pointing(1, 4, &hidden);
    assert_eq!(read("a.xls", &hidden).unwrap_err().code, "FILE_TOO_LARGE");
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
