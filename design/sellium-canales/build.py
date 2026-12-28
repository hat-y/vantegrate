# Builds the artboards of this folder: python3 design/sellium-canales/build.py
# One source for the shell and the screens; each artboard is a self-contained HTML file.
import json, pathlib, re

HERE = pathlib.Path(__file__).parent
DESIGN = HERE.parent

# The logo of the header, as the other Setup prototypes draw it. Fonts: Inter and Outfit if the
# machine has them, else the system one (artboards cannot load Google Fonts).
proto = (DESIGN / "setup-combinado-apps/073-asistente-escritorio.html").read_text()
logo = re.search(r'<svg class="logo".*?</svg>', proto, re.S).group(0)

CSS = (HERE / "src/screen.css").read_text()
JS = (HERE / "src/screen.js").read_text()

# file, title, what it shows, width, height, start state
BOARDS = [
    ("01-sin-canales", "Canales · sin nada conectado", "Una frase y una sola acción.", 1440, 900, {"view": "empty"}),
    ("02-lista", "Canales · lista", "Lista de Configuración: canal, estado, quién contesta y último mensaje. La fila abre el detalle.", 1440, 900, {"view": "list"}),
    ("19-lista-sin-terminar", "Canales · uno sin terminar", "Lo que se dejó a medias queda en la lista y se abre en el paso donde quedó.", 1440, 900, {"view": "list", "pending": True}),
    ("03-agregar-canal", "Agregar canal", "Ventana para elegir el tipo: WhatsApp y Chat web; Email, Instagram y TikTok como «Próximamente».", 1440, 900, {"view": "list", "modal": "add"}),
    ("04-whatsapp-paso-1", "WhatsApp · paso 1, el número", "Nombre, identificador del número e identificador de la cuenta, con dónde están en Meta.", 1440, 900, {"view": "wa1"}),
    ("05-whatsapp-paso-2", "WhatsApp · paso 2, las claves", "Clave de acceso con sus dos permisos y secreto de la app, de Credenciales externas.", 1440, 900, {"view": "wa2"}),
    ("06-whatsapp-paso-3", "WhatsApp · paso 3, conectar y probar", "Nada para pegar: un botón «Conectar» y cuatro comprobaciones. Tocarlo muestra el resultado.", 1440, 900, {"view": "wa3"}),
    ("07-whatsapp-a-mano", "WhatsApp · si no se configura sola", "Qué falló y cómo hacerlo a mano en Meta.", 1440, 900, {"view": "wa3", "test": "fail"}),
    ("08-detalle-whatsapp", "Detalle · WhatsApp conectado", "Número, claves de este canal y quién contesta.", 1440, 900, {"view": "detail", "id": "vr"}),
    ("09-clave-rechazada", "Detalle · Meta rechazó la clave", "Qué pasa mientras tanto y qué otro canal usa la misma clave.", 1440, 900, {"view": "detail", "id": "vr", "broken": True}),
    ("10-chat-paso-1", "Chat web · paso 1, el chat", "Nombre y sitios donde va a aparecer.", 1440, 900, {"view": "web1"}),
    ("11-chat-paso-2", "Chat web · paso 2, instalar y probar", "Código para copiar, instrucciones para quien maneja el sitio y la prueba.", 1440, 900, {"view": "web2", "test": "wait"}),
    ("12-detalle-chat-web", "Detalle · Chat web conectado", "Sitios, código, quién contesta y último mensaje.", 1440, 900, {"view": "detail", "id": "web"}),
    ("13-asistente", "Asistente del chat", "Sin interruptor general: «Contesta en» enlaza cada canal.", 1440, 900, {"view": "who"}),
    ("14-solo-lectura", "Canales · solo lectura", "Se ve todo, no se cambia nada.", 1440, 900, {"view": "list", "ro": True}),
    ("15-celular-lista", "Celular · lista", "La lista a 390 px.", 390, 844, {"view": "list"}),
    ("16-celular-agregar-canal", "Celular · agregar canal", "La ventana a 390 px.", 390, 844, {"view": "list", "modal": "add"}),
    ("17-celular-paso-2", "Celular · WhatsApp paso 2", "Las claves a 390 px.", 390, 844, {"view": "wa2"}),
    ("18-celular-detalle", "Celular · detalle WhatsApp", "El detalle a 390 px.", 390, 844, {"view": "detail", "id": "vr"}),
]

manifest = []
for name, title, shows, w, h, start in BOARDS:
    (HERE / f"{name}.html").write_text(
        f'<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{title}</title><style>{CSS}</style></head><body>\n"
        f"<template id=\"logo\">{logo}</template><div id=\"app\"></div><div id=\"layer\"></div><p id=\"toast\" role=\"status\"></p>\n"
        f"<script>const START={json.dumps(start, ensure_ascii=False)};\n{JS}</script></body></html>\n"
    )
    manifest.append({"file": f"{name}.html", "title": title, "tradeoff": shows, "width": w, "height": h})

(HERE / "design.json").write_text(json.dumps({
    "title": "Sellium · Canales",
    "brief": "Los canales por donde escriben los clientes de una empresa (WhatsApp y chat web), desde Configuración. Ejemplo: Bravik.",
    "feature": "odd/tasks/setup-vantegrate-look.md",
    "artboards": manifest,
}, ensure_ascii=False, indent=2) + "\n")
print(len(manifest), "artboards")
