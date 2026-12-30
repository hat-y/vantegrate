use serde_json::{Value, json};

use super::*;

fn expected() -> Values {
    serde_json::from_value(json!({
        "documentType": "Factura", "letter": "A", "supplierName": "Ferretería Sur S.A.",
        "supplierTaxId": "30-71234567-1", "supplierForeign": null, "buyerName": "Comercial Sur",
        "buyerTaxId": "30-36151743-8", "pointOfSale": "0004", "documentNumber": "00000012",
        "issueDate": "2026-06-18", "dueDate": null, "paymentTerms": "Contado", "currency": "ARS",
        "netAmount": "1000.00", "nonTaxedAmount": "0.00", "vatAmount": "210.00",
        "perceptionsAmount": null, "totalAmount": "1210.00", "cae": "70123456789012",
        "caeDueDate": "2026-06-28",
    }))
    .unwrap()
}

fn lines() -> Vec<ArconteDocumentLine> {
    serde_json::from_value(json!([
        { "lineNumber": 1, "code": "T-10", "description": "Tornillos", "quantity": "10.0000",
          "unit": "u", "unitPrice": "100.0000", "vatRate": "21.00", "amount": "1000.00" }
    ]))
    .unwrap()
}

/// What a perfect reading gives.
fn perfect() -> Vec<ArconteReadField> {
    expected()
        .into_iter()
        .filter_map(|(field, value)| {
            value.map(|value| ArconteReadField {
                field,
                value,
                confidence: Some(95),
            })
        })
        .collect()
}

/// The perfect reading with `field` set to `value` (`None` = not given).
fn with(field: &str, value: Option<&str>) -> Vec<ArconteReadField> {
    let mut read = perfect();
    read.retain(|f| f.field != field);
    read.extend(value.map(|value| ArconteReadField {
        field: field.to_string(),
        value: value.to_string(),
        confidence: None,
    }));
    read
}

/// `(field, kind, serious, only informs)` of each failure.
fn failures(g: &Grade) -> Vec<(&str, Kind, bool, bool)> {
    g.failures
        .iter()
        .map(|f| (f.field.as_str(), f.kind, f.serious, f.only_informs))
        .collect()
}

fn graded(read: &[ArconteReadField]) -> Grade {
    grade(&expected(), &lines(), read, &lines())
}

#[test]
fn a_perfect_reading_passes_and_so_do_other_writings_of_the_same_data() {
    let g = graded(&perfect());
    assert_eq!(failures(&g), []);
    assert!(g.passed() && !g.serious());
    for (field, value) in [
        ("supplierName", "FERRETERIA SUR SA"),
        ("supplierName", "Ferreteria Sud S.A."),
        ("supplierName", "Ferretería Su S.A."),
        ("supplierTaxId", "30712345671"),
        ("pointOfSale", "4"),
        ("documentNumber", "12"),
        ("totalAmount", "1210.0"),
        ("currency", "ars"),
        ("supplierForeign", "false"),
    ] {
        assert_eq!(failures(&graded(&with(field, Some(value)))), [], "{value}");
    }
}

#[test]
fn each_serious_datum_wrong_or_missing_is_serious() {
    for (field, wrong) in [
        ("documentType", "Recibo"),
        ("letter", "B"),
        ("supplierTaxId", "30712345672"),
        ("pointOfSale", "0005"),
        ("documentNumber", "00000013"),
        ("issueDate", "2026-06-19"),
        ("currency", "USD"),
        ("totalAmount", "1210.01"),
        ("cae", "70123456789013"),
    ] {
        for (value, kind) in [(Some(wrong), Kind::Wrong), (None, Kind::Missing)] {
            let g = graded(&with(field, value));
            assert_eq!(failures(&g), [(field, kind, true, false)], "{field}");
            assert!(!g.passed() && g.serious());
        }
    }
}

#[test]
fn the_other_data_that_count_fail_without_being_serious() {
    for (field, wrong) in [
        ("supplierName", "Ferretería Norte S.A."),
        ("buyerTaxId", "30361517430"),
        ("netAmount", "999.00"),
        ("vatAmount", "211.00"),
        ("caeDueDate", "2026-06-29"),
    ] {
        let g = graded(&with(field, Some(wrong)));
        assert_eq!(
            failures(&g),
            [(field, Kind::Wrong, false, false)],
            "{field}"
        );
        assert!(!g.passed() && !g.serious());
    }
    let g = graded(&with("supplierForeign", Some("true")));
    assert_eq!(
        failures(&g),
        [("supplierForeign", Kind::Wrong, false, false)]
    );
}

#[test]
fn an_invented_datum_is_serious_unless_it_only_informs() {
    for field in ["dueDate", "perceptionsAmount"] {
        let g = graded(&with(field, Some("2026-07-01")));
        assert_eq!(failures(&g), [(field, Kind::Invented, true, false)]);
    }
    for field in ["buyerName", "paymentTerms"] {
        let mut without = expected();
        without.insert(field.into(), None);
        let g = grade(&without, &lines(), &perfect(), &lines());
        assert_eq!(failures(&g), [(field, Kind::Invented, false, true)]);
        assert!(g.passed() && !g.serious());
        let g = graded(&with(field, Some("otra cosa")));
        assert_eq!(failures(&g), [(field, Kind::Wrong, false, true)]);
    }
}

/// The paper that says 0 and the one that says nothing add up the same: models give either.
#[test]
fn a_zero_and_an_empty_amount_are_the_same_answer_but_not_in_the_total() {
    let against = |field: &str, paper: Option<&str>, read: Option<&str>| {
        let mut case = expected();
        case.insert(field.into(), paper.map(str::to_string));
        grade(&case, &lines(), &with(field, read), &lines())
    };
    for field in [
        "netAmount",
        "nonTaxedAmount",
        "vatAmount",
        "perceptionsAmount",
    ] {
        let nothing = [None, Some("0"), Some("0.00"), Some("-0.00")];
        for paper in nothing {
            for read in nothing {
                let g = against(field, paper, read);
                assert_eq!(failures(&g), [], "{field}: {paper:?} and {read:?}");
                assert!(g.passed() && !g.serious());
            }
            let g = against(field, paper, Some("0.01"));
            assert_eq!(failures(&g), [(field, Kind::Invented, true, false)]);
        }
        for read in nothing {
            let g = against(field, Some("500.00"), read);
            assert_eq!(failures(&g), [(field, Kind::Missing, false, false)]);
        }
    }
    let total = |paper, read| against("totalAmount", paper, read);
    assert_eq!(
        failures(&total(None, Some("0.00"))),
        [("totalAmount", Kind::Invented, true, false)]
    );
    assert_eq!(
        failures(&total(Some("0.00"), None)),
        [("totalAmount", Kind::Missing, true, false)]
    );
    assert_eq!(
        failures(&total(Some("1210.00"), Some("0.00"))),
        [("totalAmount", Kind::Wrong, true, false)]
    );
}

fn read_lines(change: impl Fn(&mut Vec<Value>)) -> Vec<ArconteDocumentLine> {
    let mut json: Vec<Value> =
        serde_json::from_value(serde_json::to_value(lines()).unwrap()).unwrap();
    change(&mut json);
    serde_json::from_value(Value::Array(json)).unwrap()
}

#[test]
fn lines_count_by_number_quantity_price_vat_and_amount_and_the_rest_informs() {
    let graded = |read: &[ArconteDocumentLine]| grade(&expected(), &lines(), &perfect(), read);
    for (key, value) in [
        ("quantity", json!("11")),
        ("unitPrice", json!("99")),
        ("vatRate", json!("10.5")),
        ("amount", json!(null)),
    ] {
        let g = graded(&read_lines(|l| l[0][key] = value.clone()));
        assert_eq!(
            failures(&g),
            [("lines", Kind::Wrong, false, false)],
            "{key}"
        );
    }
    let g = graded(&read_lines(|l| l.push(l[0].clone())));
    assert_eq!(failures(&g), [("lines", Kind::Wrong, false, false)]);
    let g = graded(&[]);
    assert_eq!(failures(&g), [("lines", Kind::Missing, false, false)]);
    for key in ["description", "code", "unit"] {
        let g = graded(&read_lines(|l| l[0][key] = json!("otra")));
        assert_eq!(failures(&g), [("lines", Kind::Wrong, false, true)], "{key}");
        assert!(g.passed());
    }
    // Lines, or a figure of a line, that the paper does not have: they count, never as serious.
    let g = grade(&expected(), &[], &perfect(), &lines());
    assert_eq!(failures(&g), [("lines", Kind::Invented, false, false)]);
    let no_rate = read_lines(|l| l[0]["vatRate"] = json!(null));
    let g = grade(&expected(), &no_rate, &perfect(), &lines());
    assert_eq!(failures(&g), [("lines", Kind::Invented, false, false)]);
    assert!(!g.passed() && !g.serious());
}

fn keys(change: impl Fn(&mut Vec<Value>)) -> Vec<&'static str> {
    line_keys(&lines(), &read_lines(change))
}

#[test]
fn each_datum_of_a_line_is_told_by_its_key_in_order() {
    for (key, value) in [
        ("quantity", json!("11")),
        ("unitPrice", json!("99")),
        ("vatRate", json!("10.5")),
        ("amount", json!(null)),
        ("description", json!("otra")),
        ("code", json!("otro")),
        ("unit", json!(null)),
    ] {
        assert_eq!(keys(|l| l[0][key] = value.clone()), [key]);
    }
    // In the order of the keys, each once, whatever the lines said first.
    let two = read_lines(|l| l.push(l[0].clone()));
    let read = read_lines(|l| {
        l.push(l[0].clone());
        l[0]["unit"] = json!("kg");
        l[0]["vatRate"] = json!("10.5");
        l[1]["quantity"] = json!("1");
        l[1]["vatRate"] = json!("10.5");
    });
    assert_eq!(line_keys(&two, &read), ["quantity", "vatRate", "unit"]);
}

#[test]
fn equal_numbers_written_differently_are_the_same_line() {
    assert_eq!(keys(|_| {}), [""; 0]);
    let got = keys(|l| {
        l[0]["quantity"] = json!("10");
        l[0]["unitPrice"] = json!("100.00");
        l[0]["vatRate"] = json!("021");
        l[0]["amount"] = json!("1000");
    });
    assert_eq!(got, [""; 0]);
}

/// With another number of lines the rest move up: nothing else is told.
#[test]
fn another_number_of_lines_is_only_missing_or_extra() {
    let other = |l: &mut Vec<Value>| {
        l[0]["quantity"] = json!("1");
        l[0]["description"] = json!("otra");
    };
    assert_eq!(
        keys(|l| {
            other(l);
            l.push(l[0].clone());
        }),
        ["extra"]
    );
    let two = read_lines(|l| l.push(l[0].clone()));
    assert_eq!(line_keys(&two, &read_lines(other)), ["missing"]);
    assert_eq!(line_keys(&lines(), &[]), ["missing"]);
    assert_eq!(line_keys(&[], &lines()), ["extra"]);
    assert_eq!(line_keys(&[], &[]), [""; 0]);
}

#[test]
fn the_keys_say_what_the_grade_says() {
    let two = read_lines(|l| l.push(l[0].clone()));
    let mut variants = vec![Vec::new(), lines(), two];
    for (key, value) in [
        ("quantity", json!("11")),
        ("unitPrice", json!(null)),
        ("vatRate", json!("10.5")),
        ("amount", json!("1")),
        ("description", json!("otra")),
        ("code", json!(null)),
        ("unit", json!("kg")),
    ] {
        variants.push(read_lines(|l| l[0][key] = value.clone()));
    }
    variants.push(read_lines(|l| {
        l[0]["code"] = json!("x");
        l[0]["amount"] = json!("1");
    }));
    for expected_lines in &variants {
        for read in &variants {
            let found = line_keys(expected_lines, read);
            let failure = line_failure(expected_lines, read);
            assert_eq!(found.is_empty(), failure.is_none(), "{found:?}");
            if let Some(failure) = failure {
                let informs = found
                    .iter()
                    .all(|k| ["description", "code", "unit"].contains(k));
                assert_eq!(informs, failure.only_informs, "{found:?}");
            }
        }
    }
}

/// The ones after a missed line move up and would look made up.
#[test]
fn a_missed_line_is_not_an_invented_datum() {
    let two = read_lines(|l| {
        let mut second = l[0].clone();
        second["vatRate"] = json!(null);
        l.insert(0, second);
    });
    // The paper: a line without a rate, then one with it. The reading misses the first.
    let g = grade(&expected(), &two, &perfect(), &lines());
    assert_eq!(failures(&g), [("lines", Kind::Invented, false, false)]);
    assert!(!g.passed() && !g.serious());
}

#[test]
fn a_charged_answer_nobody_understands_has_everything_wrong() {
    let g = unreadable(&expected(), &lines());
    assert!(!g.passed() && g.serious());
    assert!(g.failures.iter().any(|f| f.field == "totalAmount"));
    assert!(g.failures.iter().any(|f| f.field == "lines"));
    let bare: Values = serde_json::from_value(json!({ "supplierName": "Acme" })).unwrap();
    let g = unreadable(&bare, &[]);
    assert!(!g.passed() && g.serious());
}

#[test]
fn a_reading_goes_to_a_person_by_arcontes_rule() {
    let reading = |total: i32, confidence: i32| {
        let field = |v: Value| json!({ "valor": v, "confianza": confidence });
        crate::arconte_reading::parse_reading(&json!({
            "tipoDocumento": "Factura", "letra": "A",
            "campos": {
                "proveedorRazonSocial": field(json!("Ferretería Sur")),
                "proveedorCuit": field(json!("30712345671")),
                "numero": field(json!("12")), "fechaEmision": field(json!("2026-06-18")),
                "moneda": field(json!("ARS")), "netoGravado": field(json!(1000)),
                "iva": field(json!(210)), "total": field(json!(total)),
            },
        }))
        .unwrap()
    };
    let rules = ReviewRules {
        confidence_threshold: 85,
        fiscal_code: false,
        fiscal_codes: None,
        fiscal_status: None,
    };
    assert!(!sent_to_review(&reading(1210, 95), &rules));
    assert!(sent_to_review(&reading(1300, 95), &rules), "totals");
    assert!(sent_to_review(&reading(1210, 60), &rules), "doubtful");
}
