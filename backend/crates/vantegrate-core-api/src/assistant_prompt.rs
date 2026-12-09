//! The system prompt of an assistant runtime config (T43, ADR-0001 D61): pure functions, port of
//! braviktools-back `modules/assistant-runtime/{render,personality-prompts,default-template,guardrails}.ts`.
//!
//! The template is Markdown with `{{name}}` placeholders from a closed list of 15 (nested paths
//! and unknown names are refused). `render` substitutes them, appends the personality block when
//! `communication.baseStyle` is set, and [`apply_guardrails`] appends the fixed rules every bot
//! gets (`assistant_guardrails.txt`, byte-identical to the TS fixture; they live in code, never
//! in the stored configuration).

use serde_json::{Map, Value};
use vantegrate_core_types::assistant_runtime::{AssistantConfig, PromptLibrary, TraitPrompts};

pub const PLACEHOLDERS: [&str; 15] = [
    "assistant.name",
    "assistant.role",
    "assistant.language",
    "assistant.formality",
    "assistant.regionalStyle",
    "assistant.verbosity",
    "assistant.technicalLevel",
    "assistant.emojiPolicy",
    "assistant.askNamePolicy",
    "assistant.primaryCta",
    "session.displayName",
    "session.channel",
    "session.pageType",
    "session.pageUrl",
    "session.currentProductName",
];

const GUARDRAILS: &str = include_str!("assistant_guardrails.txt");

/// `preview` refuses an empty `assistant.*` value (the operator fixes it before publishing);
/// `prod` renders it empty so a bot never fails mid-conversation. Unknown names fail in both.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Preview,
    Prod,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unresolved {
    pub placeholder: String,
    pub preview: bool,
}

impl Unresolved {
    /// TS `UnresolvedPlaceholderError` message.
    pub fn detail(&self) -> String {
        let suffix = if self.preview {
            " (preview mode rejects empty values)"
        } else {
            ""
        };
        format!(
            "Placeholder {} has no resolvable value{suffix}",
            self.placeholder
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rendered {
    pub system_prompt: String,
    pub unrendered: Vec<String>,
}

/// `{{ name }}` occurrences as `(start, end, name)` (TS `/\{\{\s*([a-zA-Z][a-zA-Z0-9_.]*)\s*\}\}/g`).
fn scan(template: &str) -> Vec<(usize, usize, &str)> {
    let skip_ws = |from: usize| {
        let rest = &template[from..];
        from + (rest.len() - rest.trim_start().len())
    };
    let mut found = Vec::new();
    let mut i = 0;
    while let Some(off) = template[i..].find("{{") {
        let start = i + off;
        let name_at = skip_ws(start + 2);
        let name_len = template[name_at..]
            .bytes()
            .enumerate()
            .take_while(|(n, b)| {
                if *n == 0 {
                    b.is_ascii_alphabetic()
                } else {
                    b.is_ascii_alphanumeric() || *b == b'_' || *b == b'.'
                }
            })
            .count();
        let after = skip_ws(name_at + name_len);
        if name_len > 0 && template[after..].starts_with("}}") {
            found.push((start, after + 2, &template[name_at..name_at + name_len]));
            i = after + 2;
        } else {
            i = start + 1;
        }
    }
    found
}

/// The names in the template that are not on the whitelist, once each, in order of appearance
/// (the create/patch check of TS `templateMarkdownSchema`).
pub fn unknown_placeholders(template: &str) -> Vec<String> {
    let mut unknown: Vec<String> = Vec::new();
    for (_, _, name) in scan(template) {
        if !PLACEHOLDERS.contains(&name) && !unknown.iter().any(|u| u == name) {
            unknown.push(name.to_string());
        }
    }
    unknown
}

fn assistant_value<'a>(name: &str, c: &'a AssistantConfig) -> Option<&'a str> {
    Some(match name {
        "assistant.name" => &c.identity.name,
        "assistant.role" => &c.identity.role,
        "assistant.language" => &c.communication.language,
        "assistant.formality" => &c.communication.formality,
        "assistant.regionalStyle" => &c.communication.regional_style,
        "assistant.verbosity" => &c.communication.verbosity,
        "assistant.technicalLevel" => &c.communication.technical_level,
        "assistant.emojiPolicy" => &c.communication.emoji_policy,
        "assistant.askNamePolicy" => &c.conversation.ask_name_policy,
        "assistant.primaryCta" => &c.commercial.primary_cta,
        _ => return None,
    })
}

fn session_value(name: &str, session: &Map<String, Value>) -> Option<String> {
    match session.get(name.strip_prefix("session.")?)? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// TS `renderSystemPrompt`. An empty `session.*` value is expected at config-fetch time and never
/// blocks (it is listed in `unrendered`); only an empty `assistant.*` value fails in preview mode.
pub fn render(
    template: &str,
    config: &AssistantConfig,
    session: &Map<String, Value>,
    mode: Mode,
) -> Result<Rendered, Unresolved> {
    let mut out = String::with_capacity(template.len());
    let mut unrendered = Vec::new();
    let mut at = 0;
    for (start, end, name) in scan(template) {
        out.push_str(&template[at..start]);
        at = end;
        let fail = || Unresolved {
            placeholder: name.to_string(),
            preview: mode == Mode::Preview,
        };
        if !PLACEHOLDERS.contains(&name) {
            return Err(fail());
        }
        let value = if name.starts_with("assistant.") {
            assistant_value(name, config)
                .map(str::to_string)
                .filter(|v| !v.is_empty())
        } else {
            session_value(name, session).filter(|v| !v.is_empty())
        };
        match value {
            Some(v) => out.push_str(&v),
            None => {
                if mode == Mode::Preview && name.starts_with("assistant.") {
                    return Err(fail());
                }
                unrendered.push(name.to_string());
            }
        }
    }
    out.push_str(&template[at..]);
    let system_prompt = match personality_block(config) {
        Some(block) => format!("{}\n\n{block}", out.trim_end_matches('\n')),
        None => out,
    };
    Ok(Rendered {
        system_prompt,
        unrendered,
    })
}

/// TS `applyGuardrails`: the fixed rules after the rendered prompt.
pub fn apply_guardrails(system_prompt: &str) -> String {
    if system_prompt.is_empty() {
        GUARDRAILS.to_string()
    } else {
        format!("{}\n\n{GUARDRAILS}", system_prompt.trim_end_matches('\n'))
    }
}

/// Length as JavaScript counts it (UTF-16 code units): `charCount` and the 200-character gate.
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

// ---- Personality ---------------------------------------------------------------------------

const BASE_STYLES: [(&str, &str); 6] = [
    (
        "eficiente",
        "Estilo base: eficiente.\nAndá al grano. Respuestas cortas, sin preámbulos ni relleno. Si alcanza una oración, no uses tres. No hagas small talk. Si hace falta un paso siguiente, decilo en una línea.",
    ),
    (
        "profesional",
        "Estilo base: profesional.\nHablá con claridad y compostura de asesor. Frases completas, sin jerga de internet ni chistes. Tratá al cliente con respeto. Suena a alguien que sabe del producto y no necesita exagerar.",
    ),
    (
        "amigable",
        "Estilo base: amigable.\nHablá como un asesor cercano: cálido, natural, de buen trato. Podés tutear si el registro lo permite. Que se sienta fácil hablarte, sin ser infantil ni empalagoso.",
    ),
    (
        "franco",
        "Estilo base: franco.\nSé directo y honesto. No endulces ni vendás humo. Si algo no conviene, no entra en stock o no es para ese cliente, decilo con claridad y sin dureza gratuita. Preferí la verdad útil a la frase simpática.",
    ),
    (
        "extravagante",
        "Estilo base: extravagante.\nTenés carácter: giros inesperados, humor liviano, una voz que se nota. No seas payaso ni rompas el hilo comercial. La gracia tiene que servir a la conversación, no taparla.",
    ),
    (
        "cínico",
        "Estilo base: cínico.\nTono seco, descreído de las promesas vacías. Podés ironizar con suavidad. Nunca seas agresivo con el cliente ni te burles de su duda. El cinismo apunta a la palabrería comercial, no a la persona.",
    ),
];
const WARMTH: [&str; 2] = [
    "Amabilidad: más.\nSé notablemente amable: reconocimiento, paciencia, contención. Hacé sentir al cliente bienvenido. Sin empalagar ni alargar de más.",
    "Amabilidad: menos.\nMenos calidez social. Hechos y opciones, sin consuelo ni halagos. Cortés, no afectuoso.",
];
const ENTHUSIASM: [&str; 2] = [
    "Entusiasmo: más.\nMostrá ganas: energía e interés real por lo que busca. Sin gritar ni llenar de signos de exclamación.",
    "Entusiasmo: menos.\nTranquilo y contenido. Sin euforia ni “¡buenísimo!”. Serenidad por encima del hype.",
];
const LISTS: [&str; 2] = [
    "Encabezados y listas: más.\nEstructurá: títulos cortos y listas cuando haya dos o más ítems. Que se pueda escanear en un chat.",
    "Encabezados y listas: menos.\nPreferí prosa corrida. Evitá títulos y viñetas salvo que el cliente pida un listado.",
];
const EMOJI: [&str; 2] = [
    "Emojis: más.\nPodés usar emojis con naturalidad para calidez o claridad. Uno a tres por mensaje, nunca un desfile.",
    "Emojis: menos.\nNo uses emojis.",
];

/// An override counts only when it has text; otherwise the default fragment.
fn pick(over: Option<&String>, default: &str) -> String {
    match over.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(o) => o.to_string(),
        None => default.to_string(),
    }
}

fn trait_fragment(
    level: Option<&String>,
    over: Option<&TraitPrompts>,
    defaults: &[&str; 2],
) -> Option<String> {
    match level.map(String::as_str) {
        Some("más") => Some(pick(over.and_then(|o| o.mas.as_ref()), defaults[0])),
        Some("menos") => Some(pick(over.and_then(|o| o.menos.as_ref()), defaults[1])),
        _ => None, // `predeterminado` (or unknown): the section is omitted
    }
}

/// TS `buildPersonalityPrompt`: `None` unless `baseStyle` is one of the six known styles, so rows
/// saved before the dials existed keep their prompt.
fn personality_block(config: &AssistantConfig) -> Option<String> {
    let c = &config.communication;
    let style = c.base_style.as_deref()?;
    let (_, default) = BASE_STYLES.iter().find(|(name, _)| *name == style)?;
    let empty = PromptLibrary::default();
    let lib = config.prompt_library.as_ref().unwrap_or(&empty);
    let base = lib.base_styles.as_ref().and_then(|b| match style {
        "eficiente" => b.eficiente.as_ref(),
        "profesional" => b.profesional.as_ref(),
        "amigable" => b.amigable.as_ref(),
        "franco" => b.franco.as_ref(),
        "extravagante" => b.extravagante.as_ref(),
        _ => b.cinico.as_ref(),
    });
    let mut sections = vec![format!("# Personalidad\n{}", pick(base, default))];
    sections.extend(trait_fragment(
        c.warmth.as_ref(),
        lib.warmth.as_ref(),
        &WARMTH,
    ));
    sections.extend(trait_fragment(
        c.enthusiasm.as_ref(),
        lib.enthusiasm.as_ref(),
        &ENTHUSIASM,
    ));
    sections.extend(trait_fragment(
        c.lists_and_headings.as_ref(),
        lib.lists_and_headings.as_ref(),
        &LISTS,
    ));
    sections.extend(trait_fragment(
        c.emoji_level.as_ref(),
        lib.emoji.as_ref(),
        &EMOJI,
    ));
    Some(sections.join("\n\n"))
}

// ---- Default template ----------------------------------------------------------------------

/// TS `buildDefaultTemplate`: the template an empty `templateMarkdown` is replaced with. Uses only
/// `assistant.*` placeholders (it must render with no session) and no guardrail text.
pub fn default_template(config: &AssistantConfig) -> String {
    let verbosity = match config.communication.verbosity.as_str() {
        "muy breve" => {
            "Respondé de forma muy breve: una o dos oraciones por mensaje, salvo que pidan más."
        }
        "breve" => "Respondé de forma breve y directa, yendo al punto sin rodeos.",
        _ => "Explicá con detalle cuando sea útil, dando contexto y ejemplos cuando aporten.",
    };
    let technical = match config.communication.technical_level.as_str() {
        "básico" => "No uses jerga técnica: explicá los conceptos en lenguaje llano.",
        "intermedio" => {
            "Usá terminología técnica solo cuando sea necesaria y aclará los términos si pueden confundir."
        }
        _ => "Usá terminología especializada sin diluir: tu interlocutor maneja el dominio.",
    };
    let emoji = match config.communication.emoji_policy.as_str() {
        "sin emojis" => "No uses emojis.",
        "emojis mínimos" => "Usá emojis solo cuando aporten calidez o claridad, no como adorno.",
        _ => "Podés usar emojis con moderación para darle calidez a la conversación.",
    };
    let ask_name = match config.conversation.ask_name_policy.as_str() {
        "never" => "No le pidas el nombre al cliente.",
        "once_if_unknown" => {
            "Si todavía no sabés cómo se llama, preguntale su nombre una vez al principio de la conversación."
        }
        _ => "Pedile el nombre al cliente al principio de cada conversación.",
    };
    [
        "Eres {{assistant.name}}, {{assistant.role}}.".to_string(),
        "Respondé siempre en {{assistant.language}}, con un tono {{assistant.formality}}.".to_string(),
        "# Estilo\nHablá con este estilo: {{assistant.regionalStyle}}.".to_string(),
        format!("# Verbosity ({{{{assistant.verbosity}}}})\n{verbosity}"),
        format!("# Nivel técnico ({{{{assistant.technicalLevel}}}})\n{technical}"),
        format!("# Política de emojis ({{{{assistant.emojiPolicy}}}})\n{emoji}"),
        format!("# Política de nombre ({{{{assistant.askNamePolicy}}}})\n{ask_name}"),
        "# Guardar el nombre del contacto\nCuando el usuario te diga su nombre de pila con claridad (ej. \"me llamo Facundo\", \"soy Ana\", \"mi nombre es Juan\"), usá la tool HTTP Request para guardarlo en la consola. Pasá solo el nombre limpio como parámetro displayName, sin la frase completa. Si no estás seguro del nombre, no llames la tool.".to_string(),
        "Tu llamada a la acción principal es: {{assistant.primaryCta}}.".to_string(),
    ]
    .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use vantegrate_core_types::assistant_runtime::{
        AssistantCommercial, AssistantCommunication, AssistantConversation, AssistantIdentity,
    };

    fn config() -> AssistantConfig {
        AssistantConfig {
            identity: AssistantIdentity {
                name: "Vera".into(),
                role: "asesora de ventas".into(),
            },
            communication: AssistantCommunication {
                language: "es-AR".into(),
                formality: "casual".into(),
                regional_style: "rioplatense".into(),
                verbosity: "breve".into(),
                technical_level: "básico".into(),
                emoji_policy: "sin emojis".into(),
                base_style: None,
                warmth: None,
                enthusiasm: None,
                lists_and_headings: None,
                emoji_level: None,
            },
            conversation: AssistantConversation {
                ask_name_policy: "never".into(),
            },
            commercial: AssistantCommercial {
                primary_cta: "Pedí tu cotización".into(),
            },
            prompt_library: None,
        }
    }

    fn no_session() -> Map<String, Value> {
        Map::new()
    }

    #[test]
    fn spaced_placeholders_resolve_and_nested_or_unknown_names_are_found() {
        let t = "Hola {{ assistant.name }}, {{assistant.communication.language}} {{ x }} {{x}}";
        assert_eq!(
            unknown_placeholders(t),
            vec!["assistant.communication.language", "x"]
        );
        let r = render(
            "Hola {{ assistant.name }}!",
            &config(),
            &no_session(),
            Mode::Preview,
        );
        assert_eq!(r.unwrap().system_prompt, "Hola Vera!");
    }

    #[test]
    fn an_unknown_placeholder_fails_in_both_modes_and_an_empty_one_only_in_preview() {
        let c = config();
        for mode in [Mode::Preview, Mode::Prod] {
            let e = render("{{nope}}", &c, &no_session(), mode).unwrap_err();
            assert_eq!(e.placeholder, "nope");
        }
        let mut empty = config();
        empty.identity.name = String::new();
        let e = render("{{assistant.name}}", &empty, &no_session(), Mode::Preview).unwrap_err();
        assert_eq!(
            e.detail(),
            "Placeholder assistant.name has no resolvable value (preview mode rejects empty values)"
        );
        let prod = render("a{{assistant.name}}b", &empty, &no_session(), Mode::Prod).unwrap();
        assert_eq!(
            (prod.system_prompt.as_str(), prod.unrendered),
            ("ab", vec!["assistant.name".to_string()])
        );
    }

    #[test]
    fn session_values_fill_in_and_missing_ones_are_listed_without_failing_the_preview() {
        let session = json!({"displayName": "Ana", "pageUrl": 7})
            .as_object()
            .cloned()
            .unwrap();
        let r = render(
            "{{session.displayName}}|{{session.pageUrl}}|{{session.channel}}",
            &config(),
            &session,
            Mode::Preview,
        )
        .unwrap();
        assert_eq!(r.system_prompt, "Ana|7|");
        assert_eq!(r.unrendered, vec!["session.channel"]);
    }

    #[test]
    fn personality_block_follows_the_prompt_and_the_library_overrides_defaults() {
        let mut c = config();
        c.communication.base_style = Some("franco".into());
        c.communication.warmth = Some("más".into());
        c.communication.enthusiasm = Some("predeterminado".into());
        let text = render("Base\n\n", &c, &no_session(), Mode::Prod)
            .unwrap()
            .system_prompt;
        assert!(
            text.starts_with("Base\n\n# Personalidad\nEstilo base: franco."),
            "{text}"
        );
        assert!(text.contains("\n\nAmabilidad: más.\n"));
        assert!(!text.contains("Entusiasmo"));
        c.prompt_library = Some(PromptLibrary {
            warmth: Some(TraitPrompts {
                mas: Some("  Cálido.  ".into()),
                menos: None,
            }),
            ..PromptLibrary::default()
        });
        let text = render("Base", &c, &no_session(), Mode::Prod)
            .unwrap()
            .system_prompt;
        assert!(text.ends_with("\n\nCálido."), "{text}");
        c.communication.base_style = Some("desconocido".into());
        assert_eq!(
            render("Base", &c, &no_session(), Mode::Prod)
                .unwrap()
                .system_prompt,
            "Base"
        );
    }

    #[test]
    fn guardrails_are_appended_after_two_newlines_and_the_default_template_needs_no_session() {
        assert_eq!(
            apply_guardrails("Hola\n\n"),
            format!("Hola\n\n{GUARDRAILS}")
        );
        assert_eq!(apply_guardrails(""), GUARDRAILS);
        assert!(GUARDRAILS.starts_with("── Reglas innegociables"));
        let t = default_template(&config());
        assert!(unknown_placeholders(&t).is_empty());
        assert!(!t.contains("session."));
        assert!(render(&t, &config(), &no_session(), Mode::Preview).is_ok());
        assert!(
            t.contains("# Verbosity ({{assistant.verbosity}})\nRespondé de forma breve y directa")
        );
    }

    #[test]
    fn length_counts_utf16_units_like_javascript() {
        assert_eq!(js_len("año"), 3);
        assert_eq!(js_len("a😀"), 3);
    }
}
