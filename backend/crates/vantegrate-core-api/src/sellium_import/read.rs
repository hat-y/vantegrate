//! A file a person brings in (`.xlsx`, `.xls`, `.csv`) as plain sheets of texts and numbers. The
//! file is not trusted: its size, what it unpacks to, its sheets, rows and columns are bounded
//! before anything is built from them. Formulas are never computed: the value stored in the file
//! is read.

use std::io::{Cursor, Read};

use calamine::{Data, DataRef, Reader, Xls, XlsError, Xlsx, XlsxError};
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
const MAX_TEXT_BYTES: usize = 24 * 1024 * 1024;
/// Rows walked to fill merged blocks.
const MAX_MERGE_STEPS: usize = 2_000_000;
/// The kinds of file taken, by their names.
const EXTENSIONS: [&str; 6] = ["xlsx", "xlsm", "xls", "csv", "tsv", "txt"];
/// What a workbook may unpack to.
const MAX_UNPACKED_BYTES: u64 = 80 * 1024 * 1024;
const MAX_ENTRIES: usize = 2_000;
/// What the sheets of an `.xls` may span together: its reader builds that rectangle in memory.
const MAX_XLS_AREA: u64 = 2_000_000;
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

/// The sheets of a file that hold something, told apart by its first bytes.
pub(crate) fn read(file_name: &str, bytes: &[u8]) -> Result<Vec<Sheet>, ReadError> {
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
    if !extension.is_some_and(|e| EXTENSIONS.contains(&e)) {
        return Err(unsupported());
    }
    let sheets = if bytes.starts_with(b"PK") {
        read_xlsx(bytes)?
    } else if bytes.starts_with(&CFB_MAGIC) {
        read_xls(bytes)?
    } else {
        vec![read_csv(bytes)?]
    };
    if sheets.iter().all(|s| s.rows.is_empty() && !s.over) {
        return Err(fail(
            "FILE_EMPTY",
            "El archivo no tiene datos. Revisá que sea el correcto. No se guardó nada.",
        ));
    }
    Ok(sheets)
}

fn unsupported() -> ReadError {
    fail(
        "FILE_UNSUPPORTED",
        "Ese tipo de archivo no se puede traer. Se aceptan Excel (.xlsx o .xls) y CSV (.csv, \
         .tsv o .txt): guardalo así y volvé a subirlo. No se guardó nada.",
    )
}

// ── xlsx ───────────────────────────────────────────────────────────────────────────────────────

/// Unpacks every entry up to the limit: the sizes a zip declares can lie.
fn check_unpacked(bytes: &[u8]) -> Result<(), ReadError> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| damaged())?;
    if zip.len() > MAX_ENTRIES {
        return Err(too_big());
    }
    let mut left = MAX_UNPACKED_BYTES;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|e| match e {
            zip::result::ZipError::UnsupportedArchive(m) if m.contains("assword") => protected(),
            _ => damaged(),
        })?;
        let read = std::io::copy(&mut entry.take(left + 1), &mut std::io::sink())
            .map_err(|_| damaged())?;
        left = left.checked_sub(read).ok_or_else(too_big)?;
    }
    Ok(())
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

/// The same value as a cell of the streaming reader.
fn data_value(cell: &Data) -> Value {
    cell_value(&match cell {
        Data::Empty => DataRef::Empty,
        Data::String(s) => DataRef::SharedString(s),
        Data::Float(n) => DataRef::Float(*n),
        Data::Int(n) => DataRef::Int(*n),
        Data::Bool(b) => DataRef::Bool(*b),
        Data::DateTime(at) => DataRef::DateTime(*at),
        Data::DateTimeIso(s) => DataRef::DateTimeIso(s.clone()),
        Data::DurationIso(s) => DataRef::DurationIso(s.clone()),
        Data::Error(e) => DataRef::Error(e.clone()),
    })
}

fn xlsx_error(e: XlsxError) -> ReadError {
    match e {
        XlsxError::Password => protected(),
        _ => damaged(),
    }
}

fn read_xlsx(bytes: &[u8]) -> Result<Vec<Sheet>, ReadError> {
    check_unpacked(bytes)?;
    let mut book: Xlsx<_> = Xlsx::new(Cursor::new(bytes)).map_err(xlsx_error)?;
    let names = book.sheet_names();
    if names.len() > MAX_SHEETS {
        return Err(too_many_sheets(names.len()));
    }
    let mut out = Vec::new();
    let mut budget = Budget::new();
    let mut steps = MAX_MERGE_STEPS;
    for name in names {
        let mut grid = Grid::default();
        match book.worksheet_cells_reader(&name) {
            Ok(mut cells) => {
                while let Some(cell) = cells.next_cell().map_err(xlsx_error)? {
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

// ── xls ────────────────────────────────────────────────────────────────────────────────────────

/// Reads the shared string table across its records.
struct Cursor8<'a> {
    records: &'a [&'a [u8]],
    record: usize,
    at: usize,
}

impl Cursor8<'_> {
    /// The record ended: what follows is in the next one.
    fn ended(&self) -> bool {
        self.records
            .get(self.record)
            .is_some_and(|r| self.at >= r.len())
    }

    fn byte(&mut self) -> Option<u8> {
        while self.at >= self.records.get(self.record)?.len() {
            self.record += 1;
            self.at = 0;
        }
        self.at += 1;
        self.records[self.record].get(self.at - 1).copied()
    }

    fn word(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes([self.byte()?, self.byte()?]))
    }

    /// The most bytes of text the next string takes, and moves past it.
    fn string(&mut self) -> Option<usize> {
        let chars = usize::from(self.word()?);
        let flags = self.byte()?;
        let mut wide = flags & 0x01 != 0;
        let runs = match flags & 0x08 {
            0 => 0,
            _ => usize::from(self.word()?),
        };
        let extra = match flags & 0x04 {
            0 => 0,
            _ => usize::from(self.word()?) | usize::from(self.word()?) << 16,
        };
        let mut bytes = 0;
        for _ in 0..chars {
            // A text cut by a record goes on behind a new byte saying its width.
            if self.ended() {
                self.record += 1;
                self.at = 0;
                wide = self.byte()? & 0x01 != 0;
            }
            self.at += if wide { 2 } else { 1 };
            bytes += if wide { 3 } else { 2 };
        }
        for _ in 0..(runs * 4).saturating_add(extra).min(MAX_FILE_BYTES) {
            self.byte()?;
        }
        Some(bytes)
    }
}

/// The most bytes each shared text of an `.xls` can take.
fn shared_lengths(records: &[&[u8]]) -> Vec<usize> {
    let Some(count) = records.first().and_then(|r| r.get(4..8)) else {
        return Vec::new();
    };
    let count = u32::from_le_bytes([count[0], count[1], count[2], count[3]]) as usize;
    // The first eight bytes are the two counts.
    let mut cursor = Cursor8 {
        records,
        record: 0,
        at: 8,
    };
    let mut out = Vec::new();
    while out.len() < count.min(MAX_FILE_BYTES / 3) {
        match cursor.string() {
            Some(bytes) => out.push(bytes),
            None => break,
        }
    }
    out
}

/// Walks the workbook stream the way the reader does (the globals, then every sheet from the
/// offset its entry names, repeats and all) and bounds what its cells span and copy.
fn check_xls_area(bytes: &[u8]) -> Result<(), ReadError> {
    let mut file = cfb::CompoundFile::open(Cursor::new(bytes)).map_err(|_| damaged())?;
    if file.exists("/EncryptedPackage") {
        return Err(protected());
    }
    let path = ["/Workbook", "/Book"]
        .into_iter()
        .find(|p| file.exists(p))
        .ok_or_else(damaged)?;
    let mut stream = Vec::new();
    file.open_stream(path)
        .and_then(|s| s.take(MAX_FILE_BYTES as u64).read_to_end(&mut stream))
        .map_err(|_| damaged())?;
    let mut at = 0;
    // The shared texts and what the cells that name them would copy.
    let mut table: Vec<&[u8]> = Vec::new();
    let mut lengths: Vec<usize> = Vec::new();
    let mut copied = 0usize;
    let mut total = 0u64;
    // Where the sheets still to be walked start, and whether these are the globals.
    let (mut starts, mut globals) = (Vec::new(), true);
    // Substreams open here (a chart nests one), the record before, and if a formula was seen.
    let (mut open, mut last, mut formula) = (0u32, 0u16, false);
    // (first row, last row, first column, last column) of the sheet being read.
    let mut span: Option<(u16, u16, u16, u16)> = None;
    let area = |s: Option<(u16, u16, u16, u16)>| {
        s.map_or(0, |(r0, r1, c0, c1)| {
            (u64::from(r1 - r0) + 1) * (u64::from(c1 - c0) + 1)
        })
    };
    loop {
        // A stream that just ends closes what is being read, as an EOF record does.
        let head = stream.get(at..at + 4).unwrap_or(&[0x0A, 0, 0, 0]);
        let kind = u16::from_le_bytes([head[0], head[1]]);
        let len = usize::from(u16::from_le_bytes([head[2], head[3]]));
        let body = match len {
            0 => &[][..],
            _ => stream.get(at + 4..at + 4 + len).ok_or_else(damaged)?,
        };
        at += 4 + len;
        let word = |i: usize| body.get(i..i + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
        let previous = std::mem::replace(&mut last, kind);
        match kind {
            // The last SST of the globals wins, with the CONTINUE records right after it.
            0x00FC if globals => table = vec![body],
            0x003C if globals && previous == 0x00FC => {
                table.push(body);
                last = 0x00FC;
            }
            0x002F => return Err(protected()),
            0x0085 if globals => {
                let offset = body.get(..4).ok_or_else(damaged)?;
                starts.push(offset.iter().rev().fold(0, |o, b| o << 8 | usize::from(*b)));
                if starts.len() > MAX_SHEETS {
                    return Err(too_many_sheets(starts.len()));
                }
            }
            0x0809 => open += 1,
            0x000A if open > 1 && at <= stream.len() => open -= 1,
            0x000A => {
                total = total.saturating_add(area(span.take()));
                if total > MAX_XLS_AREA {
                    return Err(too_big());
                }
                (globals, open, formula) = (false, 0, false);
                let Some(start) = starts.pop() else {
                    break;
                };
                at = start;
            }
            // The reader skips what a nested substream holds.
            _ if open > 1 => {}
            // The text a formula gave: without one before it, it lands on the first cell.
            0x0207 => {
                copied = copied.saturating_add(len);
                if !formula {
                    span = Some(span.map_or((0, 0, 0, 0), |(_, r1, _, c1)| (0, r1, 0, c1)));
                }
            }
            // The cell records: row, column and, for MULRK, the last column at the end.
            0x0002..=0x0006 | 0x00D6 | 0x00FD | 0x0203..=0x0205 | 0x027E | 0x00BD => {
                let (Some(row), Some(col)) = (word(0), word(2)) else {
                    continue;
                };
                formula |= kind == 0x0006;
                if matches!(kind, 0x0204 | 0x00D6) {
                    copied = copied.saturating_add(len);
                }
                if kind == 0x00FD {
                    if lengths.is_empty() {
                        lengths = shared_lengths(&table);
                    }
                    let index = body
                        .get(6..10)
                        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
                    // A text that cannot be measured counts as the longest one.
                    let length = index.and_then(|i| lengths.get(i).copied());
                    copied = copied.saturating_add(length.unwrap_or(usize::from(u16::MAX)));
                }
                let last = if kind == 0x00BD {
                    len.checked_sub(2).and_then(word).unwrap_or(col).max(col)
                } else {
                    col
                };
                span = Some(span.map_or((row, row, col, last), |(r0, r1, c0, c1)| {
                    (r0.min(row), r1.max(row), c0.min(col), c1.max(last))
                }));
            }
            _ => {}
        }
        if copied > MAX_TEXT_BYTES {
            return Err(too_much());
        }
    }
    Ok(())
}

fn read_xls(bytes: &[u8]) -> Result<Vec<Sheet>, ReadError> {
    check_xls_area(bytes)?;
    let mut book: Xls<_> = Xls::new(Cursor::new(bytes)).map_err(|e| match e {
        XlsError::Password => protected(),
        _ => damaged(),
    })?;
    let mut out = Vec::new();
    let mut budget = Budget::new();
    let mut steps = MAX_MERGE_STEPS;
    for name in book.sheet_names() {
        let Ok(range) = book.worksheet_range(&name) else {
            continue;
        };
        let (top, left) = range.start().unwrap_or((0, 0));
        let mut grid = Grid::default();
        for (row, col, cell) in range.used_cells() {
            let (row, col) = (top + row as u32, left + col as u32);
            grid.put(&mut budget, row, col, data_value(cell))?;
            if grid.over {
                break;
            }
        }
        if !grid.over {
            for area in book.merge_cells_by_sheet_name(&name).unwrap_or_default() {
                fill_merged(&mut grid, &mut budget, &mut steps, area.start, area.end)?;
            }
        }
        out.push(grid.sheet(name));
    }
    Ok(out)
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

fn read_csv(bytes: &[u8]) -> Result<Sheet, ReadError> {
    let text = decode(bytes)?;
    if foreign(&text) {
        return Err(unsupported());
    }
    // Excel's own first line naming the separator.
    let (text, named) = match text.split_once(['\r', '\n']) {
        Some((first, rest)) if first.trim_end().len() == 5 && first.starts_with("sep=") => {
            let rest = rest.strip_prefix('\n').unwrap_or(rest);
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
