//! What a file says is saved as it says it, or the person is told: numbers that do not fit,
//! numbers that read two ways, files of other kinds, currencies and `.xls`.

use std::io::Read;

use serde_json::{Value, json};

use crate::export::lines;
use crate::import::{IMPORTS, load_csv, review, upload};
use crate::{HOST, admin, create, get, setup_user, tag};

fn actions(reviewed: &Value) -> Vec<&str> {
    reviewed["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["action"].as_str().unwrap())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_number_that_does_not_fit_or_loses_digits_is_a_problem_of_its_row() {
    let token = admin().await;
    let t = tag();
    let csv = format!(
        "sku;nombre;precio;stock;stock mínimo\n\
         {t}-1;a;99999999999999999999;;\n\
         {t}-2;b;0,000000001;;\n\
         {t}-3;c;1;99999999999999999999;\n\
         {t}-4;d;1;3000000000;\n\
         {t}-5;e;1;;2147483648\n\
         {t}-6;f;9999999999999,99;2147483647;\n"
    );
    let id = load_csv(&token, "Product", &csv).await;
    let reviewed = review(&token, &id).await;
    assert_eq!(
        actions(&reviewed),
        ["problem", "problem", "problem", "problem", "problem", "new"],
        "{reviewed}"
    );
    assert_eq!(reviewed["rows"][1]["problems"][0]["value"], "0,000000001");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_number_that_reads_two_ways_is_marked_with_what_would_be_saved() {
    let token = admin().await;
    let t = tag();
    for (values, odd, saved) in [
        (["12.50", "3.75", "1.500"], "1.500", "1,50"),
        (["12,50", "3,75", "1,500"], "1,500", "1,50"),
    ] {
        let mut csv = String::from("sku;nombre;precio\n");
        for (i, v) in values.iter().enumerate() {
            csv.push_str(&format!("{t}-{saved}{i}{odd};n;{v}\n"));
        }
        let id = load_csv(&token, "Product", &csv).await;
        let reviewed = review(&token, &id).await;
        assert_eq!(actions(&reviewed), ["new", "new", "new"], "{reviewed}");
        assert_eq!(reviewed["summary"]["warnings"], 1, "{reviewed}");
        assert!(reviewed["rows"][0].get("warnings").is_none(), "{reviewed}");
        let warning = &reviewed["rows"][2]["warnings"][0];
        assert_eq!(warning["value"], odd);
        assert!(
            warning["message"].as_str().unwrap().contains(saved),
            "{warning}"
        );
        let res = get(&format!("{IMPORTS}/{id}/review?filter=warnings"), &token).await;
        assert_eq!(res.body["totalRows"], 1, "{}", res.body);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn other_kinds_of_file_are_refused_saying_which_are_taken() {
    let token = admin().await;
    for (name, bytes) in [
        ("a.pdf", &b"%PDF-1.7\nsku;nombre\n1;a\n"[..]),
        ("a.csv", b"%PDF-1.7\nsku;nombre\n1;a\n"),
        ("a.json", b"[{\"sku\": 1}]"),
        ("a.csv", b"{\"sku\": 1, \"nombre\": \"a\"}"),
        ("a.csv", b"<html><table></table></html>"),
        ("a.docx", b"sku;nombre\n1;a\n"),
        ("archivo", b"sku;nombre\n1;a\n"),
    ] {
        let res = upload(&token, "Product", name, bytes).await;
        assert_eq!(
            (res.status, res.body["code"].as_str()),
            (422, Some("FILE_UNSUPPORTED")),
            "{name}: {}",
            res.body
        );
        let detail = res.body["detail"].as_str().unwrap();
        assert!(
            detail.contains(".xlsx") && detail.contains(".csv"),
            "{detail}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_currency_the_person_cannot_read_is_never_shown() {
    let token = admin().await;
    let t = tag();
    let grants = [
        "tool.sellium-export:execute",
        "products:read",
        "products:create",
        "products.Name:edit",
        "products.priceCents:read",
    ];
    let user = setup_user::user_with(HOST, &token, &grants).await;
    create(
        &user.token,
        "Product",
        json!({ "Name": format!("{t} mio") }),
    )
    .await;
    create(
        &token,
        "Product",
        json!({ "Name": format!("{t} dolar"), "priceCents": 100, "currency": "USD" }),
    )
    .await;
    let path = |format: &str| {
        format!(
            "/api/v1/objects/Product/records/export?format={format}&q={t}+dolar&columns=Name,priceCents"
        )
    };
    let all = [
        "tool.sellium-export:execute",
        "products:read",
        "products:view_all",
        "products.priceCents:read",
    ];
    let reader = setup_user::user_with(HOST, &token, &all).await;
    let csv = get(&path("csv"), &reader.token).await;
    assert_eq!(
        lines(&csv),
        ["Nombre;Precio".to_string(), format!("{t} dolar;1,00")]
    );
    let xlsx = get(&path("xlsx"), &reader.token).await;
    let mut book = zip::ZipArchive::new(std::io::Cursor::new(xlsx.bytes)).unwrap();
    let mut styles = String::new();
    book.by_name("xl/styles.xml")
        .unwrap()
        .read_to_string(&mut styles)
        .unwrap();
    assert!(!styles.contains('$'), "{styles}");
}

/// A workbook of Excel 97-2003 written by an independent library (`easyexcel-xls`).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn an_xls_with_accents_is_read() {
    let token = admin().await;
    let res = upload(
        &token,
        "Product",
        "precios.xls",
        include_bytes!("fixtures/precios.xls"),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(res.body["sheets"][0]["name"], "Lista de precios");
    assert_eq!(res.body["columns"][4]["samples"][0], "2025-12-31");
    let id = res.body["id"].as_str().unwrap();
    let reviewed = review(&token, id).await;
    assert_eq!(
        reviewed["rows"][0]["values"]["Name"],
        "Cañería de 1/2\" — presión"
    );
    assert_eq!(reviewed["rows"][1]["values"]["sku"], "AÑ-002");
    assert_eq!(reviewed["rows"][1]["values"]["priceCents"], "99.99");
}
