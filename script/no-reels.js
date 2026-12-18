// ==UserScript==
// @name         Instagram sin Reels
// @version      0.7.0
// @description  Quita Reels, abre cualquier reel como publicación (sin feed deslizable) y muestra cuánto tiempo llevas en Instagram.
// @match        https://www.instagram.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==
//
// Este mismo fichero sirve para:
//   · la app Android SinReels (se descarga desde GitHub y se inyecta al inicio de cada página)
//   · la extensión de Chrome (world: MAIN) y como userscript (Violentmonkey/Tampermonkey)
// Tiene que ejecutarse en el contexto de la página y ANTES que los scripts de Instagram.

(() => {
  'use strict';
  if (window.top !== window || window.__nrLoaded) return;
  window.__nrLoaded = true;

  // ───────────────────────── Configuración ─────────────────────────
  const CONFIG = {
    // 'no-reels'    → Explorar se ve, pero las miniaturas de reels quedan en blanco y no clicables
    // 'search-only' → Explorar vacío: solo queda el buscador
    exploreMode: 'no-reels',
    timer: {
      sessionGapMin: 10,  // tras este tiempo fuera, la sesión vuelve a 0
      dailyLimitMin: 60,  // límite suave diario
      remindEveryMin: 5,  // pasado el límite, aviso cada X min de uso
      remindLockSec: 3,   // segundos antes de poder cerrar el aviso
    },
    debug: true, // logs en consola con prefijo [NoReels]
  };

  const log = (...a) =>
    CONFIG.debug && console.log('%c[NoReels]', 'color:#e1306c;font-weight:bold', ...a);

  // ───────────────────────── Reescritura de rutas ─────────────────────────
  // Feed de reels: /reels/  y pestaña de reels de un perfil: /usuario/reels/
  const REELS_FEED_RE = /^\/(?:([\w.]+)\/)?reels\/?$/;
  // Reel concreto: /reel/ID, /reels/ID, /usuario/reel/ID
  const REEL_ID_RE = /^\/(?:[\w.]+\/)?reels?\/(?!audio\/)([\w-]{6,})\/?/; // /reels/audio/… es la página de un audio, no un reel

  function rewritePath(pathname) {
    let m = pathname.match(REELS_FEED_RE);
    if (m) return m[1] ? `/${m[1]}/` : '/';
    m = pathname.match(REEL_ID_RE);
    if (m) return `/p/${m[1]}/`;
    return null;
  }

  function targetFor(url) {
    try {
      const u = new URL(url, location.href);
      if (u.origin !== location.origin) return null;
      return rewritePath(u.pathname);
    } catch {
      return null;
    }
  }

  function go(target, replace) {
    log(replace ? 'replace →' : 'assign →', target);
    replace ? location.replace(target) : location.assign(target);
  }

  // 1) Carga directa de una URL de reel
  {
    const t = rewritePath(location.pathname);
    if (t) {
      go(t, true);
      return;
    }
  }

  // 2) Navegación interna de la SPA
  for (const fn of ['pushState', 'replaceState']) {
    const orig = history[fn];
    history[fn] = function (state, title, url) {
      const t = url != null ? targetFor(url) : null;
      if (t) {
        log(`${fn} interceptado:`, url);
        go(t, fn === 'replaceState');
        return;
      }
      const r = orig.apply(this, arguments);
      updateSection();
      return r;
    };
  }

  // 3) Clicks/taps en enlaces a reels
  window.addEventListener(
    'click',
    (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!a) return;
      const t = targetFor(a.href);
      if (!t) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      log('click en reel:', a.getAttribute('href'));
      go(t, false);
    },
    true
  );

  // 4) Atrás/adelante y red de seguridad
  const check = () => {
    const t = rewritePath(location.pathname);
    if (t) go(t, true);
    else updateSection();
  };
  window.addEventListener('popstate', check);
  setInterval(check, 1500); // red de seguridad; la navegación ya se intercepta arriba

  // 5) Visores de reels: por URL (/reel/…) o SIN cambio de URL (el visor que se abre desde un DM).
  //    Se detecta un vídeo a pantalla completa y se bloquean los deslizamientos verticales.
  const onReels = () => /\/reels?\//.test(location.pathname);
  const inDirect = () => location.pathname.startsWith('/direct');

  function fullscreenVideo() {
    const vw = innerWidth, vh = innerHeight;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width >= vw * 0.85 && r.height >= vh * 0.6 && r.top < vh * 0.4 && r.bottom > vh * 0.6) return v;
    }
    return null;
  }
  // Solo en DMs y rutas de reels: así no afecta al scroll normal del inicio ni de Explorar
  const viewerActive = () => onReels() || (inDirect() && !!fullscreenVideo());
  const isOurUI = (t) => t instanceof Element && !!t.closest('#nr-pill, #nr-modal');

  const swipe = { armed: false, active: false, x: 0, y: 0 };
  const block = (e) => {
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
  };
  function swipeStart(e, x, y) {
    swipe.armed = !isOurUI(e.target) && viewerActive();
    swipe.active = false;
    swipe.x = x;
    swipe.y = y;
  }
  function swipeMove(e, x, y) {
    if (!swipe.armed) return;
    const dx = x - swipe.x, dy = y - swipe.y;
    if (swipe.active || (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx))) {
      if (!swipe.active) log('deslizamiento vertical bloqueado en visor de reels');
      swipe.active = true;
      block(e);
    }
  }
  function swipeEnd(e) {
    if (swipe.armed && swipe.active) block(e);
    swipe.armed = swipe.active = false;
  }
  const pt = (e) => (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
  // Rendimiento: un touchmove/wheel NO pasivo obliga al WebView a esperar al JS antes de cada
  // paso de scroll. Por eso solo se registran mientras estás en DMs o en una ruta de reels;
  // en el inicio y en Explorar el scroll va directo por el compositor.
  const onTouchStart = (e) => swipeStart(e, pt(e).clientX, pt(e).clientY);
  const onTouchMove = (e) => swipeMove(e, pt(e).clientX, pt(e).clientY);
  const onPointerDown = (e) => swipeStart(e, e.clientX, e.clientY);
  const onPointerMove = (e) => e.buttons && swipeMove(e, e.clientX, e.clientY);
  const onWheel = (e) => viewerActive() && block(e);
  const BLOCKERS = [
    ['touchstart', onTouchStart, { capture: true, passive: true }],
    ['touchmove', onTouchMove, { capture: true, passive: false }],
    ['touchend', swipeEnd, { capture: true, passive: false }],
    ['pointerdown', onPointerDown, true],
    ['pointermove', onPointerMove, true],
    ['pointerup', swipeEnd, true],
    ['wheel', onWheel, { capture: true, passive: false }],
  ];
  let blockersOn = false;
  function syncBlockers() {
    const want = onReels() || inDirect();
    if (want === blockersOn) return;
    blockersOn = want;
    for (const [type, fn, opts] of BLOCKERS) {
      want ? window.addEventListener(type, fn, opts) : window.removeEventListener(type, fn, opts);
    }
    log('bloqueo de deslizamiento', want ? 'activo' : 'inactivo');
  }

  // 6) Tirar para actualizar: solo en el inicio y en Explorar, con la página arriba del todo
  //    y sin ningún visor o diálogo abierto (historias, publicaciones, comentarios…).
  const PTR_TRIGGER = 70; // px de recorrido del indicador para recargar
  const ptrAllowed = () =>
    (location.pathname === '/' || location.pathname.startsWith('/explore')) &&
    (document.scrollingElement ? document.scrollingElement.scrollTop : scrollY) <= 0 &&
    !document.querySelector('[role="dialog"]');
  let ptr = null, ptrEl = null;

  function ptrIndicator() {
    if (ptrEl && ptrEl.isConnected) return ptrEl;
    ptrEl = el('div', { id: 'nr-ptr' });
    document.documentElement.appendChild(ptrEl);
    return ptrEl;
  }
  function ptrReset() {
    if (ptrEl) { ptrEl.style.transition = 'transform .2s, opacity .2s'; ptrEl.style.opacity = '0'; ptrEl.style.transform = 'translate(-50%, -60px)'; }
    ptr = null;
  }
  window.addEventListener('touchstart', (e) => {
    ptr = null;
    if (e.touches.length !== 1 || isOurUI(e.target) || !ptrAllowed()) return;
    ptr = { x0: e.touches[0].clientX, y0: e.touches[0].clientY, pulling: false, ready: false };
  }, { capture: true, passive: true });
  window.addEventListener('touchmove', (e) => {
    if (!ptr) return;
    const dx = e.touches[0].clientX - ptr.x0, dy = e.touches[0].clientY - ptr.y0;
    if (!ptr.pulling) {
      if (dy > 12 && dy > Math.abs(dx) * 1.5 && ptrAllowed()) ptr.pulling = true;
      else if (dy < -4 || Math.abs(dx) > 16) { ptr = null; return; }
      else return;
    }
    const d = Math.min(dy * 0.5, 110);
    ptr.ready = d >= PTR_TRIGGER;
    const ind = ptrIndicator();
    ind.style.transition = 'none';
    ind.style.opacity = String(Math.min(1, d / PTR_TRIGGER));
    ind.style.transform = `translate(-50%, ${d - 40}px) rotate(${d * 4}deg)`;
    ind.classList.toggle('nr-ready', ptr.ready);
  }, { capture: true, passive: true });
  window.addEventListener('touchend', () => {
    if (!ptr || !ptr.pulling) { ptr = null; return; }
    if (ptr.ready) {
      ptrIndicator().classList.add('nr-spin');
      log('tirar para actualizar → recarga');
      location.reload();
      ptr = null;
    } else ptrReset();
  }, { capture: true, passive: true });
  window.addEventListener('touchcancel', ptrReset, { capture: true, passive: true });

  // 7) Doble toque = me gusta (fotos, vídeos y reels abiertos como publicación).
  //    Busca el botón de like de la publicación más cercana y lo pulsa; nunca quita un like.
  const LIKE_LABELS = ['Me gusta', 'Like'];
  const UNLIKE_LABELS = ['Ya no me gusta', 'Unlike'];
  const sel = (labels) => labels.map((l) => `svg[aria-label="${l}"]`).join(',');

  // El icono de like de la publicación es el más grande (los de los comentarios son pequeños)
  function biggestIcon(root, labels) {
    let best = null, bestW = 0;
    for (const svg of root.querySelectorAll(sel(labels))) {
      const w = svg.getBoundingClientRect().width;
      if (w > bestW) { best = svg; bestW = w; }
    }
    return bestW >= 18 ? best : null;
  }
  function findLikeTarget(start) {
    let n = start instanceof Element ? start : null;
    for (let d = 0; n && d < 25; d++, n = n.parentElement) {
      if (n.querySelector(sel(UNLIKE_LABELS)) && biggestIcon(n, UNLIKE_LABELS)) return { liked: true };
      const like = biggestIcon(n, LIKE_LABELS);
      if (like) return { liked: false, button: like.closest('[role="button"], button') || like.parentElement };
      if (n.tagName === 'ARTICLE' || n.getAttribute('role') === 'dialog') break; // no salir de la publicación
    }
    return null;
  }
  function heartBurst(x, y) {
    const h = el('div', { className: 'nr-heart', textContent: '❤' });
    h.style.left = `${x}px`;
    h.style.top = `${y}px`;
    document.documentElement.appendChild(h);
    setTimeout(() => h.remove(), 800);
  }
  // Para evitar likes sin querer, cada toque tiene que ser un toque "limpio": corto, sin mover
  // el dedo, sin scroll entre medias, y los dos sobre la misma foto o vídeo.
  const DT = { maxGap: 260, maxDist: 28, maxTapMs: 220, maxMove: 10 };
  let tapStart = null;
  let lastTap = { t: 0, x: 0, y: 0, media: null, scroll: 0 };
  const scrollPos = () => (document.scrollingElement ? document.scrollingElement.scrollTop : scrollY);
  const mediaOf = (t) => {
    if (!(t instanceof Element)) return null;
    if (t.matches('img, video')) return t;
    // Instagram suele poner una capa transparente encima del medio: buscamos el img/video debajo
    const box = t.closest('article, [role="dialog"]') || document;
    const r = t.getBoundingClientRect();
    for (const m of box.querySelectorAll('img, video')) {
      const q = m.getBoundingClientRect();
      if (q.width > 120 && q.height > 120 && r.left >= q.left - 2 && r.right <= q.right + 2 && r.top >= q.top - 2 && r.bottom <= q.bottom + 2) return m;
    }
    return null;
  };
  window.addEventListener('touchstart', (e) => {
    tapStart = e.touches.length === 1 ? { t: Date.now(), x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { capture: true, passive: true });
  window.addEventListener('touchend', (e) => {
    if (e.touches.length || e.changedTouches.length !== 1 || !tapStart) return;
    const tch = e.changedTouches[0];
    const clean = Date.now() - tapStart.t <= DT.maxTapMs && Math.hypot(tch.clientX - tapStart.x, tch.clientY - tapStart.y) <= DT.maxMove;
    tapStart = null;
    const target = e.target instanceof Element ? e.target : null;
    if (!clean || !target || isOurUI(target)) { lastTap.t = 0; return; }
    // Nunca sobre botones, enlaces o campos de texto
    if (target.closest('a, button, [role="button"], input, textarea, [contenteditable="true"]')) { lastTap.t = 0; return; }
    const media = mediaOf(target);
    if (!media) { lastTap.t = 0; return; }
    const now = Date.now();
    const isDouble = now - lastTap.t <= DT.maxGap &&
      Math.hypot(tch.clientX - lastTap.x, tch.clientY - lastTap.y) <= DT.maxDist &&
      lastTap.media === media && Math.abs(scrollPos() - lastTap.scroll) < 4;
    lastTap = isDouble ? { t: 0, x: 0, y: 0, media: null, scroll: 0 }
                       : { t: now, x: tch.clientX, y: tch.clientY, media, scroll: scrollPos() };
    if (!isDouble) return;
    const r = findLikeTarget(target);
    if (!r) return;
    heartBurst(tch.clientX, tch.clientY);
    if (r.liked) { log('doble toque: ya tenía like'); return; }
    log('doble toque → me gusta');
    r.button.click();
  }, { capture: true, passive: true });

  // 8) DMs: doble toque sobre un reel o publicación compartida = reaccionar ❤ al mensaje,
  //    como en la app. El primer toque abriría el visor, así que la apertura se retrasa un
  //    instante: si llega un segundo toque se cancela y se reacciona; si no, se abre normal.
  const DM_DOUBLE_MS = 280;
  let dmPending = null;
  const REACT_BTN = '[role="button"][aria-label^="Reacciona al mensaje"], [role="button"][aria-label^="React to message"], [role="button"][aria-label^="Reaccionar"]';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // La web reacciona así: al pasar por encima del mensaje sale "Reacciona al mensaje",
  // que abre una barra con ❤️ 😂 😮 😢 😡 👍. Lo hacemos igual, de forma automática.
  async function reactHeart(btn) {
    const group = btn.closest('[role="group"]') || btn.closest('[role="article"]');
    const findBtn = () => group.querySelector(REACT_BTN);
    let rb = findBtn();
    for (let i = 0; !rb && i < 6; i++) {
      for (const t of ['pointerover', 'mouseover', 'pointerenter', 'mouseenter']) {
        group.dispatchEvent(new MouseEvent(t, { bubbles: t.endsWith('over'), relatedTarget: document.body, view: window }));
      }
      await sleep(80);
      rb = findBtn();
    }
    if (!rb) { toast('No he podido reaccionar a este mensaje'); log('DM: sin botón de reaccionar'); return; }
    rb.click();
    for (let i = 0; i < 15; i++) {
      await sleep(80);
      const heart = [...document.querySelectorAll('[role="dialog"] [role="button"]')].find((b) => (b.textContent || '').trim() === '❤️' || (b.textContent || '').trim() === '❤');
      if (heart) { heart.click(); log('DM: reacción ❤ enviada'); return; }
    }
    toast('No he encontrado el ❤ para reaccionar');
  }
  window.addEventListener('click', (e) => {
    if (!e.isTrusted || !location.pathname.startsWith('/direct/t/')) return;
    const btn = e.target instanceof Element ? e.target.closest('[role="article"] [role="button"]') : null;
    if (!btn || !btn.querySelector('img, video')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (dmPending && dmPending.btn === btn) {
      clearTimeout(dmPending.timer);
      dmPending = null;
      heartBurst(e.clientX, e.clientY);
      reactHeart(btn);
      return;
    }
    if (dmPending) clearTimeout(dmPending.timer);
    dmPending = {
      btn,
      timer: setTimeout(() => {
        dmPending = null;
        // Toque simple: abrir como siempre (este click sintético no lo interceptamos)
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      }, DM_DOUBLE_MS),
    };
  }, true);

  // 9) GIFs favoritos en el selector de GIPHY de los DMs.
  //    Mantén pulsado un GIF → ★ guardado (o quitado). Toca un favorito → se envía.
  //    Se guarda la búsqueda con la que lo encontraste y la huella del vídeo; al tocarlo se repite
  //    la búsqueda y se pulsa ese mismo GIF en el selector de Instagram.
  const FAV_KEY = 'nr_gif_favs_v1';
  const GIF_TILE_LABELED = '[aria-label="Send Animated Image"], [aria-label="Enviar imagen animada"], [aria-label*="GIF" i], [aria-label*="animad" i]';
  let favs = [];
  setTimeout(() => { favs = readJSON(FAV_KEY) || []; }, 0); // readJSON se define más abajo
  const saveFavs = () => writeJSON(FAV_KEY, favs);
  const gifInput = () => document.querySelector('input[placeholder*="GIPHY" i], input[placeholder*="GIF" i], input[aria-label*="GIPHY" i], input[aria-label*="GIF" i]');
  // Caja del selector: el ancestro más grande del buscador que sigue siendo estrecho
  function pickerBox(input) {
    let box = input;
    while (box.parentElement && box.parentElement.getBoundingClientRect().width <= Math.max(460, input.getBoundingClientRect().width + 40) && box.parentElement !== document.body) box = box.parentElement;
    return box;
  }
  // Un "tile" es cualquier botón del selector que contenga un vídeo o una imagen
  function tileFrom(target) {
    if (!(target instanceof Element)) return null;
    const labeled = target.closest(GIF_TILE_LABELED);
    if (labeled && labeled.querySelector('video, img')) return labeled;
    const input = gifInput();
    if (!input) return null;
    const box = pickerBox(input);
    const cand = target.closest('[role="button"], button, [tabindex="0"]');
    if (cand && box.contains(cand) && cand.querySelector('video, img') && !cand.closest('#nr-favs')) return cand;
    if (target.matches('video, img') && box.contains(target) && !target.closest('#nr-favs')) return target.parentElement;
    return null;
  }
  const allTiles = () => {
    const input = gifInput();
    if (!input) return [];
    const box = pickerBox(input);
    const set = new Set();
    for (const m of box.querySelectorAll('video, img')) { if (!m.closest('#nr-favs')) { const t = tileFrom(m); if (t) set.add(t); } }
    return [...set];
  };
  const tileKey = (tile) => {
    const v = tile.querySelector('video, img') || (tile.matches('video, img') ? tile : null);
    const src = v ? (v.currentSrc || v.src || '') : '';
    if (!src) return null;
    const m = src.match(/\/(\d+_\d+_\d+)_n\.(?:mp4|gif|webp)/);
    if (m) return m[1];
    // Otros formatos (p. ej. GIPHY directo): la ruta sin parámetros
    try { const u = new URL(src); return u.pathname.split('/').filter(Boolean).slice(-2).join('/'); } catch { return null; }
  };
  const tileSrc = (tile) => { const v = tile.querySelector('video, img'); return v ? (v.currentSrc || v.src) : ''; };

  function toast(msg) {
    const t = el('div', { className: 'nr-toast', textContent: msg });
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 2200);
  }
  function setReactInput(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Mantener pulsado un GIF
  let favPress = null, suppressTileClick = null;
  window.addEventListener('touchstart', (e) => {
    const tile = tileFrom(e.target);
    if (!tile || e.touches.length !== 1) return;
    const x = e.touches[0].clientX, y = e.touches[0].clientY;
    favPress = { tile, x, y, timer: setTimeout(() => {
      favPress = null;
      suppressTileClick = tile;
      const key = tileKey(tile);
      if (!key) return toast('No puedo guardar este GIF');
      const i = favs.findIndex((f) => f.key === key);
      if (i >= 0) { favs.splice(i, 1); toast('Quitado de favoritos'); }
      else {
        const input = gifInput();
        favs.unshift({ key, term: input ? input.value.trim() : '', src: tileSrc(tile) });
        favs = favs.slice(0, 40);
        toast('★ Guardado en favoritos');
      }
      try { navigator.vibrate && navigator.vibrate(30); } catch {}
      saveFavs();
      renderFavs(true);
    }, 550) };
  }, { capture: true, passive: true });
  window.addEventListener('touchmove', (e) => {
    if (favPress && Math.hypot(e.touches[0].clientX - favPress.x, e.touches[0].clientY - favPress.y) > 10) { clearTimeout(favPress.timer); favPress = null; }
  }, { capture: true, passive: true });
  window.addEventListener('touchend', () => { if (favPress) { clearTimeout(favPress.timer); favPress = null; } }, { capture: true, passive: true });
  window.addEventListener('contextmenu', (e) => {
    if (tileFrom(e.target)) e.preventDefault();
  }, true);
  window.addEventListener('click', (e) => {
    if (!suppressTileClick) return;
    const tile = tileFrom(e.target);
    if (tile === suppressTileClick || (tile && suppressTileClick.contains(e.target))) { e.preventDefault(); e.stopImmediatePropagation(); }
    suppressTileClick = null;
  }, true);

  // Enviar un favorito
  async function sendFav(f) {
    const input = gifInput();
    if (!input) return;
    if (input.value.trim() !== f.term) setReactInput(input, f.term);
    const t0 = Date.now();
    while (Date.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 250));
      const tile = allTiles().find((t) => tileKey(t) === f.key);
      if (tile) {
        if (tile.scrollIntoView) tile.scrollIntoView({ block: 'nearest' });
        log('GIF favorito → enviar', f.key);
        tile.click();
        return;
      }
    }
    toast(f.term ? 'No lo encuentro: búscalo y vuelve a guardarlo' : 'Ya no sale en tendencias: búscalo y guárdalo con una búsqueda');
  }

  // Tira de favoritos encima de los resultados
  let favBar = null;
  function renderFavs(force) {
    const input = gifInput();
    if (!input) { favBar = null; return; }
    if (favBar && favBar.isConnected && !force) return;
    if (favBar) favBar.remove();
    favBar = el('div', { id: 'nr-favs' });
    if (!favs.length) {
      favBar.append(el('span', { className: 'nr-favs-hint', textContent: '★ Mantén pulsado un GIF para guardarlo en favoritos' }));
    } else {
      favBar.append(el('span', { className: 'nr-favs-star', textContent: '★' }));
      for (const f of favs) {
        const chip = el('button', { className: 'nr-fav', title: f.term || 'tendencias' });
        const v = el('video', { src: f.src, muted: true, autoplay: true, loop: true, playsInline: true });
        v.muted = true;
        v.addEventListener('error', () => { v.remove(); chip.textContent = f.term || '★'; });
        chip.append(v);
        chip.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); sendFav(f); });
        favBar.append(chip);
      }
    }
    // Justo debajo de la fila del buscador
    let row = input;
    while (row.parentElement && row.parentElement.getBoundingClientRect().width < 460 && !row.parentElement.querySelector('video, img')) row = row.parentElement;
    row.insertAdjacentElement('afterend', favBar);
  }
  setInterval(() => { if (location.pathname.startsWith('/direct')) renderFavs(false); }, 700);

  // 10) Comentarios con GIF: la web pide giphy_media_info pero muestra "disponible en la aplicación".
  //     Si el enlace está en los datos del comentario, lo pintamos. (Las FOTOS de comentarios no
  //     llegan a la web: para esas no hay nada que hacer.)
  const APP_ONLY_RE = /disponible en la aplicaci[oó]n|available (?:in|on) the app|usa la aplicaci[oó]n/i;
  function giphyUrlFromFiber(node) {
    const fk = Object.keys(node).find((k) => k.startsWith('__reactFiber'));
    let f = fk && node[fk];
    const seen = new Set();
    let found = null;
    const dig = (o, depth) => {
      if (found || !o || typeof o !== 'object' || depth > 6 || seen.has(o) || o instanceof Node) return;
      seen.add(o);
      for (const k of Object.keys(o)) {
        if (k === 'return' || k === 'child' || k === 'sibling' || k === 'alternate' || k === 'stateNode' || k === '_owner') continue;
        let v; try { v = o[k]; } catch { continue; }
        if (typeof v === 'string' && /^https?:\/\/[^ ]*(giphy|fbsbx|fbcdn|cdninstagram)[^ ]*\.(gif|webp|mp4)/i.test(v) && !/t51\.2885-19/.test(v)) { found = v; return; }
        if (v && typeof v === 'object') dig(v, depth + 1);
        if (found) return;
      }
    };
    for (let d = 0; f && d < 12 && !found; d++, f = f.return) {
      const snap = [];
      let st = f.memoizedState;
      for (let i = 0; st && i < 20; i++, st = st.next) snap.push(st.memoizedState);
      const data = snap.map((x) => x && x.snapshot && x.snapshot.data).find((x) => x && 'giphy_media_info' in x);
      if (data) { if (data.giphy_media_info) dig(data.giphy_media_info, 0); break; }
    }
    return found;
  }
  setInterval(() => {
    if (!/^\/(p|reel|tv)\//.test(location.pathname) && !document.querySelector('[role="dialog"]')) return;
    for (const s of document.querySelectorAll('span, div')) {
      if (s.children.length || s.dataset.nrGif || !APP_ONLY_RE.test(s.textContent || '') || s.textContent.length > 80) continue;
      s.dataset.nrGif = '1';
      const url = giphyUrlFromFiber(s);
      if (!url) { log('comentario sin GIF recuperable'); continue; }
      const media = /\.mp4/i.test(url)
        ? el('video', { src: url, autoplay: true, loop: true, muted: true, playsInline: true, className: 'nr-cgif' })
        : el('img', { src: url, className: 'nr-cgif', alt: 'GIF' });
      if (media.tagName === 'VIDEO') media.muted = true;
      s.replaceWith(media);
      log('GIF de comentario recuperado');
    }
  }, 1200);

  const SCROLL_KEYS = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', ' ', 'j', 'k']);
  window.addEventListener('keydown', (e) => viewerActive() && SCROLL_KEYS.has(e.key) && block(e), true);


  // ───────────────────────── Contador de tiempo ─────────────────────────
  const T = CONFIG.timer;
  const STORE_KEY = 'nr_timer_v1';
  const POS_KEY = 'nr_pill_pos_v1';

  const readJSON = (k) => {
    try { return JSON.parse(localStorage.getItem(k)) || null; } catch { return null; }
  };
  const writeJSON = (k, v) => {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
  };
  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  function fmtClock(ms) {
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`;
  }
  function fmtDur(ms) {
    const m = Math.floor(ms / 60000);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
  }

  let st = Object.assign({ day: '', dayMs: 0, sessMs: 0, last: 0, lastRemind: 0 }, readJSON(STORE_KEY));
  let hostPaused = false;
  let prevTick = Date.now();
  let lastSave = 0;

  // La app Android llama a estas funciones en onPause/onResume
  window.__nrPause = () => { hostPaused = true; writeJSON(STORE_KEY, st); };
  window.__nrResume = () => { hostPaused = false; prevTick = Date.now(); };
  window.__nrStats = () => ({ ...st });

  function tick() {
    const now = Date.now();
    const dt = now - prevTick;
    prevTick = now;
    if (hostPaused || document.visibilityState !== 'visible') return;

    if (st.day !== dayKey()) { st.day = dayKey(); st.dayMs = 0; st.lastRemind = 0; }
    if (!st.last || now - st.last > T.sessionGapMin * 60e3) st.sessMs = 0;
    // Si el JS estuvo congelado (app en segundo plano), el salto no cuenta
    if (dt > 0 && dt < 5000) { st.dayMs += dt; st.sessMs += dt; }
    st.last = now;

    if (now - lastSave > 5000) { writeJSON(STORE_KEY, st); lastSave = now; }
    render();
    maybeRemind();
  }
  document.addEventListener('visibilitychange', () => {
    prevTick = Date.now();
    if (document.visibilityState !== 'visible') writeJSON(STORE_KEY, st);
  });
  setInterval(tick, 1000);

  // Pastilla flotante y arrastrable
  const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
  let pill = null;

  function place(node, x, y) {
    const w = node.offsetWidth, h = node.offsetHeight;
    x = Math.max(4, Math.min(innerWidth - w - 4, x));
    y = Math.max(4, Math.min(innerHeight - h - 4, y));
    Object.assign(node.style, { left: `${x}px`, top: `${y}px`, transform: 'none' });
  }

  function enableDrag(node) {
    let sx = 0, sy = 0, ox = 0, oy = 0, moved = false, id = null, hold = null;
    node.addEventListener('pointerdown', (e) => {
      id = e.pointerId;
      node.setPointerCapture(id);
      const r = node.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top; moved = false;
      // Mantener pulsado 0,8 s sin mover → diagnóstico
      hold = setTimeout(() => { hold = null; if (!moved) showDiagnostics(); }, 800);
    });
    node.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      clearTimeout(hold);
      place(node, ox + dx, oy + dy);
    });
    const end = (e) => {
      if (e.pointerId !== id) return;
      clearTimeout(hold);
      id = null;
      if (moved) {
        const r = node.getBoundingClientRect();
        writeJSON(POS_KEY, { x: r.left, y: r.top });
      }
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  }

  function ensurePill() {
    if (pill && pill.isConnected) return pill;
    if (!document.documentElement) return null;
    pill = el('div', { id: 'nr-pill', title: 'Arrástrame si molesto' });
    document.documentElement.appendChild(pill);
    enableDrag(pill);
    const pos = readJSON(POS_KEY);
    if (pos) requestAnimationFrame(() => place(pill, pos.x, pos.y));
    return pill;
  }
  window.addEventListener('resize', () => {
    const pos = readJSON(POS_KEY);
    if (pill && pos) place(pill, pos.x, pos.y);
  });

  function render() {
    const p = ensurePill();
    if (!p) return;
    p.textContent = `⏱ ${fmtClock(st.sessMs)} · hoy ${fmtDur(st.dayMs)}`;
    p.classList.toggle('nr-over', st.dayMs >= T.dailyLimitMin * 60e3);
  }

  // Aviso al superar el límite
  let modalOpen = false;

  function maybeRemind() {
    if (modalOpen) return;
    if (st.dayMs < T.dailyLimitMin * 60e3) return;
    if (st.lastRemind && st.dayMs - st.lastRemind < T.remindEveryMin * 60e3) return;
    st.lastRemind = st.dayMs;
    writeJSON(STORE_KEY, st);
    showReminder();
  }

  function showReminder() {
    modalOpen = true;
    const overlay = el('div', { id: 'nr-modal' });
    const card = el('div', { className: 'nr-card' });
    const btn = el('button', { className: 'nr-btn', disabled: true });
    card.append(
      el('div', { className: 'nr-emoji', textContent: '⏰' }),
      el('div', { className: 'nr-title', textContent: 'Has superado tu límite diario' }),
      el('p', {
        textContent: `Llevas ${fmtDur(st.dayMs)} en Instagram hoy (límite: ${fmtDur(T.dailyLimitMin * 60e3)}).`,
      }),
      el('p', { className: 'nr-sub', textContent: `Sesión actual: ${fmtClock(st.sessMs)}` }),
      btn
    );
    overlay.append(card);
    document.documentElement.appendChild(overlay);

    let left = T.remindLockSec;
    const update = () => {
      btn.textContent = left > 0 ? `Entendido (${left})` : 'Entendido';
      btn.disabled = left > 0;
    };
    update();
    const iv = setInterval(() => { left--; update(); if (left <= 0) clearInterval(iv); }, 1000);
    btn.addEventListener('click', () => { overlay.remove(); modalOpen = false; });
    try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch {}
    log('aviso de límite mostrado', fmtDur(st.dayMs));
  }

  // ───────────────────────── Diagnóstico (mantener pulsada la pastilla) ─────────────────────────
  // Resume la estructura alrededor de los vídeos sin incluir textos de mensajes.
  function describe(n) {
    const cs = getComputedStyle(n);
    const attrs = [...n.attributes]
      .map((a) => a.name)
      .filter((x) => x === 'role' || x.startsWith('aria-') || x.startsWith('data-'))
      .map((x) => (x === 'role' || x === 'aria-hidden' ? `${x}=${n.getAttribute(x)}` : x));
    const r = n.getBoundingClientRect();
    const scroll = n.scrollHeight > n.clientHeight + 5 ? ` scroll(${n.scrollHeight}/${n.clientHeight})` : '';
    const snap = cs.scrollSnapType !== 'none' ? ` snap=${cs.scrollSnapType}` : '';
    return `${n.tagName.toLowerCase()} [${attrs.join(',')}] ${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.top)} ov=${cs.overflowY}${scroll}${snap}`;
  }
  function diagnostics() {
    const out = [
      `url: ${location.pathname}${location.search}`,
      `viewport: ${innerWidth}x${innerHeight} · visor activo: ${viewerActive()}`,
    ];
    const vids = [...document.querySelectorAll('video')];
    out.push(`videos: ${vids.length}`);
    vids.slice(0, 4).forEach((v, i) => {
      out.push(`— video ${i}`);
      let n = v;
      for (let d = 0; d < 14 && n && n !== document.documentElement; d++, n = n.parentElement) out.push(`  ${d}: ${describe(n)}`);
    });
    const inputs = [...document.querySelectorAll('input, textarea')].map((i) => `${i.tagName.toLowerCase()} ph="${i.placeholder || ''}" aria="${i.getAttribute('aria-label') || ''}"`);
    out.push(`campos: ${inputs.length}`); inputs.slice(0, 6).forEach((x) => out.push(`  ${x}`));
    const gi = gifInput();
    out.push(`buscador de GIFs detectado: ${!!gi} · tiles: ${allTiles().length} · favoritos: ${favs.length}`);
    if (gi) {
      const box = pickerBox(gi);
      const r = box.getBoundingClientRect();
      out.push(`  caja ${Math.round(r.width)}x${Math.round(r.height)} · medios dentro: ${box.querySelectorAll('video, img').length}`);
      const m = box.querySelector('video, img');
      if (m) { let n = m; for (let d = 0; d < 5 && n; d++, n = n.parentElement) out.push(`  ${d}: ${describe(n)}`); out.push(`  clave: ${tileKey(m.parentElement)}`); }
    }
    const links = [...document.querySelectorAll('a[href*="/reel"], a[href*="/p/"]')].slice(0, 10);
    out.push(`enlaces reel/post: ${links.length}`);
    links.forEach((a) => {
      const r = a.getBoundingClientRect();
      out.push(`  ${new URL(a.href, location.href).pathname} ${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.top)}`);
    });
    return out.join('\n');
  }
  function showDiagnostics() {
    if (document.getElementById('nr-modal')) return;
    const overlay = el('div', { id: 'nr-modal' });
    const card = el('div', { className: 'nr-card' });
    const ta = el('textarea', { readOnly: true, value: diagnostics(), className: 'nr-diag' });
    const copy = el('button', { className: 'nr-btn', textContent: 'Copiar' });
    const close = el('button', { className: 'nr-btn nr-btn2', textContent: 'Cerrar' });
    copy.addEventListener('click', () => {
      ta.select();
      try { document.execCommand('copy'); copy.textContent = 'Copiado ✓'; } catch { copy.textContent = 'Selecciona y copia'; }
    });
    close.addEventListener('click', () => overlay.remove());
    card.append(el('div', { className: 'nr-title', textContent: 'Diagnóstico' }), ta, copy, close);
    overlay.append(card);
    document.documentElement.appendChild(overlay);
  }

  // ───────────────────────── Estilos ─────────────────────────
  function updateSection() {
    const p = location.pathname;
    const section = p.startsWith('/explore') ? 'explore' : p.startsWith('/direct') ? 'direct' : 'other';
    const root = document.documentElement;
    if (root && root.dataset.nrSection !== section) root.dataset.nrSection = section;
    syncBlockers();
  }

  const CSS = `
    /* Pestaña Reels (barra lateral/inferior) y pestaña Reels de los perfiles */
    /* (el nombre del autor en los visores también enlaza a /usuario/reels/: ese no se toca) */
    a[href="/reels/"],
    a[role="tab"][href$="/reels/"] { display: none !important; }

    /* Explorar, modo 'no-reels' */
    html[data-nr-section="explore"] a[href*="/reel/"],
    html[data-nr-section="explore"] a[href*="/reels/"] {
      visibility: hidden !important;
      pointer-events: none !important;
    }

    /* Explorar, modo 'search-only' */
    html[data-nr-explore="search-only"][data-nr-section="explore"] main {
      visibility: hidden !important;
    }

    /* Contador */
    #nr-pill {
      position: fixed; z-index: 2147483646;
      top: calc(env(safe-area-inset-top, 0px) + 6px); left: 50%; transform: translateX(-50%);
      background: #FFE600; color: #111;
      font: 700 12px/1 system-ui, -apple-system, Roboto, sans-serif;
      font-variant-numeric: tabular-nums; white-space: nowrap;
      padding: 6px 10px; border-radius: 999px;
      box-shadow: 0 2px 8px rgba(0,0,0,.35);
      opacity: .93; user-select: none; -webkit-user-select: none; touch-action: none;
      cursor: grab;
    }
    #nr-pill.nr-over { background: #FF2D55; color: #fff; animation: nr-pulse 2s ease-in-out infinite; }
    @keyframes nr-pulse { 50% { box-shadow: 0 0 0 6px rgba(255,45,85,.3); } }

    /* Aviso */
    #nr-modal {
      position: fixed; inset: 0; z-index: 2147483647;
      background: rgba(0,0,0,.78);
      display: flex; align-items: center; justify-content: center; padding: 24px;
      font-family: system-ui, -apple-system, Roboto, sans-serif;
    }
    #nr-modal .nr-card {
      background: #18181b; color: #fafafa; border: 2px solid #FF2D55;
      border-radius: 18px; padding: 24px 20px; max-width: 340px; width: 100%; text-align: center;
    }
    #nr-modal .nr-emoji { font-size: 40px; margin-bottom: 8px; }
    #nr-modal .nr-title { font-size: 19px; font-weight: 800; margin-bottom: 10px; }
    #nr-modal p { margin: 6px 0; font-size: 15px; line-height: 1.4; }
    #nr-modal .nr-sub { color: #a1a1aa; font-size: 13px; }
    #nr-modal .nr-btn {
      margin-top: 16px; width: 100%; padding: 12px; border: 0; border-radius: 12px;
      background: #FF2D55; color: #fff; font-size: 16px; font-weight: 700;
    }
    #nr-modal .nr-btn:disabled { opacity: .45; }
    #nr-modal .nr-btn2 { background: #3f3f46; margin-top: 8px; }

    /* Corazón del doble toque */
    .nr-heart {
      position: fixed; z-index: 2147483645; pointer-events: none;
      font-size: 90px; line-height: 1; color: #fff;
      text-shadow: 0 4px 18px rgba(0,0,0,.45);
      transform: translate(-50%, -50%) scale(.3); opacity: 0;
      animation: nr-heart .8s ease-out forwards;
    }
    @keyframes nr-heart {
      15% { transform: translate(-50%, -50%) scale(1.15); opacity: .95; }
      30% { transform: translate(-50%, -50%) scale(.95); }
      70% { transform: translate(-50%, -50%) scale(1); opacity: .95; }
      100% { transform: translate(-50%, -70%) scale(1); opacity: 0; }
    }

    .nr-cgif { display: block; max-width: 160px; max-height: 160px; border-radius: 8px; margin-top: 4px; }

    /* GIFs favoritos */
    #nr-favs {
      display: flex; gap: 6px; align-items: center; overflow-x: auto; padding: 6px 8px;
      scrollbar-width: none; min-height: 52px; box-sizing: border-box;
    }
    #nr-favs::-webkit-scrollbar { display: none; }
    #nr-favs .nr-favs-star { color: #FFB800; font-size: 18px; flex: none; }
    #nr-favs .nr-favs-hint { color: #8e8e8e; font: 12px system-ui, sans-serif; }
    #nr-favs .nr-fav {
      flex: none; width: 56px; height: 44px; padding: 0; border: 0; border-radius: 6px; overflow: hidden;
      background: #262626; color: #fff; font: 10px system-ui, sans-serif; cursor: pointer;
    }
    #nr-favs .nr-fav video { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
    .nr-toast {
      position: fixed; z-index: 2147483647; left: 50%; bottom: 90px; transform: translateX(-50%);
      background: #18181b; color: #fff; padding: 8px 14px; border-radius: 999px;
      font: 600 13px system-ui, sans-serif; box-shadow: 0 2px 10px rgba(0,0,0,.4); pointer-events: none;
    }

    /* Indicador de tirar para actualizar */
    #nr-ptr {
      position: fixed; z-index: 2147483645; top: 0; left: 50%;
      width: 34px; height: 34px; box-sizing: border-box; border-radius: 50%;
      background: #18181b; border: 3px solid #3f3f46; border-top-color: #FF2D55;
      box-shadow: 0 2px 8px rgba(0,0,0,.4);
      transform: translate(-50%, -60px); opacity: 0; pointer-events: none;
    }
    #nr-ptr.nr-ready { border-color: #FF2D55; border-top-color: #FFE600; }
    #nr-ptr.nr-spin { animation: nr-spin .7s linear infinite; }
    @keyframes nr-spin { from { rotate: 0deg; } to { rotate: 360deg; } }
    #nr-modal .nr-diag {
      width: 100%; height: 45vh; margin-top: 8px; box-sizing: border-box;
      background: #09090b; color: #d4d4d8; border: 1px solid #3f3f46; border-radius: 8px;
      font: 11px/1.35 ui-monospace, monospace; white-space: pre; padding: 8px;
    }
  `;

  function injectStyles() {
    const root = document.documentElement;
    if (!root) return requestAnimationFrame(injectStyles);
    root.dataset.nrExplore = CONFIG.exploreMode;
    updateSection();
    const style = el('style', { id: 'no-reels-style', textContent: CSS });
    (document.head || root).appendChild(style);
  }
  injectStyles();

  log('activo · Explorar:', CONFIG.exploreMode, '· límite:', T.dailyLimitMin, 'min');
})();
