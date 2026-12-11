/**
 * Full Excel download of the purchase-price base. A real .xlsx (Office Open XML, stored zip,
 * no extra dependency) so Excel and Numbers on Mac open it as a workbook. The file is the
 * whole history, not the period on screen.
 */

import { isoToDmy } from './format';
import {
  AS_OF,
  BUYER,
  PRICE_LINES,
  articleRows,
  changePct,
  lineTotal,
  previousLine,
  type PriceLine,
} from './purchasePrices';

export const WORKBOOK_FILENAME = `CLISA-precios-compra-${AS_OF}.xlsx`;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

type Cell = string | number | null;
type Kind = 'text' | 'int' | 'money' | 'decimal';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function colLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function cellXml(ref: string, value: Cell, kind: Kind, header: boolean): string {
  if (header) {
    return `<c r="${ref}" t="inlineStr" s="1"><is><t>${escapeXml(String(value ?? ''))}</t></is></c>`;
  }
  if (value === null || value === '') return '';
  if (typeof value === 'number') {
    const style = kind === 'int' ? '2' : kind === 'money' ? '3' : kind === 'decimal' ? '4' : '0';
    return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
}

function worksheet(rows: Cell[][], kinds: Kind[], widths: number[]): string {
  const lastCol = colLetter(Math.max(0, (rows[0]?.length ?? 1) - 1));
  const lastRow = Math.max(1, rows.length);
  const cols = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('');
  const body = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, colIndex) => cellXml(`${colLetter(colIndex)}${rowIndex + 1}`, value, kinds[colIndex] ?? 'text', rowIndex === 0))
        .join('');
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="A1:${lastCol}${lastRow}"/>` +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${cols}</cols>` +
    `<sheetData>${body}</sheetData>` +
    `<autoFilter ref="A1:${lastCol}${lastRow}"/>` +
    '</worksheet>'
  );
}

const STYLES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF1B3A4B"/><name val="Calibri"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFE7EEF5"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="5">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
  '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '</cellXfs></styleSheet>';

function workbookParts(history: Cell[][], comparison: Cell[][]): { name: string; xml: string }[] {
  const historyKinds: Kind[] = ['text', 'text', 'text', 'text', 'text', 'text', 'int', 'text', 'money', 'money', 'decimal'];
  const historyWidths = [12, 22, 42, 16, 14, 26, 12, 10, 16, 16, 32];
  const comparisonKinds: Kind[] = ['text', 'text', 'text', 'money', 'text', 'money', 'text', 'money', 'decimal', 'decimal'];
  const comparisonWidths = [26, 14, 10, 16, 42, 16, 42, 18, 12, 20];
  return [
    {
      name: 'xl/worksheets/sheet1.xml',
      xml: worksheet(history, historyKinds, historyWidths),
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      xml: worksheet(comparison, comparisonKinds, comparisonWidths),
    },
  ];
}

function contentTypes(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '</Types>'
  );
}

function buildSheets(lines: readonly PriceLine[]): { history: Cell[][]; comparison: Cell[][] } {
  const articles = articleRows(lines);
  const ordered = [...lines].sort(
    (a, b) => a.issuedOn.localeCompare(b.issuedOn) || a.invoice.localeCompare(b.invoice) || a.article.localeCompare(b.article, 'es'),
  );
  const history: Cell[][] = [
    [
      'Fecha',
      'Nro Comprobante',
      'Proveedor',
      'CUIT',
      'Rubro',
      'Artículo',
      'Cantidad',
      'Unidad',
      'Precio Unitario',
      'Subtotal',
      'Variación % vs. Compra Anterior',
    ],
    ...ordered.map((line) => {
      const previous = previousLine(line, lines);
      const delta = previous ? changePct(line.unitPrice, previous.unitPrice) : null;
      return [
        isoToDmy(line.issuedOn),
        line.invoice,
        line.supplier,
        line.supplierTaxId,
        line.category,
        line.article,
        line.qty,
        line.unit,
        line.unitPrice,
        lineTotal(line),
        delta === null ? null : round1(delta),
      ];
    }),
  ];
  const comparison: Cell[][] = [
    [
      'Artículo',
      'Rubro',
      'Unidad',
      'Precio Mínimo',
      'Proveedor Mínimo',
      'Precio Máximo',
      'Proveedor Máximo',
      'Precio Promedio',
      'Brecha %',
      'Última Variación %',
    ],
    ...articles.map((row) => {
      const last = ordered.filter((line) => line.article === row.article).at(-1);
      const previous = last ? previousLine(last, lines) : undefined;
      const delta = last && previous ? changePct(last.unitPrice, previous.unitPrice) : null;
      return [
        row.article,
        row.category,
        row.unit,
        row.minPrice,
        row.minSupplier,
        row.maxPrice,
        row.maxSupplier,
        round2(row.avgPrice),
        row.suppliers >= 2 ? round1(row.spreadPct) : 0,
        delta === null ? null : round1(delta),
      ];
    }),
  ];
  return { history, comparison };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Zip entries with method 0 (stored). Excel and Numbers accept it, and the XML stays readable. */
function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const local = new Uint8Array(30 + name.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 0, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, file.data.length, true);
    view.setUint32(22, file.data.length, true);
    view.setUint16(26, name.length, true);
    local.set(name, 30);
    locals.push(local, file.data);

    const entry = new Uint8Array(46 + name.length);
    const centralView = new DataView(entry.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, file.data.length, true);
    centralView.setUint32(24, file.data.length, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint32(42, offset, true);
    entry.set(name, 46);
    central.push(entry);
    offset += local.length + file.data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + end.length);
  let cursor = 0;
  for (const part of locals) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of central) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(end, cursor);
  return out;
}

/** The workbook bytes. Sheet XML is stored uncompressed, so a text search still sees the cells. */
export function purchaseWorkbookBytes(lines: readonly PriceLine[] = PRICE_LINES): Uint8Array {
  const { history, comparison } = buildSheets(lines);
  const sheets = workbookParts(history, comparison);
  const encoder = new TextEncoder();
  const files = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes()) },
    {
      name: '_rels/.rels',
      data: encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
          '</Relationships>',
      ),
    },
    {
      name: 'docProps/core.xml',
      data: encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
          `<dc:title>Precios de compra ${escapeXml(BUYER)}</dc:title><dc:creator>Arconte</dc:creator>` +
          '</cp:coreProperties>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets>' +
          '<sheet name="Base_Historial_Precios" sheetId="1" r:id="rId1"/>' +
          '<sheet name="Resumen_Comparativo" sheetId="2" r:id="rId2"/>' +
          '</sheets></workbook>',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
          '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
          '</Relationships>',
      ),
    },
    { name: 'xl/styles.xml', data: encoder.encode(STYLES) },
    ...sheets.map((sheet) => ({ name: sheet.name, data: encoder.encode(sheet.xml) })),
  ];
  return zipStore(files);
}

/** Downloads the whole base. The period on screen does not limit the file. */
export function downloadPurchaseWorkbook(): void {
  const bytes = purchaseWorkbookBytes(PRICE_LINES);
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const blob = new Blob([copy], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = WORKBOOK_FILENAME;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
