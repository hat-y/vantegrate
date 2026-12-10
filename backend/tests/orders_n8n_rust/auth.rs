//! The provider gate on both routes: bearer then HMAC, 401 `PROVIDER_UNAUTHORIZED`, nothing
//! stored, and the licence (403 `MODULE_NOT_LICENSED`) answered before the body is read.

use super::*;

async fn product_for_gate(host: &str, t: &str) -> (String, String, Value, Value) {
    let (p, c) = (product(host, t, 5, 100).await, customer(host, t).await);
    let from = json!({ "customerId": c, "items": [{ "productId": p, "qty": 1 }] });
    let preview = json!({ "items": [{ "productId": p, "qty": 1 }] });
    (p, c, from, preview)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_call_without_or_with_a_wrong_credential_is_401_and_stores_nothing() {
    let host = acme();
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let (_p, _c, from, preview) = product_for_gate(&host, &t).await;
    let before = footprint("acme").await;
    for (path, body) in [(FROM_AGENT, &from), (PREVIEW, &preview)] {
        let bytes = serde_json::to_vec(body).unwrap();
        let good = gate_headers(&bytes, Some(&agent));
        let no_token: Vec<_> = good
            .iter()
            .filter(|(k, _)| *k != "authorization")
            .cloned()
            .collect();
        let wrong_token: Vec<_> = good
            .iter()
            .map(|(k, v)| match *k {
                "authorization" => (*k, "Bearer not-the-provider-token-000000000".to_string()),
                _ => (*k, v.clone()),
            })
            .collect();
        let no_signature: Vec<_> = good
            .iter()
            .filter(|(k, _)| !k.starts_with("x-webhook"))
            .cloned()
            .collect();
        let other_body = gate_headers(b"{}", Some(&agent));
        for headers in [Vec::new(), no_token, wrong_token, no_signature, other_body] {
            let res = send(Method::POST, &host, path, &headers, Some(bytes.clone())).await;
            res.assert_problem(401, "PROVIDER_UNAUTHORIZED");
        }
    }
    assert_eq!(
        footprint("acme").await,
        before,
        "a refused call writes nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_user_jwt_is_not_a_provider_credential() {
    let host = acme();
    let t = admin(&host).await;
    let (_p, _c, from, preview) = product_for_gate(&host, &t).await;
    for (path, body) in [(FROM_AGENT, from), (PREVIEW, preview)] {
        let bytes = serde_json::to_vec(&body).unwrap();
        let headers = [("authorization", format!("Bearer {t}"))];
        let res = send(Method::POST, &host, path, &headers, Some(bytes)).await;
        res.assert_problem(401, "PROVIDER_UNAUTHORIZED");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_valid_bearer_and_hmac_signature_reaches_both_handlers() {
    let host = acme();
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let (_p, _c, from, preview) = product_for_gate(&host, &t).await;
    n8n(&host, PREVIEW, &preview, None).await.assert_status(200);
    n8n(&host, FROM_AGENT, &from, Some(&agent))
        .await
        .assert_status(201);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_tenant_without_the_sellium_orders_licence_gets_403_before_any_write() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "sellium-orders");
    let (acme_host, globex_host) = (acme(), globex());
    set_orders_licence("globex", true).await;
    let gt = admin(&globex_host).await;
    let agent = new_user(&globex_host, &gt).await;
    let (_p, _c, from, preview) = product_for_gate(&globex_host, &gt).await;
    let before = footprint("globex").await;
    set_orders_licence("globex", false).await;
    let from_res = n8n(&globex_host, FROM_AGENT, &from, Some(&agent)).await;
    let preview_res = n8n(&globex_host, PREVIEW, &preview, None).await;
    // Even a body that would be a 400 is refused for the licence first.
    let empty = n8n(&globex_host, FROM_AGENT, &json!({}), Some(&agent)).await;
    // The licence of one tenant is not another's: acme still works.
    let at = admin(&acme_host).await;
    let (_p2, _c2, _f2, acme_preview) = product_for_gate(&acme_host, &at).await;
    let acme_res = n8n(&acme_host, PREVIEW, &acme_preview, None).await;
    let after = footprint("globex").await;
    set_orders_licence("globex", true).await;
    for res in [&from_res, &preview_res, &empty] {
        res.assert_problem(403, "MODULE_NOT_LICENSED");
        assert_eq!(
            res.body["detail"],
            "El módulo 'sellium-orders' no está habilitado para esta empresa"
        );
    }
    acme_res.assert_status(200);
    assert_eq!(after, before, "nothing stored for an unlicensed tenant");
    n8n(&globex_host, PREVIEW, &preview, None)
        .await
        .assert_status(200);
}
