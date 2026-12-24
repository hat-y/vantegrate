//! The list SQL builder (T10c): hostile field names, values, search text and cursors never reach
//! the SQL text, every bind is referenced, and the statements have the documented shapes.

use super::*;
use vantegrate_core_metadata::list::cursor::{SortSpec, SortTarget};
use vantegrate_core_metadata::list::filters::coerce;
use vantegrate_core_metadata::list::logic;

const HOSTILE: [&str; 7] = [
    "x'); DROP TABLE custom_object_records;--",
    "a\" OR 1=1 --",
    "'; SELECT pg_sleep(10); --",
    "\\'; --",
    "$1; DELETE FROM users",
    "r.data ->> 'x'",
    "%'||(SELECT 1)||'%",
];

fn leaf(field: &str, kind: FieldKind, op: FilterOp, raw: &str) -> Leaf {
    let value = coerce(kind, op, raw).expect("value");
    Leaf {
        field: field.to_string(),
        kind,
        op,
        value,
        counted: None,
    }
}

fn sort(target: SortTarget, desc: bool) -> SortSpec {
    SortSpec { target, desc }
}

fn default_sort() -> Vec<SortSpec> {
    vec![sort(SortTarget::Created, true), sort(SortTarget::Id, true)]
}

fn build_with(
    leaves: &[Leaf],
    search: Option<Search<'_>>,
    sort: &[SortSpec],
    after: Option<&[Option<String>]>,
    paging: Paging,
) -> Result<Built, ListError> {
    let tree = logic::tree(None, leaves.len()).unwrap();
    build(&ListQuery {
        object_id: Uuid::nil(),
        visibility: Visibility::Filtered {
            user: Uuid::nil(),
            write: false,
            owd: crate::records::Owd::Private,
        },
        leaves,
        tree: &tree,
        search,
        sort,
        orders: &[],
        after,
        paging,
        total: false,
        product_id: None,
        low_stock: false,
        deleted: false,
    })
}

/// Every `$n` is below the bind count, and every bind is used.
fn assert_placeholders(s: &Statement) {
    let mut used = vec![false; s.binds.len()];
    let bytes = s.sql.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'$' {
            let digits: String = s.sql[i + 1..]
                .chars()
                .take_while(char::is_ascii_digit)
                .collect();
            let n: usize = digits.parse().expect("placeholder number");
            assert!(
                n >= 1 && n <= s.binds.len(),
                "${n} of {} in {}",
                s.binds.len(),
                s.sql
            );
            used[n - 1] = true;
            i += digits.len();
        }
        i += 1;
    }
    assert!(used.iter().all(|u| *u), "unused bind in {}", s.sql);
}

fn contains_bind(s: &Statement, text: &str) -> bool {
    s.binds
        .iter()
        .any(|b| matches!(b, Bind::Text(t) if t.contains(text)))
}

#[test]
fn hostile_field_names_values_and_search_are_only_ever_bound() {
    for h in HOSTILE {
        let leaves = vec![
            leaf(h, FieldKind::Text, FilterOp::Eq, h),
            leaf(h, FieldKind::Text, FilterOp::In, &format!("{h},{h}2")),
            leaf(h, FieldKind::Text, FilterOp::Like, h),
            leaf(h, FieldKind::Text, FilterOp::Null, "true"),
            leaf(h, FieldKind::Picklist, FilterOp::Eq, h),
        ];
        let fields = [h.to_string()];
        let search = Search {
            text: h,
            fields: &fields,
        };
        let sort = vec![
            sort(
                SortTarget::Field {
                    name: h.to_string(),
                    kind: FieldKind::Text,
                },
                false,
            ),
            sort(SortTarget::Id, true),
        ];
        let after = [Some(h.to_string()), Some(Uuid::nil().to_string())];
        let built = build_with(
            &leaves,
            Some(search),
            &sort,
            Some(&after),
            Paging::Cursor { limit: 20 },
        )
        .unwrap();
        {
            let s = &built.page;
            assert!(!s.sql.contains(h), "{h} leaked into {}", s.sql);
            assert!(contains_bind(s, h), "{h} is not bound");
            assert_placeholders(s);
        }
    }
}

#[test]
fn numbers_and_dates_are_bound_as_text_with_a_cast() {
    let leaves = vec![
        leaf("N", FieldKind::Number, FilterOp::Gte, "1e3"),
        leaf("N", FieldKind::Number, FilterOp::Between, "1,9"),
        leaf("D", FieldKind::Date, FilterOp::Lt, "2024-05-01T10:00:00Z"),
        leaf(
            "D",
            FieldKind::Date,
            FilterOp::Between,
            "2024-01-01,2024-12-31",
        ),
        leaf("B", FieldKind::Boolean, FilterOp::Eq, "true"),
    ];
    let built = build_with(
        &leaves,
        None,
        &default_sort(),
        None,
        Paging::Cursor { limit: 5 },
    )
    .unwrap();
    let sql = &built.page.sql;
    assert!(
        sql.contains("::numeric END) >= $")
            && sql.contains("::timestamptz END) < $")
            && sql.contains("pg_input_is_valid("),
        "{sql}"
    );
    assert!(sql.contains("BETWEEN"), "{sql}");
    assert!(!sql.contains("1e3") && !sql.contains("2024-05-01"), "{sql}");
    assert!(contains_bind(&built.page, "{\"B\":true}"));
    assert_placeholders(&built.page);
}

#[test]
fn equality_and_in_use_json_containment_so_the_gin_index_can_serve_them() {
    let leaves = vec![
        leaf("Status", FieldKind::Picklist, FilterOp::Eq, "open"),
        leaf("Rating", FieldKind::Number, FilterOp::In, "1,2"),
    ];
    let built = build_with(
        &leaves,
        None,
        &default_sort(),
        None,
        Paging::Cursor { limit: 5 },
    )
    .unwrap();
    assert_eq!(
        built.page.sql.matches("r.data @> $").count(),
        3,
        "{}",
        built.page.sql
    );
    assert!(contains_bind(&built.page, "{\"Status\":\"open\"}"));
    assert!(contains_bind(&built.page, "{\"Rating\":2}"));
}

#[test]
fn like_patterns_never_end_in_a_lone_escape_and_search_escapes_wildcards() {
    assert_eq!(safe_like("abc"), "abc");
    assert_eq!(safe_like("abc\\"), "abc\\\\");
    assert_eq!(safe_like("abc\\\\"), "abc\\\\");
    assert_eq!(safe_like("a\\%\\"), "a\\%\\\\");
    assert_eq!(escape_like("50%_a\\b"), "50\\%\\_a\\\\b");
    let fields = ["Name".to_string()];
    let search = Search {
        text: "100%_\\",
        fields: &fields,
    };
    let built = build_with(
        &[],
        Some(search),
        &default_sort(),
        None,
        Paging::Cursor { limit: 5 },
    )
    .unwrap();
    assert!(contains_bind(&built.page, "%100\\%\\_\\\\%"));
    // No searchable field (none, or none readable, S28): `q` matches nothing, never everything.
    let none = Search {
        text: "x",
        fields: &[],
    };
    let built = build_with(
        &[],
        Some(none),
        &default_sort(),
        None,
        Paging::Cursor { limit: 5 },
    )
    .unwrap();
    assert!(!built.page.sql.contains("ILIKE"));
    assert!(built.page.sql.contains("FALSE"), "{}", built.page.sql);
}

#[test]
fn the_visibility_predicate_and_live_rows_are_in_every_statement() {
    let built = build_with(
        &[],
        None,
        &default_sort(),
        None,
        Paging::Offset {
            limit: 10,
            offset: 20,
        },
    )
    .unwrap();
    let count = built.count.as_ref().expect("offset paging counts");
    for s in [&built.page, count] {
        assert!(s.sql.contains("r.deleted_at IS NULL"), "{}", s.sql);
        assert!(
            s.sql.contains("role_ancestors"),
            "visibility missing: {}",
            s.sql
        );
        assert_eq!(s.binds[0], Bind::Uuid(Some(Uuid::nil())));
        assert_placeholders(s);
    }
    assert!(built.page.sql.contains("OFFSET"));
    // Cursor mode counts only when asked.
    let cursor = build_with(
        &[],
        None,
        &default_sort(),
        None,
        Paging::Cursor { limit: 10 },
    )
    .unwrap();
    assert!(cursor.count.is_none() && cursor.keyset && cursor.limit == 10);
    assert_eq!(
        cursor.page.binds.last(),
        Some(&Bind::Int(11)),
        "one extra row tells there is a next page"
    );
}

#[test]
fn keyset_uses_the_row_comparison_for_built_in_keys_and_an_or_chain_with_custom_fields() {
    let after = [
        Some("2024-05-01T10:00:00.123456Z".to_string()),
        Some(Uuid::nil().to_string()),
    ];
    let built = build_with(
        &[],
        None,
        &default_sort(),
        Some(&after),
        Paging::Cursor { limit: 5 },
    )
    .unwrap();
    assert!(
        built.page.sql.contains("((r.created_at, r.id) < ($"),
        "{}",
        built.page.sql
    );
    assert_placeholders(&built.page);

    let custom = vec![
        sort(
            SortTarget::Field {
                name: "Rating".into(),
                kind: FieldKind::Number,
            },
            true,
        ),
        sort(SortTarget::Id, true),
    ];
    let after = [Some("4.5".to_string()), Some(Uuid::nil().to_string())];
    let built = build_with(
        &[],
        None,
        &custom,
        Some(&after),
        Paging::Cursor { limit: 5 },
    )
    .unwrap();
    let sql = &built.page.sql;
    assert!(
        sql.contains("::numeric END) DESC NULLS LAST, r.id DESC"),
        "{sql}"
    );
    assert!(
        sql.contains(" IS NULL)"),
        "NULLS LAST must follow a value: {sql}"
    );
    assert_placeholders(&built.page);
    // After a NULL only the tie on NULL continues (by id).
    let after = [None, Some(Uuid::nil().to_string())];
    let built = build_with(
        &[],
        None,
        &custom,
        Some(&after),
        Paging::Cursor { limit: 5 },
    )
    .unwrap();
    assert!(
        built
            .page
            .sql
            .contains("::numeric END) IS NULL AND r.id < $"),
        "{}",
        built.page.sql
    );
    assert_placeholders(&built.page);
}

#[test]
fn a_cursor_value_of_the_wrong_type_is_refused_before_any_sql() {
    let custom = vec![
        sort(
            SortTarget::Field {
                name: "Rating".into(),
                kind: FieldKind::Number,
            },
            false,
        ),
        sort(SortTarget::Id, true),
    ];
    for h in HOSTILE.iter().chain(&["abc", "NaN", ""]) {
        let after = [Some(h.to_string()), Some(Uuid::nil().to_string())];
        let err = build_with(
            &[],
            None,
            &custom,
            Some(&after),
            Paging::Cursor { limit: 5 },
        )
        .unwrap_err();
        assert_eq!(err.code, "INVALID_CURSOR", "{h}");
    }
    let after = [Some("1".to_string()), Some("1; DROP TABLE x".to_string())];
    let err = build_with(
        &[],
        None,
        &custom,
        Some(&after),
        Paging::Cursor { limit: 5 },
    )
    .unwrap_err();
    assert_eq!(err.code, "INVALID_CURSOR");
}

#[test]
fn the_filter_tree_renders_with_parentheses_and_unknown_ordinals_match_nothing() {
    let leaves = vec![
        leaf("A", FieldKind::Text, FilterOp::Eq, "1"),
        leaf("B", FieldKind::Text, FilterOp::Eq, "2"),
        leaf("C", FieldKind::Text, FilterOp::Eq, "3"),
    ];
    let tree = logic::tree(Some("OR(1,AND(2,3))"), 3).unwrap();
    let mut ctx = Ctx::new(Visibility::All);
    let sql = node_sql(&mut ctx, &tree, &leaves);
    assert_eq!(
        sql,
        "(r.data @> $4::text::jsonb OR (r.data @> $5::text::jsonb AND r.data @> $6::text::jsonb))"
    );
    let mut ctx = Ctx::new(Visibility::All);
    assert_eq!(node_sql(&mut ctx, &Node::Leaf(9), &leaves), "FALSE");
    assert_eq!(
        node_sql(&mut ctx, &Node::Group(Logic::And, vec![]), &leaves),
        "TRUE"
    );
}

#[test]
fn product_filter_is_an_exists_bound_in_both_statements() {
    let tree = logic::tree(None, 0).unwrap();
    let sort = [];
    let q = ListQuery {
        object_id: Uuid::nil(),
        visibility: Visibility::Filtered {
            user: Uuid::nil(),
            write: false,
            owd: crate::records::Owd::Private,
        },
        leaves: &[],
        tree: &tree,
        search: None,
        sort: &sort,
        orders: &[],
        after: None,
        paging: Paging::Offset {
            limit: 5,
            offset: 0,
        },
        total: false,
        product_id: Some(Uuid::from_u128(7)),
        low_stock: false,
        deleted: false,
    };
    let built = build(&q).unwrap();
    for s in [&built.page, built.count.as_ref().unwrap()] {
        assert!(s.sql.contains("EXISTS (SELECT 1 FROM order_items oi"));
        assert!(s.binds.contains(&Bind::Uuid(Some(Uuid::from_u128(7)))));
        assert_placeholders(s);
    }
}

#[test]
fn recycle_bin_lists_only_deleted_rows_newest_deletion_first() {
    let tree = logic::tree(None, 0).unwrap();
    let sort = default_sort();
    let q = ListQuery {
        object_id: Uuid::nil(),
        visibility: Visibility::Filtered {
            user: Uuid::nil(),
            write: true,
            owd: crate::records::Owd::Private,
        },
        leaves: &[],
        tree: &tree,
        search: None,
        sort: &sort,
        orders: &[],
        after: None,
        paging: Paging::Offset {
            limit: 5,
            offset: 0,
        },
        total: false,
        product_id: None,
        low_stock: false,
        deleted: true,
    };
    let built = build(&q).unwrap();
    for s in [&built.page, built.count.as_ref().unwrap()] {
        assert!(s.sql.contains("r.deleted_at IS NOT NULL"));
        assert!(!s.sql.contains("r.deleted_at IS NULL"));
        assert_placeholders(s);
    }
    assert!(
        built
            .page
            .sql
            .contains("ORDER BY r.deleted_at DESC, r.id DESC")
    );
}

#[test]
fn counted_filters_bind_every_value_and_read_the_lines_of_their_own_order() {
    let measured = |op, raw: &str, measure| {
        let mut leaf = leaf("total", FieldKind::Number, op, raw);
        leaf.counted = Some(Counted::Lines(measure));
        leaf
    };
    let mut day = leaf(
        "createdAt",
        FieldKind::Date,
        FilterOp::Between,
        "2026-01-01,2026-02-01",
    );
    day.counted = Some(Counted::Day(HOSTILE[0].to_string()));
    let leaves = [
        measured(FilterOp::Gt, "100", Measure::Total),
        measured(FilterOp::In, "1,3", Measure::Count),
        measured(FilterOp::Between, "1,3", Measure::Quantity(Uuid::nil())),
        day,
    ];
    let paging = Paging::Offset {
        limit: 20,
        offset: 0,
    };
    let built = build_with(&leaves, None, &default_sort(), None, paging).unwrap();
    for statement in [&built.page, built.count.as_ref().unwrap()] {
        println!("{}\n{:?}", statement.sql, statement.binds);
        assert_placeholders(statement);
        assert!(!statement.sql.contains("DROP TABLE"));
        let lines = statement.sql.matches("FROM order_items oi").count();
        let correlated = statement
            .sql
            .matches("oi.order_id = r.id AND oi.tenant_id = r.tenant_id");
        assert_eq!((lines, correlated.count()), (3, 3));
    }
}
