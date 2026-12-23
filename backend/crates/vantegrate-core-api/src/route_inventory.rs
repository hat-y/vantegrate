//! S20: every route of Sellium and Arconte that changes something is listed, with what lets a
//! person through, in `backend/tests/fixtures/sellium_arconte_routes.txt`. Axum cannot enumerate
//! a router, so the routes are read from the sources that declare them: a new one, in a listed
//! file or in a file nobody classified, fails here. The listed ones are called against a running
//! server by `orders_rust::read_only`.

use std::collections::BTreeSet;
use std::path::Path;

const LISTED: &str = include_str!("../../../tests/fixtures/sellium_arconte_routes.txt");

/// The files that declare routes of Sellium and Arconte, with where their router is mounted.
const SCOPED: &[(&str, &str)] = &[
    ("arconte.rs", "/api/v1/arconte"),
    ("arconte_documents.rs", "/api/v1/arconte"),
    ("assistant_runtime.rs", ""),
    ("catalog.rs", ""),
    (
        "channel_integrations.rs",
        "/api/v1/admin/integrations/channels",
    ),
    ("chat_console.rs", ""),
    ("chat_folders_admin.rs", ""),
    ("chat_provider.rs", ""),
    ("chat_summary.rs", ""),
    ("chat_web.rs", ""),
    ("customers_agent.rs", ""),
    ("duplicates.rs", "/api/v1/sellium"),
    ("email_intake.rs", ""),
    ("email_mailboxes.rs", "/api/v1/admin/email-mailboxes"),
    ("media.rs", ""),
    ("meta_webhook.rs", ""),
    ("objects.rs", "/api/v1/objects"),
    ("orders_n8n.rs", "/api/v1/n8n/orders"),
    ("records.rs", "/api/v1/objects"),
    ("sellium_panel.rs", "/api/v1/sellium"),
    ("sellium_stock.rs", "/api/v1/sellium"),
    ("settings.rs", "/api/v1/admin/settings"),
    ("sharing.rs", "/api/v1/objects"),
    ("sharing_rules.rs", "/api/v1/objects"),
    ("views.rs", "/api/v1/objects"),
];

/// The rest of the platform (identity, permissions, Setup of the platform, VantiOS, health).
const PLATFORM: &[&str] = &[
    "app.rs",
    "auth.rs",
    "custom_fields.rs",
    "custom_objects.rs",
    "external_credentials.rs",
    "groups.rs",
    "login_as.rs",
    "muting.rs",
    "navigation.rs",
    "navigation_admin.rs",
    "onboarding.rs",
    "permission_sets.rs",
    "profile.rs",
    "roles.rs",
    "user_photos.rs",
    "users.rs",
    "vantios.rs",
    "vantios/admin.rs",
];

const KINDS: [&str; 6] = ["grant", "owner", "open", "provider", "signature", "public"];

/// The text of the first argument of `.route(` resolved to the path it declares.
fn path_of(source: &str, argument: &str) -> String {
    let value_of = |name: &str| {
        let after = [
            format!("const {name}: &str = \""),
            format!("let {name} = \""),
        ]
        .iter()
        .find_map(|start| source.split_once(start.as_str()).map(|(_, rest)| rest));
        let value = after.and_then(|rest| rest.split_once('"'));
        value
            .unwrap_or_else(|| panic!("cannot read the route path `{argument}`"))
            .0
            .to_string()
    };
    let argument = argument.trim();
    if let Some(literal) = argument.strip_prefix('"') {
        return literal.trim_end_matches('"').to_string();
    }
    if let Some(rest) = argument.strip_prefix("&format!(\"{base}") {
        let tail = rest.split_once('"').expect("end of the format string").0;
        return value_of("base") + &tail.replace("{{", "{").replace("}}", "}");
    }
    value_of(argument)
}

/// `(METHOD, path)` of every route of `source` that is not a plain read.
fn changing_routes(source: &str, prefix: &str) -> Vec<(String, String)> {
    let code = source.split("#[cfg(test)]\nmod ").next().unwrap_or(source);
    for other in [".route_service(", ".nest_service("] {
        assert!(!code.contains(other), "`{other}` hides its methods");
    }
    let mut routes = Vec::new();
    for call in code.split(".route(").skip(1) {
        let (mut depth, mut end, mut comma) = (1, 0, None);
        for (i, c) in call.char_indices() {
            match c {
                '(' => depth += 1,
                ')' => depth -= 1,
                ',' if depth == 1 && comma.is_none() => comma = Some(i),
                _ => {}
            }
            if depth == 0 {
                end = i;
                break;
            }
        }
        let comma = comma.expect("a route has a path and its methods");
        let (argument, methods) = (&call[..comma], &call[comma + 1..end]);
        let path = path_of(source, argument);
        let path = format!("{prefix}{}", if path == "/" { "" } else { &path });
        let words: Vec<&str> = methods
            .split('(')
            .filter_map(|before| {
                before
                    .rsplit(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                    .next()
            })
            .collect();
        for word in &words {
            assert!(!["any", "on"].contains(word), "{path}: name its methods");
        }
        for method in ["post", "put", "patch", "delete"] {
            if words.contains(&method) {
                routes.push((method.to_uppercase(), path.clone()));
            }
        }
    }
    routes
}

fn listed() -> BTreeSet<(String, String)> {
    let mut out = BTreeSet::new();
    for line in LISTED.lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let [method, path, kind, ..] = parts.as_slice() else {
            panic!("METHOD PATH KIND text: {line}");
        };
        assert!(KINDS.contains(kind), "unknown kind: {line}");
        assert!(
            parts.len() > 3 || matches!(*kind, "provider" | "signature" | "public"),
            "say what lets a person through: {line}"
        );
        assert!(
            out.insert(((*method).to_string(), (*path).to_string())),
            "listed twice: {line}"
        );
    }
    out
}

#[test]
fn every_changing_route_of_sellium_and_arconte_is_listed_with_its_grant() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    for dir in ["", "vantios"] {
        for entry in std::fs::read_dir(src.join(dir)).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|x| x == "rs") {
                let name = path.strip_prefix(&src).unwrap().to_string_lossy();
                files.push((name.into_owned(), std::fs::read_to_string(&path).unwrap()));
            }
        }
    }
    let mut found = BTreeSet::new();
    for (name, source) in &files {
        if name == "route_inventory.rs" || !source.contains(".route(") {
            continue;
        }
        match SCOPED.iter().find(|(file, _)| file == name) {
            Some((_, prefix)) => found.extend(changing_routes(source, prefix)),
            None => assert!(
                PLATFORM.contains(&name.as_str()),
                "{name} declares routes: add it to SCOPED (Sellium, Arconte) or PLATFORM"
            ),
        }
    }
    let listed = listed();
    let missing: Vec<_> = found.difference(&listed).collect();
    let gone: Vec<_> = listed.difference(&found).collect();
    assert!(missing.is_empty(), "not listed with a grant: {missing:?}");
    assert!(gone.is_empty(), "listed but not declared: {gone:?}");
}

#[test]
fn the_reader_of_the_sources_sees_every_way_a_route_is_written() {
    let source = r#"
        const HOOK: &str = "/hook";
        let base = "/base";
        Router::new()
            .route("/a", get(read).post(write))
            .route("/", delete(remove))
            .route(HOOK, post(receive).layer(limit(1)))
            .route(
                &format!("{base}/{{id}}/x"),
                axum::routing::put(replace).patch(update),
            )
            .route("/only-read", get(read))
    "#;
    let found: Vec<String> = changing_routes(source, "/p")
        .into_iter()
        .map(|(method, path)| format!("{method} {path}"))
        .collect();
    assert_eq!(
        found,
        [
            "POST /p/a",
            "DELETE /p",
            "POST /p/hook",
            "PUT /p/base/{id}/x",
            "PATCH /p/base/{id}/x",
        ]
    );
}
