//! Direct IMAP reading of a client's own mailbox (odd/tasks/email-imap-reader.md, T1, S1, S3-S6):
//! the backend reads the mailbox configured on an `email_mailboxes` row (migration 0077) and hands
//! every new mail to [`email_intake::ingest`], the same entry the n8n webhook uses, so the rules
//! (recipient, licence, `EmailIntake`, attachments, idempotency per message-id) live in one place.
//!
//! **The client's mailbox is never modified (S3).** The reader only runs `EXAMINE` (read-only),
//! `UID SEARCH UID <last+1>:*`, `UID FETCH ... BODY.PEEK[]` (PEEK does not set `\Seen`) and
//! `LOGOUT`: no `STORE`, `MOVE`, `COPY` or `EXPUNGE` exists in this module. What it remembers is a
//! cursor on the mailbox row: the folder's `UIDVALIDITY` and the last UID delivered.
//! * The first poll after enabling (or after pointing the mailbox at another server or folder)
//!   records the folder's current highest UID and reads nothing: only mail that arrives after
//!   connecting is read.
//! * A changed `UIDVALIDITY` (the server renumbered the folder) resets the cursor to the current
//!   highest UID, never re-reads the folder, and leaves a notice in `imap_last_error`.
//! * `last_uid` advances only after `ingest` returned `Ok` for that mail; a mail that fails stops
//!   the batch and is retried by the next poll (at-least-once; `ingest` is idempotent by
//!   (mailbox, message-id)). At most [`BATCH_MAX`] mails per poll; a mail above
//!   [`MAX_RAW_MESSAGE_BYTES`] is skipped and noted (announced size, or, when the server omits or
//!   lies about `RFC822.SIZE`, the bounded 1 MiB `BODY.PEEK[]<offset.n>` pieces stop one byte past the
//!   ceiling) and the cursor goes past it. An answer with no body at all (not an empty message) stops
//!   the batch with the cursor before it; an empty message is delivered like any other.
//!
//! **Recipient.** IMAP has no SMTP envelope, so `ingest` gets the mailbox's own address.
//!
//! **Transport.** TLS only (implicit TLS, port 993 by default; there is no plaintext or STARTTLS
//! mode), verified against the public web roots plus the operator's optional `EMAIL_IMAP_CA_FILE`.
//! Connect, login and every command have timeouts and the whole poll has a deadline.
//!
//! **No internal hosts (SSRF).** The host is typed by an admin, so before connecting (the poll and
//! "probar conexión") it is resolved once and refused (`Failure::Blocked`, a fixed message that names
//! no address) when ANY resolved address is loopback, private, CGNAT, link-local (cloud metadata
//! included), unique-local, unspecified, multicast, broadcast, documentation, reserved or an
//! IPv4-mapped form of those (`is_internal_ip`); the connection then goes to the vetted addresses,
//! never to a second lookup (DNS rebinding), keeping the host name for the TLS certificate check. A
//! literal internal IP is refused already when the admin configures it. `EMAIL_IMAP_ALLOW_PRIVATE_HOSTS`
//! (tests and local development only; a deployment never sets it) switches the check off.
//!
//! **Secrets (S5).** The username and password come from the mailbox's external credential
//! (`auth_type = basic`), decrypted server side with `load_external_credential`, held in memory for
//! one poll and never logged, stored or returned. Errors kept in `imap_last_error` are one of a
//! few fixed messages ([`Failure::message`]); the server's own text is never kept.
//!
//! **Scheduling (S4).** Queue [`QUEUE`]: [`schedule`] ticks every [`TICK`] and enqueues, per active
//! tenant with an enabled mailbox, one job unless one is pending, running or younger than [`GAP`]
//! (`enqueue_job_unless_recent`), so each mailbox is read about every 2 minutes whatever the number
//! of instances. The job polls the tenant's enabled mailboxes one after the other. Each poll takes
//! a lease on its row, so it is the only poll of that mailbox, and no database transaction is open
//! while the network is used. Instances with `EMAIL_IMAP_ENABLED=false` neither schedule nor run it.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use rustls::ClientConfig;
use rustls::RootCertStore;
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, ServerName};
use serde_json::json;
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_stream::StreamExt;
use vantegrate_core_jobs::{JobContext, JobError, JobRunner};
use vantegrate_core_store::email_mailboxes::ImapTarget;
use vantegrate_core_store::jobs::NewJob;
use vantegrate_core_store::{Store, TenantContext};

use crate::app::AppState;
use crate::email_intake::{MAX_RAW_MESSAGE_BYTES, ingest};
use vantegrate_core_types::email_mailbox::is_internal_ip;

pub const QUEUE: &str = "email-imap";
/// How often the scheduler looks for tenants with a mailbox due.
const TICK: Duration = Duration::from_secs(30);
/// Least time between two jobs of one tenant: with the tick, a mailbox is read about every 2 min.
const GAP: Duration = Duration::from_secs(100);
/// Most mails delivered by one poll of one mailbox.
pub const BATCH_MAX: usize = 25;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
/// The whole poll of one mailbox (connection, listing and every delivery).
const POLL_DEADLINE: Duration = Duration::from_secs(90);
/// Lease of a poll on its row: past the deadline, so an alive poll is never taken over.
const POLL_LEASE: Duration = Duration::from_secs(120);

/// Why a connection or a poll did not go well. Each case has one fixed, generic message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// The credential does not exist, is not `basic`, or has no username.
    NoCredential,
    /// The credential could not be opened (no master key, or it does not authenticate).
    CredentialUnreadable,
    Connect,
    /// The host resolves to an internal address (SSRF): nothing was connected to.
    Blocked,
    Tls,
    Login,
    Folder,
    Timeout,
    Protocol,
    /// `ingest` failed for a mail: the batch stopped and it is retried.
    Delivery,
}

impl Failure {
    /// What the admin sees: short, in Spanish, with no secret and no text from the server.
    pub fn message(self) -> &'static str {
        match self {
            Self::NoCredential => {
                "La credencial no existe o no es de tipo «basic» con usuario en Credenciales externas."
            }
            Self::CredentialUnreadable => {
                "No se pudo leer la credencial. Un administrador debe volver a cargarla."
            }
            Self::Connect => "No se pudo conectar con el servidor de correo.",
            Self::Blocked => "El servidor de correo no es una dirección permitida.",
            Self::Tls => "No se pudo establecer la conexión segura (TLS) con el servidor.",
            Self::Login => "El servidor rechazó el usuario o la contraseña.",
            Self::Folder => "No se pudo abrir la carpeta indicada.",
            Self::Timeout => "El servidor de correo tardó demasiado en responder.",
            Self::Protocol => "El servidor de correo respondió algo inesperado.",
            Self::Delivery => {
                "No se pudo entregar un correo; se reintentará en la próxima revisión."
            }
        }
    }
}

const NOTICE_UID_RESET: &str = "La carpeta cambió de identidad en el servidor (UIDVALIDITY): se retomó desde el último correo, sin volver a leerla.";
const NOTICE_TOO_LARGE: &str = "Se omitió un correo que supera el tamaño máximo.";

/// Where and as whom to connect.
pub struct Endpoint<'a> {
    pub host: &'a str,
    pub port: u16,
    pub folder: &'a str,
}

/// The username and password of a mailbox, in memory for one poll. Debug never shows them.
struct Login {
    user: String,
    password: vantegrate_core_store::secrets::ChannelSecret,
}

impl std::fmt::Debug for Login {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Login(***)")
    }
}

// ---- TLS -----------------------------------------------------------------------------------

static TLS: OnceLock<Option<Arc<ClientConfig>>> = OnceLock::new();

fn build_tls(ca_file: Option<&Path>) -> Result<Arc<ClientConfig>, String> {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    if let Some(path) = ca_file {
        for cert in CertificateDer::pem_file_iter(path).map_err(|e| e.to_string())? {
            roots
                .add(cert.map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        }
    }
    // The ring provider, like the rest of the workspace's rustls; it has no post-quantum suites.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

fn tls_config(state: &AppState) -> Result<Arc<ClientConfig>, Failure> {
    TLS.get_or_init(
        || match build_tls(state.config.email_imap_ca_file.as_deref()) {
            Ok(c) => Some(c),
            Err(e) => {
                tracing::error!(error = %e, "email imap: the TLS configuration could not be built");
                None
            }
        },
    )
    .clone()
    .ok_or(Failure::Tls)
}

// ---- The session ---------------------------------------------------------------------------

type Session = async_imap::Session<TlsStream<TcpStream>>;

fn classify(e: &async_imap::error::Error) -> Failure {
    match e {
        async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_) => Failure::Protocol,
        async_imap::error::Error::Io(_) | async_imap::error::Error::ConnectionLost => {
            Failure::Connect
        }
        _ => Failure::Protocol,
    }
}

/// Resolves the host once and vets every address (SSRF): when ANY is internal nothing is connected
/// to. Returns the vetted addresses, so the connection uses them and never a second lookup (DNS
/// rebinding). `allow_private` is the tests/dev flag `EMAIL_IMAP_ALLOW_PRIVATE_HOSTS`.
async fn vetted_addresses(
    endpoint: &Endpoint<'_>,
    allow_private: bool,
) -> Result<Vec<SocketAddr>, Failure> {
    let resolved: Vec<SocketAddr> = timeout(
        CONNECT_TIMEOUT,
        tokio::net::lookup_host((endpoint.host, endpoint.port)),
    )
    .await
    .map_err(|_| Failure::Timeout)?
    .map_err(|_| Failure::Connect)?
    .collect();
    if resolved.is_empty() {
        return Err(Failure::Connect);
    }
    if !allow_private && resolved.iter().any(|a| is_internal_ip(a.ip())) {
        tracing::warn!(
            event = "email.imap.internal_host_refused",
            "an IMAP host resolved to an internal address and was not connected to"
        );
        return Err(Failure::Blocked);
    }
    Ok(resolved)
}

/// Connects (to the vetted addresses, in order) over TLS, reads the greeting and logs in. The
/// original host name is kept for the TLS name check.
async fn open(
    tls: Arc<ClientConfig>,
    endpoint: &Endpoint<'_>,
    login: &Login,
    addresses: Vec<SocketAddr>,
) -> Result<Session, Failure> {
    let mut tcp = None;
    let mut failure = Failure::Connect;
    for address in addresses {
        match timeout(CONNECT_TIMEOUT, TcpStream::connect(address)).await {
            Ok(Ok(stream)) => {
                tcp = Some(stream);
                break;
            }
            Ok(Err(_)) => {}
            Err(_) => failure = Failure::Timeout,
        }
    }
    let tcp = tcp.ok_or(failure)?;
    let name = ServerName::try_from(endpoint.host.to_string()).map_err(|_| Failure::Connect)?;
    let stream = timeout(CONNECT_TIMEOUT, TlsConnector::from(tls).connect(name, tcp))
        .await
        .map_err(|_| Failure::Timeout)?
        .map_err(|_| Failure::Tls)?;
    let mut client = async_imap::Client::new(stream);
    match timeout(COMMAND_TIMEOUT, client.read_response()).await {
        Ok(Ok(Some(_))) => {}
        Ok(_) => return Err(Failure::Protocol),
        Err(_) => return Err(Failure::Timeout),
    }
    match timeout(
        COMMAND_TIMEOUT,
        client.login(&login.user, login.password.expose()),
    )
    .await
    {
        Ok(Ok(session)) => Ok(session),
        Ok(Err((async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_), _))) => {
            Err(Failure::Login)
        }
        Ok(Err((e, _))) => Err(classify(&e)),
        Err(_) => Err(Failure::Timeout),
    }
}

/// Bounds one IMAP command.
async fn within<T>(
    fut: impl std::future::Future<Output = async_imap::error::Result<T>>,
) -> Result<T, Failure> {
    match timeout(COMMAND_TIMEOUT, fut).await {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(e)) => Err(classify(&e)),
        Err(_) => Err(Failure::Timeout),
    }
}

/// `EXAMINE` (read-only): the folder's `UIDVALIDITY` and the highest UID it has now.
async fn examine(session: &mut Session, folder: &str) -> Result<(i64, i64), Failure> {
    let mailbox = match timeout(COMMAND_TIMEOUT, session.examine(folder)).await {
        Ok(Ok(m)) => m,
        Ok(Err(async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_))) => {
            return Err(Failure::Folder);
        }
        Ok(Err(e)) => return Err(classify(&e)),
        Err(_) => return Err(Failure::Timeout),
    };
    let validity = mailbox.uid_validity.ok_or(Failure::Protocol)?;
    let highest = match mailbox.uid_next {
        Some(next) => next.saturating_sub(1),
        None => within(session.uid_search("ALL"))
            .await?
            .into_iter()
            .max()
            .unwrap_or(0),
    };
    Ok((i64::from(validity), i64::from(highest)))
}

async fn logout(session: &mut Session) {
    let _ = timeout(Duration::from_secs(5), session.logout()).await;
}

/// "Probar conexión": connects, logs in and opens the folder read-only.
pub async fn check_connection(
    state: &AppState,
    tenant: &TenantContext,
    endpoint: &Endpoint<'_>,
    credential: &str,
) -> Result<(), Failure> {
    let work = async {
        // Vet the host before anything else: no credential is opened for an internal address.
        let addresses =
            vetted_addresses(endpoint, state.config.email_imap_allow_private_hosts).await?;
        let login = load_login(state, tenant, credential).await?;
        let tls = tls_config(state)?;
        let mut session = open(tls, endpoint, &login, addresses).await?;
        let result = examine(&mut session, endpoint.folder).await.map(|_| ());
        logout(&mut session).await;
        result
    };
    timeout(POLL_DEADLINE, work)
        .await
        .unwrap_or(Err(Failure::Timeout))
}

/// The tenant's `basic` credential `provider`: username and password, decrypted in memory. No
/// transaction stays open afterwards.
async fn load_login(
    state: &AppState,
    tenant: &TenantContext,
    provider: &str,
) -> Result<Login, Failure> {
    let keys = state
        .config
        .channel_keys
        .as_deref()
        .ok_or(Failure::CredentialUnreadable)?;
    let mut tx = state
        .store
        .begin_tenant(tenant)
        .await
        .map_err(|_| Failure::CredentialUnreadable)?;
    let statuses = tx
        .external_credential_statuses()
        .await
        .map_err(|_| Failure::CredentialUnreadable)?;
    let user = statuses
        .into_iter()
        .find(|s| s.provider == provider && s.auth_type == "basic")
        .and_then(|s| s.username)
        .ok_or(Failure::NoCredential)?;
    match tx.load_external_credential(keys, provider).await {
        Ok(Some(password)) => Ok(Login { user, password }),
        Ok(None) => Err(Failure::NoCredential),
        Err(_) => {
            tracing::error!("email imap: a mailbox credential could not be opened");
            Err(Failure::CredentialUnreadable)
        }
    }
}

// ---- One poll ------------------------------------------------------------------------------

/// How a poll ended: a notice to show even though it went well, or the failure.
#[derive(Debug, Default, PartialEq, Eq)]
struct Outcome {
    notice: Option<&'static str>,
    failure: Option<Failure>,
}

impl Outcome {
    fn message(&self) -> Option<&'static str> {
        self.failure.map(Failure::message).or(self.notice)
    }
}

/// Records the cursor in its own short transaction. `false` when the mailbox was reconfigured
/// meanwhile (the poll then stops: its cursor is not the mailbox's any more).
async fn save_cursor(
    state: &AppState,
    tenant: &TenantContext,
    target: &ImapTarget,
    validity: i64,
    last_uid: i64,
) -> Result<bool, Failure> {
    let result = async {
        let mut tx = state.store.begin_tenant(tenant).await?;
        let saved = tx
            .save_email_imap_cursor(target, validity, last_uid)
            .await?;
        tx.commit().await?;
        Ok::<_, vantegrate_core_store::StoreError>(saved)
    }
    .await;
    result.map_err(|e| {
        tracing::error!(error = %e, "email imap: saving the cursor failed");
        Failure::Protocol
    })
}

async fn poll_session(
    state: &AppState,
    tenant: &TenantContext,
    target: &ImapTarget,
    session: &mut Session,
) -> Result<Outcome, Failure> {
    let (validity, highest) = examine(session, &target.folder).await?;
    let last_uid = match (target.uid_validity, target.last_uid) {
        (Some(v), Some(last)) if v == validity => last,
        (None, _) | (_, None) => {
            // First poll: only mail that arrives from now on.
            save_cursor(state, tenant, target, validity, highest).await?;
            return Ok(Outcome::default());
        }
        (Some(_), Some(_)) => {
            save_cursor(state, tenant, target, validity, highest).await?;
            tracing::warn!(
                event = "email.imap.uidvalidity_reset",
                tenant = %tenant.slug(),
                mailbox = %target.id,
                "the folder's UIDVALIDITY changed: cursor reset to its highest UID"
            );
            return Ok(Outcome {
                notice: Some(NOTICE_UID_RESET),
                failure: None,
            });
        }
    };
    let first = last_uid.saturating_add(1);
    let found = within(session.uid_search(format!("UID {first}:*"))).await?;
    // `n:*` always includes the last message, even when it is older than `n`.
    let mut uids: Vec<u32> = found
        .into_iter()
        .filter(|u| i64::from(*u) >= first)
        .collect();
    uids.sort_unstable();
    uids.truncate(BATCH_MAX);
    if uids.is_empty() {
        return Ok(Outcome::default());
    }
    let sizes = sizes_of(session, &uids).await?;
    let recipients = [target.own_address.clone()];
    let mut outcome = Outcome::default();
    for uid in uids {
        let announced_too_large = sizes
            .get(&uid)
            .is_some_and(|s| usize::try_from(*s).map_or(true, |n| n > MAX_RAW_MESSAGE_BYTES));
        let fetched = if announced_too_large {
            Fetched::TooLarge
        } else {
            fetch_raw(session, uid).await?
        };
        match fetched {
            Fetched::Body(raw) => {
                if let Err(e) = ingest(state, &recipients, &raw).await {
                    tracing::warn!(
                        event = "email.imap.delivery_failed",
                        tenant = %tenant.slug(),
                        mailbox = %target.id,
                        error_code = e.code,
                        "a mail could not be delivered; the batch stops and it is retried"
                    );
                    outcome.failure = Some(Failure::Delivery);
                    return Ok(outcome);
                }
            }
            Fetched::TooLarge => outcome.notice = Some(NOTICE_TOO_LARGE),
            // The server answered the FETCH without any body: not an empty message. The cursor
            // stays before it and nothing after it is read; the next poll asks again.
            Fetched::NoBody => {
                outcome.failure = Some(Failure::Protocol);
                return Ok(outcome);
            }
            // Expunged between the search and the fetch: nothing to deliver.
            Fetched::Gone => {}
        }
        // Delivered (or gone, or too large to take): the cursor moves past it.
        if !save_cursor(state, tenant, target, validity, i64::from(uid)).await? {
            return Ok(outcome);
        }
    }
    Ok(outcome)
}

/// `UID FETCH <uids> (UID RFC822.SIZE)`: the sizes, without downloading anything.
async fn sizes_of(session: &mut Session, uids: &[u32]) -> Result<HashMap<u32, u32>, Failure> {
    let set = uids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let mut stream = within(session.uid_fetch(set, "(UID RFC822.SIZE)")).await?;
    let mut sizes = HashMap::new();
    loop {
        match timeout(COMMAND_TIMEOUT, stream.next()).await {
            Ok(Some(Ok(f))) => {
                if let (Some(uid), Some(size)) = (f.uid, f.size) {
                    sizes.insert(uid, size);
                }
            }
            Ok(Some(Err(e))) => return Err(classify(&e)),
            Ok(None) => return Ok(sizes),
            Err(_) => return Err(Failure::Timeout),
        }
    }
}

/// What the server gave for one UID.
enum Fetched {
    Body(Vec<u8>),
    /// More than [`MAX_RAW_MESSAGE_BYTES`]: it can never be delivered.
    TooLarge,
    /// A FETCH answer for the UID with no body in it (not the same as an empty body).
    NoBody,
    /// No answer for the UID: the message is gone.
    Gone,
}

/// Bytes asked for by one partial FETCH: keeps every answer small enough for the IMAP parser (which
/// re-scans a literal as it grows) and each command inside its timeout.
const CHUNK: usize = 1024 * 1024;

/// One partial answer for `uid`: whether the server answered for it at all and the body part, if any.
async fn fetch_part(
    session: &mut Session,
    uid: u32,
    offset: usize,
    len: usize,
) -> Result<(bool, Option<Vec<u8>>), Failure> {
    let query = format!("(UID BODY.PEEK[]<{offset}.{len}>)");
    let mut stream = within(session.uid_fetch(uid.to_string(), query)).await?;
    let mut answered = false;
    let mut part = None;
    loop {
        match timeout(COMMAND_TIMEOUT, stream.next()).await {
            Ok(Some(Ok(f))) => {
                if f.uid == Some(uid) {
                    answered = true;
                    part = f.body().map(<[u8]>::to_vec);
                }
            }
            Ok(Some(Err(e))) => return Err(classify(&e)),
            Ok(None) => return Ok((answered, part)),
            Err(_) => return Err(Failure::Timeout),
        }
    }
}

/// The raw message, read in `BODY.PEEK[]<offset.n>` pieces (PEEK: never marks it read) and never
/// more than the ceiling plus one byte, whatever the server announced (or left out of
/// `RFC822.SIZE`): one byte past the ceiling means the mail is over it.
async fn fetch_raw(session: &mut Session, uid: u32) -> Result<Fetched, Failure> {
    let limit = MAX_RAW_MESSAGE_BYTES + 1;
    let mut raw: Vec<u8> = Vec::new();
    let mut first = true;
    loop {
        let want = CHUNK.min(limit - raw.len());
        let (answered, part) = fetch_part(session, uid, raw.len(), want).await?;
        let Some(part) = part else {
            if first {
                return Ok(if answered {
                    Fetched::NoBody
                } else {
                    Fetched::Gone
                });
            }
            break; // past the end of the message
        };
        first = false;
        raw.extend_from_slice(&part);
        if part.len() < want || raw.len() >= limit {
            break;
        }
    }
    Ok(if raw.len() > MAX_RAW_MESSAGE_BYTES {
        Fetched::TooLarge
    } else {
        Fetched::Body(raw)
    })
}

/// One poll of one mailbox, with its credential, from connection to logout.
async fn poll(state: &AppState, tenant: &TenantContext, target: &ImapTarget) -> Outcome {
    let work = async {
        let port = u16::try_from(target.port).map_err(|_| Failure::Connect)?;
        let endpoint = Endpoint {
            host: &target.host,
            port,
            folder: &target.folder,
        };
        let addresses =
            vetted_addresses(&endpoint, state.config.email_imap_allow_private_hosts).await?;
        let login = load_login(state, tenant, &target.credential).await?;
        let tls = tls_config(state)?;
        let mut session = open(tls, &endpoint, &login, addresses).await?;
        let result = poll_session(state, tenant, target, &mut session).await;
        logout(&mut session).await;
        result
    };
    match timeout(POLL_DEADLINE, work).await {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(failure)) => Outcome {
            notice: None,
            failure: Some(failure),
        },
        Err(_) => Outcome {
            notice: None,
            failure: Some(Failure::Timeout),
        },
    }
}

/// Polls one enabled mailbox if no other poll holds it, and records how it went.
async fn poll_one(
    state: &AppState,
    tenant: &TenantContext,
    id: uuid::Uuid,
) -> Result<(), JobError> {
    let target = {
        let mut tx = state.store.begin_tenant(tenant).await?;
        let target = tx.claim_email_imap_poll(id, POLL_LEASE).await?;
        tx.commit().await?;
        target
    };
    let Some(target) = target else {
        return Ok(());
    };
    let outcome = poll(state, tenant, &target).await;
    if let Some(failure) = outcome.failure {
        tracing::warn!(
            event = "email.imap.poll_failed",
            tenant = %tenant.slug(),
            mailbox = %target.id,
            failure = ?failure,
            "imap poll failed"
        );
    }
    let mut tx = state.store.begin_tenant(tenant).await?;
    tx.finish_email_imap_poll(id, outcome.message()).await?;
    tx.commit().await?;
    Ok(())
}

// ---- The job and its scheduler ---------------------------------------------------------------

/// Registers the handler of [`QUEUE`] (a no-op on an instance with `EMAIL_IMAP_ENABLED=false`).
pub fn register(runner: JobRunner, state: AppState) -> JobRunner {
    if !state.config.email_imap_enabled {
        return runner;
    }
    runner.register(QUEUE, move |ctx| {
        let state = state.clone();
        async move { handle(state, ctx).await }
    })
}

async fn handle(state: AppState, ctx: JobContext) -> Result<(), JobError> {
    let JobContext { tenant, .. } = ctx;
    let targets = {
        let mut tx = state.store.begin_tenant(&tenant).await?;
        tx.list_email_imap_targets().await?
    };
    // One mailbox's database error must not stop the tenant's others: it is logged and the rest are
    // polled. The job fails (retry with backoff) only when every mailbox failed.
    let total = targets.len();
    let mut failed = 0;
    let mut last = None;
    for target in targets {
        if let Err(e) = poll_one(&state, &tenant, target.id).await {
            tracing::error!(
                event = "email.imap.mailbox_failed",
                tenant = %tenant.slug(),
                mailbox = %target.id,
                error = %e,
                "a mailbox could not be polled; the tenant's other mailboxes go on"
            );
            failed += 1;
            last = Some(e);
        }
    }
    match last {
        Some(e) if failed == total => Err(e),
        _ => Ok(()),
    }
}

/// Enqueues the job of every active tenant that has an enabled mailbox and none due. Returns how
/// many were enqueued; stops between tenants once `stop` is true.
pub async fn enqueue_due(store: &Store, stop: &watch::Receiver<bool>) -> usize {
    let tenants = match store.list_active_tenants().await {
        Ok(t) => t,
        Err(e) => {
            tracing::error!(error = %e, "email imap: listing tenants failed");
            return 0;
        }
    };
    let mut enqueued = 0;
    for tenant in &tenants {
        if *stop.borrow() {
            break;
        }
        let result = async {
            let mut tx = store.begin_tenant(tenant).await?;
            if !tx.has_email_imap_targets().await? {
                return Ok(false);
            }
            let job = tx
                .enqueue_job_unless_recent(
                    &NewJob {
                        queue: QUEUE,
                        payload: json!({}),
                        delay: Duration::ZERO,
                        max_attempts: 1,
                    },
                    GAP,
                )
                .await?;
            tx.commit().await?;
            Ok::<_, vantegrate_core_store::StoreError>(job.is_some())
        }
        .await;
        match result {
            Ok(true) => enqueued += 1,
            Ok(false) => {}
            Err(e) => {
                tracing::error!(tenant = %tenant.slug(), error = %e, "email imap: scheduling failed");
            }
        }
    }
    enqueued
}

/// Runs until `stop` turns true: one [`enqueue_due`] at start and then every [`TICK`].
pub async fn schedule(store: Store, mut stop: watch::Receiver<bool>) {
    while !*stop.borrow() {
        enqueue_due(&store, &stop).await;
        tokio::select! {
            () = tokio::time::sleep(TICK) => {}
            _ = stop.changed() => {}
        }
    }
}
