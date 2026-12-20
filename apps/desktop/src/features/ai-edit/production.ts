/**
 * Produção ponta a ponta pelo modo IA (Mídia e legendas):
 * link + recorte → projeto → download → recorte → transcrição →
 * alinhamento → tradução (pedido ao agente Jokeborg, sem provedor externo:
 * status "waiting_agent" até as traduções chegarem via ops) → exportação.
 * O estado da produção vive em localStorage (sobrevive à troca de tela:
 * Projetos → biblioteca → editor) e é publicado no ai-edit-state.json de
 * cada contexto para o agente acompanhar sem olhar a tela. Cada etapa é
 * executada pelos mesmos handlers/comandos da interface (TaskCenter mostra
 * o progresso como se fosse clique).
 */
export type ProductionStep = "transcribe" | "align" | "translate" | "export";
export type ProductionStage =
  | "inspect" | "create_project" | "download" | "trim"
  | ProductionStep | "done" | "failed";
export type AiProduction = {
  id: string;
  url: string;
  name: string | null;
  projectId: string | null;
  projectName: string | null;
  assetId: string | null;
  assetName: string | null;
  startMs: number;
  endMs: number | null;
  quality: number;
  language: string | null;
  steps: ProductionStep[];
  exportPath: string | null;
  stage: ProductionStage;
  /** waiting_agent: etapa translate esperando o agente traduzir (sem erro). */
  status: "running" | "waiting_agent" | "completed" | "failed";
  /** Pedido de tradução pendente no agent-requests, quando waiting_agent. */
  agentRequestId: string | null;
  percent: number | null;
  message: string;
  error: string | null;
  artifacts: { kind: string; path?: string; id?: string; name?: string }[];
  cuesCount: number | null;
  translationsCount: number | null;
  startedAt: string;
  updatedAt: string;
};

const KEY = "nova-ai-production";
const EVENT = "nova:ai-production";

export function loadProduction(): AiProduction | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AiProduction;
    return { ...parsed, agentRequestId: parsed.agentRequestId ?? null };
  } catch { return null; }
}

export function saveProduction(p: AiProduction | null): AiProduction | null {
  try {
    if (p) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch { /* localStorage indisponível: segue só em memória */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: p }));
  return p;
}

export function updateProduction(patch: Partial<AiProduction>): AiProduction | null {
  const current = loadProduction();
  if (!current) return null;
  return saveProduction({ ...current, ...patch, updatedAt: new Date().toISOString() });
}

export function subscribeProduction(fn: (p: AiProduction | null) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<AiProduction | null>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/** "90", 90, "1:30", "01:02:03.5" → ms. null se inválido. */
export function parseTimeMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0)
    return Math.round(value * 1000);
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(parseFloat(text) * 1000);
  const parts = text.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  let seconds = 0;
  for (const part of parts) {
    if (!/^\d+(\.\d+)?$/.test(part)) return null;
    seconds = seconds * 60 + parseFloat(part);
  }
  return Math.round(seconds * 1000);
}

export const PRODUCTION_STEPS: ProductionStep[] = ["transcribe", "align", "translate", "export"];

/** Valida/normaliza os campos de uma op de produção. Erro = string. */
export function parseProductionFields(op: Record<string, unknown>):
  | { url: string; name: string | null; startMs: number; endMs: number | null;
      quality: number; language: string | null; steps: ProductionStep[]; exportPath: string | null }
  | { error: string } {
  const url = typeof op.url === "string" ? op.url.trim() : "";
  if (!url) return { error: "url do vídeo é obrigatória." };
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { error: `url inválida: "${url}".` }; }
  if (!["http:", "https:"].includes(parsed.protocol))
    return { error: "url precisa ser http(s) (link do YouTube etc.)." };
  const startMs = op.startMs !== undefined && typeof op.startMs === "number"
    ? Math.round(op.startMs) : parseTimeMs(op.start) ?? 0;
  if (startMs < 0) return { error: "início do recorte inválido." };
  let endMs: number | null = null;
  if (op.endMs !== undefined && typeof op.endMs === "number") endMs = Math.round(op.endMs);
  else if (op.end !== undefined) {
    endMs = parseTimeMs(op.end);
    if (endMs === null) return { error: "fim do recorte inválido (use segundos ou \"mm:ss\")." };
  }
  if (endMs !== null && endMs - startMs < 300)
    return { error: "recorte precisa ter pelo menos 0,3s (end depois do start)." };
  let steps: ProductionStep[] = [...PRODUCTION_STEPS];
  if (op.steps !== undefined) {
    if (!Array.isArray(op.steps)) return { error: "steps precisa ser uma lista." };
    const aliases: Record<string, ProductionStep> = {
      transcribe: "transcribe", transcription: "transcribe", transcrever: "transcribe",
      align: "align", alignment: "align", alinhar: "align",
      translate: "translate", translation: "translate", traduzir: "translate",
      export: "export", export_package: "export", exportar: "export",
    };
    steps = [];
    for (const raw of op.steps) {
      const step = typeof raw === "string" ? aliases[raw.toLowerCase()] : undefined;
      if (!step) return { error: `step desconhecido: "${String(raw)}" (transcribe|align|translate|export).` };
      if (!steps.includes(step)) steps.push(step);
    }
    // ordem canônica do pipeline, independente da ordem pedida
    steps = PRODUCTION_STEPS.filter(s => steps.includes(s));
  }
  const quality = typeof op.quality === "number" && op.quality >= 0 ? Math.round(op.quality) : 1080;
  return {
    url,
    name: typeof op.name === "string" && op.name.trim() ? op.name.trim().slice(0, 80) : null,
    startMs, endMs, quality,
    language: typeof op.language === "string" && op.language.trim() ? op.language.trim() : null,
    steps,
    exportPath: typeof op.exportPath === "string" && op.exportPath.trim() ? op.exportPath.trim() : null,
  };
}

export function newProduction(fields: ReturnType<typeof parseProductionFields> & object): AiProduction {
  const f = fields as Exclude<ReturnType<typeof parseProductionFields>, { error: string }>;
  const now = new Date().toISOString();
  return {
    id: `prod-${Date.now()}`, url: f.url, name: f.name,
    projectId: null, projectName: null, assetId: null, assetName: null,
    startMs: f.startMs, endMs: f.endMs, quality: f.quality, language: f.language,
    steps: f.steps, exportPath: f.exportPath,
    stage: "inspect", status: "running", agentRequestId: null, percent: null,
    message: "Consultando o vídeo…", error: null, artifacts: [],
    cuesCount: null, translationsCount: null, startedAt: now, updatedAt: now,
  };
}

/** Patch ao entrar na espera pelo agente na etapa translate (sem erro). */
export function productionWaitingAgentPatch(agentRequestId: string, cuesCount: number, translationsCount: number): Partial<AiProduction> {
  return {
    stage: "translate", status: "waiting_agent", agentRequestId,
    percent: null, error: null, cuesCount, translationsCount,
    message: "Aguardando a IA (Jokeborg) traduzir…",
  };
}

/**
 * O que falta depois que a tradução do agente conclui: os steps pedidos
 * depois de "translate" (na prática, export) ou nada (produção termina).
 */
export function productionStepsAfterTranslate(prod: Pick<AiProduction, "steps">): ProductionStep[] {
  const at = prod.steps.indexOf("translate");
  return at < 0 ? [] : prod.steps.slice(at + 1);
}
