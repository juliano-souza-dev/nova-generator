/**
 * Contrato Nova → iHub English (lado Nova): tipos e validação pura.
 *
 * Segurança: o token pessoal de admin do iHub NUNCA passa por aqui — ele é
 * cadastrado só na tela de Configurações, guardado no cofre do sistema
 * operacional (keyring) pelo backend Rust e usado só lá. Ops do modo IA
 * carregam apenas conteúdo editorial (pacote + didática); qualquer campo
 * com nome de segredo, em qualquer nível, é rejeitado antes de enviar.
 */

export type IhubDidacticExample = { en: string; pt: string; audioBase64?: string; [key: string]: unknown };
/**
 * Tempo exato do corte de um Learning Moment na mídia do projeto de
 * origem (Juliano, 21/12/2026: os moments viram cortes no TikTok).
 * Resolvido das cues ao guardar a didática (set_didactics/envio) e
 * persistido junto dela; NÃO vai para o iHub (removido antes do envio).
 */
export type MomentCut = { cueId?: string; startMs: number; endMs: number };
export type IhubMoment = {
  cueOrder: number;
  expression: string;
  meaningPt: string;
  explanation: string;
  structure?: unknown;
  examples: IhubDidacticExample[];
  cut?: MomentCut;
  [key: string]: unknown;
};
export type IhubDidactics = {
  /** ML guided (Explorer guiado) ligado nesta lesson. */
  guided_explore_enabled?: boolean;
  moments: IhubMoment[];
  dictation?: { cueOrders: number[]; [key: string]: unknown };
  review?: Record<string, unknown>;
  [key: string]: unknown;
};

export type IhubSendStatus = "idle" | "sending" | "created" | "duplicate" | "updated" | "error";
/** Estado publicado do envio (ai-edit-state.json). Nunca contém token. */
export type IhubSendState = {
  status: IhubSendStatus;
  lessonId: string | number | null;
  adminUrl: string | null;
  title: string | null;
  message: string | null;
  error: string | null;
  didactics: Record<string, unknown> | null;
  updatedAt: string | null;
  /** Projeto de origem do envio (envio headless por projeto), quando conhecido. */
  projectId?: string | null;
  projectName?: string | null;
};

export const IHUB_IDLE: IhubSendState = {
  status: "idle", lessonId: null, adminUrl: null, title: null,
  message: null, error: null, didactics: null, updatedAt: null,
  projectId: null, projectName: null,
};

export const IHUB_DEFAULT_BASE_URL = "https://ihubenglish.com";
export const IHUB_NOT_CONNECTED_MESSAGE =
  "iHub não conectado: conecte o iHub nas Configurações (aba \"Conexão iHub\") antes de enviar.";

/* Limites de payload (espelhados no backend Rust). */
export const IHUB_LIMITS = {
  moments: 200,
  examplesPerMoment: 10,
  dictationCues: 500,
  cues: 500,
  /** Regra do Juliano (22/12/2026): máx. 84 chars e 15 palavras por cue. */
  cueTextChars: 84,
  cueTextWords: 15,
  cueSpeakerChars: 100,
  cueDurationMs: 120000,
  expressionChars: 500,
  meaningChars: 500,
  explanationChars: 4000,
  exampleChars: 1000,
  audioBase64Chars: 8 * 1024 * 1024,
  didacticsBytes: 25 * 1024 * 1024,
} as const;

const SECRET_KEYS = new Set([
  "token", "apikey", "secret", "password", "authorization",
  "accesstoken", "refreshtoken", "credential", "credentials", "privatekey",
]);
const normalizeKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Procura campo com nome de segredo em qualquer nível (objetos e listas).
 * Retorna o caminho do primeiro achado, ou null. É a guarda que mantém o
 * invariante "segredo não entra por op" também dentro da didática.
 */
export function findSecretField(value: unknown, path = ""): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findSecretField(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path ? `${path}.${key}` : key;
    if (SECRET_KEYS.has(normalizeKey(key))) return childPath;
    const found = findSecretField(child, childPath);
    if (found) return found;
  }
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isBoundedString = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;
const isCueOrder = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 100000;

/**
 * Valida a didática do contrato iHub. Campos extras são tolerados (o
 * servidor decide), mas forma/tamanhos dos campos conhecidos são checados
 * e qualquer campo secreto, em qualquer nível, rejeita o todo.
 */
export function validateDidactics(value: unknown): { didactics: IhubDidactics } | { error: string } {
  const secret = findSecretField(value, "didactics");
  if (secret)
    return { error: `campo secreto "${secret}" não entra pelo modo IA — o token do iHub fica só nas Configurações.` };
  if (!isObj(value)) return { error: "didactics precisa ser um objeto {moments:[...], dictation:{cueOrders:[...]}}." };
  let bytes = 0;
  try { bytes = new TextEncoder().encode(JSON.stringify(value)).length; }
  catch { return { error: "didactics não é serializável em JSON." }; }
  if (bytes > IHUB_LIMITS.didacticsBytes)
    return { error: `didactics excede o limite de ${Math.round(IHUB_LIMITS.didacticsBytes / 1024 / 1024)} MB.` };

  if (!Array.isArray(value.moments)) return { error: "didactics.moments precisa ser uma lista." };
  if (value.moments.length > IHUB_LIMITS.moments)
    return { error: `didactics.moments excede ${IHUB_LIMITS.moments} itens.` };
  for (let i = 0; i < value.moments.length; i++) {
    const moment = value.moments[i];
    const at = `didactics.moments[${i}]`;
    if (!isObj(moment)) return { error: `${at} precisa ser um objeto.` };
    if (!isCueOrder(moment.cueOrder)) return { error: `${at}.cueOrder precisa ser inteiro >= 1 (ordem da cue no pacote).` };
    if (!isBoundedString(moment.expression, IHUB_LIMITS.expressionChars))
      return { error: `${at}.expression é obrigatória (até ${IHUB_LIMITS.expressionChars} caracteres).` };
    if (!isBoundedString(moment.meaningPt, IHUB_LIMITS.meaningChars))
      return { error: `${at}.meaningPt é obrigatório (até ${IHUB_LIMITS.meaningChars} caracteres).` };
    if (!isBoundedString(moment.explanation, IHUB_LIMITS.explanationChars))
      return { error: `${at}.explanation é obrigatória (até ${IHUB_LIMITS.explanationChars} caracteres).` };
    if (moment.structure !== undefined && typeof moment.structure !== "string" && !isObj(moment.structure))
      return { error: `${at}.structure precisa ser texto ou objeto.` };
    if (moment.cut !== undefined) {
      const cut = moment.cut;
      if (!isObj(cut) || typeof cut.startMs !== "number" || typeof cut.endMs !== "number"
        || !Number.isFinite(cut.startMs) || !Number.isFinite(cut.endMs)
        || cut.startMs < 0 || cut.endMs <= cut.startMs
        || (cut.cueId !== undefined && typeof cut.cueId !== "string"))
        return { error: `${at}.cut precisa ser {startMs, endMs} com endMs > startMs >= 0.` };
    }
    if (!Array.isArray(moment.examples)) return { error: `${at}.examples precisa ser uma lista.` };
    if (moment.examples.length > IHUB_LIMITS.examplesPerMoment)
      return { error: `${at}.examples excede ${IHUB_LIMITS.examplesPerMoment} itens.` };
    for (let j = 0; j < moment.examples.length; j++) {
      const example = moment.examples[j];
      const exAt = `${at}.examples[${j}]`;
      if (!isObj(example)) return { error: `${exAt} precisa ser um objeto {en, pt}.` };
      if (!isBoundedString(example.en, IHUB_LIMITS.exampleChars))
        return { error: `${exAt}.en é obrigatório (até ${IHUB_LIMITS.exampleChars} caracteres).` };
      if (!isBoundedString(example.pt, IHUB_LIMITS.exampleChars))
        return { error: `${exAt}.pt é obrigatório (até ${IHUB_LIMITS.exampleChars} caracteres).` };
      if (example.audioBase64 !== undefined) {
        const audio = example.audioBase64;
        if (typeof audio !== "string" || audio.length > IHUB_LIMITS.audioBase64Chars
          || !/^[A-Za-z0-9+/=\s]+$/.test(audio))
          return { error: `${exAt}.audioBase64 inválido ou grande demais.` };
      }
    }
  }

  if (value.dictation !== undefined) {
    if (!isObj(value.dictation) || !Array.isArray(value.dictation.cueOrders))
      return { error: "didactics.dictation precisa ser {cueOrders:[...]}." };
    if (value.dictation.cueOrders.length > IHUB_LIMITS.dictationCues)
      return { error: `didactics.dictation.cueOrders excede ${IHUB_LIMITS.dictationCues} itens.` };
    if (!value.dictation.cueOrders.every(isCueOrder))
      return { error: "didactics.dictation.cueOrders só aceita inteiros >= 1." };
  }
  if (value.review !== undefined && !isObj(value.review))
    return { error: "didactics.review precisa ser um objeto." };

  return { didactics: value as IhubDidactics };
}

/* ---------------- Correção de cues de draft existente ----------------
 * Op update_ihub_cues: as cues ATUAIS do projeto substituem as da
 * lição draft no iHub (falas misturadas/longas descobertas depois do
 * import, sem publicar nem duplicar). Tempos relativos ao recorte,
 * como no pacote de import — o servidor soma o offset gravado na
 * lição. A didática opcional é reaplicada em seguida, já com os
 * cueOrders novos. */
export type IhubCueUpdate = {
  order: number; startMs: number; endMs: number;
  textEn: string; textPt: string | null; speaker: string | null;
};
export type CueUpdateSource = {
  id: string; startMs: number; endMs: number; text: string;
  speaker?: string | null;
};

/**
 * Monta e pré-valida o payload {cues:[...]} das cues do projeto
 * (ordenadas por início; order sequencial 1..N, a mesma numeração da
 * didática). Erro claro antes de enviar: cue longa demais volta com a
 * ordem dela para o agente quebrar a fala (split_cue) e tentar de
 * novo — o servidor valida igual e recusaria com 400.
 */
export function buildCueUpdatePayload(
  cues: CueUpdateSource[],
  translations: { id: string; text: string }[],
): { cues: IhubCueUpdate[] } | { error: string } {
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  if (!sorted.length)
    return { error: "projeto sem cues: transcreva (e divida/traduza) antes de corrigir a lição no iHub." };
  if (sorted.length > IHUB_LIMITS.cues)
    return { error: `cues excedem ${IHUB_LIMITS.cues} itens.` };
  const byId = new Map(translations.map(t => [t.id, t.text]));
  const out: IhubCueUpdate[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cue = sorted[i];
    const order = i + 1;
    const startMs = Math.round(cue.startMs);
    const endMs = Math.round(cue.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)
      || startMs < 0 || endMs <= startMs
      || endMs - startMs > IHUB_LIMITS.cueDurationMs)
      return { error: `cue ${order} com tempo inválido (${cue.startMs}–${cue.endMs}ms): corrija o timing antes de enviar.` };
    const textEn = cue.text.trim();
    if (!textEn)
      return { error: `cue ${order} sem texto em inglês: preencha ou remova a cue antes de enviar.` };
    const textPt = (byId.get(cue.id) ?? "").trim() || null;
    for (const [label, text] of [["EN", textEn], ["PT", textPt]] as const) {
      if (text === null) continue;
      if ([...text].length > IHUB_LIMITS.cueTextChars)
        return { error: `cue ${order} (${label}) passa de ${IHUB_LIMITS.cueTextChars} caracteres — quebre a fala em 2+ cues (split_cue, um falante por cue) antes de enviar.` };
      if (text.split(/\s+/).length > IHUB_LIMITS.cueTextWords)
        return { error: `cue ${order} (${label}) passa de ${IHUB_LIMITS.cueTextWords} palavras — quebre a fala em 2+ cues (split_cue, um falante por cue) antes de enviar.` };
    }
    const speaker = cue.speaker?.trim() || null;
    if (speaker && [...speaker].length > IHUB_LIMITS.cueSpeakerChars)
      return { error: `cue ${order} com speaker longo demais (máx. ${IHUB_LIMITS.cueSpeakerChars} caracteres).` };
    out.push({ order, startMs, endMs, textEn, textPt, speaker });
  }
  return { cues: out };
}

/** Valida a URL base da conexão (espelho da validação do backend). */
export function validateIhubBaseUrl(value: string): { baseUrl: string } | { error: string } {
  const text = value.trim();
  if (!text) return { error: "Informe a URL base do iHub." };
  let url: URL;
  try { url = new URL(text); } catch { return { error: "URL base inválida." }; }
  if (url.username || url.password) return { error: "A URL base não pode conter usuário/senha." };
  if (url.search || url.hash) return { error: "A URL base não pode conter query nem fragmento." };
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    return { error: "A URL base precisa ser HTTPS (http só para localhost, em desenvolvimento)." };
  const path = url.pathname.replace(/\/+$/, "");
  return { baseUrl: `${url.origin}${path}` };
}

/** Formato básico do token pessoal (sem ecoar o valor em erro/log). */
export function validateIhubTokenFormat(value: string): { ok: true } | { error: string } {
  const token = value.trim();
  if (!token.startsWith("ihub_pat_") || token.length < 20 || token.length > 512
    || !/^ihub_pat_[A-Za-z0-9_-]+$/.test(token))
    return { error: "Token em formato inesperado: cole o token pessoal gerado no admin do iHub (começa com ihub_pat_)." };
  return { ok: true };
}

/* Didática autorada pelo agente (etapa didactics / op set_didactics),
 * guardada por projeto+mídia para a etapa send_ihub e para um send_to_ihub
 * manual posterior no mesmo projeto. Só conteúdo editorial (sem segredo —
 * validada antes de guardar); localStorage pode recusar payloads grandes
 * (áudio base64), nesse caso a produção em andamento ainda a carrega. */
const storedDidacticsKey = (projectId: string, assetId: string) =>
  `nova-ihub-didactics:${projectId}:${assetId}`;

export function saveStoredDidactics(projectId: string, assetId: string,
  didactics: IhubDidactics): boolean {
  try {
    localStorage.setItem(storedDidacticsKey(projectId, assetId), JSON.stringify(didactics));
    return true;
  } catch { return false; }
}

export function loadStoredDidactics(projectId: string, assetId: string): IhubDidactics | null {
  try {
    const raw = localStorage.getItem(storedDidacticsKey(projectId, assetId));
    if (!raw) return null;
    const validated = validateDidactics(JSON.parse(raw));
    return "didactics" in validated ? validated.didactics : null;
  } catch { return null; }
}

/* ---------------- Cortes dos moments (Learning Moments → TikTok) ----------------
 * cueOrder é 1-based na ordem das cues do pacote/estado publicado (a
 * mesma ordem em que as cues são carregadas do projeto). O tempo exato
 * de cada corte é resolvido dessas cues e guardado junto à didática,
 * para o projeto TikTok reusar o vídeo já baixado com in/out por corte
 * — sem baixar nada de novo (Juliano, 21/12/2026). */
export type MomentCue = { id: string; startMs: number; endMs: number; text: string };
export type ResolvedMomentCut = {
  cueOrder: number; cueId: string | null;
  startMs: number; endMs: number;
  expression: string; meaningPt: string;
};

/** Resolve o corte de cada moment: cut guardado vence; senão, a cue. */
export function resolveMomentCuts(
  didactics: IhubDidactics, cues: MomentCue[] = [],
): { cuts: ResolvedMomentCut[] } | { error: string } {
  const cuts: ResolvedMomentCut[] = [];
  for (const moment of didactics.moments) {
    const cue = cues[moment.cueOrder - 1];
    const startMs = moment.cut?.startMs ?? cue?.startMs;
    const endMs = moment.cut?.endMs ?? cue?.endMs;
    if (startMs === undefined || endMs === undefined || endMs <= startMs)
      return { error: `moment da cue ${moment.cueOrder} ("${moment.expression}") sem tempo de corte: cue não encontrada nas cues do projeto.` };
    cuts.push({
      cueOrder: moment.cueOrder,
      cueId: moment.cut?.cueId ?? cue?.id ?? null,
      startMs: Math.round(startMs), endMs: Math.round(endMs),
      expression: moment.expression, meaningPt: moment.meaningPt,
    });
  }
  return { cuts };
}

/** Devolve cópia da didática com cut {cueId,startMs,endMs} em cada moment. */
export function enrichDidacticsWithCuts(
  didactics: IhubDidactics, cues: MomentCue[],
): IhubDidactics {
  return {
    ...didactics,
    moments: didactics.moments.map(moment => {
      const cue = cues[moment.cueOrder - 1];
      if (!cue) return moment;
      return { ...moment, cut: { cueId: cue.id, startMs: Math.round(cue.startMs), endMs: Math.round(cue.endMs) } };
    }),
  };
}

/** Remove os cortes antes de enviar ao iHub (contrato da API não os conhece). */
export function stripMomentCuts(didactics: IhubDidactics): IhubDidactics {
  return {
    ...didactics,
    moments: didactics.moments.map(moment => {
      const { cut: _cut, ...rest } = moment;
      return rest as IhubMoment;
    }),
  };
}
