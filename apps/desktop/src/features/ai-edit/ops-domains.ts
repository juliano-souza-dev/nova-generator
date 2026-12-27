/**
 * Modo "Editar como IA" fora do editor ttk: ops puras por domínio.
 * Mesmo envelope do ttk ({version:"1.0", context, ops:[...]}), validação
 * por op — op inválida vira erro no painel e não impede as demais.
 * Ações com efeito colateral (gerar áudio, importar, renomear no backend)
 * voltam em `actions` para a tela executar pelos setters/comandos existentes.
 * Segredos (chaves de API, senhas) NUNCA entram por aqui: campo secreto é
 * rejeitado explicitamente.
 */
import { parseProductionFields } from "./production";
import { findSecretField, validateDidactics } from "../ihub/didactics";

export type AiOpResult<S> = { state: S; applied: number; errors: string[]; actions: AiAction[] };
export type AiAction = { type: string; [key: string]: unknown };

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);

export function parseEnvelope(content: string, expectedContext: string): { ops: Raw[] } | { error: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { return { error: "JSON inválido — nada foi aplicado." }; }
  if (!isObj(parsed) || !Array.isArray(parsed.ops)) return { error: "Formato esperado: {\"version\":\"1.0\",\"ops\":[...]}." };
  if (parsed.context !== undefined && parsed.context !== expectedContext)
    return { error: `Contexto "${String(parsed.context)}" não é o desta tela ("${expectedContext}") — nada foi aplicado.` };
  const ops = parsed.ops.filter(isObj);
  if (ops.length !== parsed.ops.length) return { error: "Toda op precisa ser um objeto {\"op\": ...}." };
  return { ops };
}


function boxRun<S>(initial: S, content: string, context: string,
  apply: (box: { state: S }, op: Raw, actions: AiAction[]) => string | null): AiOpResult<S> {
  const env = parseEnvelope(content, context);
  if ("error" in env) return { state: initial, applied: 0, errors: [env.error], actions: [] };
  const box = { state: initial }; const errors: string[] = []; const actions: AiAction[] = []; let applied = 0;
  env.ops.forEach((op, i) => {
    try {
      const err = apply(box, op, actions);
      if (err) errors.push(`op ${i + 1} (${String(op.op ?? "?")}): ${err}`); else applied += 1;
    } catch (e) { errors.push(`op ${i + 1} (${String(op.op ?? "?")}): ${String(e)}`); }
  });
  return { state: box.state, applied, errors, actions };
}

/**
 * Op send_to_ihub (media/cues): gera o pacote em memória (mesmo
 * export_package, sem diálogo) e envia ao iHub como draft, com didática
 * editorial opcional. O token NUNCA vem na op — campo secreto em qualquer
 * nível rejeita; a conexão é UI-only (Configurações → Conexão iHub).
 */
function parseDidacticsField(op: Raw): { didactics: unknown } | { error: string } {
  const secret = findSecretField(op);
  if (secret)
    return { error: `campo secreto "${secret}" não entra pelo modo IA — o token do iHub fica só nas Configurações.` };
  if (op.didactics === undefined || op.didactics === null) return { didactics: null };
  const validated = validateDidactics(op.didactics);
  if ("error" in validated) return { error: validated.error };
  return { didactics: validated.didactics };
}

function parseSendToIhub(op: Raw, actions: AiAction[]): string | null {
  const parsed = parseDidacticsField(op);
  if ("error" in parsed) return parsed.error;
  actions.push({ type: "send_to_ihub", didactics: parsed.didactics });
  return null;
}

/**
 * Op update_ihub_cues (cues/projects): corrige as cues de uma lição
 * DRAFT já importada com as cues atuais do projeto (falas misturadas/
 * longas), sem publicar nem duplicar. lessonId obrigatório; didactics
 * opcional é reaplicada em seguida com os cueOrders novos. Token
 * nunca vem na op — campo secreto em qualquer nível rejeita.
 */
function parseUpdateIhubCues(op: Raw):
  { lessonId: string; didactics: unknown } | { error: string } {
  const parsed = parseDidacticsField(op);
  if ("error" in parsed) return parsed;
  const raw = op.lessonId;
  const lessonId = typeof raw === "number" && Number.isInteger(raw) && raw >= 1
    ? String(raw)
    : typeof raw === "string" && /^[1-9]\d*$/.test(raw.trim()) ? raw.trim() : null;
  if (!lessonId)
    return { error: "lessonId é obrigatório (id numérico da lição draft no iHub, ex.: 9)." };
  return { lessonId, didactics: parsed.didactics };
}

/* ---------------- Voz (Audio Studio) ---------------- */
export type VoiceSegment = { id: string; text: string; title?: string; voiceId?: string; language?: string; seed?: string };
export type VoiceAiState = {
  segments: VoiceSegment[];
  params: { text: string; title: string; voiceId: string; language: string; seed: string;
    accentInstruction: string; cloneConditioning: string; accentGuidance: boolean };
  voices: { id: string; name: string }[];
  favorites: string[];
};
let segCounter = 0;
export function applyVoiceOps(initial: VoiceAiState, content: string): AiOpResult<VoiceAiState> {
  return boxRun(initial, content, "voice", (box, op, actions) => {
    const s = box.state;
    switch (op.op) {
      case "add_segment": {
        const text = str(op.text)?.trim(); if (!text) return "text é obrigatório.";
        const id = str(op.id) || `seg-${Date.now()}-${++segCounter}`;
        const seg: VoiceSegment = { id, text, title: str(op.title), voiceId: str(op.voiceId), language: str(op.language), seed: str(op.seed) };
        const at = num(op.index);
        const segments = [...s.segments];
        if (segments.some(x => x.id === id)) return `já existe segmento "${id}" (use update_segment).`;
        segments.splice(at === undefined ? segments.length : Math.max(0, Math.min(at, segments.length)), 0, seg);
        box.state = { ...s, segments }; return null;
      }
      case "update_segment": {
        const id = str(op.id); if (!id || !s.segments.some(x => x.id === id)) return `segmento "${id}" não encontrado.`;
        box.state = { ...s, segments: s.segments.map(x => x.id === id ? { ...x,
          ...(str(op.text) !== undefined ? { text: str(op.text)! } : {}),
          ...(str(op.title) !== undefined ? { title: str(op.title) } : {}),
          ...(str(op.voiceId) !== undefined ? { voiceId: str(op.voiceId) } : {}),
          ...(str(op.language) !== undefined ? { language: str(op.language) } : {}),
          ...(str(op.seed) !== undefined ? { seed: str(op.seed) } : {}) } : x) };
        return null;
      }
      case "remove_segment": {
        const id = str(op.id); if (!id || !s.segments.some(x => x.id === id)) return `segmento "${id}" não encontrado.`;
        box.state = { ...s, segments: s.segments.filter(x => x.id !== id) }; return null;
      }
      case "reorder_segments": {
        const ids = Array.isArray(op.ids) ? op.ids.filter((x): x is string => typeof x === "string") : null;
        if (!ids || ids.length !== s.segments.length || !ids.every(id => s.segments.some(x => x.id === id)))
          return "ids precisa listar todos os segmentos, sem repetir.";
        box.state = { ...s, segments: ids.map(id => s.segments.find(x => x.id === id)!) }; return null;
      }
      case "clear_segments": box.state = { ...s, segments: [] }; return null;
      case "set_text": {
        const text = str(op.text); if (text === undefined) return "text é obrigatório.";
        box.state = { ...s, params: { ...s.params, text } }; return null;
      }
      case "apply_script": // junta os segmentos no texto de geração
        box.state = { ...s, params: { ...s.params, text: s.segments.map(x => x.text).join("\n\n") } }; return null;
      case "select_voice": {
        const byId = str(op.voiceId), byName = str(op.voiceName)?.toLowerCase();
        const voice = s.voices.find(v => v.id === byId) ?? s.voices.find(v => v.name.toLowerCase() === byName);
        if (!voice) return "voz não encontrada (use voiceId ou voiceName do estado publicado).";
        box.state = { ...s, params: { ...s.params, voiceId: voice.id } }; return null;
      }
      case "set_params": {
        const p = { ...s.params };
        if (str(op.title) !== undefined) p.title = str(op.title)!;
        if (str(op.language) !== undefined) p.language = str(op.language)!;
        if (str(op.seed) !== undefined) p.seed = str(op.seed)!;
        if (num(op.seed) !== undefined) p.seed = String(num(op.seed));
        if (str(op.accentInstruction) !== undefined) p.accentInstruction = str(op.accentInstruction)!;
        if (bool(op.accentGuidance) !== undefined) p.accentGuidance = bool(op.accentGuidance)!;
        if (str(op.cloneConditioning) !== undefined) {
          if (!["full_prompt", "speaker_only"].includes(str(op.cloneConditioning)!)) return "cloneConditioning: full_prompt | speaker_only.";
          p.cloneConditioning = str(op.cloneConditioning)!;
        }
        box.state = { ...s, params: p }; return null;
      }
      case "generate": { // gera o segmento (ou o texto atual) — efeito na tela
        const id = str(op.segmentId);
        if (id && !s.segments.some(x => x.id === id)) return `segmento "${id}" não encontrado.`;
        actions.push({ type: "generate", segmentId: id ?? null }); return null;
      }
      case "set_default_voice": {
        const byId = str(op.voiceId), byName = str(op.voiceName)?.toLowerCase();
        const voice = s.voices.find(v => v.id === byId) ?? s.voices.find(v => v.name.toLowerCase() === byName);
        if (!voice) return "voz não encontrada.";
        actions.push({ type: "set_default_voice", voiceId: voice.id }); return null;
      }
      case "rename_audio": {
        if (!str(op.audioId) || !str(op.title)?.trim()) return "audioId e title são obrigatórios.";
        actions.push({ type: "rename_audio", audioId: op.audioId, title: str(op.title)!.trim() }); return null;
      }
      case "favorite_audio": {
        const id = str(op.audioId); if (!id) return "audioId é obrigatório.";
        const on = bool(op.favorite) ?? !s.favorites.includes(id);
        box.state = { ...s, favorites: on ? [...new Set([...s.favorites, id])] : s.favorites.filter(x => x !== id) };
        return null;
      }
      default: return `op desconhecida neste contexto.`;
    }
  });
}

/* ---------------- Cues de lição (Mídia/Legendas) ---------------- */
export type AiCue = { id: string; startMs: number; endMs: number; text: string;
  language?: string | null; speaker?: string | null;
  words?: { text: string; startMs: number; endMs: number }[];
  wordAlignment?: string | null; wordAlignmentHash?: string | null };
export type CueAiState = { cues: AiCue[]; translations: { id: string; startMs: number; endMs: number; text: string }[] };
const sortCues = (cues: AiCue[]) => [...cues].sort((a, b) => a.startMs - b.startMs);
const invalidate = (cue: AiCue): AiCue => ({ ...cue, words: [], wordAlignment: null, wordAlignmentHash: null });

export function applyCueOps(initial: CueAiState, content: string): AiOpResult<CueAiState> {
  return boxRun(initial, content, "cues", (box, op, actions) => {
    const s = box.state;
    const find = (id?: string) => s.cues.find(c => c.id === id);
    switch (op.op) {
      case "add_cue": {
        const startMs = num(op.startMs), endMs = num(op.endMs);
        if (startMs === undefined || endMs === undefined || endMs <= startMs) return "startMs/endMs válidos são obrigatórios (endMs > startMs).";
        const id = str(op.id) || `cue-${Date.now()}-${s.cues.length}`;
        if (find(id)) return `já existe cue "${id}" (use update_cue).`;
        const cue: AiCue = { id, startMs: Math.round(startMs), endMs: Math.round(endMs),
          text: str(op.text) ?? "", speaker: str(op.speaker) ?? null, language: str(op.language) ?? null, words: [] };
        const translations = str(op.translation) !== undefined
          ? [...s.translations, { id, startMs: cue.startMs, endMs: cue.endMs, text: str(op.translation)! }] : s.translations;
        box.state = { cues: sortCues([...s.cues, cue]), translations }; return null;
      }
      case "update_cue": {
        const cue = find(str(op.id)); if (!cue) return `cue "${str(op.id)}" não encontrada.`;
        const next: AiCue = { ...cue };
        let touchedTimingOrText = false;
        if (str(op.text) !== undefined) { next.text = str(op.text)!; touchedTimingOrText = true; }
        if (num(op.startMs) !== undefined) { next.startMs = Math.round(num(op.startMs)!); touchedTimingOrText = true; }
        if (num(op.endMs) !== undefined) { next.endMs = Math.round(num(op.endMs)!); touchedTimingOrText = true; }
        if (str(op.speaker) !== undefined) next.speaker = str(op.speaker) || null;
        if (str(op.language) !== undefined) next.language = str(op.language) || null;
        if (next.endMs <= next.startMs) return "endMs precisa ser maior que startMs.";
        const finalCue = touchedTimingOrText && op.keepAlignment !== true ? invalidate(next) : next;
        let translations = s.translations.map(t => t.id === cue.id ? { ...t, startMs: finalCue.startMs, endMs: finalCue.endMs } : t);
        if (str(op.translation) !== undefined)
          translations = translations.some(t => t.id === cue.id)
            ? translations.map(t => t.id === cue.id ? { ...t, text: str(op.translation)! } : t)
            : [...translations, { id: cue.id, startMs: finalCue.startMs, endMs: finalCue.endMs, text: str(op.translation)! }];
        box.state = { cues: sortCues(s.cues.map(c => c.id === cue.id ? finalCue : c)), translations };
        return null;
      }
      case "remove_cue": {
        const cue = find(str(op.id)); if (!cue) return `cue "${str(op.id)}" não encontrada.`;
        box.state = { cues: s.cues.filter(c => c.id !== cue.id), translations: s.translations.filter(t => t.id !== cue.id) };
        return null;
      }
      case "split_cue": {
        const cue = find(str(op.id)); if (!cue) return `cue "${str(op.id)}" não encontrada.`;
        let atMs = num(op.atMs);
        const wordIndex = num(op.wordIndex);
        if (atMs === undefined && wordIndex !== undefined && cue.words?.length) {
          const i = Math.round(wordIndex);
          if (i <= 0 || i >= cue.words.length) return "wordIndex fora do alinhamento da cue.";
          atMs = Math.round((cue.words[i - 1].endMs + cue.words[i].startMs) / 2);
        }
        if (atMs === undefined || atMs <= cue.startMs || atMs >= cue.endMs)
          return "informe atMs (ou wordIndex com alinhamento) dentro da cue.";
        const words = cue.words ?? [];
        const firstWords = words.filter(w => w.endMs <= atMs!);
        const secondWords = words.filter(w => w.startMs >= atMs!);
        const firstText = str(op.firstText) ?? (firstWords.map(w => w.text.trim()).join(" ") || cue.text);
        const secondText = str(op.secondText) ?? secondWords.map(w => w.text.trim()).join(" ");
        if (!secondText) return "informe secondText (sem alinhamento não dá para inferir o texto da segunda parte).";
        const secondId = str(op.newId) || `${cue.id}-split-${Math.round(atMs)}`;
        if (find(secondId)) return `já existe cue "${secondId}".`;
        const first: AiCue = { ...cue, endMs: Math.round(atMs), text: firstText, words: firstWords };
        const second: AiCue = { ...cue, id: secondId, startMs: Math.round(atMs), text: secondText, words: secondWords };
        box.state = { cues: sortCues([...s.cues.filter(c => c.id !== cue.id), first, second]),
          translations: s.translations.map(t => t.id === cue.id ? { ...t, endMs: first.endMs } : t) };
        actions.push({ type: "select_cue", cueId: secondId }); return null;
      }
      case "merge_cues": {
        const ids = Array.isArray(op.ids) ? op.ids.filter((x): x is string => typeof x === "string") : [];
        const parts = ids.map(find).filter((c): c is AiCue => !!c).sort((a, b) => a.startMs - b.startMs);
        if (parts.length < 2 || parts.length !== ids.length) return "ids precisa listar 2+ cues existentes.";
        const merged: AiCue = { ...parts[0], endMs: Math.max(...parts.map(c => c.endMs)),
          text: str(op.text) ?? parts.map(c => c.text.trim()).filter(Boolean).join(" "),
          words: parts.flatMap(c => c.words ?? []) };
        const rest = s.cues.filter(c => !ids.includes(c.id));
        box.state = { cues: sortCues([...rest, merged]),
          translations: s.translations.filter(t => !ids.slice(1).includes(t.id))
            .map(t => t.id === merged.id ? { ...t, endMs: merged.endMs } : t) };
        actions.push({ type: "select_cue", cueId: merged.id }); return null;
      }
      case "set_translation": {
        const cue = find(str(op.id)); if (!cue) return `cue "${str(op.id)}" não encontrada.`;
        const text = str(op.text); if (text === undefined) return "text é obrigatório.";
        box.state = { ...s, translations: s.translations.some(t => t.id === cue.id)
          ? s.translations.map(t => t.id === cue.id ? { ...t, text } : t)
          : [...s.translations, { id: cue.id, startMs: cue.startMs, endMs: cue.endMs, text }] };
        return null;
      }
      case "set_speaker": { // uma cue ou todas as de um speaker antigo
        const speaker = str(op.speaker); if (speaker === undefined) return "speaker é obrigatório (\"\" limpa).";
        if (str(op.id)) {
          const cue = find(str(op.id)); if (!cue) return `cue "${str(op.id)}" não encontrada.`;
          box.state = { ...s, cues: s.cues.map(c => c.id === cue.id ? { ...c, speaker: speaker || null } : c) };
        } else if (str(op.fromSpeaker) !== undefined) {
          box.state = { ...s, cues: s.cues.map(c => (c.speaker ?? "") === str(op.fromSpeaker) ? { ...c, speaker: speaker || null } : c) };
        } else return "informe id ou fromSpeaker.";
        return null;
      }
      case "shift_cues": {
        const delta = num(op.deltaMs); if (delta === undefined) return "deltaMs é obrigatório.";
        const from = num(op.fromMs) ?? -Infinity;
        const shift = (c: AiCue) => c.startMs >= from
          ? { ...c, startMs: Math.max(0, c.startMs + delta), endMs: Math.max(1, c.endMs + delta),
              words: (c.words ?? []).map(w => ({ ...w, startMs: w.startMs + delta, endMs: w.endMs + delta })) } : c;
        box.state = { cues: sortCues(s.cues.map(shift)),
          translations: s.translations.map(t => t.startMs >= from ? { ...t, startMs: Math.max(0, t.startMs + delta), endMs: t.endMs + delta } : t) };
        return null;
      }
      case "select_cue": {
        const cue = find(str(op.id)); if (!cue) return `cue "${str(op.id)}" não encontrada.`;
        actions.push({ type: "select_cue", cueId: cue.id, seek: op.seek === true }); return null;
      }
      case "clear_cues": {
        if (op.confirm !== true) return "clear_cues apaga tudo: repita com \"confirm\": true.";
        box.state = { cues: [], translations: [] }; return null;
      }
      // Jobs de produção: disparam os mesmos handlers da interface, com
      // progresso no TaskCenter e status no estado publicado.
      case "start_transcription": {
        if (s.cues.length > 0 && op.confirm !== true)
          return "já há legendas: transcrever de novo apaga cues/traduções — repita com \"confirm\": true.";
        actions.push({ type: "start_transcription",
          language: str(op.language) ?? null, localModel: str(op.localModel) ?? null });
        return null;
      }
      case "start_alignment": {
        if (!s.cues.length) return "sem cues para alinhar (transcreva antes).";
        actions.push({ type: "start_alignment", language: str(op.language) ?? null });
        return null;
      }
      case "start_translation": {
        if (!s.cues.length) return "sem cues para traduzir (transcreva antes).";
        if (s.translations.length > 0 && op.confirm !== true)
          return "já há tradução: gerar de novo substitui — repita com \"confirm\": true.";
        actions.push({ type: "start_translation" });
        return null;
      }
      case "export_package": {
        actions.push({ type: "export_package", path: str(op.path) ?? str(op.exportPath) ?? null });
        return null;
      }
      case "send_to_ihub":
        return parseSendToIhub(op, actions);
      case "update_ihub_cues": { // corrige draft existente c/ as cues daqui
        const parsed = parseUpdateIhubCues(op);
        if ("error" in parsed) return parsed.error;
        actions.push({ type: "update_ihub_cues",
          lessonId: parsed.lessonId, didactics: parsed.didactics });
        return null;
      }
      // Didática autorada pelo agente (etapa didactics ou avulsa): valida
      // igual ao send_to_ihub (segredo em qualquer nível rejeita) e guarda
      // para a etapa send_ihub / envio manual posterior neste projeto.
      case "set_didactics": {
        const secret = findSecretField(op);
        if (secret)
          return `campo secreto "${secret}" não entra pelo modo IA — o token do iHub fica só nas Configurações.`;
        if (op.didactics === undefined || op.didactics === null)
          return "didactics é obrigatório ({moments:[...], dictation:{cueOrders:[...]}}).";
        const validated = validateDidactics(op.didactics);
        if ("error" in validated) return validated.error;
        actions.push({ type: "set_didactics", didactics: validated.didactics });
        return null;
      }
      // Fecha um pedido ao agente (agentRequests do estado publicado):
      // divide (depois dos split_cue, ou sem nenhum), translate (depois dos
      // set_translation — também conclui sozinho quando todas as cues ganham
      // tradução) ou didactics (depois do set_didactics). id opcional: sem
      // id, fecha o(s) pendente(s) deste projeto+mídia.
      case "complete_agent_request": {
        actions.push({ type: "complete_agent_request", id: str(op.id) ?? str(op.requestId) ?? null });
        return null;
      }
      default: return "op desconhecida neste contexto.";
    }
  });
}

/* ---------------- Projetos / Mídia / Configurações (ações) ---------------- */
export type ProjectAiState = { projects: { id: string; name: string; status: string; project_type: string;
  media_asset_id?: string | null; ttk_project_id?: string | null }[] };
/** Projeto de vídeo (timeline): ttk_media (TikTok) e novelinha (clipes
 * curtos gerados fora). Abre com open_project; não vira lição iHub, não
 * tem cues de lição e não é origem de create_tiktok_project. */
const isVideoProject = (p: { project_type: string }) =>
  p.project_type === "ttk_media" || p.project_type === "novelinha" || p.project_type === "youtube_lesson";
export function applyProjectOps(initial: ProjectAiState, content: string): AiOpResult<ProjectAiState> {
  return boxRun(initial, content, "projects", (box, op, actions) => {
    const s = box.state;
    const find = () => s.projects.find(p => p.id === str(op.id) || p.name.toLowerCase() === str(op.name)?.toLowerCase());
    switch (op.op) {
      case "create_project": {
        const name = str(op.name)?.trim(); if (!name) return "name é obrigatório.";
        const type = str(op.projectType) ?? "ttk_media";
        if (!["ttk_media", "novelinha", "youtube_lesson", "original"].includes(type)) return "projectType: ttk_media | novelinha | youtube_lesson | original.";
        actions.push({ type: "create_project", name, projectType: type, open: op.open !== false }); return null;
      }
      case "rename_project": {
        const p = find(); const name = str(op.newName)?.trim();
        if (!p) return "projeto não encontrado (id ou name)."; if (!name) return "newName é obrigatório.";
        actions.push({ type: "rename_project", id: p.id, name }); return null;
      }
      case "set_project_status": {
        const p = find(); if (!p) return "projeto não encontrado.";
        if (!["in_progress", "completed"].includes(str(op.status) ?? "")) return "status: in_progress | completed.";
        actions.push({ type: "set_project_status", id: p.id, status: op.status }); return null;
      }
      case "open_project": {
        const p = find(); if (!p) return "projeto não encontrado.";
        actions.push({ type: "open_project", id: p.id }); return null;
      }
      // Navegação 100% interna (Juliano, 22/12/2026): o agente abre
      // telas/editor sem clique manual nem foreground.
      case "navigate": {
        const view = str(op.view);
        if (!["home", "settings", "audio", "project", "production"].includes(view ?? ""))
          return "view: home | settings | audio | project | production.";
        const p = view === "project" ? find() : undefined;
        if (view === "project" && !p) return "projeto não encontrado (id ou name).";
        actions.push({ type: "navigate", view, id: p?.id ?? null }); return null;
      }
      case "open_editor": { // abre projeto + editor de cues direto daqui
        const wantedId = str(op.projectId) ?? str(op.id);
        const wantedName = str(op.projectName) ?? str(op.name);
        const p = s.projects.find(x => (wantedId && x.id === wantedId)
          || (wantedName && x.name.toLowerCase() === wantedName.toLowerCase()));
        if (!p) return "projeto não encontrado: informe projectId (ou name).";
        if (isVideoProject(p)) return `projeto ${p.project_type} abre com open_project (editor de vídeo).`;
        actions.push({ type: "open_editor_project", id: p.id, assetId: str(op.assetId) ?? null });
        return null;
      }
      case "close_editor":
        actions.push({ type: "close_editor" }); return null;
      case "focus_production": // abre projeto+editor da produção ativa
        actions.push({ type: "focus_production" }); return null;
      case "pause_production": // pausa sem deletar, libera a fila (alternar)
        actions.push({ type: "pause_production" }); return null;
      case "resume_production": { // retoma pausada (alterna se houver ativa)
        const target = str(op.id) ?? str(op.productionId) ?? str(op.name) ?? str(op.projectName) ?? null;
        actions.push({ type: "resume_production", target }); return null;
      }
      case "set_ml_guided": { // formato de lesson draft existente, sem reimportar
        const lessonId = str(op.lessonId) ?? (num(op.lessonId) !== undefined ? String(num(op.lessonId)) : undefined);
        if (!lessonId) return "lessonId é obrigatório.";
        if (typeof op.enabled !== "boolean") return "enabled (true|false) é obrigatório.";
        actions.push({ type: "set_ml_guided", lessonId, enabled: op.enabled }); return null;
      }
      // IA local APOSENTADA (Juliano, 22/12/2026): lenta demais pro uso
      // real, a economia não se pagava. Produção é Jokeborg direto, sem
      // rascunho local. Ops antigas respondem erro claro (não quebram
      // produções antigas); só status/limpeza de disco continuam.
      case "local_ai_status":
        actions.push({ type: "local_ai_status" }); return null;
      case "local_ai_delete": {
        if (op.confirm !== true) return "apagar o modelo antigo da IA local exige confirm:true.";
        actions.push({ type: "local_ai_delete" }); return null;
      }
      case "local_ai_download":
      case "local_ai_cancel_download":
      case "local_ai_load":
      case "local_ai_unload":
      case "local_ai_task":
      case "local_ai_cancel_task":
        return "IA local aposentada (22/12/2026): lenta demais, produção é Jokeborg direto, sem rascunho local. Só restam local_ai_status e local_ai_delete (confirm:true) pra liberar ~2,5 GB.";
      // HyperFrames (motor motion, Juliano 22/12/2026): Jokeborg gera a
      // composição (template iHub ou HTML próprio) e ordena o render;
      // fila/progresso na Central, resultado em state.hyperframes.renders.
      case "hyperframes_status":
        actions.push({ type: "hyperframes_status" }); return null;
      case "hyperframes_download": { // pesado (~350 MB): confirmação explícita
        if (op.confirmDownload !== true)
          return "download do HyperFrames é ~350 MB (Node + CLI + Chrome headless): confirme com confirmDownload:true depois de avisar o Juliano.";
        actions.push({ type: "hyperframes_download" }); return null;
      }
      case "hyperframes_cancel_download":
        actions.push({ type: "hyperframes_cancel_download" }); return null;
      case "hyperframes_delete": {
        if (op.confirm !== true) return "apagar o runtime HyperFrames exige confirm:true.";
        actions.push({ type: "hyperframes_delete" }); return null;
      }
      case "hyperframes_render": {
        const html = str(op.html);
        const template = isObj(op.template) ? op.template : null;
        if (!html?.trim() && !template)
          return "informe html (composição completa) ou template {expression, meaningPt, connected?, exampleEn?, examplePt?, highlight?, duration?}.";
        if (template && (!str(template.expression)?.trim() || !str(template.meaningPt)?.trim()))
          return "template exige expression e meaningPt.";
        const quality = str(op.quality);
        if (quality !== undefined && !["draft", "looks", "delivery"].includes(quality))
          return "quality: draft | looks | delivery.";
        actions.push({ type: "hyperframes_render",
          title: str(op.title) ?? null, html: html ?? null, template,
          outputName: str(op.outputName) ?? null,
          quality: quality ?? null, fps: num(op.fps) ?? null });
        return null;
      }
      case "hyperframes_cancel_render": {
        if (!str(op.renderId)) return "renderId é obrigatório.";
        actions.push({ type: "hyperframes_cancel_render", renderId: op.renderId }); return null;
      }
      case "create_production":
      case "import_from_url": { // produção ponta a ponta (Mídia e legendas)
        const fields = parseProductionFields(op);
        if ("error" in fields) return fields.error;
        actions.push({ type: "create_production", ...fields });
        return null;
      }
      case "send_to_ihub": { // envio headless de QUALQUER projeto existente
        // (concluído ou não, aberto ou fechado), pelo serviço de fundo:
        // zero navegação/foco/diálogo. didactics omitida = usa a guardada
        // por projeto+mídia (set_didactics anterior), se houver.
        const parsed = parseDidacticsField(op);
        if ("error" in parsed) return parsed.error;
        const wantedId = str(op.projectId) ?? str(op.id);
        const wantedName = str(op.projectName) ?? str(op.name);
        const p = s.projects.find(x => (wantedId && x.id === wantedId)
          || (wantedName && x.name.toLowerCase() === wantedName.toLowerCase()));
        if (!p)
          return "projeto não encontrado: informe projectId (ou name) de um projeto existente — veja a lista no estado publicado.";
        if (isVideoProject(p))
          return `projeto de vídeo (${p.project_type}) não vira lição: send_to_ihub vale para projeto de mídia e legendas.`;
        actions.push({ type: "send_to_ihub_project", projectId: p.id, projectName: p.name,
          assetId: str(op.assetId) ?? null, defaultAssetId: p.media_asset_id ?? null,
          didactics: parsed.didactics });
        return null;
      }
      case "update_ihub_cues": { // correção headless de draft existente
        // com as cues persistidas de QUALQUER projeto (quieto, sem
        // abrir tela). didactics omitida = guardada por projeto+mídia.
        const parsed = parseUpdateIhubCues(op);
        if ("error" in parsed) return parsed.error;
        const wantedId = str(op.projectId) ?? str(op.id);
        const wantedName = str(op.projectName) ?? str(op.name);
        const p = s.projects.find(x => (wantedId && x.id === wantedId)
          || (wantedName && x.name.toLowerCase() === wantedName.toLowerCase()));
        if (!p)
          return "projeto não encontrado: informe projectId (ou name) do projeto com as cues corrigidas — veja a lista no estado publicado.";
        if (isVideoProject(p))
          return `projeto de vídeo (${p.project_type}) não tem cues de lição: update_ihub_cues vale para projeto de mídia e legendas.`;
        actions.push({ type: "update_ihub_cues_project", projectId: p.id, projectName: p.name,
          assetId: str(op.assetId) ?? null, defaultAssetId: p.media_asset_id ?? null,
          lessonId: parsed.lessonId, didactics: parsed.didactics });
        return null;
      }
      case "create_tiktok_project": { // projeto TikTok dos Learning Moments
        // de um projeto já existente (lesson já enviada), quieto em
        // segundo plano, reusando o vídeo já baixado (sem download novo).
        // Idempotente por projeto de origem; force:true cria outro.
        const secret = findSecretField(op);
        if (secret)
          return `campo secreto "${secret}" não entra pelo modo IA.`;
        const wantedId = str(op.projectId) ?? str(op.id);
        const wantedName = str(op.projectName) ?? str(op.name);
        const p = s.projects.find(x => (wantedId && x.id === wantedId)
          || (wantedName && x.name.toLowerCase() === wantedName.toLowerCase()));
        if (!p)
          return "projeto não encontrado: informe projectId (ou name) de um projeto existente — veja a lista no estado publicado.";
        if (isVideoProject(p))
          return `projeto de vídeo (${p.project_type}) já é vídeo: create_tiktok_project vale para o projeto de mídia e legendas da lesson.`;
        const padMs = num(op.padMs);
        if (padMs !== undefined && (padMs < 0 || padMs > 2000))
          return "padMs (folga de cada corte) precisa estar entre 0 e 2000.";
        actions.push({ type: "create_tiktok_project", projectId: p.id, projectName: p.name,
          assetId: str(op.assetId) ?? null, defaultAssetId: p.media_asset_id ?? null,
          title: str(op.title) ?? null,
          padMs: padMs === undefined ? null : Math.round(padMs),
          force: op.force === true });
        return null;
      }
      case "build_tiktok_moment_project": { // vídeo de UM moment como
        // projeto TTK editável (gancho + cena com caption EN/PT +
        // narração + fechamento), a partir do projeto TikTok dos
        // moments. Roteiro aprovado antes (regra do Juliano); as
        // narrações chegam como arquivos de áudio já gerados. Abre no
        // editor ao terminar (open:false desliga) p/ ele validar lá.
        const secret = findSecretField(op);
        if (secret)
          return `campo secreto "${secret}" não entra pelo modo IA.`;
        let sourceEditorId = str(op.ttkEditorProjectId) ?? str(op.sourceTtkEditorProjectId);
        if (!sourceEditorId) {
          const wantedId = str(op.projectId) ?? str(op.id);
          const wantedName = str(op.projectName) ?? str(op.name);
          const p = s.projects.find(x => (wantedId && x.id === wantedId)
            || (wantedName && x.name.toLowerCase() === wantedName.toLowerCase()));
          // Fonte é só o projeto TikTok dos moments: novelinha (vídeo,
          // mas sem moments de lesson) não serve aqui.
          if (!p || p.project_type !== "ttk_media" || !p.ttk_project_id)
            return "informe ttkEditorProjectId (estado tiktok) ou projectId/name do projeto TikTok dos moments (ttk_media).";
          sourceEditorId = p.ttk_project_id;
        }
        const cutIndex = num(op.cutIndex);
        if (cutIndex !== undefined && (!Number.isInteger(cutIndex) || cutIndex < 0))
          return "cutIndex precisa ser um inteiro ≥ 0 (índice do corte no estado tiktok.cuts).";
        if (cutIndex === undefined && !str(op.clipId))
          return "informe cutIndex ou clipId do moment (estado tiktok.cuts).";
        const required = ["hookText", "hookAudioPath", "expressionText",
          "explanationAudioPath", "closingText", "closingAudioPath"] as const;
        for (const field of required)
          if (!str(op[field])?.trim()) return `${field} é obrigatório.`;
        const gapMs = num(op.gapMs);
        if (gapMs !== undefined && (gapMs < 0 || gapMs > 2000))
          return "gapMs (pausa entre as partes) precisa estar entre 0 e 2000.";
        actions.push({ type: "build_tiktok_moment_project",
          sourceTtkEditorProjectId: sourceEditorId,
          cutIndex: cutIndex ?? null, clipId: str(op.clipId) ?? null,
          name: str(op.title) ?? null,
          hookText: str(op.hookText)!.trim(), hookAudioPath: str(op.hookAudioPath)!,
          expressionText: str(op.expressionText)!.trim(),
          explanationAudioPath: str(op.explanationAudioPath)!,
          closingText: str(op.closingText)!.trim(),
          closingAudioPath: str(op.closingAudioPath)!,
          gapMs: gapMs === undefined ? null : Math.round(gapMs),
          open: op.open !== false });
        return null;
      }
      case "delete_project": {
        const p = find(); if (!p) return "projeto não encontrado.";
        if (op.confirm !== true) return "delete_project é irreversível: repita com \"confirm\": true.";
        actions.push({ type: "delete_project", id: p.id }); return null;
      }
      default: return "op desconhecida neste contexto.";
    }
  });
}

export type MediaAiState = { assets: { id: string; name: string; kind: string }[] };
export function applyMediaOps(initial: MediaAiState, content: string): AiOpResult<MediaAiState> {
  return boxRun(initial, content, "media", (box, op, actions) => {
    const s = box.state;
    const find = () => s.assets.find(a => a.id === str(op.id) || a.name.toLowerCase() === str(op.name)?.toLowerCase());
    switch (op.op) {
      case "import_media": {
        const paths = Array.isArray(op.paths) ? op.paths.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
        if (!paths.length) return "paths (caminhos absolutos) é obrigatório.";
        if (paths.length > 1) return "um projeto tem uma mídia só: importe um arquivo por vez (ele associa direto ao projeto).";
        actions.push({ type: "import_media", paths }); return null;
      }
      case "rename_media": {
        const a = find(); const name = str(op.newName)?.trim();
        if (!a) return "mídia não encontrada (id ou name)."; if (!name) return "newName é obrigatório.";
        actions.push({ type: "rename_media", id: a.id, name }); return null;
      }
      case "open_editor": {
        const a = find(); if (!a) return "mídia não encontrada.";
        if (a.kind !== "video") return "o editor de cues abre só para vídeo.";
        actions.push({ type: "open_editor", id: a.id }); return null;
      }
      case "import_from_url":
      case "create_production": { // link + recorte neste projeto (+ pipeline)
        const fields = parseProductionFields(op);
        if ("error" in fields) return fields.error;
        actions.push({ type: "import_from_url", ...fields });
        return null;
      }
      case "export_package":
        actions.push({ type: "export_package", path: str(op.path) ?? str(op.exportPath) ?? null });
        return null;
      case "send_to_ihub":
        return parseSendToIhub(op, actions);
      default: return "op desconhecida neste contexto.";
    }
  });
}

export type SettingsAiState = { voices: { id: string; name: string }[]; defaultVoiceId: string | null };
export function applySettingsOps(initial: SettingsAiState, content: string): AiOpResult<SettingsAiState> {
  return boxRun(initial, content, "settings", (box, op, actions) => {
    const s = box.state;
    if (findSecretField(op))
      return "segredos não entram pelo modo IA — cadastre a chave/token na tela de Configurações.";
    switch (op.op) {
      case "set_default_voice": {
        const voice = s.voices.find(v => v.id === str(op.voiceId))
          ?? s.voices.find(v => v.name.toLowerCase() === str(op.voiceName)?.toLowerCase());
        if (!voice) return "voz não encontrada.";
        actions.push({ type: "set_default_voice", voiceId: voice.id }); return null;
      }
      case "create_voice_design": {
        if (!str(op.name)?.trim() || !str(op.instruction)?.trim()) return "name e instruction são obrigatórios.";
        actions.push({ type: "create_voice_design", name: str(op.name)!.trim(), instruction: str(op.instruction)!.trim() });
        return null;
      }
      case "save_provider": { // sem chave: só nome/endpoint/modelo
        if (!str(op.provider) || !str(op.endpoint) || !str(op.model)) return "provider, endpoint e model são obrigatórios.";
        actions.push({ type: "save_provider", provider: op.provider, name: str(op.name) ?? op.provider,
          endpoint: op.endpoint, model: op.model }); return null;
      }
      case "select_tab": {
        if (!["dependencies", "voices", "providers", "ihub"].includes(str(op.tab) ?? "")) return "tab: dependencies | voices | providers | ihub.";
        actions.push({ type: "select_tab", tab: op.tab }); return null;
      }
      default: return "op desconhecida neste contexto (instalar/remover dependências, chaves e a conexão iHub ficam na UI, de propósito).";
    }
  });
}
