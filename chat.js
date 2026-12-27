/* ══════════════════════════════════════════════════════════════
   Águila — la conversación

   Todo lo que pasa dentro de un chat abierto: los mensajes, el cuadro de
   escribir, las fotos, las reacciones. Archivo IDÉNTICO en el portal del
   colaborador y en la app de gerencia; cada app sólo aporta lo que la
   distingue en CHAT_CFG y su propia lista de conversaciones.

   No cambia qué se guarda: los mensajes, las fotos, los "visto" y las
   reacciones se escriben igual que antes. Lo que cambia es cómo se ve y
   cómo responde.

   De cada app usa: ME, db, activeChat, chatMeta, people, esc, avatar,
   avColor, fTime, fDate, toDateStr, todayStr, sendMessage, enviarFoto,
   reaccionar, REACCION, marcarLeido, marcarVisto, pintarAvisos, y
     CHAT_CFG = {
       puedeEscribir(chat) -> bool,
       bloqueado: 'texto cuando no puede escribir',
       vacio(chat) -> 'texto de una conversación sin mensajes',
       accion(chat) -> html de un botón extra en la barra (opcional)
     }
   ══════════════════════════════════════════════════════════════ */
'use strict';

const _ms = ts => (ts && ts.toMillis ? ts.toMillis() : 0);
const CHAT_PAG = 40;                 // mensajes que se cargan de cada vez
let _sinIndice = false;              // la consulta corta no está disponible: se usa la de siempre

let unsubMsgs = null;
let msgsCache = [];                  // todos los mensajes conocidos del chat abierto, en orden
let vistoFirma = '';
let _hilo = null;                    // estado de la conversación abierta
const _memoChats = {};               // chatId -> lo ya cargado, para reabrir al instante
const _borradores = {};              // chatId -> texto a medio escribir
const _pendFotos = {};               // chatId -> fotos que se están enviando
const _fotoLocal = {};               // id de mensaje -> foto local recién enviada
let _colaFotos = Promise.resolve();  // las fotos suben de una en una, en orden

function borradorDe(chatId) { return (_borradores[chatId] || '').trim(); }

// Sólo se corta la escucha de la conversación abierta. La de la lista de
// chats se queda viva todo el tiempo: es la que alimenta los avisos.
function stopChatListeners() {
  if (unsubMsgs) { try { unsubMsgs(); } catch (e) {} unsubMsgs = null; }
}

// ══════════ Armado (una sola vez) ══════════
function armarHilo() {
  const t = $id('thread');
  if (t.dataset.listo) return;
  t.dataset.listo = '1';
  t.innerHTML = `
    <div class="thread-bar">
      <button class="back" type="button" aria-label="Volver" onclick="closeThread()"><ion-icon name="chevron-back"></ion-icon></button>
      <div id="threadAva"></div>
      <div style="flex:1;min-width:0">
        <div class="thread-n" id="threadN"></div>
        <div class="thread-s" id="threadS"></div>
      </div>
      <div id="threadAcc"></div>
    </div>
    <div class="msgs-caja">
      <div class="msgs" id="msgs"></div>
      <button class="abajo-btn" id="abajoBtn" type="button" aria-label="Ir al final"><ion-icon name="chevron-down"></ion-icon></button>
    </div>
    <div id="composeWrap"></div>`;

  const box = $id('msgs');
  box.addEventListener('scroll', () => {
    if (!_hilo) return;
    if (box.scrollTop < 120) cargarAntes();
    const lejos = box.scrollHeight - box.scrollTop - box.clientHeight > 260;
    if (!lejos) { _hilo.nuevosAbajo = 0; }
    pintarAbajoBtn(lejos);
  }, { passive: true });
  $id('abajoBtn').addEventListener('click', () => { if (_hilo) _hilo.nuevosAbajo = 0; irAlFinal(true); });

  // Tocar: ver la foto, reintentar una que falló, o una pastilla de reacción
  box.addEventListener('click', e => {
    const pill = e.target.closest('.rx-pill');
    if (pill) { reacTap(e, pill.dataset.m, pill.dataset.t); return; }
    const pend = e.target.closest('[data-pend]');
    if (pend) { tocarPendiente(pend.dataset.pend); return; }
    const img = e.target.closest('img.f-img');
    if (img) verFoto(img.getAttribute('src') || img.dataset.url);   // la que ya está cargada en pantalla
  });
  alMantener(box, '.m[data-id], .anuncio[data-id]', (el) => abrirMenuMsj(el));
  deslizarAtras(t, {
    puede: () => t.classList.contains('on') && !document.querySelector('.mm.on'),
    cerrar: () => closeThread(),
    fondo: () => $id('app')
  });
  // Al subir el teclado, que lo último siga a la vista
  document.addEventListener('teclado', e => {
    if (!_hilo || !e.detail.abierto) return;
    irAlFinal(false); setTimeout(() => irAlFinal(false), 120); setTimeout(() => irAlFinal(false), 350);
  });
}

// ══════════ Abrir y cerrar ══════════
/**
 * Abre la conversación que la app dejó en `activeChat`. La pantalla entra
 * de inmediato; `prep` (opcional) es lo que debe terminar antes de empezar
 * a escuchar los mensajes —por ejemplo, asegurarse de que el chat existe—.
 */
function mountThread(prep) {
  armarHilo();
  const c = activeChat;
  if (!c) return;
  const t = $id('thread');

  $id('threadN').textContent = c.title || '';
  $id('threadS').textContent = c.sub || '';
  $id('threadAva').innerHTML = iconoDeChat(c);
  $id('threadAcc').innerHTML = (CHAT_CFG.accion && CHAT_CFG.accion(c)) || '';

  stopChatListeners();
  const memo = _memoChats[c.id];
  const h = _hilo = {
    id: c.id, tipo: c.type,
    mapa: memo ? memo.mapa : new Map(),
    completo: memo ? memo.completo : false,
    modo: memo ? memo.modo : 'pagina',
    ventana: CHAT_PAG, cargando: false, primer: true, nuevosAbajo: 0, yaLlego: !!memo,
    // La pantalla entra ya, pero lo que se envíe espera a que el chat esté
    // listo (que exista, que se pueda escribir en él).
    listo: Promise.resolve(prep)
  };
  h.listo.catch(() => {});
  vistoFirma = '';
  if (memo) ordenar(h);          // lo ya cargado de esta conversación, listo para pintarse
  pintarRedaccion();

  const box = $id('msgs');
  box.innerHTML = '';
  if (memo) pintarMsgs({ alFinal: true });
  else box.innerHTML = '<div class="empty" data-k="carga"><ion-icon name="sync-outline" class="gira"></ion-icon></div>';
  pintarAbajoBtn(false);

  if (!t.classList.contains('on')) {
    t.classList.add('on');
    $id('app').classList.add('atras');
    capaAbre('hilo', closeThread);
  }

  marcarLeido(c.id);
  marcarVisto(c.id, _ms((chatMeta[c.id] || {}).lastAt));
  pintarAvisos();

  h.listo.then(() => {
    if (_hilo !== h) return;
    unsubMsgs = escucharMensajes(h);
  }).catch(err => {
    if (_hilo !== h) return;
    console.error('abrir chat', err);
    toast('No se pudo abrir la conversación: ' + (err && err.message || err), 'err');
    closeThread();
  });
}

function closeThread(desdeAtras) {
  const t = $id('thread');
  if (!t || !t.classList.contains('on')) return;
  cerrarMenuMsj();
  if (_hilo && _hilo.yaLlego) {
    _memoChats[_hilo.id] = { mapa: _hilo.mapa, completo: _hilo.completo, modo: _hilo.modo, t: Date.now() };
    const ids = Object.keys(_memoChats);           // no guardar más de ocho conversaciones
    if (ids.length > 8) ids.sort((a, b) => _memoChats[a].t - _memoChats[b].t).slice(0, ids.length - 8).forEach(k => delete _memoChats[k]);
  }
  if (document.activeElement && t.contains(document.activeElement)) document.activeElement.blur();
  t.classList.remove('on');
  $id('app').classList.remove('atras');
  stopChatListeners();
  _hilo = null;
  activeChat = null;
  msgsCache = [];
  if (desdeAtras !== true) capaCierra('hilo');
  if (typeof paintConvs === 'function') { try { paintConvs(); } catch (e) {} }   // quita el punto de "sin leer"
}

function iconoDeChat(c) {
  const ic = { anuncios: 'megaphone', grupo: 'people', tienda: 'storefront' }[c.type];
  if (!ic) return avatar(c.title, 38);
  const color = c.type === 'tienda' && c.color ? ` style="background:${c.color}"` : '';
  return `<div class="conv-ava ${c.type}"${color}><ion-icon name="${ic}"></ion-icon></div>`;
}

// ══════════ Escuchar los mensajes ══════════
//
// Se piden sólo los últimos; los anteriores llegan al deslizar hacia
// arriba. Antes se traía la conversación entera cada vez que se abría, y
// un chat de meses tardaba cada día más. Esa consulta corta necesita un
// índice en Firestore; si todavía no existe, se usa la de siempre.
function escucharMensajes(h) {
  const base = db.collection('Messages').where('chatId', '==', h.id);
  const guardar = d => h.mapa.set(d.id, Object.assign(
    { id: d.id, _d: d, _pend: !!(d.metadata && d.metadata.hasPendingWrites) },
    d.data({ serverTimestamps: 'estimate' })));
  const recibir = (snap, todo) => {
    if (_hilo !== h) return;
    if (todo) {
      const ids = new Set(snap.docs.map(d => d.id));
      [...h.mapa.keys()].forEach(k => { if (!ids.has(k)) h.mapa.delete(k); });
      h.modo = 'todo'; h.completo = true;
    } else {
      // De la ventana "se cae" el más viejo cuando llega uno nuevo: ése no se
      // borra. Uno eliminado de verdad sí.
      const masViejo = snap.docs.reduce((m, d) => Math.min(m, _ms(d.data({ serverTimestamps: 'estimate' }).createdAt) || m), Infinity);
      if (snap.docChanges) snap.docChanges().forEach(ch => {
        if (ch.type !== 'removed') return;
        const m = h.mapa.get(ch.doc.id);
        if (m && _ms(m.createdAt) >= masViejo) h.mapa.delete(ch.doc.id);
      });
      if (snap.size < CHAT_PAG && !h.masViejos) h.completo = true;
    }
    snap.docs.forEach(guardar);
    alLlegarMensajes(h);
  };
  const entera = () => base.onSnapshot(s => recibir(s, true), e => console.error('listenMessages', e));
  let parado = false;
  let parar = _sinIndice ? entera() : base.orderBy('createdAt', 'desc').limit(CHAT_PAG).onSnapshot(
    s => recibir(s, false),
    err => {
      if (parado || _hilo !== h) return;
      if (err && err.code === 'failed-precondition') {
        // Sólo se pregunta una vez: las siguientes conversaciones van directo
        console.warn('Chat: falta el índice de Messages (chatId, createdAt desc); se carga la conversación entera.');
        _sinIndice = true;
        parar = entera();
      } else {
        console.error('listenMessages', err);
      }
    });
  return () => { parado = true; try { parar(); } catch (e) {} };
}

function alLlegarMensajes(h) {
  const box = $id('msgs');
  const antes = msgsCache.length ? msgsCache[msgsCache.length - 1].id : null;
  const estabaAlFinal = alFinal();
  const primero = !h.yaLlego || h.primer;
  h.yaLlego = true;
  ordenar(h);
  const ultimo = msgsCache.length ? msgsCache[msgsCache.length - 1] : null;
  const llegoNuevo = ultimo && antes && ultimo.id !== antes;
  const esMio = ultimo && ultimo.senderId === ME.pid;
  pintarMsgs({ alFinal: primero || estabaAlFinal || (llegoNuevo && esMio), suave: !primero && llegoNuevo });
  if (llegoNuevo && !esMio && !estabaAlFinal && !primero) {
    h.nuevosAbajo++;
    pintarAbajoBtn(true);
  }
  if (box && llegoNuevo && !esMio && !primero) vibra();
}

function ordenar(h) {
  msgsCache = [...h.mapa.values()].sort((a, b) =>
    (_ms(a.createdAt) - _ms(b.createdAt)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

async function cargarAntes() {
  const h = _hilo;
  if (!h || h.cargando || !msgsCache.length) return;
  if (h.ventana < msgsCache.length) {          // ya están en memoria: sólo se muestran
    h.ventana += CHAT_PAG;
    pintarMsgs({ conservar: true });
    return;
  }
  if (h.completo || h.modo !== 'pagina' || !msgsCache[0]._d) return;
  if (h.esperaAntes && Date.now() < h.esperaAntes) return;
  h.cargando = true;
  pintarMsgs({ conservar: true });
  try {
    const s = await db.collection('Messages').where('chatId', '==', h.id)
      .orderBy('createdAt', 'desc').startAfter(msgsCache[0]._d).limit(CHAT_PAG).get();
    if (_hilo !== h) return;
    s.docs.forEach(d => h.mapa.set(d.id, Object.assign({ id: d.id, _d: d }, d.data({ serverTimestamps: 'estimate' }))));
    if (s.size < CHAT_PAG) h.completo = true;
    h.masViejos = true;
    h.ventana += s.size;
    ordenar(h);
  } catch (e) {
    console.error('cargar anteriores', e);
    h.esperaAntes = Date.now() + 4000;       // se vuelve a intentar al seguir subiendo
  } finally {
    h.cargando = false;
    if (_hilo === h) pintarMsgs({ conservar: true });
  }
}

// ══════════ Pintar ══════════
function alFinal() {
  const box = $id('msgs');
  return !box || box.scrollHeight - box.scrollTop - box.clientHeight < 90;
}
function irAlFinal(suave) {
  const box = $id('msgs');
  if (!box) return;
  if (suave && box.scrollTo) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  else box.scrollTop = box.scrollHeight;
}
function pintarAbajoBtn(lejos) {
  const b = $id('abajoBtn');
  if (!b) return;
  const n = _hilo ? _hilo.nuevosAbajo : 0;
  b.classList.toggle('on', !!lejos || n > 0);
  b.innerHTML = '<ion-icon name="chevron-down"></ion-icon>' + (n ? `<b>${n > 9 ? '9+' : n}</b>` : '');
}

function diaChat(k) {
  if (k === todayStr()) return 'Hoy';
  const d = new Date(k + 'T00:00:00'), hoy = new Date(todayStr() + 'T00:00:00');
  const dias = Math.round((hoy - d) / 86400000);
  if (dias === 1) return 'Ayer';
  if (dias > 1 && dias < 7) return ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][d.getDay()];
  return fDate(k);
}
const proporcion = (w, h) => Math.max(0.66, Math.min(1.9, (Number(w) || 4) / (Number(h) || 3)));

// Nombre que mostrar para un pid (nombres de la conversación o de la lista)
function nombreDePid(pid) {
  const p = (typeof people !== 'undefined' ? people : []).find(x => x.pid === pid);
  if (p) return p.name;
  const meta = (activeChat && chatMeta[activeChat.id]) || {};
  return (meta.names && meta.names[pid]) || '·';
}

// Estado bajo mi último mensaje: Enviando… → Enviado → Visto
function estadoDe(m) {
  const meta = (activeChat && chatMeta[activeChat.id]) || {};
  const vistos = meta.vistos || {};
  const tMs = _ms(m.createdAt);
  if (m._pend) return `<ion-icon name="time-outline"></ion-icon> Enviando…`;
  if (activeChat.type !== 'dm') {
    const quienes = Object.keys(vistos).filter(p => p !== ME.pid && _ms(vistos[p]) >= tMs);
    return quienes.length
      ? `${quienes.slice(0, 4).map(p => avatar(nombreDePid(p), 15)).join('')} Visto por ${quienes.length}`
      : `Enviado`;
  }
  const otro = (meta.participants || []).find(p => p !== ME.pid) || '';
  return _ms(vistos[otro]) >= tMs ? `Visto` : `Enviado`;
}

function rxPills(m) {
  const rx = m.reacciones || {};
  const conteo = { up: [], love: [], down: [] };
  Object.keys(rx).forEach(p => { if (conteo[rx[p]]) conteo[rx[p]].push(p); });
  const pills = ['up', 'love', 'down'].filter(t => conteo[t].length).map(t =>
    `<button type="button" class="rx-pill ${rx[ME.pid] === t ? 'mia' : ''}" data-m="${esc(m.id)}" data-t="${t}">${REACCION[t]}<span>${conteo[t].length}</span></button>`).join('');
  return pills ? `<div class="rx-pills">${pills}</div>` : '';
}

// La foto reserva su sitio antes de cargar (si no, la conversación "salta"
// al llegar cada imagen). `aspect-ratio` lo hace en teléfonos actuales; el
// ancho y alto como atributos, en los que aún no lo entienden.
function imgFoto(url, w, h, local) {
  const r = proporcion(w, h);
  return `<img class="f-img" src="${esc(local || url)}" data-url="${esc(url)}" alt="Foto" decoding="async"
    width="${Math.round(r * 300)}" height="300" style="aspect-ratio:${r}">`;
}
function htmlFoto(url, w, h, capa, local) {
  return `<div class="b foto">${imgFoto(url, w, h, local)}${capa || ''}</div>`;
}

/** Arma la lista de piezas (separadores de día, mensajes, fotos en camino). */
function piezas() {
  const h = _hilo, c = activeChat;
  const lista = msgsCache.slice(-h.ventana);
  const grupal = c.type !== 'dm';
  const out = [];
  if (h.cargando || (!h.completo && h.modo === 'pagina') || h.ventana < msgsCache.length) {
    out.push({ k: 'antes', html: `<div class="antes">${h.cargando ? '<ion-icon name="sync-outline" class="gira"></ion-icon>' : ''}</div>` });
  }
  let dia = '';
  const ultimoId = msgsCache.length ? msgsCache[msgsCache.length - 1].id : null;
  lista.forEach((m, i) => {
    const d = (m.createdAt && m.createdAt.toDate) ? m.createdAt.toDate() : new Date();
    const k = toDateStr(d);
    const diaNuevo = k !== dia;
    if (diaNuevo) { dia = k; out.push({ k: 'd:' + k, html: `<div class="day"><span>${diaChat(k)}</span></div>` }); }
    const prev = lista[i - 1], sig = lista[i + 1];
    const tPrev = prev && prev.createdAt && prev.createdAt.toDate ? prev.createdAt.toDate() : null;
    const tSig  = sig && sig.createdAt && sig.createdAt.toDate ? sig.createdAt.toDate() : null;
    const gIni = diaNuevo || !prev || prev.senderId !== m.senderId || (d - tPrev) > 5 * 60000;
    const gFin = !sig || sig.senderId !== m.senderId || toDateStr(tSig) !== k || (tSig - d) > 5 * 60000;
    const mio = m.senderId === ME.pid;
    const estado = (mio && m.id === ultimoId) ? estadoDe(m) : '';
    const esFoto = m.type === 'image';

    if (c.type === 'anuncios') {
      out.push({ k: 'm:' + m.id, id: m.id, html:
        `<div class="anuncio" data-id="${esc(m.id)}">
          <div class="anuncio-h">${avatar(m.senderName, 22)}<b>${esc(m.senderName)}</b><time>${fTime(d)}</time></div>
          <div class="anuncio-b">${esFoto
            ? imgFoto(m.url, m.w, m.h, _fotoLocal[m.id])
            : enlazar(esc(m.text))}</div>
          ${rxPills(m)}${estado ? `<div class="m-pie">${estado}</div>` : ''}</div>` });
      return;
    }
    const cuerpo = esFoto ? htmlFoto(m.url, m.w, m.h, '', _fotoLocal[m.id])
      : `<div class="b${soloEmoji(m.text) ? ' emoji' : ''}">${enlazar(esc(m.text))}</div>`;
    const pie = gFin ? `<div class="m-pie">${fTime(d)}${estado ? ' · ' + estado : ''}</div>` : '';
    const rx = rxPills(m);
    out.push({ k: 'm:' + m.id, id: m.id, html:
      `<div class="m ${mio ? 'me' : ''} ${gIni ? 'g-ini' : ''} ${gFin ? 'g-fin' : ''} ${rx ? 'con-rx' : ''}" data-id="${esc(m.id)}">
        ${grupal && !mio ? `<div class="m-ava">${gFin ? avatar(m.senderName, 28) : ''}</div>` : ''}
        <div class="m-col">
          ${grupal && !mio && gIni ? `<div class="m-quien" style="color:${avColor(m.senderName)}">${esc(m.senderName || '')}</div>` : ''}
          ${cuerpo}${rx}${pie}
        </div></div>` });
  });
  // Fotos que todavía están subiendo (o que fallaron)
  (_pendFotos[h.id] || []).forEach(p => {
    if (h.mapa.has(p.msgId)) return;           // ya llegó el mensaje de verdad
    const capa = p.estado === 'falla'
      ? `<div class="f-capa"><div class="f-falla"><ion-icon name="alert-circle"></ion-icon>No se envió<br>Toca para reintentar</div></div>`
      : `<div class="f-capa"><svg class="f-aro${p.pct == null ? ' gira' : ''}" viewBox="0 0 46 46"><circle class="pista" cx="23" cy="23" r="20"/>
           <circle class="va" cx="23" cy="23" r="20" stroke-dasharray="125.7" stroke-dashoffset="${p.pct == null ? 94 : 125.7 * (1 - p.pct / 100)}"/></svg></div>`;
    out.push({ k: 'p:' + p.id, html:
      `<div class="m me g-ini g-fin" data-pend="${p.id}"><div class="m-col">
        ${htmlFoto(p.url, p.w, p.h, capa)}
        <div class="m-pie ${p.estado === 'falla' ? 'mal' : ''}">${p.estado === 'falla' ? 'No se envió' : 'Enviando…'}</div>
      </div></div>`, firma: p.estado + (p.pct == null ? 'x' : 'p') + p.w + 'x' + p.h });
  });
  return out;
}

/**
 * Pinta la conversación tocando sólo lo que cambió: un mensaje nuevo se
 * agrega, uno con reacción nueva se sustituye, y el resto ni se entera.
 * Antes se rehacía todo a cada cambio y las fotos parpadeaban.
 */
function pintarMsgs(o) {
  o = o || {};
  const h = _hilo, box = $id('msgs');
  if (!h || !box || !activeChat) return;
  const carga = box.querySelector('[data-k="carga"]');
  if (!h.yaLlego) return;
  if (carga) carga.remove();

  const lista = piezas();
  const hayAlgo = lista.some(p => p.k[0] === 'm' || p.k[0] === 'p');
  if (!hayAlgo) {
    box.innerHTML = `<div class="empty" data-k="vacio"><ion-icon name="chatbubble-ellipses-outline"></ion-icon>
      <p>${esc(CHAT_CFG.vacio ? CHAT_CFG.vacio(activeChat) : 'Escribe el primer mensaje.')}</p></div>`;
    h.primer = false;
    return;
  }
  const vacio = box.querySelector('[data-k="vacio"]');
  if (vacio) vacio.remove();

  const desdeAbajo = box.scrollHeight - box.scrollTop;
  const viejos = new Map();
  [...box.children].forEach(n => viejos.set(n.dataset.k, n));
  // Las fotos ya cargadas, por dirección: si una pieza nueva muestra la
  // misma (la foto recién enviada pasa de "enviando" a mensaje de verdad),
  // se le pasa el elemento en vez de crear otro. Así no parpadea.
  const fotos = new Map();
  box.querySelectorAll('img.f-img').forEach(im => fotos.set(im.getAttribute('src'), im));
  const mismaFoto = nuevo => {
    const imgN = nuevo.querySelector('img.f-img');
    const imgV = imgN && fotos.get(imgN.getAttribute('src'));
    if (!imgV || imgV === imgN) return;
    imgV.dataset.url = imgN.dataset.url || '';
    imgN.replaceWith(imgV);
  };
  let ref = box.firstChild;
  lista.forEach(p => {
    const firma = p.firma || p.html;
    let n = viejos.get(p.k);
    if (n) {
      viejos.delete(p.k);
      if (n._firma !== firma) {
        const nuevo = nodoDe(p, firma);
        mismaFoto(nuevo);
        box.replaceChild(nuevo, n);
        if (ref === n) ref = nuevo;
        n = nuevo;
      }
    } else {
      n = nodoDe(p, firma);
      const relevo = p.id && _fotoLocal[p.id];       // el mensaje real de una foto que ya se veía
      if (relevo) mismaFoto(n);
      else if (!h.primer && !o.conservar && (p.k[0] === 'm' || p.k[0] === 'p')) n.classList.add('nuevo');
    }
    if (n === ref) ref = ref.nextSibling;
    else box.insertBefore(n, ref);
  });
  viejos.forEach(n => n.remove());

  if (o.conservar) box.scrollTop = box.scrollHeight - desdeAbajo;
  else if (o.alFinal) irAlFinal(!!o.suave && !h.primer);
  h.primer = false;
}
function nodoDe(p, firma) {
  const t = document.createElement('template');
  t.innerHTML = p.html.trim();
  const n = t.content.firstElementChild;
  n.dataset.k = p.k;
  n._firma = firma;
  return n;
}

// Firma de los vistos AJENOS (la marca propia cambia sola y no se muestra)
function vistoFirmaDe(meta) {
  const v = (meta && meta.vistos) || {};
  return Object.keys(v).filter(p => p !== ME.pid).sort().map(p => p + ':' + _ms(v[p])).join('|');
}
/** Cambió quién vio mi último mensaje: se repinta (sólo esa línea cambia). */
function refrescarEstado() { if (_hilo) pintarMsgs(); }

// ══════════ Reacciones y menú del mensaje ══════════
function reacTap(e, msgId, tipo) {
  if (e && e.stopPropagation) e.stopPropagation();
  const m = msgsCache.find(x => x.id === msgId);
  const actual = m && m.reacciones ? m.reacciones[ME.pid] : null;
  vibra();
  reaccionar(msgId, tipo, actual).catch(err => toast('No se pudo reaccionar: ' + err.message, 'err'));
}

function abrirMenuMsj(el) {
  const m = msgsCache.find(x => x.id === el.dataset.id);
  if (!m) return;
  cerrarMenuMsj(true);
  const mia = (m.reacciones || {})[ME.pid];
  const bg = document.createElement('div'); bg.className = 'mm-bg'; bg.id = 'mmBg';
  const mm = document.createElement('div'); mm.className = 'mm' + (m.senderId === ME.pid ? ' der' : ''); mm.id = 'mm';
  const acc = [];
  if (m.type === 'image') acc.push(['ver', 'Ver foto', 'image-outline']);
  else if (m.text) acc.push(['copiar', 'Copiar', 'copy-outline']);
  mm.innerHTML = `<div class="mm-rx">${['up', 'love', 'down'].map(t =>
      `<button type="button" data-rx="${t}" class="${mia === t ? 'mia' : ''}">${REACCION[t]}</button>`).join('')}</div>
    ${acc.length ? `<div class="mm-ac">${acc.map(a =>
      `<button type="button" data-ac="${a[0]}">${a[1]}<ion-icon name="${a[2]}"></ion-icon></button>`).join('')}</div>` : ''}`;
  document.body.appendChild(bg); document.body.appendChild(mm);
  el.classList.add('alzada');     // se marca a cuál mensaje se refiere el menú

  // Se coloca pegado a la burbuja: encima si cabe, si no debajo
  const r = (el.querySelector('.b') || el).getBoundingClientRect();
  const alto = mm.offsetHeight, ancho = mm.offsetWidth;
  const vvh = (window.visualViewport ? window.visualViewport.height : window.innerHeight);
  let top = r.top - alto - 8;
  if (top < 70) top = Math.min(r.bottom + 8, vvh - alto - 12);
  let left = m.senderId === ME.pid ? r.right - ancho : r.left;
  left = Math.max(8, Math.min(left, window.innerWidth - ancho - 8));
  mm.style.top = Math.max(8, top) + 'px'; mm.style.left = left + 'px';
  mm.style.transformOrigin = (m.senderId === ME.pid ? '100%' : '0') + ' ' + (top < r.top ? '100%' : '0');

  bg.addEventListener('click', () => cerrarMenuMsj());
  mm.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.rx) reacTap(null, m.id, b.dataset.rx);
    else if (b.dataset.ac === 'copiar') copiarTexto(m.text);
    else if (b.dataset.ac === 'ver') { cerrarMenuMsj(); verFoto(_fotoLocal[m.id] || m.url); return; }
    cerrarMenuMsj();
  });
  capaAbre('menu', () => cerrarMenuMsj(true));
  requestAnimationFrame(() => { bg.classList.add('on'); mm.classList.add('on'); });
}
function cerrarMenuMsj(sinHistorial) {
  const bg = $id('mmBg'), mm = $id('mm');
  if (!bg && !mm) return;
  if (bg) { bg.id = ''; bg.classList.remove('on'); setTimeout(() => bg.remove(), 200); }
  if (mm) { mm.id = ''; mm.classList.remove('on'); setTimeout(() => mm.remove(), 200); }
  document.querySelectorAll('#msgs .alzada').forEach(n => n.classList.remove('alzada'));
  if (sinHistorial !== true) capaCierra('menu');
}
function copiarTexto(t) {
  const listo = () => toast('Copiado', 'ok');
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(t).then(listo, () => copiarViejo(t, listo)); return; }
  } catch (e) {}
  copiarViejo(t, listo);
}
function copiarViejo(t, listo) {
  try {
    const a = document.createElement('textarea');
    a.value = t; a.style.cssText = 'position:fixed;left:-999px;top:0';
    document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); listo();
  } catch (e) {}
}

// ══════════ Redacción ══════════
function pintarRedaccion() {
  const c = activeChat, w = $id('composeWrap');
  if (!CHAT_CFG.puedeEscribir(c)) {
    w.innerHTML = `<div class="locked"><ion-icon name="megaphone-outline"></ion-icon> ${esc(CHAT_CFG.bloqueado || '')}</div>`;
    return;
  }
  w.innerHTML = `<div class="compose">
      <button type="button" class="c-mas" id="fotoBtn" aria-label="Enviar foto"><ion-icon name="add"></ion-icon></button>
      <div class="c-campo">
        <textarea id="msgIn" rows="1" placeholder="Mensaje" autocomplete="off" autocapitalize="sentences" enterkeyhint="enter"></textarea>
        <button type="button" class="c-enviar" id="sendBtn" aria-label="Enviar" disabled><ion-icon name="arrow-up"></ion-icon></button>
      </div>
      <input type="file" id="fotoIn" accept="image/*" multiple hidden>
      <input type="file" id="camIn" accept="image/*" capture="environment" hidden>
    </div>`;
  const i = $id('msgIn');
  i.value = _borradores[c.id] || '';
  i.addEventListener('input', () => { ajustarCampo(); if (activeChat) _borradores[activeChat.id] = i.value; });
  // En teléfono Intro baja de línea, como en cualquier app de mensajes; con
  // teclado de computadora Intro envía y Mayús+Intro baja de línea.
  i.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault(); enviarMsg();
  });
  i.addEventListener('paste', e => {
    const fs = [...((e.clipboardData && e.clipboardData.files) || [])].filter(f => f.type.startsWith('image/'));
    if (fs.length) { e.preventDefault(); mandarFotos(fs); }
  });
  sinPerderFoco($id('sendBtn'), enviarMsg);
  $id('fotoBtn').addEventListener('click', elegirFoto);
  ['fotoIn', 'camIn'].forEach(id => $id(id).addEventListener('change', e => {
    const fs = [...e.target.files]; e.target.value = '';
    mandarFotos(fs);
  }));
  ajustarCampo();
}

// El cuadro crece con el mensaje y el botón de enviar se enciende al haber texto
function ajustarCampo() {
  const t = $id('msgIn'), b = $id('sendBtn');
  if (!t) return;
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 132) + 'px';
  if (b) b.disabled = !t.value.trim();
}
function autoCrecer() { ajustarCampo(); }   // nombre anterior, por si algo lo llama

async function enviarMsg() {
  const i = $id('msgIn'), c = activeChat;
  if (!i || !c) return;
  const t = i.value.trim();
  if (!t) return;
  i.value = ''; delete _borradores[c.id];
  ajustarCampo();
  vibra();
  const h = _hilo;
  try {
    if (h && h.id === c.id) await h.listo;
    await sendMessage(c.id, t);
  }
  catch (err) {
    toast('No se pudo enviar: ' + err.message, 'err');
    if (activeChat && activeChat.id === c.id && $id('msgIn') && !$id('msgIn').value) { $id('msgIn').value = t; ajustarCampo(); }
  }
}

// ══════════ Fotos ══════════
// En iPhone el propio sistema pregunta "Fototeca o Cámara" al tocar; en
// Android se ofrece aquí, porque el selector no siempre trae la cámara.
async function elegirFoto() {
  if (ES_IOS) { $id('fotoIn').click(); return; }
  const v = await acciones('Enviar una foto', [
    { texto: 'Tomar foto', icono: 'camera-outline', valor: 'cam' },
    { texto: 'Elegir de la galería', icono: 'images-outline', valor: 'gal' }
  ]);
  const inp = $id(v === 'cam' ? 'camIn' : v === 'gal' ? 'fotoIn' : '');
  if (inp) inp.click();
}

function mandarFotos(files) {
  const c = activeChat;
  if (!c || !files || !files.length) return;
  if (files.length > 10) toast('Se envían las primeras 10 fotos', 'info');
  const listo = (_hilo && _hilo.id === c.id) ? _hilo.listo : Promise.resolve();
  files.slice(0, 10).forEach(file => {
    if (file.type && !file.type.startsWith('image/')) { toast('Sólo se pueden enviar imágenes', 'err'); return; }
    const p = {
      id: 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      chatId: c.id, file, url: URL.createObjectURL(file), w: 4, h: 3,
      estado: 'sube', pct: null, listo,
      msgId: db.collection('Messages').doc().id
    };
    (_pendFotos[c.id] = _pendFotos[c.id] || []).push(p);
    // Se mide para que la burbuja tenga su forma desde el primer instante
    const im = new Image();
    im.onload = () => { p.w = im.naturalWidth || 4; p.h = im.naturalHeight || 3; if (_hilo && _hilo.id === p.chatId) pintarMsgs({ alFinal: alFinal() }); };
    im.src = p.url;
    _colaFotos = _colaFotos.then(() => subirPendiente(p));
  });
  if (_hilo) { _hilo.yaLlego = true; pintarMsgs({ alFinal: true, suave: true }); }
}

/** La foto se ve al instante con su avance; el mensaje real la releva al llegar. */
async function subirPendiente(p) {
  if (!(_pendFotos[p.chatId] || []).includes(p)) return;     // se descartó mientras esperaba
  p.estado = 'sube'; p.pct = null;
  _fotoLocal[p.msgId] = p.url;
  if (_hilo && _hilo.id === p.chatId) pintarMsgs();
  try {
    await p.listo;
    await enviarFoto(p.chatId, p.file, pct => {
      p.pct = pct;
      const aro = document.querySelector(`[data-pend="${p.id}"] .f-aro`);
      if (!aro) return;
      aro.classList.toggle('gira', pct == null);
      const va = aro.querySelector('.va');
      if (va && pct != null) va.setAttribute('stroke-dashoffset', String(125.7 * (1 - pct / 100)));
    }, p.msgId);
    quitarPendiente(p);
  } catch (err) {
    console.error('enviar foto', err);
    // Si el mensaje ya está en la conversación, la foto sí se envió
    const ya = _hilo && _hilo.id === p.chatId && _hilo.mapa.get(p.msgId);
    if (ya && !ya._pend) { quitarPendiente(p); return; }
    p.estado = 'falla'; p.error = (err && err.message) || '';
    vibra('error');
    if (_hilo && _hilo.id === p.chatId) pintarMsgs();
    else toast('Una foto no se pudo enviar', 'err');
  }
}
function quitarPendiente(p) {
  const l = _pendFotos[p.chatId] || [];
  const i = l.indexOf(p);
  if (i >= 0) l.splice(i, 1);
  if (_hilo && _hilo.id === p.chatId) pintarMsgs();
}
async function tocarPendiente(id) {
  const h = _hilo; if (!h) return;
  const p = (_pendFotos[h.id] || []).find(x => x.id === id);
  if (!p || p.estado !== 'falla') return;
  const v = await acciones(p.error ? 'No se envió: ' + p.error : 'La foto no se envió', [
    { texto: 'Reintentar', icono: 'refresh', valor: 'r' },
    { texto: 'Descartar', icono: 'trash-outline', rojo: true, valor: 'd' }
  ]);
  if (v === 'r') { p.estado = 'sube'; p.pct = null; pintarMsgs(); _colaFotos = _colaFotos.then(() => subirPendiente(p)); }
  else if (v === 'd') { try { URL.revokeObjectURL(p.url); } catch (e) {} delete _fotoLocal[p.msgId]; quitarPendiente(p); }
}
