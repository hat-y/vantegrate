//! Authentication primitives: password hashing (argon2id, PHC strings), HS256 access tokens
//! ([`jwt`]) and opaque refresh tokens ([`refresh`]). No HTTP and no SQL in this crate.

pub mod jwt;
pub mod password;
pub mod password_strength;
pub mod rate_limit;
pub mod refresh;

pub use password::{HashError, hash_password, verify_dummy_password, verify_password};
pub use password_strength::{PasswordContext, Strength, estimate as estimate_password_strength};
pub use rate_limit::{
    ForgotLimitConfig, ForgotLimiter, KeyedLimiter, Limited, LoginLimiter, RateLimitConfig,
};
pub use refresh::{hash_refresh_token, new_link_token, new_refresh_token};

/// Access token (JWT) lifetime and the `Max-Age` of its cookie. Same value as the TS baseline's
/// `JWT_ACCESS_TTL=15m`.
pub const ACCESS_TTL_SECS: u64 = 15 * 60;
/// Refresh token lifetime and the `Max-Age` of its cookie (TS `JWT_REFRESH_TTL=30d`).
pub const REFRESH_TTL_SECS: u64 = 30 * 24 * 60 * 60;
pub mod turn_pass;
pub mod webhook;
