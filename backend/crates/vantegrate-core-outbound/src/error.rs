//! One typed error for every outbound call. Handlers (core-api) turn it into problem+json; the
//! messages never contain upstream bodies, URLs, keys or tokens (a webhook URL often carries a
//! secret in its path).

use std::fmt;

/// Which upstream a call went to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    OpenRouter,
    N8n,
    Meta,
}

impl Target {
    pub fn name(self) -> &'static str {
        match self {
            Self::OpenRouter => "OpenRouter",
            Self::N8n => "n8n",
            Self::Meta => "Meta",
        }
    }
}

impl fmt::Display for Target {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

pub const UPSTREAM_ERROR: &str = "UPSTREAM_ERROR";
pub const UPSTREAM_TIMEOUT: &str = "UPSTREAM_TIMEOUT";
pub const UPSTREAM_NOT_CONFIGURED: &str = "UPSTREAM_NOT_CONFIGURED";
/// TS code of `parseChatCompletionBody` (`chat/console/openrouter.ts`).
pub const UPSTREAM_MALFORMED: &str = "UPSTREAM_MALFORMED";

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum OutboundError {
    /// The URL (and key, for OpenRouter) are not configured: 503.
    #[error("{0} is not configured")]
    NotConfigured(Target),
    /// Connect or total timeout elapsed: 504.
    #[error("{0} did not answer within its timeout")]
    Timeout(Target),
    /// Connection refused, DNS failure, TLS failure, broken stream: 502.
    #[error("{0} is unreachable")]
    Unreachable(Target),
    /// Any non-2xx answer (redirects are not followed): 502.
    #[error("{target} returned HTTP {status}")]
    Status { target: Target, status: u16 },
    /// The response body is larger than the configured cap: 502.
    #[error("{target} response is larger than {limit} bytes")]
    ResponseTooLarge { target: Target, limit: usize },
    /// 2xx whose body is not what the wrapper needs: 502.
    #[error("{target} returned an invalid response: {reason}")]
    Malformed {
        target: Target,
        reason: &'static str,
    },
}

impl OutboundError {
    /// Stable machine code (`code` member of the problem document).
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured(_) => UPSTREAM_NOT_CONFIGURED,
            Self::Timeout(_) => UPSTREAM_TIMEOUT,
            Self::Malformed { .. } => UPSTREAM_MALFORMED,
            Self::Unreachable(_) | Self::Status { .. } | Self::ResponseTooLarge { .. } => {
                UPSTREAM_ERROR
            }
        }
    }

    /// HTTP status the API answers with: 503, 504 or 502.
    pub fn http_status(&self) -> u16 {
        match self {
            Self::NotConfigured(_) => 503,
            Self::Timeout(_) => 504,
            _ => 502,
        }
    }
}
