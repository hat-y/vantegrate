//! VantiOS permissions (T7, S4): every `/api/v1/ai/*` route needs the tenant's `vantios` licence
//! AND the user's `tool.vantios:execute`, checked before any data is read. `/me` lists the four
//! VantiOS tool grants for the administrator.

#[path = "sellium.rs"]
mod sellium;

use super::*;

const AI: &str = "/api/v1/ai";

fn problem_code(res: &Res) -> &str {
    res.body["code"].as_str().unwrap_or_default()
}

async fn threads_of(user: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM ai_threads WHERE user_id = $1")
        .bind(user)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn without_the_vantios_grant_every_ai_route_is_a_403_before_any_data_is_touched() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let owner = admin().await;
    let thread = new_thread(&base_url, ACME, &owner, None).await;
    // Reads documents (so it is not an empty user) but may not use VantiOS.
    let token = user_with_exact(&["arconte_documents:read".to_string()]).await;
    let before = stub::count();

    let created = call(
        Method::POST,
        ACME,
        &format!("{AI}/threads"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(created.status, 403, "{}", created.body);
    assert_eq!(problem_code(&created), "FORBIDDEN");
    assert_eq!(
        created.body["detail"],
        "missing capability tool.vantios:execute"
    );
    assert_eq!(threads_of(sub(&token)).await, 0, "nothing was stored");

    // The owner's real thread answers 403, not 404: the gate runs before the lookup.
    let read = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{thread}"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(
        (read.status.as_u16(), problem_code(&read)),
        (403, "FORBIDDEN")
    );

    let run = post_run(&base_url, ACME, &token, &thread, "hola", None).await;
    assert_eq!(run.status(), 403);
    assert!(
        run.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("application/problem+json")
    );
    // An empty text would be a 400 once past the gate: the gate comes first.
    let blank = post_run(&base_url, ACME, &token, &thread, "   ", None).await;
    assert_eq!(blank.status(), 403);

    let replay = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{thread}/runs/{}", Uuid::now_v7()),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(
        (replay.status.as_u16(), problem_code(&replay)),
        (403, "FORBIDDEN")
    );

    for verb in ["confirm", "reject"] {
        let res = call(
            Method::POST,
            ACME,
            &format!("{AI}/actions/{}/{verb}", Uuid::now_v7()),
            Some(&token),
            None,
        )
        .await;
        assert_eq!(
            (res.status.as_u16(), problem_code(&res)),
            (403, "FORBIDDEN"),
            "{verb}"
        );
    }
    assert_eq!(stub::count(), before, "no model call was made");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn with_the_vantios_grant_the_same_user_creates_reads_and_runs() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let token = user_with_exact(&[USE.to_string()]).await;
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let read = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{thread}"),
        Some(&token),
        None,
    )
    .await;
    read.assert_status(200);
    let mut run = post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
    assert_eq!(run.status(), 200);
    let events = read_events(&mut run, |_| false).await;
    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
    // Another module-only grant does not stand in for it: only a rejected id is a 404 now.
    let unknown = call(
        Method::POST,
        ACME,
        &format!("{AI}/actions/{}/reject", Uuid::now_v7()),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(unknown.status, 404, "{}", unknown.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_tenant_without_the_licence_is_still_403_module_not_licensed_even_with_the_grant() {
    let pool = sql().await;
    let tenant = tenant_id(&pool).await;
    let token = admin().await;
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'")
        .bind(tenant)
        .execute(&pool)
        .await
        .unwrap();
    let created = call(
        Method::POST,
        ACME,
        &format!("{AI}/threads"),
        Some(&token),
        None,
    )
    .await;
    // Restore before asserting, so a failure cannot leave acme unlicensed.
    sqlx::query(
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'vantios') \
         ON CONFLICT DO NOTHING",
    )
    .bind(tenant)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(created.status, 403, "{}", created.body);
    assert_eq!(problem_code(&created), "MODULE_NOT_LICENSED");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn me_lists_the_four_vantios_grants_for_the_admin_and_only_the_held_ones_for_others() {
    let admin_me = call(
        Method::GET,
        ACME,
        "/api/v1/auth/me",
        Some(&admin().await),
        None,
    )
    .await;
    admin_me.assert_status(200);
    let perms: Vec<&str> = admin_me.body["user"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    for key in [
        "tool.vantios:execute",
        "tool.vantios-attachments:execute",
        "tool.vantios-voice:execute",
        "tool.vantios-usage:execute",
    ] {
        assert!(perms.contains(&key), "{key} missing from {perms:?}");
    }

    let user = user_with_exact(&[USE.to_string()]).await;
    let me = call(Method::GET, ACME, "/api/v1/auth/me", Some(&user), None).await;
    me.assert_status(200);
    let perms: Vec<&str> = me.body["user"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    assert_eq!(perms, ["tool.vantios:execute"]);
}

/// The tools each read grant opens (S6), spelled out here on purpose.
const READ_GROUPS: [(&str, &[&str]); 4] = [
    (
        "tool.vantios-arconte-read:execute",
        &[
            "arconte.list_docs",
            "arconte.get_doc",
            "arconte.insights",
            "arconte.purchase_prices",
            "arconte.analyze",
        ],
    ),
    (
        "tool.vantios-sellium-read:execute",
        &["sellium.panel", "sellium.sales"],
    ),
    (
        "tool.vantios-console-read:execute",
        &[
            "console.read_panel",
            "console.summarize_thread",
            "console.list_threads",
        ],
    ),
    (
        "tool.vantios-records-read:execute",
        &["records.list", "records.get", "meta.describe_object"],
    ),
];

/// What the screens allow (Arconte documents, the chat console, orders), so only the read grant
/// decides.
const SUMMARIZE: &str = "tool.chat-console-summarize:execute";
const SCREEN: [&str; 5] = [
    "app.arconte:visible",
    "arconte_documents:read",
    "tool.chat-console-read:execute",
    SUMMARIZE,
    "orders:read",
];

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_user_with_the_screen_capability_but_without_the_apps_read_grant_is_not_offered_its_tools()
 {
    use super::stats::{ask, offered, tool_event};
    let screen: Vec<String> = SCREEN.iter().map(|g| (*g).to_string()).collect();
    for (missing, hidden) in READ_GROUPS {
        // Every capability and every OTHER read grant, but not this one.
        let mut grants = vec![USE.to_string()];
        grants.extend(screen.iter().cloned());
        grants.extend(
            READ_GROUPS
                .iter()
                .map(|(g, _)| (*g).to_string())
                .filter(|g| g != missing),
        );
        let token = user_with_exact(&grants).await;
        let tools = offered(&token).await;
        for tool in hidden {
            assert!(
                !tools.iter().any(|t| t == tool),
                "{missing}: {tool} in {tools:?}"
            );
        }
        // The other groups are still offered: only this app was taken away.
        for (grant, others) in READ_GROUPS.iter().filter(|(g, _)| *g != missing) {
            for tool in *others {
                assert!(
                    tools.iter().any(|t| t == tool),
                    "{grant}: {tool} in {tools:?}"
                );
            }
        }
        // A model that calls a hidden tool anyway is refused and reads nothing.
        let asked = ask(&token, hidden[0], json!({})).await;
        assert_eq!(
            tool_event(&asked, "TOOL_CALL_RESULT").data["status"],
            "error"
        );
        assert!(asked.result.is_none(), "{}", asked.raw);

        // Contrast: the same person with the grant added gets the group back.
        grants.push(missing.to_string());
        let token = user_with_exact(&grants).await;
        let tools = offered(&token).await;
        for tool in hidden {
            assert!(
                tools.iter().any(|t| t == tool),
                "{missing} granted: {tool} in {tools:?}"
            );
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_read_grants_alone_offer_no_screen_tool_and_navigation_needs_none() {
    use super::stats::offered;
    let mut grants = vec![USE.to_string()];
    grants.extend(READ_GROUPS.iter().map(|(g, _)| (*g).to_string()));
    let tools = offered(&user_with_exact(&grants).await).await;
    for hidden in [
        "arconte.list_docs",
        "sellium.panel",
        "sellium.sales",
        "console.read_panel",
        "console.list_threads",
    ] {
        assert!(!tools.iter().any(|t| t == hidden), "{hidden} in {tools:?}");
    }
    // Navigation needs none of the four.
    let nav = offered(&user_with_exact(&[USE.to_string()]).await).await;
    assert!(nav.iter().any(|t| t == "nav.get_menu"), "{nav:?}");
    assert!(!nav.iter().any(|t| t == "records.list"), "{nav:?}");
}

/// The apps line of the context (layer 4) lists what THIS person can use: licensed and visible.
/// The Sellium console shown inside Arconte must not make "Sellium" appear for an Arconte-only user.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_apps_line_lists_only_the_apps_the_person_can_see() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let system_of = |grants: Vec<String>| {
        let base_url = base_url.clone();
        async move {
            let token = user_with_exact(&grants).await;
            let thread = new_thread(&base_url, ACME, &token, None).await;
            let before = stub::count();
            let mut res =
                post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
            read_events(&mut res, |_| false).await;
            stub::since(before)[0].context_text()
        }
    };
    let arconte_only = system_of(vec![
        USE.to_string(),
        "app.arconte:visible".to_string(),
        "tab.arconte.consola:visible".to_string(),
        "tool.chat-console-read:execute".to_string(),
    ])
    .await;
    assert!(
        arconte_only.contains("- Apps que esta persona puede usar: Arconte."),
        "{arconte_only}"
    );
    assert!(!arconte_only.contains("Sellium"), "{arconte_only}");
    assert!(!arconte_only.contains("Apps contratadas"), "{arconte_only}");

    let both = system_of(vec![
        USE.to_string(),
        "app.arconte:visible".to_string(),
        "app.sellium:visible".to_string(),
    ])
    .await;
    assert!(
        both.contains("- Apps que esta persona puede usar: Arconte, Sellium."),
        "{both}"
    );

    let none = system_of(vec![USE.to_string()]).await;
    assert!(!none.contains("Apps que esta persona puede usar"), "{none}");
}

/// Summarizing has its own grant in VantiOS too (sellium-records S20): reading the console lists
/// the conversations but brings none to summarize.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_conversation_is_summarized_in_vantios_only_with_the_summarize_grant() {
    use super::stats::{ask, offered, tool_event};
    let mut grants: Vec<String> = SCREEN
        .iter()
        .filter(|g| **g != SUMMARIZE)
        .map(|g| (*g).to_string())
        .collect();
    grants.extend([USE, "tool.vantios-console-read:execute"].map(String::from));
    let token = user_with_exact(&grants).await;
    let tools = offered(&token).await;
    assert!(
        tools.iter().any(|t| t == "console.list_threads"),
        "{tools:?}"
    );
    assert!(
        !tools.iter().any(|t| t == "console.summarize_thread"),
        "{tools:?}"
    );
    let asked = ask(&token, "console.summarize_thread", json!({})).await;
    assert_eq!(
        tool_event(&asked, "TOOL_CALL_RESULT").data["status"],
        "error"
    );
    assert!(asked.result.is_none(), "{}", asked.raw);
    grants.push(SUMMARIZE.to_string());
    let tools = offered(&user_with_exact(&grants).await).await;
    assert!(
        tools.iter().any(|t| t == "console.summarize_thread"),
        "{tools:?}"
    );
}
