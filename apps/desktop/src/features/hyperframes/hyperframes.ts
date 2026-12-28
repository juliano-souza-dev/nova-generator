/**
 * HyperFrames no Nova — motor motion ao lado do TTK (22/12/2026).
 *
 * Vídeo = HTML animado (GSAP), Chrome headless captura frame a frame,
 * FFmpeg codifica. Apache-2.0, grátis, local, determinístico.
 * Quem ordena render é o Jokeborg pelo Modo IA (ops hyperframes_*):
 * ele gera a composição do roteiro aprovado (template iHub abaixo ou
 * HTML próprio), o Nova renderiza mostrando progresso na Central de
 * processamento, e o resultado volta em state.hyperframes.renders.
 * Sem runtime baixado, o export TTK atual continua sendo o fallback.
 */
import { invoke } from "@tauri-apps/api/core";
import { publishTaskEvent } from "../tasks/TaskCenter";
import { isQueuedStalled, withTimeout } from "./with-timeout";

export { withTimeout } from "./with-timeout";

export type HyperframesProgress = {
  phase: string;
  downloaded_bytes: number;
  total_bytes: number;
  message: string;
};

export type HyperframesStatus = {
  cli_version: string;
  node_version: string;
  total_estimate_bytes: number;
  node_installed: boolean;
  cli_installed: boolean;
  browser_installed: boolean;
  installed: boolean;
  downloading: boolean;
  rendering: boolean;
  progress: HyperframesProgress;
};

export type HyperframesRenderStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export type HyperframesRender = {
  id: string;
  title: string;
  status: HyperframesRenderStatus;
  quality: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  outputPath: string | null;
  compositionDir: string | null;
  error: string | null;
  progressMessage: string | null;
};

type StoredRender = HyperframesRender & { html?: string; outputName?: string; fps?: number; assets?: Array<{ sourcePath: string; name: string }>; destination?: string };

const KEY = "nova-hyperframes-renders";
const EVENT = "nova:hyperframes-renders";
const MAX_KEPT = 30;

let counter = 0;
let running = false;
let resumedInterrupted = false;

/**
 * Payload do render (HTML/assets) vive só em memória (v0.4.30).
 * Antes ia inteiro pro localStorage e uma composição grande estourava
 * a quota do WebView (~5–10 MB, independente do disco: 62 GB livres
 * não adiantavam) — enqueue lançava "armazenamento local cheio" e o
 * export morria antes de começar (Combinando, 27/12). O localStorage
 * guarda só metadados leves da fila.
 */
type RenderPayload = Pick<StoredRender, "html" | "outputName" | "fps" | "assets" | "destination">;
const payloads = new Map<string, RenderPayload>();

function loadStored(): StoredRender[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as StoredRender[]) : [];
    return list.map(r => ({ ...r, ...payloads.get(r.id) }));
  } catch { return []; }
}

const TERMINAL = new Set(["done", "failed", "cancelled"]);

/**
 * Poda da fila persistida (v0.4.20): render terminal não precisa mais
 * do HTML/assets, e manter o payload de 30 renders estourava a quota
 * do localStorage. O save falhava em silêncio, o render novo nunca era
 * registrado, a fila não tinha o que rodar e o export ficava mudo em
 * 0% depois de "Composição pronta" (Bora, 26/12, mesmo na v0.4.19).
 */
export function pruneStoredRenders<T extends { status: string; html?: string; assets?: unknown; outputName?: string; fps?: number; destination?: string }>(
  list: T[],
  maxKept = MAX_KEPT,
): T[] {
  // Payload nunca persiste (v0.4.30): nem ativo nem terminal.
  const stripped = list.map(r =>
    ({ ...r, html: undefined, assets: undefined, outputName: undefined, fps: undefined, destination: undefined }));
  const active = stripped.filter(r => !TERMINAL.has(r.status));
  const terminal = stripped.filter(r => TERMINAL.has(r.status));
  const keepTerminal = Math.max(0, maxKept - active.length);
  const keptTerminal = keepTerminal > 0 ? terminal.slice(-keepTerminal) : [];
  const kept = new Set([...active, ...keptTerminal]);
  return stripped.filter(r => kept.has(r));
}

function save(list: StoredRender[]): boolean {
  const pruned = pruneStoredRenders(list);
  try {
    localStorage.setItem(KEY, JSON.stringify(pruned));
  } catch {
    // Quota cheia: tenta só com ativos + poucos terminais, sem payload.
    try {
      localStorage.setItem(KEY, JSON.stringify(pruneStoredRenders(list, 5)));
    } catch {
      return false;
    }
  }
  try { window.dispatchEvent(new CustomEvent(EVENT)); } catch { /* ignore */ }
  return true;
}

export function loadHyperframesRenders(): HyperframesRender[] {
  return loadStored().map(({ html: _h, outputName: _o, fps: _f, assets: _a, destination: _d, ...render }) => render);
}

export function subscribeHyperframesRenders(cb: (renders: HyperframesRender[]) => void): () => void {
  const handler = () => cb(loadHyperframesRenders());
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

export async function fetchHyperframesStatus(): Promise<HyperframesStatus | null> {
  // Sem teto, um invoke pendurado aqui segurava o export em 0% antes
  // mesmo da composição (26/12). Timeout -> null -> fallback TTK/FFmpeg.
  try {
    return await withTimeout(
      invoke<HyperframesStatus>("hyperframes_status"),
      15_000,
      "A consulta de status do HyperFrames",
    );
  } catch { return null; }
}

function publish(render: StoredRender, type: "started" | "progress" | "completed" | "failed", message: string) {
  publishTaskEvent({
    type, id: render.id, kind: "hyperframes",
    title: `HyperFrames — ${render.title}`,
    message, progress: type === "completed" ? 100 : null, timestamp: Date.now(),
  });
}

function updateRender(id: string, patch: Partial<StoredRender>) {
  const list = loadStored();
  const render = list.find(r => r.id === id);
  if (!render) return;
  Object.assign(render, patch);
  save(list);
}

export function enqueueHyperframesRender(input: {
  title?: string | null;
  html: string;
  outputName?: string | null;
  quality?: string | null;
  fps?: number | null;
  /** Mídias da timeline copiadas p/ assets/ da composição. */
  assets?: Array<{ sourcePath: string; name: string }>;
  /** Destino final escolhido no Exportar MP4 (cópia do render). */
  destination?: string | null;
}): HyperframesRender {
  const render: StoredRender = {
    id: `hyperframes-${Date.now()}-${++counter}`,
    title: input.title?.trim() || "Vídeo motion",
    status: "queued",
    quality: input.quality ?? "looks",
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    outputPath: null,
    compositionDir: null,
    error: null,
    progressMessage: "na fila",
    html: input.html,
    outputName: input.outputName ?? undefined,
    fps: input.fps ?? undefined,
    assets: input.assets ?? undefined,
    destination: input.destination ?? undefined,
  };
  payloads.set(render.id, {
    html: render.html, outputName: render.outputName, fps: render.fps,
    assets: render.assets, destination: render.destination,
  });
  const persisted = save([...loadStored(), render])
    && loadStored().some(r => r.id === render.id);
  if (!persisted) {
    payloads.delete(render.id);
    throw new Error(
      "não consegui registrar o render na fila do HyperFrames. " +
      "Feche e reabra o Nova e tente de novo.",
    );
  }
  void runRenderQueue();
  const { html: _h, outputName: _o, fps: _f, assets: _a, destination: _d, ...publicRender } = render;
  return publicRender;
}

export function cancelHyperframesRender(id: string): boolean {
  const list = loadStored();
  const render = list.find(r => r.id === id);
  if (!render || (render.status !== "queued" && render.status !== "running")) return false;
  render.status = "cancelled";
  render.finishedAt = new Date().toISOString();
  payloads.delete(id);
  save(list);
  void invoke("hyperframes_cancel_render").catch(() => undefined);
  return true;
}

async function runRender(render: StoredRender): Promise<void> {
  if (!render.html)
    throw new Error("render retomado sem a composição em memória (o Nova foi fechado com ele na fila) — exporte de novo.");
  const status = await fetchHyperframesStatus();
  if (!status?.installed)
    throw new Error("HyperFrames ainda não baixado (~350 MB) — baixe em Configurações → HyperFrames ou via op hyperframes_download com confirmDownload:true. Fallback: export TTK atual.");
  updateRender(render.id, { progressMessage: "renderizando frame a frame…" });
  publish(render, "progress", "Renderizando frame a frame (Chrome headless + FFmpeg)…");
  const result = await withTimeout(
    invoke<{ output_path: string; composition_dir: string }>("hyperframes_render", {
      request: {
        html: render.html ?? "",
        output_name: render.outputName ?? null,
        quality: render.quality,
        fps: render.fps ?? null,
        assets: (render.assets ?? []).map(a => ({ source_path: a.sourcePath, name: a.name })),
        destination: render.destination ?? null,
      },
    }),
    // O watchdog do Rust mata processo silencioso em 10 min; este teto
    // é só a rede final pra fila nunca ficar presa num invoke morto.
    95 * 60 * 1000,
    "O render HyperFrames",
  );
  const current = loadStored().find(r => r.id === render.id);
  if (current?.status === "cancelled") return;
  updateRender(render.id, {
    status: "done",
    finishedAt: new Date().toISOString(),
    outputPath: result.output_path,
    compositionDir: result.composition_dir,
    progressMessage: "MP4 pronto",
    error: null,
  });
  publish(render, "completed", `MP4 pronto: ${result.output_path}`);
}

/** Fila sequencial de renders (Chrome headless é pesado: um por vez). */
export async function runRenderQueue(): Promise<void> {
  if (running) return;
  running = true;
  if (!resumedInterrupted) {
    resumedInterrupted = true;
    const list = loadStored();
    if (list.some(r => r.status === "running")) {
      save(list.map(r =>
        r.status === "running" ? { ...r, status: "queued" as const, startedAt: null } : r));
    }
  }
  try {
    for (;;) {
      const next = loadStored().find(r => r.status === "queued");
      if (!next) break;
      updateRender(next.id, { status: "running", startedAt: new Date().toISOString(), progressMessage: "começando…" });
      publish(next, "started", "Render HyperFrames começando — progresso aqui na Central.");
      try {
        await runRender(next);
      } catch (e) {
        const current = loadStored().find(r => r.id === next.id);
        if (current?.status !== "cancelled") {
          updateRender(next.id, { status: "failed", finishedAt: new Date().toISOString(), error: String(e), progressMessage: "falhou" });
          publish(next, "failed", `Falhou: ${String(e)} — fallback: export TTK atual.`);
        }
      } finally {
        payloads.delete(next.id);
      }
    }
  } finally {
    running = false;
  }
}

/* ---------------- Template iHub (moment/micro-aula) ---------------- */

export type IhubMomentVars = {
  /** Expressão em inglês; palavras entram uma a uma. */
  expression: string;
  /** Palavras da expressão pra destacar em lime (opcional). */
  highlight?: string[];
  meaningPt: string;
  /** Connected speech: as duas palavras que se ligam + forma falada. */
  connected?: { a: string; b: string; spoken: string } | null;
  /** Exemplo em outro contexto (EN) + tradução. */
  exampleEn?: string | null;
  examplePt?: string | null;
  /** Duração total em segundos (padrão 18). */
  duration?: number;
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Composição iHub 1080×1920: fundo vivo, expressão palavra a palavra,
 * significado, connected speech com arco e palavras juntando, karaoke
 * do exemplo, endcard. Safe area calibrada pelo print real do TikTok
 * (útil x 3–84%, y 10–83%). GSAP local (assets/gsap.min.js, baixado
 * junto do runtime) — render offline. Mascote entra se o HTML for
 * gerado com asset próprio; aqui o palco é tipográfico.
 */
export function ihubMomentComposition(vars: IhubMomentVars): string {
  const duration = vars.duration ?? 18;
  const highlight = new Set((vars.highlight ?? []).map(w => w.toLowerCase()));
  const words = vars.expression.trim().split(/\s+/)
    .map(w => `<span class="w${highlight.has(w.toLowerCase().replace(/[^a-z']/gi, "")) ? " hl" : ""}">${esc(w)}</span>`)
    .join(" ");
  const cs = vars.connected
    ? `<div id="cs" class="clip" data-start="6" data-duration="${duration - 9}" data-track-index="4">
      <div class="label">CONNECTED SPEECH</div>
      <div class="pair">
        <svg id="arc" viewBox="0 0 560 90"><path id="arcPath" d="M20 84 Q 280 -30 540 84"/></svg>
        <span class="tok" id="tokA">${esc(vars.connected.a)}</span><span class="tok" id="tokB">${esc(vars.connected.b)}</span>
      </div>
      <div id="spoken">“${esc(vars.connected.spoken)}”</div>
    </div>`
    : "";
  const karaoke = vars.exampleEn
    ? `<div id="karaoke" class="clip" data-start="10.5" data-duration="4.5" data-track-index="7">${
        vars.exampleEn.trim().split(/\s+/)
          .map(w => `<span class="kw">${esc(w)}</span>`).join(" ")
      }</div>
      ${vars.examplePt ? `<div id="trans" class="clip" data-start="11.2" data-duration="3.8" data-track-index="8">${esc(vars.examplePt)}</div>` : ""}`
    : "";
  return `<!doctype html>
<html lang="pt-BR" data-resolution="portrait">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=1080, height=1920"/>
<script src="assets/gsap.min.js"></script>
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1080px;height:1920px;overflow:hidden;background:#080A0C;font-family:Arial,Helvetica,sans-serif}
#root{width:100%;height:100%;position:relative;overflow:hidden}
#bg{position:absolute;inset:-200px;background:radial-gradient(circle at 25% 18%,#1b2b3a 0%,transparent 45%),radial-gradient(circle at 85% 80%,#24351a 0%,transparent 42%),#080A0C}
.dot{position:absolute;border-radius:50%;background:#B8F34A;opacity:.25}
.ring{position:absolute;border:3px solid rgba(184,243,74,.35);border-radius:50%}
.safe{position:absolute;left:32px;right:173px;top:192px;bottom:326px}
.kicker{color:#B8F34A;font-size:34px;font-weight:800;letter-spacing:5px}
.word{color:#fff;font-size:118px;font-weight:900;line-height:1.02;margin-top:30px}
.word .w{display:inline-block}
.word .hl{color:#B8F34A}
.meaning{color:#fff;font-size:62px;font-weight:700;margin-top:64px}
.meaning b{color:#B8F34A}
#cs{margin-top:90px}
#cs .label{color:#A5A9AD;font-size:34px;font-weight:800;letter-spacing:4px}
#cs .pair{position:relative;height:170px;margin-top:26px}
#cs .tok{position:absolute;top:0;color:#fff;font-size:96px;font-weight:900}
#tokA{left:0}#tokB{left:430px}
#arc{position:absolute;left:60px;top:-64px;width:560px;height:90px;overflow:visible}
#arc path{fill:none;stroke:#B8F34A;stroke-width:7;stroke-linecap:round}
#spoken{color:#B8F34A;font-size:104px;font-weight:900;margin-top:6px}
#karaoke{position:absolute;left:0;right:0;bottom:170px;text-align:center;font-size:56px;font-weight:800;line-height:1.3;color:#5b6670;padding:0 10px}
#karaoke .kw{display:inline-block}
#karaoke .kw.on{color:#fff}
#trans{position:absolute;left:0;right:0;bottom:96px;text-align:center;color:#A5A9AD;font-size:44px}
#flash{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none}
#wipe{position:absolute;inset:0;background:linear-gradient(120deg,#B8F34A,#5eead4);transform:translateX(-110%)}
.bar{position:absolute;left:0;bottom:34px;width:100%;height:12px;background:#26313a;border-radius:8px;overflow:hidden}
.bar i{display:block;height:100%;width:0;background:#B8F34A}
#endcard{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:0 90px}
#endcard .big{color:#fff;font-size:92px;font-weight:900;line-height:1.08}
#endcard .big b{color:#B8F34A}
#endcard .sub{color:#A5A9AD;font-size:46px;margin-top:36px}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${duration}" data-width="1080" data-height="1920">
  <div id="bg" class="clip" data-start="0" data-duration="${duration}" data-track-index="0"></div>
  <div class="safe">
    <div class="kicker clip" data-start="0" data-duration="${duration - 3}" data-track-index="1">iHUB ENGLISH · CENA REAL</div>
    <div class="word clip" data-start="0.4" data-duration="${duration - 3.4}" data-track-index="2">${words}</div>
    <div id="meaning" class="meaning clip" data-start="3" data-duration="${duration - 6}" data-track-index="3">= ${esc(vars.meaningPt)}</div>
    ${cs}
    ${karaoke}
    <div class="bar clip" data-start="0" data-duration="${duration}" data-track-index="9"><i id="progress"></i></div>
  </div>
  <div id="wipe" class="clip" data-start="${duration - 3.2}" data-duration="1.2" data-track-index="10"></div>
  <div id="endcard" class="clip" data-start="${duration - 2.6}" data-duration="2.6" data-track-index="11">
    <div class="big">Uma palavra,<br/>muitos <b>significados</b>.</div>
    <div class="sub">Tudo depende do contexto · ihubenglish.com</div>
  </div>
  <div id="flash" class="clip" data-start="0" data-duration="${duration}" data-track-index="12"></div>
</div>
<script>
const bg=document.getElementById('bg');
[[120,300,14],[820,240,10],[240,900,8],[900,1100,16],[140,1500,12],[700,1650,9],[520,520,7],[60,700,9],[950,640,8],[420,1800,13]]
.forEach(function(p){const d=document.createElement('div');d.className='dot';d.style.cssText='left:'+p[0]+'px;top:'+p[1]+'px;width:'+p[2]+'px;height:'+p[2]+'px';bg.appendChild(d);});
[[760,150,260],[-90,1250,340],[620,1420,200]].forEach(function(p){const r=document.createElement('div');r.className='ring';r.style.cssText='left:'+p[0]+'px;top:'+p[1]+'px;width:'+p[2]+'px;height:'+p[2]+'px';bg.appendChild(r);});
window.__timelines=window.__timelines||{};
const tl=gsap.timeline({paused:true});
tl.fromTo('#bg',{x:-40,y:-30,scale:1.04},{x:40,y:30,scale:1.1,duration:${duration},ease:'sine.inOut'},0);
tl.to('.dot',{y:-46,opacity:.55,duration:3,ease:'sine.inOut',stagger:.22,yoyo:true,repeat:5},0);
tl.to('.ring',{scale:1.16,opacity:.5,duration:4.5,ease:'sine.inOut',stagger:.6,yoyo:true,repeat:3},0);
tl.fromTo('.kicker',{y:-40,opacity:0},{y:0,opacity:1,duration:.6,ease:'power3.out'},0.1);
tl.fromTo('.word .w',{y:90,opacity:0,rotate:4},{y:0,opacity:1,rotate:0,duration:.65,ease:'back.out(1.8)',stagger:.42},0.5);
tl.fromTo('#meaning',{y:60,opacity:0},{y:0,opacity:1,duration:.7,ease:'power3.out'},3);
const arcPath=document.getElementById('arcPath');
if(arcPath){const len=arcPath.getTotalLength();arcPath.style.strokeDasharray=len;arcPath.style.strokeDashoffset=len;
tl.fromTo('#cs .label',{opacity:0},{opacity:1,duration:.5},6);
tl.fromTo('#tokA',{x:-160,opacity:0},{x:0,opacity:1,duration:.6,ease:'power3.out'},6.2);
tl.fromTo('#tokB',{x:160,opacity:0},{x:0,opacity:1,duration:.6,ease:'power3.out'},6.2);
tl.to(arcPath,{strokeDashoffset:0,duration:1.1,ease:'power2.inOut'},7);
tl.to('#tokB',{x:-210,duration:.9,ease:'power2.inOut'},8.2);
tl.to('#tokA,#tokB',{color:'#B8F34A',duration:.4},8.9);
tl.fromTo('#spoken',{scale:.4,opacity:0},{scale:1,opacity:1,duration:.7,ease:'back.out(2.2)'},9.2);}
document.querySelectorAll('#karaoke .kw').forEach(function(kw,i){
tl.call(function(){kw.classList.add('on');},null,10.6+i*.32);
tl.fromTo(kw,{scale:1},{scale:1.14,duration:.16,yoyo:true,repeat:1},10.6+i*.32);});
tl.fromTo('#trans',{y:40,opacity:0},{y:0,opacity:1,duration:.6},11.4);
tl.to('#progress',{width:'100%',duration:${duration},ease:'none'},0);
tl.fromTo('#flash',{opacity:0},{opacity:.85,duration:.12,yoyo:true,repeat:1},${duration - 3.2});
tl.to('#wipe',{x:'110%',duration:1.1,ease:'power3.inOut'},${duration - 3.2});
tl.fromTo('#endcard',{opacity:0,scale:.92},{opacity:1,scale:1,duration:.7,ease:'back.out(1.6)'},${duration - 2.5});
window.__timelines['main']=tl;
</script>
</body>
</html>`;
}

/** Export do editor: enfileira e espera o fim (progresso na Central). */
export async function renderHyperframesAndWait(input: Parameters<typeof enqueueHyperframesRender>[0]): Promise<HyperframesRender> {
  const render = enqueueHyperframesRender(input);
  // Tetos de espera (26/12): sem isto, um render pendurado — ou preso
  // na fila atrás de um render anterior morto — deixava o Exportar MP4
  // em "Exportando..." para sempre, sem erro.
  const deadline = Date.now() + 95 * 60 * 1000;
  const queuedSince = Date.now();
  let missingSince: number | null = null;
  for (;;) {
    if (Date.now() > deadline) {
      cancelHyperframesRender(render.id);
      throw new Error("render HyperFrames excedeu 95 min e foi cancelado — tente de novo ou um trecho menor");
    }
    const current = loadHyperframesRenders().find(r => r.id === render.id);
    if (!current) {
      // Render sumiu da fila persistida: sem este teto o export
      // esperava os 95 min mudo em 0% (Bora, 26/12).
      missingSince ??= Date.now();
      if (Date.now() - missingSince > 15_000) {
        throw new Error(
          "o render não ficou registrado na fila do HyperFrames " +
          "Feche e reabra o Nova e tente de novo.",
        );
      }
    } else {
      missingSince = null;
    }
    if (current && isQueuedStalled(current.status, Date.now() - queuedSince)) {
      cancelHyperframesRender(render.id);
      throw new Error(
        "o render ficou na fila por mais de 90s sem começar — outro render anterior " +
        "provavelmente está pendurado na frente. Cancele os renders antigos em " +
        "Configurações → HyperFrames, feche e reabra o Nova e tente de novo.",
      );
    }
    if (current && (current.status === "done" || current.status === "failed" || current.status === "cancelled")) {
      if (current.status !== "done") throw new Error(current.error || "render HyperFrames cancelado");
      return current;
    }
    await new Promise(resolve => setTimeout(resolve, 800));
  }
}
