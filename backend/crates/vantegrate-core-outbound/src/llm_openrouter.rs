//! [`OpenRouterProvider`]: OpenAI-compatible streaming chat completions over SSE.
//!
//! Logging: only what `Transport` logs elsewhere (host, status, latency). The API key and the
//! message contents never reach a log line or an error value.

use std::collections::BTreeMap;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::config::OpenRouterConfig;
use crate::http::Transport;
use crate::llm::{
    LlmChunk, LlmError, LlmFuture, LlmMessage, LlmPart, LlmProvider, LlmRequest, LlmStream,
};

/// Total time a streamed answer may take (the config timeout is for short one-shot calls).
const STREAM_TOTAL_TIMEOUT: Duration = Duration::from_secs(120);
/// A single SSE line larger than this is refused (a hostile or broken upstream).
const MAX_LINE_BYTES: usize = 1024 * 1024;

#[derive(Clone)]
pub struct OpenRouterProvider {
    transport: Transport,
    config: OpenRouterConfig,
}

impl OpenRouterProvider {
    pub(crate) fn new(transport: Transport, config: OpenRouterConfig) -> Self {
        Self { transport, config }
    }
}

fn request_body(request: &LlmRequest) -> Value {
    let messages: Vec<Value> = request
        .messages
        .iter()
        .map(|m| match m {
            LlmMessage::System { content } => json!({"role": "system", "content": content}),
            LlmMessage::User { content } => json!({"role": "user", "content": content}),
            LlmMessage::UserParts { content, parts } => {
                let mut blocks = vec![json!({"type": "text", "text": content})];
                blocks.extend(parts.iter().map(|p| match p {
                    LlmPart::Image { data_url } => {
                        json!({"type": "image_url", "image_url": {"url": data_url}})
                    }
                    LlmPart::File { filename, data_url } => json!({
                        "type": "file",
                        "file": {"filename": filename, "file_data": data_url},
                    }),
                }));
                json!({"role": "user", "content": blocks})
            }
            LlmMessage::Assistant {
                content,
                tool_calls,
            } => {
                let mut v = json!({"role": "assistant", "content": content});
                if !tool_calls.is_empty() {
                    v["tool_calls"] = tool_calls
                        .iter()
                        .map(|c| {
                            json!({
                                "id": c.id,
                                "type": "function",
                                "function": {"name": c.name, "arguments": c.arguments_json},
                            })
                        })
                        .collect();
                }
                v
            }
            LlmMessage::Tool {
                tool_call_id,
                content,
            } => json!({"role": "tool", "tool_call_id": tool_call_id, "content": content}),
        })
        .collect();
    let mut body = json!({
        "model": request.model,
        "messages": messages,
        "stream": true,
        "stream_options": {"include_usage": true},
        "max_tokens": request.max_output_tokens,
    });
    if !request.tools.is_empty() {
        body["tools"] = request
            .tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters,
                    },
                })
            })
            .collect();
    }
    body
}

impl LlmProvider for OpenRouterProvider {
    fn stream_chat(&self, request: LlmRequest) -> LlmFuture<'_> {
        Box::pin(async move {
            let mut url = self.config.base_url.clone();
            let path = format!(
                "{}/api/v1/chat/completions",
                url.path().trim_end_matches('/')
            );
            url.set_path(&path);
            let body = request_body(&request).to_string().into_bytes();
            let response = self
                .transport
                .post_stream(&url, &self.config.api_key, body, STREAM_TOTAL_TIMEOUT)
                .await?;
            let (tx, rx) = mpsc::channel(32);
            let task = tokio::spawn(pump(response, tx));
            Ok(LlmStream::new(rx, task))
        })
    }
}

/// Reads the body and forwards parsed chunks. Stops as soon as the consumer drops the stream.
async fn pump(mut response: reqwest::Response, tx: mpsc::Sender<Result<LlmChunk, LlmError>>) {
    let mut parser = SseParser::default();
    loop {
        let next = tokio::select! {
            () = tx.closed() => return,
            next = response.chunk() => next,
        };
        let mut chunks = Vec::new();
        let step = match next {
            Ok(Some(bytes)) => parser.feed(&bytes, &mut chunks),
            Ok(None) => parser.finish(&mut chunks),
            Err(e) if e.is_timeout() => Err(LlmError::Timeout),
            Err(_) => Err(LlmError::Unreachable),
        };
        // Chunks decoded before an error are still delivered, then the error.
        let last = step.is_err() || parser.is_done();
        let mut chunks: Vec<_> = chunks.into_iter().map(Ok).collect();
        if let Err(e) = step {
            chunks.push(Err(e));
        }
        for c in chunks {
            if tx.send(c).await.is_err() {
                return;
            }
        }
        if last {
            return;
        }
    }
}

#[derive(Default)]
struct PendingCall {
    id: String,
    name: String,
    arguments: String,
}

/// Incremental SSE decoder for OpenRouter chat-completion chunks. Pure: bytes in, chunks out.
#[derive(Default)]
pub(crate) struct SseParser {
    buf: Vec<u8>,
    calls: BTreeMap<u64, PendingCall>,
    finish_reason: Option<String>,
    done: bool,
}

fn malformed(reason: &'static str) -> LlmError {
    LlmError::Malformed { reason }
}

impl SseParser {
    pub(crate) fn is_done(&self) -> bool {
        self.done
    }

    pub(crate) fn feed(&mut self, bytes: &[u8], out: &mut Vec<LlmChunk>) -> Result<(), LlmError> {
        if self.done {
            return Ok(());
        }
        self.buf.extend_from_slice(bytes);
        while let Some(pos) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            self.line(&line[..line.len() - 1], out)?;
            if self.done {
                self.buf.clear();
                return Ok(());
            }
        }
        if self.buf.len() > MAX_LINE_BYTES {
            return Err(malformed("SSE line too long"));
        }
        Ok(())
    }

    /// The body ended. Healthy only if `[DONE]` or a finish reason was seen.
    pub(crate) fn finish(&mut self, out: &mut Vec<LlmChunk>) -> Result<(), LlmError> {
        if self.done {
            return Ok(());
        }
        if !self.buf.iter().all(u8::is_ascii_whitespace) {
            let line = std::mem::take(&mut self.buf);
            self.line(&line, out)?;
            if self.done {
                return Ok(());
            }
        }
        if self.finish_reason.is_none() {
            return Err(malformed("stream ended before completion"));
        }
        self.complete(out);
        Ok(())
    }

    fn line(&mut self, raw: &[u8], out: &mut Vec<LlmChunk>) -> Result<(), LlmError> {
        let line = std::str::from_utf8(raw).map_err(|_| malformed("SSE line is not UTF-8"))?;
        let line = line.trim_end_matches('\r');
        // Blank separators and `:` comments (OpenRouter's keep-alive) carry nothing.
        let Some(data) = line.strip_prefix("data:") else {
            return Ok(());
        };
        let data = data.trim();
        if data == "[DONE]" {
            self.complete(out);
            return Ok(());
        }
        let json: Value =
            serde_json::from_str(data).map_err(|_| malformed("data line is not JSON"))?;
        self.event(&json, out)
    }

    fn event(&mut self, json: &Value, out: &mut Vec<LlmChunk>) -> Result<(), LlmError> {
        if let Some(err) = json.get("error") {
            let status = err
                .get("code")
                .and_then(Value::as_u64)
                .and_then(|c| u16::try_from(c).ok())
                .filter(|c| (400..600).contains(c))
                .unwrap_or(502);
            return Err(if status == 429 {
                LlmError::RateLimited { retry_after: None }
            } else {
                LlmError::Upstream { status }
            });
        }
        if let Some(usage) = json.get("usage").filter(|u| u.is_object()) {
            let n = |v: Option<&Value>| v.and_then(Value::as_u64).unwrap_or(0);
            out.push(LlmChunk::Usage {
                input_tokens: n(usage.get("prompt_tokens")),
                cached_tokens: n(usage
                    .get("prompt_tokens_details")
                    .and_then(|d| d.get("cached_tokens"))),
                output_tokens: n(usage.get("completion_tokens")),
            });
        }
        let Some(choice) = json
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|c| c.first())
        else {
            return Ok(());
        };
        if let Some(delta) = choice.get("delta") {
            if let Some(text) = delta.get("content").and_then(Value::as_str)
                && !text.is_empty()
            {
                out.push(LlmChunk::TextDelta(text.to_string()));
            }
            if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
                for call in calls {
                    let index = call.get("index").and_then(Value::as_u64).unwrap_or(0);
                    let slot = self.calls.entry(index).or_default();
                    if let Some(id) = call.get("id").and_then(Value::as_str) {
                        slot.id = id.to_string();
                    }
                    if let Some(f) = call.get("function") {
                        if let Some(name) = f.get("name").and_then(Value::as_str) {
                            slot.name.push_str(name);
                        }
                        if let Some(args) = f.get("arguments").and_then(Value::as_str) {
                            if slot.arguments.len() + args.len() > MAX_LINE_BYTES {
                                return Err(malformed("tool arguments too large"));
                            }
                            slot.arguments.push_str(args);
                        }
                    }
                }
            }
        }
        if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
            self.finish_reason = Some(reason.to_string());
        }
        Ok(())
    }

    /// Emits the assembled tool calls (by index) and `Done`. Usage, which OpenRouter sends in a
    /// chunk after the finish reason, has already been emitted by the time `[DONE]` arrives.
    fn complete(&mut self, out: &mut Vec<LlmChunk>) {
        self.done = true;
        for (_, call) in std::mem::take(&mut self.calls) {
            let arguments_json = if call.arguments.trim().is_empty() {
                "{}".to_string()
            } else {
                call.arguments
            };
            out.push(LlmChunk::ToolCall {
                id: call.id,
                name: call.name,
                arguments_json,
            });
        }
        out.push(LlmChunk::Done {
            finish_reason: self.finish_reason.take().unwrap_or_else(|| "stop".into()),
        });
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::config::Secret;
    use crate::llm::LlmToolDef;

    fn sse(lines: &[&str]) -> String {
        lines.iter().map(|l| format!("data: {l}\n\n")).collect()
    }

    /// Answers every connection with `raw` (a full HTTP response) and closes it.
    async fn serve(raw: String) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                let raw = raw.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 65536];
                    let _ = sock.read(&mut buf).await;
                    let _ = sock.write_all(raw.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        port
    }

    fn ok_response(body: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{body}"
        )
    }

    fn provider(port: u16) -> OpenRouterProvider {
        let config = OpenRouterConfig {
            base_url: format!("http://127.0.0.1:{port}").parse().unwrap(),
            api_key: Secret::new("sk-test-key-0123456789"),
            model: "m".into(),
            transcription_model: "t".into(),
            embedding_model: "e".into(),
            timeout: Duration::from_secs(5),
        };
        let transport = Transport::new(Duration::from_secs(2), 1024 * 1024).unwrap();
        OpenRouterProvider::new(transport, config)
    }

    fn request() -> LlmRequest {
        LlmRequest {
            model: "anthropic/claude-haiku".into(),
            messages: vec![LlmMessage::User {
                content: "hola".into(),
            }],
            tools: vec![LlmToolDef {
                name: "buscar".into(),
                description: "d".into(),
                parameters: json!({"type": "object"}),
            }],
            max_output_tokens: 256,
        }
    }

    async fn collect(mut s: LlmStream) -> Vec<Result<LlmChunk, LlmError>> {
        let mut v = Vec::new();
        while let Some(i) = s.next().await {
            v.push(i);
        }
        v
    }

    #[tokio::test]
    async fn streams_text_tool_call_split_in_three_usage_and_done() {
        let body = sse(&[
            r#"{"choices":[{"index":0,"delta":{"role":"assistant","content":"Ho"}}]}"#,
            r#"{"choices":[{"index":0,"delta":{"content":"la"}}]}"#,
            r#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"buscar","arguments":""}}]}}]}"#,
            r#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"q\":"}}]}}]}"#,
            r#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"x\"}"}}]}}]}"#,
            r#"{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}"#,
            r#"{"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":7,"prompt_tokens_details":{"cached_tokens":64}}}"#,
            "[DONE]",
        ]);
        let port = serve(ok_response(&format!(": OPENROUTER PROCESSING\n\n{body}"))).await;
        let stream = provider(port).stream_chat(request()).await.unwrap();
        let chunks: Vec<_> = collect(stream)
            .await
            .into_iter()
            .map(Result::unwrap)
            .collect();
        assert_eq!(
            chunks,
            vec![
                LlmChunk::TextDelta("Ho".into()),
                LlmChunk::TextDelta("la".into()),
                LlmChunk::Usage {
                    input_tokens: 100,
                    cached_tokens: 64,
                    output_tokens: 7
                },
                LlmChunk::ToolCall {
                    id: "call_1".into(),
                    name: "buscar".into(),
                    arguments_json: r#"{"q":"x"}"#.into()
                },
                LlmChunk::Done {
                    finish_reason: "tool_calls".into()
                },
            ]
        );
    }

    #[tokio::test]
    async fn malformed_data_line_is_a_typed_error_and_ends_the_stream() {
        let body = format!(
            "{}data: {{not json\n\n",
            sse(&[r#"{"choices":[{"delta":{"content":"a"}}]}"#])
        );
        let port = serve(ok_response(&body)).await;
        let stream = provider(port).stream_chat(request()).await.unwrap();
        let items = collect(stream).await;
        assert_eq!(items[0], Ok(LlmChunk::TextDelta("a".into())));
        assert_eq!(
            items[1],
            Err(LlmError::Malformed {
                reason: "data line is not JSON"
            })
        );
        assert_eq!(items.len(), 2);
    }

    #[tokio::test]
    async fn truncated_stream_without_finish_is_malformed() {
        let body = sse(&[r#"{"choices":[{"delta":{"content":"a"}}]}"#]);
        let port = serve(ok_response(&body)).await;
        let items = collect(provider(port).stream_chat(request()).await.unwrap()).await;
        assert_eq!(
            items.last(),
            Some(&Err(LlmError::Malformed {
                reason: "stream ended before completion"
            }))
        );
    }

    #[tokio::test]
    async fn http_429_with_retry_after_is_rate_limited() {
        let port = serve(
            "HTTP/1.1 429 Too Many Requests\r\nretry-after: 7\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}"
                .into(),
        )
        .await;
        let err = provider(port).stream_chat(request()).await.err().unwrap();
        assert_eq!(
            err,
            LlmError::RateLimited {
                retry_after: Some(Duration::from_secs(7))
            }
        );
    }

    #[tokio::test]
    async fn http_500_is_upstream_with_status() {
        let port = serve(
            "HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                .into(),
        )
        .await;
        let err = provider(port).stream_chat(request()).await.err().unwrap();
        assert_eq!(err, LlmError::Upstream { status: 503 });
    }

    #[tokio::test]
    async fn dropping_the_stream_closes_the_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (closed_tx, closed_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
            let _ = sock.read(&mut buf).await;
            let first = sse(&[r#"{"choices":[{"delta":{"content":"a"}}]}"#]);
            let head = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n{:x}\r\n{first}\r\n",
                first.len()
            );
            sock.write_all(head.as_bytes()).await.unwrap();
            // Never finishes: it only learns the client left when the socket reads EOF/errors.
            loop {
                match sock.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
            let _ = closed_tx.send(());
        });
        let mut stream = provider(port).stream_chat(request()).await.unwrap();
        assert_eq!(
            stream.next().await,
            Some(Ok(LlmChunk::TextDelta("a".into())))
        );
        drop(stream);
        tokio::time::timeout(Duration::from_secs(3), closed_rx)
            .await
            .expect("server did not see the client disconnect")
            .unwrap();
    }

    #[test]
    fn parser_handles_bytes_split_anywhere_and_crlf() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"hé\"}}]}\r\n\r\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\r\n\r\ndata: [DONE]\r\n\r\n";
        let mut p = SseParser::default();
        let mut out = Vec::new();
        for b in body.as_bytes() {
            p.feed(std::slice::from_ref(b), &mut out).unwrap();
        }
        assert_eq!(
            out,
            vec![
                LlmChunk::TextDelta("hé".into()),
                LlmChunk::Done {
                    finish_reason: "stop".into()
                }
            ]
        );
    }

    #[test]
    fn request_body_asks_for_streaming_usage_and_replays_tool_history() {
        let mut r = request();
        r.messages.push(LlmMessage::Assistant {
            content: String::new(),
            tool_calls: vec![crate::llm::LlmToolCall {
                id: "c1".into(),
                name: "buscar".into(),
                arguments_json: "{}".into(),
            }],
        });
        r.messages.push(LlmMessage::Tool {
            tool_call_id: "c1".into(),
            content: "datos".into(),
        });
        let b = request_body(&r);
        assert_eq!(b["stream"], true);
        assert_eq!(b["stream_options"]["include_usage"], true);
        assert_eq!(b["max_tokens"], 256);
        assert_eq!(b["tools"][0]["function"]["name"], "buscar");
        assert_eq!(b["messages"][1]["tool_calls"][0]["id"], "c1");
        assert_eq!(b["messages"][2]["tool_call_id"], "c1");
    }

    #[test]
    fn a_message_with_parts_is_a_content_array_of_text_image_and_file_blocks() {
        let mut r = request();
        r.messages.push(LlmMessage::UserParts {
            content: "mirá esto".into(),
            parts: vec![
                LlmPart::Image {
                    data_url: "data:image/png;base64,AAAA".into(),
                },
                LlmPart::File {
                    filename: "informe.pdf".into(),
                    data_url: "data:application/pdf;base64,BBBB".into(),
                },
            ],
        });
        let b = request_body(&r);
        let content = &b["messages"][1]["content"];
        assert_eq!(b["messages"][1]["role"], "user");
        assert_eq!(content[0], json!({"type": "text", "text": "mirá esto"}));
        assert_eq!(
            content[1],
            json!({"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}})
        );
        assert_eq!(
            content[2],
            json!({"type": "file", "file": {
                "filename": "informe.pdf", "file_data": "data:application/pdf;base64,BBBB"}})
        );
        assert_eq!(content.as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn fake_provider_replays_its_script() {
        let fake = crate::llm::FakeProvider::with_chunks(vec![
            LlmChunk::TextDelta("x".into()),
            LlmChunk::Done {
                finish_reason: "stop".into(),
            },
        ]);
        let items = collect(fake.stream_chat(request()).await.unwrap()).await;
        assert_eq!(items.len(), 2);
        assert!(fake.stream_chat(request()).await.is_err());
    }
}
