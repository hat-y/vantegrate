//! Field-level security, fail-closed like Salesforce (T10d1, S28, S29, ADR-0001 D32): a user
//! reads a field only with the field `read` grant (or `edit`, which implies read) and writes it
//! only with `edit`; `view_all`/`modify_all` never bypass it; a field the user cannot read is
//! answered exactly like an unknown one on every read path (no existence leak).

use super::*;

use super::list_filters::{names, qs};

pub(crate) struct Fx {
    pub host: String,
    pub admin: String,
    pub obj: Value,
    /// Edits and reads every field (object grants incl. delete).
    pub full: String,
    /// The one record `full` owns: Name "Rec", A "alpha", B "bravo", Qty 7.
    pub record: String,
}

fn schema() -> Vec<Value> {
    let f = |name: &str, kind: &str, indexed: bool| json!({ "apiName": name, "label": name, "kind": kind, "config": {}, "isIndexed": indexed });
    vec![
        f("A", "text", false),
        f("B", "text", false),
        f("Qty", "number", true),
    ]
}

/// A new user holding the object `actions` and, per `(field, level)`, `read` or `edit` on the
/// field (`none` grants nothing). `Name` is a field like any other.
pub(crate) async fn user(fx: &Fx, actions: &[&str], levels: &[(&str, &str)]) -> String {
    let token = new_user(&fx.host, &fx.admin).await;
    let res = resource(&fx.obj);
    let mut grants: Vec<String> = actions.iter().map(|a| format!("{res}:{a}")).collect();
    for (field, level) in levels.iter().filter(|(_, l)| *l != "none") {
        grants.push(format!("{res}.{field}:{level}"));
    }
    grant(&fx.host, &fx.admin, &token, &grants).await;
    token
}

pub(crate) async fn fixture() -> Fx {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &schema()).await;
    let mut fx = Fx {
        host: host.clone(),
        admin: admin.clone(),
        obj: obj.clone(),
        full: String::new(),
        record: String::new(),
    };
    fx.full = new_user(&host, &admin).await;
    grant_on(
        &host,
        &admin,
        &fx.full,
        &resource(&obj),
        &["read", "create", "edit", "delete"],
    )
    .await;
    let data = json!({ "Name": "Rec", "A": "alpha", "B": "bravo", "Qty": 7 });
    fx.record = id_of(&create(&host, &fx.full, &obj, data).await);
    fx
}

/// The restricted viewer of most tests: Name edit, A read, Qty edit, B none, plus `view_all` and
/// `modify_all` on the object (they must not bypass FLS).
pub(crate) async fn restricted(fx: &Fx) -> String {
    let levels = [("Name", "edit"), ("A", "read"), ("Qty", "edit")];
    let actions = ["read", "create", "edit", "view_all", "modify_all"];
    user(fx, &actions, &levels).await
}

pub(crate) async fn list(fx: &Fx, token: &str, query: &str) -> Res {
    let path = format!("{}{query}", records(&fx.obj));
    call(Method::GET, &fx.host, &path, Some(token), None).await
}

pub(crate) async fn schema_of(fx: &Fx, token: &str) -> Res {
    let path = format!("/api/v1/objects/{}/schema", stored(&fx.obj));
    call(Method::GET, &fx.host, &path, Some(token), None).await
}

// ── Reads ────────────────────────────────────────────────────────────────────────────────────

fn keys(data: &Value) -> Vec<String> {
    let mut k: Vec<String> = data.as_object().unwrap().keys().cloned().collect();
    k.sort();
    k
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn get_returns_only_readable_fields_and_edit_implies_read() {
    let fx = fixture().await;
    let t = restricted(&fx).await;
    let got = get(&fx.host, &t, &fx.obj, &fx.record).await;
    got.assert_status(200);
    // B has no grant; Qty has `edit` only (implies read); view_all/modify_all did not bypass.
    assert_eq!(
        keys(&got.body["data"]),
        ["A", "Name", "Qty"],
        "{}",
        got.body
    );
    assert_eq!(got.body["data"]["Qty"], 7);
    // System fields stay readable.
    for key in ["id", "objectId", "ownerId", "createdAt", "updatedAt"] {
        assert!(got.body[key].is_string(), "{key}: {}", got.body);
    }
    // The full reader still sees B: only the grants differ.
    let full = get(&fx.host, &fx.full, &fx.obj, &fx.record).await;
    assert_eq!(keys(&full.body["data"]), ["A", "B", "Name", "Qty"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn fields_param_treats_an_unreadable_field_like_an_unknown_one() {
    let fx = fixture().await;
    let t = restricted(&fx).await;
    let path = |q: &str| format!("{}/{}{q}", records(&fx.obj), fx.record);
    let hidden = call(Method::GET, &fx.host, &path("?fields=B"), Some(&t), None).await;
    let unknown = call(Method::GET, &fx.host, &path("?fields=Nope"), Some(&t), None).await;
    hidden.assert_problem(422, "INVALID_FIELD");
    unknown.assert_problem(422, "INVALID_FIELD");
    let ok = call(Method::GET, &fx.host, &path("?fields=A"), Some(&t), None).await;
    assert_eq!(keys(&ok.body["data"]), ["A", "Name"], "{}", ok.body);
    // A hidden Name stays hidden even though `fields=` always adds it.
    let own = id_of(&create(&fx.host, &fx.full, &fx.obj, json!({ "Name": "N2" })).await);
    let other = user(&fx, &["read", "view_all"], &[("A", "read")]).await;
    let res = call(
        Method::GET,
        &fx.host,
        &format!("{}/{own}?fields=A", records(&fx.obj)),
        Some(&other),
        None,
    )
    .await;
    assert_eq!(keys(&res.body["data"]), ["Name"], "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn list_projection_filters_sort_and_search_never_reveal_an_unreadable_field() {
    let fx = fixture().await;
    let t = restricted(&fx).await;
    let page = list(&fx, &t, "").await;
    page.assert_status(200);
    let item = &page.body["items"][0];
    assert_eq!(keys(&item["data"]), ["A", "Name", "Qty"], "{}", page.body);
    // `fields=`: unreadable == unknown.
    list(&fx, &t, "?fields=B")
        .await
        .assert_problem(422, "INVALID_FIELD");
    list(&fx, &t, "?fields=Nope")
        .await
        .assert_problem(422, "INVALID_FIELD");
    // filter, `__op` filters and filterLogic leaves: same code for an unreadable and an unknown key.
    for key in ["B", "B__like", "B__in", "B__null"] {
        let hidden = list(&fx, &t, &qs(&[(&format!("filter[{key}]"), "bravo")])).await;
        let name = key.replace('B', "Nope");
        let unknown = list(&fx, &t, &qs(&[(&format!("filter[{name}]"), "bravo")])).await;
        hidden.assert_problem(422, "INVALID_FILTER_KEY");
        unknown.assert_problem(422, "INVALID_FILTER_KEY");
    }
    let logic = qs(&[
        ("filter[B]", "bravo"),
        ("filter[A]", "alpha"),
        ("filterLogic", "1 AND 2"),
    ]);
    list(&fx, &t, &logic)
        .await
        .assert_problem(422, "INVALID_FILTER_KEY");
    // sort.
    let hidden = list(&fx, &t, "?sort=B").await;
    let unknown = list(&fx, &t, "?sort=Nope").await;
    assert_eq!(
        hidden.status, unknown.status,
        "{} / {}",
        hidden.body, unknown.body
    );
    assert_eq!(hidden.body["code"], unknown.body["code"]);
    hidden.assert_problem(400, "INVALID_SORT_KEY");
    // Control: readable fields still filter and sort.
    let ok = list(&fx, &t, &qs(&[("filter[A]", "alpha"), ("sort", "Qty")])).await;
    assert_eq!(names(&ok), ["Rec"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn search_only_looks_at_readable_text_fields() {
    let fx = fixture().await;
    let t = restricted(&fx).await;
    // `bravo` lives only in B, which this user cannot read: no hit, the same as no such text.
    let hit = list(&fx, &t, "?q=bravo").await;
    assert_eq!(names(&hit), Vec::<String>::new(), "{}", hit.body);
    let none = list(&fx, &t, "?q=zzzzz").await;
    assert_eq!(hit.body, none.body);
    assert_eq!(names(&list(&fx, &t, "?q=alpha").await), ["Rec"]);
    assert_eq!(names(&list(&fx, &t, "?q=Rec").await), ["Rec"]);
    // The full reader finds it.
    let full = list(&fx, &fx.full, "?q=bravo").await;
    assert_eq!(names(&full), ["Rec"]);
    // No readable text field at all: `q` matches nothing instead of everything.
    let qty_only = user(&fx, &["read", "view_all"], &[("Qty", "read")]).await;
    assert_eq!(
        names(&list(&fx, &qty_only, "?q=alpha").await),
        Vec::<String>::new()
    );
}

// ── Writes ───────────────────────────────────────────────────────────────────────────────────

/// 403 problem+json with exactly these `/data/<field>` pointers.
fn assert_forbidden(res: &Res, pointers: &[&str]) {
    res.assert_problem(403, "FIELD_PERMISSION");
    let mut got = res.pointers();
    got.sort();
    assert_eq!(got, pointers, "{}", res.body);
}

async fn stored_data(fx: &Fx, id: &str) -> Value {
    get(&fx.host, &fx.full, &fx.obj, id).await.body["data"].clone()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn writing_a_field_without_edit_is_403_and_changes_nothing() {
    let fx = fixture().await;
    let t = restricted(&fx).await;
    let before = stored_data(&fx, &fx.record).await;
    // A is read-only, B is invisible: both 403 on patch (all offending pointers reported).
    let res = patch(
        &fx.host,
        &t,
        &fx.obj,
        &fx.record,
        json!({ "A": "x", "B": "y", "Qty": 9 }),
    )
    .await;
    assert_forbidden(&res, &["/data/A", "/data/B"]);
    assert_eq!(
        stored_data(&fx, &fx.record).await,
        before,
        "a rejected patch changed data"
    );
    // Same on create, and no record is stored.
    let count = || async {
        list(&fx, &fx.full, "?total=true").await.body["total"]
            .as_i64()
            .unwrap()
    };
    let n = count().await;
    let res = create(&fx.host, &t, &fx.obj, json!({ "Name": "New", "A": "x" })).await;
    assert_forbidden(&res, &["/data/A"]);
    assert_eq!(count().await, n);
    // The editable fields work and the response only carries readable ones.
    let ok = patch(
        &fx.host,
        &t,
        &fx.obj,
        &fx.record,
        json!({ "Qty": 9, "Name": "Renamed" }),
    )
    .await;
    ok.assert_status(200);
    assert_eq!(keys(&ok.body["data"]), ["A", "Name", "Qty"], "{}", ok.body);
    assert_eq!(stored_data(&fx, &fx.record).await["B"], "bravo");
    let made = create(&fx.host, &t, &fx.obj, json!({ "Name": "New", "Qty": 1 })).await;
    made.assert_status(201);
    assert_eq!(keys(&made.body["data"]), ["Name", "Qty"], "{}", made.body);
    // An unknown field is still a 400 (validation first), and a no-op write of a read-only
    // field is refused too.
    patch(&fx.host, &t, &fx.obj, &fx.record, json!({ "Nope": 1 }))
        .await
        .assert_problem(400, "UNKNOWN_FIELD");
    let same = patch(&fx.host, &t, &fx.obj, &fx.record, json!({ "A": "alpha" })).await;
    assert_forbidden(&same, &["/data/A"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_required_field_the_user_cannot_edit_rejects_the_create() {
    let fx = fixture().await;
    // Name is required (no default) and this user has only `read` on it: Salesforce refuses the
    // create even if the body does not mention it; the pointer names the field.
    let t = user(&fx, &["read", "create"], &[("Name", "read"), ("A", "edit")]).await;
    let res = create(&fx.host, &t, &fx.obj, json!({ "A": "x" })).await;
    assert_forbidden(&res, &["/data/Name"]);
    let res = create(&fx.host, &t, &fx.obj, json!({ "Name": "N", "A": "x" })).await;
    assert_forbidden(&res, &["/data/Name"]);
    // An optional field that is not editable does not block creating without it.
    let ok = user(&fx, &["read", "create"], &[("Name", "edit"), ("A", "read")]).await;
    create(&fx.host, &ok, &fx.obj, json!({ "Name": "Fine" }))
        .await
        .assert_status(201);
}

// ── Discovery, no grants, admin fixture ──────────────────────────────────────────────────────

fn editable_map(res: &Res) -> Vec<(String, bool)> {
    res.assert_status(200);
    let mut out: Vec<(String, bool)> = res.body["fields"]["items"]
        .as_array()
        .expect("fields.items")
        .iter()
        .map(|f| {
            (
                f["apiName"].as_str().unwrap().to_string(),
                f["editable"].as_bool().unwrap(),
            )
        })
        .collect();
    out.sort();
    out
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn schema_lists_only_readable_fields_with_an_editable_flag() {
    let fx = fixture().await;
    let t = restricted(&fx).await;
    let res = schema_of(&fx, &t).await;
    // Stored api names carry `__c`; the grants name the payload key.
    let payload = |m: Vec<(String, bool)>| -> Vec<(String, bool)> {
        m.into_iter()
            .map(|(n, e)| (n.strip_suffix("__c").unwrap_or(&n).to_string(), e))
            .collect()
    };
    let want = vec![
        ("A".to_string(), false),
        ("Name".to_string(), true),
        ("Qty".to_string(), true),
    ];
    assert_eq!(payload(editable_map(&res)), want, "{}", res.body);
    // The full user sees B too, editable.
    let all = editable_map(&schema_of(&fx, &fx.full).await);
    assert_eq!(all.len(), 4);
    assert!(all.iter().all(|(_, e)| *e));
    // No field grants: only the always-readable record name (T26); the object is still described.
    let none = user(&fx, &["read"], &[]).await;
    let res = schema_of(&fx, &none).await;
    assert_eq!(
        editable_map(&res),
        [("Name__c".to_string(), false)],
        "{}",
        res.body
    );
    assert_eq!(res.body["object"]["apiName"], stored(&fx.obj));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn without_any_field_grant_a_user_sees_system_fields_only_and_cannot_write() {
    let fx = fixture().await;
    // Object capabilities and view_all/modify_all, but not one field grant.
    let t = user(
        &fx,
        &["read", "create", "edit", "view_all", "modify_all"],
        &[],
    )
    .await;
    let got = get(&fx.host, &t, &fx.obj, &fx.record).await;
    got.assert_status(200);
    assert_eq!(got.body["data"], json!({ "Name": "Rec" }), "{}", got.body);
    assert!(got.body["id"].is_string() && got.body["ownerId"].is_string());
    let page = list(&fx, &t, "?total=true").await;
    page.assert_status(200);
    assert_eq!(
        page.body["items"][0]["data"],
        json!({ "Name": "Rec" }),
        "{}",
        page.body
    );
    // System fields remain sortable.
    list(&fx, &t, "?sort=createdAt").await.assert_status(200);
    assert_forbidden(
        &create(&fx.host, &t, &fx.obj, json!({ "Name": "N" })).await,
        &["/data/Name"],
    );
    let res = patch(&fx.host, &t, &fx.obj, &fx.record, json!({ "A": "z" })).await;
    assert_forbidden(&res, &["/data/A"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_fixture_administrator_holds_read_and_edit_on_every_builtin_field() {
    let host = host("acme");
    let admin = admin(&host).await;
    let made = call(
        Method::POST,
        &host,
        "/api/v1/objects/Customer/records",
        Some(&admin),
        Some(json!({ "data": { "Name": "FLS admin", "email": "a@b.test", "phone": "1", "status": "activo" } })),
    )
    .await;
    made.assert_status(201);
    assert_eq!(made.body["data"]["phone"], "1", "{}", made.body);
    assert_eq!(made.body["data"]["Name"], "FLS admin");
    let schema = call(
        Method::GET,
        &host,
        "/api/v1/objects/Product/schema",
        Some(&admin),
        None,
    )
    .await;
    let fields = editable_map(&schema);
    assert!(fields.len() >= 12, "{fields:?}");
    assert!(fields.iter().all(|(_, editable)| *editable));
}

// ── The matrix: none / read / edit on a field × every surface ────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_surface_follows_the_field_level_none_read_edit() {
    let fx = fixture().await;
    for level in ["none", "read", "edit"] {
        let (can_read, can_edit) = (level != "none", level == "edit");
        // A (text) and Qty (indexed number) get the level; Name is always editable.
        let levels = [("Name", "edit"), ("A", level), ("Qty", level)];
        let actions = ["read", "create", "edit", "view_all", "modify_all"];
        let t = user(&fx, &actions, &levels).await;
        let ctx = format!("level {level}");
        let got = get(&fx.host, &t, &fx.obj, &fx.record).await;
        assert_eq!(got.body["data"].get("A").is_some(), can_read, "{ctx} GET");
        let item = list(&fx, &t, "").await.body["items"][0]["data"].clone();
        assert_eq!(item.get("Qty").is_some(), can_read, "{ctx} list projection");
        let by_filter = list(&fx, &t, &qs(&[("filter[A]", "alpha")])).await;
        assert_eq!(
            by_filter.status == 200,
            can_read,
            "{ctx} filter: {}",
            by_filter.body
        );
        let by_sort = list(&fx, &t, "?sort=Qty").await;
        assert_eq!(
            by_sort.status == 200,
            can_read,
            "{ctx} sort: {}",
            by_sort.body
        );
        let found = list(&fx, &t, "?q=alpha").await;
        assert_eq!(
            found.body["items"].as_array().unwrap().len(),
            usize::from(can_read),
            "{ctx} q"
        );
        let made = create(&fx.host, &t, &fx.obj, json!({ "Name": "M", "A": "x" })).await;
        assert_eq!(made.status == 201, can_edit, "{ctx} create: {}", made.body);
        let patched = patch(&fx.host, &t, &fx.obj, &fx.record, json!({ "A": "alpha" })).await;
        assert_eq!(
            patched.status == 200,
            can_edit,
            "{ctx} patch: {}",
            patched.body
        );
        let flags = editable_map(&schema_of(&fx, &t).await);
        let a = flags.iter().find(|(n, _)| n == "A__c");
        assert_eq!(
            a.map(|(_, e)| *e),
            can_read.then_some(can_edit),
            "{ctx} schema"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_grant_on_the_stored_name_counts_like_one_on_the_payload_key() {
    let fx = fixture().await;
    // TS grants may name `A__c` or `A`; both address the same field.
    let t = user(
        &fx,
        &["read", "edit", "view_all", "modify_all"],
        &[("Name__c", "edit"), ("A__c", "read")],
    )
    .await;
    let got = get(&fx.host, &t, &fx.obj, &fx.record).await;
    assert_eq!(keys(&got.body["data"]), ["A", "Name"], "{}", got.body);
    let res = patch(&fx.host, &t, &fx.obj, &fx.record, json!({ "Name": "N3" })).await;
    res.assert_status(200);
    assert_forbidden(
        &patch(&fx.host, &t, &fx.obj, &fx.record, json!({ "A": "q" })).await,
        &["/data/A"],
    );
}

// ── T26 ──────────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn name_is_always_readable_but_writing_it_needs_the_grant() {
    let fx = fixture().await;
    // Object read + edit, A read, no grant at all on Name (Salesforce: the record name is always
    // visible to whoever reaches the record).
    let t = user(&fx, &["read", "edit", "view_all"], &[("A", "read")]).await;
    let got = get(&fx.host, &t, &fx.obj, &fx.record).await;
    got.assert_status(200);
    assert_eq!(keys(&got.body["data"]), ["A", "Name"], "{}", got.body);
    let page = list(&fx, &t, "?filter[Name]=Rec&q=Rec&fields=Name").await;
    page.assert_status(200);
    let items = page.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{}", page.body);
    assert_eq!(keys(&items[0]["data"]), ["Name"], "{}", page.body);
    let map = editable_map(&schema_of(&fx, &t).await);
    assert!(map.contains(&("Name__c".to_string(), false)), "{map:?}");
    let res = patch(&fx.host, &t, &fx.obj, &fx.record, json!({ "Name": "X" })).await;
    assert_forbidden(&res, &["/data/Name"]);
    assert_eq!(stored_data(&fx, &fx.record).await["Name"], "Rec");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_schema_needs_read_on_the_object_like_the_records() {
    let fx = fixture().await;
    let blind = new_user(&fx.host, &fx.admin).await;
    schema_of(&fx, &blind)
        .await
        .assert_problem(403, "FORBIDDEN");
    list(&fx, &blind, "").await.assert_problem(403, "FORBIDDEN");
    // Field grants alone do not open the schema; the object grant does.
    let fields_only = user(&fx, &[], &[("A", "edit")]).await;
    schema_of(&fx, &fields_only)
        .await
        .assert_problem(403, "FORBIDDEN");
    let reader = user(&fx, &["read"], &[]).await;
    let map = editable_map(&schema_of(&fx, &reader).await);
    assert_eq!(
        map,
        [("Name__c".to_string(), false)],
        "only the record name"
    );
    // An administrator without any grant on the object still reads its metadata.
    let set_admin = new_user(&fx.host, &fx.admin).await;
    grant(
        &fx.host,
        &fx.admin,
        &set_admin,
        &["setup:manage".to_string()],
    )
    .await;
    schema_of(&fx, &set_admin).await.assert_status(200);
    list(&fx, &set_admin, "")
        .await
        .assert_problem(403, "FORBIDDEN");
    // Unknown and inactive objects keep their 404 before the capability check.
    let path = "/api/v1/objects/Nope__c/schema";
    call(Method::GET, &fx.host, path, Some(&blind), None)
        .await
        .assert_problem(404, "OBJECT_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_manager_only_through_a_group_gets_new_fields_by_default() {
    let fx = fixture().await;
    let key = base("grp-admin-set-");
    let grants = json!(["setup:manage", format!("{}:read", resource(&fx.obj))]);
    let body = json!({ "key": key, "label": "Group admin set", "grants": grants });
    call(
        Method::POST,
        &fx.host,
        "/api/v1/permission-sets",
        Some(&fx.admin),
        Some(body),
    )
    .await
    .assert_status(201);
    let group = base("grp-admin-");
    let body = json!({ "key": group, "label": "Admins", "initialSets": [key] });
    call(
        Method::POST,
        &fx.host,
        "/api/v1/permission-set-groups",
        Some(&fx.admin),
        Some(body),
    )
    .await
    .assert_status(201);
    let member = new_user(&fx.host, &fx.admin).await;
    let path = format!(
        "/api/v1/users/{}/permission-set-groups/{group}",
        sub(&member)
    );
    let joined = call(
        Method::POST,
        &fx.host,
        &path,
        Some(&fx.admin),
        Some(json!({})),
    )
    .await;
    assert!(joined.status.is_success(), "{}", joined.body);

    let id = fx.obj["id"].as_str().unwrap();
    let field = json!({ "apiName": "Late", "label": "Late", "kind": "text", "config": {} });
    let path = format!("{ADMIN_PATH}/objects/{id}/fields");
    call(Method::POST, &fx.host, &path, Some(&fx.admin), Some(field))
        .await
        .assert_status(201);
    let map = editable_map(&schema_of(&fx, &member).await);
    assert!(map.contains(&("Late__c".to_string(), true)), "{map:?}");
}

// ── T28 ──────────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_schema_hides_whether_an_object_is_inactive_from_callers_without_access() {
    let fx = fixture().await;
    let blind = new_user(&fx.host, &fx.admin).await;
    let reader = user(&fx, &["read"], &[]).await;
    let schema = format!("/api/v1/objects/{}/schema", stored(&fx.obj));
    let get_schema = |t: String, path: String| {
        let host = fx.host.clone();
        async move { call(Method::GET, &host, &path, Some(&t), None).await }
    };
    // Unknown objects: 404 for everybody (no capability to check).
    get_schema(blind.clone(), "/api/v1/objects/Nope__c/schema".into())
        .await
        .assert_problem(404, "OBJECT_NOT_FOUND");
    get_schema(blind.clone(), schema.clone())
        .await
        .assert_problem(403, "FORBIDDEN");

    let id = fx.obj["id"].as_str().unwrap();
    let disable = format!("{ADMIN_PATH}/objects/{id}/disable");
    call(Method::POST, &fx.host, &disable, Some(&fx.admin), None)
        .await
        .assert_status(204);
    // Inactive: the same 403 as an active object for a caller without access; the inactive code
    // only for callers with access, and `includeInactive` still describes it.
    get_schema(blind.clone(), schema.clone())
        .await
        .assert_problem(403, "FORBIDDEN");
    get_schema(reader.clone(), schema.clone())
        .await
        .assert_problem(404, "OBJECT_INACTIVE");
    get_schema(fx.admin.clone(), schema.clone())
        .await
        .assert_problem(404, "OBJECT_INACTIVE");
    get_schema(reader.clone(), format!("{schema}?includeInactive=true"))
        .await
        .assert_status(200);
    get_schema(blind, format!("{schema}?includeInactive=true"))
        .await
        .assert_problem(403, "FORBIDDEN");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_builtin_object_keeps_its_name_readable_and_its_other_fields_closed() {
    let host = host("acme");
    let admin = admin(&host).await;
    let path = "/api/v1/objects/Customer/records";
    let data = json!({ "data": { "Name": "T28 Customer", "email": "t28@b.test", "phone": "555-0128", "status": "activo" } });
    let made = call(Method::POST, &host, path, Some(&admin), Some(data)).await;
    made.assert_status(201);
    let id = id_of(&made);

    let t = new_user(&host, &admin).await;
    let grants = [
        "customers:read",
        "customers:edit",
        "customers:view_all",
        "customers.email:read",
    ];
    grant(&host, &admin, &t, &grants.map(String::from)).await;
    let one = format!("{path}/{id}");
    let got = call(Method::GET, &host, &one, Some(&t), None).await;
    got.assert_status(200);
    assert_eq!(keys(&got.body["data"]), ["Name", "email"], "{}", got.body);
    let query = format!("{path}?filter[phone]=555-0128");
    call(Method::GET, &host, &query, Some(&t), None)
        .await
        .assert_status(422);
    let query = format!("{path}?q=555-0128");
    let page = call(Method::GET, &host, &query, Some(&t), None).await;
    assert_eq!(page.body["items"], json!([]), "{}", page.body);
    let res = call(
        Method::PATCH,
        &host,
        &one,
        Some(&t),
        Some(json!({ "data": { "Name": "X" } })),
    )
    .await;
    assert_forbidden(&res, &["/data/Name"]);
    let after = call(Method::GET, &host, &one, Some(&admin), None).await;
    assert_eq!(after.body["data"]["Name"], "T28 Customer");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_name_of_an_invisible_record_never_leaks() {
    let fx = fixture().await;
    // Object read only (no view_all): the fixture record belongs to `full` and the object is
    // private by default.
    let t = user(&fx, &["read"], &[]).await;
    get(&fx.host, &t, &fx.obj, &fx.record)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    for query in ["?q=Rec", "?filter[Name]=Rec", "?fields=Name"] {
        let page = list(&fx, &t, query).await;
        page.assert_status(200);
        assert_eq!(page.body["items"], json!([]), "{query}: {}", page.body);
        // Positive control: the same query finds the record for its owner.
        let own = list(&fx, &fx.full, query).await;
        assert_eq!(
            own.body["items"].as_array().map(Vec::len),
            Some(1),
            "{query}: {}",
            own.body
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_view_may_name_the_record_name_without_a_field_grant() {
    let fx = fixture().await;
    let t = user(&fx, &["read"], &[]).await;
    let path = format!("/api/v1/objects/{}/views", stored(&fx.obj));
    let body = json!({
        "columns": ["Name"],
        "sort": [{ "field": "Name", "direction": "asc" }],
        "filters": [{ "field": "Name", "operator": "eq", "value": "Rec" }]
    });
    let made = call(Method::POST, &fx.host, &path, Some(&t), Some(body)).await;
    made.assert_status(201);
    assert_eq!(made.body["columns"], json!(["Name"]));
    let other = json!({ "columns": ["A"] });
    call(Method::POST, &fx.host, &path, Some(&t), Some(other))
        .await
        .assert_problem(422, "VIEW_FIELD_UNKNOWN");
}

// ── T29 ──────────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_new_object_gives_every_administrator_set_full_access_and_nobody_else() {
    let host = host("acme");
    let admin = admin(&host).await;
    // A second administrator through its own set, and a user without setup:manage.
    let other_admin = new_user(&host, &admin).await;
    grant(&host, &admin, &other_admin, &["setup:manage".to_string()]).await;
    let plain = new_user(&host, &admin).await;
    let obj = object(&host, &admin, &[]).await;

    for t in [&admin, &other_admin] {
        let made = create(&host, t, &obj, json!({ "Name": "Mine" })).await;
        made.assert_status(201);
        let id = id_of(&made);
        patch(&host, t, &obj, &id, json!({ "Name": "Edited" }))
            .await
            .assert_status(200);
        let page = call(Method::GET, &host, &records(&obj), Some(t), None).await;
        page.assert_status(200);
        action(&host, t, &obj, &id, "delete")
            .await
            .assert_status(204);
    }
    // view_all/modify_all: an administrator reaches a record another administrator owns.
    let theirs = id_of(&create(&host, &other_admin, &obj, json!({ "Name": "Theirs" })).await);
    get(&host, &admin, &obj, &theirs).await.assert_status(200);
    patch(&host, &admin, &obj, &theirs, json!({ "Name": "Both" }))
        .await
        .assert_status(200);
    // No grant for a user without setup:manage, and none for a set that gains it later.
    call(Method::GET, &host, &records(&obj), Some(&plain), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    let late = new_user(&host, &admin).await;
    let before = object(&host, &admin, &[]).await;
    grant(&host, &admin, &late, &["setup:manage".to_string()]).await;
    call(Method::GET, &host, &records(&before), Some(&late), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    call(Method::GET, &host, &records(&obj), Some(&late), None)
        .await
        .assert_problem(403, "FORBIDDEN");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_group_sourced_administrator_gets_new_objects_and_a_failed_create_grants_nothing() {
    let host = host("acme");
    let admin = admin(&host).await;
    let key = base("t30-grp-admin-set-");
    let body = json!({ "key": key, "label": "Group admin set", "grants": ["setup:manage"] });
    call(
        Method::POST,
        &host,
        "/api/v1/permission-sets",
        Some(&admin),
        Some(body),
    )
    .await
    .assert_status(201);
    let group = base("t30-grp-admin-");
    let body = json!({ "key": group, "label": "Admins", "initialSets": [key] });
    call(
        Method::POST,
        &host,
        "/api/v1/permission-set-groups",
        Some(&admin),
        Some(body),
    )
    .await
    .assert_status(201);
    let member = new_user(&host, &admin).await;
    let path = format!(
        "/api/v1/users/{}/permission-set-groups/{group}",
        sub(&member)
    );
    let joined = call(Method::POST, &host, &path, Some(&admin), Some(json!({}))).await;
    assert!(joined.status.is_success(), "{}", joined.body);

    let obj = object(&host, &admin, &[]).await;
    let theirs = id_of(&create(&host, &admin, &obj, json!({ "Name": "Admin's" })).await);
    // view_all / modify_all through the group's component set.
    get(&host, &member, &obj, &theirs).await.assert_status(200);
    patch(&host, &member, &obj, &theirs, json!({ "Name": "Member" }))
        .await
        .assert_status(200);

    // A refused create (duplicate api name) writes no grant row at all.
    // Only this object's grants (other tests create objects concurrently).
    let res = resource(&obj);
    let count = || async {
        sqlx::query_scalar::<_, String>(
            "SELECT coalesce(string_agg(id::text || ':' || actions_mask, ',' ORDER BY id), '') \
             FROM permission_set_grants WHERE resource_key = $1 OR resource_key LIKE $1 || '.%'",
        )
        .bind(&res)
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };
    let before = count().await;
    let dup = json!({ "apiName": stored(&obj).trim_end_matches("__c"), "label": "Dup", "pluralLabel": "Dups" });
    let path = format!("{ADMIN_PATH}/objects");
    call(Method::POST, &host, &path, Some(&admin), Some(dup))
        .await
        .assert_problem(409, "OBJECT_ALREADY_EXISTS");
    assert_eq!(count().await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_description_of_a_standard_object_says_nothing_of_an_unreadable_field() {
    let host = host("acme");
    let admin = admin(&host).await;
    let t = new_user(&host, &admin).await;
    let grants = [
        "products:read",
        "products.stock:read",
        "products.priceCents:edit",
    ];
    grant(&host, &admin, &t, &grants.map(String::from)).await;
    let path = "/api/v1/objects/Product/schema";
    let res = call(Method::GET, &host, path, Some(&t), None).await;
    let body = res.assert_status(200).body.to_string();
    let fields = res.body["fields"]["items"].as_array().unwrap();
    let said: Vec<_> = fields
        .iter()
        .map(|f| {
            (
                f["apiName"].as_str().unwrap(),
                f["editable"] == true,
                f["systemFilled"].as_str(),
                f["section"]["key"].as_str(),
            )
        })
        .collect();
    // Who fills a field and who may edit it are two different things.
    assert_eq!(
        said,
        [
            ("Name", false, None, Some("general")),
            ("priceCents", true, None, Some("precio_costo")),
            ("stock", false, Some("afterCreate"), Some("stock")),
        ]
    );
    for hidden in [
        "familyId",
        "Grupo del catálogo",
        "imageKeys",
        "presentacion",
    ] {
        assert!(!body.contains(hidden), "{hidden}: {body}");
    }
}
