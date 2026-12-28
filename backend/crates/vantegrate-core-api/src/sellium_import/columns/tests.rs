use serde_json::{Value, json};

use super::*;

fn target(key: &str, kind: TargetKind) -> Target {
    Target {
        key: key.into(),
        label: match key {
            "Name" => "Nombre",
            "priceCents" => "Precio",
            _ => key,
        }
        .into(),
        kind,
        required: false,
        options: Vec::new(),
    }
}

fn value(kind: TargetKind, raw: &str, style: Decimals) -> Value {
    parse(&target("x", kind), raw, style, false).unwrap().value
}

#[test]
fn titles_are_recognised_in_any_order_and_each_field_once() {
    let targets = [
        target("Name", TargetKind::Text),
        target("sku", TargetKind::Text),
        target("priceCents", TargetKind::Money),
        target("longDescription", TargetKind::Text),
    ];
    let titles = |t: &[&str]| t.iter().map(ToString::to_string).collect::<Vec<_>>();
    let got = recognise(
        "Product",
        &titles(&[
            "CÓDIGO",
            "Descripción",
            "P.V.P.",
            "Precio de Venta",
            "",
            "Color",
        ]),
        &targets,
    );
    assert_eq!(
        got,
        [
            Some("sku".into()),
            Some("Name".into()),
            None,
            Some("priceCents".into()),
            None,
            None
        ]
    );
    // With a column of names, «Descripción» is the description.
    let got = recognise("Product", &titles(&["Descripcion", "Nombre"]), &targets);
    assert_eq!(got, [Some("longDescription".into()), Some("Name".into())]);
}

#[test]
fn argentine_and_english_numbers_are_told_apart_by_their_column() {
    let column = |values: &[&str]| {
        let values: Vec<Value> = values.iter().map(|v| json!(v)).collect();
        decimals_of(values.iter())
    };
    assert_eq!(column(&["1.500", "2.000"]), Decimals::Comma);
    assert_eq!(column(&["1.500", "12,5"]), Decimals::Comma);
    assert_eq!(column(&["1,500", "12.50"]), Decimals::Point);
    assert_eq!(column(&["1,234,567"]), Decimals::Point);
    for (raw, style, cents) in [
        ("$ 1.234,50", Decimals::Comma, 123_450),
        ("1.500", Decimals::Comma, 150_000),
        ("1,234.50", Decimals::Point, 123_450),
        ("US$ 10", Decimals::Comma, 1_000),
        ("12,500", Decimals::Comma, 1_250),
    ] {
        assert_eq!(value(TargetKind::Money, raw, style), json!(cents), "{raw}");
    }
    // A number cell carries the noise of a float; a text does not.
    let money = target("priceCents", TargetKind::Money);
    let noisy = |raw, stored| parse(&money, raw, Decimals::Point, stored).map(|p| p.value);
    assert_eq!(noisy("1234.5600000000002", true), Ok(json!(123_456)));
    assert!(noisy("1234.5600000000002", false).is_err());
    assert!(noisy("0.000000001", true).is_err());
    let price = target("priceCents", TargetKind::Money);
    for bad in ["abc", "1,234", "1.23.4", "-1"] {
        assert!(parse(&price, bad, Decimals::Comma, false).is_err(), "{bad}");
    }
    assert_eq!(
        parse(&price, "U$S 2", Decimals::Comma, false)
            .unwrap()
            .currency,
        Some("USD")
    );
    assert!(
        parse(
            &target("stock", TargetKind::Count),
            "1,5",
            Decimals::Comma,
            false
        )
        .is_err()
    );
}

#[test]
fn dates_booleans_and_options_are_read_as_written_here() {
    for raw in ["31/12/2026", "31-12-26", "2026-12-31"] {
        assert_eq!(
            value(TargetKind::Date, raw, Decimals::Comma),
            json!("2026-12-31")
        );
    }
    assert!(
        parse(
            &target("d", TargetKind::Date),
            "31/02/2026",
            Decimals::Comma,
            false
        )
        .is_err()
    );
    assert_eq!(
        value(TargetKind::Boolean, "Sí", Decimals::Comma),
        json!(true)
    );
    let options = |key: &str, values: &[(&str, &str)]| Target {
        options: values
            .iter()
            .map(|(v, l)| ((*v).to_string(), (*l).to_string()))
            .collect(),
        ..target(key, TargetKind::Picklist)
    };
    let vat = options("vatRate", &[("21 %", "21 %"), ("10.5 %", "10,5 %")]);
    for (raw, want) in [("21", "21 %"), ("10,5%", "10.5 %")] {
        assert_eq!(
            parse(&vat, raw, Decimals::Comma, false).unwrap().value,
            json!(want)
        );
    }
    let currency = options(
        "currency",
        &[
            ("ARS", "ARS — Peso argentino"),
            ("USD", "USD — Dólar"),
            ("EUR", "EUR — Euro"),
        ],
    );
    // A cell of symbols alone is not an empty one.
    for bad in ["-", "?", "¥"] {
        assert!(
            parse(&currency, bad, Decimals::Comma, false).is_err(),
            "{bad}"
        );
    }
    for (raw, want) in [
        ("pesos", "ARS"),
        ("$", "ARS"),
        ("u$s", "USD"),
        ("usd", "USD"),
        ("€", "EUR"),
    ] {
        assert_eq!(
            parse(&currency, raw, Decimals::Comma, false).unwrap().value,
            json!(want),
            "{raw}"
        );
    }
    let status = options("status", &[("activo", "Activo")]);
    assert_eq!(
        parse(&status, "ACTIVO", Decimals::Comma, false)
            .unwrap()
            .value,
        json!("activo")
    );
    assert!(
        parse(&status, "tal vez", Decimals::Comma, false)
            .unwrap_err()
            .contains("Activo")
    );
}

#[test]
fn a_whole_number_is_not_explained_with_a_decimal_example() {
    for (kind, decimal) in [(TargetKind::Count, false), (TargetKind::Number, true)] {
        let said = parse(&target("stock", kind), "varios", Decimals::Comma, false).unwrap_err();
        assert!(said.contains("como 12"), "{said}");
        assert_eq!(said.contains("3,5"), decimal, "{said}");
    }
}

/// R7: what the model is told names the format in words; the screen keeps its example.
#[test]
fn a_reason_for_the_model_holds_no_example_value() {
    let kinds = [
        TargetKind::Money,
        TargetKind::Count,
        TargetKind::Number,
        TargetKind::Date,
        TargetKind::Boolean,
    ];
    let mut said: Vec<String> = kinds
        .into_iter()
        .map(|kind| parse(&target("x", kind), "varios", Decimals::Comma, false).unwrap_err())
        .collect();
    said.push(
        parse(
            &target("x", TargetKind::Money),
            "1,234",
            Decimals::Comma,
            false,
        )
        .unwrap_err(),
    );
    said.push(spanish("Name: must be an http(s) URL"));
    said.push(EMAIL_REASON.to_string());
    for reason in said {
        let words = in_words(&reason);
        for example in ["como ", "1.234", "31/12", "12", "3,5", "nombre@", "http://"] {
            assert!(!words.contains(example), "{reason} -> {words}");
        }
        assert!(!words.is_empty());
    }
    // The screen's own texts stay.
    let money = parse(&target("x", TargetKind::Money), "x", Decimals::Comma, false);
    assert!(money.unwrap_err().contains("como 1.234,50"));
}

#[test]
fn every_character_that_shows_as_nothing_is_stripped_and_a_line_break_is_not() {
    let hidden = "\u{e0041}\u{e007f}\u{fe00}\u{fe0f}\u{e0100}\u{e01ef}\u{ad}\u{34f}\u{61c}\
                  \u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}\u{180f}\u{3164}\u{ffa0}\u{7}\u{1b}\u{9f}";
    for c in hidden.chars() {
        assert_eq!(
            super::visible(&format!("a{c}b")),
            "ab",
            "{:x}",
            u32::from(c)
        );
    }
    assert_eq!(super::visible("Precio\nde lista\tñ"), "Precio\nde lista\tñ");
}

#[test]
fn the_titles_of_a_list_of_categories_are_recognised() {
    let targets = [
        target("Name", TargetKind::Text),
        target("description", TargetKind::Text),
        target("displayOrder", TargetKind::Number),
    ];
    let titles = |t: &[&str]| t.iter().map(ToString::to_string).collect::<Vec<_>>();
    let got = recognise(
        "Category",
        &titles(&["Rubro", "Detalle", "Orden"]),
        &targets,
    );
    let all = [
        Some("Name".into()),
        Some("description".into()),
        Some("displayOrder".into()),
    ];
    assert_eq!(got, all);
    // «Nombre» is the name before a column of another name is; no code, no price.
    let got = recognise(
        "Category",
        &titles(&["Categoría", "Nombre", "SKU", "Precio"]),
        &targets,
    );
    assert_eq!(got, [None, Some("Name".into()), None, None]);
}
