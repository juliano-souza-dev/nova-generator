/**
 * Imagem única (depth) — fase 1 manual do painel Animação 2.5D
 * (aprovada por Juliano 27/12/2026; ficha
 * ttk-studio/modelos/tecnica_2_5d_depth_map_parallax.md).
 *
 * Displacement por mapa de profundidade num shader WebGL único:
 * o mesmo fragment shader roda no mini-preview do painel e na
 * composição HyperFrames (preview iframe = export MP4). Sem modelo,
 * sem download: mapa importado (asset), gradiente, silhueta (alfa da
 * própria imagem) ou pintado à mão no painel.
 *
 * Convenção: branco = perto (desloca mais), preto = longe,
 * cinza médio = plano de referência (quase parado). Texto/preço/logo
 * ficam em camadas separadas — displacement forte entorta letra.
 */

export type DepthMapKind = "gradient" | "silhouette" | "asset" | "painted";
export type DepthPath = "lateral" | "rise" | "orbit" | "loop";

export interface Depth25dTag {
  mapKind: DepthMapKind;
  /** mapKind "asset": id do asset de imagem usado como mapa cinza. */
  mapAssetId?: string;
  /** mapKind "painted": PNG data URL pintado no painel (pequeno). */
  paintedMap?: string;
  /** Deslocamento máximo em px do canvas 1080 (faixa segura 10–24). */
  intensityPx: number;
  path: DepthPath;
  /** Zoom de segurança 1..1.15: esconde borda revelada. */
  zoom: number;
  /** Suavização das transições do mapa 0..1 (halo se exagerar). */
  smoothing: number;
  /** Mapa veio invertido (preto = perto): inverte sem reeditar arquivo. */
  invert: boolean;
}

export const DEPTH_PATHS: Array<{ id: DepthPath; label: string; hint: string }> = [
  { id: "lateral", label: "Deslize lateral", hint: "Câmera anda de lado, ida suave" },
  { id: "rise", label: "Subida leve", hint: "Câmera sobe devagar" },
  { id: "orbit", label: "Órbita pequena", hint: "Elipse curta, sensação de volta" },
  { id: "loop", label: "Ida e volta (loop)", hint: "Volta ao início sem salto" },
];

export const DEFAULT_DEPTH_25D: Depth25dTag = {
  mapKind: "gradient", intensityPx: 16, path: "lateral",
  zoom: 1.06, smoothing: 0.35, invert: false,
};

const clampNum = (v: unknown, min: number, max: number, fb: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
};

export function normalizeDepth25dTag(raw: unknown): Depth25dTag | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const mapKind: DepthMapKind = (["gradient", "silhouette", "asset", "painted"] as const)
    .includes(r.mapKind as DepthMapKind) ? r.mapKind as DepthMapKind : "gradient";
  const painted = typeof r.paintedMap === "string"
    && r.paintedMap.startsWith("data:image/png;base64,")
    && r.paintedMap.length <= 600_000 ? r.paintedMap : undefined;
  return {
    // Sem a fonte do mapa, cai pro gradiente em vez de quebrar o render.
    mapKind: mapKind === "painted" && !painted ? "gradient"
      : mapKind === "asset" && !(typeof r.mapAssetId === "string" && r.mapAssetId) ? "gradient"
      : mapKind,
    mapAssetId: typeof r.mapAssetId === "string" && r.mapAssetId ? r.mapAssetId.slice(0, 200) : undefined,
    paintedMap: painted,
    intensityPx: clampNum(r.intensityPx, 0, 40, DEFAULT_DEPTH_25D.intensityPx),
    path: DEPTH_PATHS.some(p => p.id === r.path) ? r.path as DepthPath : DEFAULT_DEPTH_25D.path,
    zoom: clampNum(r.zoom, 1, 1.15, DEFAULT_DEPTH_25D.zoom),
    smoothing: clampNum(r.smoothing, 0, 1, DEFAULT_DEPTH_25D.smoothing),
    invert: r.invert === true,
  };
}

/**
 * Direção do deslocamento num progresso 0..1 da cena, em unidades de
 * "sweep" -1..1 por eixo. Loop fecha sem salto (seno completo).
 */
export function depthOffsetAt(path: DepthPath, progress: number): { x: number; y: number } {
  const p = Math.max(0, Math.min(1, progress));
  const eased = p * p * (3 - 2 * p);
  const sweep = (eased - 0.5) * 2;
  switch (path) {
    case "rise": return { x: 0, y: sweep };
    case "orbit": return { x: Math.sin(p * Math.PI * 2) * 0.8, y: (Math.cos(p * Math.PI * 2) - 1) * 0.35 };
    case "loop": return { x: Math.sin(p * Math.PI * 2), y: 0 };
    default: return { x: sweep, y: 0 };
  }
}

/** Vertex shader compartilhado (quad fullscreen, uv 0..1 origem embaixo). */
export const DEPTH_VERTEX_SHADER = `
attribute vec2 aPos; varying vec2 vUv;
void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

/**
 * Fragment shader do displacement. uMapMode: 0 gradiente (perto embaixo),
 * 1 silhueta (alfa), 2 textura de mapa (importado/pintado).
 * Borda espelhada (mirror) em vez de esticar pixel da margem.
 */
export const DEPTH_FRAGMENT_SHADER = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uImage; uniform sampler2D uMap;
uniform float uMapMode; uniform vec2 uOffset; uniform float uIntensity;
uniform float uZoom; uniform float uSmooth; uniform float uInvert;
uniform vec2 uAspect;
vec2 mirrorUv(vec2 uv){ vec2 m = mod(uv, 2.0); return mix(m, 2.0 - m, step(1.0, m)); }
float depthAt(vec2 uv){
  float d;
  if (uMapMode < 0.5) d = 1.0 - uv.y;
  else if (uMapMode < 1.5) d = texture2D(uImage, mirrorUv(uv)).a;
  else { vec3 c = texture2D(uMap, mirrorUv(uv)).rgb; d = dot(c, vec3(0.299, 0.587, 0.114)); }
  return mix(d, 1.0 - d, uInvert);
}
void main(){
  vec2 uv = (vUv - 0.5) / uZoom + 0.5;
  float s = uSmooth * 0.012;
  float d = depthAt(uv) * 0.5
    + depthAt(uv + vec2(s, 0.0)) * 0.125 + depthAt(uv - vec2(s, 0.0)) * 0.125
    + depthAt(uv + vec2(0.0, s)) * 0.125 + depthAt(uv - vec2(0.0, s)) * 0.125;
  vec2 disp = uOffset * (d - 0.5) * uIntensity / uAspect;
  gl_FragColor = texture2D(uImage, mirrorUv(uv + disp));
}`;

export const depthMapMode = (tag: Depth25dTag) =>
  tag.mapKind === "gradient" ? 0 : tag.mapKind === "silhouette" ? 1 : 2;

/**
 * Runtime JS da composição HyperFrames: registra window.__depth25d
 * com draw(canvas, progress) usando EXATAMENTE os shaders acima.
 * O tween GSAP anima um objeto {p} e chama draw no onUpdate — seek
 * determinístico, frame do preview = frame do export.
 */
export function depthRuntimeScript(): string {
  return `
window.__depth25d = (function(){
  var VS = ${JSON.stringify(DEPTH_VERTEX_SHADER)};
  var FS = ${JSON.stringify(DEPTH_FRAGMENT_SHADER)};
  var cache = new WeakMap();
  function compile(gl, type, src){ var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }
  function texture(gl, img){
    var t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    return t;
  }
  function setup(canvas){
    var gl = canvas.getContext("webgl", { preserveDrawingBuffer: true, alpha: true });
    if (!gl) return null;
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog); gl.useProgram(prog);
    var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    var state = { gl: gl, prog: prog, image: null, map: null, ready: false };
    function load(src, key){
      if (!src) return;
      var img = new Image(); img.crossOrigin = "anonymous";
      img.onload = function(){ state[key] = texture(gl, img); state.ready = !!state.image; draw(canvas, state.lastP || 0); };
      img.src = src;
    }
    load(canvas.getAttribute("data-depth-image"), "image");
    load(canvas.getAttribute("data-depth-map"), "map");
    cache.set(canvas, state);
    return state;
  }
  function draw(canvas, p){
    var state = cache.get(canvas) || setup(canvas);
    if (!state) return;
    state.lastP = p;
    if (!state.ready) return;
    var gl = state.gl, prog = state.prog;
    var cfg = JSON.parse(canvas.getAttribute("data-depth-config") || "{}");
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, state.image);
    gl.uniform1i(gl.getUniformLocation(prog, "uImage"), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, state.map || state.image);
    gl.uniform1i(gl.getUniformLocation(prog, "uMap"), 1);
    var off = cfg.offsets && cfg.offsets.length
      ? cfg.offsets[Math.max(0, Math.min(cfg.offsets.length - 1, Math.round(p * (cfg.offsets.length - 1))))]
      : [0, 0];
    gl.uniform1f(gl.getUniformLocation(prog, "uMapMode"), cfg.mapMode || 0);
    gl.uniform2f(gl.getUniformLocation(prog, "uOffset"), off[0], off[1]);
    gl.uniform1f(gl.getUniformLocation(prog, "uIntensity"), cfg.intensityPx || 0);
    gl.uniform1f(gl.getUniformLocation(prog, "uZoom"), cfg.zoom || 1);
    gl.uniform1f(gl.getUniformLocation(prog, "uSmooth"), cfg.smoothing || 0);
    gl.uniform1f(gl.getUniformLocation(prog, "uInvert"), cfg.invert ? 1 : 0);
    gl.uniform2f(gl.getUniformLocation(prog, "uAspect"), 1080, 1920);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  return { draw: draw };
})();`;
}

/** Config serializável pro canvas da composição (offsets pré-calculados). */
export function depthCanvasConfig(tag: Depth25dTag) {
  const offsets = Array.from({ length: 61 }, (_, i) => {
    const o = depthOffsetAt(tag.path, i / 60);
    return [Number(o.x.toFixed(4)), Number(o.y.toFixed(4))];
  });
  return {
    mapMode: depthMapMode(tag), intensityPx: tag.intensityPx,
    zoom: tag.zoom, smoothing: tag.smoothing, invert: tag.invert, offsets,
  };
}
