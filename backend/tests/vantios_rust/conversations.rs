//! The user's own conversations (S17, T20): rename, delete one and delete the whole history,
//! only the owner's, behind the VantiOS gate. A deleted conversation disappears from the list,
//! the read, the replay and the pending actions, and its pending actions can no longer be
//! confirmed. The physical removal is the retention job (`rls_isolation::vantios_retention`).

use super::*;

const AI: &str = "/api/v1/ai";

async fn titled_thread(token: &str, title: &str) -> String {
    let id = new_thread(&env("TENANCY_BASE_URL"), ACME, token, None).await;
    sqlx::query("UPDATE ai_threads SET title = $2 WHERE id = $1")
        .bind(Uuid::parse_str(&id).unwrap())
        .bind(title)
        .execute(&sql().await)
        .await
        .unwrap();
    id
}

async fn titles(token: &str) -> Vec<String> {
    let res = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads"),
        Some(token),
        None,
    )
    .await;
    res.assert_status(200);
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["title"].as_str().unwrap().to_string())
        .collect()
}

async fn pending(token: &str) -> Res {
    call(
        Method::GET,
        ACME,
        &format!("{AI}/actions/pending"),
        Some(token),
        None,
    )
    .await
}

async fn rename(token: &str, id: &str, title: &str) -> Res {
    call(
        Method::PATCH,
        ACME,
        &format!("{AI}/threads/{id}"),
        Some(token),
        Some(json!({ "title": title })),
    )
    .await
}

async fn delete(token: &str, path: &str) -> Res {
    call(
        Method::DELETE,
        ACME,
        &format!("{AI}{path}"),
        Some(token),
        None,
    )
    .await
}

async fn deleted_at_is_set(id: &str) -> bool {
    sqlx::query_scalar("SELECT deleted_at IS NOT NULL FROM ai_threads WHERE id = $1")
        .bind(Uuid::parse_str(id).unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_owner_renames_a_conversation_and_the_name_is_validated() {
    let token = user_with(&[]).await;
    let id = titled_thread(&token, "Original").await;
    let ok = rename(&token, &id, "  Cierre de mes  ").await;
    ok.assert_status(200);
    assert_eq!(ok.body["title"], "Cierre de mes");
    assert_eq!(titles(&token).await, ["Cierre de mes"]);
    let detail = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{id}"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(detail.body["title"], "Cierre de mes");

    let longest = "ñ".repeat(120);
    rename(&token, &id, &longest).await.assert_status(200);
    for bad in ["", "   ", &"a".repeat(121)] {
        let res = rename(&token, &id, bad).await;
        res.assert_status(400);
        assert_eq!(res.body["errors"][0]["pointer"], "/title", "{}", res.body);
    }
    assert_eq!(
        titles(&token).await,
        [longest],
        "a refused name changes nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_the_owner_can_rename_or_delete_and_the_vantios_gate_applies() {
    let owner = user_with(&[]).await;
    let other = user_with(&[]).await;
    let id = titled_thread(&owner, "Mía").await;
    rename(&other, &id, "Robada").await.assert_status(404);
    delete(&other, &format!("/threads/{id}"))
        .await
        .assert_status(404);
    assert_eq!(titles(&owner).await, ["Mía"]);
    assert!(!deleted_at_is_set(&id).await);
    let unknown = Uuid::now_v7();
    rename(&owner, &unknown.to_string(), "x")
        .await
        .assert_status(404);
    delete(&owner, &format!("/threads/{unknown}"))
        .await
        .assert_status(404);

    let no_grant = user_with_exact(&["arconte_documents:read".to_string()]).await;
    rename(&no_grant, &id, "x").await.assert_status(403);
    delete(&no_grant, &format!("/threads/{id}"))
        .await
        .assert_status(403);
    delete(&no_grant, "/threads").await.assert_status(403);
    assert_eq!(titles(&owner).await, ["Mía"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_deleted_conversation_vanishes_and_its_pending_action_cannot_be_confirmed() {
    let token = user_with(&[]).await;
    let id = titled_thread(&token, "Para borrar").await;
    let keep = titled_thread(&token, "Para quedarse").await;
    let pool = sql().await;
    let action = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO ai_pending_actions (id, tenant_id, thread_id, user_id, tool_name, payload, \
            title, summary, expires_at) \
         SELECT $1, t.tenant_id, t.id, t.user_id, 'records.delete', '{}'::jsonb, 'Borrar', '', \
            now() + interval '1 hour' FROM ai_threads t WHERE t.id = $2",
    )
    .bind(action)
    .bind(Uuid::parse_str(&id).unwrap())
    .execute(&pool)
    .await
    .unwrap();
    let run = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO ai_run_events (id, tenant_id, thread_id, run_id, seq, event, payload) \
         SELECT $1, t.tenant_id, t.id, $2, 1, 'RUN_FINISHED', '{}'::jsonb \
         FROM ai_threads t WHERE t.id = $3",
    )
    .bind(Uuid::now_v7())
    .bind(run)
    .bind(Uuid::parse_str(&id).unwrap())
    .execute(&pool)
    .await
    .unwrap();
    let replay = format!("{AI}/threads/{id}/runs/{run}");
    call(Method::GET, ACME, &replay, Some(&token), None)
        .await
        .assert_status(200);
    assert_eq!(pending(&token).await.body.as_array().unwrap().len(), 1);

    delete(&token, &format!("/threads/{id}"))
        .await
        .assert_status(204);
    assert!(
        deleted_at_is_set(&id).await,
        "soft delete: the job removes the row later"
    );
    assert_eq!(titles(&token).await, ["Para quedarse"]);
    for path in [format!("{AI}/threads/{id}"), replay] {
        let res = call(Method::GET, ACME, &path, Some(&token), None).await;
        res.assert_status(404);
    }
    let again = delete(&token, &format!("/threads/{id}")).await;
    again.assert_status(404);
    assert!(pending(&token).await.body.as_array().unwrap().is_empty());
    for verb in ["confirm", "reject"] {
        let res = call(
            Method::POST,
            ACME,
            &format!("{AI}/actions/{action}/{verb}"),
            Some(&token),
            None,
        )
        .await;
        res.assert_status(409);
        assert_eq!(res.body["code"], "AI_ACTION_NOT_PENDING", "{}", res.body);
    }
    let status: String = sqlx::query_scalar("SELECT status FROM ai_pending_actions WHERE id = $1")
        .bind(action)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "pending", "nothing was decided");
    assert!(!deleted_at_is_set(&keep).await);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn deleting_the_history_honours_the_tenant_setting_and_only_touches_the_callers() {
    let token = user_with(&[]).await;
    let neighbour = user_with(&[]).await;
    titled_thread(&token, "Uno").await;
    titled_thread(&token, "Dos").await;
    titled_thread(&neighbour, "Ajena").await;

    set_settings_history(false).await;
    let list = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(list.body["canDeleteHistory"], false);
    let refused = delete(&token, "/threads").await;
    refused.assert_status(403);
    assert_eq!(
        refused.body["detail"],
        "Tu organización no permite borrar el historial de VantiOS."
    );
    assert_eq!(
        titles(&token).await.len(),
        2,
        "a refused delete removes nothing"
    );

    set_settings_history(true).await;
    let list = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(list.body["canDeleteHistory"], true);
    delete(&token, "/threads").await.assert_status(204);
    assert!(titles(&token).await.is_empty());
    assert_eq!(titles(&neighbour).await, ["Ajena"]);
    delete(&token, "/threads").await.assert_status(204);
    reset_settings().await;
}

async fn set_settings_history(allowed: bool) {
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO ai_tenant_settings (tenant_id, users_can_delete_history) VALUES ($1, $2) \
         ON CONFLICT (tenant_id) DO UPDATE SET users_can_delete_history = $2",
    )
    .bind(tenant_id(&pool).await)
    .bind(allowed)
    .execute(&pool)
    .await
    .unwrap();
}
