//! Export: file content per format (header + exact rows) and the move to `exported`.

use super::*;

const HEADER: [&str; 26] = [
    "Tipo de documento",
    "Letra",
    "Punto de venta",
    "Número",
    "Fecha de emisión",
    "Vencimiento",
    "CUIT proveedor",
    "Proveedor",
    "Condición de venta",
    "Moneda",
    "Renglón",
    "Código",
    "Descripción",
    "Cantidad",
    "Unidad",
    "Precio unitario",
    "IVA %",
    "Importe del renglón",
    "Neto gravado",
    "No gravado / exento",
    "IVA",
    "Percepciones y otros tributos",
    "Total",
    "CAE",
    "Vencimiento CAE",
    "Referencia Arconte",
];

/// An approved document with two lines; returns `(id, code, number)`.
async fn approved_with_lines() -> (Uuid, String, String) {
    let seed = Seed::new("approved").supplier("Perez e Hijos S.A.");
    let number = seed.number.clone();
    let (id, code) = insert_doc(ACME, &seed).await;
    insert_line(
        id,
        1,
        Some("P-1"),
        "Tornillo, 3mm",
        "10",
        Some("u"),
        "100.5",
        "1005",
    )
    .await;
    insert_line(id, 2, None, "Tuerca", "2.5", None, "10", "25").await;
    (id, code, number)
}

async fn export(t: &str, format: &str, id: Uuid) -> Raw {
    post(
        ACME,
        &format!("{API}/documents/export"),
        t,
        Some(json!({"format": format, "ids": [id]})),
    )
    .await
}

/// The two rows of the document, cell by cell, in the order of `HEADER`.
fn rows(
    code: &str,
    number: &str,
    day: &dyn Fn(&str) -> String,
    dec: &dyn Fn(&str) -> String,
    desc1: &str,
) -> [Vec<String>; 2] {
    let head = |line: [String; 8]| -> Vec<String> {
        let mut r = vec![
            "Factura".into(),
            "A".into(),
            "0004".into(),
            number.to_string(),
            day("2026-06-18"),
            day("2026-07-18"),
            "30712345678".into(),
            "Perez e Hijos S.A.".into(),
            "Contado".into(),
            "ARS".into(),
        ];
        r.extend(line);
        r.extend([
            dec("1000.00"),
            dec("0.00"),
            dec("210.00"),
            dec("0.50"),
            dec("1210.50"),
        ]);
        r.extend([
            "70123456789012".to_string(),
            day("2026-06-28"),
            code.to_string(),
        ]);
        r
    };
    let s = |v: &str| v.to_string();
    [
        head([
            s("1"),
            s("P-1"),
            desc1.to_string(),
            dec("10.0000"),
            s("u"),
            dec("100.5000"),
            dec("21.00"),
            dec("1005.00"),
        ]),
        head([
            s("2"),
            s(""),
            s("Tuerca"),
            dec("2.5000"),
            s(""),
            dec("10.0000"),
            dec("21.00"),
            dec("25.00"),
        ]),
    ]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn csv_has_a_bom_commas_point_decimals_and_iso_dates() {
    let t = admin(ACME).await;
    let (id, code, number) = approved_with_lines().await;
    let res = export(&t, "csv", id).await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(res.header("content-type"), "text/csv; charset=utf-8");
    let disposition = res.header("content-disposition");
    assert!(
        disposition.starts_with("attachment; filename=\"arconte-export-")
            && disposition.ends_with(".csv\"")
    );
    assert_eq!(&res.bytes[..3], [0xEF, 0xBB, 0xBF]);
    let body = res.text();
    let ident = |s: &str| s.to_string();
    let [r1, r2] = rows(&code, &number, &ident, &ident, "\"Tornillo, 3mm\"");
    // Only the description of the first line needs quotes; its cell is already quoted above.
    let expected = format!(
        "\u{feff}{}\r\n{}\r\n{}\r\n",
        HEADER.join(","),
        r1.join(","),
        r2.join(",")
    );
    assert_eq!(body, expected);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn semicolon_csv_has_decimal_commas_and_local_dates() {
    let t = admin(ACME).await;
    let (id, code, number) = approved_with_lines().await;
    let res = export(&t, "csv-semicolon", id).await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(res.header("content-type"), "text/csv; charset=utf-8");
    let local = |d: &str| format!("{}/{}/{}", &d[8..], &d[5..7], &d[..4]);
    let comma = |n: &str| n.replace('.', ",");
    let [r1, r2] = rows(&code, &number, &local, &comma, "Tornillo, 3mm");
    let expected = format!(
        "\u{feff}{}\r\n{}\r\n{}\r\n",
        HEADER.join(";"),
        r1.join(";"),
        r2.join(";")
    );
    assert_eq!(res.text(), expected);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn tsv_has_tabs_no_bom_and_no_quoting() {
    let t = admin(ACME).await;
    let (id, code, number) = approved_with_lines().await;
    let res = export(&t, "tsv", id).await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(
        res.header("content-type"),
        "text/tab-separated-values; charset=utf-8"
    );
    assert!(res.header("content-disposition").ends_with(".tsv\""));
    let ident = |s: &str| s.to_string();
    let [r1, r2] = rows(&code, &number, &ident, &ident, "Tornillo, 3mm");
    let expected = format!(
        "{}\r\n{}\r\n{}\r\n",
        HEADER.join("\t"),
        r1.join("\t"),
        r2.join("\t")
    );
    assert_eq!(res.text(), expected);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn xlsx_is_a_workbook_and_exporting_moves_documents_to_exported() {
    let t = admin(ACME).await;
    let (id, _, _) = approved_with_lines().await;
    assert_eq!(status_of(id).await, "approved");
    let res = export(&t, "xlsx", id).await;
    assert_eq!(res.status, 200);
    assert_eq!(
        res.header("content-type"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    assert!(res.header("content-disposition").ends_with(".xlsx\""));
    assert_eq!(&res.bytes[..2], b"PK");
    assert_eq!(status_of(id).await, "exported");
    let doc = get(ACME, &doc_path(id), &t).await.ok(200);
    assert_eq!(doc["status"], "exported");
    assert!(doc["exportedAt"].as_str().unwrap().ends_with('Z'));

    // An exported document can be exported again (another format) and stays exported.
    assert_eq!(export(&t, "tsv", id).await.status, 200);
    assert_eq!(status_of(id).await, "exported");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_approved_or_exported_documents_leave_and_formats_are_checked() {
    let t = admin(ACME).await;
    for status in ["processing", "review", "validated", "error"] {
        let (id, _) = insert_doc(ACME, &Seed::new(status)).await;
        export(&t, "csv", id).await.problem(
            409,
            "ARCONTE_NOTHING_TO_EXPORT",
            Some("No hay documentos aprobados para exportar."),
        );
        assert_eq!(status_of(id).await, status);
    }
    let (id, _) = insert_doc(ACME, &Seed::new("approved")).await;
    let bad = post(
        ACME,
        &format!("{API}/documents/export"),
        &t,
        Some(json!({"format": "pdf", "ids": ["x"]})),
    )
    .await;
    let body = bad.problem(400, "VALIDATION_ERROR", None);
    let details: Vec<(&str, &str)> = body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (
                e["pointer"].as_str().unwrap(),
                e["detail"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        details,
        [
            ("/ids/0", "Debe ser un identificador válido."),
            ("/format", "Formato de exportación desconocido: pdf.")
        ]
    );
    assert_eq!(
        status_of(id).await,
        "approved",
        "a refused export changes nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_document_without_lines_is_one_row_and_a_blank_format_uses_the_default() {
    let t = admin(ACME).await;
    let settings = format!("{API}/settings");
    raw(
        Method::PUT,
        ACME,
        &settings,
        Some(&t),
        Some(json!({"defaultExportFormat": "tsv"})),
    )
    .await
    .ok(200);
    let (id, code) = insert_doc(ACME, &Seed::new("approved").supplier("Sin Lineas")).await;
    let res = post(
        ACME,
        &format!("{API}/documents/export"),
        &t,
        Some(json!({"ids": [id]})),
    )
    .await;
    // Restore the default before asserting, so a failure does not leak the setting.
    raw(
        Method::PUT,
        ACME,
        &settings,
        Some(&t),
        Some(json!({"defaultExportFormat": "xlsx"})),
    )
    .await
    .ok(200);
    assert_eq!(res.status, 200, "{}", res.text());
    assert!(res.header("content-disposition").ends_with(".tsv\""));
    let text = res.text();
    let lines: Vec<&str> = text.split("\r\n").collect();
    assert_eq!(lines.len(), 3, "header, one row, trailing break");
    let cells: Vec<&str> = lines[1].split('\t').collect();
    assert_eq!(cells.len(), 26);
    assert_eq!(cells[7], "Sin Lineas");
    assert_eq!(
        &cells[10..18],
        ["", "", "", "", "", "", "", ""],
        "no line columns"
    );
    assert_eq!(cells[25], code);
}

/// An approved document without lines whose supplier is `name` and whose total is `total`.
async fn approved_with(name: &str, total: &str) -> Uuid {
    let (id, _) = insert_doc(ACME, &Seed::new("approved").supplier(name)).await;
    sqlx::query("UPDATE arconte_documents SET total_amount = $2::text::numeric WHERE id = $1")
        .bind(id)
        .bind(total)
        .execute(&sql().await)
        .await
        .unwrap();
    id
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn text_cells_that_look_like_formulas_are_neutralized_in_delimited_exports() {
    let t = admin(ACME).await;
    let formula = "=HYPERLINK(\"x\")";
    let cases = [
        ("csv", "\"'=HYPERLINK(\"\"x\"\")\"", ","),
        ("csv-semicolon", "\"'=HYPERLINK(\"\"x\"\")\"", ";"),
        ("tsv", "'=HYPERLINK(\"x\")", "\t"),
    ];
    for (format, cell, sep) in cases {
        let id = approved_with(formula, "1210.50").await;
        let res = export(&t, format, id).await;
        assert_eq!(res.status, 200, "{}", res.text());
        let body = res.text();
        assert!(
            body.contains(&format!("{sep}{cell}{sep}")),
            "{format}: {body}"
        );
        assert!(!body.contains(&format!("{sep}{formula}{sep}")), "{format}");
        assert!(
            !body.contains(&format!("{sep}\"{formula}\"{sep}")),
            "{format}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_negative_credit_note_total_is_not_prefixed() {
    let t = admin(ACME).await;
    for (format, sep, total) in [
        ("csv", ",", "-123.45"),
        ("csv-semicolon", ";", "-123,45"),
        ("tsv", "\t", "-123.45"),
    ] {
        let id = approved_with("Nota de credito SA", "-123.45").await;
        let body = export(&t, format, id).await.text();
        assert!(
            body.contains(&format!("{sep}{total}{sep}")),
            "{format}: {body}"
        );
        assert!(!body.contains(&format!("'{total}")), "{format}: {body}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn xlsx_still_exports_a_formula_looking_supplier_as_a_string() {
    // `write_string` never makes a formula; the workbook is built and the document leaves.
    let t = admin(ACME).await;
    let id = approved_with("=HYPERLINK(\"x\")", "-123.45").await;
    let res = export(&t, "xlsx", id).await;
    assert_eq!(res.status, 200, "{}", String::from_utf8_lossy(&res.bytes));
    assert_eq!(&res.bytes[..2], b"PK");
    assert_eq!(status_of(id).await, "exported");
}

/// `count` approved documents of acme with one line each, inserted in bulk; returns their ids.
/// Every supplier starts with `mark`, which `drop_marked` removes.
async fn approved_in_bulk(mark: &str, count: usize) -> Vec<Uuid> {
    let ids: Vec<Uuid> = (0..count).map(|_| Uuid::now_v7()).collect();
    let db = sql().await;
    sqlx::query(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, supplier_name, \
           document_number, validation, alert_count, human_touched, document_type, \
           issue_date, currency, total_amount) \
         SELECT x.id, t.id, 'approved', 'upload', $2, x.n::text, '[]'::jsonb, 0, false, \
           'Factura', DATE '2026-06-18', 'ARS', 10 \
         FROM tenants t, unnest($1::uuid[]) WITH ORDINALITY AS x(id, n) WHERE t.slug = 'acme'",
    )
    .bind(&ids)
    .bind(mark)
    .execute(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO arconte_document_lines (id, tenant_id, document_id, line_number, \
           description, quantity, unit_price, vat_rate, amount) \
         SELECT gen_random_uuid(), tenant_id, id, 1, 'Renglón ' || document_number, 1, 10, 21, 10 \
         FROM arconte_documents WHERE id = ANY($1)",
    )
    .bind(&ids)
    .execute(&db)
    .await
    .unwrap();
    ids
}

async fn drop_marked(mark: &str) {
    let db = sql().await;
    for statement in [
        "DELETE FROM arconte_document_lines WHERE document_id IN \
           (SELECT id FROM arconte_documents WHERE supplier_name = $1)",
        "DELETE FROM arconte_documents WHERE supplier_name = $1",
    ] {
        sqlx::query(statement)
            .bind(mark)
            .execute(&db)
            .await
            .unwrap();
    }
}

/// S1: more than five hundred approved documents all go in one file, the same ones are marked
/// `exported`, and the answer says how many.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_approved_document_is_in_the_file_past_five_hundred() {
    let t = admin(ACME).await;
    let mark = token("Lote ");
    let ids = approved_in_bulk(&mark, 620).await;
    let approved: Vec<String> = sqlx::query_scalar(
        "SELECT code FROM arconte_documents d JOIN tenants t ON t.id = d.tenant_id \
         WHERE t.slug = 'acme' AND d.status = 'approved' AND d.deleted_at IS NULL ORDER BY code",
    )
    .fetch_all(&sql().await)
    .await
    .unwrap();

    let res = post(
        ACME,
        &format!("{API}/documents/export"),
        &t,
        Some(json!({"format": "tsv"})),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.text());
    let text = res.text();
    let in_file: std::collections::BTreeSet<&str> = text
        .split("\r\n")
        .skip(1)
        .filter(|l| !l.is_empty())
        .map(|l| l.split('\t').nth(25).unwrap())
        .collect();
    let marked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM arconte_documents WHERE id = ANY($1) AND status = 'exported'",
    )
    .bind(&ids)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(in_file.len(), approved.len(), "documents in the file");
    assert!(approved.iter().all(|c| in_file.contains(c.as_str())));
    assert_eq!(marked, 620);
    assert_eq!(
        res.header("x-arconte-exported-count"),
        approved.len().to_string()
    );
    drop_marked(&mark).await;
}
