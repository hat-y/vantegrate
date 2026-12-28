// Screens of Configuración > Sellium > WhatsApp and «Quién contesta». Invented data; nothing is saved.
const S = Object.assign({ tested: 0, off: false, ro: false, flowTested: false, paused: true, saved: { on: true }, dirty: false }, START);
if (START.off) S.dirty = true;

const P = {
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-12 7.6L3 21l1.9-5.4A8.4 8.4 0 1 1 21 11.5z"/>',
  chev: '<path d="M9 6l6 6-6 6"/>', back: '<path d="M15 6l-6 6 6 6"/>', check: '<path d="M5 12l5 5 9-10"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>', cross: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6M17 11a3 3 0 1 0-1-5.8M21.5 19c0-3-2-4.6-4-5"/>',
  build: '<path d="M4 21V5l8-2v18M12 9h8v12M3 21h18M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2"/>',
  plug: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
  grid: '<rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/>',
  bars: '<path d="M5 20v-6M12 20V6M19 20v-9"/>', gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
};
const i = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;
const badge = (kind, text) => `<span class="badge ${kind}">${text}</span>`;
const btn = (act, text, cls = '', extra = '') => `<button type="button" class="btn ${cls}" data-act="${act}" ${extra}>${text}</button>`;

function shell(current, body) {
  const link = (label, key, lead = '', tail = '', cls = '') =>
    `<a href="#" class="${cls}" ${key === current ? 'aria-current="page"' : ''} data-act="nav" data-arg="${key}">${lead}<span>${label}</span>${tail}</a>`;
  const area = (label, icon) => `<li>${link(label, '', i(icon), i('chev', 'chev'))}</li>`;
  return `<header class="top"><span class="l">${document.getElementById('logo').innerHTML}<span class="apps">${i('grid')}Aplicaciones</span></span>
    <span class="find">${i('search')}Buscar en Configuración<kbd>⌘ K</kbd></span>
    <span class="r"><button type="button" class="gear" aria-label="Configuración">${i('gear')}</button><span class="who">Lucía Gómez<small>Administrador del sistema</small></span><span class="av" aria-label="Mi perfil" role="img">LG</span></span></header>
  <div class="shell"><aside class="side"><nav aria-label="Configuración"><ul>
    <li>${link('Resumen', '', '<span class="dot b">B</span>')}</li>${area('Personas y acceso', 'users')}${area('Empresa', 'build')}${area('Integraciones', 'plug')}
    <li>${link('Aplicaciones', '', i('grid'), i('chev', 'chev'), 'open')}<ul>
      <li>${link('Resumen', '', i('bars'))}</li>
      <li>${link('Sellium', '', '<span class="dot s">S</span>', i('chev', 'chev'), 'open')}<ul>
        <li>${link('Resumen', '')}</li><li>${link('Carpetas y reglas', '')}</li><li>${link('Asistente del chat', 'who')}</li>
        <li>${link('WhatsApp', 'wa')}</li><li>${link('Modelo de IA', '')}</li><li>${link('Consumo y tope', '')}</li></ul></li>
      <li>${link('Arconte', '', '<span class="dot a">A</span>', i('chev', 'chev'))}</li>
      <li>${link('VantiOS', '', '<span class="dot v">V</span>', i('chev', 'chev'))}</li></ul></li>
  </ul></nav></aside>
  <main><div class="page"><a class="back" href="#" data-act="nav" data-arg="">${i('back')}Sellium</a>${body}</div></main></div>`;
}

const head = (title, desc, actions = '', back = '') =>
  `<header class="head"><div>${back}<h1>${title}</h1><p class="hint">${desc}</p></div>${actions ? `<div class="actions">${actions}</div>` : ''}</header>`;
const roNote = () => S.ro ? `<p class="note">Solo lectura: no tenés permiso para cambiarlo. Pedíselo a un administrador.</p>` : '';
const DESC = 'Los mensajes de tus clientes entran a Sellium y se contestan desde ahí.';

/* 1. Nothing connected */
const empty = () => head('WhatsApp', DESC) + `
  <section class="box empty"><span class="ic">${i('chat')}</span><h2>Todavía no hay ningún número conectado</h2>
  <p>Conectá el número de WhatsApp de tu empresa para recibir y contestar los mensajes en Sellium.</p>
  ${btn('go', 'Conectar WhatsApp', 'pri full', 'data-arg="step1"')}</section>`;

/* 2. Three steps */
function steps(n) {
  const names = [['El número', 'Cómo se llama y cuál es'], ['Las claves', 'Lo que te da Meta'], ['Pegar en Meta', 'Y probar la conexión']];
  return `<ol class="steps" aria-label="Pasos">${names.map(([t, s], k) => `<li class="${k + 1 < n ? 'done' : ''}">
    <button type="button" data-act="go" data-arg="step${k + 1}" ${k + 1 === n ? 'aria-current="step"' : ''}>
    <span class="n">${k + 1 < n ? i('check') : k + 1}</span><span>${t}<small>${s}</small></span></button></li>`).join('')}</ol>`;
}
const wizard = (n, main, aside) => head('Conectar WhatsApp', 'Lo que completaste queda guardado: podés salir y seguir después.',
  btn('leave', 'Salir y seguir después')) + steps(n) + `<div class="cols"><div class="stack">${main}</div><aside class="stack">${aside}</aside></div>`;
const foot = (back, next, label) => `<div class="foot">${back ? btn('go', 'Atrás', '', `data-arg="${back}"`) : '<span></span>'}${btn('go', label, 'pri', `data-arg="${next}"`)}</div>`;

const step1 = () => wizard(1, `<section class="box form" aria-labelledby="h1s"><h2 id="h1s">El número</h2>
  <div class="field"><label for="name">Nombre para reconocerlo</label><input id="name" type="text" value="Ventas Rosario" aria-describedby="name-h"><p class="hint" id="name-h">Lo ve tu equipo, no tus clientes.</p></div>
  <div class="field"><label for="pid">Identificador del número en Meta</label><input id="pid" type="text" inputmode="numeric" value="104857220913604" aria-describedby="pid-h"><p class="hint" id="pid-h">Son solo números. No es el número de teléfono.</p></div>
  ${foot('', 'step2', 'Guardar y seguir')}</section>`,
  `<section class="box"><h2>Dónde está en Meta</h2><ol class="where"><li>Entrá a <span class="path">developers.facebook.com</span> y abrí la app de tu empresa.</li>
  <li>En el menú, <span class="path">WhatsApp → Configuración de la API</span>.</li><li>Elegí tu número. Copiá <span class="path">Identificador de número de teléfono</span> («Phone number ID»).</li></ol></section>`);

function keyField(id, label, hint, selected, other) {
  return `<div class="field"><label for="${id}">${label}</label><div class="pick">
    <select id="${id}" aria-describedby="${id}-h"><option>${selected}</option><option>${other}</option></select>
    ${btn('newKey', `${i('plus')}Crear nueva`, '', `data-arg="${label}" aria-label="Crear nueva: ${label}"`)}</div>
    <p class="hint" id="${id}-h">${hint}</p></div>`;
}
const step2 = () => wizard(2, `<section class="box form" aria-labelledby="h2s"><div><h2 id="h2s">Las claves</h2><p class="hint mt">Se guardan en Credenciales externas y no se vuelven a mostrar.</p></div>
  ${keyField('tok', 'Clave de acceso', 'Usá una permanente: la de prueba que da Meta vence en 24 horas.', 'WhatsApp de Bravik · clave de acceso', 'Elegir otra credencial')}
  ${keyField('sec', 'Secreto de la app', 'Con él se comprueba que cada mensaje viene de Meta.', 'WhatsApp de Bravik · secreto de la app', 'Elegir otra credencial')}
  ${foot('step1', 'step3', 'Guardar y seguir')}</section>`,
  `<section class="box"><h2>Dónde están en Meta</h2><div class="tips"><div><h3>Clave de acceso</h3><p>En la configuración de tu negocio, <span class="path">Usuarios del sistema</span>: generá un identificador («token») con permisos de WhatsApp y sin vencimiento.</p></div>
  <div><h3>Secreto de la app</h3><p>En tu app, <span class="path">Configuración de la app → Básica → Clave secreta de la app</span>.</p></div></div></section>`);

function checkRow(kind, title, detail) {
  const icon = { ok: 'check', wait: 'clock', bad: 'cross' }[kind];
  const word = { ok: 'Bien', wait: 'Falta', bad: 'Falló' }[kind];
  return `<li><span class="mark ${kind}">${i(icon)}<span class="sr">${word}: </span></span><div><b>${title}</b><span class="d">${detail}</span></div></li>`;
}
function checks() {
  if (!S.tested) return '<p class="hint mt">Primero pegá los datos en Meta y después probá.</p>';
  const all = S.tested > 1;
  return `<ul class="checks">${checkRow('ok', 'Meta aceptó la clave de acceso', 'Se puede enviar desde este número.')}
    ${checkRow('ok', 'El número existe en Meta', '+54 9 341 555-0142. Tus clientes lo ven como «Bravik».')}
    ${checkRow('ok', 'Meta ya llamó a nuestra dirección', 'Hoy a las 10:31, con la palabra correcta.')}
    ${all ? checkRow('ok', 'Llegó el primer mensaje', 'Hoy a las 10:36. El secreto de la app es correcto.')
          : checkRow('wait', 'Todavía no llegó ningún mensaje', 'Mandá un WhatsApp a este número desde otro teléfono y volvé a probar. Ahí se confirma también el secreto de la app.')}</ul>`;
}
const copyRow = (label, value) => `<div class="field"><h3>${label}</h3><div class="copy"><code>${value}</code>${btn('copy', `${i('copy')}Copiar`, '', `data-arg="${value}" aria-label="Copiar: ${label.toLowerCase()}"`)}</div></div>`;
const step3 = () => wizard(3, `<section class="box form" aria-labelledby="h3s"><div><h2 id="h3s">Pegar en Meta</h2><p class="hint mt">En tu app, <span class="path">WhatsApp → Configuración → Webhook</span>.</p></div>
  ${copyRow('Dirección', 'https://bravik.my.vantegrateos.com/webhooks/meta/bravik')}
  <div>${copyRow('Palabra de verificación', 'bravik-7Qm4-tR9x-29kd')}<p class="hint mt">La creamos nosotros y se muestra solo ahora. Si la perdés, ${btn('newWord', 'generá otra', 'quiet')}</p></div>
  <p class="note">Después de «Verificar y guardar», en «Campos del webhook» marcá <b>messages</b>.</p>
  <div class="foot">${btn('go', 'Atrás', '', 'data-arg="step2"')}${S.tested > 1 ? btn('go', 'Terminar', 'pri', 'data-arg="on"') : ''}</div></section>`,
  `<section class="box" aria-labelledby="h-test"><h2 id="h-test">Probar conexión</h2><div aria-live="polite">${checks()}</div>
  <div class="actions" style="margin-top:12px">${btn('test', S.tested ? 'Probar de nuevo' : 'Probar conexión', (S.tested > 1 ? '' : 'pri ') + 'full')}</div></section>`);

/* 3, 4 and 6. Connected */
function numberBox(id, name, phone, state, rows, actions) {
  return `<section class="box" aria-labelledby="${id}"><div class="num-head"><h2 id="${id}">${name}</h2>${state}</div>
    <p class="num-head"><span class="big">${phone}</span></p>
    <div class="num-rows">${rows.map(([k, v]) => `<div class="row"><span>${k}</span><span class="v">${v}</span></div>`).join('')}</div>
    ${S.ro ? '' : `<div class="actions" style="margin-top:12px">${actions}</div>`}</section>`;
}
const numberActions = (n) => btn('quickTest', 'Probar conexión', '', `data-arg="${n}"`) + btn('confirm', 'Pausar', '', 'data-arg="pause"') + btn('confirm', 'Desconectar', 'bad', 'data-arg="off"');
function connected(broken) {
  const main = numberBox('n1', 'Ventas Rosario', '+54 9 341 555-0142', broken ? badge('bad', 'No puede contestar') : badge('ok', 'Funcionando'),
      [['Tus clientes lo ven como', 'Bravik'], ['Último mensaje recibido', broken ? 'Hoy, 11:58' : 'Hoy, 10:42']], numberActions('Ventas Rosario'))
    + numberBox('n2', 'Postventa', '+54 9 341 555-0187', S.paused ? badge('gray', 'En pausa') : broken ? badge('bad', 'No puede contestar') : badge('ok', 'Funcionando'),
      [['Tus clientes lo ven como', 'Bravik Postventa'], ['Último mensaje recibido', '18 de diciembre, 17:05']],
      S.paused ? btn('resume', 'Reanudar') + btn('confirm', 'Desconectar', 'bad', 'data-arg="off"') : numberActions('Postventa'))
    + `<section class="group" aria-labelledby="h-keys"><h2 id="h-keys">Claves de Meta</h2><p class="hint">Valen para todos los números de la empresa.</p>
      <div class="box flush">${[['Clave de acceso', broken ? badge('bad', 'Rechazada por Meta') : 'Cargada el 3 de diciembre'], ['Secreto de la app', 'Cargado el 3 de diciembre']].map(([k, v]) =>
      `<div class="row key"><span>${k}<small>${v}</small></span>${S.ro ? '' : btn('change', 'Cambiar', 'quiet', `data-arg="${k}" aria-label="Cambiar: ${k.toLowerCase()}"`)}</div>`).join('')}</div></section>`;
  const aside = `<section class="box"><h2>Para tener en cuenta</h2><div class="tips">
      <div><h3>Ventana de 24 horas</h3><p>Se puede contestar hasta 24 horas después del último mensaje del cliente. Pasado ese plazo, hay que esperar a que vuelva a escribir.</p></div>
      <div><h3>El asistente</h3><p>No escucha audios ni manda plantillas.</p></div></div></section>
    <section class="box flush"><div class="row"><span>Quién contesta</span><a class="btn quiet" href="#" data-act="nav" data-arg="who">${S.saved.on ? 'El asistente' : 'Solo personas'} ${i('chev')}</a></div></section>`;
  const alert = broken ? `<section class="panel" aria-labelledby="h-broken"><h2 id="h-broken">Meta rechazó la clave de acceso</h2><p>Venció o la dieron de baja en Meta. Desde hoy a las 11:20 no sale ninguna respuesta.</p>
      <dl><div><dt>Los mensajes</dt><dd>Siguen entrando y los ves en la consola.</dd></div><div><dt>Las respuestas</dt><dd>No salen, ni las del asistente ni las de una persona.</dd></div><div><dt>Lo que falló</dt><dd>Queda marcado en cada chat para reenviarlo, dentro de las 24 horas.</dd></div></dl>
      ${S.ro ? '<p style="margin-top:16px">Avisale a un administrador para que cargue una clave nueva.</p>' : btn('change', 'Cargar una clave nueva', '', 'data-arg="Clave de acceso"')}</section>` : '';
  return head('WhatsApp', DESC, S.ro || broken ? '' : btn('go', `${i('plus')}Agregar número`, '', 'data-arg="step1"')) + roNote() + alert
    + `<div class="cols"><div class="stack">${main}</div><aside class="stack">${aside}</aside></div>`;
}

/* 5. Who answers, inside «Asistente del chat» */
function who() {
  const on = S.off ? false : true;
  const dis = S.ro ? 'disabled' : '';
  const warning = !on && S.dirty ? `<div class="note warn" style="margin-top:12px" role="status"><b>Antes de guardar:</b> los mensajes van a seguir entrando y solo van a contestar las personas. Los chats abiertos que lleva el asistente pasan a esperar a una persona.</div>` : '';
  const result = S.flowTested ? `<ul class="checks" aria-live="polite">${checkRow('ok', 'El flujo contestó', 'Respondió a un mensaje de prueba. No se le mandó nada a ningún cliente.')}</ul>` : '';
  const main = `<section class="group" aria-labelledby="h-who"><h2 id="h-who">Quién contesta</h2><p class="hint">Vale para todos los chats de Bravik.</p><div class="box">
      <div class="row" style="padding-top:0;min-height:36px"><span id="sw-l"><b>Asistente</b></span>
      <button type="button" class="switch" role="switch" aria-checked="${on}" aria-labelledby="sw-l" data-act="toggle" ${dis}><span class="track" aria-hidden="true"><span class="thumb"></span></span><span class="w">${on ? 'Activado' : 'Desactivado'}</span></button></div>
      <p class="hint">${on ? 'Contesta primero y pasa a una persona cuando hace falta.' : 'Los mensajes entran y solo contestan las personas.'}</p>${warning}</div></section>
    ${on ? `<section class="group" aria-labelledby="h-flow"><h2 id="h-flow">Qué flujo contesta</h2><div class="box" role="radiogroup" aria-labelledby="h-flow">
      <label class="opt"><input type="radio" name="flow" disabled><span><span class="t">El de Vantegrate ${badge('gray', 'No disponible todavía')}</span><span class="hint">El flujo común para todas las empresas. Vas a poder elegirlo cuando esté activo.</span></span></label>
      <label class="opt"><input type="radio" name="flow" checked ${dis}><span><span class="t">Un flujo propio en n8n</span><span class="hint">Armado a pedido para tu empresa.</span></span></label>
      <div class="sub"><div class="field"><label for="url">Dirección del flujo</label><input id="url" type="text" value="https://flujos.bravik.example/webhook/chat" ${dis}></div>
      <div class="field"><label for="fk">Clave del flujo</label><div class="pick"><select id="fk" ${dis} aria-describedby="fk-h"><option>Flujo del chat de Bravik</option><option>Elegir otra credencial</option></select>${S.ro ? '' : btn('newKey', `${i('plus')}Crear nueva`, '', 'data-arg="Clave del flujo" aria-label="Crear nueva: clave del flujo"')}</div><p class="hint" id="fk-h">Se elige de Credenciales externas.</p></div>
      ${S.ro ? '' : `<div>${btn('flowTest', 'Probar', 'full')}${result}</div>`}</div></div></section>` : ''}
    <section class="group" aria-labelledby="h-as"><h2 id="h-as">A nombre de quién actúa</h2><div class="box"><div class="field"><label class="sr" for="as">A nombre de quién actúa</label><select id="as" ${dis} aria-describedby="as-h"><option>Martín Sosa</option><option>Nadie</option></select><p class="hint" id="as-h">Los clientes y pedidos que cargue el asistente quedan a su nombre y con sus permisos.</p></div></div></section>
    <section class="group" aria-labelledby="h-know"><h2 id="h-know">Qué sabe y cómo habla</h2><p class="hint">Versión 4, publicada.</p><div class="box flush">${['Cómo se presenta', 'Cómo habla', 'Qué pide y qué ofrece', 'Instrucciones'].map((t) =>
      `<div class="row"><span>${t}</span><a class="btn quiet" href="#" data-act="nav" data-arg="" aria-label="${S.ro ? 'Ver' : 'Editar'}: ${t}">${S.ro ? 'Ver' : 'Editar'} ${i('chev')}</a></div>`).join('')}</div></section>
    ${S.dirty ? `<div class="save" role="region" aria-label="Cambios sin guardar"><span class="dot2" aria-hidden="true"></span><p>Tenés cambios sin guardar</p>${btn('discard', 'Descartar')}${btn('save', 'Guardar cambios', 'pri')}</div>` : ''}`;
  const aside = S.ro ? `<section class="box flush"><div class="row"><span>WhatsApp</span><a class="btn quiet" href="#" data-act="nav" data-arg="wa">2 números ${i('chev')}</a></div></section>`
    : `<section class="box"><h2>Probar una conversación</h2><div class="stack" style="gap:8px;margin-top:12px">${btn('noop', 'Vista previa')}${btn('noop', 'Probar en chat')}${btn('noop', 'Probar en chat real')}</div></section>
       <section class="box flush"><div class="row"><span>WhatsApp</span><a class="btn quiet" href="#" data-act="nav" data-arg="wa">2 números ${i('chev')}</a></div></section>`;
  return head('Asistente del chat', 'Responde primero en el chat.') + roNote() + `<div class="cols"><div class="stack">${main}</div><aside class="stack">${aside}</aside></div>`;
}

function render() {
  const views = { empty, step1, step2, step3, on: () => connected(false), broken: () => connected(true), who };
  const scroll = window.scrollY;
  document.getElementById('app').innerHTML = shell(S.view === 'who' ? 'who' : 'wa', views[S.view]());
  window.scrollTo(0, scroll);
}

/* Windows: title, description and close; Escape closes; focus stays inside and goes back. */
let opener = null;
function openModal(title, desc, body, ok, done, cls = 'pri') {
  opener = document.activeElement;
  const layer = document.getElementById('layer');
  layer.innerHTML = `<div class="veil"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="m-t" aria-describedby="m-d">
    <header><div><h2 id="m-t">${title}</h2><p class="hint" id="m-d">${desc}</p></div><button type="button" class="x" aria-label="Cerrar" data-m="close">${i('cross')}</button></header>
    ${body ? `<div class="body">${body}</div>` : ''}<footer><button type="button" class="btn" data-m="close">Cancelar</button><button type="button" class="btn ${cls}" data-m="ok">${ok}</button></footer></div></div>`;
  layer.onclick = (e) => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m) closeModal();
    if (m === 'ok') done();
  };
  (layer.querySelector('input,select') || layer.querySelector('[data-m]')).focus();
}
function closeModal() { document.getElementById('layer').innerHTML = ''; opener?.isConnected && opener.focus(); }
document.addEventListener('keydown', (e) => {
  const d = document.querySelector('.modal');
  if (!d) return;
  if (e.key === 'Escape') return closeModal();
  if (e.key !== 'Tab') return;
  const f = [...d.querySelectorAll('button,input,select')];
  const edge = e.shiftKey ? f[0] : f[f.length - 1];
  if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
});

let timer;
function toast(t) { const el = document.getElementById('toast'); el.textContent = t; clearTimeout(timer); timer = setTimeout(() => (el.textContent = ''), 2500); }
const secretFields = (label) => `<div class="field"><label for="m-name">Nombre</label><input id="m-name" type="text" value="WhatsApp de Bravik · ${label.toLowerCase()}"></div>
  <div class="field"><label for="m-key">${label}</label><input id="m-key" type="password" autocomplete="off" placeholder="Pegala acá"></div>`;

const ACT = {
  go: (v) => { S.view = v; if (v === 'step3') S.tested = 0; window.scrollTo(0, 0); },
  nav: (v) => { if (v) { S.view = v === 'wa' ? 'on' : 'who'; window.scrollTo(0, 0); } else toast('Esa pantalla no es parte de este diseño.'); },
  leave: () => { S.view = 'empty'; toast('Guardado. Podés seguir cuando quieras.'); },
  test: () => { S.tested = Math.min(2, S.tested + 1); },
  quickTest: (n) => toast(S.view === 'broken' ? 'Meta rechazó la clave de acceso.' : `«${n}»: la conexión funciona.`),
  flowTest: () => { S.flowTested = true; },
  toggle: () => { S.off = !S.off; S.dirty = S.off === S.saved.on; },
  discard: () => { S.off = !S.saved.on; S.dirty = false; },
  save: () => { S.saved.on = !S.off; S.dirty = false; toast('Cambios guardados.'); },
  resume: () => { S.paused = false; toast('«Postventa» vuelve a recibir mensajes.'); },
  noop: () => toast('Abre la prueba de hoy, sin cambios.'),
  copy: (v) => { (navigator.clipboard?.writeText(v) || Promise.reject()).then(() => toast('Copiado.'), () => toast('No se pudo copiar. Seleccioná el texto y copialo a mano.')); },
  newWord: () => toast('Palabra nueva. Volvé a pegarla en Meta.'),
  newKey: (label) => openModal(`Nueva credencial: ${label.toLowerCase()}`, 'Se guarda en Credenciales externas. Después no se vuelve a mostrar.', secretFields(label), 'Guardar credencial', () => toast('Credencial guardada.')),
  change: (label) => openModal(`Cambiar: ${label.toLowerCase()}`, 'Vale para todos los números de la empresa. La anterior deja de usarse.',
    `<div class="field"><label for="m-pick">Elegí una credencial</label><select id="m-pick"><option>Crear una nueva</option><option>WhatsApp de Bravik · ${label.toLowerCase()} (la actual)</option></select></div>${secretFields(label)}`,
    'Guardar y probar', () => { if (S.view === 'broken') S.view = 'on'; render(); toast('Clave cambiada. Meta la aceptó.'); }),
  confirm: (kind) => kind === 'pause'
    ? openModal('Pausar este número', 'Lo podés reanudar cuando quieras.', '<p>Mientras esté en pausa, los mensajes que le manden <b>no entran a Sellium y no se recuperan después</b>.</p>', 'Pausar', () => toast('Número en pausa.'))
    : openModal('Desconectar este número', 'Deja de recibir y de enviar mensajes desde Sellium.', '<p>Las conversaciones se conservan. Las claves siguen guardadas en Credenciales externas.</p>', 'Desconectar', () => toast('Número desconectado.'), 'bad'),
};
document.getElementById('app').addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  e.preventDefault();
  const { act, arg } = el.dataset;
  ACT[act](arg);
  if (!['newKey', 'change', 'confirm', 'copy', 'noop', 'newWord', 'quickTest'].includes(act) && !(act === 'nav' && !arg)) {
    render();
    // Keep the keyboard where it was after the screen is drawn again.
    (document.querySelector(`[data-act="${act}"]${arg ? `[data-arg="${arg}"]` : ''}`) || document.querySelector('h1'))?.focus({ preventScroll: true });
  }
});
render();
