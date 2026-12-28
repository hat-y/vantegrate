# Builds the artboards of this folder: python3 design/sellium-whatsapp/build.py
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
    ("01-sin-conectar", "WhatsApp · sin conectar", "Estado 1: no hay ningún número. Una frase y una sola acción.", 1440, 900, {"view": "empty"}),
    ("02-paso-1-numero", "Conectar · paso 1, el número", "Estado 2.1: nombre reconocible e identificador del número, con dónde encontrarlo en Meta. Se puede salir y seguir.", 1440, 900, {"view": "step1"}),
    ("03-paso-2-claves", "Conectar · paso 2, las claves", "Estado 2.2: clave de acceso y secreto de la app, elegidos de Credenciales externas o creados ahí.", 1440, 900, {"view": "step2"}),
    ("04-paso-3-meta", "Conectar · paso 3, pegar en Meta y probar", "Estado 2.3: dirección y palabra de verificación con Copiar, casilla «messages» y el resultado de cada comprobación (el primer mensaje todavía no llegó).", 1440, 900, {"view": "step3", "tested": 1}),
    ("05-conectado", "WhatsApp · conectado", "Estado 3: dos números (uno funcionando, otro en pausa), claves, probar, cambiar clave, pausar y desconectar.", 1440, 900, {"view": "on"}),
    ("06-clave-rechazada", "WhatsApp · Meta rechazó la clave", "Estado 4: qué pasa mientras tanto y la única cosa para hacer.", 1440, 900, {"view": "broken"}),
    ("07-quien-contesta", "Asistente del chat · quién contesta", "Estado 5: prendido o apagado (aviso antes de guardar), flujo de Vantegrate no disponible o flujo propio con Probar.", 1440, 900, {"view": "who", "off": True}),
    ("08-solo-lectura-whatsapp", "WhatsApp · solo lectura", "Estado 6 en WhatsApp: se ve todo, no se cambia nada.", 1440, 900, {"view": "on", "ro": True}),
    ("09-solo-lectura-asistente", "Asistente del chat · solo lectura", "Estado 6 en «Quién contesta».", 1440, 900, {"view": "who", "ro": True}),
    ("10-celular-claves", "Celular · paso 2, las claves", "Estado 2.2 a 390 px.", 390, 844, {"view": "step2"}),
    ("11-celular-conectado", "Celular · conectado", "Estado 3 a 390 px.", 390, 844, {"view": "on"}),
    ("12-celular-quien-contesta", "Celular · quién contesta", "Estado 5 a 390 px, con el asistente prendido.", 390, 844, {"view": "who"}),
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
    "title": "Sellium · WhatsApp y quién contesta",
    "brief": "Conectar el WhatsApp de una empresa y elegir quién contesta, desde Configuración. Ejemplo: Bravik. Una sola dirección con sus estados.",
    "feature": "odd/tasks/setup-vantegrate-look.md",
    "artboards": manifest,
}, ensure_ascii=False, indent=2) + "\n")
print(len(manifest), "artboards")
