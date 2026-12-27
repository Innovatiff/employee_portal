/* ══════════════════════════════════════════════════════════════
   Águila — comportamiento "nativo"

   Las piezas que hacen que la app responda como una del teléfono:
   convivir con el teclado, el botón/gesto de atrás, hojas que se
   arrastran, avisos, vibración, tirar para actualizar y un visor de
   fotos con zoom. Archivo IDÉNTICO en el portal del colaborador y en la
   app de gerencia. No lee ni escribe datos: sólo interfaz.

   Todo va con protección: si algo de aquí fallara en un teléfono, la app
   sigue funcionando sin ese adorno.
   ══════════════════════════════════════════════════════════════ */
'use strict';

const $id = id => document.getElementById(id);
const ES_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const ES_ANDROID = /Android/i.test(navigator.userAgent);
document.documentElement.classList.add(ES_IOS ? 'ios' : ES_ANDROID ? 'android' : 'otro');

// ══════════ Teclado y alto visible ══════════
//
// En el teléfono, al abrir el teclado la página no cambia de tamaño: el
// teclado la tapa, y Safari además la empuja hacia arriba. Por eso el
// cuadro de escribir quedaba escondido o la cabecera se iba de la vista.
// Aquí se mide lo que de verdad se ve y se deja en variables CSS; la
// conversación y las hojas se ajustan a ese alto.
let tecladoAbierto = false;
(function () {
  const vv = window.visualViewport;
  const de = document.documentElement;
  let altoMax = window.innerHeight, anchoRef = window.innerWidth;
  function medir() {
    try {
      if (window.innerWidth !== anchoRef) { anchoRef = window.innerWidth; altoMax = window.innerHeight; }
      altoMax = Math.max(altoMax, window.innerHeight);
      const alto   = vv ? vv.height : window.innerHeight;
      const arriba = vv ? Math.max(0, vv.offsetTop) : 0;
      const kb     = Math.max(0, window.innerHeight - alto - arriba);
      de.style.setProperty('--vvh', alto + 'px');
      de.style.setProperty('--vvt', arriba + 'px');
      de.style.setProperty('--kb', kb + 'px');
      const abierto = (altoMax - alto) > 130;
      de.classList.toggle('teclado', abierto);
      if (abierto !== tecladoAbierto) {
        tecladoAbierto = abierto;
        document.dispatchEvent(new CustomEvent('teclado', { detail: { abierto } }));
      }
    } catch (e) {}
  }
  if (vv) { vv.addEventListener('resize', medir); vv.addEventListener('scroll', medir); }
  window.addEventListener('resize', medir);
  window.addEventListener('orientationchange', () => setTimeout(medir, 250));
  medir();
  window.__medirVista = medir;

  // Al cerrar el teclado Safari a veces deja la página corrida: se endereza.
  document.addEventListener('focusout', () => setTimeout(() => {
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    try { window.scrollTo(0, 0); } catch (e) {}
    medir();
  }, 80));
  // Un campo dentro de una hoja: que no quede tapado por el teclado
  document.addEventListener('focusin', e => {
    const c = e.target;
    if (!c || !c.closest || !c.closest('.sheet')) return;
    setTimeout(() => { try { c.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (x) {} }, 320);
  });
})();

// Sin esto iOS no pinta el estado "apretado" (:active) de filas y botones
document.addEventListener('touchstart', function () {}, { passive: true });
// La app no se amplía con dos dedos (el visor de fotos tiene su propio zoom)
document.addEventListener('gesturestart', e => e.preventDefault());

function temaColor(c) {
  try { const m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', c); } catch (e) {}
}

// Rayita de "actualizando" bajo la cabecera mientras alguna pantalla carga
let _cargas = 0;
function conCarga(p) {
  const b = $id('cargaFina');
  _cargas++; if (b) b.classList.add('on');
  return Promise.resolve(p).finally(() => { if (--_cargas <= 0) { _cargas = 0; if (b) b.classList.remove('on'); } });
}

// ══════════ Vibración ══════════
// Android vibra de verdad. En iPhone no existe esa función para páginas;
// desde iOS 17.4 un interruptor del sistema da su toquecito al cambiar,
// y eso se aprovecha (si no lo hay, simplemente no pasa nada).
let _hapLabel = null;
function vibra(tipo) {
  try {
    if (navigator.vibrate) {
      navigator.vibrate(tipo === 'error' ? [14, 50, 14] : tipo === 'fuerte' ? 16 : 7);
      return;
    }
    if (!ES_IOS) return;
    if (!_hapLabel) {
      _hapLabel = document.createElement('label');
      _hapLabel.setAttribute('aria-hidden', 'true');
      _hapLabel.style.cssText = 'position:fixed;left:-99px;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none';
      const i = document.createElement('input');
      i.type = 'checkbox'; i.setAttribute('switch', ''); i.tabIndex = -1;
      _hapLabel.appendChild(i);
      document.body.appendChild(_hapLabel);
    }
    // El toquecito no debe quitarle el foco al cuadro donde se escribe (el
    // teclado se cerraría): si algún iPhone lo moviera, se devuelve.
    const foco = document.activeElement;
    _hapLabel.click();
    if (foco && foco !== document.activeElement && foco.focus) { try { foco.focus({ preventScroll: true }); } catch (e) {} }
  } catch (e) {}
}

// ══════════ Atrás ══════════
//
// Cada cosa que se abre encima (una conversación, una hoja, el visor) es
// una "capa". Por cada capa abierta hay una marca en el historial del
// teléfono; así el botón o el gesto de "atrás" cierra eso que se abrió en
// vez de sacar a la persona de la app.
//
// La app no cuenta idas y vueltas: mira cuántas capas hay abiertas y
// cuántas marcas hay en el historial, y lo empareja. (Safari junta varios
// "atrás" seguidos en uno solo; contando de uno en uno se descuadraba.)
const _capas = [];
const _SES = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);   // esta carga de la página
let _viaje = null, _sincT = null, _sincFallos = 0;
const _profDe = st => (st && st.aguila === _SES && st.capa) || 0;
function _sincHistorial() {
  _sincT = null;
  if (_viaje) return;                              // al terminar ese viaje se vuelve a mirar
  try {
    const quiero = _capas.length;
    let hay = _profDe(history.state);
    if (hay > quiero) {
      if (_sincFallos > 3) return;
      _viaje = setTimeout(() => { _viaje = null; _sincFallos++; _pedirSinc(); }, 1500);
      history.go(quiero - hay);
    } else {
      while (hay < quiero) { hay++; history.pushState({ aguila: _SES, capa: hay }, ''); }
    }
  } catch (e) { if (_viaje) { clearTimeout(_viaje); _viaje = null; } }
}
function _pedirSinc() { if (!_sincT) _sincT = setTimeout(_sincHistorial, 0); }

function capaAbre(id, cerrar) { _capas.push({ id, cerrar }); _pedirSinc(); }
/** La app cerró algo por su cuenta (un botón): sobra su marca en el historial. */
function capaCierra(id) {
  const i = _capas.map(c => c.id).lastIndexOf(id);
  if (i < 0) return false;
  _capas.splice(i, 1);
  _pedirSinc();
  return true;
}
function hayCapa(id) { return _capas.some(c => c.id === id); }
/**
 * Cierra lo que esté abierto por encima —hojas, diálogos, menús, el visor—
 * y deja las capas que se indiquen. Es para cuando se llega desde fuera: al
 * tocar una notificación no puede quedar una hoja tapando la conversación.
 */
function cerrarCapas(dejar) {
  const d = dejar || [];
  for (let i = _capas.length - 1; i >= 0; i--) {
    const c = _capas[i];
    if (d.includes(c.id)) continue;
    _capas.splice(i, 1);
    try { c.cerrar(true); } catch (err) { console.error('cerrar capa', err); }
  }
  _pedirSinc();
}
window.addEventListener('popstate', e => {
  const n = _profDe(e.state);
  if (_viaje) {                                    // era un ajuste nuestro: no se cierra nada
    clearTimeout(_viaje); _viaje = null; _sincFallos = 0;
  } else {
    // El teléfono fue hacia atrás: se cierra lo que quedaba abierto por encima
    while (_capas.length > n) {
      const c = _capas.pop();
      try { c.cerrar(true); } catch (err) { console.error('cerrar capa', err); }
    }
  }
  if (_capas.length !== n) _pedirSinc();
});

// ══════════ Avisos cortos ══════════
function toast(msg, kind) {
  let host = document.querySelector('.toasts');
  if (!host) { host = document.createElement('div'); host.className = 'toasts'; document.body.appendChild(host); }
  // Uno a la vez: apilados tapaban media pantalla
  host.querySelectorAll('.toast').forEach(t => t.remove());
  host.classList.toggle('sin-barra', !!document.querySelector('.thread.on'));
  const ic = { ok: 'checkmark-circle', err: 'alert-circle', info: 'information-circle' }[kind || 'info'];
  const el = document.createElement('div');
  el.className = 'toast ' + (kind || 'info');
  el.innerHTML = `<ion-icon name="${ic}"></ion-icon><span>${esc(msg)}</span>`;
  const fuera = () => { el.classList.add('fuera'); setTimeout(() => el.remove(), 260); };
  el.onclick = fuera;
  host.appendChild(el);
  if (kind === 'err') vibra('error');
  setTimeout(fuera, kind === 'err' ? 4200 : 2600);
}

/** Aviso de mensaje nuevo: baja desde arriba y se puede tocar para abrirlo. */
let _avisoT = null;
function aviso(o) {
  try {
    let a = $id('avisoTop');
    if (!a) {
      a = document.createElement('div');
      a.id = 'avisoTop'; a.className = 'aviso-top';
      document.body.appendChild(a);
      let y0 = null;
      a.addEventListener('touchstart', e => { y0 = e.touches[0].clientY; }, { passive: true });
      a.addEventListener('touchmove', e => { if (y0 !== null && e.touches[0].clientY - y0 < -14) { a.classList.remove('on'); y0 = null; } }, { passive: true });
    }
    a.innerHTML = `<div class="a-ico">${o.icono || ''}</div>
      <div class="a-txt"><div class="a-t">${esc(o.titulo || '')}</div><div class="a-s">${esc(o.texto || '')}</div></div>
      <div class="a-h">ahora</div>`;
    a.onclick = () => { a.classList.remove('on'); if (o.alTocar) o.alTocar(); };
    requestAnimationFrame(() => a.classList.add('on'));
    vibra();
    clearTimeout(_avisoT);
    _avisoT = setTimeout(() => a.classList.remove('on'), 4200);
  } catch (e) { console.error('aviso', e); }
}

// ══════════ Hoja inferior ══════════
let _hojaAbierta = false;
function openSheet(html) {
  const s = $id('sheet'), bg = $id('sheetBg');
  $id('sheetBody').innerHTML = html;
  s.scrollTop = 0;
  s.style.removeProperty('--arr');
  if (!_hojaAbierta) { _hojaAbierta = true; capaAbre('hoja', closeSheet); }
  bg.style.opacity = '';
  bg.classList.add('on'); s.classList.add('on');
}
function closeSheet(desdeAtras) {
  if (!_hojaAbierta) return;
  _hojaAbierta = false;
  const s = $id('sheet'), bg = $id('sheetBg');
  if (document.activeElement && s.contains(document.activeElement)) document.activeElement.blur();
  s.style.removeProperty('--arr');
  bg.style.opacity = '';
  bg.classList.remove('on'); s.classList.remove('on');
  if (desdeAtras !== true) capaCierra('hoja');
}
// Arrastrar la hoja hacia abajo para cerrarla
(function () {
  function armar() {
    const s = $id('sheet'), bg = $id('sheetBg');
    if (!s || s.dataset.arr) return;
    s.dataset.arr = '1';
    let y0 = 0, t0 = 0, dy = 0, activo = false, posible = false;
    s.addEventListener('touchstart', e => {
      posible = false; activo = false;
      if (e.touches.length !== 1 || !_hojaAbierta) return;
      const enGrip = !!e.target.closest('.sheet-grip');
      if (!enGrip && (s.scrollTop > 0 || e.target.closest('input,textarea,select,.no-arrastra'))) return;
      posible = true; y0 = e.touches[0].clientY; t0 = Date.now(); dy = 0;
    }, { passive: true });
    s.addEventListener('touchmove', e => {
      if (!posible) return;
      dy = e.touches[0].clientY - y0;
      if (!activo) {
        if (dy < 7) { if (dy < -7) posible = false; return; }
        activo = true; s.classList.add('arrastra');
      }
      if (e.cancelable) e.preventDefault();
      const d = Math.max(0, dy);
      s.style.setProperty('--arr', d + 'px');
      bg.style.opacity = String(Math.max(0, 1 - d / (s.offsetHeight || 400)));
    }, { passive: false });
    const soltar = () => {
      if (!activo) { posible = false; return; }
      activo = false; posible = false;
      s.classList.remove('arrastra');
      const rapido = dy / Math.max(1, Date.now() - t0) > 0.55;
      if (dy > 120 || (rapido && dy > 40)) closeSheet();
      else { s.style.removeProperty('--arr'); bg.style.opacity = ''; }
    };
    s.addEventListener('touchend', soltar);
    s.addEventListener('touchcancel', soltar);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', armar); else armar();
})();

// ══════════ Diálogos ══════════
/** Pregunta de sí o no, con el aspecto del sistema. Devuelve una promesa. */
function confirmar(titulo, mensaje, o) {
  o = o || {};
  return new Promise(resolver => {
    const bg = document.createElement('div');
    bg.className = 'dlg-bg';
    bg.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true">
      <div class="dlg-c"><div class="dlg-t">${esc(titulo)}</div>${mensaje ? `<div class="dlg-m">${esc(mensaje)}</div>` : ''}</div>
      <div class="dlg-b">
        ${o.soloOk ? '' : `<button type="button" data-r="0">${esc(o.cancelar || 'Cancelar')}</button>`}
        <button type="button" data-r="1" class="${o.peligro ? 'rojo' : ''}">${esc(o.ok || 'Aceptar')}</button>
      </div></div>`;
    document.body.appendChild(bg);
    let hecho = false;
    const fin = (r, desdeAtras) => {
      if (hecho) return; hecho = true;
      bg.classList.remove('on');
      setTimeout(() => bg.remove(), 220);
      if (desdeAtras !== true) capaCierra('dialogo');
      resolver(r);
    };
    bg.addEventListener('click', e => {
      const b = e.target.closest('button[data-r]');
      if (b) fin(b.dataset.r === '1');
    });
    capaAbre('dialogo', () => fin(false, true));
    requestAnimationFrame(() => bg.classList.add('on'));
  });
}
function alerta(titulo, mensaje) { return confirmar(titulo, mensaje, { soloOk: true, ok: 'Entendido' }); }

/** Hoja de acciones: lista de opciones que sube desde abajo. Devuelve el valor elegido o null. */
function acciones(titulo, opciones) {
  return new Promise(resolver => {
    const bg = document.createElement('div'); bg.className = 'acc-bg';
    const h = document.createElement('div'); h.className = 'acc';
    h.innerHTML = `<div class="acc-g">${titulo ? `<div class="acc-tit">${esc(titulo)}</div>` : ''}
      ${opciones.map((op, i) => `<button type="button" class="acc-o ${op.rojo ? 'rojo' : ''}" data-i="${i}">
        ${op.icono ? `<ion-icon name="${op.icono}"></ion-icon>` : ''}${esc(op.texto)}</button>`).join('')}</div>
      <div class="acc-g"><button type="button" class="acc-o fuerte" data-i="-1">Cancelar</button></div>`;
    document.body.appendChild(bg); document.body.appendChild(h);
    let hecho = false;
    const fin = (v, desdeAtras) => {
      if (hecho) return; hecho = true;
      bg.classList.remove('on'); h.classList.remove('on');
      setTimeout(() => { bg.remove(); h.remove(); }, 400);
      if (desdeAtras !== true) capaCierra('acciones');
      resolver(v);
    };
    bg.onclick = () => fin(null);
    h.addEventListener('click', e => {
      const b = e.target.closest('.acc-o'); if (!b) return;
      const i = +b.dataset.i;
      fin(i < 0 ? null : (opciones[i].valor !== undefined ? opciones[i].valor : i));
    });
    capaAbre('acciones', () => fin(null, true));
    requestAnimationFrame(() => { bg.classList.add('on'); h.classList.add('on'); });
  });
}

// ══════════ Botones que no cierran el teclado ══════════
/** El botón actúa sin quitarle el foco al cuadro de texto (el teclado se queda). */
function sinPerderFoco(btn, fn) {
  let x = 0, y = 0;
  btn.addEventListener('touchstart', e => { x = e.touches[0].clientX; y = e.touches[0].clientY; }, { passive: true });
  btn.addEventListener('touchend', e => {
    const t = e.changedTouches[0];
    if (Math.abs(t.clientX - x) > 14 || Math.abs(t.clientY - y) > 14) return;
    e.preventDefault();
    if (!btn.disabled) fn(e);
  });
  btn.addEventListener('mousedown', e => e.preventDefault());
  btn.addEventListener('click', e => { if (!btn.disabled) fn(e); });
}

// ══════════ Mantener apretado ══════════
function alMantener(caja, selector, fn) {
  let t = null, x0 = 0, y0 = 0, blanco = null, disparo = false;
  const cancelar = () => {
    clearTimeout(t); t = null;
    if (blanco) blanco.classList.remove('apretada');
  };
  caja.addEventListener('touchstart', e => {
    cancelar(); disparo = false;
    if (e.touches.length !== 1) return;
    const el = e.target.closest(selector);
    if (!el) return;
    blanco = el; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    const marca = setTimeout(() => { if (t) el.classList.add('apretada'); }, 120);
    t = setTimeout(() => {
      clearTimeout(marca); t = null; disparo = true;
      el.classList.remove('apretada');
      vibra('fuerte');
      try { fn(el, x0, y0); } catch (err) { console.error(err); }
    }, 430);
  }, { passive: true });
  caja.addEventListener('touchmove', e => {
    if (!t) return;
    const p = e.touches[0];
    if (Math.abs(p.clientX - x0) > 9 || Math.abs(p.clientY - y0) > 9) cancelar();
  }, { passive: true });
  caja.addEventListener('touchend', e => {
    cancelar();
    if (disparo) { if (e.cancelable) e.preventDefault(); }   // sin "clic fantasma" al soltar
  });
  caja.addEventListener('touchcancel', cancelar);
  caja.addEventListener('contextmenu', e => {
    const el = e.target.closest(selector);
    if (!el) return;
    e.preventDefault();
    if (!disparo) { try { fn(el, e.clientX, e.clientY); } catch (err) { console.error(err); } }
  });
}

// ══════════ Deslizar desde el borde para volver ══════════
/**
 * zona: dónde se escucha el gesto. o.puede(): si ahora se puede;
 * o.capa(): lo que se arrastra (si falta, la propia zona); o.fondo(): lo
 * que queda detrás y se mueve un poco (opcional); o.cerrar(): al completar.
 * o.alEmpezar / o.alCancelar: avisos (opcionales). o.aMano: la salida la
 * anima este gesto y después llama a cerrar (para pantallas sin transición
 * propia).
 */
function deslizarAtras(zona, o) {
  const BORDE = 22;
  let x0 = 0, y0 = 0, t0 = 0, dx = 0, dy = 0, estado = 0;   // 0 nada · 1 candidato · 2 arrastrando · 3 lista a mano
  let capa = null, fondo = null, blanco = null, tomado = false, lista = null, st0 = 0;
  const ancho = () => (capa && capa.offsetWidth) || window.innerWidth;
  const limpiar = () => {
    if (capa) { capa.classList.remove('arrastra'); capa.style.transform = ''; }
    if (fondo) { fondo.classList.remove('arrastra'); fondo.style.transform = ''; fondo.style.filter = ''; }
  };
  zona.addEventListener('touchstart', e => {
    estado = 0; tomado = false;
    if (e.touches.length !== 1 || !o.puede()) return;
    const p = e.touches[0];
    if (p.clientX > BORDE || e.target.closest('button,a,input,textarea,select')) return;
    estado = 1; x0 = p.clientX; y0 = p.clientY; t0 = Date.now(); dx = 0; dy = 0; blanco = e.target;
    // El iPhone tiene su propio gesto de "atrás" en ese mismo borde, y los
    // dos a la vez se estorban. Se le pide que no actúe en este toque; a
    // cambio, lo que el toque habría hecho por sí solo (un toque corto, o
    // deslizar la lista) se hace aquí a mano.
    if (ES_IOS && e.cancelable) {
      e.preventDefault(); tomado = true;
      lista = blanco.closest ? blanco.closest('.msgs, .view') : null;
      st0 = lista ? lista.scrollTop : 0;
    }
  }, { passive: false });
  zona.addEventListener('touchmove', e => {
    if (!estado) return;
    const p = e.touches[0];
    dx = p.clientX - x0; dy = p.clientY - y0;
    if (estado === 1) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {     // era para deslizar la lista
        estado = (tomado && lista) ? 3 : 0;
        if (!estado) return;
      } else if (dx < 10) return;
      else {
        estado = 2;
        capa = (o.capa && o.capa()) || zona;
        fondo = (o.fondo && o.fondo()) || null;
        if (o.alEmpezar) o.alEmpezar();
        capa.classList.add('arrastra');
        if (fondo) fondo.classList.add('arrastra');
      }
    }
    if (e.cancelable) e.preventDefault();
    if (estado === 3) { lista.scrollTop = st0 - dy; return; }
    const d = Math.max(0, dx), f = Math.min(1, d / ancho());
    capa.style.transform = `translateX(${d}px)`;
    if (fondo) { fondo.style.transform = `translateX(${-24 * (1 - f)}%)`; fondo.style.filter = `brightness(${0.92 + 0.08 * f})`; }
  }, { passive: false });
  zona.addEventListener('touchend', () => {
    const e0 = estado; estado = 0;
    if (e0 === 1 && tomado && Date.now() - t0 < 400 && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      try { blanco.click(); } catch (e) {}             // era un toque normal
      return;
    }
    if (e0 !== 2) return;
    const rapido = dx / Math.max(1, Date.now() - t0) > 0.5;
    const completa = dx > ancho() * 0.34 || (rapido && dx > 50);
    if (!completa) { limpiar(); if (o.alCancelar) o.alCancelar(); return; }
    vibra();
    if (!o.aMano) { limpiar(); o.cerrar(); return; }
    // La pantalla termina de salir siguiendo el dedo, y entonces se cierra
    const c = capa, fd = fondo;
    c.classList.remove('arrastra'); if (fd) fd.classList.remove('arrastra');
    c.style.transition = 'transform .22s cubic-bezier(.2,.7,.3,1)';
    if (fd) fd.style.transition = 'transform .22s cubic-bezier(.2,.7,.3,1), filter .22s ease';
    c.style.transform = 'translateX(100%)';
    if (fd) { fd.style.transform = 'none'; fd.style.filter = 'none'; }
    setTimeout(() => {
      try { o.cerrar(); } catch (e) { console.error(e); }
      c.style.transition = ''; c.style.transform = '';
      if (fd) { fd.style.transition = ''; fd.style.transform = ''; fd.style.filter = ''; }
    }, 230);
  });
  // El sistema se quedó con el gesto: todo vuelve a su sitio, sin cerrar nada
  zona.addEventListener('touchcancel', () => {
    const e0 = estado; estado = 0;
    if (e0 === 2) { limpiar(); if (o.alCancelar) o.alCancelar(); }
  });
}

// ══════════ Tirar para actualizar ══════════
function tirarParaActualizar(caja, alRefrescar) {
  if (caja.dataset.ptr) return;
  caja.dataset.ptr = '1';
  const ind = document.createElement('div');
  ind.className = 'ptr';
  ind.innerHTML = '<div class="ptr-c"><ion-icon name="refresh"></ion-icon></div>';
  const c = ind.firstChild;
  let y0 = 0, x0 = 0, d = 0, estado = 0, ocupado = false;   // 0 nada · 1 candidato · 2 tirando
  const poner = (px, giro) => {
    c.style.transform = `translateY(${px}px) rotate(${giro}deg)`;
    c.style.opacity = String(Math.min(1, px / 46));
  };
  caja.addEventListener('touchstart', e => {
    estado = 0;
    if (ocupado || e.touches.length !== 1 || caja.scrollTop > 0) return;
    // El indicador va fuera de la pantalla que se refresca: al repintarse
    // su contenido, el circulito sigue ahí hasta terminar.
    const marco = caja.parentElement || caja;
    if (ind.parentElement !== marco) marco.appendChild(ind);
    estado = 1; y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; d = 0;
    ind.classList.remove('suelta');
  }, { passive: true });
  caja.addEventListener('touchmove', e => {
    if (!estado) return;
    const dy = e.touches[0].clientY - y0, dxx = e.touches[0].clientX - x0;
    if (estado === 1) {
      if (dy < -4 || Math.abs(dxx) > Math.abs(dy) + 4 || caja.scrollTop > 0) { estado = 0; return; }
      if (dy < 9) return;
      estado = 2;
    }
    if (e.cancelable) e.preventDefault();
    d = Math.min(130, dy * 0.5);
    poner(d + 8, d * 4);
  }, { passive: false });
  const soltar = async () => {
    if (estado !== 2) { estado = 0; return; }
    estado = 0;
    ind.classList.add('suelta');
    if (d < 62) { poner(0, 0); return; }
    ocupado = true;
    vibra();
    poner(62, 0);
    ind.classList.add('gira');
    const minimo = new Promise(ok => setTimeout(ok, 550));
    try { await Promise.all([Promise.resolve(alRefrescar()).catch(() => {}), minimo]); } catch (e) {}
    ind.classList.remove('gira');
    poner(0, 0);
    setTimeout(() => { ocupado = false; }, 300);
  };
  caja.addEventListener('touchend', soltar);
  caja.addEventListener('touchcancel', soltar);
}

// ══════════ Visor de fotos ══════════
// Pellizcar para ampliar, doble toque, y arrastrar hacia abajo para cerrar.
// Con un toque largo el propio teléfono ofrece guardar o compartir la foto.
let _visor = null;
function verFoto(url) {
  if (!url) return;
  if (!_visor) {
    const v = document.createElement('div');
    v.className = 'visor';
    v.innerHTML = `<div class="visor-bar">
        <button type="button" data-a="cerrar" aria-label="Cerrar"><ion-icon name="close"></ion-icon></button>
        <button type="button" data-a="compartir" aria-label="Compartir" hidden><ion-icon name="share-outline"></ion-icon></button>
      </div><img alt="Foto" draggable="false">`;
    document.body.appendChild(v);
    const img = v.querySelector('img');
    const E = { s: 1, x: 0, y: 0 };
    let ini = null, ultimoToque = 0, tToque = null, movio = false;
    const W = () => v.clientWidth, H = () => v.clientHeight;
    const pinta = () => { img.style.transform = `translate(${E.x}px,${E.y}px) scale(${E.s})`; };
    const limitar = () => {
      E.s = Math.max(1, Math.min(5, E.s));
      E.x = Math.min(0, Math.max(W() - W() * E.s, E.x));
      E.y = Math.min(0, Math.max(H() - H() * E.s, E.y));
    };
    const suave = fn => { img.classList.add('suave'); fn(); pinta(); setTimeout(() => img.classList.remove('suave'), 320); };
    const cerrar = desdeAtras => {
      if (!v.classList.contains('on')) return;
      v.classList.remove('on'); v.style.background = '';
      E.s = 1; E.x = 0; E.y = 0; pinta();
      if (desdeAtras !== true) capaCierra('visor');
    };
    v._abrir = u => {
      if (v.dataset.url !== u) { img.removeAttribute('src'); }      // que no se vea la foto anterior mientras carga ésta
      img.src = u; v.dataset.url = u;
      E.s = 1; E.x = 0; E.y = 0; pinta();
      v.classList.remove('limpio'); v.style.background = '';
      v.querySelector('[data-a="compartir"]').hidden = !navigator.share;
      v.classList.add('on');
      capaAbre('visor', cerrar);
    };
    v.querySelector('.visor-bar').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'cerrar') cerrar();
      else if (navigator.share) navigator.share({ url: v.dataset.url }).catch(() => {});
    });
    const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    v.addEventListener('touchstart', e => {
      if (e.target.closest('.visor-bar')) return;
      movio = false;
      const t = e.touches;
      if (t.length === 2) {
        ini = { modo: 'pellizco', d: dist(t[0], t[1]), cx: (t[0].clientX + t[1].clientX) / 2, cy: (t[0].clientY + t[1].clientY) / 2, s: E.s, x: E.x, y: E.y };
      } else if (t.length === 1) {
        ini = { modo: E.s > 1.02 ? 'mover' : 'bajar', x0: t[0].clientX, y0: t[0].clientY, x: E.x, y: E.y, t: Date.now() };
      }
    }, { passive: true });
    v.addEventListener('touchmove', e => {
      if (!ini) return;
      if (e.cancelable) e.preventDefault();
      const t = e.touches;
      if (ini.modo === 'pellizco' && t.length === 2) {
        movio = true;
        const cx = (t[0].clientX + t[1].clientX) / 2, cy = (t[0].clientY + t[1].clientY) / 2;
        const s = Math.max(0.8, Math.min(6, ini.s * dist(t[0], t[1]) / ini.d));
        E.x = cx - (ini.cx - ini.x) * (s / ini.s);
        E.y = cy - (ini.cy - ini.y) * (s / ini.s);
        E.s = s; pinta();
      } else if (t.length === 1 && ini.modo === 'mover') {
        movio = true;
        E.x = ini.x + (t[0].clientX - ini.x0); E.y = ini.y + (t[0].clientY - ini.y0); pinta();
      } else if (t.length === 1 && ini.modo === 'bajar') {
        const dy = t[0].clientY - ini.y0, dxx = t[0].clientX - ini.x0;
        if (!movio && Math.abs(dy) < 8 && Math.abs(dxx) < 8) return;
        movio = true;
        E.y = dy; E.x = dxx * 0.3; pinta();
        v.style.background = `rgba(0,0,0,${Math.max(0.25, 1 - Math.abs(dy) / 420)})`;
      }
    }, { passive: false });
    v.addEventListener('touchend', e => {
      if (!ini) return;
      const modo = ini.modo, eraToque = !movio;
      if (e.touches.length > 0) {   // quedó un dedo: sigue moviendo desde ahí
        const t = e.touches[0];
        ini = { modo: E.s > 1.02 ? 'mover' : 'bajar', x0: t.clientX, y0: t.clientY, x: E.x, y: E.y, t: Date.now() };
        movio = true;
        return;
      }
      const p = e.changedTouches[0];
      ini = null;
      if (modo === 'bajar' && !eraToque) {
        if (Math.abs(E.y) > 110) { cerrar(); return; }
        v.style.background = '';
        suave(() => { E.x = 0; E.y = 0; });
        return;
      }
      if (!eraToque) { suave(limitar); return; }
      // Toque sin mover: doble toque amplía; uno solo esconde o muestra la barra
      const ahora = Date.now();
      if (ahora - ultimoToque < 300) {
        clearTimeout(tToque); ultimoToque = 0;
        suave(() => {
          if (E.s > 1.02) { E.s = 1; E.x = 0; E.y = 0; }
          else { E.s = 2.6; E.x = p.clientX - p.clientX * 2.6; E.y = p.clientY - p.clientY * 2.6; limitar(); }
        });
      } else {
        ultimoToque = ahora;
        tToque = setTimeout(() => v.classList.toggle('limpio'), 310);
      }
    });
    v.addEventListener('click', e => {       // con ratón: un clic fuera de la barra cierra
      if (e.target.closest('.visor-bar')) return;
      if (!('ontouchstart' in window)) cerrar();
    });
    _visor = v;
  }
  _visor._abrir(url);
}

// ══════════ Texto ══════════
/** Vuelve tocables los enlaces de un texto YA escapado. */
function enlazar(seguro) {
  return String(seguro).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}
/** ¿El mensaje es sólo de uno a tres emojis? (se muestran grandes, sin burbuja) */
function soloEmoji(t) {
  try {
    const s = String(t || '').trim();
    if (!s || s.length > 24) return false;
    if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|\s)+$/u.test(s)) return false;
    const n = (s.match(/\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier}|\u200d\p{Extended_Pictographic})*/gu) || []).length;
    return n >= 1 && n <= 3;
  } catch (e) { return false; }
}
