// @ts-nocheck — motor/cena JS do Gravitu portados como estão (Fase 1).
// Mundo 3D — "Porcentagem sem conta" v3 (60s, roteiro do Juliano). SEM bonecos: numeros,
// blocos e setas sao os protagonistas (estilo matematica visual
// "corta e dobra": transformacao fisica vista acontecendo, conta
// feia virando bonita; sem copiar personagem/fala/cena de referencia).
// Motor proprio Gravitu (__seek(t)), fora do Nova. Um WebGLRenderer,
// texturas procedurais locais, particulas puras de t.
import * as THREE from "../../../../gravitu-engine/vendor/three.module.min.ts";

export function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (a, b, t) => { const u = clamp01((t - a) / (b - a)); return u * u * (3 - 2 * u); };
const easeOutBack = (u) => { u = clamp01(u); const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2); };
const easeInOut = (u) => { u = clamp01(u); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; };

const CYAN = 0x38bdf8, ORANGE = 0xf59e0b, GREEN = 0x34d399, YELLOW = 0xffd447;

function textSprite(text, { size = 150, color = "#ffffff", stroke = "#0b1226", w = 640, h = 256 } = {}) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.font = `900 ${size}px system-ui, sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = Math.max(10, size * 0.14); ctx.strokeStyle = stroke; ctx.lineJoin = "round";
  const lines = text.split("\n");
  lines.forEach((ln, i) => {
    const y = h / 2 + (i - (lines.length - 1) / 2) * size * 1.08;
    ctx.strokeText(ln, w / 2, y); ctx.fillStyle = color; ctx.fillText(ln, w / 2, y);
  });
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.userData.aspect = w / h;
  sp.userData.textOpts = { size, color, stroke, w, h };
  sp.userData.text = text;
  return sp;
}
export function setSpriteText(sp, text) {
  if (!sp || sp.userData.text === text) return;
  const { size, color, stroke, w, h } = sp.userData.textOpts;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.font = `900 ${size}px system-ui, sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = Math.max(10, size * 0.14); ctx.strokeStyle = stroke; ctx.lineJoin = "round";
  const lines = String(text).split("\n");
  lines.forEach((ln, i) => {
    const y = h / 2 + (i - (lines.length - 1) / 2) * size * 1.08;
    ctx.strokeText(ln, w / 2, y); ctx.fillStyle = color; ctx.fillText(ln, w / 2, y);
  });
  const old = sp.material.map;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  sp.material.map = tex; sp.material.needsUpdate = true;
  if (old) old.dispose();
  sp.userData.text = text;
}
const fmt = (n) => Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace(".", ",");
function setSprite(sp, height) { sp.scale.set(height * sp.userData.aspect, height, 1); }

export function createWorld(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setSize(1080, 1920, false);
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0a1830, 0.022);
  const camera = new THREE.PerspectiveCamera(42, 1080 / 1920, 0.1, 90);
  camera.position.set(0, 0.4, 10.5);

  scene.add(new THREE.HemisphereLight(0xbfdbfe, 0x1e293b, 1.15));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(-4, 6, 7); scene.add(sun);
  const glow = new THREE.PointLight(0x38bdf8, 30, 14, 1.7); glow.position.set(0, 0.6, 3.2); scene.add(glow);

  const sky = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { uTop: { value: new THREE.Color(0x071326) }, uMid: { value: new THREE.Color(0x0d2b52) }, uHor: { value: new THREE.Color(0x155e75) } },
    vertexShader: "varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
    fragmentShader: "varying vec3 vP; uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uHor; void main(){ float h=normalize(vP).y*0.5+0.5; vec3 c=mix(uHor,uMid,smoothstep(0.32,0.55,h)); c=mix(c,uTop,smoothstep(0.55,0.9,h)); gl_FragColor=vec4(c,1.0); }",
  }));
  scene.add(sky);

  const floorTexC = document.createElement("canvas"); floorTexC.width = floorTexC.height = 256;
  const fx = floorTexC.getContext("2d");
  fx.fillStyle = "#0b1e3d"; fx.fillRect(0, 0, 256, 256);
  fx.strokeStyle = "rgba(56,189,248,0.35)"; fx.lineWidth = 3; fx.strokeRect(0, 0, 256, 256);
  const floorTex = new THREE.CanvasTexture(floorTexC);
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping; floorTex.repeat.set(10, 10);
  floorTex.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(26, 26),
    new THREE.MeshLambertMaterial({ map: floorTex, transparent: true, opacity: 0.9 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -2.35; scene.add(floor);

  const rng = mulberry32(20261229);
  const glyphs = ["+", "%", "=", "÷", "×"];
  const parts = [];
  for (let i = 0; i < 26; i++) {
    const sp = textSprite(glyphs[i % glyphs.length], { size: 170, color: i % 3 ? "#7dd3fc" : "#fbbf24", w: 256, h: 256 });
    sp.material.opacity = 0.3;
    sp.userData.base = [(rng() - 0.5) * 7.5, (rng() - 0.5) * 6.4, -2.6 - rng() * 2.4];
    sp.userData.ph = rng() * Math.PI * 2;
    setSprite(sp, 0.34 + rng() * 0.3);
    scene.add(sp); parts.push(sp);
  }

  const mat = (color, emissive = 0x000000, ei = 0) => new THREE.MeshLambertMaterial({
    color, emissive, emissiveIntensity: ei, transparent: true,
  });

  // GRADE 10x10
  const grid = new THREE.Group(); scene.add(grid);
  const cells = [];
  const cellGeo = new THREE.BoxGeometry(0.205, 0.205, 0.205);
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) {
    const m = new THREE.Mesh(cellGeo, mat(0x155e75, CYAN, 0.25));
    m.position.set((c - 4.5) * 0.265, (4.5 - r) * 0.265, 0);
    m.userData = { r, c };
    grid.add(m); cells.push(m);
  }
  const frame = new THREE.Mesh(new THREE.BoxGeometry(2.86, 2.86, 0.06),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.16, depthWrite: false }));
  frame.position.z = -0.22; grid.add(frame);

  // SETAS
  function makeArrow(color = YELLOW) {
    const g = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.62, 12),
      new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.55, transparent: true }));
    shaft.rotation.z = Math.PI / 2; shaft.position.x = -0.16;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.38, 16),
      new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.55, transparent: true }));
    head.rotation.z = -Math.PI / 2; head.position.x = 0.34;
    g.add(shaft, head); g.userData.mats = [shaft.material, head.material];
    scene.add(g); return g;
  }
  const arrowA = makeArrow(YELLOW);
  const arrowB = makeArrow(0xfb7185);
  function setArrow(g, x, y, z, angle, scale, opacity) {
    g.position.set(x, y, z); g.rotation.z = angle;
    g.scale.setScalar(Math.max(0.001, scale));
    g.visible = opacity > 0.02;
    g.userData.mats.forEach((m) => { m.opacity = opacity; });
  }
  const hideArrow = (g) => setArrow(g, 0, 0, 0, 0, 0.001, 0);

  // BARRA 250
  const bar250 = new THREE.Group(); scene.add(bar250);
  const seg250 = [];
  for (let i = 0; i < 10; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.325, 0.82, 0.55),
      mat(i === 0 ? ORANGE : 0x1d6fb8, i === 0 ? ORANGE : CYAN, i === 0 ? 0.5 : 0.22));
    m.position.set((i - 4.5) * 0.345, 0, 0);
    bar250.add(m); seg250.push(m);
  }
  const label250 = textSprite("250", { size: 190, color: "#ffffff" }); scene.add(label250);
  const zeroFall = textSprite("?", { size: 210, color: "#ffd447" }); scene.add(zeroFall);
  const label25a = textSprite("25", { size: 190, color: "#ffd447" }); scene.add(label25a);
  const scissors = textSprite("✂", { size: 170, color: "#ffffff", w: 256, h: 256 }); scene.add(scissors);

  // BLOCOS 25+25+25
  const stack = new THREE.Group(); scene.add(stack);
  const blocks = [], pluses = [];
  for (let i = 0; i < 9; i++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.6, 0.6),
      mat([ORANGE, 0xf97316, 0xea580c][i % 3], ORANGE, 0.45));
    stack.add(b); blocks.push(b);
    const lab = textSprite("25", { size: 180, color: "#ffffff" }); stack.add(lab); b.userData.lab = lab;
    if (i < 8) { const p = textSprite("+", { size: 190, color: "#ffd447", w: 256, h: 256 }); stack.add(p); pluses.push(p); }
  }
  const counter = textSprite("75", { size: 210, color: "#34d399" }); scene.add(counter);
  const counter25 = textSprite("25", { size: 210, color: "#34d399" }); scene.add(counter25);
  const counter50 = textSprite("50", { size: 210, color: "#34d399" }); scene.add(counter50);

  // BARRA 340 (segundo exemplo)
  const bar340 = new THREE.Group(); scene.add(bar340);
  const seg340 = [];
  for (let i = 0; i < 10; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.325, 0.82, 0.55),
      mat(0x1d6fb8, CYAN, 0.22));
    m.position.set((i - 4.5) * 0.345, 0, 0);
    bar340.add(m); seg340.push(m);
  }
  const label340 = textSprite("340", { size: 190, color: "#ffffff" }); scene.add(label340);
  const label34 = textSprite("34", { size: 190, color: "#ffd447" }); scene.add(label34);
  const counter102 = textSprite("102", { size: 210, color: "#34d399" }); scene.add(counter102);

  // PLACA FINAL
  const sign = new THREE.Group(); scene.add(sign);
  const signBoard = new THREE.Mesh(new THREE.BoxGeometry(2.9, 1.38, 0.12), mat(0x0c2a4d, CYAN, 0.18));
  sign.add(signBoard);
  const signEdge = new THREE.Mesh(new THREE.BoxGeometry(3.02, 1.5, 0.06),
    new THREE.MeshBasicMaterial({ color: YELLOW, transparent: true, opacity: 0.9 }));
  signEdge.position.z = -0.05; sign.add(signEdge);
  const signText = textSprite("1. Ache 10%\n2. Multiplique por 3\n(para 30%)", { size: 76, color: "#ffd447", w: 1000, h: 380 });
  signText.position.z = 0.4; signText.userData.aspect = 1000 / 380; signText.material.depthTest = false; signText.renderOrder = 5; sign.add(signText);
  setSprite(signText, 1.0);

  const ready = Promise.resolve();
  if (typeof window !== "undefined" && window.__registerBuildReady) window.__registerBuildReady(ready);

  function renderAt(t, vars = {}, pose = null) {
    const percent = Math.max(10, Math.min(90, Math.round((Number(vars.percent) || 30) / 10) * 10));
    const pieces = percent / 10;
    const base1 = Number(vars.base1) || 250;
    const base2 = Number(vars.base2) || 340;
    const tenth1 = base1 / 10, tenth2 = base2 / 10;
    setSpriteText(label250, fmt(base1));
    setSpriteText(label25a, fmt(tenth1));
    setSpriteText(label340, fmt(base2));
    setSpriteText(label34, fmt(tenth2));
    setSpriteText(counter102, fmt(tenth2 * pieces));
    blocks.forEach((b) => setSpriteText(b.userData.lab, fmt(tenth1)));
    setSpriteText(signText, `1. Ache 10%\n2. Multiplique por ${pieces}\n(para ${percent}%)`);
    if (pose) {
      camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
      if (camera.fov !== pose.fov) { camera.fov = pose.fov; camera.updateProjectionMatrix(); }
      camera.lookAt(pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]);
      if (pose.roll) camera.rotateZ(pose.roll);
    }
    glow.intensity = 26 + Math.sin(t * 2.2) * 6;
    for (const p of parts) {
      const [bx, by, bz] = p.userData.base;
      p.position.set(bx + Math.sin(t * 0.5 + p.userData.ph) * 0.22,
        by + Math.sin(t * 0.7 + p.userData.ph * 1.7) * 0.18, bz);
      p.material.rotation = Math.sin(t * 0.6 + p.userData.ph) * 0.25;
    }

    // GRADE cenas 1-2 e retorno cena 6
    const gridOut = smooth(9.65, 10.25, t);
    const gridBack = smooth(49.8, 50.5, t);
    const gridOn = t < 10.4 || t >= 49.8;
    grid.visible = gridOn;
    if (gridOn) {
      const inU = easeOutBack(smooth(0, 0.7, t));
      const s = t < 10.4 ? 0.94 * inU * (1 - gridOut * 0.55) : 0.6 * easeOutBack(gridBack);
      grid.scale.setScalar(Math.max(0.001, s));
      grid.position.set(0, t < 10.4 ? -0.72 : 0.42, 0);
      grid.rotation.y = Math.sin(t * 0.55) * 0.16;
      grid.rotation.x = Math.sin(t * 0.4 + 1) * 0.05;
      const fade = t < 10.4 ? 1 - gridOut : gridBack;
      frame.material.opacity = 0.16 * fade;
      for (const cell of cells) {
        const { r, c } = cell.userData;
        const idx = r * 10 + c;
        const wave = smooth(0.2 + (r + c) * 0.17, 0.95 + (r + c) * 0.17, t);
        const lit30 = idx < percent ? smooth(5.85 + (idx / Math.max(1, percent)) * 3.1, 6.25 + (idx / Math.max(1, percent)) * 3.1, t) : 0;
        const dim = smooth(5.8, 6.6, t) * (idx >= percent ? 1 : 0);
        const full = smooth(50.3 + (r + c) * 0.06, 50.8 + (r + c) * 0.06, t);
        const pop = 1 + Math.sin(Math.min(1, wave) * Math.PI) * 0.35
          + (idx < percent ? Math.sin(Math.min(1, lit30) * Math.PI) * 0.3 : 0);
        cell.scale.set(pop, pop, 1 + wave * 0.9 + lit30 * 0.8 + full * 0.7);
        cell.position.z = wave * 0.16 + lit30 * 0.22 + full * 0.12;
        const m = cell.material;
        if (t >= 49.8) {
          m.color.setHex(0x0e7490).lerp(new THREE.Color(ORANGE), full * 0.85);
          m.emissive.setHex(ORANGE); m.emissiveIntensity = 0.25 + full * 0.75;
        } else if (lit30 > 0.02) {
          m.color.setHex(0x155e75).lerp(new THREE.Color(ORANGE), lit30);
          m.emissive.setHex(ORANGE); m.emissiveIntensity = 0.3 + lit30 * 0.85;
        } else {
          m.color.setHex(0x0c4a6e).lerp(new THREE.Color(0x0284c7), wave * (1 - dim * 0.75));
          m.emissive.setHex(CYAN); m.emissiveIntensity = (0.12 + wave * 0.42) * (1 - dim * 0.72);
        }
        m.opacity = fade;
      }
    }

    // BARRA 250 cena 3
    const barIn = smooth(10.15, 10.95, t), barOut = smooth(29.55, 30.15, t);
    bar250.visible = t >= 10.0 && t < 30.25;
    label250.visible = zeroFall.visible = label25a.visible = scissors.visible = false;
    if (bar250.visible) {
      bar250.scale.setScalar(Math.max(0.001, 0.92 * easeOutBack(barIn) * (1 - barOut * 0.4)));
      bar250.position.set(0, -0.95, 0);
      bar250.rotation.y = Math.sin((t - 10) * 0.55) * 0.14;
      const cut = smooth(23.8, 25.2, t);
      const push = easeInOut(smooth(26.2, 27.4, t));
      seg250.forEach((seg, i) => {
        seg.position.x = (i - 4.5) * (0.345 + cut * 0.035) + (i === 0 ? push * 0.42 : 0);
        seg.position.y = i === 0 ? push * 0.95 : Math.sin(t * 2 + i) * 0.012;
        seg.position.z = i === 0 ? push * 0.45 : 0;
        seg.rotation.y = i === 0 ? push * 0.5 : 0;
        seg.scale.setScalar(i === 0 ? 1 + push * 0.3 : 1);
        seg.material.opacity = barIn * (1 - barOut);
        if (i === 0) {
          seg.material.color.setHex(0x1d6fb8).lerp(new THREE.Color(ORANGE), cut);
          seg.material.emissive.setHex(CYAN).lerp(new THREE.Color(ORANGE), cut);
          seg.material.emissiveIntensity = 0.22 + cut * 0.35 + push * 0.7;
        } else seg.material.emissiveIntensity = 0.22;
      });
      const labU = smooth(10.5, 11.1, t) * (1 - smooth(26.3, 26.9, t));
      label250.visible = labU > 0.02;
      label250.position.set(-0.42, 0.08, 0.4); setSprite(label250, 0.85 * easeOutBack(labU));
      label250.material.opacity = labU;
      const qU = smooth(11.2, 11.8, t) * (1 - smooth(17.6, 18.1, t));
      zeroFall.visible = qU > 0.02;
      zeroFall.position.set(0.85, 0.12 + Math.sin(t * 3.2) * 0.07, 0.42);
      zeroFall.material.rotation = Math.sin(t * 2.6) * 0.14;
      setSprite(zeroFall, 0.9 * easeOutBack(qU)); zeroFall.material.opacity = qU;
      scissors.visible = false;
      const l25 = smooth(27.2, 27.8, t) * (1 - barOut);
      label25a.visible = l25 > 0.02;
      label25a.position.set(seg250[0].position.x + 0.58, -0.95 + push * 0.95, 0.85);
      setSprite(label25a, 0.5 * easeOutBack(l25)); label25a.material.opacity = l25;
    }

    // BLOCOS cena 4
    const stackOn = t >= 29.8 && t < 40.2;
    stack.visible = stackOn;
    counter.visible = counter25.visible = counter50.visible = false;
    if (stackOn) {
      const out = smooth(39.6, 40.1, t);
      const starts = blocks.map((_, i) => 31.6 + i * (4.6 / Math.max(1, pieces)));
      const froms = blocks.map((_, i) => [[-2.15, 0.9], [2.15, 0.9], [0, 2.35]][i % 3]);
      const gapY = Math.min(0.68, 2.7 / Math.max(1, pieces));
      blocks.forEach((b, i) => {
        b.visible = i < pieces;
        if (b.userData.lab) b.userData.lab.visible = i < pieces;
        if (i >= pieces) return;
        const u = easeInOut(smooth(starts[i], starts[i] + 0.95, t));
        const tx = -0.78, ty = -1.28 + i * gapY;
        b.position.set(lerp(froms[i][0], tx, u),
          lerp(froms[i][1], ty, u) + Math.sin(u * Math.PI) * 0.55, lerp(0.4, 0, u));
        b.rotation.z = (1 - u) * (i % 2 ? -0.5 : 0.5);
        b.rotation.y = Math.sin(t * 0.8 + i * 2) * 0.05;
        const sq = 1 - Math.sin(Math.min(1, Math.max(0, (t - starts[i] - 0.95) / 0.22)) * Math.PI) * 0.1;
        b.scale.set(1 / Math.sqrt(sq), sq, 1);
        b.material.opacity = (1 - out) * smooth(starts[i] - 0.1, starts[i] + 0.15, t);
        const lab = b.userData.lab;
        lab.position.set(b.position.x, b.position.y, 0.55);
        setSprite(lab, 0.5); lab.material.opacity = b.material.opacity;
        if (i < pieces - 1) {
          const p = pluses[i];
          const pu = easeOutBack(smooth(starts[i + 1] - 0.55, starts[i + 1] - 0.1, t));
          p.position.set(tx + 1.06, ty + gapY / 2, 0.62);
          setSprite(p, 0.4 * Math.max(0.001, pu)); p.material.opacity = pu * (1 - out);
        }
      });
      const landed = Math.max(0, Math.min(pieces, Math.floor((t - 31.6) / (4.6 / Math.max(1, pieces))) + (t > 32.4 ? 1 : 0)));
      const showCount = t > 32.3 ? Math.max(1, landed) : 0;
      if (showCount > 0) {
        setSpriteText(counter, fmt(tenth1 * showCount));
        const u = smooth(32.3, 32.6, t) * (1 - out);
        counter.visible = u > 0.02;
        counter.position.set(1.18, -0.62, 0.5);
        setSprite(counter, 0.85 * easeOutBack(u)); counter.material.opacity = u;
      }
    }

    // BARRA 340 cena 5
    const b340In = smooth(40.15, 40.95, t), b340Out = smooth(49.55, 50.1, t);
    bar340.visible = t >= 40.0 && t < 50.2;
    label340.visible = label34.visible = counter102.visible = false;
    if (bar340.visible) {
      bar340.scale.setScalar(Math.max(0.001, 0.92 * easeOutBack(b340In) * (1 - b340Out * 0.4)));
      bar340.position.set(0, -0.95, 0);
      bar340.rotation.y = Math.sin((t - 40) * 0.55) * 0.14;
      const cut340 = smooth(43.8, 45.0, t);
      seg340.forEach((seg, i) => {
        const lit = i < pieces ? smooth(45.2 + i * (1.7 / Math.max(1, pieces)), 45.7 + i * (1.7 / Math.max(1, pieces)), t) : 0;
        seg.position.x = (i - 4.5) * (0.345 + cut340 * 0.075);
        seg.position.y = lit * (0.34 + i * 0.14) + Math.sin(t * 2 + i) * 0.012;
        seg.position.z = lit * 0.3;
        seg.scale.setScalar(1 + lit * 0.18);
        seg.material.opacity = b340In * (1 - b340Out);
        seg.material.color.setHex(0x1d6fb8).lerp(new THREE.Color(ORANGE), lit);
        seg.material.emissive.setHex(CYAN).lerp(new THREE.Color(ORANGE), lit);
        seg.material.emissiveIntensity = 0.22 + lit * 0.75;
      });
      const l340 = smooth(40.5, 41.1, t) * (1 - smooth(45.0, 45.6, t));
      label340.visible = l340 > 0.02;
      label340.position.set(-0.42, 0.08, 0.4); setSprite(label340, 0.85 * easeOutBack(l340));
      label340.material.opacity = l340;
      const l34 = smooth(45.4, 46.0, t) * (1 - b340Out);
      label34.visible = l34 > 0.02;
      label34.position.set(-1.12, 0.32, 0.85); setSprite(label34, 0.5 * easeOutBack(l34));
      label34.material.opacity = l34;
      const c102 = smooth(47.0, 47.5, t) * (1 - b340Out);
      counter102.visible = c102 > 0.02;
      counter102.position.set(0.92, 0.22, 0.6); setSprite(counter102, 0.62 * easeOutBack(c102));
      counter102.material.opacity = c102;
    }

    // PLACA resumo
    const signU = easeOutBack(smooth(50.3, 51.0, t));
    sign.visible = t >= 50.2;
    if (sign.visible) {
      sign.position.set(0, -1.38 + Math.sin(t * 2) * 0.02, 0.35);
      sign.scale.setScalar(Math.max(0.001, Math.min(1, signU)));
      sign.rotation.y = Math.sin((t - 50) * 1.2) * 0.07;
      signBoard.material.opacity = signU; signEdge.material.opacity = 0.9 * signU;
      signText.material.opacity = signU;
    }

    // SETAS
    if (t < 5.7) {
      const u = smooth(0.7, 1.3, t) * (1 - smooth(5.2, 5.7, t));
      setArrow(arrowA, -1.95 + Math.sin(t * 3.2) * 0.09, -0.72, 0.7, 0, 1.15, u);
      hideArrow(arrowB);
    } else if (t < 10) {
      const sweep = smooth(5.85, 9.2, t);
      const row = Math.floor(Math.min(2.99, sweep * 3));
      const u = smooth(5.8, 6.3, t) * (1 - smooth(9.55, 10.0, t));
      setArrow(arrowA, -1.82 + Math.sin(t * 3.4) * 0.07, 0.02 - row * 0.25, 0.7, 0, 1.1, u);
      hideArrow(arrowB);
    } else if (t < 18) {
      const u = smooth(10.6, 11.1, t) * (1 - smooth(17.5, 18.0, t));
      setArrow(arrowA, -1.8 + Math.sin(t * 3.2) * 0.06, -0.95, 0.7, 0, 1.15, u);
      hideArrow(arrowB);
    } else if (t < 30) {
      const u = smooth(25.8, 26.3, t) * (1 - smooth(29.3, 29.9, t));
      const push = easeInOut(smooth(26.2, 27.4, t));
      setArrow(arrowB, -1.55 + push * 0.1, -1.35 + push * 0.95, 0.9, Math.PI / 2.6, 1.15, u);
      hideArrow(arrowA);
    } else if (t < 40) {
      const u = smooth(32.2, 32.7, t) * (1 - smooth(39.4, 40.0, t));
      const lvl = Math.max(0, Math.min(pieces - 1, Math.floor((t - 31.6) / (4.6 / Math.max(1, pieces)))));
      setArrow(arrowA, -1.8 + Math.sin(t * 3.2) * 0.06, -1.28 + lvl * Math.min(0.68, 2.7 / Math.max(1, pieces)), 0.7, 0, 1.05, u);
      hideArrow(arrowB);
    } else if (t < 50) {
      const u = smooth(40.6, 41.1, t) * (1 - smooth(49.4, 50.0, t));
      const segIdx = t < 45.2 ? 0 : Math.min(pieces - 1, Math.floor((t - 45.2) / (1.7 / Math.max(1, pieces))));
      setArrow(arrowA, -1.85 + segIdx * 0.34 + Math.sin(t * 3.2) * 0.05, -0.55, 0.8, 0, 1.05, u);
      hideArrow(arrowB);
    } else {
      const u = smooth(50.6, 51.1, t);
      setArrow(arrowA, -1.95 + Math.sin(t * 3.4) * 0.09, -1.38, 0.8, 0, 1.1, u);
      hideArrow(arrowB);
    }

    renderer.render(scene, camera);
  }

  return { renderer, scene, camera, renderAt, ready };
}
