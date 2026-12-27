/**
 * Timeline TTK -> composição HyperFrames (HTML + GSAP), 23/12/2026.
 *
 * Causa da qualidade fraca do export: o preview é DOM/CSS e o export
 * TTK reimplementa tudo em FFmpeg (drawtext/ASS/expressões) — aproxima,
 * nunca iguala. Aqui a MESMA composição HTML/GSAP alimenta o preview
 * (iframe, fitToViewport) e o render HyperFrames (Chrome headless
 * frame a frame): preview = export, por construção.
 *
 * Convenções HyperFrames: cada camada é `.clip` com data-start/
 * data-duration (segundos); mídia usa data-media-start (trim) e
 * data-volume; GSAP anima o filho `.anim`, nunca o `.clip` timed
 * (lint gsap_animates_clip_element). Timeline registrada em
 * window.__timelines["main"], pausada, só fromTo (seek determinístico).
 */
import type { MediaAsset } from "../ttk/legacy/shared/types";
import type { TimelineClip } from "../ttk/legacy/features/timeline/model";
import { clipDuration } from "../ttk/legacy/features/timeline/model";
import type { MotionGraphic } from "../ttk/legacy/features/motion-graphics/model";
import { captionWordsForKaraoke, motionAnimationTiming, parseAccentSegments } from "../ttk/legacy/features/motion-graphics/model";
import type { MotionElement } from "../ttk/legacy/features/motion-graphics/elements";
import type { ImageOverlay } from "../ttk/legacy/features/image-overlays/model";
import type { LayerKeyframes } from "../ttk/legacy/features/motion-graphics/keyframes";
import { anim25dTransformAt } from "../ttk/legacy/features/motion-graphics/animation-2-5d";
import { depthCanvasConfig, depthRuntimeScript } from "../ttk/legacy/features/motion-graphics/depth-2-5d";
import { rigCanvasConfig, rigRuntimeScript } from "../ttk/legacy/features/motion-graphics/rig";
import { VIDEO_FORMATS, type VideoFormat } from "../ttk/legacy/features/video-format";

export type TimelineCompositionInput = {
  clips: TimelineClip[];
  assets: MediaAsset[];
  /** assetId -> src (export: "assets/<arquivo>"; preview: URL do arquivo). */
  assetSrc: Record<string, string>;
  motion: MotionGraphic[];
  imageOverlays: ImageOverlay[];
  motionElements: MotionElement[];
  durationMs: number;
  /** Canvas do formato (vertical 1080×1920 padrão; aula longa 1920×1080). */
  format?: VideoFormat;
  /** Export: "assets/gsap.min.js" (local). Preview: CDN ou mesmo caminho. */
  gsapSrc?: string;
  /** Preview no editor: escala p/ caber e dirige playhead/mídia sozinho. */
  fitToViewport?: boolean;
};

type Tween = {
  target: string;
  from: Record<string, string | number>;
  to: Record<string, string | number>;
  at: number;
  duration: number;
  ease?: string;
  stagger?: number;
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sec = (ms: number) => Math.max(0, ms / 1000);
const f3 = (n: number) => Number(n.toFixed(3));
const safeId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "-");

function rgba(hex: string, opacity: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, opacity))})`;
}

const EASE: Record<string, string> = {
  linear: "none", easeIn: "power2.in", easeOut: "power2.out",
  easeInOut: "power2.inOut", easeOutExpo: "expo.out", easeOutBack: "back.out(1.7)",
};

function keyframeTweens(id: string, item: { x: number; y: number; startMs: number }, keyframes?: LayerKeyframes, format: VideoFormat = VIDEO_FORMATS.vertical): Tween[] {
  if (!keyframes) return [];
  const tweens: Tween[] = [];
  const depthTweens: Array<{ id: string; start: number; dur: number }> = [];
  const prop = (name: string, css: (v: number) => Record<string, string | number>) => {
    const track = [...(keyframes[name as keyof LayerKeyframes] ?? [])].sort((a, b) => a.timeMs - b.timeMs);
    for (let i = 0; i < track.length - 1; i++) {
      tweens.push({
        target: `#${id} .anim`,
        from: css(track[i].value), to: css(track[i + 1].value),
        at: sec(item.startMs + track[i].timeMs),
        duration: Math.max(0.001, sec(track[i + 1].timeMs - track[i].timeMs)),
        ease: EASE[track[i].easing] ?? "none",
      });
    }
  };
  prop("x", v => ({ x: (v - item.x) / 100 * format.width }));
  prop("y", v => ({ y: (v - item.y) / 100 * format.height }));
  prop("scale", v => ({ scale: v }));
  prop("rotation", v => ({ rotation: v }));
  prop("opacity", v => ({ opacity: v }));
  return tweens;
}


/**
 * Painel 2.5D no export: tween de câmera/parallax no wrapper .cam25
 * (a entrada continua no .anim filho, sem brigar pela mesma prop).
 * Mesma fórmula do preview DOM: preview = export.
 */
function cam25dTween(id: string, item: MotionElement): Tween[] {
  if (!item.anim25d || item.kind === "progress-bar") return [];
  const from = anim25dTransformAt(item.anim25d, 0);
  const to = anim25dTransformAt(item.anim25d, 1);
  return [{
    target: `#${id} .cam25`,
    from: { x: f3(from.xPx), y: f3(from.yPx), scale: f3(from.scale) },
    to: { x: f3(to.xPx), y: f3(to.yPx), scale: f3(to.scale) },
    at: sec(item.startMs), duration: Math.max(0.05, sec(item.endMs - item.startMs)),
    ease: "sine.inOut",
  }];
}
const wrapCam25d = (item: MotionElement, inner: string) =>
  item.anim25d && item.kind !== "progress-bar"
    ? `<div class="cam25" style="width:100%;height:100%">${inner}</div>` : inner;

function presetTweens(id: string, item: MotionGraphic): Tween[] {
  const { entranceDurationMs, typewriterDurationMs } = motionAnimationTiming(item);
  const at = sec(item.startMs);
  const dur = Math.max(0.05, sec(entranceDurationMs));
  const target = `#${id} .anim`;
  switch (item.preset) {
    case "none": return [];
    case "pop": return [{ target, from: { scale: 0.35, opacity: 0 }, to: { scale: 1, opacity: 1 }, at, duration: dur, ease: "back.out(1.8)" }];
    case "slide": return [{ target, from: { x: 320, opacity: 0 }, to: { x: 0, opacity: 1 }, at, duration: dur, ease: "power3.out" }];
    case "zoom": return [{ target, from: { scale: 2.4, opacity: 0 }, to: { scale: 1, opacity: 1 }, at, duration: dur, ease: "power3.out" }];
    case "impact": return [
      { target, from: { scale: 3, opacity: 0 }, to: { scale: 0.88, opacity: 1 }, at, duration: dur * 0.65, ease: "power2.in" },
      { target, from: { scale: 0.88 }, to: { scale: 1 }, at: at + dur * 0.65, duration: dur * 0.35, ease: "power2.out" },
    ];
    case "typewriter":
    case "words":
    case "letters":
    case "words-slide": {
      const stagger = (item.staggerMs ?? (item.preset === "letters" ? 45 : 90)) / 1000;
      const unit = item.preset === "typewriter"
        ? Math.max(0.03, sec(typewriterDurationMs) / Math.max(1, item.text.length))
        : Math.max(0.05, sec(item.unitDurationMs ?? 450));
      const from: Record<string, string | number> = item.preset === "words-slide"
        ? { x: -120, opacity: 0 }
        : item.preset === "typewriter" ? { opacity: 0 } : { y: item.risePx ?? 42, opacity: 0, scale: 0.92 };
      const to: Record<string, string | number> = item.preset === "words-slide" ? { x: 0, opacity: 1 } : item.preset === "typewriter" ? { opacity: 1 } : { y: 0, opacity: 1, scale: 1 };
      return [{ target: `#${id} .unit`, from, to, at, duration: unit, ease: "expo.out", stagger: item.preset === "typewriter" ? unit : stagger }];
    }
    default: return [{ target, from: { y: 60, opacity: 0 }, to: { y: 0, opacity: 1 }, at, duration: dur, ease: "power3.out" }];
  }
}

function accentHtml(text: string, color: string, accent: string, units: boolean): string {
  return parseAccentSegments(text).map(seg => {
    const style = `color:${seg.accent ? accent : color}`;
    if (!units) return `<span style="${style}">${esc(seg.text)}</span>`;
    return seg.text.split(/(\s+)/).map(tok =>
      /^\s+$/.test(tok) || !tok ? esc(tok) : `<span class="unit" style="${style};display:inline-block">${esc(tok)}</span>`).join("");
  }).join("");
}

export function buildTimelineComposition(input: TimelineCompositionInput): string {
  const format = input.format ?? VIDEO_FORMATS.vertical;
  const W = format.width, H = format.height;
  const duration = Math.max(0.1, sec(input.durationMs));
  const tweens: Tween[] = [];
  const depthTweens: Array<{ id: string; start: number; dur: number }> = [];
  const rigTweens: Array<{ id: string; start: number; dur: number }> = [];
  const layers: string[] = [];
  let track = 0;
  const assetById = new Map(input.assets.map(a => [a.id, a]));

  // Fundo navy (explicação sem cena / gaps): nunca frame transparente.
  layers.push(`<div id="hf-bg" class="clip" data-start="0" data-duration="${f3(duration)}" data-track-index="${track++}" style="position:absolute;inset:0;background:radial-gradient(circle at 25% 15%,#16283d 0%,transparent 50%),radial-gradient(circle at 85% 85%,#1d2b16 0%,transparent 45%),#0b1425;z-index:0"></div>`);

  for (const clip of input.clips) {
    const asset = assetById.get(clip.assetId);
    const src = input.assetSrc[clip.assetId];
    if (!asset || !src) continue;
    const start = sec(clip.timelineStartMs);
    const dur = Math.max(0.01, sec(clipDuration(clip)));
    const id = `clip-${safeId(clip.id)}`;
    const volume = clip.muted ? 0 : Math.max(0, Math.min(3.98, (clip.volume ?? 100) / 100));
    if (asset.kind === "video") {
      layers.push(`<video id="${id}" class="clip" src="${esc(src)}" data-start="${f3(start)}" data-duration="${f3(dur)}" data-media-start="${f3(sec(clip.sourceStartMs))}" data-track-index="${track++}" ${volume > 0 ? `data-has-audio="true" data-volume="${f3(volume)}"` : "muted"} playsinline style="position:absolute;left:0;top:0;width:${W}px;height:${H}px;object-fit:contain;background:#000;z-index:1"></video>`);
    } else if (asset.kind === "audio") {
      layers.push(`<audio id="${id}" class="clip" src="${esc(src)}" data-start="${f3(start)}" data-duration="${f3(dur)}" data-media-start="${f3(sec(clip.sourceStartMs))}" data-volume="${f3(volume)}" data-track-index="${track++}"></audio>`);
    } else {
      layers.push(`<img id="${id}" class="clip" src="${esc(src)}" data-start="${f3(start)}" data-duration="${f3(dur)}" data-track-index="${track++}" style="position:absolute;left:0;top:0;width:${W}px;height:${H}px;object-fit:contain;z-index:1"/>`);
    }
  }

  for (const item of input.motionElements.filter(e => e.visible !== false && e.kind !== "null")) {
    const id = `el-${safeId(item.id)}`;
    const start = sec(item.startMs), dur = Math.max(0.01, sec(item.endMs - item.startMs));
    const entrance = Math.max(0.05, sec(item.entranceDurationMs || 500));
    let inner = "";
    if (item.kind === "progress-bar") {
      inner = `<div class="anim" style="width:100%;height:100%;background:${esc(item.backgroundColor)}"><div id="${id}-fill" style="height:100%;width:0;background:${esc(item.color)}"></div></div>`;
      tweens.push({ target: `#${id}-fill`, from: { width: "0%" }, to: { width: "100%" }, at: 0, duration: duration, ease: "none" });
      layers.push(`<div id="${id}" class="clip" data-start="0" data-duration="${f3(duration)}" data-track-index="${track++}" style="position:absolute;left:${Math.round(W * 0.03)}px;width:${Math.round(W * 0.75)}px;${item.progressPosition === "top" ? `top:${Math.round(H * 0.104)}px` : `bottom:${Math.round(H * 0.17)}px`};height:${Math.max(6, item.height)}px;z-index:40">${inner}</div>`);
      continue;
    }
    if (item.kind === "background") {
      inner = `<div class="anim" style="width:100%;height:100%;background:radial-gradient(circle at 30% 20%,${esc(item.accentColor)}55,transparent 55%),radial-gradient(circle at 80% 85%,${esc(item.color)}44,transparent 50%),${esc(item.backgroundColor)}"></div>`;
      tweens.push({ target: `#${id} .anim`, from: { scale: 1.05, x: -30 }, to: { scale: 1.14, x: 30 }, at: start, duration: dur, ease: "sine.inOut" });
      tweens.push(...cam25dTween(id, item));
      layers.push(`<div id="${id}" class="clip" data-start="${f3(start)}" data-duration="${f3(dur)}" data-track-index="${track++}" style="position:absolute;inset:0;z-index:0">${wrapCam25d(item, inner)}</div>`);
      continue;
    }
    if (item.kind === "shape") {
      const radius = item.shape === "circle" ? "50%" : item.shape === "line" || item.shape === "underline" ? "999px" : "28px";
      inner = `<div class="anim" style="width:100%;height:100%;background:${esc(item.color)};border-radius:${radius};opacity:${item.opacity}${item.glowEnabled ? `;box-shadow:0 0 ${item.glowRadius}px ${esc(item.glowColor)}` : ""}"></div>`;
    } else {
      inner = `<div class="anim" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;text-align:center;background:${item.kind === "lower-third" ? rgba(item.backgroundColor, 0.94) : "transparent"};border-radius:28px;padding:24px 36px;font-size:${item.fontSize}px;font-weight:900;line-height:1.15;color:${esc(item.color)};text-shadow:0 3px 18px rgba(0,0,0,.85)"><div>${accentHtml(item.text, item.color, item.accentColor, false)}</div></div>`;
    }
    if (item.entrance === "fade") tweens.push({ target: `#${id} .anim`, from: { opacity: 0 }, to: { opacity: 1 }, at: start, duration: entrance, ease: "power2.out" });
    if (item.entrance === "slide-left") tweens.push({ target: `#${id} .anim`, from: { x: -260, opacity: 0 }, to: { x: 0, opacity: 1 }, at: start, duration: entrance, ease: "power3.out" });
    if (item.entrance === "slide-up") tweens.push({ target: `#${id} .anim`, from: { y: 160, opacity: 0 }, to: { y: 0, opacity: 1 }, at: start, duration: entrance, ease: "power3.out" });
    if (item.entrance === "pop") tweens.push({ target: `#${id} .anim`, from: { scale: 0.4, opacity: 0 }, to: { scale: 1, opacity: 1 }, at: start, duration: entrance, ease: "back.out(1.9)" });
    tweens.push(...keyframeTweens(id, item, item.keyframes, format));
    tweens.push(...cam25dTween(id, item));
    layers.push(`<div id="${id}" class="clip" data-start="${f3(start)}" data-duration="${f3(dur)}" data-track-index="${track++}" style="position:absolute;left:${item.x}%;top:${item.y}%;width:${item.width}px;height:${item.height}px;transform:translate(-50%,-50%);z-index:20">${wrapCam25d(item, inner)}</div>`);
  }

  for (const overlay of input.imageOverlays.filter(o => o.visible !== false)) {
    const src = input.assetSrc[overlay.assetId];
    if (!src && !overlay.rig) continue;
    const id = `ov-${safeId(overlay.id)}`;
    const start = sec(overlay.startMs), dur = Math.max(0.01, sec(overlay.endMs - overlay.startMs));
    const entrance = Math.max(0.05, sec(overlay.entranceDurationMs ?? 600));
    const anim = overlay.entranceAnimation ?? "none";
    if (anim === "fade") tweens.push({ target: `#${id} .anim`, from: { opacity: 0 }, to: { opacity: 1 }, at: start, duration: entrance, ease: "power2.out" });
    if (anim.startsWith("slide")) {
      const axis = anim === "slide-left" || anim === "slide-right" ? "x" : "y";
      const from = anim === "slide-left" || anim === "slide-up" ? -240 : 240;
      tweens.push({ target: `#${id} .anim`, from: { [axis]: from, opacity: 0 }, to: { [axis]: 0, opacity: 1 }, at: start, duration: entrance, ease: "power3.out" });
    }
    if (overlay.rig) {
      // Rig de personagem: canvas que TROCA os assets (SVG por código)
      // conforme rigPoseAt amostrado — mesmo desenho do preview DOM.
      rigTweens.push({ id, start, dur });
      layers.push(`<div id="${id}" class="clip" data-start="${f3(start)}" data-duration="${f3(dur)}" data-track-index="${track++}" style="position:absolute;left:${overlay.x}%;top:${overlay.y}%;width:${overlay.width}px;height:${overlay.height}px;transform:translate(-50%,-50%);z-index:25"><canvas class="anim rig" width="${Math.max(2, Math.round(overlay.width))}" height="${Math.max(2, Math.round(overlay.height))}" data-rig-config="${esc(JSON.stringify(rigCanvasConfig(overlay.rig, Math.round(dur * 1000))))}" style="width:100%;height:100%;display:block"></canvas></div>`);
      continue;
    }
    if (overlay.depth25d) {
      // Imagem única (depth): canvas WebGL com o mesmo shader do
      // mini-preview do painel; tween anima {p} e redesenha (seek
      // determinístico). Mapa: asset importado ou PNG pintado.
      const tag = overlay.depth25d;
      const mapSrc = tag.mapKind === "asset" && tag.mapAssetId ? input.assetSrc[tag.mapAssetId]
        : tag.mapKind === "painted" ? tag.paintedMap : undefined;
      depthTweens.push({ id, start, dur });
      layers.push(`<div id="${id}" class="clip" data-start="${f3(start)}" data-duration="${f3(dur)}" data-track-index="${track++}" style="position:absolute;left:${overlay.x}%;top:${overlay.y}%;width:${overlay.width}px;height:${overlay.height}px;transform:translate(-50%,-50%);z-index:25"><canvas class="anim depth25d" width="${Math.max(2, Math.round(overlay.width))}" height="${Math.max(2, Math.round(overlay.height))}" data-depth-image="${esc(src)}"${mapSrc ? ` data-depth-map="${esc(mapSrc)}"` : ""} data-depth-config="${esc(JSON.stringify(depthCanvasConfig(tag)))}" style="width:100%;height:100%;display:block"></canvas></div>`);
      continue;
    }
    layers.push(`<div id="${id}" class="clip" data-start="${f3(start)}" data-duration="${f3(dur)}" data-track-index="${track++}" style="position:absolute;left:${overlay.x}%;top:${overlay.y}%;width:${overlay.width}px;height:${overlay.height}px;transform:translate(-50%,-50%);z-index:25"><img class="anim" src="${esc(src)}" style="width:100%;height:100%;object-fit:contain;display:block"/></div>`);
  }

  for (const item of input.motion.filter(m => m.visible !== false)) {
    const id = `tx-${safeId(item.id)}`;
    const start = sec(item.startMs), dur = Math.max(0.01, sec(item.endMs - item.startMs));
    const units = ["words", "letters", "words-slide", "typewriter"].includes(item.preset);
    let content: string;
    if (item.isCaption && item.captionMode === "karaoke") {
      const words = captionWordsForKaraoke(item.captionWords, item.captionEnglish || item.text, item.startMs, item.endMs);
      content = words.map((w, i) => {
        tweens.push({ target: `#${id} .kw-${i}`, from: { color: item.color }, to: { color: item.accent }, at: sec(w.startMs), duration: 0.01, ease: "none" });
        return `<span class="kw kw-${i}" style="color:${esc(item.color)}">${esc(w.text)}</span>`;
      }).join(" ");
      if (item.captionTranslation) content += `<div style="font-size:0.72em;color:#d8d4df;margin-top:10px">${esc(item.captionTranslation)}</div>`;
    } else if (item.isCaption) {
      const en = item.captionEnglish || item.text;
      content = accentHtml(en, item.color, item.accent, false)
        + (item.captionTranslation && item.captionMode !== "source"
          ? `<div style="font-size:0.72em;color:#d8d4df;margin-top:10px">${esc(item.captionTranslation)}</div>` : "");
    } else {
      content = accentHtml((item.icon ? item.icon + " " : "") + item.text, item.color, item.accent, units)
        .replace(/\n/g, "<br/>");
    }
    tweens.push(...presetTweens(id, item));
    tweens.push(...keyframeTweens(id, item, item.isCaption ? undefined : item.keyframes, format));
    if (item.exitFade) tweens.push({ target: `#${id} .anim`, from: { opacity: 1 }, to: { opacity: 0 }, at: Math.max(start, start + dur - 0.25), duration: 0.25, ease: "power1.in" });
    const width = item.isCaption
      ? Math.min(format.cardMaxWidthPx, (item.captionWidth ?? format.caption.widthPct) / 100 * W)
      : format.cardMaxWidthPx;
    const box = item.isCaption
      ? `background:${rgba(item.captionBackgroundColor || "#0b1425", item.captionBackgroundOpacity ?? 0.94)};padding:${item.captionPaddingEm ?? 0.32}em .55em;border-radius:24px;`
      : "text-shadow:0 3px 18px rgba(0,0,0,.85),0 1px 3px rgba(0,0,0,.9);";
    layers.push(`<div id="${id}" class="clip" data-start="${f3(start)}" data-duration="${f3(dur)}" data-track-index="${track++}" style="position:absolute;left:${item.x}%;top:${item.y}%;width:${f3(width)}px;transform:translate(-50%,-50%);z-index:30"><div class="anim" style="${box}font-family:${esc(item.fontFamily || "Arial")},Arial,sans-serif;font-size:${item.fontSize}px;font-weight:${item.fontWeight || 900};line-height:1.18;text-align:${item.textAlign || "center"};color:${esc(item.color)};white-space:pre-wrap;overflow-wrap:break-word">${content}</div></div>`);
  }

  const fit = input.fitToViewport;
  return `<!doctype html>
<html lang="pt-BR" data-resolution="${W >= H ? "landscape" : "portrait"}">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=${W}, height=${H}"/>
<script src="${esc(input.gsapSrc ?? "assets/gsap.min.js")}"></script>
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:#000;font-family:Arial,Helvetica,sans-serif}
#root{width:${W}px;height:${H}px;position:relative;overflow:hidden;transform-origin:top left}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${f3(duration)}" data-width="${W}" data-height="${H}">
${layers.join("\n")}
</div>
<script>
window.__timelines = window.__timelines || {};
var tl = gsap.timeline({ paused: true });
var TWEENS = ${JSON.stringify(tweens)};
TWEENS.forEach(function (t) {
  var vars = Object.assign({}, t.to, { duration: t.duration, ease: t.ease || "power2.out" });
  if (t.stagger) vars.stagger = t.stagger;
  tl.fromTo(t.target, t.from, vars, t.at);
});
${depthTweens.length ? depthRuntimeScript() + "\n" + depthTweens.map(d =>
  `(function(){ var c = document.querySelector("#${d.id} canvas.depth25d"); var st = { p: 0 }; window.__depth25d.draw(c, 0); tl.to(st, { p: 1, duration: ${f3(d.dur)}, ease: "none", onUpdate: function(){ window.__depth25d.draw(c, st.p); } }, ${f3(d.start)}); })();`
).join("\n") : ""}
${rigTweens.length ? rigRuntimeScript() + "\n" + rigTweens.map(d =>
  `(function(){ var c = document.querySelector("#${d.id} canvas.rig"); var st = { ms: 0 }; window.__rig.draw(c, 0); tl.to(st, { ms: ${Math.round(d.dur * 1000)}, duration: ${f3(d.dur)}, ease: "none", onUpdate: function(){ window.__rig.draw(c, st.ms); } }, ${f3(d.start)}); })();`
).join("\n") : ""}
tl.to({}, { duration: ${f3(duration)} }, 0);
window.__timelines["main"] = tl;
${fit ? `
(function previewDriver() {
  var root = document.getElementById("root");
  function fit() { var s = Math.min(innerWidth / ${W}, innerHeight / ${H}); root.style.transform = "scale(" + s + ")"; }
  addEventListener("resize", fit); fit();
  var clips = Array.prototype.slice.call(document.querySelectorAll(".clip"));
  var fixed = parseFloat(new URLSearchParams(location.search).get("t") || "NaN");
  var started = performance.now() - (isNaN(fixed) ? 0 : fixed * 1000);
  function frame(now) {
    var t = ((now - started) / 1000) % ${f3(duration)};
    tl.seek(t);
    clips.forEach(function (el) {
      var s = parseFloat(el.getAttribute("data-start") || "0");
      var d = parseFloat(el.getAttribute("data-duration") || "${f3(duration)}");
      var on = t >= s && t < s + d;
      el.style.visibility = on ? "visible" : "hidden";
      if ((el.tagName === "VIDEO" || el.tagName === "AUDIO") && on) {
        var want = parseFloat(el.getAttribute("data-media-start") || "0") + (t - s);
        if (Math.abs(el.currentTime - want) > 0.35) { try { el.currentTime = want; } catch (e) {} }
        if (el.paused) el.play().catch(function () {});
      } else if ((el.tagName === "VIDEO" || el.tagName === "AUDIO") && !el.paused) el.pause();
    });
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();` : ""}
</script>
</body>
</html>`;
}

/* ---------------- Templates motion (modelos mapeados) ---------------- */

export type MotionTemplateId = "ingles-1-minuto" | "expressao-contextos" | "tente-falar" | "cena-filme-explicada";

export const MOTION_TEMPLATES: Array<{ id: MotionTemplateId; label: string; hint: string }> = [
  { id: "ingles-1-minuto", label: "Inglês em 1 minuto", hint: "Cena 0–16s, ilustrações + narração, fecho Hubi — exatos 60s" },
  { id: "expressao-contextos", label: "Expressão em contextos", hint: "Card EN/PT fixo, 4 contextos, loop sem narração" },
  { id: "tente-falar", label: "Tente falar", hint: "5 cards PT/EN/pronúncia com pausa 'sua vez!'" },
  { id: "cena-filme-explicada", label: "Cena de filme explicada", hint: "Cena com legenda, significado, exemplo, fecho iHub" },
];

let seq = 0;
const layer = (partial: Partial<MotionGraphic> & Pick<MotionGraphic, "text" | "startMs" | "endMs">): MotionGraphic => ({
  id: `tpl-${++seq}`, preset: "words", color: "#ffffff", accent: "#ff8a1e", fontSize: 64,
  x: 43.5, y: 50, sound: "none", durationMs: partial.endMs - partial.startMs, ...partial,
});

/** Inglês em 1 minuto: cena, ilustrações, cards EN, fecho — 60.000 ms. */
export function inglesEmUmMinutoComposition(vars: {
  expression: string; meaningPt: string; exampleEn: string; examplePt: string;
  sceneSrc?: string; sceneStartMs?: number; narrationSrc?: string;
  illustrations?: string[]; question: string; gsapSrc?: string; fitToViewport?: boolean;
}): string {
  const assets: MediaAsset[] = [];
  const assetSrc: Record<string, string> = {};
  const clips: TimelineClip[] = [];
  const overlays: ImageOverlay[] = [];
  const addAsset = (id: string, kind: MediaAsset["kind"], src: string) => {
    assets.push({ id, name: id, originalName: id, kind, mimeType: "", sizeBytes: 0, relativePath: src, source: "local", createdAt: "" });
    assetSrc[id] = src;
  };
  if (vars.sceneSrc) {
    addAsset("scene", "video", vars.sceneSrc);
    clips.push({ id: "scene", assetId: "scene", sourceStartMs: vars.sceneStartMs ?? 0, sourceEndMs: (vars.sceneStartMs ?? 0) + 16300, timelineStartMs: 0, volume: 100 });
  }
  if (vars.narrationSrc) {
    addAsset("narration", "audio", vars.narrationSrc);
    clips.push({ id: "narration", assetId: "narration", sourceStartMs: 0, sourceEndMs: 42060, timelineStartMs: 17300, volume: 100 });
  }
  (vars.illustrations ?? []).slice(0, 4).forEach((src, i) => {
    addAsset(`illus-${i}`, "image", src);
    overlays.push({ id: `illus-${i}`, assetId: `illus-${i}`, startMs: 16300 + i * 9350, endMs: 16300 + (i + 1) * 9350, x: 43.5, y: 42, width: 810, height: 900, soundVolume: 0, entranceAnimation: "fade", entranceDurationMs: 500 });
  });
  const motion = [
    layer({ text: `INGLÊS EM 1 MINUTO\n*${vars.expression}*`, startMs: 0, endMs: 3000, y: 18, fontSize: 72, preset: "pop" }),
    layer({ text: `*${vars.expression}*`, startMs: 17300, endMs: 25640, y: 72, fontSize: 110, preset: "impact" }),
    layer({ text: vars.meaningPt, startMs: 25640, endMs: 34240, y: 74, fontSize: 58 }),
    layer({ text: `*${vars.exampleEn}*`, startMs: 46000, endMs: 53680, y: 72, fontSize: 62 }),
    layer({ text: vars.examplePt, startMs: 46000, endMs: 53680, y: 80, fontSize: 48, color: "#d8d4df" }),
    layer({ text: `${vars.question}\n*iHub English · grátis · link na bio*`, startMs: 53680, endMs: 60000, y: 62, fontSize: 64, preset: "pop" }),
  ];
  return buildTimelineComposition({
    clips, assets, assetSrc, motion, imageOverlays: overlays,
    motionElements: [{ id: "progress", kind: "progress-bar", text: "", startMs: 0, endMs: 60000, x: 43.5, y: 82, width: 810, height: 12, fontSize: 12, color: "#ff8a1e", accentColor: "#ff8a1e", backgroundColor: "#26313a", opacity: 1, shape: "rounded-rect", entrance: "none", entranceDurationMs: 0, progressPosition: "bottom", glowEnabled: false, glowColor: "#ff8a1e", glowRadius: 0, glowIntensity: 0, glowPulse: false }],
    durationMs: 60000, gsapSrc: vars.gsapSrc, fitToViewport: vars.fitToViewport,
  });
}
