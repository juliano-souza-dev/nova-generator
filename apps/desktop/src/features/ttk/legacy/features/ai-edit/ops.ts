import type { MotionGraphic } from "../motion-graphics/model";
import { sceneSpecToMotionGraphics } from "../motion-graphics/super-json-import";
import { validateSceneSpec } from "../../shared/scene-spec";

/**
 * Modo "Editar como IA": operações de texto que a IA escreve em
 * ai-edit.json e o editor aplica em tempo real. Formato documentado em
 * docs/ai-edit.md. Este módulo é puro: recebe as camadas atuais e devolve
 * as próximas, sem tocar em React/Tauri — erros viram mensagens, nunca
 * exceção que derrube o editor.
 *
 * Escopo v1: camadas de texto (textLayers). Legendas (isCaption) nunca são
 * criadas/alteradas/removidas por aqui.
 */

export type AiEditResult = {
  next: MotionGraphic[];
  applied: number;
  errors: string[];
  /** Último elemento criado/alterado, para seleção no editor. */
  lastTouchedId: string | null;
};

const PRESETS = ["pop", "slide", "zoom", "typewriter", "impact", "composition"] as const;
const SOUNDS = ["pop", "whoosh", "impact", "click", "none"] as const;
const ALIGNS = ["left", "center", "right"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Patch parcial válido de um MotionGraphic a partir de campos crus da IA. */
function readPatch(raw: Record<string, unknown>): Partial<MotionGraphic> {
  const patch: Partial<MotionGraphic> = {};
  if (typeof raw.text === "string") patch.text = raw.text;
  if (typeof raw.icon === "string") patch.icon = raw.icon;
  const startMs = asNumber(raw.startMs);
  if (startMs !== undefined) patch.startMs = Math.max(0, Math.round(startMs));
  const endMs = asNumber(raw.endMs);
  if (endMs !== undefined) patch.endMs = Math.max(0, Math.round(endMs));
  const durationMs = asNumber(raw.durationMs);
  if (durationMs !== undefined && patch.endMs === undefined) {
    const base = patch.startMs ?? 0;
    patch.endMs = base + Math.max(100, Math.round(durationMs));
  }
  const x = asNumber(raw.x);
  if (x !== undefined) patch.x = clamp(x, 0, 100);
  const y = asNumber(raw.y);
  if (y !== undefined) patch.y = clamp(y, 0, 100);
  const fontSize = asNumber(raw.fontSize);
  if (fontSize !== undefined) patch.fontSize = clamp(Math.round(fontSize), 8, 400);
  const fontWeight = asNumber(raw.fontWeight);
  if (fontWeight !== undefined) patch.fontWeight = clamp(Math.round(fontWeight), 100, 1000);
  const color = asString(raw.color);
  if (color) patch.color = color;
  const accent = asString(raw.accent);
  if (accent) patch.accent = accent;
  const fontFamily = asString(raw.fontFamily);
  if (fontFamily) patch.fontFamily = fontFamily;
  if (ALIGNS.includes(raw.textAlign as (typeof ALIGNS)[number])) {
    patch.textAlign = raw.textAlign as MotionGraphic["textAlign"];
  }
  if (PRESETS.includes(raw.preset as (typeof PRESETS)[number])) {
    patch.preset = raw.preset as MotionGraphic["preset"];
  }
  if (SOUNDS.includes(raw.sound as (typeof SOUNDS)[number])) {
    patch.sound = raw.sound as MotionGraphic["sound"];
  }
  const entrance = asNumber(raw.entranceDurationMs);
  if (entrance !== undefined) patch.entranceDurationMs = clamp(Math.round(entrance), 100, 10000);
  if (typeof raw.visible === "boolean") patch.visible = raw.visible;
  return patch;
}

function normalizeTiming(item: MotionGraphic): MotionGraphic {
  const startMs = Math.max(0, Math.round(item.startMs));
  const endMs = Math.max(startMs + 100, Math.round(item.endMs));
  return { ...item, startMs, endMs, durationMs: endMs - startMs };
}

function newTextLayer(id: string, raw: Record<string, unknown>): MotionGraphic {
  const patch = readPatch(raw);
  const startMs = patch.startMs ?? 0;
  return normalizeTiming({
    id,
    text: patch.text ?? "TEXTO",
    icon: patch.icon ?? "",
    fontFamily: patch.fontFamily ?? "Arial",
    fontWeight: patch.fontWeight ?? 900,
    textAlign: patch.textAlign ?? "center",
    startMs,
    endMs: patch.endMs ?? startMs + 3000,
    durationMs: 3000,
    entranceDurationMs: patch.entranceDurationMs ?? 700,
    preset: patch.preset ?? "pop",
    typewriterDurationMs: 1500,
    color: patch.color ?? "#ffffff",
    accent: patch.accent ?? "#B8F34A",
    fontSize: patch.fontSize ?? 72,
    x: patch.x ?? 50,
    y: patch.y ?? 72,
    sound: patch.sound ?? "none",
    soundId: "",
    soundVolume: 80,
    visible: patch.visible ?? true,
  });
}

export function applyAiEditOps(current: MotionGraphic[], content: string): AiEditResult {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    return { next: current, applied: 0, errors: [`JSON inválido: ${String(error)}`], lastTouchedId: null };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.ops)) {
    return {
      next: current,
      applied: 0,
      errors: ['Formato esperado: { "version": "1.0", "ops": [ ... ] }.'],
      lastTouchedId: null,
    };
  }
  if (parsed.version !== undefined && parsed.version !== "1.0") {
    errors.push(`Versão "${String(parsed.version)}" desconhecida; tentando aplicar mesmo assim.`);
  }

  let next = [...current];
  let applied = 0;
  let lastTouchedId: string | null = null;

  const upsert = (item: MotionGraphic) => {
    const index = next.findIndex(existing => existing.id === item.id && !existing.isCaption);
    if (index >= 0) next[index] = item;
    else next = [...next, item];
    lastTouchedId = item.id;
  };

  parsed.ops.forEach((rawOp, opIndex) => {
    const label = `op ${opIndex + 1}`;
    if (!isRecord(rawOp) || typeof rawOp.op !== "string") {
      errors.push(`${label}: sem campo "op" válido, ignorada.`);
      return;
    }
    switch (rawOp.op) {
      case "add_text": {
        const id = asString(rawOp.id) ?? crypto.randomUUID();
        const existing = next.find(item => item.id === id && !item.isCaption);
        // add com id existente = update (idempotente para reenvios da IA).
        upsert(existing ? normalizeTiming({ ...existing, ...readPatch(rawOp), id }) : newTextLayer(id, rawOp));
        applied += 1;
        break;
      }
      case "update": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (update): falta o "id".`);
          return;
        }
        const existing = next.find(item => item.id === id && !item.isCaption);
        if (!existing) {
          errors.push(`${label} (update): nenhum texto com id "${id}".`);
          return;
        }
        const patch = isRecord(rawOp.patch) ? readPatch(rawOp.patch) : readPatch(rawOp);
        upsert(normalizeTiming({ ...existing, ...patch, id }));
        applied += 1;
        break;
      }
      case "remove": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (remove): falta o "id".`);
          return;
        }
        const before = next.length;
        next = next.filter(item => item.id !== id || item.isCaption);
        if (next.length === before) {
          errors.push(`${label} (remove): nenhum texto com id "${id}".`);
          return;
        }
        if (lastTouchedId === id) lastTouchedId = null;
        applied += 1;
        break;
      }
      case "clear_texts": {
        next = next.filter(item => item.isCaption);
        lastTouchedId = null;
        applied += 1;
        break;
      }
      case "import_scene_spec": {
        const spec = rawOp.spec ?? rawOp.sceneSpec;
        if (!validateSceneSpec(spec)) {
          errors.push(`${label} (import_scene_spec): Scene Spec inválido (versão 1.0).`);
          return;
        }
        // playhead 0: startOffsetMs dos blocos é o tempo absoluto na
        // timeline. Os ids dos blocos são preservados para update/remove
        // posteriores por id estável.
        const created = sceneSpecToMotionGraphics(spec, 0);
        const blockIds = spec.scenes.flatMap(scene => scene.blocks.map(block => block.id));
        created.forEach((item, index) => {
          upsert(normalizeTiming({ ...item, id: blockIds[index] ?? item.id }));
        });
        applied += 1;
        break;
      }
      default:
        errors.push(`${label}: operação desconhecida "${rawOp.op}".`);
    }
  });

  return { next, applied, errors, lastTouchedId };
}
