// Screens of Configuración > Sellium > Canales and «Asistente del chat». Invented data; nothing is saved.
const HOST = 'bravik.my.vantegrateos.com';
const ALL = [
  { id: 'vr', type: 'wa', name: 'Ventas Rosario', addr: '+54 9 341 555-0142', who: 'bot', last: 'Hoy, 10:42', as: 'Bravik' },
  { id: 'pv', type: 'wa', name: 'Postventa', addr: '+54 9 341 555-0187', who: 'people', last: '18 de diciembre, 17:05', as: 'Bravik Postventa' },
  { id: 'web', type: 'web', name: 'Sitio web', addr: 'bravik.example', who: 'bot', last: 'Hoy, 09:15', domains: ['www.bravik.example', 'bravik.example'] },
];
const S = Object.assign({ view: 'list', id: 'vr', test: '', ro: false, broken: false, q: '', draft: null, flowTested: false, flowDirty: false, err: '' }, START);
S.channels = S.view === 'empty' ? [] : ALL.map((c) => ({ ...c }));
if (START.pending) S.channels.push({ id: 'p-wa', type: 'wa', name: 'Ventas Córdoba', step: 'wa2', addr: 'paso 2 de 3' });
S.form = { name: 'Ventas Rosario', pid: '104857220913604', waba: '112693581447020', web: 'Sitio web', site: '', domains: ['www.bravik.example'], url: 'https://flujos.bravik.example/webhook/chat' };

const P = {
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-12 7.6L3 21l1.9-5.4A8.4 8.4 0 1 1 21 11.5z"/>',
  web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M4 7l8 6 8-6"/>',
  photo: '<rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.5"/><path d="M16.5 7.5h.01"/>',
  note: '<path d="M14 4v11a4 4 0 1 1-4-4M14 4c.5 3 2.500 4.500 5 5"/>',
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
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const TYPE = { wa: ['WhatsApp', 'chat'], web: ['Chat web', 'web'] };
const WHO = { bot: 'El asistente', people: 'Solo personas' };
const current = () => S.channels.find((c) => c.id === S.id);
const broken = (c) => S.broken && c.type === 'wa' && !c.step;
// The WhatsApp channels of the example use the same key: changing it, or losing it, touches all of them.
const sharing = (c) => S.channels.filter((x) => x.type === 'wa' && !x.step && x.id !== c.id).map((x) => `«${esc(x.name)}»`).join(' y ');
const stateBadge = (c) => (c.step ? badge('gray', 'Sin terminar') : broken(c) ? badge('bad', 'No puede contestar') : badge('ok', 'Funcionando'));

function shell(menu, body) {
  const link = (label, key, lead = '', tail = '', cls = '') =>
    `<a href="#" class="${cls}" ${key === menu ? 'aria-current="page"' : ''} data-act="nav" data-arg="${key}">${lead}<span>${label}</span>${tail}</a>`;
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
        <li>${link('Canales', 'channels')}</li><li>${link('Modelo de IA', '')}</li><li>${link('Consumo y tope', '')}</li></ul></li>
      <li>${link('Arconte', '', '<span class="dot a">A</span>', i('chev', 'chev'))}</li>
      <li>${link('VantiOS', '', '<span class="dot v">V</span>', i('chev', 'chev'))}</li></ul></li>
  </ul></nav></aside>
  <main><div class="page">${body}</div></main></div>`;
}

const back = (label, key, cls = '') => `<a class="back ${cls}" href="#" data-act="nav" data-arg="${key}">${i('back')}${label}</a>`;
const head = (title, desc = '', actions = '') =>
  `<header class="head"><div><h1>${title}</h1>${desc ? `<p class="hint">${desc}</p>` : ''}</div>${actions ? `<div class="actions">${actions}</div>` : ''}</header>`;
const roNote = () => S.ro ? '<p class="note">Solo lectura: no tenés permiso para cambiarlo. Pedíselo a un administrador.</p>' : '';
const cols = (main, aside) => `<div class="cols"><div class="stack">${main}</div><aside class="stack">${aside}</aside></div>`;
const addBtn = (cls = 'pri') => btn('add', `${i('plus')}Agregar canal`, cls);

/* The list */
const empty = () => back('Sellium', '', 'm') + head('Canales') + `
  <section class="box empty"><span class="ic">${i('chat')}</span>
  <p>Conectá un canal para recibir y contestar en Sellium los mensajes de tus clientes.</p>${addBtn('pri full')}</section>`;

function rows() {
  const q = S.q.trim().toLowerCase();
  const list = S.channels.filter((c) => `${c.name} ${TYPE[c.type][0]} ${c.addr}`.toLowerCase().includes(q));
  if (!list.length) return `<div class="box empty"><p>Ningún canal coincide con «${esc(S.q)}».</p>${btn('clear', 'Borrar búsqueda')}</div>`;
  return `<div class="table"><table><thead><tr><th scope="col">Canal</th><th scope="col">Estado</th><th scope="col">Quién contesta</th><th scope="col">Último mensaje</th></tr></thead><tbody>
    ${list.map((c) => `<tr data-act="open" data-arg="${c.id}"><td><a class="chan" href="#" data-act="open" data-arg="${c.id}"><span class="ic">${i(TYPE[c.type][1])}</span><span><b>${esc(c.name)}</b>${TYPE[c.type][0]} · <span class="nw">${esc(c.addr)}</span></span></a></td>
      <td>${stateBadge(c)}</td>${c.step ? '<td class="none"></td><td class="none"></td>' : `<td><span class="ml">Contesta </span><span>${WHO[c.who]}</span></td><td><span class="ml">Último mensaje </span><span>${c.last}</span></td>`}</tr>`).join('')}</tbody></table></div>
    <p class="count">${list.length === 1 ? '1 canal' : `${list.length} canales`}</p>`;
}
const list = () => back('Sellium', '', 'm') + head('Canales', 'Por dónde te escriben tus clientes.', S.ro ? '' : addBtn()) + roNote() +
  `<div class="search">${i('search')}<input type="search" data-f="q" value="${esc(S.q)}" aria-label="Buscar un canal" placeholder="Buscar un canal"></div><div id="rows" class="stack">${rows()}</div>`;

/* Adding: steps */
const STEPS = {
  wa: ['Agregar WhatsApp', [['El número', 'Cuál es'], ['Las claves', 'Lo que te da Meta'], ['Conectar y probar', 'Y mandar un mensaje']]],
  web: ['Agregar chat web', [['El chat', 'Dónde aparece'], ['Instalar y probar', 'Un código para tu sitio']]],
};
function wizard(type, n, main, aside) {
  const [title, names] = STEPS[type];
  return back('Canales', 'channels') + head(title, 'Lo que completaste queda guardado.', btn('leave', 'Salir y seguir después')) +
    `<ol class="steps" aria-label="Pasos">${names.map(([t, s], k) => `<li class="${k + 1 < n ? 'done' : ''}">
    <button type="button" data-act="go" data-arg="${type}${k + 1}" ${k + 1 === n ? 'aria-current="step"' : ''}>
    <span class="n">${k + 1 < n ? i('check') : k + 1}</span><span>${t}<small>${s}</small></span></button></li>`).join('')}</ol>` + cols(main, aside);
}
const foot = (prev, buttons) => `<div class="foot">${prev ? btn('go', 'Atrás', '', `data-arg="${prev}"`) : '<span></span>'}<div class="actions">${buttons}</div></div>`;
const field = (id, label, key, hint = '', extra = '') => `<div class="field"><label for="${id}">${label}</label><input id="${id}" type="text" data-f="${key}" value="${esc(S.form[key])}" ${hint ? `aria-describedby="${id}-h"` : ''} ${extra}>${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}</div>`;

const wa1 = () => wizard('wa', 1, `<section class="box form" aria-labelledby="h-s"><h2 id="h-s">El número</h2>
  ${field('name', 'Nombre para reconocerlo', 'name', 'Lo ve tu equipo, no tus clientes.')}
  ${field('pid', 'Identificador del número en Meta', 'pid', 'Son solo números. No es el número de teléfono.', 'inputmode="numeric"')}
  ${field('waba', 'Identificador de la cuenta de WhatsApp', 'waba', 'La cuenta de WhatsApp Business donde está ese número.', 'inputmode="numeric"')}
  ${foot('', btn('go', 'Guardar y seguir', 'pri', 'data-arg="wa2"'))}</section>`,
  `<section class="box"><h2>Dónde están en Meta</h2><ol class="where"><li>Entrá a <span class="path">developers.facebook.com</span> y abrí la app de tu empresa.</li>
  <li>En el menú, <span class="path">WhatsApp → Configuración de la API</span>.</li><li>Elegí tu número. En esa misma página están los dos: <span class="path">«Phone number ID»</span> y <span class="path">«WhatsApp Business Account ID»</span>.</li></ol></section>`);

function keyField(id, label, saved, hint, extra = '') {
  return `<div class="field"><label for="${id}">${label}</label><div class="pick">
    <select id="${id}" aria-describedby="${id}-h"><option>${saved}</option><option>Elegir otra credencial</option></select>
    ${btn('newKey', `${i('plus')}Crear nueva`, '', `data-arg="${label}" aria-label="Crear nueva: ${label}"`)}</div>
    <p class="hint" id="${id}-h">${hint}</p>${extra}</div>`;
}
const wa2 = () => wizard('wa', 2, `<section class="box form" aria-labelledby="h-s"><div><h2 id="h-s">Las claves</h2><p class="hint mt">Se guardan en Credenciales externas y no se vuelven a mostrar.</p></div>
  ${keyField('tok', 'Clave de acceso', 'WhatsApp de Bravik · clave de acceso', 'Que sea permanente. La misma puede servir para otro número.',
    '<p class="mt">Al crearla en Meta, tildá estos dos permisos:</p><ul class="perms"><li><code>whatsapp_business_messaging</code></li><li><code>whatsapp_business_management</code></li></ul>')}
  ${keyField('sec', 'Secreto de la app', 'WhatsApp de Bravik · secreto de la app', 'Comprueba que cada mensaje viene de Meta.')}
  ${foot('wa1', btn('go', 'Guardar y seguir', 'pri', 'data-arg="wa3"'))}</section>`,
  `<section class="box"><h2>Dónde están en Meta</h2><div class="tips"><div><h3>Clave de acceso</h3><p>En la configuración de tu negocio, <span class="path">Usuarios del sistema</span>: generá un identificador («token») sin vencimiento.</p></div>
  <div><h3>Secreto de la app</h3><p>En tu app, <span class="path">Configuración de la app → Básica → Clave secreta de la app</span>.</p></div></div></section>`);

function checkRow(kind, title, detail = '') {
  const icon = { ok: 'check', wait: 'clock', bad: 'cross', idle: 'clock' }[kind];
  const word = { ok: 'Bien', wait: 'Falta', bad: 'Falló', idle: 'Sin probar' }[kind];
  return `<li><span class="mark ${kind}">${i(icon)}<span class="sr">${word}: </span></span><div><b>${title}</b>${detail ? `<span class="d">${detail}</span>` : ''}</div></li>`;
}
const checks = (rows) => `<ul class="checks" aria-live="polite">${rows.join('')}</ul>`;
const copyRow = (label, key) => `<div class="field"><h3>${label}</h3><div class="copy"><code>${COPY[key]}</code>${btn('copy', `${i('copy')}Copiar`, '', `data-arg="${key}" aria-label="Copiar: ${label.toLowerCase()}"`)}</div></div>`;
const COPY = {
  url: `https://${HOST}/webhooks/meta/bravik`,
  word: 'bravik-7Qm4-tR9x-29kd',
  code: `&lt;script src="https://${HOST}/chat.js" data-canal="sitio-web" async&gt;&lt;/script&gt;`,
};

function wa3() {
  const t = S.test;
  if (t === 'fail') return wizard('wa', 3, `<section class="box" aria-labelledby="h-t"><h2 id="h-t">No se pudo terminar de conectar</h2>${checks([
      checkRow('ok', 'Meta aceptó la clave y sus dos permisos'), checkRow('ok', 'El número existe y es de esa cuenta'),
      checkRow('bad', 'Vantegrate todavía no recibe los mensajes', 'Meta no dejó configurarlo automáticamente. Hacelo a mano.')])}</section>
    <section class="box form" aria-labelledby="h-m"><h2 id="h-m">Hacelo a mano en Meta</h2>${copyRow('Dirección', 'url')}${copyRow('Palabra de verificación', 'word')}
      <p class="note">Después de «Verificar y guardar», en «Campos del webhook» tildá <b>messages</b>.</p>${foot('wa2', btn('test', 'Probar de nuevo', 'pri'))}</section>`,
    `<section class="box"><h2>Dónde se pega</h2><ol class="where"><li>Abrí la app de tu empresa en <span class="path">developers.facebook.com</span>.</li><li>Entrá a <span class="path">WhatsApp → Configuración → Webhook</span>.</li><li>Pegá la dirección y la palabra.</li></ol></section>`);
  const done = t === 'all';
  const rowsList = !t
    ? [checkRow('idle', 'La clave y sus dos permisos'), checkRow('idle', 'El número y su cuenta'), checkRow('idle', 'La llegada de mensajes a Vantegrate'),
       checkRow('idle', 'El primer mensaje', 'Después de conectar, mandá un WhatsApp a este número desde otro teléfono.')]
    : [checkRow('ok', 'Meta aceptó la clave y sus dos permisos'), checkRow('ok', 'El número existe y es de esa cuenta', '+54 9 341 555-0142. Tus clientes lo ven como «Bravik».'),
       checkRow('ok', 'Vantegrate ya recibe los mensajes de este número'),
       done ? checkRow('ok', 'Llegó el primer mensaje', 'Hoy a las 10:36. El secreto de la app es correcto.')
            : checkRow('wait', 'Todavía no llegó el primer mensaje', 'Mandá un WhatsApp a este número desde otro teléfono y probá de nuevo. Así se confirma el secreto de la app.')];
  const actions = !t ? btn('test', 'Conectar', 'pri') : done ? btn('finish', 'Terminar', 'pri', 'data-arg="wa"') : btn('test', 'Probar de nuevo') + btn('finish', 'Terminar', 'pri', 'data-arg="wa"');
  return wizard('wa', 3, `<section class="box form" aria-labelledby="h-s"><div><h2 id="h-s">Conectar y probar</h2><p class="hint mt">No tenés que pegar nada en Meta.</p></div>
    <div>${checks(rowsList)}</div>${foot('wa2', actions)}</section>`,
    `<section class="box"><h2>${t ? 'Si lo usaba otro sistema' : 'Si hoy lo usa otro sistema'}</h2><p class="mt">${t ? 'Sus mensajes ya no llegan ahí: ahora entran a Sellium.' : 'Al conectarlo, los mensajes de este número <b>dejan de llegar ahí</b>.'}</p></section>`);
}

function domains(list) {
  return `<ul class="domains">${list.map((d) => `<li><span>${esc(d)}</span>${S.ro || list.length < 2 ? '' : btn('delSite', 'Quitar', 'quiet', `data-arg="${esc(d)}" aria-label="Quitar: ${esc(d)}"`)}</li>`).join('')}</ul>
    ${S.ro ? '' : `<form class="field" data-form="site"><label for="site">Agregar otro sitio</label><div class="pick"><input id="site" type="text" data-f="site" value="${esc(S.form.site)}" placeholder="tienda.bravik.example">
    <button type="submit" class="btn">Agregar</button></div>${S.err ? `<p class="err" role="alert">${S.err}</p>` : ''}</form>`}`;
}
const web1 = () => wizard('web', 1, `<section class="box form" aria-labelledby="h-s"><h2 id="h-s">El chat</h2>
  ${field('web', 'Nombre para reconocerlo', 'web', 'Lo ve tu equipo, no tus clientes.')}
  <div><h3>Sitios donde va a aparecer</h3>${domains(S.form.domains)}</div>
  ${foot('', btn('go', 'Guardar y seguir', 'pri', 'data-arg="web2"'))}</section>`,
  '<section class="box"><h2>Solo en tus sitios</h2><p class="mt">El chat no aparece en ningún sitio que no esté en la lista.</p></section>');

const codeBlock = () => `<code class="code">${COPY.code}</code><div class="actions">${btn('copy', `${i('copy')}Copiar código`, '', 'data-arg="code" aria-label="Copiar: código"')}${btn('copy', 'Copiar instrucciones', '', 'data-arg="guide"')}</div>`;
function web2() {
  const t = S.test;
  const site = esc(S.form.domains[0]);
  const rowsList = !t ? [checkRow('idle', `El chat en ${site}`), checkRow('idle', 'El primer mensaje')]
    : [checkRow('ok', `El chat apareció en ${site}`), t === 'all' ? checkRow('ok', 'Llegó el primer mensaje', 'Hoy a las 10:36.')
      : checkRow('wait', 'Todavía no llegó el primer mensaje', 'Escribí en el chat desde tu sitio y probá de nuevo.')];
  return wizard('web', 2, `<section class="box form" aria-labelledby="h-s"><div><h2 id="h-s">Pegar en tu sitio</h2><p class="hint mt">En todas las páginas donde quieras el chat.</p></div>
    ${codeBlock()}<p class="hint">¿Tu sitio lo maneja otra persona? Copiá las instrucciones y pasáselas.</p>
    ${foot('web1', t ? btn('finish', 'Terminar', 'pri', 'data-arg="web"') : '')}</section>`,
    `<section class="box" aria-labelledby="h-test"><h2 id="h-test">Probar conexión</h2>${checks(rowsList)}<div class="actions" style="margin-top:12px">${t === 'all' ? '' : btn('test', t ? 'Probar de nuevo' : 'Probar conexión', 'full')}</div></section>`);
}

/* Detail of one channel */
const channelActions = () => S.ro ? '' : `<div class="actions" style="margin-top:12px">${btn('quickTest', 'Probar conexión')}${btn('disconnect', 'Desconectar', 'bad')}</div>`;
const statusBox = (c, title, big, rowsList, extra = '') => `<section class="box" aria-labelledby="h-n"><div class="num-head"><h2 id="h-n">${title}</h2>${stateBadge(c)}</div>
  ${big}<div class="num-rows">${rowsList.map(([k, v]) => `<div class="row"><span>${k}</span><span class="v">${v}</span></div>`).join('')}</div>${extra}${channelActions()}</section>`;
function whoBox(c) {
  const who = S.draft?.who || c.who;
  const opt = (v, hint) => `<label class="opt"><input type="radio" name="who" value="${v}" ${who === v ? 'checked' : ''} ${S.ro ? 'disabled' : ''}><span><span class="t">${WHO[v]}</span><span class="hint">${hint}</span></span></label>`;
  return `<section class="group" aria-labelledby="h-who"><h2 id="h-who">Quién contesta en este canal</h2><div class="box" role="radiogroup" aria-labelledby="h-who">
    ${opt('bot', 'Contesta primero y pasa a una persona cuando hace falta.')}${opt('people', 'Los mensajes entran y contesta tu equipo.')}
    ${who === 'people' && c.who === 'bot' ? '<p class="note warn" role="status" style="margin-top:12px">Al guardar, los chats que lleva el asistente en este canal pasan a esperar a una persona.</p>' : ''}</div></section>`;
}
const isDirty = () => {
  const c = current(), d = S.draft;
  return !!d && ((d.who && d.who !== c.who) || (d.domains && d.domains.join() !== c.domains.join()));
};
const saveBar = (dirty) => dirty ? `<div class="save" role="region" aria-label="Cambios sin guardar"><span class="dot2" aria-hidden="true"></span><p>Tenés cambios sin guardar</p>${btn('discard', 'Descartar')}${btn('save', 'Guardar cambios', 'pri')}</div>` : '';
const assistantLink = () => `<section class="box flush"><div class="row"><span>Asistente del chat</span><a class="btn quiet" href="#" data-act="nav" data-arg="who" aria-label="Ver el asistente del chat">Ver ${i('chev')}</a></div></section>`;

function detail() {
  const c = current();
  const top = back('Canales', 'channels') + head(esc(c.name), `${TYPE[c.type][0]} · ${esc(c.addr)}`) + roNote();
  if (c.type === 'web') {
    const main = statusBox(c, 'Chat', '', [['Último mensaje recibido', c.last]])
      + `<section class="group" aria-labelledby="h-sites"><h2 id="h-sites">Sitios donde aparece</h2><div class="box form">${domains(S.draft?.domains || c.domains)}</div></section>`
      + `<section class="group" aria-labelledby="h-code"><h2 id="h-code">Código para tu sitio</h2><div class="box form">${codeBlock()}</div></section>`
      + whoBox(c) + saveBar(isDirty());
    return top + cols(main, assistantLink());
  }
  const bad = broken(c);
  const main = statusBox(c, 'Número', `<p class="num-head"><span class="big">${c.addr}</span></p>`, [['Tus clientes lo ven como', esc(c.as)], ['Último mensaje recibido', bad ? 'Hoy, 11:58' : c.last]])
    + `<section class="group" aria-labelledby="h-keys"><h2 id="h-keys">Claves de este canal</h2><div class="box flush">${[['Clave de acceso', bad ? badge('bad', 'Rechazada por Meta') : 'Cargada el 3 de diciembre'], ['Secreto de la app', 'Cargado el 3 de diciembre']].map(([k, v]) =>
      `<div class="row key"><span>${k}<small>${v}</small></span>${S.ro ? '' : btn('change', 'Cambiar', 'quiet', `data-arg="${k}" aria-label="Cambiar: ${k.toLowerCase()}"`)}</div>`).join('')}</div></section>`
    + whoBox(c) + saveBar(isDirty());
  const aside = `<section class="box"><h2>Para tener en cuenta</h2><div class="tips">
      <div><h3>Ventana de 24 horas</h3><p>Se puede contestar hasta 24 horas después del último mensaje del cliente.</p></div>
      <div><h3>El asistente</h3><p>No escucha audios ni manda plantillas.</p></div></div></section>${assistantLink()}`;
  const alert = bad ? `<section class="panel" aria-labelledby="h-broken"><h2 id="h-broken">Meta rechazó la clave de acceso</h2><p>Venció o la dieron de baja en Meta. Desde hoy a las 11:20 este canal no puede contestar.${sharing(c) ? ` ${sharing(c)} usa la misma clave y tampoco puede.` : ''}</p>
      <dl><div><dt>Los mensajes</dt><dd>Siguen entrando y los ves en la consola.</dd></div><div><dt>Las respuestas</dt><dd>No salen, ni las del asistente ni las de una persona.</dd></div><div><dt>Lo que falló</dt><dd>Queda marcado en cada chat para reenviarlo, dentro de las 24 horas.</dd></div></dl>
      ${S.ro ? '<p style="margin-top:16px">Avisale a un administrador para que cargue una clave nueva.</p>' : btn('change', 'Cargar una clave nueva', '', 'data-arg="Clave de acceso"')}</section>` : '';
  return top + alert + cols(main, aside);
}

/* «Asistente del chat» */
function who() {
  const dis = S.ro ? 'disabled' : '';
  const answers = S.channels.filter((c) => c.who === 'bot');
  const result = S.flowTested ? checks([checkRow('ok', 'El flujo contestó', 'Fue un mensaje de prueba: no se le mandó nada a ningún cliente.')]) : '';
  const main = `<section class="group" aria-labelledby="h-in"><h2 id="h-in">Contesta en</h2><p class="hint">Se cambia en cada canal.</p><div class="box flush">${answers.map((c) =>
      `<div class="row"><span><b>${esc(c.name)}</b> · ${TYPE[c.type][0]}</span><a class="btn quiet" href="#" data-act="open" data-arg="${c.id}" aria-label="Ver canal: ${esc(c.name)}">Ver canal ${i('chev')}</a></div>`).join('') || '<div class="row"><span>En ningún canal.</span></div>'}</div></section>
    <section class="group" aria-labelledby="h-flow"><h2 id="h-flow">Qué flujo contesta</h2><div class="box" role="radiogroup" aria-labelledby="h-flow">
      <label class="opt"><input type="radio" name="flow" disabled><span><span class="t">El de Vantegrate ${badge('gray', 'No disponible todavía')}</span><span class="hint">El flujo común para todas las empresas.</span></span></label>
      <label class="opt"><input type="radio" name="flow" checked ${dis}><span><span class="t">Un flujo propio en n8n</span><span class="hint">Armado a pedido para tu empresa.</span></span></label>
      <div class="sub">${field('url', 'Dirección del flujo', 'url', '', dis)}
      <div class="field"><label for="fk">Clave del flujo</label><div class="pick"><select id="fk" ${dis} aria-describedby="fk-h"><option>Flujo del chat de Bravik</option><option>Elegir otra credencial</option></select>${S.ro ? '' : btn('newKey', `${i('plus')}Crear nueva`, '', 'data-arg="Clave del flujo" aria-label="Crear nueva: clave del flujo"')}</div><p class="hint" id="fk-h">Se elige de Credenciales externas.</p></div>
      ${S.ro ? '' : `<div>${btn('flowTest', 'Probar', 'full')}${result}</div>`}</div></div></section>
    <section class="group" aria-labelledby="h-as"><h2 id="h-as">A nombre de quién actúa</h2><div class="box"><div class="field"><label class="sr" for="as">A nombre de quién actúa</label><select id="as" ${dis} aria-describedby="as-h"><option>Martín Sosa</option><option>Nadie</option></select><p class="hint" id="as-h">Los clientes y pedidos que cargue el asistente quedan a su nombre y con sus permisos.</p></div></div></section>
    <section class="group" aria-labelledby="h-know"><h2 id="h-know">Qué sabe y cómo habla</h2><p class="hint">Versión 4, publicada.</p><div class="box flush">${['Cómo se presenta', 'Cómo habla', 'Qué pide y qué ofrece', 'Instrucciones'].map((t) =>
      `<div class="row"><span>${t}</span><a class="btn quiet" href="#" data-act="nav" data-arg="" aria-label="${S.ro ? 'Ver' : 'Editar'}: ${t}">${S.ro ? 'Ver' : 'Editar'} ${i('chev')}</a></div>`).join('')}</div></section>
    ${saveBar(S.flowDirty)}`;
  const aside = (S.ro ? '' : `<section class="box"><h2>Probar una conversación</h2><div class="stack" style="gap:8px;margin-top:12px">${btn('noop', 'Vista previa')}${btn('noop', 'Probar en chat')}${btn('noop', 'Probar en chat real')}</div></section>`)
    + `<section class="box flush"><div class="row"><span>Canales</span><a class="btn quiet" href="#" data-act="nav" data-arg="channels" aria-label="Ver canales">${S.channels.length} canales ${i('chev')}</a></div></section>`;
  return back('Sellium', '', 'm') + head('Asistente del chat', 'Responde primero en el chat.') + roNote() + cols(main, aside);
}

const VIEWS = { empty, list, wa1, wa2, wa3, web1, web2, detail, who };
function render() {
  const scroll = window.scrollY;
  document.getElementById('app').innerHTML = shell(S.view === 'who' ? 'who' : 'channels', VIEWS[S.view]());
  window.scrollTo(0, scroll);
}
function show(view) {
  S.view = view; S.draft = null; S.flowDirty = false; S.err = ''; S.form.site = '';
  render(); window.scrollTo(0, 0);
  document.querySelector('h1')?.setAttribute('tabindex', '-1');
  document.querySelector('h1')?.focus({ preventScroll: true });
}
const home = () => show(S.channels.length ? 'list' : 'empty');
/* A channel left halfway stays in the list and opens where it was left. */
const WIZARD = /^(wa|web)(\d)$/;
function park() {
  const [, type, n] = S.view.match(WIZARD);
  const id = `p-${type}`;
  S.channels = S.channels.filter((c) => c.id !== id);
  S.channels.push({ id, type, name: (type === 'wa' ? S.form.name : S.form.web).trim() || TYPE[type][0], step: S.view, addr: `paso ${n} de ${type === 'wa' ? 3 : 2}` });
  home(); toast('Guardado. Lo seguís desde la lista.');
}

/* Windows: title, description and close; Escape closes; focus stays inside and goes back. */
let opener = null;
function openModal(title, desc, body, ok, done, cls = 'pri') {
  opener = document.activeElement;
  const layer = document.getElementById('layer');
  layer.innerHTML = `<div class="veil"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="m-t" aria-describedby="m-d">
    <header><div><h2 id="m-t">${title}</h2><p class="hint" id="m-d">${desc}</p></div><button type="button" class="x" aria-label="Cerrar" data-m="close">${i('cross')}</button></header>
    ${body ? `<div class="body">${body}</div>` : ''}<footer><button type="button" class="btn" data-m="close">Cancelar</button>${ok ? `<button type="button" class="btn ${cls}" data-m="ok">${ok}</button>` : ''}</footer></div></div>`;
  layer.onclick = (e) => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m) closeModal();
    if (m === 'ok' || m === 'wa' || m === 'web') done(m);
  };
  (layer.querySelector('.body button:not(:disabled),.body input,.body select') || layer.querySelector('[data-m]')).focus();
}
function closeModal() { document.getElementById('layer').innerHTML = ''; opener?.isConnected && opener.focus(); }
document.addEventListener('keydown', (e) => {
  const d = document.querySelector('.modal');
  if (!d) return;
  if (e.key === 'Escape') return closeModal();
  if (e.key !== 'Tab') return;
  const f = [...d.querySelectorAll('button:not(:disabled),input,select')];
  const edge = e.shiftKey ? f[0] : f[f.length - 1];
  if (document.activeElement === edge || !d.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
});

function addWindow() {
  const type = (key, icon, name, hint) => `<li><button type="button" class="type" ${key ? `data-m="${key}"` : 'disabled'}><span class="ic">${i(icon)}</span><span><b>${name}</b>${hint ? `<small>${hint}</small>` : ''}</span>
    <span class="end">${key ? i('chev') : badge('gray', 'Próximamente')}</span></button></li>`;
  openModal('Agregar canal', 'Elegí por dónde te van a escribir.', `<ul class="types">${type('wa', 'chat', 'WhatsApp', 'Un número de tu empresa')}${type('web', 'web', 'Chat web', 'Un chat en tu sitio')}
    ${type('', 'mail', 'Email')}${type('', 'photo', 'Instagram')}${type('', 'note', 'TikTok')}</ul>`, '', (key) => { S.test = ''; show(`${key}1`); });
}

let timer;
function toast(t) { const el = document.getElementById('toast'); el.textContent = t; clearTimeout(timer); timer = setTimeout(() => (el.textContent = ''), 2500); }
const secretFields = (label) => `<div class="field"><label for="m-name">Nombre</label><input id="m-name" type="text" value="WhatsApp de Bravik · ${label.toLowerCase()}"></div>
  <div class="field"><label for="m-key">${label}</label><input id="m-key" type="password" autocomplete="off" placeholder="Pegala acá"></div>`;

/* Leaving a detail with changes asks first. */
const leaving = (go) => isUnsaved() ? openModal('Salir sin guardar', 'Los cambios se pierden.', '', 'Salir sin guardar', go, 'bad') : go();
const isUnsaved = () => (S.view === 'detail' && isDirty()) || (S.view === 'who' && S.flowDirty);

const ACT = {
  add: addWindow,
  go: (v) => { if (v.endsWith('3') || v === 'web2') S.test = ''; show(v); },
  nav: (v) => { if (!v) return toast('Esa pantalla no es parte de este diseño.'); if (v === 'channels' && WIZARD.test(S.view)) return park(); leaving(() => (v === 'who' ? show('who') : home())); },
  open: (id) => leaving(() => { const { step } = S.channels.find((c) => c.id === id); if (step) { S.test = ''; return show(step); } S.id = id; show('detail'); }),
  leave: park,
  test: () => { S.test = S.test ? 'all' : 'wait'; render(); document.querySelector('[data-act="test"],[data-act="finish"]')?.focus({ preventScroll: true }); },
  finish: (type) => {
    const name = (type === 'wa' ? S.form.name : S.form.web).trim() || TYPE[type][0];
    S.channels = S.channels.filter((x) => x.id !== `p-${type}`);
    let c = S.channels.find((x) => x.name === name && x.type === type);
    if (!c) {
      c = { id: ALL.find((x) => x.name === name && x.type === type)?.id || `n${S.channels.length}`, type, name, who: 'bot', last: S.test === 'all' ? 'Hoy, 10:36' : 'Todavía ninguno', as: 'Bravik', addr: type === 'wa' ? '+54 9 341 555-0142' : S.form.domains[0], domains: [...S.form.domains] };
      S.channels.push(c);
    }
    S.id = c.id; show('detail');
  },
  quickTest: () => toast(broken(current()) ? 'Meta rechazó la clave de acceso.' : 'La conexión funciona.'),
  flowTest: () => { S.flowTested = true; render(); document.querySelector('[data-act="flowTest"]').focus({ preventScroll: true }); },
  clear: () => { S.q = ''; render(); },
  delSite: (d) => {
    if (S.view === 'detail') { S.draft = S.draft || {}; S.draft.domains = (S.draft.domains || current().domains).filter((x) => x !== d); }
    else S.form.domains = S.form.domains.filter((x) => x !== d);
    render(); document.getElementById('site').focus({ preventScroll: true });
  },
  discard: () => { S.draft = null; S.flowDirty = false; S.form.url = 'https://flujos.bravik.example/webhook/chat'; render(); },
  save: () => {
    if (S.view === 'detail') { Object.assign(current(), S.draft); if (current().domains) current().addr = current().domains.at(-1); }
    S.draft = null; S.flowDirty = false; render(); toast('Cambios guardados.');
  },
  noop: () => toast('Abre la prueba de hoy, sin cambios.'),
  copy: (key) => {
    const code = `<script src="https://${HOST}/chat.js" data-canal="sitio-web" async></scr` + 'ipt>';
    const text = key === 'code' ? code : key === 'guide' ? `Para poner el chat en el sitio, pegá este código en cada página donde tenga que aparecer:\n\n${code}` : COPY[key];
    (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast(key === 'guide' ? 'Instrucciones copiadas.' : 'Copiado.'), () => toast('No se pudo copiar. Seleccioná el texto y copialo a mano.'));
  },
  newKey: (label) => openModal(`Nueva credencial: ${label.toLowerCase()}`, 'Se guarda en Credenciales externas. Después no se vuelve a mostrar.', secretFields(label), 'Guardar credencial', () => toast('Credencial guardada.')),
  change: (label) => openModal(`Cambiar: ${label.toLowerCase()}`, sharing(current()) ? `También la usa ${sharing(current())}: se cambia en los dos canales.` : `Vale solo para «${esc(current().name)}».`,
    `<div class="field"><label for="m-pick">Elegí una credencial</label><select id="m-pick"><option>Crear una nueva</option><option>WhatsApp de Bravik · ${label.toLowerCase()} (la actual)</option></select></div>${secretFields(label)}`,
    'Guardar y probar', () => { S.broken = false; render(); toast('Clave cambiada. Meta la aceptó.'); }),
  disconnect: () => {
    const c = current();
    openModal(`Desconectar «${esc(c.name)}»`, 'Deja de recibir y de enviar mensajes desde Sellium.',
      `<p>Las conversaciones se conservan.${c.type === 'wa' ? ' Las claves siguen guardadas en Credenciales externas.' : ' El chat deja de aparecer en tu sitio.'}</p>`,
      'Desconectar', () => { S.channels = S.channels.filter((x) => x.id !== c.id); home(); toast('Canal desconectado.'); }, 'bad');
  },
};
const app = document.getElementById('app');
app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  e.preventDefault();
  ACT[el.dataset.act](el.dataset.arg);
});
app.addEventListener('submit', (e) => {
  e.preventDefault();
  const site = S.form.site.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
  const list = S.view === 'detail' ? [...(S.draft?.domains || current().domains)] : S.form.domains;
  S.err = !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(site) ? 'Escribí la dirección del sitio, como tienda.bravik.example.' : list.includes(site) ? 'Ese sitio ya está en la lista.' : '';
  if (!S.err) {
    list.push(site); S.form.site = '';
    if (S.view === 'detail') { S.draft = S.draft || {}; S.draft.domains = list; }
  }
  render(); document.getElementById('site').focus({ preventScroll: true });
});
app.addEventListener('input', (e) => {
  const key = e.target.dataset.f;
  if (!key) return;
  if (key === 'q') { S.q = e.target.value; document.getElementById('rows').innerHTML = rows(); return; }
  S.form[key] = e.target.value;
  if (key === 'url' && !S.flowDirty) { S.flowDirty = true; render(); const el = document.getElementById('url'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
});
app.addEventListener('change', (e) => {
  if (e.target.name !== 'who') return;
  S.draft = { ...S.draft, who: e.target.value };
  render(); document.querySelector(`input[name="who"][value="${e.target.value}"]`).focus({ preventScroll: true });
});
render();
if (START.modal === 'add') { addWindow(); document.activeElement.blur(); }
