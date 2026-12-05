//! List route filters (T10c, ADR-0001 D31): every operator of every field kind, the per-kind
//! operator matrix and value errors, the `filterLogic` tree, search `q` (escaping), `fields`
//! projection and hostile input (never a 5xx, never a SQL error).

use super::*;

pub(crate) fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// `?k=v&k2=v2`, percent-encoded.
pub(crate) fn qs(pairs: &[(&str, &str)]) -> String {
    let parts: Vec<String> = pairs
        .iter()
        .map(|(k, v)| format!("{}={}", enc(k), enc(v)))
        .collect();
    format!("?{}", parts.join("&"))
}

pub(crate) struct Fx {
    pub host: String,
    pub actor: String,
    pub obj: Value,
    /// `Name` -> record id of the seeded records.
    pub ids: Vec<(String, String)>,
}

pub(crate) fn schema() -> Vec<Value> {
    let f = |name: &str, kind: &str, config: Value, indexed: bool| json!({ "apiName": name, "label": name, "kind": kind, "config": config, "isIndexed": indexed });
    vec![
        f("Tx", "text", json!({}), false),
        f("Qty", "number", json!({}), true),
        f("Day", "date", json!({ "format": "date" }), true),
        f("Flag", "boolean", json!({}), false),
        f(
            "Pick",
            "picklist",
            json!({ "options": ["red", "green", "blue"] }),
            false,
        ),
        f("Url", "link", json!({}), false),
        f("Pic", "image", json!({}), false),
    ]
}

/// An object with every kind (plus a lookup `Peer` to itself), an actor holding the four record
/// actions, and the five seeded records (owned by the actor).
pub(crate) async fn fixture() -> Fx {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &schema()).await;
    let peer = json!({ "apiName": "Peer", "label": "Peer", "kind": "lookup",
                       "config": { "objectApiName": stored(&obj) } });
    let path = format!(
        "{ADMIN_PATH}/objects/{}/fields",
        obj["id"].as_str().unwrap()
    );
    call(Method::POST, &host, &path, Some(&admin), Some(peer))
        .await
        .assert_status(201);
    let actor = new_user(&host, &admin).await;
    grant_on(
        &host,
        &admin,
        &actor,
        &resource(&obj),
        &["read", "create", "edit", "delete"],
    )
    .await;
    let mut fx = Fx {
        host,
        actor,
        obj,
        ids: vec![],
    };
    let mut rows = [
        json!({ "Name": "Alpha", "Tx": "red apple", "Qty": 1, "Day": "2024-01-10", "Flag": true,
                "Pick": "red", "Url": "https://a.test", "Pic": "https://a.test/i.png" }),
        json!({ "Name": "Beta", "Tx": "50%_off", "Qty": 2.5, "Day": "2024-02-10", "Flag": false,
                "Pick": "green", "Url": "https://b.test" }),
        json!({ "Name": "Gamma", "Tx": "back\\slash", "Qty": 10, "Day": "2024-03-10", "Flag": true,
                "Pick": "red" }),
        json!({ "Name": "Delta" }),
        json!({ "Name": "Epsilon", "Tx": "RED apple pie", "Qty": 100, "Day": "2024-03-10",
                "Pick": "blue" }),
    ];
    for (i, row) in rows.iter_mut().enumerate() {
        if i == 1 || i == 2 {
            row["Peer"] = json!(fx.ids[0].1);
        }
        let id = id_of(&create(&fx.host, &fx.actor, &fx.obj, row.clone()).await);
        fx.ids.push((row["Name"].as_str().unwrap().to_string(), id));
    }
    fx
}

impl Fx {
    pub async fn list(&self, token: &str, query: &str) -> Res {
        let path = format!("{}{query}", records(&self.obj));
        call(Method::GET, &self.host, &path, Some(token), None).await
    }

    pub fn id(&self, name: &str) -> &str {
        &self.ids.iter().find(|(n, _)| n == name).expect("seeded").1
    }
}

/// The `Name`s of the items, sorted.
pub(crate) fn names(res: &Res) -> Vec<String> {
    res.assert_status(200);
    let mut out: Vec<String> = res.body["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|i| i["data"]["Name"].as_str().unwrap().to_string())
        .collect();
    out.sort();
    out
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_operator_of_every_kind_filters_the_rows() {
    let fx = fixture().await;
    let r1 = fx.id("Alpha").to_string();
    let r1_in = format!("{r1},00000000-0000-7000-8000-000000000000");
    let cases: Vec<(&str, &str, Vec<&str>)> = vec![
        ("Tx", "red apple", vec!["Alpha"]),
        ("Tx__in", "red apple, 50%_off", vec!["Alpha", "Beta"]),
        ("Tx__like", "%apple%", vec!["Alpha", "Epsilon"]),
        ("Tx__like", "red%", vec!["Alpha", "Epsilon"]),
        ("Tx__like", "50\\%%", vec!["Beta"]),
        ("Tx__like", "bac_\\\\slash", vec!["Gamma"]),
        ("Tx__null", "true", vec!["Delta"]),
        (
            "Tx__null",
            "false",
            vec!["Alpha", "Beta", "Epsilon", "Gamma"],
        ),
        ("Qty", "10", vec!["Gamma"]),
        ("Qty", "10.0", vec!["Gamma"]),
        ("Qty__gt", "2.5", vec!["Epsilon", "Gamma"]),
        ("Qty__lt", "2.5", vec!["Alpha"]),
        ("Qty__gte", "2.5", vec!["Beta", "Epsilon", "Gamma"]),
        ("Qty__lte", "2.5", vec!["Alpha", "Beta"]),
        ("Qty__in", "1,100", vec!["Alpha", "Epsilon"]),
        ("Qty__between", "2,10", vec!["Beta", "Gamma"]),
        ("Qty__null", "true", vec!["Delta"]),
        ("Day", "2024-03-10", vec!["Epsilon", "Gamma"]),
        ("Day__gt", "2024-02-10", vec!["Epsilon", "Gamma"]),
        ("Day__lt", "2024-02-10", vec!["Alpha"]),
        ("Day__gte", "2024-02-10", vec!["Beta", "Epsilon", "Gamma"]),
        ("Day__lte", "2024-02-10", vec!["Alpha", "Beta"]),
        ("Day__in", "2024-01-10,2024-02-10", vec!["Alpha", "Beta"]),
        ("Day__between", "2024-01-15,2024-03-01", vec!["Beta"]),
        ("Day__lt", "2024-02-10T12:00:00Z", vec!["Alpha", "Beta"]),
        ("Day__null", "true", vec!["Delta"]),
        ("Flag", "true", vec!["Alpha", "Gamma"]),
        ("Flag", "false", vec!["Beta"]),
        ("Flag__in", "true,false", vec!["Alpha", "Beta", "Gamma"]),
        ("Flag__null", "true", vec!["Delta", "Epsilon"]),
        ("Pick", "red", vec!["Alpha", "Gamma"]),
        ("Pick__in", "green,blue", vec!["Beta", "Epsilon"]),
        ("Pick__null", "true", vec!["Delta"]),
        ("Peer", &r1, vec!["Beta", "Gamma"]),
        ("Peer__in", &r1_in, vec!["Beta", "Gamma"]),
        ("Peer__null", "true", vec!["Alpha", "Delta", "Epsilon"]),
        ("Url", "https://a.test", vec!["Alpha"]),
        (
            "Url__in",
            "https://a.test,https://b.test",
            vec!["Alpha", "Beta"],
        ),
        ("Url__null", "false", vec!["Alpha", "Beta"]),
        ("Pic", "https://a.test/i.png", vec!["Alpha"]),
        ("Pic__in", "https://a.test/i.png", vec!["Alpha"]),
        (
            "Pic__null",
            "true",
            vec!["Beta", "Delta", "Epsilon", "Gamma"],
        ),
        // The `__c` suffix is accepted before the operator and at the end.
        ("Qty__c__gt", "2.5", vec!["Epsilon", "Gamma"]),
        ("Tx__c", "red apple", vec!["Alpha"]),
    ];
    for (key, value, expected) in cases {
        let query = qs(&[(&format!("filter[{key}]"), value)]);
        let got = names(&fx.list(&fx.actor, &query).await);
        assert_eq!(got, expected, "filter[{key}]={value}");
    }
    // Two filters are ANDed.
    let both = qs(&[("filter[Pick]", "red"), ("filter[Qty__gt]", "1")]);
    assert_eq!(names(&fx.list(&fx.actor, &both).await), ["Gamma"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn bad_filters_are_422_with_the_ts_codes_and_leave_nothing_half_done() {
    let fx = fixture().await;
    let unsupported = [
        ("Tx__gt", "a"),
        ("Tx__between", "a,b"),
        ("Flag__gt", "true"),
        ("Pick__like", "r%"),
        ("Peer__lt", "x"),
        ("Url__between", "a,b"),
        ("Pic__gte", "x"),
        ("Qty__like", "1"),
        ("Day__like", "2024"),
    ];
    for (key, value) in unsupported {
        let q = qs(&[(&format!("filter[{key}]"), value)]);
        fx.list(&fx.actor, &q)
            .await
            .assert_problem(422, "INVALID_FILTER_OPERATOR_FOR_KIND");
    }
    let bad_values = [
        ("Qty", ""),
        ("Qty", "abc"),
        ("Qty__gt", "NaN"),
        ("Qty__gt", "1e999"),
        ("Qty__between", "1"),
        ("Qty__between", "1,2,3"),
        ("Qty__in", ","),
        ("Day", "yesterday"),
        ("Day__gt", "2024-13-40"),
        ("Day__lt", "2024-02-30"),
        ("Day__lt", "0000-01-01"),
        ("Day__lte", "2024-05-01T10:00:00+99:00"),
        ("Flag", "yes"),
        ("Flag__in", "true,1"),
        ("Tx__like", ""),
        ("Tx__null", "maybe"),
        ("Tx__in", ""),
    ];
    for (key, value) in bad_values {
        let q = qs(&[(&format!("filter[{key}]"), value)]);
        fx.list(&fx.actor, &q)
            .await
            .assert_problem(422, "INVALID_FILTER_VALUE");
    }
    let q = qs(&[("filter[Nope]", "1")]);
    fx.list(&fx.actor, &q)
        .await
        .assert_problem(422, "INVALID_FILTER_KEY");
    let q = qs(&[("filter[Qty__zz]", "1")]);
    fx.list(&fx.actor, &q)
        .await
        .assert_problem(422, "INVALID_FILTER_OPERATOR");
    // More than 20 filters are refused before anything is looked up.
    let pairs = vec![("filter[Tx]", "a"); 21];
    fx.list(&fx.actor, &qs(&pairs))
        .await
        .assert_problem(400, "INVALID_QUERY");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn filter_logic_combines_the_filters_as_a_tree() {
    let fx = fixture().await;
    let base = [
        ("filter[Pick]", "red"),   // 1: Alpha, Gamma
        ("filter[Qty__gt]", "5"),  // 2: Gamma, Epsilon
        ("filter[Flag]", "false"), // 3: Beta
    ];
    let with = |logic: &str| {
        let mut pairs = base.to_vec();
        pairs.push(("filterLogic", logic));
        qs(&pairs)
    };
    let cases = [
        ("AND(1,2,3)", vec![]),
        ("OR(1,2,3)", vec!["Alpha", "Beta", "Epsilon", "Gamma"]),
        ("OR(1,AND(2,3))", vec!["Alpha", "Gamma"]),
        ("AND(1,OR(2,3))", vec!["Gamma"]),
        ("or( 3 , and(1,2) )", vec!["Beta", "Gamma"]),
    ];
    for (logic, expected) in cases {
        assert_eq!(
            names(&fx.list(&fx.actor, &with(logic)).await),
            expected,
            "{logic}"
        );
    }
    // No filterLogic: every filter is ANDed (the order of the parameters is the ordinal).
    assert!(names(&fx.list(&fx.actor, &qs(&base)).await).is_empty());
    let errors = [
        ("", None),
        ("XOR(1,2,3)", Some("UNKNOWN_LOGIC")),
        ("AND(1,2", Some("MALFORMED")),
        ("AND(1,2,3) x", Some("TRAILING")),
        ("AND()", Some("EMPTY_GROUP")),
        ("AND(0,1,2,3)", Some("BAD_LEAF")),
        ("AND(1,OR(2,AND(3)))", Some("MAX_DEPTH")),
        ("AND(1,2)", Some("UNCITED_LEAF")),
        ("AND(1,2,3,4)", Some("OUT_OF_RANGE")),
        ("AND(1,1,2,3)", Some("DUPLICATE_LEAF")),
        ("   ", Some("MALFORMED")),
    ];
    for (logic, code) in errors {
        let res = fx.list(&fx.actor, &with(logic)).await;
        match code {
            // An empty value counts as absent (TS): the AND of everything.
            None => assert!(names(&res).is_empty()),
            Some(code) => {
                res.assert_problem(422, code);
                assert!(
                    res.body["detail"]
                        .as_str()
                        .unwrap()
                        .starts_with(&format!("{code}: "))
                );
            }
        }
    }
    let lone = qs(&[("filterLogic", "AND(1)")]);
    fx.list(&fx.actor, &lone)
        .await
        .assert_problem(422, "OUT_OF_RANGE");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn search_matches_text_fields_literally_and_ignores_wildcards() {
    let fx = fixture().await;
    let search = |q: &str| qs(&[("q", q)]);
    let cases = [
        ("APPLE", vec!["Alpha", "Epsilon"]),
        ("  gamma ", vec!["Gamma"]),
        ("50%", vec!["Beta"]),
        ("%", vec!["Beta"]),
        ("_", vec!["Beta"]),
        ("5_%", vec![]),
        ("\\", vec!["Gamma"]),
        ("back\\slash", vec!["Gamma"]),
        ("nothing like this", vec![]),
        ("a.test", vec![]),
    ];
    for (q, expected) in cases {
        assert_eq!(
            names(&fx.list(&fx.actor, &search(q)).await),
            expected,
            "q={q:?}"
        );
    }
    // `q` and a filter are ANDed; the legacy envelope ignores `q` (TS).
    let both = qs(&[("q", "apple"), ("filter[Qty__gt]", "5")]);
    assert_eq!(names(&fx.list(&fx.actor, &both).await), ["Epsilon"]);
    let legacy = qs(&[("q", "apple"), ("legacy", "offset")]);
    assert_eq!(names(&fx.list(&fx.actor, &legacy).await).len(), 5);
    for bad in ["", "   ", &"a".repeat(201)] {
        fx.list(&fx.actor, &search(bad))
            .await
            .assert_problem(400, "INVALID_QUERY");
    }
    let ok = "é".repeat(200);
    fx.list(&fx.actor, &search(&ok)).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn fields_projection_narrows_data_and_keeps_name() {
    let fx = fixture().await;
    let res = fx
        .list(
            &fx.actor,
            &qs(&[("fields", "Qty, Tx__c"), ("filter[Name]", "Alpha")]),
        )
        .await;
    res.assert_status(200);
    let data = &res.body["items"][0]["data"];
    assert_eq!(
        data,
        &json!({ "Name": "Alpha", "Qty": 1, "Tx": "red apple" })
    );
    fx.list(&fx.actor, &qs(&[("fields", "Nope")]))
        .await
        .assert_problem(422, "INVALID_FIELD");
    let many = (0..51)
        .map(|i| format!("F{i}"))
        .collect::<Vec<_>>()
        .join(",");
    fx.list(&fx.actor, &qs(&[("fields", &many)]))
        .await
        .assert_problem(422, "INVALID_FIELDS_LIMIT");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn hostile_input_is_never_a_server_error_or_an_sql_error() {
    let fx = fixture().await;
    let nasty = [
        "x'); DROP TABLE custom_object_records;--",
        "\" OR 1=1 --",
        "\\",
        "\\\\\\",
        "%",
        "_%_",
        "'",
        "$1",
        "${jndi:x}",
        "a\u{0}b",
        "😀😀",
        "'; SELECT pg_sleep(30); --",
        "{\"a\":1}",
        "[1,2]",
        "9999999999999999999999999999",
        "-1e308",
        "0x10",
        "1,2,3,4,5,6,7,8,9,10",
        "\u{202e}rtl",
    ];
    let keys = ["Tx", "Qty", "Day", "Flag", "Pick", "Peer", "Url", "Name"];
    let ops = [
        "",
        "__gt",
        "__lt",
        "__gte",
        "__lte",
        "__in",
        "__between",
        "__like",
        "__null",
    ];
    for value in nasty {
        for key in keys {
            for op in ops {
                let q = qs(&[(&format!("filter[{key}{op}]"), value)]);
                let res = fx.list(&fx.actor, &q).await;
                let code = res.status.as_u16();
                assert!(
                    matches!(code, 200 | 400 | 422),
                    "{key}{op}={value:?}: {code} {}",
                    res.body
                );
                assert_ne!(res.body["code"], "INTERNAL_ERROR", "{}", res.body);
            }
        }
        let q = qs(&[("q", value)]);
        let code = fx.list(&fx.actor, &q).await.status.as_u16();
        assert!(code == 200 || code == 400, "q={value:?}: {code}");
        let key = qs(&[(&format!("filter[{value}]"), "1")]);
        assert!(
            matches!(
                fx.list(&fx.actor, &key).await.status.as_u16(),
                200 | 400 | 422
            ),
            "{value:?}"
        );
        for param in [
            "sort",
            "cursor",
            "fields",
            "filterLogic",
            "limit",
            "page",
            "legacy",
            "total",
        ] {
            let code = fx
                .list(&fx.actor, &qs(&[(param, value)]))
                .await
                .status
                .as_u16();
            assert!((200..500).contains(&code), "{param}={value:?}: {code}");
        }
    }
    // Raw, unencoded and malformed query strings.
    for raw in [
        "?%",
        "?%zz=1",
        "?filter[=1",
        "?=",
        "?&&&",
        "?q=%ff",
        "?filter[Tx__like]=%00",
    ] {
        let path = format!("{}{raw}", records(&fx.obj));
        let res = call(Method::GET, &fx.host, &path, Some(&fx.actor), None).await;
        assert!(res.status.as_u16() < 500, "{raw}: {}", res.body);
    }
    // The table is intact.
    assert_eq!(names(&fx.list(&fx.actor, "").await).len(), 5);
}
