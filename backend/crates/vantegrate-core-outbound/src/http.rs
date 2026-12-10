//! The one transport behind both clients.

use std::time::{Duration, Instant};

use reqwest::Url;

use crate::config::Secret;
use crate::error::{OutboundError, Target};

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

fn classify(target: Target, e: &reqwest::Error) -> OutboundError {
    if e.is_timeout() {
        OutboundError::Timeout(target)
    } else {
        OutboundError::Unreachable(target)
    }
}
