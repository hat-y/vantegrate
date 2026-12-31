//! Dev/test seed. Tenants and their users are declared in `tenants/<slug>/tenant.toml` files at
//! the repository root (S14) and are DEV/TEST FIXTURES ONLY: only files that declare
//! `dev_fixture = true` are seeded; any other `tenant.toml` (a real tenant definition) is skipped
//! and reported (S16), so it can never be seeded with a dev password by accident. Run as the
//! owner role (the app role cannot write `tenants`). Idempotent.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::Row;
use uuid::Uuid;
use vantegrate_core_types::canonical_email;
use vantegrate_core_types::chat::{TOOL_READ, TOOL_SUMMARIZE};
use vantegrate_core_types::grants::{
    Action, ActionMask, CapabilitySet, Grant, ORDER_STEP_TOOLS, ResourceType, SETUP_WRITE_TOOLS,
    SYSTEM_ADMINISTRATOR_SET, TOOL_SELLIUM_STOCK_ADJUST, parse_permission,
};
use vantegrate_core_types::modules::{MODULE_KEYS, is_module_key};
use vantegrate_core_types::vantios::TOOL_ORDERS_WRITE;

use crate::custom_objects::SeedOutcome;
use crate::tenant::TenantContext;
use crate::vantios::AiProfileContent;
use crate::{Store, StoreError, new_id};

pub const FIXTURE_FILE: &str = "tenant.toml";

#[derive(Debug, thiserror::Error)]
pub enum FixtureError {
    #[error("cannot read tenant fixtures at {path}: {source}")]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("invalid tenant fixture {path}: {reason}")]
    Invalid { path: PathBuf, reason: String },
    #[error("no {FIXTURE_FILE} found under {0}")]
    Empty(PathBuf),
}

/// A dev/test tenant declared in `tenants/<slug>/tenant.toml`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TenantFixture {
    /// `true` is the explicit "this is a dev/test fixture, not a production tenant" mark that
    /// `seed-dev` requires; a production file given to `provision` omits it (it is refused there
    /// when `true`).
    #[serde(default)]
    pub dev_fixture: bool,
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub users: Vec<UserFixture>,
    #[serde(default)]
    pub profiles: Vec<ProfileFixture>,
    /// Role nodes; a parent must be declared before its children.
    #[serde(default)]
    pub roles: Vec<RoleFixture>,
    #[serde(default)]
    pub permission_sets: Vec<PermissionSetFixture>,
    #[serde(default)]
    pub permission_set_groups: Vec<GroupFixture>,
    #[serde(default)]
    pub muting_permission_sets: Vec<MutingSetFixture>,
    /// Module licences (T35, S31) of this tenant, provisioned by the seed like the operator would.
    /// Absent = every module (dev fixtures exercise everything); `[]` = none.
    #[serde(default)]
    pub modules: Option<Vec<String>>,
    /// Initial VantiOS profile from `tenants/<slug>/vantios/perfil.md` (not part of the TOML).
    /// Only `seed-dev` loads it; it is inserted when the tenant has no profile yet.
    #[serde(skip)]
    pub vantios_profile: Option<AiProfileContent>,
}

/// Section limits of the profile table (`ai_tenant_profiles`).
const PROFILE_TEXT_MAX: usize = 2000;
const PROFILE_ADDENDUM_MAX: usize = 600;

/// Parses `perfil.md`: `## Quiénes somos`, `## Glosario`, `## Reglas del negocio`, `## Tono`
/// (first line = `cercano|formal|directo`, the rest is the note) and one `## App: <slug>` per
/// addendum. Text before the first `##` is a free comment. Unknown sections and limits that the
/// table would refuse are errors, so a bad file fails the seed instead of the migration.
pub fn parse_vantios_profile(text: &str) -> Result<AiProfileContent, String> {
    let mut content = AiProfileContent::default();
    let mut sections: Vec<(String, Vec<&str>)> = Vec::new();
    // Files written on Windows (CRLF, or a stray CR) and with a BOM parse like Unix ones.
    let text = text.trim_start_matches('\u{feff}').replace('\r', "");
    for line in text.lines() {
        if let Some(title) = line.strip_prefix("## ") {
            sections.push((title.trim().to_string(), Vec::new()));
        } else if let Some((_, body)) = sections.last_mut() {
            body.push(line);
        }
    }
    let mut addenda = serde_json::Map::new();
    for (title, body) in sections {
        let body = body.join("\n").trim().to_string();
        let limit = |name: &str, max: usize| {
            if body.chars().count() > max {
                Err(format!("section '{name}' is over {max} characters"))
            } else {
                Ok(())
            }
        };
        match title.as_str() {
            "Quiénes somos" => {
                limit(&title, PROFILE_TEXT_MAX)?;
                content.about = body;
            }
            "Glosario" => {
                limit(&title, PROFILE_TEXT_MAX)?;
                content.glossary = body;
            }
            "Reglas del negocio" => {
                limit(&title, PROFILE_TEXT_MAX)?;
                content.business_rules = body;
            }
            "Tono" => {
                let (tone, note) = body.split_once('\n').unwrap_or((body.as_str(), ""));
                let tone = tone.trim();
                if !["cercano", "formal", "directo"].contains(&tone) {
                    return Err(format!(
                        "section 'Tono' must start with the tone (cercano, formal or directo) on \
                         its own line, then the note; found '{tone}'"
                    ));
                }
                let note = note.trim();
                if note.chars().count() > PROFILE_TEXT_MAX {
                    return Err(format!(
                        "section 'Tono' is over {PROFILE_TEXT_MAX} characters"
                    ));
                }
                content.tone = tone.to_string();
                content.tone_note = note.to_string();
            }
            other => {
                let Some(slug) = other.strip_prefix("App:").map(str::trim) else {
                    return Err(format!("unknown section '{other}'"));
                };
                if !is_valid_slug(slug) {
                    return Err(format!("'{slug}' is not a valid app slug"));
                }
                limit(other, PROFILE_ADDENDUM_MAX)?;
                addenda.insert(slug.to_string(), serde_json::Value::String(body));
            }
        }
    }
    content.app_addenda = serde_json::Value::Object(addenda);
    Ok(content)
}

impl TenantFixture {
    /// The module keys this fixture licenses.
    pub fn licensed_modules(&self) -> Vec<&str> {
        match &self.modules {
            Some(keys) => keys.iter().map(String::as_str).collect(),
            None => MODULE_KEYS.to_vec(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileFixture {
    pub slug: String,
    pub label: String,
    pub default_app_slug: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RoleFixture {
    pub key: String,
    pub label: String,
    pub parent: Option<String>,
}

/// `grants` are `resource:action` strings (the TS key grammar, parsed by
/// `vantegrate_core_types::grants::parse_permission`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PermissionSetFixture {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub grants: Vec<String>,
    /// `managed = true`: `provision` keeps the grants of the set EXACTLY as listed here (adds the
    /// missing ones and removes the extra ones) and the API refuses to edit them. Default `false`:
    /// the grants are only added, never removed.
    #[serde(default)]
    pub managed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupFixture {
    pub key: String,
    pub label: String,
    /// Keys of the permission sets that make up the group.
    #[serde(default)]
    pub permission_sets: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MutingSetFixture {
    pub key: String,
    pub label: String,
    /// Key of the group it belongs to.
    pub group: String,
    #[serde(default)]
    pub grants: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UserFixture {
    pub email: String,
    pub display_name: String,
    /// Key of a declared profile.
    pub profile: Option<String>,
    /// Key of a declared role node.
    pub role: Option<String>,
    #[serde(default)]
    pub permission_sets: Vec<String>,
    #[serde(default)]
    pub permission_set_groups: Vec<String>,
}

/// Result of [`load_fixtures`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedFixtures {
    /// Dev fixtures to seed, sorted by slug.
    pub fixtures: Vec<TenantFixture>,
    /// `tenant.toml` files that do not declare `dev_fixture = true` (S16: skipped, not an error),
    /// sorted by path.
    pub skipped: Vec<PathBuf>,
}

/// Only the marker, read first so a non-fixture file is skipped without being validated as one.
#[derive(Deserialize)]
struct FixtureMarker {
    #[serde(default)]
    dev_fixture: bool,
}

/// Loads `<dir>/*/tenant.toml`. Subdirectories without a `tenant.toml` are ignored; a file
/// without `dev_fixture = true` is skipped (S16); a file that declares itself a dev fixture must
/// be valid and named after its directory. Syntactically broken TOML is still an error.
pub fn load_fixtures(dir: &Path) -> Result<LoadedFixtures, FixtureError> {
    let io = |path: &Path, source| FixtureError::Io {
        path: path.to_path_buf(),
        source,
    };
    let mut fixtures = Vec::new();
    let mut skipped = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|e| io(dir, e))? {
        let entry = entry.map_err(|e| io(dir, e))?;
        let file = entry.path().join(FIXTURE_FILE);
        if !entry.path().is_dir() || !file.is_file() {
            continue;
        }
        let text = std::fs::read_to_string(&file).map_err(|e| io(&file, e))?;
        let invalid = |reason: String| FixtureError::Invalid {
            path: file.clone(),
            reason,
        };
        let marker: FixtureMarker = toml::from_str(&text).map_err(|e| invalid(e.to_string()))?;
        if !marker.dev_fixture {
            skipped.push(file);
            continue;
        }
        let mut fixture: TenantFixture =
            toml::from_str(&text).map_err(|e| invalid(e.to_string()))?;
        validate_fixture(&fixture, &entry.file_name().to_string_lossy()).map_err(invalid)?;
        let profile_file = entry.path().join("vantios").join("perfil.md");
        if profile_file.is_file() {
            let md = std::fs::read_to_string(&profile_file).map_err(|e| io(&profile_file, e))?;
            fixture.vantios_profile =
                Some(
                    parse_vantios_profile(&md).map_err(|reason| FixtureError::Invalid {
                        path: profile_file.clone(),
                        reason,
                    })?,
                );
        }
        fixtures.push(fixture);
    }
    if fixtures.is_empty() {
        // Nothing to seed: either no tenant.toml at all or none is a dev fixture.
        return Err(FixtureError::Empty(dir.to_path_buf()));
    }
    fixtures.sort_by(|a, b| a.slug.cmp(&b.slug));
    skipped.sort();
    Ok(LoadedFixtures { fixtures, skipped })
}

/// Slug, directory/file name, user fields and every reference of one fixture.
fn validate_fixture(fixture: &TenantFixture, name: &str) -> Result<(), String> {
    if !is_valid_slug(&fixture.slug) {
        return Err(format!("'{}' is not a valid slug", fixture.slug));
    }
    if name != fixture.slug {
        return Err(format!(
            "slug '{}' must equal its directory name",
            fixture.slug
        ));
    }
    if let Some(u) = fixture
        .users
        .iter()
        .find(|u| canonical_email(&u.email).is_none() || u.display_name.trim().is_empty())
    {
        return Err(format!("user {u:?} has an empty field"));
    }
    check_references(fixture)
}

/// Placeholder suffix of the email of a production tenant file that was not filled in yet.
pub const PLACEHOLDER_EMAIL_SUFFIX: &str = "CHANGE-ME";

/// Loads ONE production tenant file for `provision` (`<dir>/<slug>.toml`, the stem must equal
/// the slug). Refused: `dev_fixture = true` (dev and production stay apart), an email ending in
/// `CHANGE-ME` (case-insensitive: the placeholder was not replaced), a missing `modules` list
/// (licences must be explicit: absent means "everything" for dev fixtures) and everything
/// [`load_fixtures`] refuses.
pub fn load_tenant_file(file: &Path) -> Result<TenantFixture, FixtureError> {
    let invalid = |reason: String| FixtureError::Invalid {
        path: file.to_path_buf(),
        reason,
    };
    let text = std::fs::read_to_string(file).map_err(|source| FixtureError::Io {
        path: file.to_path_buf(),
        source,
    })?;
    let marker: FixtureMarker = toml::from_str(&text).map_err(|e| invalid(e.to_string()))?;
    if marker.dev_fixture {
        return Err(invalid(
            "dev_fixture = true: a dev fixture is never provisioned (use seed-dev for it)".into(),
        ));
    }
    let fixture: TenantFixture = toml::from_str(&text).map_err(|e| invalid(e.to_string()))?;
    let stem = file
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    validate_fixture(&fixture, &stem)
        .map_err(|e| invalid(e.replace("directory name", "file name")))?;
    if fixture.modules.is_none() {
        return Err(invalid(
            "`modules` must be listed explicitly (use [] for none)".into(),
        ));
    }
    if fixture.users.is_empty() {
        return Err(invalid(
            "at least one user (the initial admin) is required".into(),
        ));
    }
    if let Some(u) = fixture.users.iter().find(|u| {
        u.email
            .trim()
            .to_ascii_uppercase()
            .ends_with(PLACEHOLDER_EMAIL_SUFFIX)
    }) {
        return Err(invalid(format!(
            "email '{}' still has the {PLACEHOLDER_EMAIL_SUFFIX} placeholder: put the real address first",
            u.email
        )));
    }
    Ok(fixture)
}

/// Every reference between the entities of one fixture resolves, and every grant string parses.
fn check_references(f: &TenantFixture) -> Result<(), String> {
    if let Some(bad) = f.licensed_modules().into_iter().find(|k| !is_module_key(k)) {
        return Err(format!("unknown module '{bad}'"));
    }
    let keys = |it: Vec<&str>| it.into_iter().map(str::to_string).collect::<Vec<_>>();
    let profiles = keys(f.profiles.iter().map(|p| p.slug.as_str()).collect());
    let sets = keys(f.permission_sets.iter().map(|p| p.key.as_str()).collect());
    let groups = keys(
        f.permission_set_groups
            .iter()
            .map(|p| p.key.as_str())
            .collect(),
    );
    let must = |known: &[String], key: &str, what: &str| {
        if known.iter().any(|k| k == key) {
            Ok(())
        } else {
            Err(format!("unknown {what} '{key}'"))
        }
    };
    for (i, role) in f.roles.iter().enumerate() {
        if let Some(parent) = &role.parent {
            // Declared earlier: parents come first, so a cycle is impossible.
            let before: Vec<String> = f.roles[..i].iter().map(|r| r.key.clone()).collect();
            must(&before, parent, "parent role (declare parents first)")?;
        }
    }
    for set in &f.permission_sets {
        check_grants(&set.grants)?;
    }
    for group in &f.permission_set_groups {
        for set in &group.permission_sets {
            must(&sets, set, "permission set")?;
        }
    }
    for muting in &f.muting_permission_sets {
        must(&groups, &muting.group, "permission set group")?;
        check_grants(&muting.grants)?;
    }
    for user in &f.users {
        if let Some(p) = &user.profile {
            must(&profiles, p, "profile")?;
        }
        if let Some(r) = &user.role {
            let roles = keys(f.roles.iter().map(|r| r.key.as_str()).collect());
            must(&roles, r, "role")?;
        }
        for s in &user.permission_sets {
            must(&sets, s, "permission set")?;
        }
        for g in &user.permission_set_groups {
            must(&groups, g, "permission set group")?;
        }
    }
    Ok(())
}

fn check_grants(grants: &[String]) -> Result<(), String> {
    grants
        .iter()
        .try_for_each(|g| parse_permission(g).map(|_| ()).map_err(|e| e.to_string()))
}

/// Same rule as the `tenants.slug` CHECK constraint (migration 0001).
fn is_valid_slug(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub async fn dev(
    store: &Store,
    password_hash: &str,
    fixtures: &[TenantFixture],
) -> Result<(), StoreError> {
    for fixture in fixtures {
        apply_tenant(
            store,
            fixture,
            true,
            false,
            &mut |_| Ok(password_hash.to_string()),
            None,
        )
        .await?;
    }
    Ok(())
}

/// A fresh invitation link for a user: `token_hash` is the lowercase hex SHA-256 of a token the
/// caller keeps the plaintext of (it goes into the e-mail and nowhere else).
#[derive(Debug, Clone)]
pub struct InviteLink {
    pub token_hash: String,
    pub expires_at: DateTime<Utc>,
}

/// What [`provision`] did, in the order of the tenant file.
#[derive(Debug, Clone)]
pub struct Provisioned {
    pub tenant: TenantContext,
    /// Users this call created, each with a fresh link stored in the same transaction.
    pub created: Vec<Invited>,
    /// Existing users who never redeemed an invitation that is no longer usable
    /// ([`TenantTx::has_lapsed_invitation`]): each got a fresh link, nothing else of theirs moved.
    pub reinvited: Vec<Invited>,
    /// The permission sets this call created or changed (empty when it changed none).
    pub plan: Vec<SetPlan>,
}

/// What `provision` did (or, in a dry run, would do) to one permission set. `added` and `removed`
/// are `resource:action` strings, sorted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetPlan {
    pub key: String,
    pub created: bool,
    /// The set is managed from the repository after this run.
    pub managed: bool,
    /// The managed flag of an existing set flipped.
    pub managed_changed: bool,
    pub added: Vec<String>,
    pub removed: Vec<String>,
    /// Grants of the file, listed or derived, that an existing set did not get: what an
    /// administrator takes from a set stays taken.
    pub skipped: Vec<String>,
}

fn grant_strings(grants: Vec<Grant>) -> Vec<String> {
    CapabilitySet::from_grants(grants).permissions()
}

/// Dry run of [`provision`]: the plan, with nothing written. An existing tenant is applied in a
/// transaction that is rolled back (so the plan is exactly what a real run would do, guard
/// included); a tenant that does not exist yet has every set created.
pub async fn provision_dry_run(
    store: &Store,
    fixture: &TenantFixture,
) -> Result<Vec<SetPlan>, StoreError> {
    let exists: Option<Uuid> = sqlx::query("SELECT id FROM tenants WHERE slug = $1")
        .bind(&fixture.slug)
        .fetch_optional(&store.pool)
        .await?
        .map(|r| r.get("id"));
    if exists.is_none() {
        return Ok(fixture
            .permission_sets
            .iter()
            .map(|s| SetPlan {
                key: s.key.clone(),
                created: true,
                managed: s.managed,
                managed_changed: false,
                added: grant_strings(grants_of(&with_arconte_grants(&s.grants))),
                removed: Vec::new(),
                skipped: Vec::new(),
            })
            .collect());
    }
    let provisioned = apply_tenant(
        store,
        fixture,
        false,
        true,
        &mut |_| Ok(String::new()),
        None,
    )
    .await?;
    Ok(provisioned.plan)
}

#[derive(Debug, Clone)]
pub struct Invited {
    pub user_id: Uuid,
    /// Canonical email.
    pub email: String,
}

/// Production provisioning of ONE tenant (`provision` command), in one transaction: the same
/// code path as [`dev`], except that an existing user is left completely untouched (no profile,
/// role or assignment change) and a user that does not exist yet gets the hash returned by
/// `new_password_hash(email)` (nobody knows the password behind it), `must_change_password`, and
/// the invitation link returned by `new_invite(email)`, stored together with the user. An existing
/// user whose invitation lapsed without being redeemed gets a fresh link too (and nothing else).
/// A user inserted by a concurrent run is not among the created ones.
pub async fn provision(
    store: &Store,
    fixture: &TenantFixture,
    new_password_hash: &mut dyn FnMut(&str) -> Result<String, StoreError>,
    new_invite: &mut dyn FnMut(&str) -> InviteLink,
) -> Result<Provisioned, StoreError> {
    apply_tenant(
        store,
        fixture,
        false,
        false,
        new_password_hash,
        Some(new_invite),
    )
    .await
}

/// The sink for the hash of a user that has to be created.
type NewHash<'a> = &'a mut dyn FnMut(&str) -> Result<String, StoreError>;
/// The invitation links of `provision` (`None` for `seed-dev`).
type NewInvite<'a> = Option<&'a mut dyn FnMut(&str) -> InviteLink>;

async fn apply_tenant(
    store: &Store,
    fixture: &TenantFixture,
    reconcile_existing_users: bool,
    dry_run: bool,
    new_hash: NewHash<'_>,
    mut new_invite: NewInvite<'_>,
) -> Result<Provisioned, StoreError> {
    let mut created = Vec::new();
    let mut reinvited = Vec::new();
    let mut plan = Vec::new();
    let tenant = {
        // A dry run never writes: the tenant exists (checked by `provision_dry_run`).
        let tenant_id: Uuid = if dry_run {
            sqlx::query("SELECT id FROM tenants WHERE slug = $1")
                .bind(&fixture.slug)
                .fetch_one(&store.pool)
                .await?
                .get("id")
        } else {
            sqlx::query(
                "INSERT INTO tenants (id, slug, name) VALUES ($1, $2, $3) \
                 ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id",
            )
            .bind(new_id())
            .bind(&fixture.slug)
            .bind(&fixture.name)
            .fetch_one(&store.pool)
            .await?
            .get("id")
        };

        let tenant = TenantContext::new(tenant_id, fixture.slug.clone());
        let mut tx = store.begin_tenant(&tenant).await?;
        // Last-administrator guard (same lock and count as the Setup API): checked before commit,
        // so a refused tenant is rolled back whole.
        let managers_before = tx.lock_setup_managers().await?;
        let mut profile_ids = HashMap::new();
        for p in &fixture.profiles {
            let id = tx
                .upsert_profile(&p.slug, &p.label, p.default_app_slug.as_deref())
                .await?;
            profile_ids.insert(p.slug.as_str(), id);
        }
        // Parents are declared first (checked by `load_fixtures`). Existing roles keep their place.
        let mut role_ids = HashMap::new();
        for r in &fixture.roles {
            let parent = r.parent.as_deref().map(|k| role_ids[k]);
            let id = match tx.insert_role(&r.key, &r.label, parent).await? {
                Some(id) => id,
                None => tx
                    .find_role_id_by_key(&r.key)
                    .await?
                    .ok_or(StoreError::Db(sqlx::Error::RowNotFound))?,
            };
            role_ids.insert(r.key.as_str(), id);
        }
        let mut set_ids = HashMap::new();
        // «Administrador del sistema» is completed after the objects and the navigation exist, so
        // its plan and audit row are written at the end: `(set, before, was_managed)`.
        let mut administrator = None;
        for s in &fixture.permission_sets {
            let existing = tx.find_permission_set(&s.key).await?;
            let before = existing
                .as_ref()
                .map(|r| grant_strings(r.grants.clone()))
                .unwrap_or_default();
            let was_managed = existing.as_ref().map(|r| r.managed_by_repo);
            let id = tx
                .upsert_permission_set(&s.key, &s.label, &s.description)
                .await?;
            let mut declared = grants_of(&with_arconte_grants(&s.grants));
            // What an administrator takes from a set stays taken: only a new set, or one the
            // repository manages, receives these (the administrator set is completed below).
            let mut left_out = Vec::new();
            if was_managed.is_some() && !s.managed {
                (left_out, declared) = declared
                    .into_iter()
                    .partition(kept_as_the_administrator_left_it);
            }
            let left_out = grant_strings(left_out);
            if s.managed {
                tx.sync_permission_set_grants(id, &declared).await?;
            } else {
                // Not managed: grants are only added, never removed.
                for g in &declared {
                    tx.upsert_permission_set_grant(id, g).await?;
                }
            }
            // A new unmanaged set that manages setup is given the console tools below
            // (`seed_chat_console_grants`), so it summarizes too, like the migrated ones.
            let manages_setup = declared
                .iter()
                .any(|g| g.resource_type == ResourceType::Setup);
            if was_managed.is_none() && !s.managed && manages_setup {
                for g in grants_of(&[format!("tool.{TOOL_SUMMARIZE}:execute")]) {
                    tx.upsert_permission_set_grant(id, &g).await?;
                }
            }
            tx.set_permission_set_managed(id, s.managed).await?;
            if s.key == SYSTEM_ADMINISTRATOR_SET {
                administrator = Some((s, before, was_managed, left_out));
            } else {
                plan.extend(record_set_change(&mut tx, s, &before, was_managed, left_out).await?);
            }
            set_ids.insert(s.key.as_str(), id);
        }
        let mut group_ids = HashMap::new();
        for g in &fixture.permission_set_groups {
            let id = tx.upsert_permission_set_group(&g.key, &g.label, "").await?;
            for s in &g.permission_sets {
                tx.add_group_component(id, set_ids[s.as_str()]).await?;
            }
            group_ids.insert(g.key.as_str(), id);
        }
        for m in &fixture.muting_permission_sets {
            let id = tx
                .upsert_muting_permission_set(group_ids[m.group.as_str()], &m.key, &m.label)
                .await?;
            for g in grants_of(&m.grants) {
                tx.upsert_muting_grant(id, &g).await?;
            }
        }
        for user in &fixture.users {
            let email = canonical_email(&user.email).ok_or(StoreError::InvalidEmail)?;
            let exists = tx.find_user_by_email(&email).await?.is_some();
            if exists && !reconcile_existing_users {
                // Untouched, except a lapsed invitation (never redeemed) gets a fresh link.
                if let Some(invite) = new_invite.as_mut() {
                    let id = tx
                        .find_user_by_email(&email)
                        .await?
                        .ok_or(StoreError::Db(sqlx::Error::RowNotFound))?
                        .id;
                    if tx.has_lapsed_invitation(id).await? {
                        store_invite(&mut tx, id, invite(&email)).await?;
                        reinvited.push(Invited {
                            user_id: id,
                            email: email.clone(),
                        });
                    }
                }
                continue;
            }
            let inserted = if exists {
                false
            } else {
                let password_hash = new_hash(&email)?;
                sqlx::query(
                    "INSERT INTO users (id, tenant_id, email, password_hash, display_name, \
                                        must_change_password) \
                 VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, email) DO NOTHING",
                )
                .bind(new_id())
                .bind(tenant_id)
                .bind(&email)
                .bind(password_hash)
                .bind(&user.display_name)
                // `provision` (not reconciling) hands out a one-time password: the user must
                // replace it at the first login (S29). `seed-dev` users keep a known password.
                .bind(!reconcile_existing_users)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                    == 1
            };
            let user_id = tx
                .find_user_by_email(&email)
                .await?
                .ok_or(StoreError::Db(sqlx::Error::RowNotFound))?
                .id;
            if inserted {
                if let Some(invite) = new_invite.as_mut() {
                    store_invite(&mut tx, user_id, invite(&email)).await?;
                }
                created.push(Invited {
                    user_id,
                    email: email.clone(),
                });
            }
            tx.set_user_profile(user_id, user.profile.as_deref().map(|k| profile_ids[k]))
                .await?;
            tx.set_user_role(user_id, user.role.as_deref().map(|k| role_ids[k]))
                .await?;
            for s in &user.permission_sets {
                tx.assign_permission_set(user_id, set_ids[s.as_str()], None)
                    .await?;
            }
            for g in &user.permission_set_groups {
                tx.assign_permission_set_group(user_id, group_ids[g.as_str()], None)
                    .await?;
            }
        }
        // S27: the core system objects exist in every tenant.
        if let SeedOutcome::Conflict(api) = tx.seed_builtin_objects(None).await? {
            return Err(StoreError::SeedConflict(api));
        }
        // T11a: the core apps and their tabs (after the objects their object tabs point to).
        tx.seed_core_navigation().await?;
        // T61: the chat console tools go to every set that manages setup.
        tx.seed_chat_console_grants().await?;
        // VantiOS: its tools go to every set that manages setup too.
        tx.seed_vantios_grants().await?;
        // S12: the external credentials grant, same population.
        tx.seed_credential_grants().await?;
        // Email intake: the mailbox grant, same population.
        tx.seed_email_mailbox_grants().await?;
        // "Ver como" (login-as S3): the same for its grant.
        tx.seed_login_as_grant().await?;
        // T35: the module licences (the operator's provisioning) and the module each core
        // navigation entry belongs to (also for tenants seeded before 0019).
        // S19c: the administrator set holds every grant, of everything that exists by now.
        tx.complete_system_administrator().await?;
        if let Some((set, before, was_managed, left_out)) = administrator {
            plan.extend(record_set_change(&mut tx, set, &before, was_managed, left_out).await?);
        }
        tx.license_modules(&fixture.licensed_modules()).await?;
        tx.link_core_navigation_modules().await?;
        // S20: after the objects, the navigation and the licences they are made from.
        tx.offer_ready_permission_sets().await?;
        // VantiOS: the initial client profile, only for a tenant that has none (never overwrites).
        if let Some(profile) = &fixture.vantios_profile {
            tx.seed_ai_profile_if_absent(profile).await?;
        }
        if !tx.ensure_setup_manager_remains(managers_before).await? {
            return Err(StoreError::LastSetupManager(fixture.slug.clone()));
        }
        if dry_run {
            drop(tx); // rolled back: nothing of the plan stays
        } else {
            tx.commit().await?;
        }
        tenant
    };
    Ok(Provisioned {
        tenant,
        created,
        reinvited,
        plan,
    })
}

/// The plan entry of one set of the file, with its audit row when it changed; `None` when the run
/// left it as it was and left nothing out.
async fn record_set_change(
    tx: &mut crate::TenantTx,
    set: &PermissionSetFixture,
    before: &[String],
    was_managed: Option<bool>,
    mut skipped: Vec<String>,
) -> Result<Option<SetPlan>, StoreError> {
    let after = tx
        .find_permission_set(&set.key)
        .await?
        .map(|r| grant_strings(r.grants))
        .unwrap_or_default();
    let created = was_managed.is_none();
    let managed_changed = was_managed.is_some_and(|m| m != set.managed);
    skipped.retain(|grant| !after.contains(grant));
    let changed = created || before != after.as_slice() || managed_changed;
    if !changed && skipped.is_empty() {
        return Ok(None);
    }
    let (b, a): (BTreeSet<_>, BTreeSet<_>) = (
        before.iter().cloned().collect(),
        after.iter().cloned().collect(),
    );
    let before_json = was_managed.map(|m| serde_json::json!({ "grants": before, "managed": m }));
    let after_json = serde_json::json!({
        "grants": after, "managed": set.managed, "note": "provision"
    });
    if changed {
        tx.insert_system_setup_audit(
            "update",
            "permission_sets",
            "permission_set",
            &set.key,
            before_json.as_ref(),
            Some(&after_json),
        )
        .await?;
    }
    Ok(Some(SetPlan {
        key: set.key.clone(),
        created,
        managed: set.managed,
        managed_changed,
        added: a.difference(&b).cloned().collect(),
        removed: b.difference(&a).cloned().collect(),
        skipped,
    }))
}

/// Stores an invitation link of `provision` through the same function the Setup invitation uses.
async fn store_invite(
    tx: &mut crate::TenantTx,
    user_id: Uuid,
    link: InviteLink,
) -> Result<(), StoreError> {
    tx.insert_password_token(&crate::password_tokens::NewPasswordToken {
        user_id,
        purpose: crate::password_tokens::TokenPurpose::Invite,
        token_hash: link.token_hash,
        expires_at: link.expires_at,
        created_by: None,
    })
    .await
}

/// A permission set that holds `arconte_documents:edit` (`:read`) and declares no
/// `arconte_documents.<field>` grant of its own gets `:edit` (`:read`) on every Arconte field, like
/// migration 0078 gave the existing sets: field security is closed by default, and a tenant file
/// should not have to list the 21 fields per set. A file that lists any field grant is taken as
/// written. Only permission sets expand, never muting sets.
pub fn with_arconte_field_grants(grants: &[String]) -> Vec<String> {
    const OBJECT: &str = "arconte_documents";
    let mut out = grants.to_vec();
    let own_fields = grants.iter().any(|g| {
        g.strip_prefix(OBJECT)
            .is_some_and(|rest| rest.starts_with('.'))
    });
    if own_fields {
        return out;
    }
    let holds = |action: Action| {
        grants_of(grants).iter().any(|g| {
            g.resource_type == ResourceType::Object
                && g.resource_key == OBJECT
                && g.actions.contains(action)
        })
    };
    let (edit, read) = (holds(Action::Edit), holds(Action::Read));
    for field in vantegrate_core_types::arconte_documents::FIELD_KEYS {
        if edit {
            out.push(format!("{OBJECT}.{field}:edit"));
        }
        if edit || read {
            out.push(format!("{OBJECT}.{field}:read"));
        }
    }
    out
}

/// Everything migration 0080 gave the sets that existed, for the sets a tenant file declares:
/// the field grants of [`with_arconte_field_grants`], `tool.arconte_reprocess:execute` (Releer)
/// for a set that edits Arconte documents, `tool.arconte_void:execute` for a set that deletes
/// them (migration 0087), `tool.sellium-stock-adjust:execute` for a set that edits products
/// (migration 0089), the three order step grants for a set that edits orders (migration 0095), `tool.chat-console-summarize:execute` for a set that reads the console (migration
/// 0095), and `tool.arconte-settings:execute` (the Setup surface
/// of the feature switches) for an administrator (`setup:manage`) set that manages Arconte
/// documents. No `setup:manage` pass is left in the API, so an administrator's Arconte grants are
/// ordinary, visible and revocable grants of its permission set. Migration 0082's three Setup
/// write grants (chat folders, bot environment, assistant runtime) go to every `setup:manage` set.
pub fn with_arconte_grants(grants: &[String]) -> Vec<String> {
    let mut out = with_arconte_field_grants(grants);
    let merged = grants_of(grants);
    let holds = |ty: ResourceType, key: &str, action: Action| {
        merged
            .iter()
            .any(|g| g.resource_type == ty && g.resource_key == key && g.actions.contains(action))
    };
    let mut add = |grant: &str| {
        if !out.iter().any(|g| g == grant) {
            out.push(grant.to_string());
        }
    };
    let manages_documents = ["read", "edit", "delete"].iter().any(|a| {
        Action::from_name(a).is_some_and(|a| holds(ResourceType::Object, "arconte_documents", a))
    });
    if holds(ResourceType::Object, "arconte_documents", Action::Edit) {
        add("tool.arconte_reprocess:execute");
    }
    if holds(ResourceType::Object, "arconte_documents", Action::Delete) {
        add("tool.arconte_void:execute");
    }
    if holds(ResourceType::Object, "products", Action::Edit) {
        add("tool.sellium-stock-adjust:execute");
    }
    if holds(ResourceType::Object, "orders", Action::Edit) {
        for tool in ORDER_STEP_TOOLS {
            add(&format!("tool.{tool}:execute"));
        }
    }
    if holds(ResourceType::Tool, TOOL_READ, Action::Execute) {
        add(&format!("tool.{TOOL_SUMMARIZE}:execute"));
    }
    if manages_documents && holds(ResourceType::Setup, "setup", Action::Manage) {
        add("tool.arconte-settings:execute");
    }
    if holds(ResourceType::Setup, "setup", Action::Manage) {
        for tool in SETUP_WRITE_TOOLS {
            add(&format!("tool.{tool}:execute"));
        }
    }
    out
}

/// The grants a re-run never adds to an unmanaged set that exists, listed or derived.
fn kept_as_the_administrator_left_it(grant: &Grant) -> bool {
    grant.resource_type == ResourceType::Tool
        && (grant.resource_key == TOOL_SELLIUM_STOCK_ADJUST
            || grant.resource_key == TOOL_SUMMARIZE
            || grant.resource_key == TOOL_ORDERS_WRITE
            || ORDER_STEP_TOOLS.contains(&grant.resource_key.as_str()))
}

/// Grants of a fixture list, merged per resource (`orders:read` + `orders:edit` = one row).
/// Strings were validated by `load_fixtures`.
fn grants_of(strings: &[String]) -> Vec<Grant> {
    let mut merged: Vec<Grant> = Vec::new();
    for g in strings.iter().filter_map(|s| parse_permission(s).ok()) {
        match merged
            .iter_mut()
            .find(|m| m.resource_type == g.resource_type && m.resource_key == g.resource_key)
        {
            Some(m) => m.actions = ActionMask::union(m.actions, g.actions),
            None => merged.push(g),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    use vantegrate_core_types::grants::{PLATFORM_TOOLS, all_tools};

    fn write(root: &Path, dir: &str, text: &str) {
        std::fs::create_dir_all(root.join(dir)).unwrap();
        std::fs::write(root.join(dir).join(FIXTURE_FILE), text).unwrap();
    }

    const OK: &str = "dev_fixture = true\nslug = \"acme\"\nname = \"Acme\"\n\
                      [[users]]\nemail = \"a@x.test\"\ndisplay_name = \"A\"\n";

    fn err(root: &Path) -> String {
        load_fixtures(root).unwrap_err().to_string()
    }

    #[test]
    fn setup_managers_declare_the_three_setup_write_grants_and_nobody_else_does() {
        let held = |grants: &[&str]| {
            with_arconte_grants(&grants.iter().map(|g| g.to_string()).collect::<Vec<_>>())
        };
        let admin = held(&["setup:manage"]);
        for tool in ["chat-folders", "bot-environment", "assistant-runtime"] {
            assert!(admin.contains(&format!("tool.{tool}:execute")), "{tool}");
        }
        assert_eq!(
            admin,
            held(
                &with_arconte_grants(&admin)
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>()
            )
        );
        let reader = held(&["orders:read", "tool.chat-console-read:execute"]);
        assert!(
            !reader.iter().any(|g| g.contains("chat-folders")
                || g.contains("bot-environment")
                || g.contains("assistant-runtime")),
            "{reader:?}"
        );
    }

    #[test]
    fn repository_fixtures_declare_acme_and_globex_with_a_shared_email() {
        // The twin fixtures that prove per-tenant identity; the bravik demo tenant has its
        // own e-mails and is covered by its own test below.
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tenants");
        let loaded = load_fixtures(&root).unwrap();
        assert!(loaded.skipped.is_empty(), "{:?}", loaded.skipped);
        let all: Vec<_> = loaded
            .fixtures
            .into_iter()
            .filter(|f| f.slug != "bravik")
            .collect();
        let slugs: Vec<_> = all.iter().map(|f| f.slug.as_str()).collect();
        assert_eq!(slugs, ["acme", "globex"]);
        let emails: Vec<_> = all.iter().map(|f| f.users[0].email.as_str()).collect();
        assert_eq!(
            emails[0], emails[1],
            "same email in both tenants (S11/S12 check)"
        );
        assert!(all.iter().all(|f| f.dev_fixture));
    }

    #[test]
    fn repository_fixtures_have_an_admin_with_setup_manage_and_a_non_admin_with_a_role_tree() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tenants");
        for f in load_fixtures(&root)
            .unwrap()
            .fixtures
            .into_iter()
            .filter(|f| f.slug != "bravik")
        {
            let admin_set = f
                .permission_sets
                .iter()
                .find(|s| s.key == "system_administrator")
                .unwrap_or_else(|| panic!("{}: admin permission set", f.slug));
            assert_eq!(admin_set.label, "Administrador del sistema");
            assert!(admin_set.grants.iter().any(|g| g == "setup:manage"));
            let [admin, agent] = &f.users[..] else {
                panic!("{}: expected exactly admin + agent", f.slug)
            };
            assert_eq!(admin.email, "admin@example.test");
            assert_eq!(admin.permission_sets, ["system_administrator"]);
            assert_eq!(
                agent.email, "agent@example.test",
                "same email in both tenants"
            );
            assert!(
                agent.permission_sets.is_empty() && !agent.permission_set_groups.is_empty(),
                "the agent gets capabilities only through a group, never setup:manage"
            );
            let chain: Vec<_> = f
                .roles
                .iter()
                .map(|r| (r.key.as_str(), r.parent.as_deref()))
                .collect();
            assert_eq!(
                chain,
                [
                    ("ceo", None),
                    ("sales_manager", Some("ceo")),
                    ("sales_agent", Some("sales_manager"))
                ]
            );
        }
    }

    #[test]
    fn a_fixture_licenses_every_module_unless_it_lists_them() {
        let load = |extra: &str| {
            let d = tempfile::tempdir().unwrap();
            write(
                d.path(),
                "acme",
                &OK.replace("name = \"Acme\"\n", &format!("name = \"Acme\"\n{extra}")),
            );
            load_fixtures(d.path()).map(|l| l.fixtures[0].clone())
        };
        assert_eq!(load("").unwrap().licensed_modules(), MODULE_KEYS);
        let some = load("modules = [\"arconte\", \"media\"]\n").unwrap();
        assert_eq!(some.licensed_modules(), ["arconte", "media"]);
        assert!(
            load("modules = []\n")
                .unwrap()
                .licensed_modules()
                .is_empty()
        );
        let err = load("modules = [\"arconte\", \"bogus\"]\n")
            .unwrap_err()
            .to_string();
        assert!(err.contains("unknown module 'bogus'"), "{err}");
    }

    #[test]
    fn dangling_references_and_bad_grants_are_refused() {
        let with = |extra: &str| format!("{OK}{extra}");
        for (extra, expect) in [
            (
                "[[roles]]\nkey=\"b\"\nlabel=\"B\"\nparent=\"a\"\n[[roles]]\nkey=\"a\"\nlabel=\"A\"\n",
                "parent role",
            ),
            (
                "[[permission_sets]]\nkey=\"s\"\nlabel=\"S\"\ngrants=[\"orders:fly\"]\n",
                "action",
            ),
            (
                "[[permission_set_groups]]\nkey=\"g\"\nlabel=\"G\"\npermission_sets=[\"nope\"]\n",
                "permission set",
            ),
            (
                "[[muting_permission_sets]]\nkey=\"m\"\nlabel=\"M\"\ngroup=\"nope\"\n",
                "permission set group",
            ),
        ] {
            let d = tempfile::tempdir().unwrap();
            write(d.path(), "acme", &with(extra));
            assert!(err(d.path()).contains(expect), "{extra}: {}", err(d.path()));
        }
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "acme", &format!("{OK}role = \"ghost\"\n"));
        assert!(err(d.path()).contains("unknown role"));
    }

    #[test]
    fn loads_every_tenant_toml_sorted_and_ignores_directories_without_one() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "globex", &OK.replace("acme", "globex"));
        write(d.path(), "acme", OK);
        std::fs::create_dir(d.path().join("sapsa-docs")).unwrap(); // no tenant.toml
        std::fs::write(d.path().join("README.md"), "x").unwrap();
        let slugs: Vec<_> = load_fixtures(d.path())
            .unwrap()
            .fixtures
            .into_iter()
            .map(|f| f.slug)
            .collect();
        assert_eq!(slugs, ["acme", "globex"]);
    }

    #[test]
    fn skips_files_without_dev_fixture_true_and_keeps_loading_the_rest() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "acme", OK);
        // A production-style definition: no marker, and fields a fixture would reject.
        write(
            d.path(),
            "sapsa",
            "slug = \"sapsa\"\nname = \"Sapsa\"\nbase_domain = \"sapsa.example\"\n",
        );
        write(
            d.path(),
            "porala",
            &OK.replace("dev_fixture = true", "dev_fixture = false")
                .replace("acme", "porala"),
        );
        let loaded = load_fixtures(d.path()).unwrap();
        let slugs: Vec<_> = loaded.fixtures.iter().map(|f| f.slug.as_str()).collect();
        assert_eq!(slugs, ["acme"]);
        let skipped: Vec<_> = loaded
            .skipped
            .iter()
            .map(|p| {
                p.parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(skipped, ["porala", "sapsa"], "reported, sorted by path");
    }

    #[test]
    fn with_only_skipped_files_there_is_nothing_to_seed() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "sapsa", "slug = \"sapsa\"\nname = \"Sapsa\"\n");
        assert!(matches!(
            load_fixtures(d.path()),
            Err(FixtureError::Empty(_))
        ));
    }

    #[test]
    fn broken_toml_or_a_non_boolean_marker_is_still_an_error() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "acme", "dev_fixture = [");
        assert!(matches!(
            load_fixtures(d.path()),
            Err(FixtureError::Invalid { .. })
        ));
        write(
            d.path(),
            "acme",
            &OK.replace("dev_fixture = true", "dev_fixture = \"yes\""),
        );
        assert!(matches!(
            load_fixtures(d.path()),
            Err(FixtureError::Invalid { .. })
        ));
    }

    #[test]
    fn refuses_slug_mismatch_bad_slug_unknown_fields_and_empty_directories() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "other", OK);
        assert!(err(d.path()).contains("must equal its directory name"));

        let d = tempfile::tempdir().unwrap();
        write(d.path(), "Bad_Slug", &OK.replace("acme", "Bad_Slug"));
        assert!(err(d.path()).contains("not a valid slug"));

        let d = tempfile::tempdir().unwrap();
        write(d.path(), "acme", &format!("{OK}extra = 1\n"));
        assert!(err(d.path()).contains("unknown field"));

        let d = tempfile::tempdir().unwrap();
        assert!(matches!(
            load_fixtures(d.path()),
            Err(FixtureError::Empty(_))
        ));
        assert!(matches!(
            load_fixtures(&d.path().join("missing")),
            Err(FixtureError::Io { .. })
        ));
    }

    #[test]
    fn the_bravik_profile_seed_parses_within_the_table_limits() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tenants");
        let loaded = load_fixtures(&dir).unwrap();
        let bravik = loaded.fixtures.iter().find(|f| f.slug == "bravik").unwrap();
        let profile = bravik
            .vantios_profile
            .as_ref()
            .expect("perfil.md is loaded");
        assert!(
            profile
                .about
                .starts_with("Comercial Sur Austral S.R.L. (Bravik)")
        );
        assert!(profile.glossary.contains("OC = orden de compra"));
        assert_eq!(profile.tone, "cercano");
        assert!(profile.tone_note.starts_with("Tratá de vos"));
        assert!(
            profile.app_addenda["arconte"]
                .as_str()
                .unwrap()
                .contains("Nunca redondees")
        );
        for text in [&profile.about, &profile.glossary, &profile.business_rules] {
            assert!(!text.is_empty() && text.chars().count() <= 2000);
        }
        assert!(
            loaded
                .fixtures
                .iter()
                .filter(|f| f.slug != "bravik")
                .all(|f| f.vantios_profile.is_none())
        );
    }

    #[test]
    fn a_profile_seed_with_a_bad_tone_unknown_section_or_long_text_is_refused() {
        assert!(parse_vantios_profile("## Tono\ngracioso").is_err());
        assert!(parse_vantios_profile("## Otra cosa\nx").is_err());
        assert!(parse_vantios_profile(&format!("## Glosario\n{}", "a".repeat(2001))).is_err());
        assert!(parse_vantios_profile(&format!("## App: arconte\n{}", "a".repeat(601))).is_err());
        let ok = parse_vantios_profile("comentario\n## Glosario\nOC = orden").unwrap();
        assert_eq!(ok.glossary, "OC = orden");
        assert_eq!(ok.tone, "cercano");
    }

    #[test]
    fn a_profile_seed_written_with_windows_line_endings_parses_like_the_unix_one() {
        let unix = "comentario\n## Quiénes somos\nUna distribuidora\n\n## Tono\ndirecto\nFrases cortas\n## App: arconte\nMostrá el período\n";
        let windows = unix.replace('\n', "\r\n");
        let a = parse_vantios_profile(unix).unwrap();
        let b = parse_vantios_profile(&windows).unwrap();
        assert_eq!(a, b);
        assert_eq!(
            (b.tone.as_str(), b.tone_note.as_str()),
            ("directo", "Frases cortas")
        );
        assert_eq!(b.app_addenda["arconte"], "Mostrá el período");
        // A stray carriage return inside a line never ends up in a stored value.
        let stray = parse_vantios_profile("## Glosario\nOC = orden\r de compra\r\n").unwrap();
        assert!(!stray.glossary.contains('\r'));
    }

    #[test]
    fn a_tone_section_with_only_a_note_says_the_tone_must_come_first() {
        let err = parse_vantios_profile("## Tono\nTratá de vos y frases cortas").unwrap_err();
        assert_eq!(
            err,
            "section 'Tono' must start with the tone (cercano, formal or directo) on its own line, \
             then the note; found 'Tratá de vos y frases cortas'"
        );
        let empty = parse_vantios_profile("## Tono\n").unwrap_err();
        assert!(empty.contains("must start with the tone"), "{empty}");
        // The tone alone is fine, with or without a note.
        assert_eq!(
            parse_vantios_profile("## Tono\nformal").unwrap().tone_note,
            ""
        );
    }

    #[test]
    fn the_repository_fixtures_load_and_the_bravik_demo_has_its_modules() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tenants");
        let loaded = load_fixtures(&dir).unwrap();
        let slugs: Vec<_> = loaded.fixtures.iter().map(|f| f.slug.as_str()).collect();
        assert_eq!(slugs, ["acme", "bravik", "globex"]);
        let demo = loaded.fixtures.iter().find(|f| f.slug == "bravik").unwrap();
        assert_eq!(
            demo.licensed_modules(),
            [
                "arconte",
                "assistant-runtime",
                "media",
                "sellium-chat",
                "sellium-orders",
                "vantios"
            ]
        );
        let admin_set = demo
            .permission_sets
            .iter()
            .find(|s| s.key == "system_administrator")
            .unwrap();
        assert!(admin_set.grants.iter().any(|g| g == "setup:manage"));
        let emails: Vec<_> = demo.users.iter().map(|u| u.email.as_str()).collect();
        assert_eq!(
            emails,
            [
                "admin@bravik.example.test",
                "operator@bravik.example.test",
                "arconte@bravik.example.test",
                "vendedor@bravik.example.test",
            ]
        );
        let arconte_user = demo
            .users
            .iter()
            .find(|u| u.email == "arconte@bravik.example.test")
            .unwrap();
        assert_eq!(arconte_user.permission_sets, ["arconte_operator"]);
        let arconte_set = demo
            .permission_sets
            .iter()
            .find(|s| s.key == "arconte_operator")
            .unwrap();
        assert!(!arconte_set.grants.iter().any(|g| g == "setup:manage"));
        assert!(
            arconte_set
                .grants
                .iter()
                .any(|g| g == "app.arconte:visible")
        );
        assert!(
            arconte_set
                .grants
                .iter()
                .any(|g| g == "tab.arconte.mesa-de-entrada:visible")
        );
        let operator = &demo.users[1];
        assert_eq!(operator.permission_sets, ["operator"]);
        let op_set = demo
            .permission_sets
            .iter()
            .find(|s| s.key == "operator")
            .unwrap();
        assert!(!op_set.grants.iter().any(|g| g == "setup:manage"));
        assert!(
            op_set
                .grants
                .iter()
                .any(|g| g == "tool.chat-console-send:execute")
        );
        assert!(
            op_set
                .grants
                .iter()
                .any(|g| g == "tool.chat-console-transfer:execute")
        );
        // The Sellium operator holds every Sellium permission: every action on the four Sellium
        // objects, every builtin field, the app and its tabs. No setup, Arconte or VantiOS.
        assert_eq!(op_set.label, "Operador de Sellium");
        let admin_sellium: Vec<_> = admin_set
            .grants
            .iter()
            .filter(|g| {
                ["categories", "customers", "orders", "products"]
                    .iter()
                    .any(|o| g.starts_with(&format!("{o}:")) || g.starts_with(&format!("{o}.")))
                    || g.starts_with("tool.chat-console-")
            })
            .collect();
        for grant in admin_sellium {
            assert!(op_set.grants.contains(grant), "operator lacks {grant}");
        }
        for tab in [
            "panel",
            "chat-console",
            "customers",
            "products",
            "categories",
            "orders",
        ] {
            let grant = format!("tab.sellium.{tab}:visible");
            assert!(op_set.grants.contains(&grant), "operator lacks {grant}");
        }
        assert!(op_set.grants.iter().any(|g| g == "app.sellium:visible"));
        assert!(
            !op_set
                .grants
                .iter()
                .any(|g| g.contains("arconte") || g.contains("vantios"))
        );

        // The restricted Sellium user: reads customers and products, works orders, never creates
        // customers or products nor deletes anything.
        let seller = demo
            .users
            .iter()
            .find(|u| u.email == "vendedor@bravik.example.test")
            .unwrap();
        assert_eq!(seller.permission_sets, ["sales_agent"]);
        let seller_set = demo
            .permission_sets
            .iter()
            .find(|s| s.key == "sales_agent")
            .unwrap();
        for denied in [
            "setup:manage",
            "customers:create",
            "customers:delete",
            "products:create",
            "products:edit",
        ] {
            assert!(!seller_set.grants.iter().any(|g| g == denied), "{denied}");
        }
    }

    #[test]
    fn the_production_bravik_file_refuses_a_placeholder_and_matches_the_fixture() {
        let deploy = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../deploy/tenants");
        let file = deploy.join("bravik.toml");

        // The same text with the user email swapped for the placeholder is refused.
        let dir = std::env::temp_dir().join(format!("seed-test-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        let email_line = text
            .lines()
            .find(|l| l.trim_start().starts_with("email ="))
            .expect("the production file has a user email");
        let placeholder = text.replace(email_line, "email = \"admin@CHANGE-ME\"");
        std::fs::write(dir.join("bravik.toml"), placeholder).unwrap();
        let refused = load_tenant_file(&dir.join("bravik.toml"));
        std::fs::remove_dir_all(&dir).unwrap();
        let refused = refused.unwrap_err().to_string();
        assert!(refused.contains("CHANGE-ME placeholder"), "{refused}");

        // The committed file is a valid production tenant that licenses and grants what the dev
        // fixture of the demo does.
        let prod = load_tenant_file(&file);
        let prod = prod.unwrap();
        assert!(!prod.dev_fixture);

        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tenants");
        let dev = load_fixtures(&fixtures)
            .unwrap()
            .fixtures
            .into_iter()
            .find(|f| f.slug == "bravik")
            .unwrap();
        assert_eq!(prod.modules, dev.modules);
        assert_eq!(prod.roles, dev.roles);
        assert_eq!(prod.permission_sets, dev.permission_sets);
        assert_eq!(prod.users.len(), 1);
    }

    /// Every merge of a `deploy/tenants/*.toml` provisions it in production (provision workflow):
    /// a file that does not load must fail in the pull request, not on the VM.
    #[test]
    fn every_production_tenant_file_loads() {
        let deploy = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../deploy/tenants");
        let mut seen = 0;
        for entry in std::fs::read_dir(&deploy).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("toml") {
                continue;
            }
            let tenant = load_tenant_file(&path)
                .unwrap_or_else(|e| panic!("{} does not load: {e}", path.display()));
            assert!(!tenant.dev_fixture, "{}", path.display());
            seen += 1;
        }
        assert!(seen >= 2, "expected the bravik and clisa files, saw {seen}");
    }

    /// Every administrator set in the tenant files lists the base grants the seeds give
    /// `setup:manage` sets (console and VantiOS tools, core apps and tabs of its licences).
    #[test]
    fn managed_administrator_sets_list_everything_the_seeds_give_setup_managers() {
        use vantegrate_core_types::chat::CONSOLE_TOOLS;
        use vantegrate_core_types::vantios::VANTIOS_TOOLS;
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let mut files = vec![root.join("tenants/bravik/tenant.toml")];
        for e in std::fs::read_dir(root.join("deploy/tenants")).unwrap() {
            files.push(e.unwrap().path());
        }
        let mut checked = 0;
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            let f: TenantFixture = toml::from_str(&text).unwrap();
            let licensed = f.licensed_modules();
            for set in f
                .permission_sets
                .iter()
                .filter(|s| s.grants.iter().any(|g| g == "setup:manage"))
            {
                let mut want: Vec<String> = crate::navigation::core_navigation_grants(&licensed);
                want.extend(CONSOLE_TOOLS.iter().map(|t| format!("tool.{t}:execute")));
                if licensed.contains(&"vantios") {
                    want.extend(VANTIOS_TOOLS.iter().map(|t| format!("tool.{t}:execute")));
                }
                let missing: Vec<_> = want.iter().filter(|g| !set.grants.contains(g)).collect();
                assert!(
                    missing.is_empty(),
                    "{} set {} lacks {missing:?}",
                    file.display(),
                    set.key
                );
                checked += 1;
            }
        }
        assert!(checked >= 3, "checked {checked} administrator sets");
    }

    /// An object screen is in the menu only with its tab grant, and a tenant file is where a
    /// production set gets its grants: every set that reads an object with a core tab lists it.
    #[test]
    fn production_sets_that_read_an_object_list_its_menu_grant() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let mut missing = Vec::new();
        let mut checked = 0;
        for e in std::fs::read_dir(root.join("deploy/tenants")).unwrap() {
            let file = e.unwrap().path();
            let text = std::fs::read_to_string(&file).unwrap();
            let f: TenantFixture = toml::from_str(&text).unwrap();
            for set in &f.permission_sets {
                let want = crate::navigation::core_object_tab_grants(&set.grants);
                checked += want.len();
                missing.extend(
                    want.into_iter()
                        .filter(|g| !set.grants.contains(g))
                        .map(|g| format!("{} {}: {g}", file.display(), set.key)),
                );
                // Migration 0083 left both in the sets that existed: without `available`,
                // `provision` would take it from them.
                if !set.grants.iter().any(|g| g == "setup:manage") {
                    missing.extend(
                        crate::navigation::core_object_tab_grants(&set.grants)
                            .into_iter()
                            .map(|g| g.replace(":visible", ":available"))
                            .filter(|g| !set.grants.contains(g))
                            .map(|g| format!("{} {}: {g}", file.display(), set.key)),
                    );
                }
            }
        }
        assert!(missing.is_empty(), "{missing:#?}");
        // Bravik's administrator, operator and seller: 4 + 4 + 3 object screens.
        assert!(checked >= 11, "checked {checked} object screens");
    }

    /// The rule migration 0092 gives the sets that exist, so a tenant made from a file ends like
    /// one that was already there: the new standard fields go to who has every earlier field of
    /// the object, and the cost only to who edits products and has the price.
    #[test]
    fn tenant_files_grant_the_standard_fields_the_way_the_migration_does() {
        const NEW: [&str; 17] = [
            "deliveryDate",
            "deliveryMethod",
            "deliveryAddress",
            "paymentMethod",
            "paymentStatus",
            "origin",
            "cancelReason",
            "customerType",
            "vatCondition",
            "city",
            "province",
            "postalCode",
            "costCents",
            "vatRate",
            "unit",
            "brand",
            "barcode",
        ];
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let mut files = Vec::new();
        for slug in ["acme", "globex", "bravik"] {
            files.push(root.join(format!("tenants/{slug}/tenant.toml")));
        }
        for e in std::fs::read_dir(root.join("deploy/tenants")).unwrap() {
            files.push(e.unwrap().path());
        }
        let (mut wrong, mut full) = (Vec::new(), 0);
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            let f: TenantFixture = toml::from_str(&text).unwrap();
            for set in &f.permission_sets {
                let has = |g: String| set.grants.contains(&g);
                for object in vantegrate_core_metadata::builtin::builtin_objects() {
                    let resource = object.permission_resource;
                    let names = object.fields.iter().map(|f| f.api_name);
                    let (new, old): (Vec<_>, Vec<_>) = names.partition(|n| NEW.contains(n));
                    for action in ["read", "edit"] {
                        let field = |n: &str| has(format!("{resource}.{n}:{action}"));
                        let covers =
                            old.iter().all(|n| field(n)) && (action == "read" || field("Name"));
                        for name in &new {
                            let want = if *name == "costCents" {
                                has("products:edit".into()) && field("priceCents")
                            } else {
                                covers
                            };
                            full += usize::from(want);
                            if field(name) != want {
                                wrong.push(format!(
                                    "{} {}: {resource}.{name}:{action} should be {want}",
                                    file.display(),
                                    set.key
                                ));
                            }
                        }
                    }
                }
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
        assert!(full >= 100, "checked {full} grants");
    }

    #[test]
    fn a_set_that_deletes_arconte_documents_also_voids_them() {
        let voids = |grants: &[&str]| {
            with_arconte_grants(&grants.iter().map(|g| g.to_string()).collect::<Vec<_>>())
                .iter()
                .filter(|g| *g == "tool.arconte_void:execute")
                .count()
        };
        assert_eq!(voids(&["arconte_documents:delete"]), 1);
        assert_eq!(
            voids(&["arconte_documents:delete", "tool.arconte_void:execute"]),
            1
        );
        assert_eq!(
            voids(&["arconte_documents:read", "arconte_documents:edit"]),
            0
        );
        assert_eq!(voids(&["orders:delete", "setup:manage"]), 0);
    }

    #[test]
    fn object_grants_on_arconte_documents_expand_to_every_field_unless_the_file_lists_its_own() {
        let strings = |v: &[&str]| v.iter().map(ToString::to_string).collect::<Vec<_>>();
        let merged = |v: &[&str]| -> Vec<String> {
            CapabilitySet::from_grants(grants_of(&with_arconte_field_grants(&strings(v))))
                .permissions()
        };
        let keys = vantegrate_core_types::arconte_documents::FIELD_KEYS;
        // Edit holders get read+edit on all 21 fields, read holders read only.
        let editor = merged(&["arconte_documents:read", "arconte_documents:edit"]);
        for f in keys {
            assert!(
                editor.contains(&format!("arconte_documents.{f}:edit")),
                "{f}"
            );
            assert!(
                editor.contains(&format!("arconte_documents.{f}:read")),
                "{f}"
            );
        }
        let reader = merged(&["arconte_documents:read"]);
        assert!(reader.contains(&"arconte_documents.lines:read".to_string()));
        assert!(
            !reader
                .iter()
                .any(|g| g.contains(":edit") && g.contains("arconte_documents."))
        );
        // Edit alone is enough (read is implied); no object grant, nothing expands.
        assert!(
            merged(&["arconte_documents:edit"]).contains(&"arconte_documents.cae:read".to_string())
        );
        assert_eq!(merged(&["orders:edit"]), vec!["orders:edit".to_string()]);
        // A file that lists its own field grants is taken as written.
        let own = merged(&["arconte_documents:edit", "arconte_documents.cae:read"]);
        assert_eq!(
            own,
            vec![
                "arconte_documents.cae:read".to_string(),
                "arconte_documents:edit".to_string()
            ]
        );
    }

    /// Gates whose tool is a local name, with how many each file has. A new one fails the scan
    /// until whoever writes it checks where its values come from and counts it here.
    const INDIRECT_GATES: &[(&str, &str, usize)] = &[
        // `take`, `ret` and `tool` are the console's TOOL_ constants.
        ("api/src/chat_console.rs", "if", 1),
        ("api/src/chat_console.rs", "ret", 1),
        ("api/src/chat_console.rs", "take", 2),
        ("api/src/chat_console.rs", "tool", 1),
        // What `tab_required_tool` returns.
        ("api/src/navigation.rs", "tool", 1),
        // The `granted` closure, whose arguments the scan follows.
        ("api/src/vantios.rs", "key", 1),
        // The catalogue's action grants (pinned to `VANTIOS_ACTION_TOOLS` by its test).
        ("api/src/vantios/actions_catalog.rs", "self.grant", 1),
        // What `step_grant` returns: the three TOOL_SELLIUM_ORDERS_ constants.
        ("api/src/orders.rs", "grant", 1),
        ("api/src/vantios/actions_catalog.rs", "grant", 1),
        // `opens_platform_tools`: the entries of `PLATFORM_TOOLS`, checked with the scan.
        ("api/src/permission_sets.rs", "tool", 1),
        // The parser of `tool.<name>:execute`.
        ("types/src/grants.rs", "r", 1),
    ];

    /// The code without its `#[cfg(test)] mod` blocks (tests may name made-up tools) and without
    /// comment lines; what comes after such a block is kept.
    fn production_code(text: &str) -> String {
        let mut rest = text;
        let mut code = String::new();
        while let Some(start) = rest.find("#[cfg(test)]\nmod ") {
            code.push_str(&rest[..start]);
            let block = &rest[start..];
            let end = block.find("\n}\n").map_or(block.len(), |e| e + 3);
            rest = &block[end..];
        }
        code.push_str(rest);
        code.lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The literal or name that starts `text`.
    fn argument(text: &str) -> (bool, &str) {
        let text = text.trim_start();
        match text.strip_prefix('"') {
            Some(literal) => (true, literal.split('"').next().unwrap_or_default()),
            None => {
                let end = text
                    .find(|c: char| !(c.is_ascii_alphanumeric() || "_:.$".contains(c)))
                    .unwrap_or(text.len());
                (false, &text[..end])
            }
        }
    }

    /// Like migration 0095: the step grants of an order follow the edit of orders.
    #[test]
    fn a_set_that_edits_orders_gets_the_three_step_grants_and_a_reader_none() {
        let steps = |grants: &[&str]| {
            let grants: Vec<String> = grants.iter().map(|g| g.to_string()).collect();
            with_arconte_grants(&grants)
                .into_iter()
                .filter(|g| g.starts_with("tool.sellium-orders-"))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            steps(&["orders:read", "orders:edit"]),
            [
                "tool.sellium-orders-confirm:execute",
                "tool.sellium-orders-dispatch:execute",
                "tool.sellium-orders-cancel:execute",
            ]
        );
        assert!(steps(&["orders:read", "orders:create", "orders:delete"]).is_empty());
        assert!(steps(&["products:edit"]).is_empty());
    }

    /// Like migration 0095: summarizing follows reading the console.
    #[test]
    fn a_set_that_reads_the_console_may_summarize_and_no_other() {
        let summarizes = |grants: &[&str]| {
            let grants: Vec<String> = grants.iter().map(|g| g.to_string()).collect();
            with_arconte_grants(&grants)
                .contains(&"tool.chat-console-summarize:execute".to_string())
        };
        assert!(summarizes(&["tool.chat-console-read:execute"]));
        assert!(!summarizes(&["tool.chat-console-send:execute"]));
    }

    /// Every tool named or gated by the backend that `all_tools()` lacks (or a gate that cannot
    /// be followed), and how many it checked.
    fn tool_gaps(files: &[(String, String)]) -> (BTreeSet<String>, usize) {
        let all = all_tools();
        let files: Vec<(&str, String)> = files
            .iter()
            .map(|(path, text)| (path.as_str(), production_code(text)))
            .collect();
        // Every text constant, whatever its name: `(is a literal, value or aliased name)`.
        let mut constants: HashMap<&str, Vec<(bool, &str)>> = HashMap::new();
        for (_, code) in &files {
            for after in code.split("const ").skip(1) {
                let Some((name, rest)) = after.split_once(':') else {
                    continue;
                };
                let rest = rest.trim_start();
                if let Some(value) = rest
                    .strip_prefix("&str =")
                    .or_else(|| rest.strip_prefix("&'static str ="))
                {
                    constants.entry(name).or_default().push(argument(value));
                }
            }
        }
        let mut missing = BTreeSet::new();
        let mut seen = 0;
        let mut indirect: HashMap<(&str, &str), usize> = HashMap::new();
        for (path, code) in &files {
            let mut used: Vec<(bool, &str)> = Vec::new();
            // Gate calls.
            used.extend(code.split("ResourceType::Tool,").skip(1).map(argument));
            if code.contains("let granted =") {
                used.extend(code.split("granted(").skip(1).map(argument));
            }
            // Requirement types, also the ones a macro writes.
            for after in code.split("= ResourceType::Tool;").skip(1) {
                let Some((_, rest)) = after.split_once("const KEY: &'static str =") else {
                    continue;
                };
                let key = argument(rest);
                if key.1.starts_with('$') {
                    for name in code.split("macro_rules! ").skip(1) {
                        let name = argument(name).1;
                        for call in code.split(&format!("{name}!(")).skip(1) {
                            let call = call.split(");").next().unwrap_or_default();
                            used.extend(call.rsplit_once("= ").map(|(_, v)| argument(v)));
                        }
                    }
                } else {
                    used.push(key);
                }
            }
            // Spelled permissions and the constants named after tools.
            used.extend(code.split("\"tool.").skip(1).filter_map(|after| {
                let name = after.split('"').next()?.strip_suffix(":execute")?;
                (!name.contains(['{', ' ', '<'])).then_some((true, name))
            }));
            used.extend(
                constants
                    .keys()
                    .filter(|n| n.starts_with("TOOL_") && code.contains(&format!("const {n}:")))
                    .map(|n| (false, *n)),
            );
            for (literal, token) in used {
                let token = if literal {
                    token
                } else {
                    token.rsplit("::").next().unwrap_or(token)
                };
                if token.is_empty() {
                    continue;
                }
                let constant = !literal
                    && token.chars().any(|c| c.is_ascii_uppercase())
                    && !token.chars().any(|c| c.is_ascii_lowercase());
                if !literal && !constant {
                    *indirect.entry((*path, token)).or_default() += 1;
                    continue;
                }
                // Follow aliases down to the literal values.
                let mut pending = vec![(literal, token)];
                for _ in 0..100 {
                    let Some((literal, token)) = pending.pop() else {
                        break;
                    };
                    if literal {
                        seen += 1;
                        if !all.contains(&token) {
                            missing.insert(token.to_string());
                        }
                        continue;
                    }
                    let token = token.rsplit("::").next().unwrap_or(token);
                    match constants.get(token) {
                        Some(values) => pending.extend(values.iter().copied()),
                        None => {
                            missing.insert(format!("{path}: {token} (no such constant)"));
                        }
                    }
                }
            }
        }
        for ((path, name), gates) in indirect {
            let known = INDIRECT_GATES
                .iter()
                .find(|(file, n, _)| path.ends_with(file) && *n == name)
                .map_or(0, |g| g.2);
            if gates != known {
                missing.insert(format!("{path}: {name} ({gates} gates, {known} known)"));
            }
        }
        (missing, seen)
    }

    #[test]
    fn the_tool_scan_catches_every_way_of_gating_a_tool() {
        let cases = [
            (
                "a constant of any name",
                "const REPORTS_TOOL: &str = \"reports\";\n\
                 fn f() { p.require(ResourceType::Tool, REPORTS_TOOL, Action::Execute); }\n",
                "reports",
            ),
            (
                "code after the tests module",
                "#[cfg(test)]\nmod tests {\n    fn t() {}\n}\n\
                 fn f() { caps.allows(ResourceType::Tool, \"later\", Action::Execute); }\n",
                "later",
            ),
            (
                "a requirement type",
                "impl Requirement for X {\n    const RESOURCE_TYPE: ResourceType = \
                 ResourceType::Tool;\n    const KEY: &'static str = \"typed\";\n    \
                 const ACTION: Action = Action::Execute;\n}\n",
                "typed",
            ),
            (
                "a permission string",
                "fn f() { parse(\"tool.spelled:execute\"); }\n",
                "spelled",
            ),
            (
                "a closure over the gate",
                "const OTHER: &str = \"closed\";\nfn f() { let granted = |n: &str| \
                 caps.allows(ResourceType::Tool, n, A); let x = granted(OTHER); }\n",
                "closed",
            ),
            (
                "a variable nobody vouched for",
                "fn f(tool: &str) { p.require(ResourceType::Tool, chosen, Action::Execute); }\n",
                "new.rs: chosen (1 gates, 0 known)",
            ),
        ];
        for (name, source, want) in cases {
            let (missing, _) = tool_gaps(&[("new.rs".into(), source.into())]);
            assert!(missing.contains(want), "{name}: {missing:?}");
        }
    }

    /// Every tool constant and every tool gate of the backend is in `all_tools()`.
    #[test]
    fn all_tools_enumerates_every_tool_the_backend_names() {
        fn sources(dir: &Path, out: &mut Vec<PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap() {
                let path = e.unwrap().path();
                if path.is_dir() {
                    sources(&path, out);
                } else if path.extension().is_some_and(|x| x == "rs") {
                    out.push(path);
                }
            }
        }
        let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut paths = Vec::new();
        for e in std::fs::read_dir(&crates).unwrap() {
            sources(&e.unwrap().path().join("src"), &mut paths);
        }
        let files: Vec<_> = paths
            .iter()
            .map(|p| {
                let text = std::fs::read_to_string(p).unwrap();
                (p.to_string_lossy().into_owned(), text)
            })
            .collect();
        let all = all_tools();
        let unique: BTreeSet<_> = all.iter().collect();
        assert_eq!(unique.len(), all.len(), "no tool twice");
        assert!(PLATFORM_TOOLS.iter().all(|t| all.contains(t)));
        let (missing, seen) = tool_gaps(&files);
        assert!(seen >= 40, "the scan found only {seen} tools");
        assert!(missing.is_empty(), "add to all_tools(): {missing:?}");
    }

    /// An existing tenant gets a tool through a migration: every tool is named by one (from 0084
    /// on) that writes the administrator set.
    #[test]
    fn a_migration_gives_every_tool_to_the_existing_administrator_sets() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../migrations");
        let mut text = String::new();
        for e in std::fs::read_dir(dir).unwrap() {
            let path = e.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let sql = std::fs::read_to_string(&path).unwrap();
            if &name[..4] >= "0084" && sql.contains(SYSTEM_ADMINISTRATOR_SET) {
                text.push_str(&sql);
            }
        }
        let missing: Vec<_> = all_tools()
            .into_iter()
            .filter(|t| !text.contains(&format!("'{t}'")))
            .collect();
        assert!(missing.is_empty(), "no migration gives {missing:?}");
    }

    #[test]
    fn every_tenant_file_gives_the_administrator_every_tool_and_no_retired_tab() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let mut files = Vec::new();
        for dir in ["tenants", "deploy/tenants"] {
            for e in std::fs::read_dir(root.join(dir)).unwrap() {
                let path = e.unwrap().path();
                let path = if path.is_dir() {
                    path.join(FIXTURE_FILE)
                } else {
                    path
                };
                if path.extension().is_some_and(|x| x == "toml") {
                    files.push(path);
                }
            }
        }
        assert!(files.len() >= 5, "{files:?}");
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            assert!(!text.contains("tab.arconte.process"), "{}", file.display());
            let f: TenantFixture = toml::from_str(&text).unwrap();
            let set = f
                .permission_sets
                .iter()
                .find(|s| s.key == SYSTEM_ADMINISTRATOR_SET)
                .unwrap_or_else(|| panic!("{}: no administrator set", file.display()));
            let missing: Vec<_> = all_tools()
                .into_iter()
                .filter(|t| !set.grants.contains(&format!("tool.{t}:execute")))
                .collect();
            assert!(missing.is_empty(), "{} lacks {missing:?}", file.display());
        }
    }

    #[test]
    fn managed_defaults_to_false_and_must_be_a_boolean() {
        let base = "slug = \"acme\"\nname = \"Acme\"\nmodules = []\n[[permission_sets]]\nkey = \"s\"\nlabel = \"S\"\n";
        let set = |extra: &str| -> Result<TenantFixture, String> {
            toml::from_str(&format!("{base}{extra}")).map_err(|e| e.to_string())
        };
        assert!(!set("").unwrap().permission_sets[0].managed);
        assert!(set("managed = true\n").unwrap().permission_sets[0].managed);
        let err = set("managed = \"yes\"\n").unwrap_err();
        assert!(err.contains("managed") && err.contains("boolean"), "{err}");
    }

    #[test]
    fn a_production_file_refuses_dev_fixtures_placeholders_and_implicit_licences() {
        let dir = std::env::temp_dir().join(format!("seed-test-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let load = |text: &str| {
            let f = dir.join("acme.toml");
            std::fs::write(&f, text).unwrap();
            load_tenant_file(&f).map_err(|e| e.to_string())
        };
        let ok = "slug = \"acme\"\nname = \"Acme\"\nmodules = []\n[[users]]\nemail = \"a@x.test\"\ndisplay_name = \"A\"\n";
        assert!(load(ok).is_ok());
        let dev = load(&format!("dev_fixture = true\n{ok}")).unwrap_err();
        assert!(dev.contains("never provisioned"), "{dev}");
        assert!(load(&format!("dev_fixture = false\n{ok}")).is_ok());
        let mail = load(&ok.replace("a@x.test", "a@Change-Me")).unwrap_err();
        assert!(mail.contains("CHANGE-ME placeholder"), "{mail}");
        let mods = load(&ok.replace("modules = []\n", "")).unwrap_err();
        assert!(mods.contains("`modules` must be listed"), "{mods}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
