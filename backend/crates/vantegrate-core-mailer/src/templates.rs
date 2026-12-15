//! The Spanish emails of onboarding (invitation, password recovery) and of an email change. Plain text
//! plus a simple HTML alternative (inline styles, no external images or scripts).

/// A rendered email, before it gets a recipient.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailContent {
    pub subject: String,
    pub text: String,
    pub html: String,
}

fn escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

fn hours(n: u32) -> String {
    if n == 1 {
        "1 hora".into()
    } else {
        format!("{n} horas")
    }
}

fn page(title: &str, paragraphs: &[String], button: &str, link: &str, footer: &str) -> String {
    let body: String = paragraphs
        .iter()
        .map(|p| format!("<p style=\"margin:0 0 16px\">{p}</p>"))
        .collect();
    let link = escape(link);
    format!(
        "<!doctype html><html lang=\"es\"><body style=\"margin:0;padding:24px;background:#f4f4f5;\
         font-family:Arial,Helvetica,sans-serif;color:#18181b\">\
         <div style=\"max-width:520px;margin:0 auto;background:#ffffff;padding:32px;border-radius:8px\">\
         <h1 style=\"margin:0 0 24px;font-size:20px\">{title}</h1>{body}\
         <p style=\"margin:24px 0\"><a href=\"{link}\" style=\"display:inline-block;padding:12px 20px;\
         background:#18181b;color:#ffffff;text-decoration:none;border-radius:6px\">{button}</a></p>\
         <p style=\"margin:0 0 8px;font-size:13px;color:#52525b\">Si el botón no funciona, copiá y pegá \
         este enlace en tu navegador:<br>{link}</p>\
         <p style=\"margin:16px 0 0;font-size:13px;color:#52525b\">{footer}</p>\
         </div></body></html>"
    )
}

/// «Te invitaron a Vantegrate · <tenant>»: the link lets the person create their password.
pub fn invitation(
    tenant_name: &str,
    display_name: &str,
    link: &str,
    valid_hours: u32,
) -> MailContent {
    let validity = hours(valid_hours);
    let text = format!(
        "Hola {display_name},\n\n\
         Te invitaron a Vantegrate ({tenant_name}). Para empezar, creá tu contraseña desde este enlace:\n\n\
         Crear mi contraseña: {link}\n\n\
         El enlace vence en {validity} y solo se puede usar una vez. Después vas a iniciar sesión con \
         este correo y la contraseña que elijas.\n\n\
         Si no esperabas esta invitación, ignorá este correo.\n"
    );
    let html = page(
        &format!("Te invitaron a Vantegrate · {}", escape(tenant_name)),
        &[
            format!("Hola {},", escape(display_name)),
            format!(
                "Te invitaron a Vantegrate ({}). Para empezar, creá tu contraseña.",
                escape(tenant_name)
            ),
            format!(
                "El enlace vence en {validity} y solo se puede usar una vez. Después vas a iniciar \
                 sesión con este correo y la contraseña que elijas."
            ),
        ],
        "Crear mi contraseña",
        link,
        "Si no esperabas esta invitación, ignorá este correo.",
    );
    MailContent {
        subject: format!("Te invitaron a Vantegrate · {tenant_name}"),
        text,
        html,
    }
}

/// «Restablecer tu contraseña»: the link lets the person choose a new password.
pub fn recovery(
    tenant_name: &str,
    display_name: &str,
    link: &str,
    valid_hours: u32,
) -> MailContent {
    let validity = hours(valid_hours);
    let text = format!(
        "Hola {display_name},\n\n\
         Recibimos un pedido para restablecer tu contraseña de Vantegrate ({tenant_name}). \
         Elegí una nueva desde este enlace:\n\n\
         Restablecer mi contraseña: {link}\n\n\
         El enlace vence en {validity} y solo se puede usar una vez.\n\n\
         Si no lo pediste, ignorá este correo: tu contraseña actual sigue funcionando.\n"
    );
    let html = page(
        "Restablecer tu contraseña",
        &[
            format!("Hola {},", escape(display_name)),
            format!(
                "Recibimos un pedido para restablecer tu contraseña de Vantegrate ({}).",
                escape(tenant_name)
            ),
            format!("El enlace vence en {validity} y solo se puede usar una vez."),
        ],
        "Restablecer mi contraseña",
        link,
        "Si no lo pediste, ignorá este correo: tu contraseña actual sigue funcionando.",
    );
    MailContent {
        subject: "Restablecer tu contraseña".into(),
        text,
        html,
    }
}

/// To the NEW address: «Confirmá tu nuevo correo». The link confirms that the address is theirs.
pub fn email_change_confirmation(
    tenant_name: &str,
    display_name: &str,
    new_email: &str,
    link: &str,
    valid_hours: u32,
) -> MailContent {
    let validity = hours(valid_hours);
    let text = format!(
        "Hola {display_name},\n\n\
         Una persona administradora de {tenant_name} pidió usar este correo ({new_email}) para tu \
         cuenta de Vantegrate. Para confirmarlo, abrí este enlace:\n\n\
         Confirmar mi nuevo correo: {link}\n\n\
         El enlace vence en {validity} y solo se puede usar una vez. Hasta que lo confirmes, \
         seguís entrando con tu correo de siempre; después vas a entrar con este.\n\n\
         Si no esperabas este cambio, ignorá este correo: no se hace nada.\n"
    );
    let html = page(
        "Confirmá tu nuevo correo",
        &[
            format!("Hola {},", escape(display_name)),
            format!(
                "Una persona administradora de {} pidió usar este correo ({}) para tu cuenta de \
                 Vantegrate. Para confirmarlo, usá el botón.",
                escape(tenant_name),
                escape(new_email)
            ),
            format!(
                "El enlace vence en {validity} y solo se puede usar una vez. Hasta que lo \
                 confirmes, seguís entrando con tu correo de siempre; después vas a entrar con \
                 este."
            ),
        ],
        "Confirmar mi nuevo correo",
        link,
        "Si no esperabas este cambio, ignorá este correo: no se hace nada.",
    );
    MailContent {
        subject: "Confirmá tu nuevo correo".into(),
        text,
        html,
    }
}

/// To the CURRENT address: an administrator asked to change it. No link: nothing to click, the
/// change only happens if the new address confirms.
pub fn email_change_notice(tenant_name: &str, display_name: &str, new_email: &str) -> MailContent {
    let text = format!(
        "Hola {display_name},\n\n\
         Una persona administradora de {tenant_name} pidió cambiar el correo de tu cuenta de \
         Vantegrate por {new_email}. El cambio solo se hace si ese correo lo confirma; hasta \
         entonces seguís entrando con este.\n\n\
         Si no esperabas este cambio, avisale a tu administración.\n"
    );
    let html = notice_page(
        "Pidieron cambiar tu correo",
        &[
            format!("Hola {},", escape(display_name)),
            format!(
                "Una persona administradora de {} pidió cambiar el correo de tu cuenta de \
                 Vantegrate por {}. El cambio solo se hace si ese correo lo confirma; hasta \
                 entonces seguís entrando con este.",
                escape(tenant_name),
                escape(new_email)
            ),
        ],
        "Si no esperabas este cambio, avisale a tu administración.",
    );
    MailContent {
        subject: "Pidieron cambiar tu correo".into(),
        text,
        html,
    }
}

fn notice_page(title: &str, paragraphs: &[String], footer: &str) -> String {
    let body: String = paragraphs
        .iter()
        .map(|p| format!("<p style=\"margin:0 0 16px\">{p}</p>"))
        .collect();
    format!(
        "<!doctype html><html lang=\"es\"><body style=\"margin:0;padding:24px;background:#f4f4f5;\
         font-family:Arial,Helvetica,sans-serif;color:#18181b\">\
         <div style=\"max-width:520px;margin:0 auto;background:#ffffff;padding:32px;border-radius:8px\">\
         <h1 style=\"margin:0 0 24px;font-size:20px\">{title}</h1>{body}\
         <p style=\"margin:16px 0 0;font-size:13px;color:#52525b\">{footer}</p>\
         </div></body></html>"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "https://acme.vantegrate.test/restablecer-contrasena?token=abc-DEF_123";

    #[test]
    fn the_invitation_names_the_tenant_the_link_and_the_48_hours() {
        let m = invitation("Acme", "Ana", LINK, 48);
        assert_eq!(m.subject, "Te invitaron a Vantegrate · Acme");
        for body in [&m.text, &m.html] {
            assert!(body.contains(LINK), "{body}");
            assert!(body.contains("48 horas"), "{body}");
            assert!(body.contains("Crear mi contraseña"), "{body}");
        }
        assert!(!m.html.contains("<img") && !m.html.contains("<script"));
    }

    #[test]
    fn the_recovery_says_one_hour_and_what_to_do_if_nobody_asked() {
        let m = recovery("Acme", "Ana", LINK, 1);
        assert_eq!(m.subject, "Restablecer tu contraseña");
        for body in [&m.text, &m.html] {
            assert!(body.contains(LINK), "{body}");
            assert!(
                body.contains("1 hora") && !body.contains("1 horas"),
                "{body}"
            );
            assert!(body.contains("ignorá este correo"), "{body}");
        }
    }

    #[test]
    fn the_email_change_confirmation_carries_the_link_and_the_notice_never_does() {
        let c = email_change_confirmation("Acme", "Ana", "nueva@x.test", LINK, 24);
        assert_eq!(c.subject, "Confirmá tu nuevo correo");
        for body in [&c.text, &c.html] {
            assert!(body.contains(LINK) && body.contains("24 horas"), "{body}");
            assert!(body.contains("nueva@x.test"), "{body}");
        }
        let n = email_change_notice("Acme", "Ana", "nueva@x.test");
        assert_eq!(n.subject, "Pidieron cambiar tu correo");
        for body in [&n.text, &n.html] {
            assert!(body.contains("nueva@x.test"), "{body}");
            assert!(!body.contains("http") && !body.contains("token"), "{body}");
        }
    }

    #[test]
    fn names_are_escaped_in_the_html_only() {
        let m = invitation("A&B <Co>", "<b>Eve</b>", LINK, 48);
        assert!(m.html.contains("A&amp;B &lt;Co&gt;"), "{}", m.html);
        assert!(!m.html.contains("<b>Eve"), "{}", m.html);
        assert!(m.text.contains("<b>Eve</b>"));
    }
}
