//! Transactional Spanish emails for onboarding (invitation, password recovery) and email
//! changes. Plain text plus a table-based Vantegrate HTML alternative with inline MIME CID
//! images (zero external image URLs or scripts).

use std::fmt::Write as _;

const VANTEGRATE_LOGO_PNG: &[u8] = include_bytes!("../assets/logo-vantegrate.png");
const VANTEGRATE_LOGO_CID: &str = "vantegrate-logo";
const TENANT_LOGO_CID: &str = "tenant-logo";

/// An inline image attached to the email (`multipart/related`, referenced via `src="cid:..."`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineImage {
    pub content_id: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
}

/// Optional company logo rendered beneath the Vantegrate masthead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TenantLogo {
    pub content_type: String,
    pub bytes: Vec<u8>,
}

/// A rendered email, before it gets a recipient.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailContent {
    pub subject: String,
    pub text: String,
    pub html: String,
    pub inline_images: Vec<InlineImage>,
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

fn tenant_initial(tenant_name: &str) -> String {
    let ch = tenant_name.trim().chars().next().unwrap_or('V');
    let upper: String = ch.to_uppercase().collect();
    escape(&upper)
}

fn valid_tenant_logo(logo: Option<&TenantLogo>) -> Option<&TenantLogo> {
    logo.filter(|l| !l.bytes.is_empty() && !l.content_type.trim().is_empty())
}

struct EmailLayout<'a> {
    tenant_name: &'a str,
    tenant_logo: Option<&'a TenantLogo>,
    title: &'a str,
    paragraphs: &'a [String],
    cta: Option<(&'a str, &'a str)>,
    detail_html: &'a str,
    footer_html: &'a str,
}

fn render_email(layout: EmailLayout<'_>) -> (String, Vec<InlineImage>) {
    let safe_tenant = escape(layout.tenant_name);
    let safe_title = escape(layout.title);
    let logo = valid_tenant_logo(layout.tenant_logo);

    let mut inline_images = Vec::with_capacity(if logo.is_some() { 2 } else { 1 });
    inline_images.push(InlineImage {
        content_id: VANTEGRATE_LOGO_CID.into(),
        content_type: "image/png".into(),
        bytes: VANTEGRATE_LOGO_PNG.to_vec(),
    });

    let client_logo_cell = match logo {
        Some(l) => {
            inline_images.push(InlineImage {
                content_id: TENANT_LOGO_CID.into(),
                content_type: l.content_type.clone(),
                bytes: l.bytes.clone(),
            });
            format!(
                "<td valign=\"middle\">\
                 <img src=\"cid:{TENANT_LOGO_CID}\" width=\"36\" height=\"36\" alt=\"{safe_tenant}\" \
                 style=\"display:block;border:0;outline:none;text-decoration:none;height:36px;width:auto;\
                 max-width:120px;border-radius:8px;\">\
                 </td>"
            )
        }
        None => {
            let initial = tenant_initial(layout.tenant_name);
            format!(
                "<td width=\"36\" height=\"36\" align=\"center\" valign=\"middle\" bgcolor=\"#FFFFFF\" \
                 style=\"width:36px;height:36px;background-color:#FFFFFF;border:1px solid #E5E2DC;\
                 border-radius:8px;font-size:15px;font-weight:700;color:#0B1058;text-align:center;\
                 line-height:34px;\">{initial}</td>"
            )
        }
    };

    let client_identity_html = format!(
        "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" \
         style=\"margin:0 0 24px 0;\"><tr>\
         <td bgcolor=\"#FAF9F6\" style=\"background-color:#FAF9F6;border:1px solid #EAE5DC;\
         border-radius:10px;padding:12px 16px;\">\
         <table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"><tr>\
         {client_logo_cell}\
         <td valign=\"middle\" style=\"padding-left:12px;\">\
         <div style=\"font-size:16px;font-weight:700;color:#0B1058;letter-spacing:-0.015em;line-height:1.25;\">{safe_tenant}</div>\
         <div style=\"font-size:12px;font-weight:400;color:#64748B;line-height:1.3;margin-top:2px;\">Cuenta de empresa en Vantegrate</div>\
         </td></tr></table></td></tr></table>"
    );

    let mut paragraphs_html = String::new();
    for p in layout.paragraphs {
        let _ = write!(
            paragraphs_html,
            "<p style=\"margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#334155;\">{p}</p>"
        );
    }

    let (cta_html, fallback_html) = match layout.cta {
        Some((label, link)) => {
            let safe_label = escape(label);
            let safe_link = escape(link);
            let cta = format!(
                "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" \
                 class=\"vnt-cta-table\" style=\"margin:26px 0 26px 0;\"><tr>\
                 <td align=\"center\" bgcolor=\"#0B1058\" style=\"border-radius:8px;\">\
                 <a href=\"{safe_link}\" class=\"vnt-cta\" style=\"display:inline-block;padding:13px 26px;\
                 font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;\
                 font-size:14px;font-weight:600;line-height:1.2;color:#FFFFFF;text-decoration:none;\
                 border-radius:8px;background-color:#0B1058;\">{safe_label}</a></td></tr></table>"
            );
            let fallback = format!(
                "<p style=\"margin:22px 0 0 0;font-size:12px;line-height:1.6;color:#64748B;\">\
                 Si el botón no funciona, copiá y pegá este enlace en tu navegador:<br>\
                 <a href=\"{safe_link}\" style=\"color:#0B1058;text-decoration:underline;word-break:break-all;\">{safe_link}</a></p>"
            );
            (cta, fallback)
        }
        None => (String::new(), String::new()),
    };

    let detail_box_html = if layout.detail_html.is_empty() {
        String::new()
    } else {
        format!(
            "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" \
             style=\"margin:20px 0 0 0;\"><tr>\
             <td bgcolor=\"#FAF9F6\" style=\"background-color:#FAF9F6;border:1px solid #ECE8E0;\
             border-radius:8px;padding:14px 16px;\">{}</td></tr></table>",
            layout.detail_html
        )
    };

    let html = format!(
        "<!doctype html><html lang=\"es\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>{safe_title}</title>\
         <style>@media only screen and (max-width: 480px) {{\
         .vnt-outer {{ padding: 20px 12px !important; }}\
         .vnt-header {{ padding: 22px 24px 18px 24px !important; }}\
         .vnt-divider-cell {{ padding: 0 24px !important; }}\
         .vnt-body {{ padding: 22px 24px 28px 24px !important; }}\
         .vnt-h1 {{ font-size: 20px !important; }}\
         .vnt-cta-table, .vnt-cta {{ width: 100% !important; text-align: center !important; box-sizing: border-box !important; }}\
         }}</style></head>\
         <body style=\"margin:0;padding:0;background-color:#F7F5F1;\
         font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#334155;\">\
         <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" bgcolor=\"#F7F5F1\">\
         <tr><td align=\"center\" class=\"vnt-outer\" style=\"padding:40px 16px;\">\
         <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" \
         style=\"max-width:560px;width:100%;background-color:#FFFFFF;border:1px solid #E5E2DC;border-radius:12px;border-collapse:separate;\">\
         <tr><td align=\"center\" class=\"vnt-header\" style=\"padding:28px 40px 22px 40px;background-color:#FFFFFF;border-radius:12px 12px 0 0;\">\
         <img src=\"cid:{VANTEGRATE_LOGO_CID}\" width=\"152\" height=\"32\" alt=\"Vantegrate\" \
         style=\"display:block;margin:0 auto;border:0;outline:none;text-decoration:none;width:152px;height:auto;max-width:100%;\">\
         </td></tr>\
         <tr><td class=\"vnt-divider-cell\" style=\"padding:0 40px;background-color:#FFFFFF;\">\
         <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\">\
         <tr><td style=\"border-bottom:1px solid #EFECE6;height:1px;line-height:1px;font-size:1px;\">&nbsp;</td></tr>\
         </table></td></tr>\
         <tr><td class=\"vnt-body\" style=\"padding:28px 40px 36px 40px;background-color:#FFFFFF;border-radius:0 0 12px 12px;\">\
         {client_identity_html}\
         <h1 class=\"vnt-h1\" style=\"margin:0 0 18px 0;font-size:22px;line-height:1.3;font-weight:600;letter-spacing:-0.02em;color:#0B1058;\">{safe_title}</h1>\
         {paragraphs_html}{cta_html}{detail_box_html}{fallback_html}\
         <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"margin:28px 0 0 0;\">\
         <tr><td style=\"border-top:1px solid #EFECE6;padding-top:20px;font-size:13px;line-height:1.55;color:#64748B;\">{}</td></tr>\
         </table></td></tr></table>\
         <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"max-width:560px;width:100%;\">\
         <tr><td align=\"center\" style=\"padding:20px 16px 8px 16px;font-size:12px;line-height:1.6;color:#64748B;\">\
         <span style=\"color:#475569;font-weight:500;\">Vantegrate · {safe_tenant}</span><br>\
         Este es un correo automático. Por favor, no respondas a este mensaje.\
         </td></tr></table></td></tr></table></body></html>",
        layout.footer_html
    );

    (html, inline_images)
}

/// «Te invitaron a Vantegrate · <tenant>»: the link lets the person create their password.
pub fn invitation(
    tenant_name: &str,
    display_name: &str,
    link: &str,
    valid_hours: u32,
) -> MailContent {
    invitation_with_logo(tenant_name, display_name, link, valid_hours, None)
}

/// Same as [`invitation`], attaching the configured company logo inline when present.
pub fn invitation_with_logo(
    tenant_name: &str,
    display_name: &str,
    link: &str,
    valid_hours: u32,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    let validity = hours(valid_hours);
    let safe_tenant = escape(tenant_name);
    let safe_user = escape(display_name);
    let text = format!(
        "Hola {display_name},\n\n\
         Te invitaron a sumarte al equipo de {tenant_name} en Vantegrate. Para activar tu cuenta \
         y empezar a trabajar, creá tu contraseña desde acá:\n\n\
         Crear mi contraseña: {link}\n\n\
         Este enlace vence en {validity} y solo se puede usar una vez. Una vez que elijas tu \
         contraseña, vas a poder ingresar siempre con este correo.\n\n\
         Si no esperabas esta invitación, simplemente ignorá este correo y no se va a crear ningún acceso.\n"
    );
    let title = format!("Te damos la bienvenida a {tenant_name}");
    let paragraphs = [
        format!("Hola {safe_user},"),
        format!(
            "Te invitaron a sumarte al equipo de <strong style=\"color:#0B1058;font-weight:600;\">{safe_tenant}</strong> \
             en Vantegrate. Para activar tu cuenta y empezar a trabajar, creá tu contraseña desde acá:"
        ),
    ];
    let detail_html = format!(
        "<div style=\"font-size:13px;line-height:1.55;color:#475569;\">Este enlace vence en \
         <strong style=\"color:#0B1058;font-weight:600;\">{validity}</strong> y solo se puede usar \
         una vez. Una vez que elijas tu contraseña, vas a poder ingresar siempre con este correo.</div>"
    );
    let (html, inline_images) = render_email(EmailLayout {
        tenant_name,
        tenant_logo,
        title: &title,
        paragraphs: &paragraphs,
        cta: Some(("Crear mi contraseña", link)),
        detail_html: &detail_html,
        footer_html: "Si no esperabas esta invitación, simplemente ignorá este correo y no se va a crear ningún acceso.",
    });
    MailContent {
        subject: format!("Te invitaron a Vantegrate · {tenant_name}"),
        text,
        html,
        inline_images,
    }
}

/// «Restablecer tu contraseña»: the link lets the person choose a new password.
pub fn recovery(
    tenant_name: &str,
    display_name: &str,
    link: &str,
    valid_hours: u32,
) -> MailContent {
    recovery_with_logo(tenant_name, display_name, link, valid_hours, None)
}

/// Same as [`recovery`], attaching the configured company logo inline when present.
pub fn recovery_with_logo(
    tenant_name: &str,
    display_name: &str,
    link: &str,
    valid_hours: u32,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    let validity = hours(valid_hours);
    let safe_tenant = escape(tenant_name);
    let safe_user = escape(display_name);
    let text = format!(
        "Hola {display_name},\n\n\
         Recibimos tu pedido para restablecer la contraseña de tu cuenta en {tenant_name}. \
         Para elegir una nueva, abrí este enlace:\n\n\
         Restablecer mi contraseña: {link}\n\n\
         Por seguridad, este enlace vence en {validity} y solo se puede usar una vez.\n\n\
         Si no fuiste vos quien lo pidió, ignorá este correo con tranquilidad: tu contraseña actual \
         sigue intacta y tu cuenta está protegida.\n"
    );
    let paragraphs = [
        format!("Hola {safe_user},"),
        format!(
            "Recibimos tu pedido para restablecer la contraseña de tu cuenta en \
             <strong style=\"color:#0B1058;font-weight:600;\">{safe_tenant}</strong>. \
             Para elegir una nueva, hacé clic en el botón de abajo:"
        ),
    ];
    let detail_html = format!(
        "<div style=\"font-size:13px;line-height:1.55;color:#475569;\">Por seguridad, este enlace vence en \
         <strong style=\"color:#0B1058;font-weight:600;\">{validity}</strong> y solo se puede usar una vez.</div>"
    );
    let (html, inline_images) = render_email(EmailLayout {
        tenant_name,
        tenant_logo,
        title: "Restablecé tu contraseña",
        paragraphs: &paragraphs,
        cta: Some(("Restablecer mi contraseña", link)),
        detail_html: &detail_html,
        footer_html: "Si no fuiste vos quien lo pidió, ignorá este correo con tranquilidad: tu contraseña actual sigue intacta y tu cuenta está protegida.",
    });
    MailContent {
        subject: "Restablecer tu contraseña".into(),
        text,
        html,
        inline_images,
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
    email_change_confirmation_with_logo(
        tenant_name,
        display_name,
        new_email,
        link,
        valid_hours,
        None,
    )
}

/// Same as [`email_change_confirmation`], attaching the configured company logo inline when present.
pub fn email_change_confirmation_with_logo(
    tenant_name: &str,
    display_name: &str,
    new_email: &str,
    link: &str,
    valid_hours: u32,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    confirmation_mail(
        false,
        tenant_name,
        display_name,
        new_email,
        link,
        valid_hours,
        tenant_logo,
    )
}

/// The same link mail when the person asked from their own account.
pub fn own_email_change_confirmation_with_logo(
    tenant_name: &str,
    display_name: &str,
    new_email: &str,
    link: &str,
    valid_hours: u32,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    confirmation_mail(
        true,
        tenant_name,
        display_name,
        new_email,
        link,
        valid_hours,
        tenant_logo,
    )
}

fn confirmation_mail(
    by_self: bool,
    tenant_name: &str,
    display_name: &str,
    new_email: &str,
    link: &str,
    valid_hours: u32,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    let validity = hours(valid_hours);
    let safe_tenant = escape(tenant_name);
    let safe_user = escape(display_name);
    let safe_new_email = escape(new_email);
    let asked = if by_self {
        format!(
            "Pediste desde tu cuenta de {tenant_name} en Vantegrate actualizar tu correo a \
             {new_email}."
        )
    } else {
        format!(
            "El equipo administrador de {tenant_name} pidió actualizar el correo de tu cuenta en \
             Vantegrate a {new_email}."
        )
    };
    let strong =
        |value: &str| format!("<strong style=\"color:#0B1058;font-weight:600;\">{value}</strong>");
    let asked_html = if by_self {
        format!(
            "Pediste desde tu cuenta de {} en Vantegrate actualizar tu correo a {}.",
            strong(&safe_tenant),
            strong(&safe_new_email)
        )
    } else {
        format!(
            "El equipo administrador de {} pidió actualizar el correo de tu cuenta en Vantegrate \
             a {}.",
            strong(&safe_tenant),
            strong(&safe_new_email)
        )
    };
    let text = format!(
        "Hola {display_name},\n\n\
         {asked} Para confirmar que esta dirección es tuya, abrí este enlace:\n\n\
         Confirmar mi nuevo correo: {link}\n\n\
         Este enlace vence en {validity} y solo se puede usar una vez. Hasta que lo confirmes, \
         seguís entrando con tu correo de siempre; después vas a ingresar con este.\n\n\
         Si no esperabas este cambio, ignorá este correo con tranquilidad: no se va a modificar nada en tu cuenta.\n"
    );
    let paragraphs = [
        format!("Hola {safe_user},"),
        format!("{asked_html} Para confirmar que esta dirección es tuya, hacé clic acá:"),
    ];
    let detail_html = format!(
        "<div style=\"font-size:13px;line-height:1.55;color:#475569;\">Este enlace vence en \
         <strong style=\"color:#0B1058;font-weight:600;\">{validity}</strong> y solo se puede usar \
         una vez. Hasta que lo confirmes, seguís entrando con tu correo de siempre; después vas a ingresar con este.</div>"
    );
    let (html, inline_images) = render_email(EmailLayout {
        tenant_name,
        tenant_logo,
        title: "Confirmá tu nuevo correo",
        paragraphs: &paragraphs,
        cta: Some(("Confirmar mi nuevo correo", link)),
        detail_html: &detail_html,
        footer_html: "Si no esperabas este cambio, ignorá este correo con tranquilidad: no se va a modificar nada en tu cuenta.",
    });
    MailContent {
        subject: "Confirmá tu nuevo correo".into(),
        text,
        html,
        inline_images,
    }
}

/// To the CURRENT address: an administrator asked to change it. No link: nothing to click, the
/// change only happens if the new address confirms.
pub fn email_change_notice(tenant_name: &str, display_name: &str, new_email: &str) -> MailContent {
    email_change_notice_with_logo(tenant_name, display_name, new_email, None)
}

/// Same as [`email_change_notice`], attaching the configured company logo inline when present.
pub fn email_change_notice_with_logo(
    tenant_name: &str,
    display_name: &str,
    new_email: &str,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    notice_mail(false, tenant_name, display_name, new_email, tenant_logo)
}

/// The notice when the person asked from their own account: it says how to stop it.
pub fn own_email_change_notice_with_logo(
    tenant_name: &str,
    display_name: &str,
    new_email: &str,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    notice_mail(true, tenant_name, display_name, new_email, tenant_logo)
}

fn notice_mail(
    by_self: bool,
    tenant_name: &str,
    display_name: &str,
    new_email: &str,
    tenant_logo: Option<&TenantLogo>,
) -> MailContent {
    let safe_tenant = escape(tenant_name);
    let safe_user = escape(display_name);
    let safe_new_email = escape(new_email);
    let tenant_html =
        format!("<strong style=\"color:#0B1058;font-weight:600;\">{safe_tenant}</strong>");
    let asked = if by_self {
        format!(
            "desde tu cuenta de {tenant_name} en Vantegrate se pidió cambiar tu correo por \
             {new_email}."
        )
    } else {
        format!(
            "una persona administradora de {tenant_name} solicitó cambiar el correo de tu cuenta \
             en Vantegrate por {new_email}."
        )
    };
    let asked_html = if by_self {
        format!("desde tu cuenta de {tenant_html} en Vantegrate se pidió cambiar tu correo.")
    } else {
        format!(
            "una persona administradora de {tenant_html} solicitó cambiar el correo de tu cuenta \
             en Vantegrate."
        )
    };
    let advice = |tenant: &str| {
        if by_self {
            format!(
                "Si no fuiste vos, cambiá tu contraseña ahora: eso también cancela el cambio. Y \
                 avisale al equipo administrador de {tenant}."
            )
        } else {
            format!(
                "Si no esperabas este cambio o tenés alguna duda, avisale al equipo administrador \
                 de {tenant}."
            )
        }
    };
    let reassurance = if by_self {
        "El"
    } else {
        "Quedate tranquilo: el"
    };
    let text = format!(
        "Hola {display_name},\n\n\
         Te escribimos para contarte que {asked} {reassurance} cambio recién se aplica si se \
         confirma desde la nueva dirección; mientras tanto seguís entrando como siempre.\n\n\
         {}\n",
        advice(tenant_name)
    );
    let paragraphs = [
        format!("Hola {safe_user},"),
        format!(
            "Te escribimos para contarte que {asked_html} {reassurance} cambio recién se aplica \
             si se confirma desde la nueva dirección; mientras tanto seguís entrando como siempre."
        ),
    ];
    let detail_html = format!(
        "<div style=\"font-size:12px;line-height:1.4;color:#64748B;margin:0 0 4px 0;\">Nuevo correo solicitado</div>\
         <div style=\"font-size:14px;line-height:1.4;font-weight:600;color:#0B1058;\">{safe_new_email}</div>"
    );
    let footer_html = advice(&safe_tenant);
    let (html, inline_images) = render_email(EmailLayout {
        tenant_name,
        tenant_logo,
        title: "Te avisamos sobre un cambio de correo",
        paragraphs: &paragraphs,
        cta: None,
        detail_html: &detail_html,
        footer_html: &footer_html,
    });
    MailContent {
        subject: "Pidieron cambiar tu correo".into(),
        text,
        html,
        inline_images,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "https://acme.vantegrate.test/restablecer-contrasena?token=abc-DEF_123";

    fn assert_safe_inline_media(m: &MailContent) {
        assert!(!m.html.contains("<script"), "unexpected script: {}", m.html);
        for segment in m.html.split("src=\"").skip(1) {
            let src = segment.split('"').next().unwrap_or("");
            assert!(
                src.starts_with("cid:"),
                "every embedded image src must use inline cid:, found {src:?}"
            );
        }
        assert!(
            m.inline_images
                .iter()
                .any(|img| img.content_id == VANTEGRATE_LOGO_CID && !img.bytes.is_empty()),
            "Vantegrate inline logo must always be attached"
        );
        assert!(m.html.contains("cid:vantegrate-logo"));
    }

    #[test]
    fn the_invitation_names_the_tenant_the_link_and_the_48_hours() {
        let m = invitation("Acme", "Ana", LINK, 48);
        assert_eq!(m.subject, "Te invitaron a Vantegrate · Acme");
        for body in [&m.text, &m.html] {
            assert!(body.contains(LINK), "{body}");
            assert!(body.contains("48 horas"), "{body}");
            assert!(body.contains("Crear mi contraseña"), "{body}");
            assert!(body.contains("Acme"), "{body}");
        }
        assert_safe_inline_media(&m);
        assert!(!m.html.contains("cid:tenant-logo"));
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
        assert_safe_inline_media(&m);
    }

    #[test]
    fn the_email_change_confirmation_carries_the_link_and_the_notice_never_does() {
        let logo = TenantLogo {
            content_type: "image/png".into(),
            bytes: vec![137, 80, 78, 71, 13, 10, 26, 10],
        };
        let c = email_change_confirmation_with_logo(
            "Acme",
            "Ana",
            "nueva@x.test",
            LINK,
            24,
            Some(&logo),
        );
        assert_eq!(c.subject, "Confirmá tu nuevo correo");
        for body in [&c.text, &c.html] {
            assert!(body.contains(LINK) && body.contains("24 horas"), "{body}");
            assert!(body.contains("nueva@x.test"), "{body}");
        }
        assert_safe_inline_media(&c);
        assert!(c.html.contains("cid:tenant-logo"));
        assert!(
            c.inline_images
                .iter()
                .any(|img| img.content_id == TENANT_LOGO_CID)
        );

        let n = email_change_notice_with_logo("Acme", "Ana", "nueva@x.test", Some(&logo));
        assert_eq!(n.subject, "Pidieron cambiar tu correo");
        for body in [&n.text, &n.html] {
            assert!(body.contains("nueva@x.test"), "{body}");
            assert!(!body.contains("http") && !body.contains("token"), "{body}");
        }
        assert_safe_inline_media(&n);
        assert!(n.html.contains("cid:tenant-logo"));
    }

    #[test]
    fn names_and_monogram_are_escaped_in_the_html_only() {
        let m = invitation("<A&B>", "<b>Eve</b>", LINK, 48);
        assert!(m.html.contains("&lt;A&amp;B&gt;"), "{}", m.html);
        assert!(!m.html.contains("<b>Eve"), "{}", m.html);
        assert!(m.text.contains("<b>Eve</b>"));
    }
}
