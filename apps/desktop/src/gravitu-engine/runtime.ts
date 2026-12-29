// @ts-nocheck — motor/cena JS do Gravitu portados como estão (Fase 1).
/**
 * ENGINE RUNTIME (injetado em todas as composições HTML)
 * -------------------------------------------------------------------------
 * Fornece:
 *  - window.__videoEngine.seek(t)     : avança toda a cena para exatamente `t` segundos
 *  - window.__videoEngine.setVars(v)  : aplica variáveis editáveis (CSS vars + data-var-text)
 *  - window.__videoEngine.getMeta()   : lê width, height, fps, duration e variables do DOM
 *  - Evento customizado "engine-seek" : para Three.js / Canvas 2D desenharem em função pura de `t`
 *  - window.__registerBuildReady(p)   : registra promise de build (GLB, sprites,
 *                                       fontes); o render aguarda todas antes
 *                                       do primeiro frame (buildReady)
 *  - window.__videoEngine.ready()     : Promise que resolve com tudo pronto
 */

(function () {
  let currentVars = {};
  let currentTime = 0;
  const buildReadyPromises = [];

  function getRoot() {
    return document.getElementById("root") || document.body || document.documentElement;
  }

  function parseVariablesSchema() {
    try {
      const raw = document.documentElement.getAttribute("data-variables");
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  // Initialize defaults from schema
  const schema = parseVariablesSchema();
  for (const item of schema) {
    currentVars[item.id] = item.default;
  }

  function applyVars(vars) {
    currentVars = { ...currentVars, ...vars };
    const docStyle = document.documentElement.style;
    for (const [key, val] of Object.entries(currentVars)) {
      docStyle.setProperty(`--${key}`, String(val));
      document.querySelectorAll(`[data-var-text="${key}"]`).forEach((el) => {
        el.textContent = String(val);
      });
    }
    seek(currentTime);
  }

  function seek(t) {
    const meta = getMeta();
    currentTime = Math.max(0, Math.min(meta.duration, Number(t) || 0));

    // 1. Seek all registered GSAP timelines
    if (window.__timelines) {
      for (const tl of Object.values(window.__timelines)) {
        if (tl && typeof tl.seek === "function") {
          tl.pause();
          tl.seek(currentTime, false);
        }
      }
    }

    // 2. Seek Web Animations API / CSS animations
    if (typeof document.getAnimations === "function") {
      for (const anim of document.getAnimations()) {
        anim.pause();
        anim.currentTime = currentTime * 1000;
      }
    }

    // 3. Dispatch deterministic seek event for Canvas / Three.js
    // (engine-seek = motor proprio; hf-seek = alias HyperFrames/skills)
    for (const name of ["engine-seek", "hf-seek"]) {
      window.dispatchEvent(new CustomEvent(name, { detail: { time: currentTime, vars: currentVars, meta } }));
    }
  }

  function getMeta() {
    const root = getRoot();
    return {
      width: Number(root.getAttribute("data-width")) || 1080,
      height: Number(root.getAttribute("data-height")) || 1920,
      fps: Number(root.getAttribute("data-fps")) || 30,
      duration: Number(root.getAttribute("data-duration")) || 6,
      variables: schema,
      values: currentVars,
    };
  }

  function registerBuildReady(promiseOrFn) {
    const p = typeof promiseOrFn === "function"
      ? Promise.resolve().then(promiseOrFn)
      : Promise.resolve(promiseOrFn);
    buildReadyPromises.push(p);
    return p;
  }

  async function ready() {
    // Novas promises podem ser registradas enquanto aguardamos (imports
    // encadeados): so termina quando a lista para de crescer.
    let seen = 0;
    while (seen < buildReadyPromises.length) {
      const batch = buildReadyPromises.slice(seen);
      seen = buildReadyPromises.length;
      await Promise.all(batch);
    }
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    return true;
  }

  window.__timelines = window.__timelines || {};
  window.__videoEngine = {
    seek,
    setVars: applyVars,
    getVars: () => ({ ...currentVars }),
    getMeta,
    registerBuildReady,
    ready,
  };
  window.__registerBuildReady = registerBuildReady;
  Object.defineProperty(window, "__buildReady", { get: () => ready() });
  // Contrato das skills/GUIDE_FOR_AI: __seek(t) + __vars + timelines
  window.__seek = seek;
  Object.defineProperty(window, "__vars", { get: () => ({ ...currentVars }) });
  window.__registerTimeline = (name, tl) => { window.__timelines[name] = tl; };

  // Apply defaults on load
  window.addEventListener("DOMContentLoaded", () => {
    applyVars(currentVars);
    seek(0);
  });
})();
