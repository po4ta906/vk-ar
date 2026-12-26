/* VK Веб-переглядач — сторінка перегляду пакета .vkv.
 * 3D (наш WebGL-переглядач), дерево модулів і деталей, рознесення, специфікація, карти присадки,
 * ординатні розміри й лінійка. Працює і з GitHub Pages, і з одного HTML-файлу без інтернету.
 * Автор: Валерій Кузнєцов
 */
(function () {
  'use strict';
  const APP_VERSION = '0.4.0';
  // Ключ Google API (проєкт vk-plugins): лише Google Drive API і лише з сайту po4ta906.github.io — для завантаження
  // опублікованих пакетів із Диска (файли відкриті для перегляду за посиланням).
  const GOOGLE_KEY = 'AIzaSyDRXbbDKHIPadsZ2rqUVOp05Rl94UmXTXQ';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (v, d) => { const x = Math.round(+v * Math.pow(10, d || 0)) / Math.pow(10, d || 0); return String(x).replace('.', ','); };
  const mm = (v) => fmt(v, Math.abs(v - Math.round(v)) > 0.05 ? 1 : 0);
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm3 = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  const S = {
    man: null, model: null, parts: [], pidIdx: {}, sel: new Set(), hidden: new Set(), viewer: null,
    view: 'iso', tool: null, mp: null, meas: [], hover: null, dims: false, holes3d: false, tab: 'tree',
    exK: 0, exMode: 'parts', exOnly: null, mapPid: null, hlHole: null
  };

  const toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('show'), 1800); };
  const hint = (t) => { const e = $('hint'); e.textContent = t || ''; e.classList.toggle('show', !!t); };

  // ---------------------------------------------------------------- zip
  async function inflate(u8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Цей браузер застарий для розпакування (потрібен Chrome 80+, Safari 16.4+, Firefox 113+).');
    const st = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(st).arrayBuffer());
  }
  async function unzip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let e = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('Це не пакет .vkv (не zip).');
    const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
    const out = {}, td = new TextDecoder();
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Пакет пошкоджено.');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = td.decode(u8.subarray(p + 46, p + 46 + nl));
      const ln = dv.getUint16(off + 26, true), lx = dv.getUint16(off + 28, true);
      const data = u8.subarray(off + 30 + ln + lx, off + 30 + ln + lx + csize);
      out[name] = method === 8 ? inflate(data) : Promise.resolve(data.slice());
      p += 46 + nl + xl + cl;
    }
    for (const k of Object.keys(out)) out[k] = await out[k];
    return out;
  }

  // ---------------------------------------------------------------- завантаження
  function progress(f) { const p = $('prog'); p.style.display = f == null ? 'none' : 'block'; if (f != null) p.firstChild.style.width = Math.round(f * 100) + '%'; }
  function startMsg(t, p, err) { $('start').classList.remove('hide'); $('stT').textContent = t; $('stP').textContent = p || ''; $('stP').style.color = err ? 'var(--er)' : ''; }

  async function fetchBuf(url) {
    const r = await fetch(url);
    if (!r.ok) {
      const g = /googleapis\.com/.test(url);
      throw new Error(r.status === 404 || r.status === 409 ? 'Файл не знайдено — можливо, його видалено з ' + (g ? 'Google Drive' : 'Dropbox') + '.'
        : g && r.status === 403 ? 'Google Drive не віддав файл (403): посилання відкривається лише зі сторінки переглядача, або доступ до файлу закрито.'
          : 'Сервер відповів ' + r.status + '.');
    }
    const len = +r.headers.get('content-length') || 0;
    if (!r.body || !len) return r.arrayBuffer();
    const rd = r.body.getReader(), chunks = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; progress(got / len); }
    const all = new Uint8Array(got); let o = 0; chunks.forEach(c => { all.set(c, o); o += c.length; });
    return all.buffer;
  }

  async function loadBuf(buf, name) {
    startMsg('Відкриваю…', name || ''); progress(1);
    const files = await unzip(buf);
    const td = new TextDecoder();
    if (!files['model.json'] || !files['geom.bin']) throw new Error('У пакеті немає моделі.');
    const man = files['manifest.json'] ? JSON.parse(td.decode(files['manifest.json'])) : {};
    const model = JSON.parse(td.decode(files['model.json']));
    const gb = files['geom.bin'];
    const f32 = new Float32Array(gb.buffer, gb.byteOffset, gb.byteLength >> 2);
    const tex = {};
    Object.keys(model.textures || {}).forEach(k => {
      const f = files[model.textures[k]]; if (!f) return;
      tex[k] = URL.createObjectURL(new Blob([f], { type: /\.png$/i.test(model.textures[k]) ? 'image/png' : 'image/jpeg' }));
    });
    open(man, model, f32, tex);
    progress(null);
    $('start').classList.add('hide');
  }

  async function boot() {
    initViewer();
    const emb = document.getElementById('vkv-data');
    const q = new URLSearchParams(location.search);
    try {
      if (emb && emb.textContent.trim()) {
        const b = atob(emb.textContent.trim()), u = new Uint8Array(b.length);
        for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
        await loadBuf(u.buffer);
        return;
      }
      let url = q.get('u') || '';
      if (!url && q.get('g')) url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(q.get('g')) + '?alt=media&key=' + GOOGLE_KEY;
      if (!url && q.get('m')) url = 'https://dl.dropboxusercontent.com/scl/fi/' + q.get('m') + '?rlkey=' + encodeURIComponent(q.get('k') || '') + '&dl=1';
      if (url) {
        startMsg('Завантажую модель…', ''); progress(0);
        await loadBuf(await fetchBuf(url));
        return;
      }
      startMsg('VK Веб-переглядач', 'Відкрийте пакет .vkv з плагіна SketchUp «VK Веб-переглядач» або перетягніть його сюди.');
    } catch (e) {
      progress(null);
      startMsg('Не вдалося відкрити модель', e.message || String(e), true);
    }
  }

  // ---------------------------------------------------------------- модель → переглядач
  function open(man, model, f32, tex) {
    S.man = man; S.model = model;
    const sub = (r) => r ? f32.subarray(r[0], r[0] + r[1]) : [];
    S.pidIdx = {};
    const parts = model.parts.map((p, i) => {
      const s = Object.assign({}, p);
      s.t = sub(p.vt); s.e = sub(p.ve);
      if (p.vu) s.uv = sub(p.vu);
      s.ebt = (p.bands || []).map(b => ({ c: b.c, t: sub(b.vt) }));
      if (p.pid != null) S.pidIdx[p.pid] = i;
      return s;
    });
    S.parts = parts;
    const v = S.viewer;
    v.setGeometry({ modules: model.modules, parts, textures: tex });
    S.sel.clear(); S.hidden.clear(); S.meas = []; S.mp = null;
    v.style.hidden = S.hidden; v.style.sel = S.sel;
    let bands = true; try { bands = localStorage.getItem('vkw_bands') !== '0'; } catch (e) { /* немає сховища */ }
    v.style.bands = bands; $('bBands').classList.toggle('on', bands);
    S.holes = (model.holes || []).map(h => Object.assign({ i: S.pidIdx[h.p] }, h)).filter(h => h.i != null);
    document.title = (man.model || 'Модель') + ' — VK Веб-переглядач';
    $('ttl').textContent = man.model || 'Модель';
    const c = man.counts || {};
    $('sub').textContent = [c.modules ? 'модулів: ' + c.modules : '', 'деталей: ' + (c.parts != null ? c.parts : parts.length), man.created ? new Date(man.created).toLocaleDateString('uk-UA') : ''].filter(Boolean).join(' · ');
    if (Object.keys(tex).length) setMode('tex');
    buildTree(); buildSpec(); buildHoles();
    setView('iso', true);
  }

  // ---------------------------------------------------------------- переглядач і кадр
  let cv, ov, octx, W = 0, H = 0, dpr = 1, raf = 0;
  function initViewer() {
    cv = $('gl'); ov = $('ov'); octx = ov.getContext('2d');
    try { S.viewer = new VKViewer.Viewer(cv); } catch (e) { startMsg('WebGL недоступний', 'Браузер або відеокарта не підтримують WebGL.', true); return; }
    S.viewer.onTexture = need;
    S.viewer.style.mode = 'color';
    S.viewer.style.edge = 1.1;
    applyTheme();
    window.addEventListener('resize', need);
    new ResizeObserver(need).observe($('stage'));
  }
  function need() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame() {
    raf = 0;
    const r = cv.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (w !== W || h !== H) { W = w; H = h; cv.width = w; cv.height = h; ov.width = w; ov.height = h; }
    if (!S.viewer) return;
    S.viewer.render(W, H, dpr);
    drawOverlay();
  }

  function setView(name, fit) {
    const v = S.viewer; if (!v) return;
    S.view = name;
    v.setView(name);
    if (name !== 'iso') v.cam.ortho = true;
    [...$('views').querySelectorAll('[data-v]')].forEach(b => b.classList.toggle('on', b.dataset.v === name));
    $('bOrtho').classList.toggle('on', !v.cam.ortho);
    if (fit !== false) fitAll();
    need();
  }
  function fitAll() { frame(); S.viewer.fit(W, H, S.dims ? 0.16 : innerWidth <= 820 ? 0.12 : 0.08); need(); }
  function fitParts(list) {
    frame(); const v = S.viewer, keep = v.style.hidden;
    const only = new Set(); v.parts.forEach((p, i) => { if (!list.includes(i)) only.add(i); });
    keep.forEach(i => only.add(i));
    v.style.hidden = only; v.fit(W, H, 0.18); v.style.hidden = keep; need();
  }

  // ---------------------------------------------------------------- відображення
  function setMode(m) {
    const v = S.viewer; v.style.mode = m;
    [...$('tools').querySelectorAll('[data-m]')].forEach(b => b.classList.toggle('on', b.dataset.m === m));
    need();
  }
  function applyTheme() {
    const dark = document.body.classList.contains('dark');
    if (S.viewer) S.viewer.style.lineRgb = dark ? [0.12, 0.13, 0.16] : null;
    $('bTheme').classList.toggle('on', dark);
    need();
  }
  function setExplode() {
    const v = S.viewer;
    v.setExplode({ k: S.exK * 1.2, modules: S.exMode === 'modules', only: S.exOnly });
    $('exTxt').textContent = S.exK ? Math.round(S.exK * 100) + '%' : 'Рознесення';
    $('bExMode').textContent = S.exOnly ? 'модуль' : S.exMode === 'modules' ? 'модулі' : 'деталі';
    $('bExMode').classList.toggle('on', !!S.exOnly);
    need();
  }

  // ---------------------------------------------------------------- вибір
  function select(list, add, from) {
    if (!add) S.sel.clear();
    list.forEach(i => { if (add && S.sel.has(i) && list.length === 1) S.sel.delete(i); else S.sel.add(i); });
    syncSel(from);
  }
  function syncSel(from) {
    document.querySelectorAll('.prow').forEach(r => r.classList.toggle('sel', S.sel.has(+r.dataset.i)));
    document.querySelectorAll('.mrow').forEach(r => {
      const ids = modParts(+r.dataset.m); r.classList.toggle('sel', ids.length > 0 && ids.every(i => S.sel.has(i)));
    });
    document.querySelectorAll('#spec tr[data-is]').forEach(r => r.classList.toggle('sel', r.dataset.is.split(',').some(i => S.sel.has(+i))));
    document.querySelectorAll('#hlist tr[data-i]').forEach(r => r.classList.toggle('sel', S.sel.has(+r.dataset.i)));
    if (from !== 'tree' && S.sel.size) {
      const first = [...S.sel][0], row = document.querySelector('.prow[data-i="' + first + '"]');
      if (row) { const m = row.closest('.mod'); if (m) m.classList.remove('shut'); if (S.tab === 'tree') row.scrollIntoView({ block: 'nearest' }); }
    }
    if (from !== 'spec' && S.sel.size && S.tab === 'spec') { const r = document.querySelector('#spec tr.sel'); if (r) r.scrollIntoView({ block: 'nearest' }); }
    showCard();
    need();
  }
  function modParts(m) { const out = []; S.parts.forEach((p, i) => { if ((p.m || 0) === m) out.push(i); }); return out; }

  function setHidden(list, hide) {
    list.forEach(i => hide ? S.hidden.add(i) : S.hidden.delete(i));
    document.querySelectorAll('.prow').forEach(r => r.classList.toggle('off', S.hidden.has(+r.dataset.i)));
    document.querySelectorAll('.mrow').forEach(r => { const ids = modParts(+r.dataset.m); r.classList.toggle('off', ids.length > 0 && ids.every(i => S.hidden.has(i))); });
    document.querySelectorAll('.eye').forEach(b => {
      const ids = b.dataset.i != null ? [+b.dataset.i] : modParts(+b.dataset.m);
      b.innerHTML = ids.every(i => S.hidden.has(i)) ? EYE_OFF : EYE;
    });
    need();
  }

  // ---------------------------------------------------------------- дерево
  const EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" opacity=".4"/><path d="M4 20L20 4"/></svg>';
  function dimsTxt(p) { const d = p.dims || p.size || []; return d.length ? d.map(x => mm(x)).join('×') : ''; }
  function buildTree() {
    const mods = S.model.modules || [], q = ($('q').value || '').trim().toLowerCase();
    let h = '';
    mods.forEach((m, mi) => {
      const ids = modParts(mi).filter(i => !q || String(S.parts[i].name || '').toLowerCase().includes(q));
      if (!ids.length) return;
      const np = ids.filter(i => !S.parts[i].hw).length, nh = ids.length - np;
      h += '<div class="mod' + (mods.length > 3 && !q ? ' shut' : '') + '"><div class="mrow" data-m="' + mi + '"><button class="eye" data-m="' + mi + '" title="Показати / сховати модуль">' + EYE + '</button>' +
        '<span class="caret">▾</span><span class="nm">' + esc(m.name) + '</span><span class="cnt">' + np + (nh ? ' + ' + nh + ' ф.' : '') + '</span>' +
        '<button class="mini" data-exm="' + mi + '" title="Рознести лише цей модуль">⇱</button></div><div class="plist">';
      ids.sort((a, b) => (S.parts[a].hw - S.parts[b].hw) || String(S.parts[a].num).localeCompare(String(S.parts[b].num), 'uk', { numeric: true }));
      ids.forEach(i => {
        const p = S.parts[i];
        h += '<div class="prow" data-i="' + i + '"><button class="eye" data-i="' + i + '" title="Показати / сховати">' + EYE + '</button><span class="sw" style="background:' + esc(p.color || '#ccc') + '"></span>' +
          '<span class="nm" title="' + esc(p.name) + '">' + esc(p.name) + '</span>' + (p.hw ? '<span class="hwtag">фурн.</span>' : '<span class="dm">' + dimsTxt(p) + '</span>') + '</div>';
      });
      h += '</div></div>';
    });
    $('tree').innerHTML = h || '<div class="empty">Нічого не знайдено</div>';
    setHidden([], true); syncSel('tree');
  }
  $('tree').addEventListener('click', (e) => {
    const eye = e.target.closest('.eye');
    if (eye) {
      const ids = eye.dataset.i != null ? [+eye.dataset.i] : modParts(+eye.dataset.m);
      setHidden(ids, !ids.every(i => S.hidden.has(i))); e.stopPropagation(); return;
    }
    const ex = e.target.closest('[data-exm]');
    if (ex) {
      const m = +ex.dataset.exm;
      S.exOnly = S.exOnly && S.exOnly.has(m) ? null : new Set([m]);
      if (S.exOnly && !S.exK) { S.exK = 0.5; $('ex').value = 50; }
      setExplode(); e.stopPropagation(); return;
    }
    const pr = e.target.closest('.prow');
    if (pr) { select([+pr.dataset.i], e.ctrlKey || e.metaKey, 'tree'); return; }
    const mr = e.target.closest('.mrow');
    if (mr) {
      if (e.target.closest('.caret')) { mr.parentNode.classList.toggle('shut'); return; }
      mr.parentNode.classList.remove('shut');
      select(modParts(+mr.dataset.m), e.ctrlKey || e.metaKey, 'tree');
    }
  });
  $('tree').addEventListener('dblclick', (e) => {
    const pr = e.target.closest('.prow'), mr = e.target.closest('.mrow');
    if (pr) fitParts([+pr.dataset.i]); else if (mr) fitParts(modParts(+mr.dataset.m));
  });
  $('q').addEventListener('input', buildTree);

  // ---------------------------------------------------------------- специфікація
  function edgeSvg(ed) {
    const W0 = 44, H0 = 24, p = 3, keys = Object.keys(ed || {});
    const tip = keys.map(k => ({ l1: 'низ (L1)', l2: 'верх (L2)', w1: 'ліва (W1)', w2: 'права (W2)' }[k] + ': ' + (ed[k].n || '') + ' ' + fmt(ed[k].t, 2))).join('\n');
    const side = (k, x1, y1, x2, y2) => { const e = ed[k]; return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + (e ? esc(e.c || '#2e7d32') : '#bbb') + '" stroke-width="' + (e ? (e.t >= 1.5 ? 3.5 : 2.2) : 1) + '"/>'; };
    return '<svg class="edsv" width="' + W0 + '" height="' + H0 + '" viewBox="0 0 ' + W0 + ' ' + H0 + '"><title>' + esc(tip || 'без крайки') + '</title>' +
      '<line x1="' + (p + 9) + '" y1="' + H0 / 2 + '" x2="' + (W0 - p - 8) + '" y2="' + H0 / 2 + '" stroke="#888" stroke-width="0.8"/>' +
      side('l2', p, p, W0 - p, p) + side('l1', p, H0 - p, W0 - p, H0 - p) + side('w1', p, p, p, H0 - p) + side('w2', W0 - p, p, W0 - p, H0 - p) + '</svg>';
  }
  function edgeText(ed, f) {
    const names = f === 'lw' ? { l1: 'L1', l2: 'L2', w1: 'W1', w2: 'W2' } : { l2: 'В', l1: 'Н', w1: 'Л', w2: 'П' };
    const ord = f === 'lw' ? ['l1', 'l2', 'w1', 'w2'] : ['w1', 'w2', 'l2', 'l1'];
    const s = ord.filter(k => ed && ed[k]).map(k => '<b style="color:' + esc(ed[k].c || '#555') + '">' + names[k] + '</b> ' + fmt(ed[k].t, 2)).join(' ');
    return s || '<span class="muted">—</span>';
  }
  // Ряди з однаковими назвою, розмірами, матеріалом і крайками — одним рядком із кількістю.
  function groupRows(list, key) {
    const g = new Map();
    list.forEach(r => { const k = key(r); if (!g.has(k)) g.set(k, Object.assign({ qty: 0, is: [] }, r)); const x = g.get(k); x.qty++; if (r.i != null) x.is.push(r.i); });
    return [...g.values()];
  }
  function buildSpec() {
    const sp = S.model.spec;
    let h = '';
    if (sp && sp.sections) {
      const st = sp.settings || {}, hid = st.hidden_cols || {}, ph = hid.parts || [], ef = st.edge_fmt || 'scheme';
      const show = (k) => ph.indexOf(k) < 0;
      sp.sections.forEach(sec => {
        const rows = groupRows(sec.parts.map(p => Object.assign({ i: S.pidIdx[p.pid] }, p)),
          r => [r.name, mm(r.l), mm(r.w), mm(r.t), r.mat, JSON.stringify(r.edges || {})].join('|'));
        h += '<div class="sec"><h3>' + esc(sec.tag) + '<span class="cnt">' + sec.parts.length + ' шт.</span></h3><table class="t"><tr><th>Назва</th>' +
          (show('l') ? '<th class="n">Д</th>' : '') + (show('w') ? '<th class="n">Ш</th>' : '') + (show('t') ? '<th class="n">Т</th>' : '') +
          '<th class="n">К-ть</th>' + (show('edge') ? '<th>Крайки</th>' : '') + (show('mat') ? '<th>Матеріал</th>' : '') + '</tr>';
        rows.forEach(r => {
          h += '<tr class="lk" data-is="' + r.is.join(',') + '"><td>' + esc(r.name) + '</td>' + (show('l') ? '<td class="n">' + mm(r.l) + '</td>' : '') +
            (show('w') ? '<td class="n">' + mm(r.w) + '</td>' : '') + (show('t') ? '<td class="n">' + mm(r.t) + '</td>' : '') + '<td class="n">' + r.qty + '</td>' +
            (show('edge') ? '<td>' + (ef === 'scheme' ? edgeSvg(r.edges) : edgeText(r.edges, ef)) + '</td>' : '') + (show('mat') ? '<td>' + esc(r.mat) + '</td>' : '') + '</tr>';
        });
        h += '</table></div>';
      });
      const sup = (n) => st.hide_supplier ? String(n).replace(/^\s*\[[^\]]*\]\s*/, '') : n;
      if ((sp.hardware || []).length) {
        h += '<div class="sec"><h3>Фурнітура<span class="cnt">' + sp.hardware.length + '</span></h3><table class="t"><tr><th>Назва</th><th class="n">К-ть</th><th>Артикул</th><th class="n">Ціна</th></tr>';
        sp.hardware.forEach(x => { h += '<tr><td>' + (x.url ? '<a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(sup(x.name)) + '</a>' : esc(sup(x.name))) + '</td><td class="n">' + esc(x.qty) + '</td><td>' + esc(x.article || '') + '</td><td class="n">' + esc(x.price || '') + '</td></tr>'; });
        h += '</table></div>';
      }
      if ((sp.metric || []).length) {
        h += '<div class="sec"><h3>Фурнітура (метражна)</h3><table class="t"><tr><th>Назва</th><th class="n">К-ть</th><th>Метраж</th></tr>';
        sp.metric.forEach(x => { h += '<tr><td>' + esc(sup(x.name)) + '</td><td class="n">' + esc(x.qty) + '</td><td style="white-space:pre-line">' + esc(x.len_text || '') + '</td></tr>'; });
        h += '</table></div>';
      }
      if ((sp.materials || []).length) {
        h += '<div class="sec"><h3>Матеріали</h3><table class="t"><tr><th>Назва</th><th class="n">Площа, м²</th></tr>';
        sp.materials.forEach(x => { h += '<tr><td>' + esc(x.name) + '</td><td class="n">' + fmt(x.area, 2) + '</td></tr>'; });
        h += '</table></div>';
      }
      if ((sp.edges || []).length) {
        h += '<div class="sec"><h3>Крайки</h3><table class="t"><tr><th>Назва</th><th class="n">Т, мм</th><th class="n">Торців</th><th class="n">Довжина, м</th><th class="n">З запасом, м</th></tr>';
        sp.edges.forEach(x => { h += '<tr><td><span class="sw" style="display:inline-block;vertical-align:-1px;margin-right:5px;background:' + esc(x.color || '#888') + '"></span>' + esc(x.name) + '</td><td class="n">' + fmt(x.thickness, 2) + '</td><td class="n">' + esc(x.pieces) + '</td><td class="n">' + fmt(x.length, 2) + '</td><td class="n">' + fmt(x.length_add != null ? x.length_add : x.length, 2) + '</td></tr>'; });
        h += '</table></div>';
      }
      h += '<div class="muted" style="padding:6px 10px 14px;font-size:11px">Специфікація: ' + esc(sp.source || 'VK Cabinet Info') + '</div>';
    } else {
      // проста специфікація з самих деталей
      const panels = S.parts.map((p, i) => ({ i, p })).filter(x => !x.p.hw);
      const byMat = {};
      panels.forEach(x => { (byMat[x.p.mat || 'Без матеріалу'] = byMat[x.p.mat || 'Без матеріалу'] || []).push(x); });
      Object.keys(byMat).sort().forEach(mat => {
        const rows = groupRows(byMat[mat].map(x => ({ i: x.i, name: x.p.cname || x.p.name, d: x.p.dims || [0, 0, 0] })), r => [r.name, r.d.map(v => mm(v)).join('x')].join('|'));
        h += '<div class="sec"><h3>' + esc(mat) + '<span class="cnt">' + byMat[mat].length + ' шт.</span></h3><table class="t"><tr><th>Назва</th><th class="n">Д</th><th class="n">Ш</th><th class="n">Т</th><th class="n">К-ть</th></tr>';
        rows.forEach(r => { h += '<tr class="lk" data-is="' + r.is.join(',') + '"><td>' + esc(r.name) + '</td><td class="n">' + mm(r.d[0]) + '</td><td class="n">' + mm(r.d[1]) + '</td><td class="n">' + mm(r.d[2]) + '</td><td class="n">' + r.qty + '</td></tr>'; });
        h += '</table></div>';
      });
      const hw = groupRows(S.parts.map((p, i) => ({ i, p })).filter(x => x.p.hw).map(x => ({ i: x.i, name: (x.p.web && x.p.web.name) || x.p.cname || x.p.name })), r => r.name);
      if (hw.length) {
        h += '<div class="sec"><h3>Фурнітура</h3><table class="t"><tr><th>Назва</th><th class="n">К-ть</th></tr>';
        hw.forEach(r => { h += '<tr class="lk" data-is="' + r.is.join(',') + '"><td>' + esc(r.name) + '</td><td class="n">' + r.qty + '</td></tr>'; });
        h += '</table></div>';
      }
    }
    $('spec').innerHTML = h ? '<div class="spectools"><button class="mini" id="sPrint">Друк</button><button class="mini" id="sCsv">CSV для Excel</button></div>' + h : '<div class="empty">Специфікації немає</div>';
  }
  function specCsv() {
    const rows = [];
    document.querySelectorAll('#spec .sec').forEach(sec => {
      rows.push([sec.querySelector('h3') ? sec.querySelector('h3').firstChild.textContent : '']);
      sec.querySelectorAll('tr').forEach(tr => rows.push([...tr.children].map(td => {
        const sv = td.querySelector('svg title'); return sv ? sv.textContent.replace(/\n/g, '; ') : td.textContent.trim();
      })));
      rows.push([]);
    });
    const txt = '\ufeff' + rows.map(r => r.map(v => /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v).join(';')).join('\r\n');
    const a = document.createElement('a'); a.download = ((S.man && S.man.model) || 'специфікація') + ' — специфікація.csv';
    a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' })); document.body.appendChild(a); a.click(); a.remove();
  }
  function specPrint() {
    const w = window.open('', '_blank'); if (!w) return;
    const html = $('spec').innerHTML.replace(/<div class="spectools">.*?<\/div>/, '');
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc((S.man && S.man.model) || '') + ' — специфікація</title><style>body{font:11px Segoe UI,Arial;margin:10mm}h2{font-size:15px}h3{font-size:12.5px;margin:12px 0 4px;display:flex;justify-content:space-between}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:3px 5px;text-align:left}td.n,th.n{text-align:right}.muted{color:#777}a{color:inherit;text-decoration:none}</style></head><body><h2>' +
      esc((S.man && S.man.model) || '') + ' — специфікація</h2>' + html + '</body></html>');
    w.document.close(); setTimeout(() => w.print(), 300);
  }
  $('spec').addEventListener('click', (e) => {
    if (e.target.id === 'sCsv') { specCsv(); return; }
    if (e.target.id === 'sPrint') { specPrint(); return; }
    const r = e.target.closest('tr[data-is]'); if (!r || e.target.closest('a')) return;
    const ids = r.dataset.is ? r.dataset.is.split(',').map(Number) : [];
    if (ids.length) select(ids, e.ctrlKey || e.metaKey, 'spec');
  });
  $('spec').addEventListener('dblclick', (e) => { const r = e.target.closest('tr[data-is]'); if (r && r.dataset.is) fitParts(r.dataset.is.split(',').map(Number)); });

  // ---------------------------------------------------------------- список карт присадки
  function mapOf(i) { const p = S.parts[i]; return p && p.pid != null && S.model.maps ? S.model.maps[String(p.pid)] : null; }
  function buildHoles() {
    const maps = S.model.maps || {}, keys = Object.keys(maps);
    if (!keys.length) { $('hlist').innerHTML = '<div class="empty">Карт присадки в пакеті немає.<br><span style="font-size:11.5px">Їх додає плагін «VK Карта присадки», якщо він встановлений.</span></div>'; return; }
    const rows = keys.map(k => ({ k, m: maps[k], i: S.pidIdx[k] })).sort((a, b) => String(a.m.name).localeCompare(String(b.m.name), 'uk', { numeric: true }));
    let h = '<table class="t"><tr><th>Деталь</th><th class="n">Отворів</th><th class="n">Пазів</th><th></th></tr>';
    rows.forEach(r => {
      h += '<tr class="lk" data-k="' + esc(r.k) + '"' + (r.i != null ? ' data-i="' + r.i + '"' : '') + '><td>' + esc(r.m.name) + '<div class="muted" style="font-size:11px">' + mm(r.m.l) + '×' + mm(r.m.w) + '×' + mm(r.m.t) + (r.m.mat ? ' · ' + esc(r.m.mat) : '') + '</div></td>' +
        '<td class="n">' + (r.m.holes || []).length + '</td><td class="n">' + (r.m.grooves || []).length + '</td><td><button class="mini" data-open="' + esc(r.k) + '">Карта</button></td></tr>';
    });
    $('hlist').innerHTML = h + '</table>';
  }
  $('hlist').addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]'); if (b) { openMap(b.dataset.open); return; }
    const r = e.target.closest('tr[data-k]'); if (!r) return;
    if (r.dataset.i != null) select([+r.dataset.i], false, 'holes');
  });
  $('hlist').addEventListener('dblclick', (e) => { const r = e.target.closest('tr[data-k]'); if (r) openMap(r.dataset.k); });

  // ---------------------------------------------------------------- картка деталі
  function showCard() {
    const c = $('card');
    if (S.sel.size !== 1) { c.classList.remove('show'); return; }
    const i = [...S.sel][0], p = S.parts[i]; if (!p) return;
    const d = p.dims || [];
    let kv = '';
    const add = (k, v) => { if (v != null && v !== '') kv += '<div>' + k + '</div><div>' + v + '</div>'; };
    add('Модуль', esc((S.model.modules[p.m || 0] || {}).name));
    if (!p.hw && d.length) add('Розміри', d.map(x => mm(x)).join(' × ') + ' мм');
    add('Матеріал', esc(p.mat));
    const eb = p.eb || {}, ek = Object.keys(eb);
    if (ek.length) add('Крайки', ek.sort().map(k => '<span style="color:' + esc(eb[k].color || 'inherit') + '">' + ({ L1: 'Д1', L2: 'Д2', W1: 'Ш1', W2: 'Ш2' }[k] || k) + '</span> ' + esc(eb[k].name) + (eb[k].t ? ' ' + fmt(eb[k].t, 2) : '')).join('<br>'));
    const w = p.web || {};
    add('Артикул', esc(w.article)); add('Постачальник', esc(w.supplier));
    if (w.price) add('Ціна', esc(w.price) + ' ' + esc(w.currency || ''));
    const m = mapOf(i);
    if (m) add('Присадка', (m.holes || []).length + ' отв. · ' + (m.grooves || []).length + ' паз.');
    c.innerHTML = '<div class="hd"><b>' + esc(p.name) + '</b><button class="ib" id="cClose" title="Закрити"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
      '<div class="bd"><div class="kv">' + kv + '</div><div class="acts">' + (m ? '<button class="mini" id="cMap">Карта присадки</button>' : '') +
      '<button class="mini" id="cFit">Наблизити</button><button class="mini" id="cIso">Лише ця</button><button class="mini" id="cHide">Сховати</button>' +
      (w.url ? '<a class="mini" href="' + esc(w.url) + '" target="_blank" rel="noopener" style="text-decoration:none">Сайт</a>' : '') + '</div></div>';
    c.classList.add('show');
    $('cClose').onclick = () => { S.sel.clear(); syncSel(); };
    $('cFit').onclick = () => fitParts([i]);
    $('cHide').onclick = () => { setHidden([i], true); S.sel.clear(); syncSel(); };
    $('cIso').onclick = () => { setHidden(S.parts.map((_, k) => k).filter(k => k !== i), true); setHidden([i], false); fitParts([i]); };
    if (m) $('cMap').onclick = () => openMap(String(p.pid));
  }

  // ---------------------------------------------------------------- карта присадки (SVG)
  const HCOL = ['#1f6feb', '#d6336c', '#2b8a3e', '#e8590c', '#7048e8', '#0c8599', '#c2255c', '#5c940d'];
  function openMap(key) {
    const m = (S.model.maps || {})[key]; if (!m) return;
    S.mapPid = key; S.hlHole = null;
    const i = S.pidIdx[key];
    if (i != null) select([i], false, 'map');
    $('mTtl').textContent = m.name || 'Деталь';
    $('mSub').textContent = mm(m.l) + ' × ' + mm(m.w) + ' × ' + mm(m.t) + ' мм' + (m.mat ? ' · ' + m.mat : '');
    if (!$('map').classList.contains('show')) { S.xrayWas = !!S.viewer.style.xray; S.viewer.style.xray = true; S.viewer.style.xrayAlpha = 0.22; } // деталь видно крізь інші
    $('map').classList.add('show'); $('stage').classList.add('mapon');
    renderMap(m);
    frame();
    if (i != null) setTimeout(() => {
      // камера — з боку Лице деталі (видно отвори з карти), з легким нахилом для об'єму
      if (m.fr && m.fr.n) {
        const n = norm3(m.fr.n), v = S.viewer;
        v.cam.yaw = Math.atan2(n[1], n[0]) * 180 / Math.PI + 12; v.cam.pitch = Math.max(-80, Math.min(80, Math.asin(n[2]) * 180 / Math.PI + 10));
        S.view = null; [...$('views').querySelectorAll('[data-v]')].forEach(b => b.classList.remove('on'));
      }
      fitParts([i]);
    }, 30);
  }
  function renderMap(m) {
    const L = +m.l || 1, Wd = +m.w || 1, T = +m.t || 16;
    // розмір шрифту — від масштабу на екрані (≈11 px), щоб написи читались і на довгих вузьких деталях
    const box = $('msvg').getBoundingClientRect(), bw = Math.max(200, box.width || 600), bh = Math.max(160, box.height || 400);
    let fs = Math.max(L, Wd) / 55;
    for (let k = 0; k < 3; k++) { const pd = fs * 9, sc = Math.min(bw / (L + pd * 1.4), bh / (Wd + pd * 1.6)); fs = 11 / sc; }
    fs = Math.min(fs, Math.max(L, Wd) / 25);
    const pad = fs * 9;
    const ds = [...new Set((m.holes || []).map(h => +h.d))].sort((a, b) => a - b);
    const col = (d) => HCOL[ds.indexOf(+d) % HCOL.length];
    const Y = (y) => Wd - y; // y креслення — догори
    let g = '';
    // контур
    if (m.contour && m.contour.outer && m.contour.outer.length > 2) {
      g += '<path d="' + m.contour.outer.map((q, k) => (k ? 'L' : 'M') + q[0] + ' ' + Y(q[1])).join(' ') + ' Z' +
        (m.contour.inner || []).map(lp => ' ' + lp.map((q, k) => (k ? 'L' : 'M') + q[0] + ' ' + Y(q[1])).join(' ') + ' Z').join('') +
        '" fill="#fbf7ef" fill-rule="evenodd" stroke="#333" stroke-width="' + fs * 0.12 + '"/>';
    } else g += '<rect x="0" y="0" width="' + L + '" height="' + Wd + '" fill="#fbf7ef" stroke="#333" stroke-width="' + fs * 0.12 + '"/>';
    // пази
    (m.grooves || []).forEach(q => {
      g += '<rect x="' + q.x0 + '" y="' + Y(q.y1) + '" width="' + (q.x1 - q.x0) + '" height="' + (q.y1 - q.y0) + '" fill="rgba(112,72,232,.15)" stroke="#7048e8" stroke-width="' + fs * 0.08 + '"' + (q.face === 'back' ? ' stroke-dasharray="' + fs * 0.5 + ' ' + fs * 0.3 + '"' : '') + '/>';
    });
    // крайки
    (m.edges || []).forEach(e => {
      const n = e.side === 'left' ? [-1, 0] : e.side === 'right' ? [1, 0] : e.side === 'top' ? [0, 1] : e.side === 'bottom' ? [0, -1] : [0, 0], o = fs * 0.35;
      g += '<line x1="' + (e.x0 + n[0] * o) + '" y1="' + Y(e.y0 + n[1] * o) + '" x2="' + (e.x1 + n[0] * o) + '" y2="' + Y(e.y1 + n[1] * o) + '" stroke="' + esc(e.color || '#2e7d32') + '" stroke-width="' + fs * 0.28 + '" stroke-linecap="round"><title>' + esc((e.name || 'Крайка') + (e.t ? ' ' + e.t : '')) + '</title></line>';
    });
    // напрям текстури
    if (m.grain) {
      const a = m.grain === 'x' ? 0 : m.grain === 'y' ? 90 : +m.grain, r = Math.min(L, Wd) * 0.18, cx = L - r * 1.1 - fs, cy = Y(Wd - r * 0.6 - fs);
      const dx = Math.cos(a * Math.PI / 180) * r / 2, dy = -Math.sin(a * Math.PI / 180) * r / 2;
      g += '<g stroke="#b08850" stroke-width="' + fs * 0.12 + '" fill="#b08850"><line x1="' + (cx - dx) + '" y1="' + (cy - dy) + '" x2="' + (cx + dx) + '" y2="' + (cy + dy) + '"/>' +
        '<circle cx="' + (cx + dx) + '" cy="' + (cy + dy) + '" r="' + fs * 0.3 + '"/></g>';
    }
    // отвори
    (m.holes || []).forEach((h, k) => {
      const c = col(h.d), sw = fs * 0.1;
      let shape;
      if (h.kind === 'edge') {
        const dep = Math.min(+h.depth || T, Math.max(L, Wd) * 0.3), r = Math.max(+h.d / 2, fs * 0.25);
        const v = { left: [1, 0], right: [-1, 0], top: [0, -1], bottom: [0, 1] }[h.side] || [0, 0];
        const x0 = h.x, y0 = h.y;
        shape = '<path d="M' + x0 + ' ' + Y(y0) + ' L' + (x0 + v[0] * dep) + ' ' + Y(y0 + v[1] * dep) + '" stroke="' + c + '" stroke-width="' + (2 * r) + '" stroke-opacity=".35" fill="none"/>' +
          '<circle cx="' + x0 + '" cy="' + Y(y0) + '" r="' + r + '" fill="#fff" stroke="' + c + '" stroke-width="' + sw + '"/>';
      } else {
        const r = Math.max(+h.d / 2, fs * 0.15);
        shape = '<circle cx="' + h.x + '" cy="' + Y(h.y) + '" r="' + r + '" fill="' + (h.kind === 'front' ? c : '#fff') + '" fill-opacity="' + (h.kind === 'front' ? .25 : 1) + '" stroke="' + c + '" stroke-width="' + sw + '"' + (h.kind === 'back' ? ' stroke-dasharray="' + r * 0.5 + ' ' + r * 0.35 + '"' : '') + '/>' +
          (h.through ? '<path d="M' + (h.x - r) + ' ' + Y(h.y) + 'h' + 2 * r + 'M' + h.x + ' ' + (Y(h.y) - r) + 'v' + 2 * r + '" stroke="' + c + '" stroke-width="' + sw + '"/>' : '');
      }
      g += '<g class="hole" data-k="' + k + '">' + shape + '<text x="' + (h.x + fs * 0.6) + '" y="' + (Y(h.y) - fs * 0.5) + '" font-size="' + fs * 0.75 + '" fill="' + c + '">' + (h.no || k + 1) + '</text></g>';
    });
    // ординатні розміри: X — під деталлю, Y — ліворуч (від лівого нижнього кута)
    const xs = [0, L], ys = [0, Wd];
    (m.holes || []).forEach(h => { if (h.kind !== 'edge' || h.side === 'top' || h.side === 'bottom') xs.push(+h.x); if (h.kind !== 'edge' || h.side === 'left' || h.side === 'right') ys.push(+h.y); });
    const uniq = (a) => { a.sort((p, q) => p - q); const o = []; a.forEach(v => { if (!o.length || v - o[o.length - 1] > 0.3) o.push(v); }); return o; };
    const ux = uniq(xs), uy = uniq(ys), dy0 = Wd + fs * 2.2, dx0 = -fs * 2.2;
    let dm = '<g stroke="#555" stroke-width="' + fs * 0.06 + '" font-size="' + fs * 0.8 + '" fill="#333">';
    dm += '<line x1="0" y1="' + dy0 + '" x2="' + L + '" y2="' + dy0 + '"/><line x1="' + dx0 + '" y1="0" x2="' + dx0 + '" y2="' + Wd + '"/>';
    let lastX = -1e9; ux.forEach(x => { dm += '<line x1="' + x + '" y1="' + (Wd + fs * 0.4) + '" x2="' + x + '" y2="' + (dy0 + fs * 0.4) + '"/>'; if (x - lastX > fs * 1.05) { dm += '<text stroke="none" transform="translate(' + (x + fs * 0.28) + ' ' + (dy0 + fs * 0.7) + ') rotate(90)">' + mm(x) + '</text>'; lastX = x; } });
    let lastY = -1e9; uy.forEach(y => { dm += '<line x1="' + (-fs * 0.4) + '" y1="' + Y(y) + '" x2="' + (dx0 - fs * 0.4) + '" y2="' + Y(y) + '"/>'; if (y - lastY > fs * 1.05) { dm += '<text stroke="none" text-anchor="end" x="' + (dx0 - fs * 0.7) + '" y="' + (Y(y) + fs * 0.28) + '">' + mm(y) + '</text>'; lastY = y; } });
    dm += '</g>';
    // Лице / габарит
    const cap = '<text x="0" y="' + (-fs * 1.2) + '" font-size="' + fs * 0.95 + '" fill="#333" font-weight="600">Вид з боку Лице · ' + mm(L) + ' × ' + mm(Wd) + ' × ' + mm(T) + '</text>';
    const vb = [-pad, -pad * 0.6, L + pad * 1.4, Wd + pad * 1.6].map(v => +v.toFixed(2)).join(' ');
    $('msvg').innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + vb + '" font-family="Segoe UI, Arial, sans-serif"><g id="mg">' + g + dm + cap + '</g></svg>';
    // таблиця
    const kn = { front: 'Лице', back: 'Тил', edge: 'Торець' }, sn = { left: 'лівий', right: 'правий', top: 'верхній', bottom: 'нижній' };
    let t = '<table class="t"><tr><th class="n">№</th><th>Де</th><th class="n">X</th><th class="n">Y</th><th class="n">Ø</th><th class="n">Глиб.</th><th>Назва</th></tr>';
    (m.holes || []).forEach((h, k) => {
      t += '<tr class="lk" data-k="' + k + '"><td class="n"><b style="color:' + col(h.d) + '">' + (h.no || k + 1) + '</b></td><td>' + (kn[h.kind] || h.kind) + (h.kind === 'edge' ? ' ' + (sn[h.side] || '') : '') + '</td>' +
        '<td class="n">' + mm(h.x) + '</td><td class="n">' + mm(h.y) + '</td><td class="n">' + fmt(h.d, 1) + '</td><td class="n">' + (h.through ? 'наскрізь' : h.depth != null ? fmt(h.depth, 1) : '') + '</td><td>' + esc(h.name || '') + (h.cs ? ' (зенк.)' : '') + '</td></tr>';
    });
    t += '</table>';
    if ((m.grooves || []).length) {
      t += '<div class="sec" style="margin-top:8px"><h3>Пази</h3><table class="t"><tr><th class="n">№</th><th>Де</th><th class="n">X</th><th class="n">Y</th><th class="n">Дов.</th><th class="n">Шир.</th><th class="n">Глиб.</th></tr>';
      m.grooves.forEach((q, k) => { t += '<tr><td class="n">' + (q.no || k + 1) + '</td><td>' + (q.face === 'back' ? 'Тил' : 'Лице') + (q.rebate ? ', чверть' : '') + '</td><td class="n">' + mm(q.x0) + '</td><td class="n">' + mm(q.y0) + '</td><td class="n">' + mm(q.length) + '</td><td class="n">' + mm(q.width) + '</td><td class="n">' + (q.depth != null ? fmt(q.depth, 1) : '') + '</td></tr>'; });
      t += '</table></div>';
    }
    $('mtab').innerHTML = t;
  }
  function hlHole(k) {
    S.hlHole = k;
    document.querySelectorAll('#msvg .hole').forEach(e => e.classList.toggle('hl', +e.dataset.k === k));
    document.querySelectorAll('#mtab tr[data-k]').forEach(e => e.classList.toggle('hl', +e.dataset.k === k));
    need();
  }
  $('msvg').addEventListener('mouseover', (e) => { const h = e.target.closest('.hole'); if (h) hlHole(+h.dataset.k); });
  $('msvg').addEventListener('click', (e) => { const h = e.target.closest('.hole'); if (h) { hlHole(+h.dataset.k); const r = document.querySelector('#mtab tr[data-k="' + h.dataset.k + '"]'); if (r) r.scrollIntoView({ block: 'nearest' }); } });
  $('mtab').addEventListener('mouseover', (e) => { const r = e.target.closest('tr[data-k]'); if (r) hlHole(+r.dataset.k); });
  $('mClose').addEventListener('click', () => { $('map').classList.remove('show', 'big'); $('stage').classList.remove('mapon'); S.hlHole = null; if (S.xrayWas != null) { S.viewer.style.xray = S.xrayWas; S.viewer.style.xrayAlpha = 0.3; S.xrayWas = null; } if (document.fullscreenElement === $('map')) document.exitFullscreen(); need(); });
  $('mBig').addEventListener('click', () => { const b = $('map').classList.toggle('big'); $('mBig').textContent = b ? 'Згорнути' : 'Розгорнути'; setTimeout(() => renderMap(S.model.maps[S.mapPid]), 30); });
  document.addEventListener('fullscreenchange', () => { if ($('map').classList.contains('show') && S.mapPid) setTimeout(() => renderMap(S.model.maps[S.mapPid]), 120); });
  window.addEventListener('resize', () => { clearTimeout(S.mapT); S.mapT = setTimeout(() => { if ($('map').classList.contains('show') && S.mapPid) renderMap(S.model.maps[S.mapPid]); }, 200); });
  $('mFull').addEventListener('click', () => { const m = $('map'); if (document.fullscreenElement) document.exitFullscreen(); else if (m.requestFullscreen) m.requestFullscreen(); });
  $('mPrint').addEventListener('click', () => {
    const w = window.open('', '_blank'); if (!w) return;
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc($('mTtl').textContent) + '</title><style>body{font:12px Segoe UI,Arial;margin:12mm}svg{width:100%;height:120mm}table{border-collapse:collapse;width:100%;margin-top:8px}td,th{border:1px solid #ccc;padding:3px 5px;text-align:left}</style></head><body><h3>' +
      esc($('mTtl').textContent) + ' <small>' + esc($('mSub').textContent) + '</small></h3>' + $('msvg').innerHTML + $('mtab').innerHTML + '</body></html>');
    w.document.close(); setTimeout(() => w.print(), 300);
  });
  // масштаб і зсув карти: колесо / два пальці
  (function () {
    const box = $('msvg'); let vb = null, drag = null; const pts = new Map();
    const get = () => { const s = box.querySelector('svg'); if (!s) return null; if (!vb || vb.s !== s) vb = { s, v: s.getAttribute('viewBox').split(' ').map(Number) }; return vb; };
    const setVB = (o) => o.s.setAttribute('viewBox', o.v.map(x => +x.toFixed(2)).join(' '));
    const zoomAt = (cx, cy, f) => { const o = get(); if (!o) return; const r = box.getBoundingClientRect(), sc = Math.max(o.v[2] / r.width, o.v[3] / r.height);
      const ox = o.v[0] + (o.v[2] - r.width * sc) / 2, oy = o.v[1] + (o.v[3] - r.height * sc) / 2;
      const wx = ox + (cx - r.left) * sc, wy = oy + (cy - r.top) * sc; o.v = [wx - (wx - o.v[0]) * f, wy - (wy - o.v[1]) * f, o.v[2] * f, o.v[3] * f]; setVB(o); };
    box.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY > 0 ? 1.15 : 1 / 1.15); }, { passive: false });
    box.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, [e.clientX, e.clientY]); box.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, d: null }; });
    box.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId) || !drag) return; const o = get(); if (!o) return;
      const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
      const r = box.getBoundingClientRect(), sc = Math.max(o.v[2] / r.width, o.v[3] / r.height);
      if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (drag.d) zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, drag.d / d); drag.d = d; return; }
      o.v[0] -= (e.clientX - prev[0]) * sc; o.v[1] -= (e.clientY - prev[1]) * sc; setVB(o);
    });
    const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2 && drag) drag.d = null; if (!pts.size) drag = null; };
    box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  })();

  // ---------------------------------------------------------------- накладка: лінійка, розміри, отвори
  function proj() { return S.viewer.projector(W, H); }
  function P(i, q) { return proj()(S.viewer.xf(i, q)); }
  function drawOverlay() {
    const cb = $('bClear'), any = S.meas.length > 0 || !!S.mp;
    if (cb.style.display !== (any ? '' : 'none')) cb.style.display = any ? '' : 'none';
    const g = octx; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    if (!S.viewer || !S.parts.length) return;
    const dark = document.body.classList.contains('dark');
    g.font = (12 * dpr) + 'px Segoe UI, Arial, sans-serif';
    // отвори
    if (S.holes && S.holes.length) {
      let show = S.holes3d ? S.holes : S.holes.filter(h => S.sel.has(h.i));
      // без X-Ray — лише видимі отвори (перевірка, чи не закриті іншою деталлю; під час обертання не рахуємо)
      if (!S.viewer.style.xray && show.length) show = S.dragging ? [] : show.filter(h => holeVisible(h));
      if (show.length && show.length < 6000) {
        g.lineWidth = 1.3 * dpr;
        show.forEach(h => {
          if (S.hidden.has(h.i)) return;
          const a = norm3(h.a), t = norm3(Math.abs(a[0]) < 0.9 ? cross3(a, [1, 0, 0]) : cross3(a, [0, 1, 0])), b = cross3(a, t), r = h.d / 2;
          g.beginPath();
          for (let k = 0; k <= 16; k++) {
            const u = k / 16 * Math.PI * 2, q = [h.c[0] + (t[0] * Math.cos(u) + b[0] * Math.sin(u)) * r, h.c[1] + (t[1] * Math.cos(u) + b[1] * Math.sin(u)) * r, h.c[2] + (t[2] * Math.cos(u) + b[2] * Math.sin(u)) * r];
            const s = P(h.i, q); k ? g.lineTo(s[0], s[1]) : g.moveTo(s[0], s[1]);
          }
          g.strokeStyle = h.thr ? '#d6336c' : '#1f6feb'; g.stroke();
        });
      }
    }
    if (S.dims) drawDims(g, dark);
    drawMapHole(g);
    // лінійка
    const drawM = (a, b, live) => {
      const A = P(a.i, a.q), B = P(b.i, b.q);
      g.strokeStyle = '#f7941d'; g.lineWidth = 2 * dpr; g.setLineDash(live ? [6 * dpr, 4 * dpr] : []);
      g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); g.stroke(); g.setLineDash([]);
      [A, B].forEach(s => { g.fillStyle = '#f7941d'; g.beginPath(); g.arc(s[0], s[1], 3.5 * dpr, 0, 7); g.fill(); });
      const wa = S.viewer.xf(a.i, a.q), wb = S.viewer.xf(b.i, b.q), d = sub3(wb, wa), L = Math.hypot(d[0], d[1], d[2]);
      const txt = mm(L) + ' мм', sub = 'ΔX ' + mm(Math.abs(d[0])) + '  ΔY ' + mm(Math.abs(d[1])) + '  ΔZ ' + mm(Math.abs(d[2]));
      label(g, (A[0] + B[0]) / 2, (A[1] + B[1]) / 2 - 12 * dpr, txt, sub, dark);
    };
    S.meas.forEach(m => drawM(m.a, m.b));
    if (S.tool === 'ruler' && S.mp && S.hover) drawM(S.mp, S.hover, true);
    if (S.tool === 'ruler' && S.hover) {
      const s = P(S.hover.i, S.hover.q);
      g.strokeStyle = S.hover.snap ? '#2b8a3e' : '#f7941d'; g.lineWidth = 2 * dpr;
      g.beginPath(); if (S.hover.snap) g.rect(s[0] - 5 * dpr, s[1] - 5 * dpr, 10 * dpr, 10 * dpr); else g.arc(s[0], s[1], 5 * dpr, 0, 7); g.stroke();
    }
  }
  // Отвір, вибраний на карті / в таблиці, — у 3D: кільце й хрестик (координати карти → світ через систему деталі).
  function drawMapHole(g) {
    if (S.hlHole == null || !S.mapPid || !$('map').classList.contains('show')) return;
    const m = S.model.maps[S.mapPid], i = S.pidIdx[S.mapPid], h = m && m.holes && m.holes[S.hlHole], f = m && m.fr;
    if (!h || !f || i == null) return;
    const W3 = (x, y, z) => [0, 1, 2].map(a => f.o[a] + f.u[a] * x + f.v[a] * y - f.n[a] * z);
    const c = W3(+h.x, +h.y, +h.z || 0);
    const ax = h.kind === 'edge' ? (h.side === 'left' || h.side === 'right' ? f.u : f.v) : f.n;
    const t = norm3(Math.abs(ax[0]) < 0.9 ? cross3(ax, [1, 0, 0]) : cross3(ax, [0, 1, 0])), b = cross3(ax, t), r = Math.max(+h.d / 2, 2);
    g.strokeStyle = '#f7941d'; g.lineWidth = 3 * dpr; g.beginPath();
    for (let k = 0; k <= 24; k++) { const u = k / 24 * Math.PI * 2, q = [0, 1, 2].map(a => c[a] + (t[a] * Math.cos(u) + b[a] * Math.sin(u)) * r); const s = P(i, q); k ? g.lineTo(s[0], s[1]) : g.moveTo(s[0], s[1]); }
    g.stroke();
    const s = P(i, c), R = 16 * dpr; g.lineWidth = 1.5 * dpr; g.beginPath();
    g.moveTo(s[0] - R, s[1]); g.lineTo(s[0] - R / 3, s[1]); g.moveTo(s[0] + R / 3, s[1]); g.lineTo(s[0] + R, s[1]);
    g.moveTo(s[0], s[1] - R); g.lineTo(s[0], s[1] - R / 3); g.moveTo(s[0], s[1] + R / 3); g.lineTo(s[0], s[1] + R); g.stroke();
  }
  function holeVisible(h) {
    const v = S.viewer, key = [v.cam.yaw, v.cam.pitch, v.cam.scale, v.cam.target.join(), v.cam.ortho, W, H, S.exK, S.exMode, S.hidden.size, v.style.hideHw].join('|');
    if (S.hvKey !== key) { S.hvKey = key; S.hv = new Map(); }
    if (S.hv.has(h)) return S.hv.get(h);
    const s = P(h.i, h.c), pk = v.pick(W, H, s[0], s[1]);
    // видно, якщо найближча до глядача поверхня в цій точці — та сама площина, де отвір (а не інша деталь чи протилежна пласть)
    const ok = !pk || Math.abs(dot3(sub3(v.xf(h.i, h.c), v.xf(pk.i, pk.q)), v.eyeDir())) < 1.5;
    S.hv.set(h, ok); return ok;
  }
  function label(g, x, y, t, sub, dark) {
    g.font = '600 ' + (13 * dpr) + 'px Segoe UI, Arial, sans-serif';
    const w1 = g.measureText(t).width; g.font = (11 * dpr) + 'px Segoe UI, Arial, sans-serif';
    const w2 = sub ? g.measureText(sub).width : 0, w = Math.max(w1, w2) + 12 * dpr, h = (sub ? 34 : 20) * dpr;
    g.fillStyle = dark ? 'rgba(35,40,49,.94)' : 'rgba(255,255,255,.94)'; g.strokeStyle = '#f7941d'; g.lineWidth = 1 * dpr;
    g.beginPath(); g.rect(x - w / 2, y - h / 2, w, h); g.fill(); g.stroke();
    g.fillStyle = dark ? '#fff' : '#111'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '600 ' + (13 * dpr) + 'px Segoe UI, Arial, sans-serif'; g.fillText(t, x, y - (sub ? 7 * dpr : 0));
    if (sub) { g.font = (11 * dpr) + 'px Segoe UI, Arial, sans-serif'; g.fillStyle = dark ? '#aab' : '#555'; g.fillText(sub, x, y + 9 * dpr); }
    g.textAlign = 'start'; g.textBaseline = 'alphabetic';
  }
  // Ординатні розміри в ортовиді: від лівого/нижнього краю видимих деталей до країв кожної деталі.
  function drawDims(g, dark) {
    const v = S.viewer;
    if (!v.cam.ortho || S.view === 'iso' || !S.view) { hint('Ординатні розміри — в ортовидах: Спереду, Зверху, Зліва…'); return; }
    hint('');
    const r = cross3(v.upDir(), v.eyeDir()), u = v.upDir(), pr = proj();
    const xs = [], ys = []; let mnR = Infinity, mxR = -Infinity, mnU = Infinity, mxU = -Infinity;
    v.parts.forEach((p, i) => {
      if (S.hidden.has(i) || (p.hw && v.style.hideHw)) return;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let k = 0; k < 8; k++) { const q = v.xf(i, [(k & 1 ? p.max : p.min)[0], (k & 2 ? p.max : p.min)[1], (k & 4 ? p.max : p.min)[2]]); const a = dot3(q, r), b = dot3(q, u); a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
      if (!p.hw) { xs.push(a0, a1); ys.push(b0, b1); }
      mnR = Math.min(mnR, a0); mxR = Math.max(mxR, a1); mnU = Math.min(mnU, b0); mxU = Math.max(mxU, b1);
    });
    if (!isFinite(mnR)) return;
    const c = v.cam.target, cr = dot3(c, r), cu = dot3(c, u), d = v.eyeDir();
    const W3 = (a, b) => { const base = [c[0] - r[0] * cr - u[0] * cu, c[1] - r[1] * cr - u[1] * cu, c[2] - r[2] * cr - u[2] * cu]; return pr([base[0] + r[0] * a + u[0] * b + d[0] * 0, base[1] + r[1] * a + u[1] * b, base[2] + r[2] * a + u[2] * b]); };
    const uniq = (a) => { a.sort((p, q) => p - q); const o = []; a.forEach(x => { if (!o.length || x - o[o.length - 1] > 0.5) o.push(x); }); return o; };
    const ink = dark ? '#cfd5df' : '#333';
    g.strokeStyle = ink; g.fillStyle = ink; g.lineWidth = 1 * dpr; g.font = (11 * dpr) + 'px Segoe UI, Arial, sans-serif';
    // по горизонталі — під моделлю
    const yb = W3(mnR, mnU)[1] + 26 * dpr;
    let last = -1e9;
    g.beginPath(); g.moveTo(W3(mnR, mnU)[0], yb); g.lineTo(W3(mxR, mnU)[0], yb); g.stroke();
    uniq(xs).forEach(x => {
      const s = W3(x, mnU); g.beginPath(); g.moveTo(s[0], yb - 4 * dpr); g.lineTo(s[0], yb + 4 * dpr); g.stroke();
      if (s[0] - last > 15 * dpr) { g.save(); g.translate(s[0] + 4 * dpr, yb + 7 * dpr); g.rotate(Math.PI / 2); g.fillText(mm(x - mnR), 0, 0); g.restore(); last = s[0]; }
    });
    // по вертикалі — ліворуч
    const xl = W3(mnR, mnU)[0] - 26 * dpr;
    last = 1e9;
    g.beginPath(); g.moveTo(xl, W3(mnR, mnU)[1]); g.lineTo(xl, W3(mnR, mxU)[1]); g.stroke();
    g.textAlign = 'right';
    uniq(ys).forEach(y => {
      const s = W3(mnR, y); g.beginPath(); g.moveTo(xl - 4 * dpr, s[1]); g.lineTo(xl + 4 * dpr, s[1]); g.stroke();
      if (last - s[1] > 14 * dpr) { g.fillText(mm(y - mnU), xl - 7 * dpr, s[1] + 4 * dpr); last = s[1]; }
    });
    g.textAlign = 'start';
    // габарит
    const top = W3(mnR, mxU), rt = W3(mxR, mxU);
    label(g, (top[0] + rt[0]) / 2, top[1] - 22 * dpr, mm(mxR - mnR) + ' × ' + mm(mxU - mnU) + ' мм', '', dark);
  }

  // ---------------------------------------------------------------- лінійка: точка з прилипанням до вершин
  function snapAt(sx, sy) {
    const v = S.viewer, h = v.pick(W, H, sx, sy); if (!h) return null;
    const p = v.parts[h.i], pr = proj(); let best = null, bd = (14 * dpr) ** 2;
    (p.verts || []).forEach(q => { const s = pr(v.xf(h.i, q)), d = (s[0] - sx) ** 2 + (s[1] - sy) ** 2; if (d < bd) { bd = d; best = q; } });
    return best ? { i: h.i, q: best, snap: true } : { i: h.i, q: h.q, snap: false };
  }

  // ---------------------------------------------------------------- миша й дотик
  (function () {
    const st = $('stage'), pts = new Map(); let g0 = null, lastTap = 0, hovT = 0;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr]; };
    st.addEventListener('contextmenu', (e) => e.preventDefault());
    st.addEventListener('pointerdown', (e) => {
      if (e.target !== cv && e.target !== st) return;
      st.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, pos(e));
      S.dragging = true;
      if (pts.size === 1) g0 = { x: e.clientX, y: e.clientY, t: Date.now(), btn: e.button, pan: e.button === 1 || e.button === 2 || e.shiftKey, moved: 0 };
      else if (g0) { g0.moved = 99; g0.pinch = null; }
    });
    st.addEventListener('pointermove', (e) => {
      const v = S.viewer; if (!v) return;
      if (!pts.has(e.pointerId)) {
        if (S.tool === 'ruler' && e.pointerType === 'mouse') { const p = pos(e); cancelAnimationFrame(hovT); hovT = requestAnimationFrame(() => { S.hover = snapAt(p[0], p[1]); need(); }); }
        return;
      }
      const prev = pts.get(e.pointerId), p = pos(e); pts.set(e.pointerId, p);
      if (g0) g0.moved += Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (g0.pinch) { zoomAt(m[0], m[1], g0.pinch.d / d); v.pan(m[0] - g0.pinch.m[0], m[1] - g0.pinch.m[1], H); }
        g0.pinch = { d, m }; need(); return;
      }
      if (g0 && g0.moved < 4 * dpr) return;
      const dx = (p[0] - prev[0]) / dpr, dy = (p[1] - prev[1]) / dpr;
      if (g0 && g0.pan) v.pan(dx * dpr, dy * dpr, H);
      else { v.orbit(dx, dy); if (S.view !== null) { S.view = null; [...$('views').querySelectorAll('[data-v]')].forEach(b => b.classList.remove('on')); } }
      need();
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      const p = pts.get(e.pointerId); pts.delete(e.pointerId);
      if (!pts.size) { S.dragging = false; need(); }
      if (pts.size || !g0) return;
      const tap = g0.moved < 6 * dpr && Date.now() - g0.t < 600 && g0.btn === 0;
      const add = e.ctrlKey || e.metaKey;
      g0 = null;
      if (!tap) return;
      const now = Date.now(), dbl = now - lastTap < 320; lastTap = now;
      if (S.tool === 'ruler') {
        const s = snapAt(p[0], p[1]); if (!s) return;
        if (!S.mp) S.mp = s; else { S.meas.push({ a: S.mp, b: s }); S.mp = null; }
        S.hover = s; need(); return;
      }
      const h = S.viewer.pick(W, H, p[0], p[1]);
      if (dbl && h) { fitParts([h.i]); return; }
      if (h) select([h.i], add, 'view'); else if (!add) { S.sel.clear(); syncSel('view'); }
    };
    st.addEventListener('pointerup', up); st.addEventListener('pointercancel', up);
    st.addEventListener('wheel', (e) => { e.preventDefault(); const p = pos(e); zoomAt(p[0], p[1], Math.pow(1.0015, e.deltaY * (e.deltaMode ? 30 : 1))); need(); }, { passive: false });
  })();
  // масштаб навколо точки під курсором
  function zoomAt(sx, sy, f) {
    const v = S.viewer, k0 = 2 * v.cam.scale / H;
    v.zoom(f);
    const k1 = 2 * v.cam.scale / H, u = v.upDir(), r = cross3(u, v.eyeDir()), dx = sx - W / 2, dy = sy - H / 2, d = k0 - k1;
    v.cam.target = [0, 1, 2].map(a => v.cam.target[a] + (r[a] * dx - u[a] * dy) * d);
  }

  // ---------------------------------------------------------------- кнопки
  $('views').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) setView(b.dataset.v); });
  $('bOrtho').addEventListener('click', () => { S.viewer.cam.ortho = !S.viewer.cam.ortho; $('bOrtho').classList.toggle('on', !S.viewer.cam.ortho); fitAll(); });
  $('bShot').addEventListener('click', () => {
    frame();
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    g.fillStyle = getComputedStyle($('stage')).backgroundColor || '#fff'; g.fillRect(0, 0, W, H);
    g.drawImage(cv, 0, 0); g.drawImage(ov, 0, 0);
    const a = document.createElement('a'); a.download = ((S.man && S.man.model) || 'модель').replace(/[\\/:*?"<>|]/g, ' ') + '.png';
    a.href = c.toDataURL('image/png'); document.body.appendChild(a); a.click(); a.remove();
  });
  $('bFit').addEventListener('click', () => { if (S.sel.size) fitParts([...S.sel]); else fitAll(); });
  $('tools').addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) setMode(b.dataset.m); });
  $('bXray').addEventListener('click', () => { const v = S.viewer; v.style.xray = !v.style.xray; v.style.xrayAlpha = 0.3; $('bXray').classList.toggle('on', v.style.xray); need(); });
  $('bHw').addEventListener('click', () => { const v = S.viewer; v.style.hideHw = !v.style.hideHw; $('bHw').classList.toggle('on', v.style.hideHw); need(); });
  $('ex').addEventListener('input', () => { S.exK = +$('ex').value / 100; setExplode(); });
  $('ex').addEventListener('change', () => fitAll()); // відпустили повзунок — вписати рознесену модель
  $('bExMode').addEventListener('click', () => { if (S.exOnly) S.exOnly = null; else S.exMode = S.exMode === 'parts' ? 'modules' : 'parts'; setExplode(); });
  $('bRuler').addEventListener('click', () => {
    S.tool = S.tool === 'ruler' ? null : 'ruler'; S.mp = null; S.hover = null;
    $('bRuler').classList.toggle('on', S.tool === 'ruler');
    hint(S.tool === 'ruler' ? 'Лінійка: торкніться двох точок (прилипає до вершин). Скинути виміри — червона кнопка поруч.' : '');
    need();
  });
  $('bClear').addEventListener('click', () => { S.meas = []; S.mp = null; S.hover = null; need(); });
  $('bBands').addEventListener('click', () => {
    const v = S.viewer; v.style.bands = v.style.bands === false; $('bBands').classList.toggle('on', v.style.bands);
    try { localStorage.setItem('vkw_bands', v.style.bands ? '1' : '0'); } catch (e) { /* немає сховища */ }
    need();
  });
  $('bDims').addEventListener('click', () => { S.dims = !S.dims; $('bDims').classList.toggle('on', S.dims); if (!S.dims) hint(''); else if (S.view === 'iso' || !S.view) setView('front'); need(); });
  $('bHoles').addEventListener('click', () => { S.holes3d = !S.holes3d; $('bHoles').classList.toggle('on', S.holes3d); if (!(S.holes || []).length) toast('У пакеті немає отворів'); need(); });
  $('bShowAll').addEventListener('click', () => { setHidden(S.parts.map((_, i) => i), false); S.exOnly = null; setExplode(); fitAll(); });
  // Масштаб списків (специфікація, дерево, присадка): два пальці на телефоні / планшеті, Ctrl + колесо на комп'ютері.
  // Сторінка сама не масштабується (так 3D не «їде»), тому масштабуємо вміст панелі.
  document.querySelectorAll('.pane').forEach(pane => {
    const body = pane.id === 'p-tree' ? $('tree') : pane.firstElementChild, key = 'vkw_zoom_' + pane.id;
    let z = 1; try { z = +localStorage.getItem(key) || 1; } catch (e) { /* немає сховища */ }
    const apply = (nz, cx, cy) => {
      nz = Math.max(0.6, Math.min(3, nz));
      const r = pane.getBoundingClientRect(), ax = (cx == null ? r.width / 2 : cx - r.left), ay = (cy == null ? 0 : cy - r.top);
      const fx = (pane.scrollLeft + ax) / z, fy = (pane.scrollTop + ay) / z; // точка під пальцями лишається на місці
      z = nz; body.style.zoom = z;
      pane.scrollLeft = fx * z - ax; pane.scrollTop = fy * z - ay;
      try { localStorage.setItem(key, String(z)); } catch (e) { /* немає сховища */ }
    };
    if (z !== 1) body.style.zoom = z;
    let t0 = null;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    pane.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { t0 = { d: dist(e.touches), z }; e.preventDefault(); } }, { passive: false });
    pane.addEventListener('touchmove', (e) => {
      if (!t0 || e.touches.length !== 2) return;
      e.preventDefault();
      apply(t0.z * dist(e.touches) / t0.d, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
    }, { passive: false });
    pane.addEventListener('touchend', (e) => { if (e.touches.length < 2) t0 = null; });
    // Safari (iPhone / iPad) — власні події жесту
    pane.addEventListener('gesturestart', (e) => { e.preventDefault(); t0 = t0 || { d: 1, z, g: true }; }, { passive: false });
    pane.addEventListener('gesturechange', (e) => { e.preventDefault(); if (t0 && t0.g) apply(t0.z * e.scale, e.clientX, e.clientY); }, { passive: false });
    pane.addEventListener('gestureend', () => { if (t0 && t0.g) t0 = null; });
    pane.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); apply(z * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX, e.clientY); }, { passive: false });
    pane.addEventListener('dblclick', (e) => { if (e.target === pane) apply(1); });
  });
  $('bSide').addEventListener('click', () => { $('side').classList.toggle('closed'); need(); });
  (function () { // ширина панелі — перетягуванням правого краю
    const g = $('grip'); let x0 = 0, w0 = 0;
    try { const w = +localStorage.getItem('vkw_side'); if (w >= 240 && innerWidth > 820) $('side').style.width = w + 'px'; } catch (e) { /* немає сховища */ }
    g.addEventListener('pointerdown', (e) => { x0 = e.clientX; w0 = $('side').offsetWidth; g.setPointerCapture(e.pointerId); g.classList.add('on'); });
    g.addEventListener('pointermove', (e) => { if (!g.classList.contains('on')) return; $('side').style.width = Math.max(240, Math.min(innerWidth * 0.7, w0 + e.clientX - x0)) + 'px'; need(); });
    g.addEventListener('pointerup', () => { g.classList.remove('on'); try { localStorage.setItem('vkw_side', $('side').offsetWidth); } catch (e) { /* немає сховища */ } });
  })();
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]'); if (!b) return; S.tab = b.dataset.t;
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === 'p-' + S.tab));
  });
  $('bTheme').addEventListener('click', () => { document.body.classList.toggle('dark'); try { localStorage.setItem('vkw_theme', document.body.classList.contains('dark') ? 'dark' : 'light'); } catch (e) { /* немає сховища */ } applyTheme(); });
  $('bFull').addEventListener('click', () => { if (document.fullscreenElement) document.exitFullscreen(); else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen(); });
  $('bShare').addEventListener('click', () => {
    if (document.getElementById('vkv-data') || location.protocol === 'file:') { toast('Це офлайн-файл: надішліть сам файл HTML'); return; }
    const url = location.href;
    if (navigator.share) navigator.share({ title: document.title, url }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => toast('Посилання скопійовано'));
  });
  const pickFile = () => $('file').click();
  $('bOpen').addEventListener('click', pickFile); $('stOpen').addEventListener('click', pickFile);
  $('file').addEventListener('change', () => { const f = $('file').files[0]; if (f) readFile(f); $('file').value = ''; });
  function readFile(f) { f.arrayBuffer().then(b => loadBuf(b, f.name)).catch(e => startMsg('Не вдалося відкрити файл', e.message || String(e), true)); }
  let dragN = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragN++; $('drop').classList.add('show'); });
  window.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('drop').classList.remove('show'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; $('drop').classList.remove('show'); const f = e.dataTransfer.files[0]; if (f) readFile(f); });
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'Escape') {
      if ($('map').classList.contains('show')) { $('mClose').click(); return; }
      if (S.mp || S.meas.length) { S.mp = null; S.meas = []; need(); return; }
      if (S.tool) { $('bRuler').click(); return; }
      S.sel.clear(); syncSel();
    }
    if (e.key === 'f' || e.key === 'F') $('bFit').click();
    if (e.key === 'h' || e.key === 'H') { if (S.sel.size) { setHidden([...S.sel], true); S.sel.clear(); syncSel(); } }
  });

  // тема: збережена або системна
  try { const t = localStorage.getItem('vkw_theme'); if (t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches)) document.body.classList.add('dark'); } catch (e) { /* немає сховища */ }
  if (innerWidth <= 820) $('side').classList.add('closed');
  // офлайн (PWA): лише на сайті, не в одному HTML-файлі
  // в офлайн-HTML поруч немає help.html — ведемо на сайт переглядача
  if (document.getElementById('vkv-data') || location.protocol === 'file:') $('bHelp').href = 'https://po4ta906.github.io/vk-ar/viewer/help.html#viewer';
  window.VKWeb = { version: APP_VERSION, S, loadBuf };
  const go = () => {
    if ('serviceWorker' in navigator && location.protocol === 'https:' && !document.getElementById('vkv-data')) navigator.serviceWorker.register('sw.js').catch(() => {});
    boot();
  };
  // пакет в одному HTML лежить після скриптів — чекаємо, поки сторінка дочитається
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
