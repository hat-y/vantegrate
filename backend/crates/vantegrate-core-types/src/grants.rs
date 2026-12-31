//! Grant encoding (S21, ADR-0002): a capability is stored as `(resource_type, resource_key,
//! actions_mask)` and travels to clients as `resource:action` strings (the TS key grammar).
//! This module is the single place that converts between the two; the database CHECKs
//! (migration 0006) repeat the per-type bit sets and are pinned to [`ResourceType::allowed`] by a
//! test against a real database.
//!
//! | resource_type | key grammar (string form)            | resource_key         | actions |
//! |---|---|---|---|
//! | `object` | `<object>:<action>`                     | `<object>`           | read, create, edit, delete, view_all, modify_all |
//! | `field`  | `<object>.<field>:<action>`             | `<object>.<field>`   | read, edit |
//! | `tab`    | `tab.<app>.<slug>:<action>`             | `<app>.<slug>`       | available, visible |
//! | `app`    | `app.<slug>:<action>`                   | `<slug>`             | hidden, visible |
//! | `setup`  | `setup:manage`                          | `setup`              | manage |
//! | `tool`   | `tool.<name>:execute`                   | `<name>`             | execute |
//!
//! The reserved first segments `tab`, `app`, `tool` and `setup` can never be object names. The TS
//! baseline's `<object>:write` meant create + edit: it is accepted when parsing an object grant
//! (as those two bits) and never produced when rendering.

use std::collections::BTreeMap;
use std::fmt;

/// One action bit. The numeric values are stored in `actions_mask`: never renumber them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Action {
    Read,
    Create,
    Edit,
    Delete,
    ViewAll,
    ModifyAll,
    Available,
    Visible,
    Hidden,
    Manage,
    Execute,
}

impl Action {
    pub const ALL: [Action; 11] = [
        Action::Read,
        Action::Create,
        Action::Edit,
        Action::Delete,
        Action::ViewAll,
        Action::ModifyAll,
        Action::Available,
        Action::Visible,
        Action::Hidden,
        Action::Manage,
        Action::Execute,
    ];

    pub fn bit(self) -> u32 {
        match self {
            Action::Read => 1,
            Action::Create => 2,
            Action::Edit => 4,
            Action::Delete => 8,
            Action::ViewAll => 16,
            Action::ModifyAll => 32,
            Action::Available => 64,
            Action::Visible => 128,
            Action::Hidden => 256,
            Action::Manage => 512,
            Action::Execute => 1024,
        }
    }

    /// The action name used in `resource:action` strings.
    pub fn name(self) -> &'static str {
        match self {
            Action::Read => "read",
            Action::Create => "create",
            Action::Edit => "edit",
            Action::Delete => "delete",
            Action::ViewAll => "view_all",
            Action::ModifyAll => "modify_all",
            Action::Available => "available",
            Action::Visible => "visible",
            Action::Hidden => "hidden",
            Action::Manage => "manage",
            Action::Execute => "execute",
        }
    }

    pub fn from_name(name: &str) -> Option<Action> {
        Action::ALL.into_iter().find(|a| a.name() == name)
    }
}

/// A set of [`Action`]s as stored in `actions_mask`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct ActionMask(u32);

impl ActionMask {
    pub const EMPTY: ActionMask = ActionMask(0);

    /// Mask of the given actions.
    pub fn of(actions: &[Action]) -> ActionMask {
        ActionMask(actions.iter().fold(0, |m, a| m | a.bit()))
    }

    /// From a stored value; `None` when it has a bit that is not an [`Action`] or is negative.
    pub fn from_db(value: i32) -> Option<ActionMask> {
        let bits = u32::try_from(value).ok()?;
        (bits & !ActionMask::of(&Action::ALL).0 == 0).then_some(ActionMask(bits))
    }

    /// The value to store in `actions_mask`.
    pub fn to_db(self) -> i32 {
        // Bits stay below 2^11, so this never fails.
        i32::try_from(self.0).unwrap_or(i32::MAX)
    }

    pub fn is_empty(self) -> bool {
        self.0 == 0
    }

    pub fn contains(self, action: Action) -> bool {
        self.0 & action.bit() != 0
    }

    #[must_use]
    pub fn union(self, other: ActionMask) -> ActionMask {
        ActionMask(self.0 | other.0)
    }

    /// `self` without the actions of `other` (muting).
    #[must_use]
    pub fn minus(self, other: ActionMask) -> ActionMask {
        ActionMask(self.0 & !other.0)
    }

    /// Actions in bit order.
    pub fn actions(self) -> Vec<Action> {
        Action::ALL
            .into_iter()
            .filter(|a| self.contains(*a))
            .collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ResourceType {
    Object,
    Field,
    Tab,
    App,
    Setup,
    Tool,
}

impl ResourceType {
    pub const ALL: [ResourceType; 6] = [
        ResourceType::Object,
        ResourceType::Field,
        ResourceType::Tab,
        ResourceType::App,
        ResourceType::Setup,
        ResourceType::Tool,
    ];

    /// The value stored in `resource_type`.
    pub fn as_str(self) -> &'static str {
        match self {
            ResourceType::Object => "object",
            ResourceType::Field => "field",
            ResourceType::Tab => "tab",
            ResourceType::App => "app",
            ResourceType::Setup => "setup",
            ResourceType::Tool => "tool",
        }
    }

    pub fn from_db(value: &str) -> Option<ResourceType> {
        ResourceType::ALL.into_iter().find(|t| t.as_str() == value)
    }

    /// The actions that make sense for this type.
    pub fn allowed(self) -> ActionMask {
        use Action::*;
        match self {
            ResourceType::Object => {
                ActionMask::of(&[Read, Create, Edit, Delete, ViewAll, ModifyAll])
            }
            ResourceType::Field => ActionMask::of(&[Read, Edit]),
            ResourceType::Tab => ActionMask::of(&[Available, Visible]),
            ResourceType::App => ActionMask::of(&[Hidden, Visible]),
            ResourceType::Setup => ActionMask::of(&[Manage]),
            ResourceType::Tool => ActionMask::of(&[Execute]),
        }
    }
}

/// `setup:manage`, the admin capability (S23): its `resource_key`.
pub const SETUP_KEY: &str = "setup";

/// `tool.login-as:execute` (login-as S3): "Ver como", acting as another (non-administrator)
/// person. A normal grant: setup managers get it from the seed and migration 0068, and
/// Permission sets assign or remove it like any other.
pub const TOOL_LOGIN_AS: &str = "login-as";

/// `tool.chat-folders:execute`: every write of the Setup administration of chat folders (folders,
/// rules, visibility), on top of `setup:manage`. Migration 0082 gave it to every set holding
/// `setup:manage`; the seed does the same for provisioned sets.
pub const TOOL_CHAT_FOLDERS: &str = "chat-folders";
/// `tool.bot-environment:execute`: writing the bot environment (Setup), on top of `setup:manage`.
pub const TOOL_BOT_ENVIRONMENT: &str = "bot-environment";
/// `tool.assistant-runtime:execute`: writing the assistant runtime configs (drafts, publish,
/// archive, duplicate, personality), on top of `setup:manage`.
pub const TOOL_ASSISTANT_RUNTIME: &str = "assistant-runtime";
/// The three Setup write grants above, in the order migration 0082 gives them.
pub const SETUP_WRITE_TOOLS: [&str; 3] = [
    TOOL_CHAT_FOLDERS,
    TOOL_BOT_ENVIRONMENT,
    TOOL_ASSISTANT_RUNTIME,
];

/// `tool.user-photos:execute`: setting or removing the photo of ANOTHER person, on top of
/// `setup:manage` (one's own photo needs no grant).
pub const TOOL_USER_PHOTOS: &str = "user-photos";
/// `tool.agent-lab:execute`: the laboratory of agents (Setup → Laboratorio). Only Vantegrate's own
/// people use it: they are the ones who hold «Administrador del sistema».
pub const TOOL_AGENT_LAB: &str = "agent-lab";
/// `tool.agent-lab-run:execute`: everything in the laboratory that calls a model and so spends. Asks
/// for [`TOOL_AGENT_LAB`] too.
pub const TOOL_AGENT_LAB_RUN: &str = "agent-lab-run";
/// `tool.agent-lab-settings:execute`: changing the settings of the laboratory (caps, key). Asks for
/// [`TOOL_AGENT_LAB`] too.
pub const TOOL_AGENT_LAB_SETTINGS: &str = "agent-lab-settings";
/// `tool.agent-lab-publish:execute`: publishing reading rules to Arconte and going back. Asks for
/// [`TOOL_AGENT_LAB`] too.
pub const TOOL_AGENT_LAB_PUBLISH: &str = "agent-lab-publish";
/// The tools only a person who already holds them can hand out: `setup:manage` is not enough, or
/// a company's administrator could give themselves what belongs to Vantegrate's people.
pub const PLATFORM_TOOLS: [&str; 4] = [
    TOOL_AGENT_LAB,
    TOOL_AGENT_LAB_RUN,
    TOOL_AGENT_LAB_SETTINGS,
    TOOL_AGENT_LAB_PUBLISH,
];
/// The Arconte screen grants (not the VantiOS action grants of the same verbs).
pub const TOOL_ARCONTE_SCREEN_APPROVE: &str = "arconte_approve";
pub const TOOL_ARCONTE_SCREEN_EXPORT: &str = "arconte_export";
pub const TOOL_ARCONTE_SCREEN_REPROCESS: &str = "arconte_reprocess";
pub const TOOL_ARCONTE_SCREEN_VOID: &str = "arconte_void";
pub const TOOL_ARCONTE_SETTINGS: &str = "arconte-settings";
/// «Ajustar stock» of a product.
pub const TOOL_SELLIUM_STOCK_ADJUST: &str = "sellium-stock-adjust";

/// `tool.sellium-export:execute` (sellium-excel S6): take the records of a list as a file, on top
/// of reading them.
pub const TOOL_SELLIUM_EXPORT: &str = "sellium-export";
/// `tool.sellium-import:execute`: bring products and customers in from a file, on top of creating
/// and editing them.
pub const TOOL_SELLIUM_IMPORT: &str = "sellium-import";

/// `tool.sellium-channels:execute` (S31): see and change the channels of the company, on top of
/// `setup:manage`.
pub const TOOL_SELLIUM_CHANNELS: &str = "sellium-channels";

/// The steps of an order (sellium-records S19): confirm (and back to draft), ship and deliver,
/// cancel. Which action asks which is decided next to the order state machine.
pub const TOOL_SELLIUM_ORDERS_CONFIRM: &str = "sellium-orders-confirm";
pub const TOOL_SELLIUM_ORDERS_DISPATCH: &str = "sellium-orders-dispatch";
pub const TOOL_SELLIUM_ORDERS_CANCEL: &str = "sellium-orders-cancel";
/// The three step grants, the ones migration 0095 gives to who edits orders.
pub const ORDER_STEP_TOOLS: [&str; 3] = [
    TOOL_SELLIUM_ORDERS_CONFIRM,
    TOOL_SELLIUM_ORDERS_DISPATCH,
    TOOL_SELLIUM_ORDERS_CANCEL,
];

/// Key of the set «Administrador del sistema»: it holds every grant the product defines
/// (setup-vantegrate-look S19c). The rule goes by this key, never by who holds `setup:manage`.
pub const SYSTEM_ADMINISTRATOR_SET: &str = "system_administrator";

/// EVERY `tool.<name>:execute` grant the product defines. The one list the seed, `provision`, the
/// tenant files and the migrations are checked against for [`SYSTEM_ADMINISTRATOR_SET`]: a new tool
/// goes here (a test fails otherwise) and in a migration that gives it to that set.
pub fn all_tools() -> Vec<&'static str> {
    use crate::{chat, email_mailbox, external_credentials, vantios};
    let mut out = vec![
        TOOL_LOGIN_AS,
        TOOL_USER_PHOTOS,
        TOOL_AGENT_LAB,
        TOOL_AGENT_LAB_RUN,
        TOOL_AGENT_LAB_SETTINGS,
        TOOL_AGENT_LAB_PUBLISH,
        TOOL_ARCONTE_SCREEN_APPROVE,
        TOOL_ARCONTE_SCREEN_EXPORT,
        TOOL_ARCONTE_SCREEN_REPROCESS,
        TOOL_ARCONTE_SCREEN_VOID,
        TOOL_ARCONTE_SETTINGS,
        TOOL_SELLIUM_STOCK_ADJUST,
        TOOL_SELLIUM_EXPORT,
        TOOL_SELLIUM_IMPORT,
        TOOL_SELLIUM_CHANNELS,
    ];
    out.extend(ORDER_STEP_TOOLS);
    out.extend(SETUP_WRITE_TOOLS);
    out.extend(chat::CONSOLE_TOOLS);
    out.push(chat::TOOL_SUMMARIZE);
    out.extend(email_mailbox::EMAIL_TOOLS);
    out.extend(external_credentials::CREDENTIAL_TOOLS);
    out.extend(vantios::VANTIOS_TOOLS);
    out.extend(vantios::VANTIOS_ACTION_TOOLS);
    out
}

/// One stored grant: the actions of one resource.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Grant {
    pub resource_type: ResourceType,
    pub resource_key: String,
    pub actions: ActionMask,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GrantError {
    /// Not `<resource>:<action>` or the resource part has an invalid segment.
    Malformed(String),
    /// First segment is `tab`, `app`, `tool` or `setup` where an object name was meant.
    Reserved(String),
    /// The action does not exist or does not apply to this resource type.
    Action(String),
    /// A `resource_key` that does not fit its type.
    Key(String),
}

impl fmt::Display for GrantError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed(s) => write!(f, "malformed permission key '{s}'"),
            Self::Reserved(s) => write!(f, "'{s}' is reserved and cannot be an object name"),
            Self::Action(s) => write!(f, "action not valid for this resource: '{s}'"),
            Self::Key(s) => write!(f, "invalid resource key '{s}'"),
        }
    }
}

impl std::error::Error for GrantError {}

/// Is `key` a valid `resource_key` for `resource_type`? Same rule as the CHECK constraints.
pub fn is_valid_resource_key(resource_type: ResourceType, key: &str) -> bool {
    if !key_shape_ok(key) {
        return false;
    }
    let dots = key.matches('.').count();
    match resource_type {
        ResourceType::Object | ResourceType::App | ResourceType::Tool => dots == 0,
        ResourceType::Field | ResourceType::Tab => dots == 1,
        ResourceType::Setup => key == SETUP_KEY,
    }
}

const MAX_KEY_LEN: usize = 200;

/// Dot-separated segments; the first starts with a lowercase letter, the others with a letter;
/// then letters, digits, `_` and `-` (the TS `PERMISSION_KEY_REGEX` resource part).
fn key_shape_ok(key: &str) -> bool {
    key.len() <= MAX_KEY_LEN
        && key.split('.').enumerate().all(|(i, seg)| {
            let mut chars = seg.chars();
            chars.next().is_some_and(|c| {
                if i == 0 {
                    c.is_ascii_lowercase()
                } else {
                    c.is_ascii_alphabetic()
                }
            }) && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
}

fn action_shape_ok(action: &str) -> bool {
    let mut chars = action.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

/// Parses `resource:action` (TS key grammar) into a one-action [`Grant`].
pub fn parse_permission(key: &str) -> Result<Grant, GrantError> {
    let malformed = || GrantError::Malformed(key.to_string());
    let (resource, action) = key.split_once(':').ok_or_else(malformed)?;
    if resource.is_empty() || !action_shape_ok(action) {
        return Err(malformed());
    }
    let first = resource.split('.').next().unwrap_or_default();
    let rest = resource
        .strip_prefix(first)
        .and_then(|r| r.strip_prefix('.'));
    let (resource_type, resource_key) = match (first, rest) {
        ("tab" | "app" | "tool" | "setup", None) if first != "setup" => {
            return Err(GrantError::Reserved(first.to_string()));
        }
        ("setup", None) => (ResourceType::Setup, SETUP_KEY),
        ("setup", Some(_)) => return Err(malformed()),
        ("tab", Some(r)) => (ResourceType::Tab, r),
        ("app", Some(r)) => (ResourceType::App, r),
        ("tool", Some(r)) => (ResourceType::Tool, r),
        (_, None) => (ResourceType::Object, resource),
        (_, Some(_)) => (ResourceType::Field, resource),
    };
    if !is_valid_resource_key(resource_type, resource_key) {
        return Err(malformed());
    }
    let actions = if action == "write" && resource_type == ResourceType::Object {
        ActionMask::of(&[Action::Create, Action::Edit])
    } else {
        Action::from_name(action)
            .map(|a| ActionMask::of(&[a]))
            .filter(|m| m.minus(resource_type.allowed()).is_empty())
            .ok_or_else(|| GrantError::Action(key.to_string()))?
    };
    Ok(Grant {
        resource_type,
        resource_key: resource_key.to_string(),
        actions,
    })
}

impl Grant {
    /// One `resource:action` string per action, in bit order. Never emits `:write`.
    pub fn render(&self) -> Vec<String> {
        let prefix = match self.resource_type {
            ResourceType::Object | ResourceType::Field | ResourceType::Setup => "",
            ResourceType::Tab => "tab.",
            ResourceType::App => "app.",
            ResourceType::Tool => "tool.",
        };
        self.actions
            .actions()
            .into_iter()
            .map(|a| format!("{prefix}{}:{}", self.resource_key, a.name()))
            .collect()
    }
}

/// Effective capabilities of a user: the OR of the grants per `(resource_type, resource_key)`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CapabilitySet(BTreeMap<(ResourceType, String), ActionMask>);

impl CapabilitySet {
    /// Merges grants of the same resource with OR; empty masks are dropped.
    pub fn from_grants(grants: impl IntoIterator<Item = Grant>) -> Self {
        let mut map: BTreeMap<(ResourceType, String), ActionMask> = BTreeMap::new();
        for g in grants.into_iter().filter(|g| !g.actions.is_empty()) {
            let slot = map.entry((g.resource_type, g.resource_key)).or_default();
            *slot = slot.union(g.actions);
        }
        Self(map)
    }

    pub fn allows(&self, resource_type: ResourceType, key: &str, action: Action) -> bool {
        self.0
            .get(&(resource_type, key.to_string()))
            .is_some_and(|m| m.contains(action))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Every capability as a `resource:action` string, sorted (the `/me` `permissions[]`).
    pub fn permissions(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .0
            .iter()
            .flat_map(|((t, k), m)| {
                Grant {
                    resource_type: *t,
                    resource_key: k.clone(),
                    actions: *m,
                }
                .render()
            })
            .collect();
        out.sort_unstable();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn g(key: &str) -> Grant {
        parse_permission(key).unwrap_or_else(|e| panic!("{key}: {e}"))
    }

    #[test]
    fn action_bits_are_stable_and_distinct() {
        let bits: Vec<u32> = Action::ALL.iter().map(|a| a.bit()).collect();
        assert_eq!(bits, [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024]);
        for a in Action::ALL {
            assert_eq!(Action::from_name(a.name()), Some(a));
        }
        assert_eq!(
            Action::from_name("write"),
            None,
            "write is an alias, not an action"
        );
        assert_eq!(Action::from_name("nope"), None);
    }

    #[test]
    fn mask_operations() {
        let rw = ActionMask::of(&[Action::Read, Action::Edit]);
        assert_eq!(rw.to_db(), 5);
        assert!(rw.contains(Action::Read) && !rw.contains(Action::Delete));
        assert_eq!(rw.union(ActionMask::of(&[Action::Delete])).to_db(), 13);
        assert_eq!(
            rw.minus(ActionMask::of(&[Action::Edit, Action::Create]))
                .to_db(),
            1
        );
        assert!(rw.minus(rw).is_empty());
        assert_eq!(rw.actions(), [Action::Read, Action::Edit]);
        assert_eq!(ActionMask::from_db(5), Some(rw));
        assert_eq!(ActionMask::from_db(0), Some(ActionMask::EMPTY));
        assert_eq!(ActionMask::from_db(-1), None);
        assert_eq!(ActionMask::from_db(2048), None, "unknown bit");
    }

    #[test]
    fn allowed_actions_per_type_match_the_database_checks() {
        let want = [
            (ResourceType::Object, 63),
            (ResourceType::Field, 5),
            (ResourceType::Tab, 192),
            (ResourceType::App, 384),
            (ResourceType::Setup, 512),
            (ResourceType::Tool, 1024),
        ];
        for (t, mask) in want {
            assert_eq!(t.allowed().to_db(), mask, "{t:?}");
            assert_eq!(ResourceType::from_db(t.as_str()), Some(t));
        }
        assert_eq!(ResourceType::from_db("Object"), None);
    }

    #[test]
    fn every_ts_key_shape_parses_to_its_triple() {
        let cases = [
            (
                "customers:read",
                ResourceType::Object,
                "customers",
                Action::Read,
            ),
            (
                "orders:view_all",
                ResourceType::Object,
                "orders",
                Action::ViewAll,
            ),
            (
                "orders:modify_all",
                ResourceType::Object,
                "orders",
                Action::ModifyAll,
            ),
            (
                "products.priceCents:edit",
                ResourceType::Field,
                "products.priceCents",
                Action::Edit,
            ),
            (
                "customers.phone:read",
                ResourceType::Field,
                "customers.phone",
                Action::Read,
            ),
            (
                "tab.sellium.chat_console:available",
                ResourceType::Tab,
                "sellium.chat_console",
                Action::Available,
            ),
            (
                "tab.sellium.chat-console:visible",
                ResourceType::Tab,
                "sellium.chat-console",
                Action::Visible,
            ),
            (
                "app.sellium:hidden",
                ResourceType::App,
                "sellium",
                Action::Hidden,
            ),
            (
                "app.sellium:visible",
                ResourceType::App,
                "sellium",
                Action::Visible,
            ),
            ("setup:manage", ResourceType::Setup, "setup", Action::Manage),
            (
                "tool.send_email:execute",
                ResourceType::Tool,
                "send_email",
                Action::Execute,
            ),
        ];
        for (s, t, k, a) in cases {
            let grant = g(s);
            assert_eq!(
                (
                    grant.resource_type,
                    grant.resource_key.as_str(),
                    grant.actions
                ),
                (t, k, ActionMask::of(&[a])),
                "{s}"
            );
            assert_eq!(grant.render(), [s], "round trip {s}");
        }
    }

    #[test]
    fn write_is_create_plus_edit_on_objects_and_never_rendered() {
        let w = g("orders:write");
        assert_eq!(w.actions, ActionMask::of(&[Action::Create, Action::Edit]));
        assert_eq!(w.render(), ["orders:create", "orders:edit"]);
        assert!(
            parse_permission("orders.total:write").is_err(),
            "write only on objects"
        );
        assert!(parse_permission("setup:write").is_err());
    }

    #[test]
    fn rendering_a_multi_action_grant_yields_one_string_per_action_in_bit_order() {
        let grant = Grant {
            resource_type: ResourceType::Object,
            resource_key: "orders".into(),
            actions: ActionMask::of(&[Action::Delete, Action::Read, Action::ModifyAll]),
        };
        assert_eq!(
            grant.render(),
            ["orders:read", "orders:delete", "orders:modify_all"]
        );
        let none = Grant {
            actions: ActionMask::EMPTY,
            ..grant
        };
        assert!(none.render().is_empty());
    }

    #[test]
    fn invalid_keys_are_rejected_with_the_right_error() {
        for bad in [
            "",
            ":",
            "orders",
            "orders:",
            ":read",
            "orders:read:x",
            "Orders:read",
            "1x:read",
            "orders:READ",
            "orders.:read",
            ".x:read",
            "orders..x:read",
            "orders x:read",
            "a.b.c:read",
            "tab.sellium:available",
            "tab.a.b.c:available",
            "app.:hidden",
            "tool.:execute",
            "tool.a.b:execute",
            "setup.x:manage",
        ] {
            assert!(
                matches!(parse_permission(bad), Err(GrantError::Malformed(_))),
                "{bad:?} -> {:?}",
                parse_permission(bad)
            );
        }
        for reserved in ["tab:read", "app:read", "tool:execute", "setup:read"] {
            assert!(
                matches!(
                    parse_permission(reserved),
                    Err(GrantError::Reserved(_) | GrantError::Action(_))
                ),
                "{reserved}: {:?}",
                parse_permission(reserved)
            );
        }
        assert!(matches!(
            parse_permission("tab:read"),
            Err(GrantError::Reserved(_))
        ));
        // Action not valid for the resource type.
        for bad in [
            "orders:available",
            "orders:execute",
            "orders.total:delete",
            "orders.total:view_all",
            "tab.a.b:read",
            "tab.a.b:hidden",
            "app.x:read",
            "app.x:available",
            "setup:read",
            "tool.x:read",
            "orders:nope",
        ] {
            assert!(
                matches!(parse_permission(bad), Err(GrantError::Action(_))),
                "{bad}: {:?}",
                parse_permission(bad)
            );
        }
        let long = format!("{}:read", "a".repeat(201));
        assert!(parse_permission(&long).is_err());
    }

    #[test]
    fn resource_key_validation_matches_the_per_type_shape() {
        use ResourceType::*;
        for (t, k, ok) in [
            (Object, "orders", true),
            (Object, "orders.x", false),
            (Object, "Orders", false),
            (Field, "orders.total", true),
            (Field, "orders", false),
            (Field, "a.b.c", false),
            (Tab, "sellium.chat_console", true),
            (Tab, "sellium", false),
            (App, "sellium", true),
            (App, "a.b", false),
            (Setup, "setup", true),
            (Setup, "other", false),
            (Tool, "send_email", true),
            (Tool, "a.b", false),
            (Tool, "", false),
        ] {
            assert_eq!(is_valid_resource_key(t, k), ok, "{t:?} {k}");
        }
    }

    #[test]
    fn capability_set_merges_by_resource_and_renders_sorted() {
        let set = CapabilitySet::from_grants([
            g("orders:read"),
            g("orders:edit"),
            g("setup:manage"),
            g("app.sellium:visible"),
            Grant {
                resource_type: ResourceType::Object,
                resource_key: "empty".into(),
                actions: ActionMask::EMPTY,
            },
        ]);
        assert_eq!(
            set.permissions(),
            [
                "app.sellium:visible",
                "orders:edit",
                "orders:read",
                "setup:manage"
            ]
        );
        assert!(set.allows(ResourceType::Setup, SETUP_KEY, Action::Manage));
        assert!(set.allows(ResourceType::Object, "orders", Action::Edit));
        assert!(!set.allows(ResourceType::Object, "orders", Action::Delete));
        assert!(!set.allows(ResourceType::Object, "empty", Action::Read));
        assert!(
            !set.allows(ResourceType::Field, "orders", Action::Read),
            "type is part of the identity"
        );
        assert!(CapabilitySet::default().is_empty() && !set.is_empty());
    }
}
