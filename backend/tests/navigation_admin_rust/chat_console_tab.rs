//! The Sellium chat console tab needs the read tool on top of its tab grant (S3): visibility grant
//! AND module licence AND `tool.chat-console-read:execute`. Other tabs only need their own grant.

use super::*;
use vantegrate_core_types::chat::TOOL_READ;

async fn sellium_tabs(t: &str) -> Vec<String> {
    nav(t)
        .await
        .into_iter()
        .find(|(app, _)| app == "sellium")
        .map(|(_, tabs)| tabs)
        .unwrap_or_default()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn chat_console_tab_needs_the_read_tool_besides_its_tab_grant() {
    sweep().await;
    let admin = admin().await;
    let tool = format!("tool.{TOOL_READ}:execute");
    let with_tool = new_user(&admin).await;
    grant(
        &admin,
        &with_tool,
        &[
            "app.sellium:visible",
            "tab.sellium.chat-console:visible",
            "tab.sellium.panel:visible",
            &tool,
        ],
    )
    .await;
    let without_tool = new_user(&admin).await;
    grant(
        &admin,
        &without_tool,
        &[
            "app.sellium:visible",
            "tab.sellium.chat-console:visible",
            "tab.sellium.panel:visible",
        ],
    )
    .await;
    let tool_only = new_user(&admin).await;
    grant(&admin, &tool_only, &["app.sellium:visible", &tool]).await;

    assert_eq!(
        sellium_tabs(&with_tool).await,
        ["panel", "chat-console"],
        "tab grant + read tool"
    );
    assert_eq!(
        sellium_tabs(&without_tool).await,
        ["panel"],
        "tab grant without the read tool"
    );
    assert!(
        sellium_tabs(&tool_only).await.is_empty(),
        "the read tool without the tab grant"
    );
    sweep().await;
}
