/* VK Веб-переглядач (на основі переглядача VK Exploded View) — власний WebGL-переглядач моделі.
 * Автор: Валерій Кузнєцов
 * Грані (з відступом глибини) + ребра товстими лініями в екранному просторі,
 * режими Ч/Б · Колір · X-ray, ортографічна та перспективна камери, рознесення деталей.
 * Координати — міліметри, вісь Z — вгору (як у SketchUp).
 */
(function (global) {
  'use strict';

  // ------------------------------------------------------------------ математика (column-major)
  const M = {
    ident() { return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]; },
    mul(a, b) {
      const o = new Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
        let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
      return o;
    },
    ortho(l, r, b, t, n, f) {
      return [2/(r-l),0,0,0, 0,2/(t-b),0,0, 0,0,-2/(f-n),0, -(r+l)/(r-l),-(t+b)/(t-b),-(f+n)/(f-n),1];
    },
    persp(fovy, asp, n, f) {
      const t = 1 / Math.tan(fovy / 2);
      return [t/asp,0,0,0, 0,t,0,0, 0,0,(f+n)/(n-f),-1, 0,0,2*f*n/(n-f),0];
    },
    lookAt(e, c, u) {
      let z = norm(sub(e, c)), x = norm(cross(u, z)), y = cross(z, x);
      return [x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0, -dot(x,e),-dot(y,e),-dot(z,e),1];
    },
    apply(m, p) {
      const x = p[0], y = p[1], z = p[2];
      const w = m[3]*x + m[7]*y + m[11]*z + m[15];
      return [(m[0]*x + m[4]*y + m[8]*z + m[12]) / w, (m[1]*x + m[5]*y + m[9]*z + m[13]) / w, (m[2]*x + m[6]*y + m[10]*z + m[14]) / w];
    }
  };
  function sub(a, b) { return [a[0]-b[0], a[1]-b[1], a[2]-b[2]]; }
  function add(a, b) { return [a[0]+b[0], a[1]+b[1], a[2]+b[2]]; }
  function scl(a, s) { return [a[0]*s, a[1]*s, a[2]*s]; }
  function dot(a, b) { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }
  function cross(a, b) { return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]; }
  function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0]/l, a[1]/l, a[2]/l]; }
  const D2R = Math.PI / 180;
  // Матриця повороту (по стовпцях, як у GLSL mat3) навколо одиничної осі u на кут a
  function rotMat(u, a) {
    const c = Math.cos(a), s = Math.sin(a), t = 1 - c, [x, y, z] = u;
    return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c];
  }

  // Стандартні види: [yaw, pitch] у градусах. Front — погляд з −Y.
  const VIEWS = {
    iso:    [-45, 35.264], front: [-90, 0], back: [90, 0], left: [180, 0], right: [0, 0],
    top:    [-90, 90], bottom: [-90, -90]
  };

  // ------------------------------------------------------------------ шейдери
  const VS_FACE = `
    attribute vec3 aPos; attribute vec3 aNrm; attribute vec3 aUV; varying vec3 vUV;
    uniform mat4 uMVP; uniform vec3 uOff; uniform mat3 uR; uniform vec3 uPiv;
    varying vec3 vN; varying vec3 vP;
    void main(){ vN = uR * aNrm; vP = aPos; vUV = aUV; gl_Position = uMVP * vec4(uR * (aPos - uPiv) + uPiv + uOff, 1.0); }`;
  const FS_FACE = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec3 vN; varying vec3 vP; uniform vec3 uColor; uniform float uAlpha; uniform vec3 uLight; uniform float uFlat;
    varying vec3 vUV; uniform sampler2D uTex; uniform float uUseTex;
    uniform vec3 uCap; uniform float uHatch; uniform vec3 uHatchCol; uniform float uHatchStep;
    uniform vec3 uHA; uniform vec3 uHB; uniform float uHOn;
    uniform vec4 uClips[6]; uniform float uNClip; uniform vec3 uCutA[4]; uniform vec3 uCutB[4]; uniform float uNCut;
    float clipped(vec3 p, float tol) {
      for (int i = 0; i < 6; i++) { if (float(i) >= uNClip) break; if (dot(p, uClips[i].xyz) > uClips[i].w + tol) return 1.0; }
      for (int i = 0; i < 4; i++) { if (float(i) >= uNCut) break; if (all(greaterThan(p, uCutA[i] + tol)) && all(lessThan(p, uCutB[i] - tol))) return 1.0; }
      return 0.0;
    }
    // Штриховка перерізу в екранних координатах (крок — у пікселях кадру): 1 — 45°, 2 — 135°, 3 — перехресна,
    // 4 — горизонтальна, 5 — крапки, 6 — скло (короткі похилі штрихи), 7 — дерево (похила + рідша зустрічна)
    float hatchMask() {
      if (uHatch < 0.5) return 0.0;
      vec2 f = gl_FragCoord.xy; float s = max(3.0, uHatchStep); float w = max(1.0, s * 0.11);
      float a = step(mod(f.x + f.y, s), w), b = step(mod(f.x - f.y + 4096.0, s), w);
      if (uHatch < 1.5) return a;
      if (uHatch < 2.5) return b;
      if (uHatch < 3.5) return max(a, b);
      if (uHatch < 4.5) return step(mod(f.y, s), w);
      if (uHatch < 5.5) { vec2 q = mod(f, s) - s * 0.5; return step(length(q), w * 0.9 + 0.4); }
      if (uHatch < 6.5) return a * step(mod(f.x - f.y + 4096.0, s * 3.0), s * 1.1);
      return max(a, step(mod(f.x - f.y + 4096.0, s * 3.0), w));
    }
    void main(){
      float uClipOn = uNClip + uNCut;
      if (uClipOn > 0.5 && clipped(vP, 0.0) > 0.5) discard;
      if (uHOn > 0.5 && all(greaterThan(vP, uHA)) && all(lessThan(vP, uHB))) discard; // кріплення всередині своєї деталі
      // Розріз: крізь розрізану деталь видно її внутрішні (тильні) грані — фарбуємо їх як площину перерізу.
      if (uClipOn > 0.5 && !gl_FrontFacing) { gl_FragColor = vec4(mix(uCap, uHatchCol, hatchMask()), uAlpha); return; }
      float d = abs(dot(normalize(vN), uLight));
      float s = mix(0.55 + 0.45 * d, 1.0, uFlat);
      vec3 base = (uUseTex > 0.5 && vUV.z > 0.5) ? texture2D(uTex, vUV.xy).rgb : uColor;
      gl_FragColor = vec4(base * s, uAlpha);
    }`;
  // Товсті лінії: кожен відрізок — прямокутник, розширений у екранних координатах.
  const VS_LINE = `
    attribute vec3 aA; attribute vec3 aB; attribute vec2 aQ; // aQ.x: 0 — кінець A, 1 — B; aQ.y: бік −1/+1
    uniform mat4 uMVP; uniform vec3 uOff; uniform mat3 uR; uniform vec3 uPiv; uniform vec2 uView; uniform float uWidth; uniform float uZBias;
    varying vec3 vP;
    void main(){
      vP = aQ.x < 0.5 ? aA : aB;
      vec4 a = uMVP * vec4(uR * (aA - uPiv) + uPiv + uOff, 1.0);
      vec4 b = uMVP * vec4(uR * (aB - uPiv) + uPiv + uOff, 1.0);
      vec2 sa = a.xy / a.w * uView, sb = b.xy / b.w * uView;
      vec2 dir = sb - sa; float l = length(dir);
      dir = l > 1e-6 ? dir / l : vec2(1.0, 0.0);
      vec2 n = vec2(-dir.y, dir.x);
      vec4 p = aQ.x < 0.5 ? a : b;
      vec2 ext = (n * aQ.y + dir * (aQ.x < 0.5 ? -1.0 : 1.0) * 0.5) * uWidth * 0.5;
      p.xy += ext / uView * p.w;
      p.z -= uZBias / p.w; // зсув ребра до камери — сталий у мм на будь-якій відстані (орто: p.w = 1)
      gl_Position = p;
    }`;
  const FS_LINE = `#ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    uniform vec4 uColor; varying vec3 vP;
    uniform vec3 uHA; uniform vec3 uHB; uniform float uHOn;
    uniform vec4 uClips[6]; uniform float uNClip; uniform vec3 uCutA[4]; uniform vec3 uCutB[4]; uniform float uNCut;
    float clipped(vec3 p, float tol) {
      for (int i = 0; i < 6; i++) { if (float(i) >= uNClip) break; if (dot(p, uClips[i].xyz) > uClips[i].w + tol) return 1.0; }
      for (int i = 0; i < 4; i++) { if (float(i) >= uNCut) break; if (all(greaterThan(p, uCutA[i] + tol)) && all(lessThan(p, uCutB[i] - tol))) return 1.0; }
      return 0.0;
    }
    void main(){ if (uNClip + uNCut > 0.5 && clipped(vP, 0.01) > 0.5) discard;
      if (uHOn > 0.5 && all(greaterThan(vP, uHA)) && all(lessThan(vP, uHB))) discard;
      gl_FragColor = uColor; }`;

  function compile(gl, vs, fs) {
    const mk = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const loc = {};
    const na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < na; i++) { const a = gl.getActiveAttrib(p, i); loc[a.name] = gl.getAttribLocation(p, a.name); }
    const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < nu; i++) { const u = gl.getActiveUniform(p, i); loc[u.name] = gl.getUniformLocation(p, u.name); }
    return { p, loc };
  }

  function hexRGB(h) {
    const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
    if (!m) return [0.85, 0.83, 0.79];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // ------------------------------------------------------------------ переглядач
  class Viewer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: true, premultipliedAlpha: false, alpha: true });
      if (!gl) throw new Error('WebGL недоступний');
      this.gl = gl;
      this.face = compile(gl, VS_FACE, FS_FACE);
      this.line = compile(gl, VS_LINE, FS_LINE);
      this.ext32 = gl.getExtension('OES_element_index_uint');
      this.parts = [];
      this.modules = [];
      this.offsets = [];
      this.cam = { yaw: VIEWS.iso[0], pitch: VIEWS.iso[1], target: [0, 0, 0], scale: 1000, ortho: true };
      this.style = { mode: 'bw', xray: false, edge: 1.0, alpha: 1.0, hideHw: false };
      this.explode = { k: 0, kx: 1, ky: 1, kz: 1, modules: false, corpus: false, hw: 'explode' };
    }

    // data: { modules:[{name}], parts:[{m, t:[...], e:[...], c:[x,y,z], size:[w,h,d], color, hw, ...}] }
    setGeometry(data) {
      const gl = this.gl;
      this.parts.forEach(p => { p.vb && gl.deleteBuffer(p.vb); p.lb && gl.deleteBuffer(p.lb); p.ub && gl.deleteBuffer(p.ub); (p.eb || []).forEach(x => gl.deleteBuffer(x.b)); });
      this.setTextures((data && data.textures) || {});
      this.modules = (data && data.modules) || [];
      this.parts = ((data && data.parts) || []).map((src, i) => {
        let t = src.t || [];
        const nTri = t.length / 9;
        // Узгодити обхід трикутників (дзеркальні екземпляри, вивернуті грані): об'єм має бути додатним.
        let vol = 0;
        for (let k = 0; k < t.length; k += 9) {
          vol += t[k] * (t[k+4] * t[k+8] - t[k+5] * t[k+7]) - t[k+1] * (t[k+3] * t[k+8] - t[k+5] * t[k+6]) + t[k+2] * (t[k+3] * t[k+7] - t[k+4] * t[k+6]);
        }
        if (vol < 0) {
          t = t.slice();
          for (let k = 0; k < t.length; k += 9) for (let j = 0; j < 3; j++) { const x = t[k+3+j]; t[k+3+j] = t[k+6+j]; t[k+6+j] = x; }
        }
        const vbuf = new Float32Array(nTri * 18); // pos + normal на вершину
        for (let k = 0; k < nTri; k++) {
          const o = k * 9;
          const a = [t[o], t[o+1], t[o+2]], b = [t[o+3], t[o+4], t[o+5]], c = [t[o+6], t[o+7], t[o+8]];
          const n = norm(cross(sub(b, a), sub(c, a)));
          [a, b, c].forEach((p, j) => { vbuf.set([p[0], p[1], p[2], n[0], n[1], n[2]], k * 18 + j * 6); });
        }
        const e = src.e || [];
        const nSeg = e.length / 6;
        const lbuf = new Float32Array(nSeg * 6 * 8); // 6 вершин × (A3 + B3 + Q2)
        const Q = [[0,-1],[1,-1],[1,1],[0,-1],[1,1],[0,1]];
        for (let k = 0; k < nSeg; k++) {
          const o = k * 6;
          for (let j = 0; j < 6; j++) {
            lbuf.set([e[o], e[o+1], e[o+2], e[o+3], e[o+4], e[o+5], Q[j][0], Q[j][1]], (k * 6 + j) * 8);
          }
        }
        const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, vbuf, gl.STATIC_DRAW);
        // UV текстури (u, v, 1 — грань із текстурою деталі; 0, 0, 0 — без), порядок вершин — як у трикутників
        let ub = null;
        if (src.tx && src.uv && src.uv.length === nTri * 9) {
          const uv = new Float32Array(src.uv);
          if (vol < 0) for (let k = 0; k < uv.length; k += 9) for (let j = 0; j < 3; j++) { const x = uv[k+3+j]; uv[k+3+j] = uv[k+6+j]; uv[k+6+j] = x; }
          ub = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ub); gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
        }
        const lb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, lb); gl.bufferData(gl.ARRAY_BUFFER, lbuf, gl.STATIC_DRAW);
        // Кромки з крайкою — окремі буфери, малюються кольором крайки поверх граней.
        const eb = (src.ebt || []).filter(x => x.t && x.t.length).map(x => {
          const n = x.t.length / 9, buf = new Float32Array(n * 18);
          for (let k = 0; k < n; k++) {
            const o = k * 9, a = [x.t[o], x.t[o+1], x.t[o+2]];
            let b = [x.t[o+3], x.t[o+4], x.t[o+5]], c = [x.t[o+6], x.t[o+7], x.t[o+8]];
            if (vol < 0) [b, c] = [c, b];
            const nn = norm(cross(sub(b, a), sub(c, a)));
            [a, b, c].forEach((p, j) => buf.set([p[0], p[1], p[2], nn[0], nn[1], nn[2]], k * 18 + j * 6));
          }
          const bb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bb); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
          return { b: bb, nv: n * 3, rgb: hexRGB(x.c || '#2f9e57') };
        });
        // Унікальні вершини деталі — для прилипання ручних розмірів.
        const seen = new Set(), verts = [];
        for (let k = 0; k < t.length; k += 3) {
          const key = Math.round(t[k] * 2) + ',' + Math.round(t[k + 1] * 2) + ',' + Math.round(t[k + 2] * 2);
          if (!seen.has(key)) { seen.add(key); verts.push([t[k], t[k + 1], t[k + 2]]); }
        }
        const size = src.size || [0, 0, 0], c0 = src.c || [0, 0, 0];
        return {
          i, src, vb, lb, eb, ub, tx: ub ? src.tx : null, tri: t, nv: nTri * 3, nl: nSeg * 6, rgb: hexRGB(src.color), alpha: (src.alpha > 0 && src.alpha < 1) ? +src.alpha : 1, hw: !!src.hw, m: src.m || 0, verts,
          c: c0, min: sub(c0, scl(size, 0.5)), max: add(c0, scl(size, 0.5))
        };
      });
      this.computeOffsets();
    }

    // ------------------------------------------------ текстури
    // map: { назва матеріалу: data:-URL }. Картинка перекладається в квадрат степеня двійки (≤ 1024) —
    // так у WebGL 1 працює повторення плиток (REPEAT) і mip-рівні.
    setTextures(map) {
      const gl = this.gl;
      this.tex = this.tex || {};
      Object.keys(map).forEach(k => {
        const url = map[k], old = this.tex[k];
        if (old && old.url === url) return;
        if (old && old.t) gl.deleteTexture(old.t);
        const rec = { url, t: null, ready: false };
        this.tex[k] = rec;
        const img = new Image();
        img.onload = () => {
          if (this.tex[k] !== rec) return;
          const pot = n => Math.min(1024, Math.pow(2, Math.round(Math.log2(Math.max(2, n)))));
          const cv = document.createElement('canvas'); cv.width = pot(img.naturalWidth); cv.height = pot(img.naturalHeight);
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); // v SketchUp рахується знизу
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, cv);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.generateMipmap(gl.TEXTURE_2D);
          rec.t = t; rec.ready = true;
          if (this.onTexture) this.onTexture(k);
        };
        img.src = url;
      });
    }
    texturesPending() { return Object.values(this.tex || {}).some(r => !r.ready); }

    // ------------------------------------------------ рознесення
    setExplode(ex) { Object.assign(this.explode, ex || {}); this.computeOffsets(); }

    computeOffsets() {
      const ex = this.explode, P = this.parts;
      const box = (list) => {
        const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        list.forEach(p => { for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], p.min[a]); mx[a] = Math.max(mx[a], p.max[a]); } });
        return { mn, mx, c: [(mn[0]+mx[0])/2, (mn[1]+mx[1])/2, (mn[2]+mx[2])/2] };
      };
      const all = box(P);
      const byMod = {};
      P.forEach(p => { (byMod[p.m] = byMod[p.m] || []).push(p); });
      const mbox = {};
      Object.keys(byMod).forEach(m => { mbox[m] = box(byMod[m]); });
      const nMods = Object.keys(byMod).length;
      const k = ex.k, mulv = (v) => [v[0] * k * ex.kx, v[1] * k * ex.ky, v[2] * k * ex.kz];
      const tol = 2.0; // мм — деталь торкається габариту модуля
      this.offsets = P.map(p => {
        const mb = mbox[p.m];
        let off = [0, 0, 0];
        const modOff = nMods > 1 && !ex.only ? mulv(sub(mb.c, all.c)) : [0, 0, 0];
        if (ex.modules) {
          off = nMods > 1 ? modOff : mulv(sub(p.c, mb.c));
        } else {
          let partOff = mulv(sub(p.c, mb.c));
          if (ex.only && !ex.only.has(p.m)) partOff = [0, 0, 0]; // рознесення лише вибраних модулів
          if (ex.corpus) {
            const outer = [0, 1, 2].some(a => p.min[a] - mb.mn[a] < tol || mb.mx[a] - p.max[a] < tol);
            if (!outer) partOff = [0, 0, 0];
          }
          off = add(partOff, modOff);
        }
        return off;
      });
      // Ручні зсуви деталей (інструмент «Вибір» → стрілки гізмо). Фурнітура й кріплення далі йдуть за своєю деталлю.
      const mv = ex.moves || {};
      P.forEach((p, i) => { if (mv[i] && !p.hw && !p.src.fastener) this.offsets[i] = add(this.offsets[i], mv[i]); });
      // Кріплення з отворів завжди тримається своєї деталі (або лишається на місці).
      P.forEach((p, i) => {
        if (!p.src.fastener) return;
        const h = p.src.follow;
        this.offsets[i] = (ex.hw !== 'stay' && h != null && this.offsets[h] && !P[h].hw) ? this.offsets[h].slice() : [0, 0, 0];
      });
      // 3D-фурнітура: розлітається / на місці / за своєю деталлю
      if (ex.hw !== 'explode') {
        P.forEach((p, i) => {
          if (!p.hw || p.src.fastener) return;
          if (ex.hw === 'stay') { this.offsets[i] = [0, 0, 0]; return; }
          let best = -1, bd = Infinity;
          P.forEach((q, j) => {
            if (q.hw || q.m !== p.m) return;
            let d = 0;
            for (let a = 0; a < 3; a++) { const v = Math.max(q.min[a] - p.c[a], 0, p.c[a] - q.max[a]); d += v * v; }
            if (d < bd) { bd = d; best = j; }
          });
          this.offsets[i] = best >= 0 ? this.offsets[best].slice() : [0, 0, 0];
        });
      }
      P.forEach((p, i) => { if (mv[i] && (p.hw || p.src.fastener)) this.offsets[i] = add(this.offsets[i], mv[i]); });
      // Відчинені фасади: поворот навколо петель (розпашні) або зсув (висувні, розсувні). Фурнітура «за деталлю»
      // й кріплення з отворів повертаються разом із фасадом.
      this.rots = {};
      const op = ex.open || {}, done = {};
      Object.keys(op).forEach(k => {
        const i = +k, o = op[k]; if (!P[i]) return;
        const R = o.ang ? { R: rotMat(norm(sub(o.b, o.a)), o.ang * D2R), piv: o.a } : null;
        [i].concat(o.w || []).forEach(j => {
          if (!P[j] || (j !== i && op[j]) || done[j]) return; done[j] = 1;
          if (R) this.rots[j] = R;
          if (o.t) this.offsets[j] = add(this.offsets[j], o.t);
        });
      });
      if (Object.keys(op).length) P.forEach((p, i) => {
        if (op[i] || done[i]) return;
        let host = null;
        if (p.src.fastener) host = p.src.follow;
        else if (p.hw && ex.hw !== 'stay') { // найближча деталь — як для «за деталлю»
          let bd = Infinity; P.forEach((q, j) => { if (q.hw || q.m !== p.m) return; let d = 0; for (let a = 0; a < 3; a++) { const v = Math.max(q.min[a] - p.c[a], 0, p.c[a] - q.max[a]); d += v * v; } if (d < bd) { bd = d; host = j; } });
          if (bd > 1) host = null; // фурнітура не на самому фасаді
        }
        if (host != null && op[host]) { if (this.rots[host]) this.rots[i] = this.rots[host]; if (op[host].t) this.offsets[i] = add(this.offsets[i], op[host].t); }
      });
    }
    // Точка деталі i (координати моделі) у поточному положенні: поворот фасаду + рознесення / зсуви.
    xf(i, q) {
      const r = this.rots && this.rots[i], o = this.offsets[i] || [0, 0, 0];
      if (!r) return [q[0] + o[0], q[1] + o[1], q[2] + o[2]];
      const d = sub(q, r.piv), R = r.R;
      return [R[0] * d[0] + R[3] * d[1] + R[6] * d[2] + r.piv[0] + o[0], R[1] * d[0] + R[4] * d[1] + R[7] * d[2] + r.piv[1] + o[1], R[2] * d[0] + R[5] * d[1] + R[8] * d[2] + r.piv[2] + o[2]];
    }
    // Кріплення (шуруп, конфірмат…) усередині своєї деталі не видно — відкидаємо цю частину. Інакше при
    // віддаленні (зсув глибини граней росте з розміром пікселя) кінчики шурупів «проступають» на лицьовому боці.
    hostBox(i) {
      if (!this._hostClip) return null;
      const p = this.parts[i], f = p && p.src && p.src.fastener ? p.src.follow : null;
      const h = f != null ? this.parts[f] : null;
      if (!h || !h.min || (this.rots && (this.rots[i] || this.rots[f]))) return null;
      const t = 0.3;
      return [h.min.map(v => v + t), h.max.map(v => v - t)];
    }
    setXf(loc, i) {
      const gl = this.gl, r = this.rots && this.rots[i];
      if (loc.uHOn) { const hb = this.hostBox(i); gl.uniform1f(loc.uHOn, hb ? 1 : 0); if (hb) { gl.uniform3fv(loc.uHA, hb[0]); gl.uniform3fv(loc.uHB, hb[1]); } }
      gl.uniform3fv(loc.uOff, this.offsets[i] || [0, 0, 0]);
      if (loc.uR) gl.uniformMatrix3fv(loc.uR, false, new Float32Array(r ? r.R : [1, 0, 0, 0, 1, 0, 0, 0, 1]));
      if (loc.uPiv) gl.uniform3fv(loc.uPiv, r ? r.piv : [0, 0, 0]);
    }
    // Головна нормаль деталі (площина панелі): напрям, у якому найбільша площа граней.
    partNormal(i) {
      const p = this.parts[i]; if (!p || !p.tri) return null;
      if (p._pn) return p._pn;
      const acc = {}, t = p.tri;
      for (let k = 0; k < t.length; k += 9) {
        const c = cross([t[k + 3] - t[k], t[k + 4] - t[k + 1], t[k + 5] - t[k + 2]], [t[k + 6] - t[k], t[k + 7] - t[k + 1], t[k + 8] - t[k + 2]]);
        const a = Math.hypot(c[0], c[1], c[2]); if (a < 1e-9) continue;
        let n = [c[0] / a, c[1] / a, c[2] / a]; const m = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
        if (n[m] < 0) n = n.map(v => -v);
        const key = n.map(v => Math.round(v * 20)).join(',');
        const e = acc[key] || (acc[key] = { a: 0, n: [0, 0, 0] }); e.a += a; e.n = e.n.map((v, j) => v + n[j] * a);
      }
      let best = null; Object.values(acc).forEach(e => { if (!best || e.a > best.a) best = e; });
      return (p._pn = best ? norm(best.n) : null);
    }
    // Контур перерізу: відрізки, де площини розрізу (і грані вирізів) перетинають деталі. Координати — без рознесення.
    sectionSegments() {
      const st = this.style, planes = [];
      (st.clips || []).forEach(c => planes.push({ n: c.n, d: c.d }));
      (st.cutBoxes || []).forEach(b => { for (let a = 0; a < 3; a++) { const n = [0, 0, 0]; n[a] = 1; planes.push({ n, d: b.min[a], box: b, a }); planes.push({ n, d: b.max[a], box: b, a }); } });
      if (!planes.length) return [];
      const out = [], tol = 0.6;
      const inBox = (q, pl) => { for (let a = 0; a < 3; a++) if (a !== pl.a && (q[a] < pl.box.min[a] - tol || q[a] > pl.box.max[a] + tol)) return false; return true; };
      this.parts.forEach((p, i) => {
        if (!this.partVisible(i) || !p.tri) return;
        const t = p.tri;
        planes.forEach(pl => {
          const [nx, ny, nz] = pl.n, d = pl.d;
          if (pl.box) { const a = pl.a; if (p.max[a] < d - tol || p.min[a] > d + tol) return; } else { // швидке відсіювання за габаритом
            let lo = Infinity, hi = -Infinity; for (let c = 0; c < 8; c++) { const x = (c & 1 ? p.max : p.min)[0], y = (c & 2 ? p.max : p.min)[1], z = (c & 4 ? p.max : p.min)[2]; const v = nx * x + ny * y + nz * z; lo = Math.min(lo, v); hi = Math.max(hi, v); }
            if (hi < d || lo > d) return;
          }
          for (let k = 0; k < t.length; k += 9) {
            const P = [[t[k], t[k + 1], t[k + 2]], [t[k + 3], t[k + 4], t[k + 5]], [t[k + 6], t[k + 7], t[k + 8]]];
            const s0 = P.map(q => nx * q[0] + ny * q[1] + nz * q[2] - d);
            const pts = [];
            for (let e = 0; e < 3; e++) { const a0 = s0[e], b0 = s0[(e + 1) % 3]; if ((a0 > 0) !== (b0 > 0)) { const f = a0 / (a0 - b0), A = P[e], B = P[(e + 1) % 3]; pts.push([A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f, A[2] + (B[2] - A[2]) * f]); } }
            if (pts.length !== 2) continue;
            // обрізати відрізок: інші площини розрізу; для грані вирізу — межі вирізу по інших осях
            const A = pts[0], B = pts[1], D = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
            let t0 = 0, t1 = 1;
            for (const c of st.clips || []) { if (c.n === pl.n && c.d === pl.d) continue; const fa = c.n[0] * A[0] + c.n[1] * A[1] + c.n[2] * A[2] - c.d - 0.5, fd = c.n[0] * D[0] + c.n[1] * D[1] + c.n[2] * D[2];
              if (Math.abs(fd) < 1e-9) { if (fa > 0) { t1 = -1; break; } continue; } const tt = -fa / fd; if (fd > 0) t1 = Math.min(t1, tt); else t0 = Math.max(t0, tt); }
            if (pl.box) for (let ax = 0; ax < 3; ax++) { if (ax === pl.a) continue; const lo = pl.box.min[ax] - tol, hi = pl.box.max[ax] + tol;
              if (Math.abs(D[ax]) < 1e-9) { if (A[ax] < lo || A[ax] > hi) { t1 = -1; break; } continue; }
              let ta = (lo - A[ax]) / D[ax], tb = (hi - A[ax]) / D[ax]; if (ta > tb) [ta, tb] = [tb, ta]; t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); }
            if (t1 - t0 < 1e-4) continue;
            const a2 = [A[0] + D[0] * t0, A[1] + D[1] * t0, A[2] + D[2] * t0], b2 = [A[0] + D[0] * t1, A[1] + D[1] * t1, A[2] + D[2] * t1];
            const m = [(a2[0] + b2[0]) / 2, (a2[1] + b2[1]) / 2, (a2[2] + b2[2]) / 2];
            if (!pl.box && !this.keepPt(m)) continue;
            if (pl.box) { let inside = false; for (const b of st.cutBoxes || []) { if (b === pl.box) continue; if (m[0] > b.min[0] && m[0] < b.max[0] && m[1] > b.min[1] && m[1] < b.max[1] && m[2] > b.min[2] && m[2] < b.max[2]) { inside = true; break; } } if (inside) continue; }
            out.push({ i, a: a2, b: b2 });
          }
        });
      });
      return out;
    }
    // Точка моделі (без рознесення) не зрізана площинами / вирізами?
    keepPt(q) {
      const st = this.style;
      for (const c of st.clips || []) if (c.n[0] * q[0] + c.n[1] * q[1] + c.n[2] * q[2] > c.d + 0.5) return false;
      for (const b of st.cutBoxes || []) if (q[0] > b.min[0] && q[0] < b.max[0] && q[1] > b.min[1] && q[1] < b.max[1] && q[2] > b.min[2] && q[2] < b.max[2]) return false;
      return true;
    }
    partVisible(i) { const p = this.parts[i], st = this.style; return !!p && !(p.hw && st.hideHw) && !(st.hidden && st.hidden.has(i)); }
    // Деталь під точкою (sx, sy) кадру w×h: найближча до камери видима (з урахуванням розрізу) — { i } або null.
    pick(w, h, sx, sy) {
      const m = this.mvp(w / h), st = this.style, cl = st.clips || [], cu = st.cutBoxes || [];
      const pr = (x, y, z) => {
        const X = m[0] * x + m[4] * y + m[8] * z + m[12], Y = m[1] * x + m[5] * y + m[9] * z + m[13], Z = m[2] * x + m[6] * y + m[10] * z + m[14], W = m[3] * x + m[7] * y + m[11] * z + m[15];
        return [(X / W + 1) / 2 * w, (1 - Y / W) / 2 * h, Z / W];
      };
      const keep = (q) => {
        for (const c of cl) if (c.n[0] * q[0] + c.n[1] * q[1] + c.n[2] * q[2] > c.d + 0.01) return false;
        for (const b of cu) if (q[0] > b.min[0] && q[0] < b.max[0] && q[1] > b.min[1] && q[1] < b.max[1] && q[2] > b.min[2] && q[2] < b.max[2]) return false;
        return true;
      };
      let best = null, bz = Infinity;
      this.parts.forEach((p, i) => {
        if ((p.hw && st.hideHw) || (st.hidden && st.hidden.has(i)) || !p.tri || !p.tri.length) return;
        const o = this.offsets[i] || [0, 0, 0];
        // швидке відсіювання за габаритом
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const X = (q) => this.xf(i, q); void o;
        for (let a = 0; a < 8; a++) { const w3 = X([(a & 1 ? p.max : p.min)[0], (a & 2 ? p.max : p.min)[1], (a & 4 ? p.max : p.min)[2]]), q = pr(w3[0], w3[1], w3[2]); x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
        if (sx < x0 - 1 || sx > x1 + 1 || sy < y0 - 1 || sy > y1 + 1) return;
        const t = p.tri;
        for (let k = 0; k < t.length; k += 9) {
          const wa = X([t[k], t[k + 1], t[k + 2]]), wb = X([t[k + 3], t[k + 4], t[k + 5]]), wc = X([t[k + 6], t[k + 7], t[k + 8]]);
          const A = pr(wa[0], wa[1], wa[2]), B = pr(wb[0], wb[1], wb[2]), C = pr(wc[0], wc[1], wc[2]);
          const d = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]); if (Math.abs(d) < 1e-9) continue;
          const u = ((B[1] - C[1]) * (sx - C[0]) + (C[0] - B[0]) * (sy - C[1])) / d, v = ((C[1] - A[1]) * (sx - C[0]) + (A[0] - C[0]) * (sy - C[1])) / d, ww = 1 - u - v;
          if (u < -1e-4 || v < -1e-4 || ww < -1e-4) continue;
          const z = u * A[2] + v * B[2] + ww * C[2]; if (z >= bz || z < -1) continue;
          const q = [u * t[k] + v * t[k + 3] + ww * t[k + 6], u * t[k + 1] + v * t[k + 4] + ww * t[k + 7], u * t[k + 2] + v * t[k + 5] + ww * t[k + 8]];
          if (!keep(q)) continue;
          const n = cross([t[k + 3] - t[k], t[k + 4] - t[k + 1], t[k + 5] - t[k + 2]], [t[k + 6] - t[k], t[k + 7] - t[k + 1], t[k + 8] - t[k + 2]]);
          bz = z; best = { i, z, q, n: norm(n) };
        }
      });
      return best;
    }

    // ------------------------------------------------ камера
    setView(name) {
      const v = VIEWS[name]; if (!v) return;
      this.cam.yaw = v[0]; this.cam.pitch = v[1];
    }
    eyeDir() {
      const y = this.cam.yaw * D2R, p = this.cam.pitch * D2R;
      return [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), Math.sin(p)];
    }
    upDir() {
      const y = this.cam.yaw * D2R, p = this.cam.pitch * D2R;
      return [-Math.sin(p) * Math.cos(y), -Math.sin(p) * Math.sin(y), Math.cos(p)];
    }
    viewMatrix() {
      const d = this.eyeDir(), dist = this.cam.ortho ? 100000 : this.perspDist();
      return M.lookAt(add(this.cam.target, scl(d, dist)), this.cam.target, this.upDir());
    }
    // cam.dist / cam.fov — тимчасове перевизначення (лупа: та сама відстань, вужчий кут).
    perspDist() { return this.cam.dist || this.cam.scale / Math.tan(15 * D2R); }
    // Радіус сфери навколо цілі камери, що вміщує всі (рознесені) деталі — для тісних near/far.
    // Тісний діапазон глибини потрібен, щоб ребра за гранями не «просвічували».
    depthRadius() {
      const t = this.cam.target; let r = 10;
      this.corners(true).forEach(c => { r = Math.max(r, Math.hypot(c[0] - t[0], c[1] - t[1], c[2] - t[2])); });
      return r * 1.05 + 10;
    }
    // Зсув ліній до камери в кліп-просторі. Перспектива: Δz_ndc·w = 2·near·k, тобто ребро «піднято» на k·відстань
    // (k = 0,2 %: 2 мм на метр). Орто: ~0,5 мм. Раніше зсув був сталою часткою глибини — при наближенні він ставав десятками мм,
    // і ребра фурнітури за фасадом «просвічували».
    lineZBias(aspect) {
      if (this.cam.ortho) { const R = this.depthRadius(); return 2 * 0.5 / (2 * R); }
      this.projMatrix(aspect);
      return 2 * this._near * 0.8; // ≈0,8 мм у світі: ребра фурнітури за фасадом (≥ 5 мм) не просвічують і здалеку
    }
    projMatrix(aspect) {
      const s = this.cam.scale, R = this.depthRadius();
      if (this.cam.ortho) return M.ortho(-s * aspect, s * aspect, -s, s, 100000 - R, 100000 + R);
      const d = this.perspDist();
      // Ближня межа — за найближчою до камери деталлю (а не за сферою навколо цілі): коли камера
      // підходить близько, точності глибини вистачає, і фурнітура не «просвічує» крізь фасади.
      let near = Math.max(d - R, d * 0.02, 1);
      const zs = this.viewDepths();
      if (zs) near = Math.max(near, zs[0] * 0.9);
      const far = zs ? Math.min(d + R, zs[1] * 1.05 + 10) : d + R;
      this._near = near;
      return M.persp(this.cam.fov || 30 * D2R, aspect, near, Math.max(far, near * 1.01 + 1));
    }
    mvp(aspect) { return M.mul(this.projMatrix(aspect), this.viewMatrix()); }
    // Найближча й найдальша глибина кутів деталей (у напрямку погляду); null — камера всередині габаритів.
    viewDepths() {
      const V = this.viewMatrix(); let mn = Infinity, mx = -Infinity;
      this.corners(true).forEach(c => { const z = -(V[2] * c[0] + V[6] * c[1] + V[10] * c[2] + V[14]); if (z < mn) mn = z; if (z > mx) mx = z; });
      return isFinite(mn) && mn > 1 ? [mn, mx] : null;
    }

    // Кути габаритів усіх (рознесених) деталей.
    // Габарит моделі без рознесення (мм).
    modelBox() {
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      this.parts.forEach(p => { for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], p.min[a]); mx[a] = Math.max(mx[a], p.max[a]); } });
      return isFinite(mn[0]) ? { min: mn, max: mx } : { min: [0, 0, 0], max: [0, 0, 0] };
    }
    // Габарит деталі з урахуванням розрізу (null — деталь повністю відрізана).
    box(p) {
      if (this.style.hidden && this.style.hidden.has(p.i)) return null;
      const cl = this.style.clips;
      if (!cl || !cl.length) return p;
      const mn = p.min.slice(), mx = p.max.slice();
      for (const sec of cl) {
        const k = sec.n.findIndex(x => x !== 0), sg = sec.n[k], lim = sec.d / sg;
        if (sg > 0) { if (mn[k] >= lim - 0.01) return null; mx[k] = Math.min(mx[k], lim); }
        else { if (mx[k] <= lim + 0.01) return null; mn[k] = Math.max(mn[k], lim); }
      }
      return { min: mn, max: mx };
    }
    // Передати площини розрізу й вирізи в шейдер програми prog.
    setClipUniforms(prog) {
      const gl = this.gl, st = this.style, cl = (st.clips || []).slice(0, 6), cu = (st.cutBoxes || []).slice(0, 4);
      const l = prog.loc;
      gl.uniform1f(l.uNClip, cl.length); gl.uniform1f(l.uNCut, cu.length);
      if (cl.length && l['uClips[0]']) { const a = new Float32Array(24); cl.forEach((c, i) => a.set([c.n[0], c.n[1], c.n[2], c.d], i * 4)); gl.uniform4fv(l['uClips[0]'], a); }
      if (cu.length && l['uCutA[0]']) { const a = new Float32Array(12), b = new Float32Array(12); cu.forEach((c, i) => { a.set(c.min, i * 3); b.set(c.max, i * 3); }); gl.uniform3fv(l['uCutA[0]'], a); gl.uniform3fv(l['uCutB[0]'], b); }
      return cl.length + cu.length > 0;
    }
    corners(includeHidden, noClip) {
      const out = [];
      this.parts.forEach((p0, i) => {
        if (!includeHidden && p0.hw && this.style.hideHw) return;
        if (this.style.hidden && this.style.hidden.has(i)) return;
        const p = noClip ? p0 : this.box(p0); if (!p) return;
        for (let k = 0; k < 8; k++) out.push(this.xf(i, [(k & 1 ? p.max[0] : p.min[0]), (k & 2 ? p.max[1] : p.min[1]), (k & 4 ? p.max[2] : p.min[2])]));
      });
      return out;
    }

    // Вписати модель у область w×h (з полями margin — частка).
    fit(w, h, margin) {
      const pts = this.corners(false, true); // вписування — за всією моделлю, без розрізу: вид не «стрибає» під час руху площин
      if (!pts.length) return;
      margin = margin == null ? 0.08 : margin;
      const d = this.eyeDir(), u = this.upDir(), r = cross(u, d);
      let minR = Infinity, maxR = -Infinity, minU = Infinity, maxU = -Infinity, sum = [0, 0, 0];
      pts.forEach(p => {
        const a = dot(p, r), b = dot(p, u);
        minR = Math.min(minR, a); maxR = Math.max(maxR, a); minU = Math.min(minU, b); maxU = Math.max(maxU, b);
        sum = add(sum, p);
      });
      const c = scl(sum, 1 / pts.length);
      const depth = dot(c, d);
      // Центр у площині екрана + глибина від середнього
      this.cam.target = add(add(scl(r, (minR + maxR) / 2), scl(u, (minU + maxU) / 2)), scl(d, depth));
      const aspect = w / h;
      const halfH = Math.max((maxU - minU) / 2, (maxR - minR) / 2 / aspect, 1);
      this.cam.scale = halfH / (1 - 2 * margin) * (this.cam.ortho ? 1 : 1.12);
    }

    orbit(dx, dy) {
      this.cam.yaw -= dx * 0.4;
      this.cam.pitch = Math.max(-89.9, Math.min(89.9, this.cam.pitch + dy * 0.4));
    }
    pan(dx, dy, h) {
      const k = 2 * this.cam.scale / h;
      const u = this.upDir(), r = cross(u, this.eyeDir());
      this.cam.target = add(this.cam.target, add(scl(r, -dx * k), scl(u, dy * k)));
    }
    zoom(f) { this.cam.scale = Math.max(1, this.cam.scale * f); }

    // Проєкція точки моделі (мм) у пікселі області w×h.
    projector(w, h) {
      const m = this.mvp(w / h);
      return (p) => { const q = M.apply(m, p); return [(q[0] + 1) / 2 * w, (1 - q[1]) / 2 * h, q[2]]; };
    }

    // Видимість деталей на виді: кадр «номерів» (кожна деталь — свій колір, без світла й ребер) у малий буфер,
    // читаємо пікселі. → { i: { n: пікселів, x, y — точка всередині видимої частини (у координатах w×h) } }.
    // Закриті іншими деталі мають n = 0 — виноски на них не ставимо; точку беремо на тому, що видно.
    visibility(w, h, maxSide) {
      const gl = this.gl, st = this.style, F = this.face;
      if (!this.parts.length || !w || !h) return {};
      const k = Math.min(1, (maxSide || 480) / Math.max(w, h)), sw = Math.max(8, Math.round(w * k)), sh = Math.max(8, Math.round(h * k));
      if (!this._vfb || this._vfb.w !== sw || this._vfb.h !== sh) {
        if (this._vfb) { gl.deleteFramebuffer(this._vfb.fb); gl.deleteTexture(this._vfb.tex); gl.deleteRenderbuffer(this._vfb.rb); }
        const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        const rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, sw, sh);
        const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
        this._vfb = { fb, tex, rb, w: sw, h: sh };
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._vfb.fb);
      gl.viewport(0, 0, sw, sh);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(F.p);
      gl.uniformMatrix4fv(F.loc.uMVP, false, new Float32Array(this.mvp(w / h)));
      gl.uniform1f(F.loc.uFlat, 1); gl.uniform1f(F.loc.uAlpha, 1);
      if (F.loc.uHatch) gl.uniform1f(F.loc.uHatch, 0);
      if (F.loc.uUseTex != null) gl.uniform1f(F.loc.uUseTex, 0);
      if (F.loc.aUV != null) { gl.disableVertexAttribArray(F.loc.aUV); gl.vertexAttrib3f(F.loc.aUV, 0, 0, 0); }
      const sec = this.setClipUniforms(F);
      gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.enableVertexAttribArray(F.loc.aPos); gl.enableVertexAttribArray(F.loc.aNrm);
      this.parts.forEach((p, i) => {
        if ((p.hw && st.hideHw) || (st.hidden && st.hidden.has(i)) || !p.nv) return;
        const id = i + 1, c = [(id & 255) / 255, ((id >> 8) & 255) / 255, ((id >> 16) & 255) / 255];
        this.setXf(F.loc, i);
        gl.uniform3fv(F.loc.uColor, c);
        if (sec) gl.uniform3fv(F.loc.uCap, c);
        gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
        gl.vertexAttribPointer(F.loc.aPos, 3, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(F.loc.aNrm, 3, gl.FLOAT, false, 24, 12);
        gl.drawArrays(gl.TRIANGLES, 0, p.nv);
      });
      const px = new Uint8Array(sw * sh * 4);
      gl.readPixels(0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.disableVertexAttribArray(F.loc.aPos); gl.disableVertexAttribArray(F.loc.aNrm);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const cv = this.canvas; gl.viewport(0, cv.height - h, w, h);
      // підрахунок: кількість пікселів, центр мас
      const acc = new Map(), idAt = new Int32Array(sw * sh);
      for (let r = 0; r < sh; r++) for (let x = 0; x < sw; x++) {
        const o = (r * sw + x) * 4; if (px[o + 3] < 128) continue;
        const id = px[o] + (px[o + 1] << 8) + (px[o + 2] << 16); if (!id) continue;
        idAt[r * sw + x] = id;
        const y = sh - 1 - r;
        let a = acc.get(id); if (!a) { a = { n: 0, sx: 0, sy: 0, x0: x, x1: x, y0: y, y1: y }; acc.set(id, a); }
        a.n++; a.sx += x; a.sy += y;
        if (x < a.x0) a.x0 = x; if (x > a.x1) a.x1 = x; if (y < a.y0) a.y0 = y; if (y > a.y1) a.y1 = y;
      }
      const out = {};
      acc.forEach((a, id) => {
        let cx = Math.round(a.sx / a.n), cy = Math.round(a.sy / a.n);
        const own = (x, y) => x >= 0 && y >= 0 && x < sw && y < sh && idAt[(sh - 1 - y) * sw + x] === id;
        if (!own(cx, cy)) { // центр мас поза деталлю (Г-подібна видима частина) — найближчий свій піксель
          let best = null, bd = Infinity;
          for (let y = a.y0; y <= a.y1; y++) for (let x = a.x0; x <= a.x1; x++) if (own(x, y)) { const d = (x - cx) ** 2 + (y - cy) ** 2; if (d < bd) { bd = d; best = [x, y]; } }
          if (best) { cx = best[0]; cy = best[1]; }
        }
        // відступити від краю: середнє своїх пікселів у квадраті 7×7 навколо
        let sx = 0, sy = 0, m = 0;
        for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (own(cx + dx, cy + dy)) { sx += cx + dx; sy += cy + dy; m++; }
        if (m) { cx = sx / m; cy = sy / m; }
        out[id - 1] = { n: a.n, frac: a.n / (sw * sh), x: (cx + 0.5) / k, y: (cy + 0.5) / k, bx: [a.x0 / k, a.y0 / k, (a.x1 + 1) / k, (a.y1 + 1) / k] };
      });
      return out;
    }

    anchors(w, h) {
      const pr = this.projector(w, h);
      return this.parts.map((p, i) => {
        const b = this.box(p); if (!b) return null;
        const c = b === p ? p.c : scl(add(b.min, b.max), 0.5);
        const q = pr(this.xf(i, c)); return { i, x: q[0], y: q[1], z: q[2], part: p };
      }).filter(Boolean);
    }

    screenBox(w, h) {
      const pr = this.projector(w, h);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      this.corners(false).forEach(p => { const q = pr(p); x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); });
      return { x0, y0, x1, y1 };
    }

    // ------------------------------------------------ рендер
    // scale — множник товщини ліній (для експорту з високою роздільністю).
    render(w, h, scale) {
      scale = scale || 1;
      const gl = this.gl, cv = this.canvas;
      // Полотно лише росте (кроками по 256 px) і не змінює розмір на кожен вид — менше навантаження на GPU.
      // Кадр малюється в лівий верхній кут полотна: брати його drawImage(canvas, 0, 0, w, h, …).
      if (cv.width < w || cv.height < h) { cv.width = Math.max(cv.width, Math.ceil(w / 256) * 256); cv.height = Math.max(cv.height, Math.ceil(h / 256) * 256); }
      gl.viewport(0, cv.height - h, w, h);
      gl.clearColor(1, 1, 1, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!this.parts.length) return;
      const mvp = this.mvp(w / h);
      const st = this.style, bw = st.mode === 'bw', xr = st.xray;
      const light = norm(add(this.eyeDir(), scl(this.upDir(), 0.6)));

      // Грані
      const F = this.face;
      gl.useProgram(F.p);
      gl.uniformMatrix4fv(F.loc.uMVP, false, new Float32Array(mvp));
      gl.uniform3fv(F.loc.uLight, light);
      gl.uniform1f(F.loc.uFlat, bw ? 1 : 0);
      const sec = this.setClipUniforms(F);
      // переріз: свій колір і штриховка (налаштування розділу «Розріз 3D»)
      const HATCH = { none: 0, d45: 1, d135: 2, cross: 3, horiz: 4, dots: 5, glass: 6, wood: 7 };
      const hexRgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return null; const n = parseInt(m[1], 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
      const capFixed = st.capMode === 'color' ? hexRgb(st.capColor) : st.capMode === 'white' ? [1, 1, 1] : null;
      if (F.loc.uHatch) { gl.uniform1f(F.loc.uHatch, sec ? (HATCH[st.hatch] || 0) : 0); gl.uniform3fv(F.loc.uHatchCol, hexRgb(st.hatchColor) || [0, 0, 0]); gl.uniform1f(F.loc.uHatchStep, st.hatchPx || 7 * scale); }
      const capOf = (p) => capFixed || (bw ? [0.8, 0.8, 0.8] : p.rgb.map(x => x * 0.72));
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(0.6, 1.0);
      const alpha = xr ? (st.xrayAlpha != null ? st.xrayAlpha : 0.35) : st.alpha;
      this._hostClip = !xr && alpha >= 1 && !sec;
      gl.enableVertexAttribArray(F.loc.aPos); gl.enableVertexAttribArray(F.loc.aNrm);
      const texOn = st.mode === 'tex' && F.loc.uUseTex != null;
      if (F.loc.uTex != null) gl.uniform1i(F.loc.uTex, 0);
      // Текстура деталі (режим «Текстури»): своя UV-розгортка й картинка матеріалу; інакше — колір.
      const useTex = (p) => {
        const rec = texOn && p.tx && p.ub && this.tex && this.tex[p.tx];
        if (F.loc.aUV == null) return;
        if (rec && rec.ready) {
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, rec.t);
          gl.uniform1f(F.loc.uUseTex, 1);
          gl.bindBuffer(gl.ARRAY_BUFFER, p.ub); gl.enableVertexAttribArray(F.loc.aUV);
          gl.vertexAttribPointer(F.loc.aUV, 3, gl.FLOAT, false, 12, 0);
        } else {
          if (F.loc.uUseTex != null) gl.uniform1f(F.loc.uUseTex, 0);
          gl.disableVertexAttribArray(F.loc.aUV); gl.vertexAttrib3f(F.loc.aUV, 0, 0, 0);
        }
      };
      // «Ігнорувати прозорість для 3D-фурнітури»: фурнітура малюється першою, непрозорою.
      const opaqueHw = alpha < 1 && st.hwOpaque;
      const drawParts = (pred) => this.parts.forEach((p, i) => {
        if (!pred(p) || (st.hidden && st.hidden.has(i))) return;
        this.setXf(F.loc, i);
        const isSel = st.sel && st.sel.has(i);
        gl.uniform3fv(F.loc.uColor, isSel ? (st.selColor || [0.98, 0.58, 0.16]) : (bw ? [1, 1, 1] : p.rgb));
        if (sec) gl.uniform3fv(F.loc.uCap, capOf(p));
        if (alpha < 1 && gl.isEnabled(gl.BLEND)) gl.uniform1f(F.loc.uAlpha, isSel ? Math.max(alpha, 0.85) : alpha); // вибрана деталь у X-Ray — щільніша
        if (isSel) { if (F.loc.uUseTex != null) gl.uniform1f(F.loc.uUseTex, 0); if (F.loc.aUV != null) { gl.disableVertexAttribArray(F.loc.aUV); gl.vertexAttrib3f(F.loc.aUV, 0, 0, 0); } }
        else useTex(p);
        gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
        gl.vertexAttribPointer(F.loc.aPos, 3, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(F.loc.aNrm, 3, gl.FLOAT, false, 24, 12);
        gl.drawArrays(gl.TRIANGLES, 0, p.nv);
      });
      if (opaqueHw) { gl.disable(gl.BLEND); gl.depthMask(true); gl.uniform1f(F.loc.uAlpha, 1); drawParts(p => p.hw && !st.hideHw); }
      if (alpha < 1) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      else { gl.disable(gl.BLEND); gl.depthMask(true); }
      gl.uniform1f(F.loc.uAlpha, alpha);
      // Прозорість без запису глибини залежить від порядку: дальня деталь, намальована після ближньої, «перекриває» її
      // (ближня ніби зникає). Тому прозорі деталі — від дальньої до ближньої, а в межах деталі — спершу тильні грані.
      const order = this.parts.map((p, i) => i);
      const transp = alpha < 1;
      if (transp) {
        // глибина деталі — найближча до глядача точка її габариту (за центром велика панель «вилазить» перед меншою)
        const ed = this.eyeDir(), dep = order.map(i => {
          const p = this.parts[i], o = this.offsets[i] || [0, 0, 0];
          if (!p.min || !p.max) return p.c ? dot(add(p.c, o), ed) : 0;
          let m = 0; for (let a = 0; a < 3; a++) m += (ed[a] >= 0 ? p.max[a] : p.min[a]) * ed[a] + o[a] * ed[a];
          return m;
        });
        order.sort((a, b) => dep[a] - dep[b]);
      }
      // Скло (прозорий матеріал деталі) — окремим проходом після непрозорих, без запису глибини, від дальнього
      const glassOn = !xr;
      const ed0 = this.eyeDir();
      const nearOf = (i) => { const p = this.parts[i], o = this.offsets[i] || [0, 0, 0]; if (!p.min) return 0; let m = 0; for (let a = 0; a < 3; a++) m += (ed0[a] >= 0 ? p.max[a] : p.min[a]) * ed0[a] + o[a] * ed0[a]; return m; };
      const glass = glassOn ? order.filter(i => this.parts[i].alpha < 1).sort((a, b) => nearOf(a) - nearOf(b)) : [];
      const isGlass = new Set(glass);
      const passes = transp && !sec ? [gl.FRONT, gl.BACK] : [null];
      const drawFace = (i, pp) => {
        const p = this.parts[i];
        this.setXf(F.loc, i);
        const isSel = st.sel && st.sel.has(i);
        gl.uniform3fv(F.loc.uColor, isSel ? (st.selColor || [0.98, 0.58, 0.16]) : (bw ? [1, 1, 1] : p.rgb));
        if (sec) gl.uniform3fv(F.loc.uCap, capOf(p));
        if (alpha < 1 && gl.isEnabled(gl.BLEND)) gl.uniform1f(F.loc.uAlpha, isSel ? Math.max(alpha, 0.85) : alpha); // вибрана деталь у X-Ray — щільніша
        if (isSel) { if (F.loc.uUseTex != null) gl.uniform1f(F.loc.uUseTex, 0); if (F.loc.aUV != null) { gl.disableVertexAttribArray(F.loc.aUV); gl.vertexAttrib3f(F.loc.aUV, 0, 0, 0); } }
        else useTex(p);
        gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
        gl.vertexAttribPointer(F.loc.aPos, 3, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(F.loc.aNrm, 3, gl.FLOAT, false, 24, 12);
        pp.forEach(cf => { if (cf) { gl.enable(gl.CULL_FACE); gl.cullFace(cf); } gl.drawArrays(gl.TRIANGLES, 0, p.nv); });
        gl.disable(gl.CULL_FACE);
      };
      order.forEach(i => {
        const p = this.parts[i];
        if ((p.hw && st.hideHw) || (st.hidden && st.hidden.has(i))) return;
        if (opaqueHw && p.hw) return;
        if (isGlass.has(i)) return;
        this.setXf(F.loc, i);
        const isSel = st.sel && st.sel.has(i);
        gl.uniform3fv(F.loc.uColor, isSel ? (st.selColor || [0.98, 0.58, 0.16]) : (bw ? [1, 1, 1] : p.rgb));
        if (sec) gl.uniform3fv(F.loc.uCap, capOf(p));
        if (alpha < 1 && gl.isEnabled(gl.BLEND)) gl.uniform1f(F.loc.uAlpha, isSel ? Math.max(alpha, 0.85) : alpha); // вибрана деталь у X-Ray — щільніша
        if (isSel) { if (F.loc.uUseTex != null) gl.uniform1f(F.loc.uUseTex, 0); if (F.loc.aUV != null) { gl.disableVertexAttribArray(F.loc.aUV); gl.vertexAttrib3f(F.loc.aUV, 0, 0, 0); } }
        else useTex(p);
        gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
        gl.vertexAttribPointer(F.loc.aPos, 3, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(F.loc.aNrm, 3, gl.FLOAT, false, 24, 12);
        passes.forEach(cf => {
          if (cf) { gl.enable(gl.CULL_FACE); gl.cullFace(cf); }
          gl.drawArrays(gl.TRIANGLES, 0, p.nv);
        });
      });
      gl.disable(gl.CULL_FACE);
      if (glass.length) {
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
        glass.forEach(i => {
          const p = this.parts[i];
          if ((p.hw && st.hideHw) || (st.hidden && st.hidden.has(i))) return;
          gl.uniform1f(F.loc.uAlpha, alpha * p.alpha * (bw ? 0.6 : 1));
          drawFace(i, sec ? [null] : [gl.FRONT, gl.BACK]);
        });
        gl.uniform1f(F.loc.uAlpha, alpha);
        if (alpha >= 1) { gl.disable(gl.BLEND); gl.depthMask(true); }
      }
      useTex({}); // кромки — кольором крайки
      if (st.bands !== false) {
        gl.polygonOffset(0.3, 0.3);
        this.parts.forEach((p, i) => {
          if (!p.eb || !p.eb.length || (p.hw && st.hideHw) || (st.hidden && st.hidden.has(i))) return;
          this.setXf(F.loc, i);
          p.eb.forEach(x => {
            gl.uniform3fv(F.loc.uColor, x.rgb);
            gl.bindBuffer(gl.ARRAY_BUFFER, x.b);
            gl.vertexAttribPointer(F.loc.aPos, 3, gl.FLOAT, false, 24, 0);
            gl.vertexAttribPointer(F.loc.aNrm, 3, gl.FLOAT, false, 24, 12);
            gl.drawArrays(gl.TRIANGLES, 0, x.nv);
          });
        });
      }
      // Прозорі деталі: глибину записуємо окремим проходом (без кольору) — щоб приховані ребра далі
      // малювати ослабленими пропорційно до прозорості, а не на повну (5 % прозорості ≠ «рентген»).
      const fadeHidden = transp && !xr;
      if (fadeHidden) {
        gl.disable(gl.BLEND); gl.colorMask(false, false, false, false); gl.depthMask(true); gl.polygonOffset(0.6, 1.0);
        order.forEach(i => {
          const p = this.parts[i];
          if ((p.hw && st.hideHw) || (st.hidden && st.hidden.has(i))) return;
          this.setXf(F.loc, i);
          gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
          gl.vertexAttribPointer(F.loc.aPos, 3, gl.FLOAT, false, 24, 0);
          gl.vertexAttribPointer(F.loc.aNrm, 3, gl.FLOAT, false, 24, 12);
          gl.drawArrays(gl.TRIANGLES, 0, p.nv);
        });
        gl.colorMask(true, true, true, true);
      }
      gl.disableVertexAttribArray(F.loc.aPos); gl.disableVertexAttribArray(F.loc.aNrm);
      if (F.loc.aUV != null) gl.disableVertexAttribArray(F.loc.aUV);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);

      // Ребра
      const L = this.line;
      gl.useProgram(L.p);
      gl.uniformMatrix4fv(L.loc.uMVP, false, new Float32Array(mvp));
      gl.uniform2f(L.loc.uView, w / 2, h / 2);
      gl.uniform1f(L.loc.uWidth, Math.max(1, st.edge * scale));
      if (L.loc.uZBias != null) gl.uniform1f(L.loc.uZBias, this.lineZBias(w / h));
      this.setClipUniforms(L);
      const lrgb = st.lineRgb || (bw ? [0, 0, 0] : [0.18, 0.18, 0.2]);
      gl.uniform4fv(L.loc.uColor, lrgb.concat([1]));
      if (xr) gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      ['aA', 'aB', 'aQ'].forEach(a => gl.enableVertexAttribArray(L.loc[a]));
      const drawEdges = () => {
      this.parts.forEach((p, i) => {
        if (!p.nl || (p.hw && st.hideHw) || (st.hidden && st.hidden.has(i))) return;
        this.setXf(L.loc, i);
        gl.bindBuffer(gl.ARRAY_BUFFER, p.lb);
        gl.vertexAttribPointer(L.loc.aA, 3, gl.FLOAT, false, 32, 0);
        gl.vertexAttribPointer(L.loc.aB, 3, gl.FLOAT, false, 32, 12);
        gl.vertexAttribPointer(L.loc.aQ, 2, gl.FLOAT, false, 32, 24);
        gl.drawArrays(gl.TRIANGLES, 0, p.nl);
      });
      // Контури тіл обертання (кріплення): дві твірні, перпендикулярні до напрямку погляду.
      if (!st.hideHw) {
        const eye = this.eyeDir(), seg = [];
        this.parts.forEach((p, i) => {
          const r = p.src.rev; if (!r || (st.hidden && st.hidden.has(i))) return;
          const hb = this.hostBox(i), ho = hb ? (this.offsets[p.src.follow] || [0, 0, 0]) : null;
          const inHost = (q) => hb && [0, 1, 2].every(a => q[a] > hb[0][a] + ho[a] && q[a] < hb[1][a] + ho[a]);
          const rr = this.rots && this.rots[i], o = this.offsets[i] || [0, 0, 0];
          let sd = cross(r.a, eye); const l = Math.hypot(sd[0], sd[1], sd[2]);
          if (l < 0.05) return; // дивимося вздовж осі — контур дає кільце
          sd = scl(sd, 1 / l);
          [1, -1].forEach(sg => {
            for (let k = 0; k + 1 < r.prof.length; k++) {
              const [r0, z0] = r.prof[k], [r1, z1] = r.prof[k + 1];
              const A0 = add(r.o, add(scl(r.a, z0), scl(sd, sg * r0))), B0 = add(r.o, add(scl(r.a, z1), scl(sd, sg * r1)));
              const A1 = rr ? this.xf(i, A0) : add(A0, o), B1 = rr ? this.xf(i, B0) : add(B0, o);
              if (inHost(A1) && inHost(B1)) continue;
              seg.push(A1, B1);
            }
          });
        });
        if (seg.length) {
          const Q = [[0,-1],[1,-1],[1,1],[0,-1],[1,1],[0,1]], n = seg.length / 2;
          const buf = new Float32Array(n * 6 * 8);
          for (let k = 0; k < n; k++) { const A = seg[2 * k], Bp = seg[2 * k + 1]; for (let j = 0; j < 6; j++) buf.set([A[0], A[1], A[2], Bp[0], Bp[1], Bp[2], Q[j][0], Q[j][1]], (k * 6 + j) * 8); }
          if (!this.silBuf) this.silBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, this.silBuf); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.DYNAMIC_DRAW);
          if (L.loc.uHOn) gl.uniform1f(L.loc.uHOn, 0);
          gl.uniform3fv(L.loc.uOff, [0, 0, 0]); if (L.loc.uR) gl.uniformMatrix3fv(L.loc.uR, false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1])); if (L.loc.uPiv) gl.uniform3fv(L.loc.uPiv, [0, 0, 0]);
          gl.vertexAttribPointer(L.loc.aA, 3, gl.FLOAT, false, 32, 0);
          gl.vertexAttribPointer(L.loc.aB, 3, gl.FLOAT, false, 32, 12);
          gl.vertexAttribPointer(L.loc.aQ, 2, gl.FLOAT, false, 32, 24);
          gl.drawArrays(gl.TRIANGLES, 0, n * 6);
        }
      }
      };
      drawEdges();
      if (fadeHidden) { // ребра за деталями — крізь прозорі грані, ослаблені
        gl.depthFunc(gl.GREATER); gl.depthMask(false);
        gl.uniform4fv(L.loc.uColor, lrgb.concat([Math.min(1, 1 - alpha)]));
        drawEdges();
        gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
      }
      ['aA', 'aB', 'aQ'].forEach(a => gl.disableVertexAttribArray(L.loc[a]));
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
    }
  }

  global.VKViewer = { Viewer, VIEWS };
})(window);
