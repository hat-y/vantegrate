//! A file a person brings in (`.xlsx` or `.csv`) as plain sheets of texts and numbers. The
//! file is not trusted: its size, what it unpacks to, its sheets, rows and columns are bounded
//! before anything is built from them. Formulas are never computed: the value stored in the file
//! is read. The old binary `.xls` is not read at all: it is refused by its name or its content.

use std::cell::Cell;
use std::collections::HashMap;
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, Ordering};

use calamine::{DataRef, Reader, Xlsx, XlsxError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Largest file taken.
pub(crate) const MAX_FILE_BYTES: usize = 10 * 1024 * 1024;
/// Most data rows of a sheet (the header and a few lines above it come on top).
pub(crate) const MAX_ROWS: usize = 10_000;
/// Lines a sheet may have above its header.
pub(crate) const HEADER_WINDOW: usize = 20;
pub(crate) const MAX_COLUMNS: usize = 100;
const MAX_SHEETS: usize = 20;
/// Longest text of one cell, in characters.
const MAX_CELL_CHARS: usize = 5_000;
/// What all the sheets of a file may hold together, padding included, and the text of them. A
/// few bytes can name one long text millions of times.
const MAX_CELLS: usize = 1_100_000;
/// Cells read from a workbook, empty ones too: several sheets can be one part of the zip.
const MAX_CELLS_READ: usize = 5_000_000;
const MAX_TEXT_BYTES: usize = 24 * 1024 * 1024;
/// Rows walked to fill merged blocks.
const MAX_MERGE_STEPS: usize = 2_000_000;
/// The kinds of file taken, by their names.
const EXTENSIONS: [&str; 5] = ["xlsx", "xlsm", "csv", "tsv", "txt"];
/// Compressed bytes handed to the parser at a time: they unpack to about a megabyte at most,
/// after which it is asked again whether to go on.
const CHUNK: usize = 1024;
/// Times the parser may open one entry of the zip: it reads a sheet for its cells and again for
/// its merged blocks. Two sheets on one part are a third time.
const OPENS: u8 = 2;
/// What a workbook may unpack to. With [`OPENS`] it bounds all the parser ever reads of a file.
const MAX_UNPACKED_BYTES: u64 = 80 * 1024 * 1024;
const MAX_ENTRIES: usize = 2_000;
/// The parts the parser holds whole in memory, by the fixed names it opens them by, and what each
/// may unpack to: far beyond an honest file within the other limits.
const HELD_PARTS: [(&str, u64); 2] = [
    ("styles.xml", 8 * 1024 * 1024),
    ("sharedstrings.xml", 48 * 1024 * 1024),
];
/// An OLE file: a `.xlsx` with a password, or the old binary format.
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

/// One row that holds something, with its number in the file (from 1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Row {
    pub n: u32,
    /// `null`, a text or a number. A date is the text `aaaa-mm-dd`.
    pub cells: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Sheet {
    pub name: String,
    pub rows: Vec<Row>,
    /// The sheet has more rows or columns than are taken: it holds no rows.
    pub over: bool,
}

/// Why a file cannot be read, said to the person.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ReadError {
    pub code: &'static str,
    pub message: String,
}

fn fail(code: &'static str, message: impl Into<String>) -> ReadError {
    ReadError {
        code,
        message: message.into(),
    }
}

fn damaged() -> ReadError {
    fail(
        "FILE_UNREADABLE",
        "No pude leer el archivo: parece dañado o no es un Excel ni un CSV. Abrilo en Excel, \
         guardalo de nuevo como .xlsx y volvé a subirlo. No se guardó nada.",
    )
}

fn protected() -> ReadError {
    fail(
        "FILE_PASSWORD",
        "El archivo tiene contraseña. Abrilo en Excel, quitale la contraseña (Archivo → \
         Proteger libro), guardalo y volvé a subirlo. No se guardó nada.",
    )
}

fn too_much() -> ReadError {
    fail(
        "FILE_TOO_LARGE",
        "El archivo tiene demasiados datos para leerlo: se traen hasta 10.000 filas, 100 \
         columnas, un millón de celdas y 24 MB de texto. Partilo en varios. No se guardó nada.",
    )
}

/// What is left of [`MAX_CELLS`] and [`MAX_TEXT_BYTES`].
struct Budget {
    cells: usize,
    text: usize,
}

impl Budget {
    fn new() -> Self {
        Self {
            cells: MAX_CELLS,
            text: MAX_TEXT_BYTES,
        }
    }

    fn take(&mut self, cells: usize, text: usize) -> Result<(), ReadError> {
        self.cells = self.cells.checked_sub(cells).ok_or_else(too_much)?;
        self.text = self.text.checked_sub(text).ok_or_else(too_much)?;
        Ok(())
    }
}

fn weight(value: &Value) -> usize {
    value.as_str().map_or(0, str::len)
}

fn too_big() -> ReadError {
    fail(
        "FILE_TOO_LARGE",
        "El archivo es demasiado grande para leerlo. Partilo en varios de hasta 10.000 filas \
         cada uno. No se guardó nada.",
    )
}

fn abandoned() -> ReadError {
    fail(
        "FILE_ABANDONED",
        "Se dejó de leer el archivo. No se guardó nada.",
    )
}

/// The bytes of a workbook as they are taken: in small pieces, never once nobody waits for them,
/// and no entry of the zip more times than [`OPENS`].
struct Watched<'a> {
    inner: Cursor<&'a [u8]>,
    /// Where the data of each entry starts, and how often it may still be read from there.
    opens: HashMap<u64, u8>,
    abandoned: &'a AtomicBool,
    repeated: &'a Cell<bool>,
}

impl Read for Watched<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.abandoned.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("abandoned"));
        }
        if let Some(left) = self.opens.get_mut(&self.inner.position()) {
            let Some(rest) = left.checked_sub(1) else {
                self.repeated.set(true);
                return Err(std::io::Error::other("read too often"));
            };
            *left = rest;
        }
        let most = buf.len().min(CHUNK);
        self.inner.read(&mut buf[..most])
    }
}

impl Seek for Watched<'_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        self.inner.seek(to)
    }
}

/// [`read_while`] with somebody waiting to the end.
#[cfg(test)]
pub(crate) fn read(file_name: &str, bytes: &[u8]) -> Result<Vec<Sheet>, ReadError> {
    read_while(file_name, bytes, &AtomicBool::new(false))
}

/// The sheets of a file that hold something, told apart by its first bytes. It stops soon after
/// `gone` is set.
pub(crate) fn read_while(
    file_name: &str,
    bytes: &[u8],
    gone: &AtomicBool,
) -> Result<Vec<Sheet>, ReadError> {
    if bytes.is_empty() {
        return Err(fail(
            "FILE_EMPTY",
            "El archivo está vacío. Elegí otro. No se guardó nada.",
        ));
    }
    if bytes.len() > MAX_FILE_BYTES {
        return Err(too_big());
    }
    let lower = file_name.to_lowercase();
    let extension = lower.rsplit_once('.').map(|(_, e)| e);
    // Of an OLE file only the names in its directory are looked for; nothing of it is parsed.
    let ole = bytes.starts_with(&CFB_MAGIC);
    if ole && holds_name(bytes, "EncryptedPackage") {
        return Err(protected());
    }
    let workbook = ole && (holds_name(bytes, "Workbook\0") || holds_name(bytes, "Book\0"));
    if extension == Some("xls") || workbook {
        return Err(old_format());
    }
    if !extension.is_some_and(|e| EXTENSIONS.contains(&e)) {
        return Err(unsupported());
    }
    let sheets = if bytes.starts_with(b"PK") {
        read_xlsx(bytes, gone)
    } else if ole {
        Err(damaged())
    } else {
        read_csv(bytes, gone).map(|sheet| vec![sheet])
    };
    // Whatever the parser made of being stopped.
    if gone.load(Ordering::Relaxed) {
        return Err(abandoned());
    }
    let sheets = sheets?;
    if sheets.iter().all(|s| s.rows.is_empty() && !s.over) {
        return Err(fail(
            "FILE_EMPTY",
            "El archivo no tiene datos. Revisá que sea el correcto. No se guardó nada.",
        ));
    }
    Ok(sheets)
}

/// Whether the bytes hold `name` as an OLE directory writes it, in UTF-16.
fn holds_name(bytes: &[u8], name: &str) -> bool {
    let wanted: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
    bytes.windows(wanted.len()).any(|w| w == wanted)
}

/// What is said of an `.xls`.
pub(crate) const OLD_FORMAT: &str = "Este Excel es del formato viejo (.xls). Abrilo, guardalo como .xlsx y volvé a subirlo. \
     No se guardó nada.";

fn old_format() -> ReadError {
    fail("FILE_UNSUPPORTED", OLD_FORMAT)
}

/// The old binary workbook, by its name or its content.
pub(crate) fn is_old_excel(file_name: &str, bytes: &[u8]) -> bool {
    file_name.to_lowercase().ends_with(".xls")
        || bytes.starts_with(&CFB_MAGIC)
            && (holds_name(bytes, "Workbook\0") || holds_name(bytes, "Book\0"))
}

/// Text that the reader would take as a CSV: no other kind of document and no binary.
pub(crate) fn is_csv(bytes: &[u8]) -> bool {
    !bytes.starts_with(&CFB_MAGIC)
        && decode(bytes).is_ok_and(|text| {
            !foreign(&text)
                && text
                    .chars()
                    .all(|c| !c.is_ascii_control() || matches!(c, '\t' | '\n' | '\r'))
        })
}

fn unsupported() -> ReadError {
    fail(
        "FILE_UNSUPPORTED",
        "Ese tipo de archivo no se puede traer. Se aceptan Excel (.xlsx) y CSV (.csv, \
         .tsv o .txt): guardalo así y volvé a subirlo. No se guardó nada.",
    )
}

// ── xlsx ───────────────────────────────────────────────────────────────────────────────────────

/// Unpacks every entry up to the limit: the sizes a zip declares can lie. Returns where the data
/// of each starts.
fn check_unpacked(bytes: &[u8], gone: &AtomicBool) -> Result<HashMap<u64, u8>, ReadError> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| damaged())?;
    let mut starts = HashMap::new();
    if zip.len() > MAX_ENTRIES {
        return Err(too_big());
    }
    let mut left = MAX_UNPACKED_BYTES;
    for i in 0..zip.len() {
        if gone.load(Ordering::Relaxed) {
            return Err(abandoned());
        }
        let entry = zip.by_index(i).map_err(|e| match e {
            zip::result::ZipError::UnsupportedArchive(m) if m.contains("assword") => protected(),
            _ => damaged(),
        })?;
        let name = entry.name().map_err(|_| damaged())?.to_lowercase();
        let held = HELD_PARTS.iter().find(|(part, _)| name.ends_with(part));
        if entry.compressed_size() > 0 {
            starts.extend(entry.data_start().map(|at| (at, OPENS)));
        }
        let read = std::io::copy(&mut entry.take(left + 1), &mut std::io::sink())
            .map_err(|_| damaged())?;
        if held.is_some_and(|(_, most)| read > *most) {
            return Err(too_much());
        }
        left = left.checked_sub(read).ok_or_else(too_big)?;
    }
    Ok(starts)
}

/// The rows being gathered from cells that come one by one.
#[derive(Default)]
struct Grid {
    rows: std::collections::BTreeMap<u32, Vec<Value>>,
    over: bool,
}

impl Grid {
    /// `row` and `col` from 0.
    fn put(
        &mut self,
        budget: &mut Budget,
        row: u32,
        col: u32,
        value: Value,
    ) -> Result<(), ReadError> {
        if value.is_null() || self.over {
            return Ok(());
        }
        if col as usize >= MAX_COLUMNS
            || (!self.rows.contains_key(&row) && self.rows.len() >= MAX_ROWS + HEADER_WINDOW)
        {
            self.over = true;
            self.rows.clear();
            return Ok(());
        }
        write_cell(
            self.rows.entry(row).or_default(),
            budget,
            col as usize,
            value,
        )
    }

    fn sheet(self, name: String) -> Sheet {
        let rows = self
            .rows
            .into_iter()
            .map(|(n, cells)| Row { n: n + 1, cells })
            .collect();
        Sheet {
            name,
            rows,
            over: self.over,
        }
    }
}

fn write_cell(
    cells: &mut Vec<Value>,
    budget: &mut Budget,
    col: usize,
    value: Value,
) -> Result<(), ReadError> {
    budget.take((col + 1).saturating_sub(cells.len()), weight(&value))?;
    if cells.len() <= col {
        cells.resize(col + 1, Value::Null);
    }
    cells[col] = value;
    Ok(())
}

fn text_value(raw: &str) -> Value {
    let text = raw.trim();
    if text.is_empty() {
        Value::Null
    } else {
        Value::String(
            text.chars()
                .filter(|c| *c != '\0')
                .take(MAX_CELL_CHARS)
                .collect(),
        )
    }
}

fn number_value(n: f64) -> Value {
    // A whole number stays whole: a code or a CUIT must not grow a «.0».
    if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        return Value::from(n as i64);
    }
    serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number)
}

fn cell_value(cell: &DataRef<'_>) -> Value {
    match cell {
        DataRef::Empty => Value::Null,
        DataRef::String(s) => text_value(s),
        DataRef::SharedString(s) => text_value(s),
        DataRef::Float(n) => number_value(*n),
        DataRef::Int(n) => Value::from(*n),
        DataRef::Bool(b) => Value::String(if *b { "Sí" } else { "No" }.into()),
        DataRef::DateTime(at) => match at.as_datetime() {
            Some(at) => Value::String(at.date().to_string()),
            _ => number_value(at.as_f64()),
        },
        DataRef::DateTimeIso(s) => text_value(s.get(..10).unwrap_or(s)),
        DataRef::DurationIso(s) => text_value(s),
        DataRef::Error(e) => Value::String(e.to_string()),
    }
}

fn xlsx_error(e: XlsxError) -> ReadError {
    match e {
        XlsxError::Password => protected(),
        _ => damaged(),
    }
}

fn read_xlsx(bytes: &[u8], gone: &AtomicBool) -> Result<Vec<Sheet>, ReadError> {
    let repeated = Cell::new(false);
    let mut watched = Watched {
        inner: Cursor::new(bytes),
        opens: check_unpacked(bytes, gone)?,
        abandoned: gone,
        repeated: &repeated,
    };
    // Opening the zip itself may read from where an entry starts: that is not an opening of it.
    zip::ZipArchive::new(&mut watched).map_err(|_| damaged())?;
    for left in watched.opens.values_mut() {
        *left = OPENS + (OPENS - *left);
    }
    watched.inner.set_position(0);
    read_book(watched).map_err(|e| if repeated.get() { too_much() } else { e })
}

fn read_book(watched: Watched<'_>) -> Result<Vec<Sheet>, ReadError> {
    let mut book: Xlsx<_> = Xlsx::new(watched).map_err(xlsx_error)?;
    let names = book.sheet_names();
    if names.len() > MAX_SHEETS {
        return Err(too_many_sheets(names.len()));
    }
    let mut out = Vec::new();
    let mut budget = Budget::new();
    let mut steps = MAX_MERGE_STEPS;
    let mut unread = MAX_CELLS_READ;
    for name in names {
        let mut grid = Grid::default();
        match book.worksheet_cells_reader(&name) {
            Ok(mut cells) => {
                while let Some(cell) = cells.next_cell().map_err(xlsx_error)? {
                    unread = unread.checked_sub(1).ok_or_else(too_much)?;
                    let (row, col) = cell.get_position();
                    grid.put(&mut budget, row, col, cell_value(cell.get_value()))?;
                    if grid.over {
                        break;
                    }
                }
            }
            // A chart or another sheet without cells.
            Err(XlsxError::NotAWorksheet(_)) => continue,
            Err(e) => return Err(xlsx_error(e)),
        }
        // A merged block says its value in every cell it covers.
        if !grid.over {
            for area in book.merge_cells_by_sheet_name(&name).map_err(xlsx_error)? {
                fill_merged(&mut grid, &mut budget, &mut steps, area.start, area.end)?;
            }
        }
        out.push(grid.sheet(name));
    }
    Ok(out)
}

/// Repeats the value of a merged block down its column, only on rows that already hold something.
/// A title merged across columns stays one cell.
fn fill_merged(
    grid: &mut Grid,
    budget: &mut Budget,
    steps: &mut usize,
    start: (u32, u32),
    end: (u32, u32),
) -> Result<(), ReadError> {
    let col = start.1 as usize;
    let Some(value) = grid.rows.get(&start.0).and_then(|r| r.get(col)).cloned() else {
        return Ok(());
    };
    if value.is_null() {
        return Ok(());
    }
    for (_, cells) in grid.rows.range_mut(start.0..=end.0.max(start.0)) {
        *steps = steps.checked_sub(1).ok_or_else(too_much)?;
        if cells.get(col).is_none_or(Value::is_null) {
            write_cell(cells, budget, col, value.clone())?;
        }
    }
    Ok(())
}

fn too_many_sheets(n: usize) -> ReadError {
    fail(
        "FILE_TOO_MANY_SHEETS",
        format!(
            "El archivo tiene {n} hojas y se leen hasta {MAX_SHEETS}. Dejá solo la que querés \
             traer y volvé a subirlo. No se guardó nada."
        ),
    )
}

// ── CSV ────────────────────────────────────────────────────────────────────────────────────────

/// UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1252, what Excel writes here.
fn decode(bytes: &[u8]) -> Result<String, ReadError> {
    let text = if let Some((encoding, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        encoding
            .decode_without_bom_handling(&bytes[bom..])
            .0
            .into_owned()
    } else {
        match std::str::from_utf8(bytes) {
            Ok(text) => text.to_string(),
            Err(_) => encoding_rs::WINDOWS_1252
                .decode_without_bom_handling(bytes)
                .0
                .into_owned(),
        }
    };
    if text.contains('\0') {
        return Err(unsupported());
    }
    Ok(text)
}

fn records(text: &str, delimiter: u8) -> csv::Reader<&[u8]> {
    csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes())
}

/// The separator that cuts the first lines into the most columns, the same number most often.
fn delimiter(text: &str) -> u8 {
    let score = |d: u8| {
        let mut widths = std::collections::HashMap::new();
        for record in records(text, d).records().take(40).flatten() {
            if record.len() > 1 {
                *widths.entry(record.len()).or_insert(0usize) += 1;
            }
        }
        widths
            .into_iter()
            .map(|(width, times)| (times, width))
            .max()
            .unwrap_or((0, 0))
    };
    b";\t,"
        .to_owned()
        .into_iter()
        .map(|d| (score(d), d))
        .reduce(|best, next| if next.0 > best.0 { next } else { best })
        .map_or(b';', |(_, d)| d)
}

/// The quote a spreadsheet export puts before what looks like a formula is not part of the value.
fn unquoted(raw: &str) -> &str {
    match raw.strip_prefix('\'') {
        Some(rest) if rest.starts_with(['=', '+', '-', '@']) => rest,
        _ => raw,
    }
}

/// Documents and data of other kinds that would pass for text.
fn foreign(text: &str) -> bool {
    let start = text.trim_start();
    let head: String = start.chars().take(6).collect::<String>().to_lowercase();
    [
        "%pdf", "{\\rtf", "<?xml", "<!", "<html", "<table", "<svg", "{\"", "[{",
    ]
    .iter()
    .any(|mark| head.starts_with(mark))
        || start.starts_with(['{', '['])
            && serde_json::from_str::<serde::de::IgnoredAny>(start).is_ok()
}

fn read_csv(bytes: &[u8], gone: &AtomicBool) -> Result<Sheet, ReadError> {
    let text = decode(bytes)?;
    if foreign(&text) {
        return Err(unsupported());
    }
    // Excel's own first line naming the separator.
    let (text, named) = match text.split_once(['\r', '\n']) {
        Some((first, rest)) if first.trim_end().len() == 5 && first.starts_with("sep=") => {
            // After a CR, its LF is the same line end; after a LF, another one is a blank line.
            let rest = match text.as_bytes()[first.len()] {
                b'\r' => rest.strip_prefix('\n').unwrap_or(rest),
                _ => rest,
            };
            (rest, first.as_bytes().get(4).copied())
        }
        _ => (text.as_str(), None),
    };
    let mut grid = Grid::default();
    let mut reader = records(text, named.unwrap_or_else(|| delimiter(text)));
    // One record is one row of the spreadsheet, however many lines a quoted cell takes; the
    // reader skips blank lines, so they are counted from the breaks right before each record.
    let (mut at, mut next) = (0usize, 0u32);
    let mut budget = Budget::new();
    for record in reader.records() {
        if gone.load(Ordering::Relaxed) {
            return Err(abandoned());
        }
        let record = record.map_err(|_| damaged())?;
        let mut start = record.position().map_or(0, |p| p.byte() as usize);
        while matches!(text.as_bytes().get(start), Some(b'\r' | b'\n')) {
            start += 1;
        }
        let from = text[..start].trim_end_matches(['\r', '\n']).len().max(at);
        let run = text.as_bytes().get(from..start).unwrap_or_default();
        let ends =
            |(i, b): &(usize, &u8)| **b == b'\n' || **b == b'\r' && run.get(i + 1) != Some(&b'\n');
        let breaks = run.iter().enumerate().filter(ends).count() as u32;
        // Of those breaks, one ended the record before; the first record has none before it.
        let row = next + breaks.saturating_sub(u32::from(next > 0));
        next = row + 1;
        at = start.max(at);
        for (col, raw) in record.iter().enumerate() {
            let col = u32::try_from(col).unwrap_or(u32::MAX);
            grid.put(&mut budget, row, col, text_value(unquoted(raw.trim())))?;
        }
        if grid.over {
            break;
        }
    }
    Ok(grid.sheet("CSV".into()))
}

#[cfg(test)]
mod tests;
