# vantegrate-integration-tests

Black-box HTTP conformance suite (`api_contracts/`). It only speaks HTTP to a running
server, so the same tests verify the TS baseline (`braviktools-back`) and, later, the Rust
backend. Tests are `#[ignore = "requires CONTRACT_BASE_URL"]`, so plain `cargo test --workspace`
stays green without a server.

## Environment

| Variable | Meaning |
|---|---|
| `CONTRACT_BASE_URL` | Server root, e.g. `http://127.0.0.1:3917` |
| `CONTRACT_TARGET` | `ts` (default) or `rust` |
| `CONTRACT_USERNAME` / `CONTRACT_PASSWORD` | Seeded login user |

All target differences from `docs/adr/0001-rust-api-contract-differences.md` (path prefix,
error envelope, ID format, login identifier) live in `api_contracts/adapter.rs`. Test bodies
must not branch on the target; add a new difference to the ADR first, then to the adapter.

## Against the TS baseline

```sh
scripts/contracts/run-ts-baseline.sh
```

Creates a throwaway database on local Postgres, migrates and seeds it from
`~/projects/braviktools-back` (read and run only), starts the server, runs the suite, then
stops the server and drops the database. Override `TS_REPO`, `CONTRACT_PORT`, `PGUSER_NAME`.

## Against a running server (manual)

```sh
CONTRACT_TARGET=ts CONTRACT_BASE_URL=http://127.0.0.1:3917 \
CONTRACT_USERNAME=... CONTRACT_PASSWORD=... \
  cargo test -p vantegrate-integration-tests --test api_contracts -- --ignored
```

## Against Rust (from T7/T8 on)

Start the Rust API against a migrated, seeded database and run the same command with
`CONTRACT_TARGET=rust` and the Rust base URL. Rust-only checks (RFC 9457 shape, UUIDv7) run
automatically inside the adapter.

## Known TS baseline quirks (not asserted)

- Refresh-token reuse returns 401, but the TS service revokes the token family inside the
  transaction that then throws, so the revocation rolls back and the newest token of that
  family still works. The shared tests only assert that the reused token fails; Rust should
  revoke the family and get a Rust-only test in T8.
