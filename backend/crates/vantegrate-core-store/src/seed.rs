//! Dev/test seed. Tenants and their users are declared in `tenants/<slug>/tenant.toml` files at
//! the repository root (S14) and are DEV/TEST FIXTURES ONLY: only files that declare
//! `dev_fixture = true` are seeded; any other `tenant.toml` (a real tenant definition) is skipped
//! and reported (S16), so it can never be seeded with a dev password by accident. Run as the
//! owner role (the app role cannot write `tenants`). Idempotent.

use std::path::{Path, PathBuf};

use serde::Deserialize;
use sqlx::Row;
use uuid::Uuid;
use vantegrate_core_types::canonical_email;

use crate::tenant::TenantContext;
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
    /// Must be `true`: the explicit "this is a dev/test fixture, not a production tenant" mark.
    pub dev_fixture: bool,
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub users: Vec<UserFixture>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UserFixture {
    pub email: String,
    pub display_name: String,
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
        let fixture: TenantFixture = toml::from_str(&text).map_err(|e| invalid(e.to_string()))?;
        if !is_valid_slug(&fixture.slug) {
            return Err(invalid(format!("'{}' is not a valid slug", fixture.slug)));
        }
        if entry.file_name().to_string_lossy() != fixture.slug {
            return Err(invalid(format!(
                "slug '{}' must equal its directory name",
                fixture.slug
            )));
        }
        if let Some(u) = fixture
            .users
            .iter()
            .find(|u| canonical_email(&u.email).is_none() || u.display_name.trim().is_empty())
        {
            return Err(invalid(format!("user {u:?} has an empty field")));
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
        let tenant_id: Uuid = sqlx::query(
            "INSERT INTO tenants (id, slug, name) VALUES ($1, $2, $3) \
             ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id",
        )
        .bind(new_id())
        .bind(&fixture.slug)
        .bind(&fixture.name)
        .fetch_one(&store.pool)
        .await?
        .get("id");

        let tenant = TenantContext::new(tenant_id, fixture.slug.clone());
        let mut tx = store.begin_tenant(&tenant).await?;
        for user in &fixture.users {
            sqlx::query(
                "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
                 VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, email) DO NOTHING",
            )
            .bind(new_id())
            .bind(tenant_id)
            .bind(canonical_email(&user.email).ok_or(StoreError::InvalidEmail)?)
            .bind(password_hash)
            .bind(&user.display_name)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn repository_fixtures_declare_acme_and_globex_with_a_shared_email() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tenants");
        let loaded = load_fixtures(&root).unwrap();
        assert!(loaded.skipped.is_empty(), "{:?}", loaded.skipped);
        let all = loaded.fixtures;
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
}
