//! The Console side of an email (odd/tasks/email-console-channel.md, T1, S2, S3): the clean text
//! one mail becomes as a message of the sender's `Email` conversation.
//!
//! Only text is stored. `mail_parser` already hands over the `text/plain` part, or the `text/html`
//! part converted to text (tags, `<style>`, `<script>` and comments dropped, entities decoded), so
//! no raw HTML is ever kept. [`clean_body`] then removes what a reader does not need: quoted lines,
//! the quoted reply that follows an attribution line, the signature and excess blank lines.

use vantegrate_core_types::chat::MAX_MESSAGE_CHARS;

/// The subject shown when the mail has none.
const NO_SUBJECT: &str = "(sin asunto)";

/// The signature separator of RFC 3676 §4.3: exactly `-- `.
const SIGNATURE_SEPARATOR: &str = "-- ";

/// `El … escribió:` / `On … wrote:`, whole on one line.
fn is_attribution(line: &str) -> bool {
    let lower = line.trim().to_lowercase();
    let spanish =
        lower.starts_with("el ") && (lower.ends_with("escribió:") || lower.ends_with("escribio:"));
    let english = lower.starts_with("on ") && lower.ends_with("wrote:");
    spanish || english
}

/// The second line of an attribution a client wrapped: `wrote:` / `escribió:` alone.
fn is_attribution_tail(line: &str) -> bool {
    matches!(
        line.trim().to_lowercase().as_str(),
        "wrote:" | "escribió:" | "escribio:"
    )
}

/// Whether `line` opens an attribution that continues on the next line.
fn opens_attribution(line: &str) -> bool {
    let lower = line.trim().to_lowercase();
    lower.starts_with("el ") || lower.starts_with("on ")
}

/// The text of a mail body without its quoted reply, signature and noise.
pub(crate) fn clean_body(raw: &str) -> String {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut kept: Vec<String> = Vec::new();
    for line in text.split('\n') {
        if line == SIGNATURE_SEPARATOR {
            break;
        }
        if is_attribution(line) {
            break;
        }
        if is_attribution_tail(line) {
            // The client wrapped «On … <address>» and «wrote:» onto two lines.
            if kept.last().is_some_and(|prev| opens_attribution(prev)) {
                kept.pop();
            }
            break;
        }
        if line.trim_start().starts_with('>') {
            continue;
        }
        let line: String = line
            .chars()
            .filter(|c| !c.is_control() || *c == '\t')
            .collect();
        kept.push(line.trim_end().to_string());
    }
    let mut out = String::new();
    let mut blank_run = 0;
    for line in kept {
        if line.is_empty() {
            blank_run += 1;
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
            if blank_run > 0 {
                out.push('\n');
            }
        }
        blank_run = 0;
        out.push_str(&line);
    }
    out.trim().to_string()
}

/// The stored text of a mail: its subject as the first line, then the cleaned body, within the
/// Console's message limit.
pub(crate) fn console_text(subject: &str, raw_body: &str) -> String {
    let subject = subject.trim();
    let subject = if subject.is_empty() {
        NO_SUBJECT
    } else {
        subject
    };
    let body = clean_body(raw_body);
    let text = if body.is_empty() {
        subject.to_string()
    } else {
        format!("{subject}\n{body}")
    };
    text.chars().take(MAX_MESSAGE_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_is_kept_as_is() {
        assert_eq!(
            clean_body("Hola,\nAdjunto la factura."),
            "Hola,\nAdjunto la factura."
        );
    }

    #[test]
    fn quoted_lines_are_dropped_wherever_they_are() {
        assert_eq!(clean_body("Uno\n> citado\n  > también\nDos"), "Uno\nDos");
    }

    #[test]
    fn a_spanish_attribution_cuts_everything_after_it() {
        let body =
            "Gracias.\n\nEl lun, 15 jun 2026 a las 10:00, Ana <a@x.test> escribió:\nHola\nChau";
        assert_eq!(clean_body(body), "Gracias.");
    }

    #[test]
    fn an_english_attribution_cuts_everything_after_it_even_when_wrapped() {
        assert_eq!(
            clean_body("Thanks\nOn Mon, Jun 15, 2026 at 10:00 AM Bob <b@x.test> wrote:\nold"),
            "Thanks"
        );
        assert_eq!(
            clean_body("Thanks\nOn Mon, Jun 15, 2026 at 10:00 AM Bob <b@x.test>\nwrote:\nold"),
            "Thanks"
        );
    }

    #[test]
    fn text_that_only_starts_like_an_attribution_stays() {
        assert_eq!(
            clean_body("El pago se hizo ayer.\nOn time, as always."),
            "El pago se hizo ayer.\nOn time, as always."
        );
    }

    #[test]
    fn the_signature_after_the_exact_separator_is_cut() {
        assert_eq!(clean_body("Hola\n-- \nJuan\nTel 1"), "Hola");
        assert_eq!(
            clean_body("Hola\n--\nsigue\n---- \nmás"),
            "Hola\n--\nsigue\n----\nmás"
        );
    }

    #[test]
    fn blank_lines_collapse_and_edges_are_trimmed() {
        assert_eq!(clean_body("\n\n  Hola  \n\n\n\n\nChau\n\n"), "Hola\n\nChau");
        assert_eq!(clean_body("A\r\n\r\n\r\nB"), "A\n\nB");
    }

    #[test]
    fn control_characters_are_removed() {
        assert_eq!(clean_body("a\u{0}b\u{7}c"), "abc");
    }

    #[test]
    fn nothing_but_quotes_is_empty() {
        assert_eq!(clean_body("> a\n> b"), "");
    }

    #[test]
    fn the_text_is_headed_by_the_subject() {
        assert_eq!(console_text("Factura", "Hola"), "Factura\nHola");
        assert_eq!(console_text("Factura", "> solo cita"), "Factura");
        assert_eq!(console_text("  ", "Hola"), "(sin asunto)\nHola");
    }

    #[test]
    fn the_text_is_capped_to_the_console_limit() {
        let long = "a".repeat(MAX_MESSAGE_CHARS * 2);
        assert_eq!(console_text("S", &long).chars().count(), MAX_MESSAGE_CHARS);
    }
}
