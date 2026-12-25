//! The one transport behind both clients.

use std::time::{Duration, Instant};

use reqwest::Url;

use crate::config::Secret;
use crate::error::{OutboundError, Target};
use crate::llm::LlmError;

#[derive(Clone)]
pub(crate) struct Transport {
    client: reqwest::Client,
    max_response_bytes: usize,
}

impl Transport {
    pub(crate) fn new(
        connect_timeout: Duration,
        max_response_bytes: usize,
    ) -> Result<Self, reqwest::Error> {
        // Redirects are never followed: a 3xx could carry the bearer key to another host.
        let client = reqwest::Client::builder()
            .connect_timeout(connect_timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            client,
            max_response_bytes,
        })
    }

    /// One GET with a bearer token; returns the status and the body (any status), refusing a
    /// body larger than `limit` bytes. Never retried. Logs target, host, status and latency only.
    pub(crate) async fn get_any_status(
        &self,
        target: Target,
        url: &Url,
        bearer: &Secret,
        timeout: Duration,
        limit: usize,
    ) -> Result<(u16, Vec<u8>), OutboundError> {
        let started = Instant::now();
        let mut status = None;
        let result = self
            .exchange_get(target, url, bearer, timeout, limit, &mut status)
            .await;
        let latency_ms = started.elapsed().as_millis() as u64;
        let host = url.host_str().unwrap_or_default();
        let status = status.map(u64::from);
        match &result {
            Ok(_) => tracing::info!(target: "outbound", upstream = target.name(), host, status,
                latency_ms, outcome = "ok", "outbound call"),
            Err(e) => tracing::warn!(target: "outbound", upstream = target.name(), host, status,
                latency_ms, outcome = e.code(), "outbound call failed"),
        }
        result
    }

    async fn exchange_get(
        &self,
        target: Target,
        url: &Url,
        bearer: &Secret,
        timeout: Duration,
        limit: usize,
        status_out: &mut Option<u16>,
    ) -> Result<(u16, Vec<u8>), OutboundError> {
        let mut response = self
            .client
            .get(url.clone())
            .timeout(timeout)
            .bearer_auth(bearer.expose())
            .send()
            .await
            .map_err(|e| classify(target, &e))?;
        let status = response.status().as_u16();
        *status_out = Some(status);
        let too_large = OutboundError::ResponseTooLarge { target, limit };
        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err(too_large);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| classify(target, &e))? {
            if bytes.len() + chunk.len() > limit {
                return Err(too_large);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok((status, bytes))
    }

    /// One POST of a JSON body; returns the status and raw body of a 2xx answer. Never retried.
    pub(crate) async fn post_json(
        &self,
        target: Target,
        url: &Url,
        bearer: Option<&Secret>,
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<(u16, Vec<u8>), OutboundError> {
        self.post(target, url, bearer, body, timeout, false).await
    }

    /// Like [`Self::post_json`] but a non-2xx answer is returned too (status and bounded body):
    /// Meta puts the reason of a refusal (error code and title) in the body.
    pub(crate) async fn post_json_any_status(
        &self,
        target: Target,
        url: &Url,
        bearer: Option<&Secret>,
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<(u16, Vec<u8>), OutboundError> {
        self.post(target, url, bearer, body, timeout, true).await
    }

    async fn post(
        &self,
        target: Target,
        url: &Url,
        bearer: Option<&Secret>,
        body: Vec<u8>,
        timeout: Duration,
        any_status: bool,
    ) -> Result<(u16, Vec<u8>), OutboundError> {
        let started = Instant::now();
        let mut status = None;
        let result = self
            .exchange(target, url, bearer, body, timeout, any_status, &mut status)
            .await;
        // Target, host, status, latency: never the URL (a webhook path is a credential), a body
        // or a header.
        let latency_ms = started.elapsed().as_millis() as u64;
        let host = url.host_str().unwrap_or_default();
        let status = status.map(u64::from);
        match &result {
            Ok(_) => tracing::info!(
                target: "outbound",
                upstream = target.name(),
                host,
                status,
                latency_ms,
                outcome = "ok",
                "outbound call"
            ),
            Err(e) => tracing::warn!(
                target: "outbound",
                upstream = target.name(),
                host,
                status,
                latency_ms,
                outcome = e.code(),
                "outbound call failed"
            ),
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn exchange(
        &self,
        target: Target,
        url: &Url,
        bearer: Option<&Secret>,
        body: Vec<u8>,
        timeout: Duration,
        any_status: bool,
        status_out: &mut Option<u16>,
    ) -> Result<(u16, Vec<u8>), OutboundError> {
        let mut request = self
            .client
            .post(url.clone())
            .timeout(timeout)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body);
        if let Some(key) = bearer {
            request = request.bearer_auth(key.expose());
        }
        let mut response = request.send().await.map_err(|e| classify(target, &e))?;
        let status = response.status();
        *status_out = Some(status.as_u16());
        if !status.is_success() && !any_status {
            return Err(OutboundError::Status {
                target,
                status: status.as_u16(),
            });
        }
        let limit = self.max_response_bytes;
        let too_large = OutboundError::ResponseTooLarge { target, limit };
        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err(too_large);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| classify(target, &e))? {
            if bytes.len() + chunk.len() > limit {
                return Err(too_large);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok((status.as_u16(), bytes))
    }
}

impl Transport {
    /// POST that returns the live response of a 2xx answer, to be read incrementally (SSE).
    /// 429 and other non-2xx answers become [`LlmError`]; the body of a refusal is never read.
    pub(crate) async fn post_stream(
        &self,
        url: &Url,
        bearer: &Secret,
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<reqwest::Response, LlmError> {
        let started = Instant::now();
        let result = self
            .client
            .post(url.clone())
            .timeout(timeout)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "text/event-stream")
            .bearer_auth(bearer.expose())
            .body(body)
            .send()
            .await;
        let host = url.host_str().unwrap_or_default();
        let latency_ms = started.elapsed().as_millis() as u64;
        let response = match result {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(target: "outbound", upstream = "OpenRouter", host, latency_ms,
                    outcome = "unreachable", "outbound stream failed");
                return Err(if e.is_timeout() {
                    LlmError::Timeout
                } else {
                    LlmError::Unreachable
                });
            }
        };
        let status = response.status();
        tracing::info!(target: "outbound", upstream = "OpenRouter", host,
            status = u64::from(status.as_u16()), latency_ms, "outbound stream opened");
        if status.is_success() {
            return Ok(response);
        }
        if status.as_u16() == 429 {
            let retry_after = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().parse::<u64>().ok())
                .map(Duration::from_secs);
            return Err(LlmError::RateLimited { retry_after });
        }
        Err(LlmError::Upstream {
            status: status.as_u16(),
        })
    }
}

impl Transport {
    /// One POST whose answer is handed over as it arrives, whatever its status. The caller decides
    /// whether to read the body.
    pub(crate) async fn post_open(
        &self,
        target: Target,
        url: &Url,
        bearer: &Secret,
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<reqwest::Response, OutboundError> {
        let started = Instant::now();
        let result = self
            .client
            .post(url.clone())
            .timeout(timeout)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .bearer_auth(bearer.expose())
            .body(body)
            .send()
            .await
            .map_err(|e| classify(target, &e));
        let host = url.host_str().unwrap_or_default();
        let latency_ms = started.elapsed().as_millis() as u64;
        match &result {
            Ok(response) => tracing::info!(target: "outbound", upstream = target.name(), host,
                status = u64::from(response.status().as_u16()), latency_ms, "outbound call opened"),
            Err(e) => tracing::warn!(target: "outbound", upstream = target.name(), host,
                latency_ms, outcome = e.code(), "outbound call failed"),
        }
        result
    }
}

fn classify(target: Target, e: &reqwest::Error) -> OutboundError {
    if e.is_timeout() {
        OutboundError::Timeout(target)
    } else {
        OutboundError::Unreachable(target)
    }
}
