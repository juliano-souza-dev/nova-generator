/**
 * Estilos FrameLab — os 4 modelos mapeados em 22/12/2026
 * (ttk-studio/modelos/) como estilos selecionáveis da composição.
 * Juliano escolhe o estilo; as regras dele (layout, safe area,
 * contraste, timing) já nascem aplicadas nos elementos.
 *
 * Regras da casa em todos: eixo x = centro da safe area (43,5),
 * largura máx 810px, y dentro de 10–83, contraste garantido,
 * Hubi no lugar de pessoa, explicação PT + exemplos EN, sem a
 * palavra "aula" em texto público. Estilo monta só o visual:
 * som/voz só depois do roteiro aprovado.
 */
import { createMotionElement } from "./elements";
import type { MotionElement, MotionElementKind } from "./elements";
import { IHUB_TOKENS, SAFE_CENTER_X } from "./safe-area";

export type FramelabStyleId =
  | "expressao-em-contextos"
  | "tente-falar-pronuncia"
  | "historia-escolha-cliffhanger"
  | "cena-de-filme-explicada";

export interface FramelabStyle {
  id: FramelabStyleId;
  label: string;
  source: string;
  targetDurationS: string;
  whenUse: string;
  rules: string[];
}

export const FRAMELAB_STYLES: FramelabStyle[] = [
  {
    id: "expressao-em-contextos",
    label: "Estilo · Expressão em contextos",
    source: "@brainyenglishbrazil",
    targetDurationS: "10–15s, loop",
    whenUse: "Expressão curta reutilizável ouvida em vários contextos/vozes.",
    rules: [
      "Card EN fixo (lime, texto navy) + card PT fixo (branco, texto navy) no topo, estáticos o vídeo inteiro: âncora de leitura.",
      "Janela de cena abaixo dos cards; contextos trocam com corte seco, sem transição.",
      "Sem narração: só o áudio dos clips; explicação vai na legenda do post.",
      "Sem endcard — o loop é o fechamento. Safe area: cards até x 84, cena até y 83.",
    ],
  },
  {
    id: "tente-falar-pronuncia",
    label: "Estilo · Tente falar (pronúncia)",
    source: "@vivendo.o.ingles",
    targetDurationS: "25–35s, 5 frases",
    whenUse: "Chunks curtos do dia a dia; o aluno tenta falar antes da resposta.",
    rules: [
      "Card grande no topo com 3 linhas: PT, EN e pronúncia simplificada como se lê em PT.",
      "Cor do card muda a cada frase (progresso sem contador); texto com contraste garantido.",
      "Ciclo por frase ≈4,2s: PT → pausa de tentativa ~1,2s (silêncio real) → EN → respiro.",
      "Hubi no lugar do boneco: pensando na pausa, comemorando na resposta.",
    ],
  },
  {
    id: "historia-escolha-cliffhanger",
    label: "Estilo · História com cliffhanger",
    source: "@satisfying_guess",
    targetDurationS: "90–120s",
    whenUse: "Listening longo semanal: regra maluca, twist, prazo, insight, cliffhanger.",
    rules: [
      "Atos com tempo-alvo: regra ≤12s, exemplos ≤10s, twist ≤10s, problema ≤20s, tentativas ≤20s, insight ≤10s, payoff ≤15s, cliffhanger ≤15s.",
      "Legenda de 1 palavra por vez, lime com contorno, centro-baixo dentro da safe area.",
      "Texto diegético grande (+$100, placas, balões) nos momentos de recompensa.",
      "Corte seco no cliffhanger, sem resolução: força comentário e parte 2.",
    ],
  },
  {
    id: "cena-de-filme-explicada",
    label: "Estilo · Cena de filme explicada",
    source: "@reallifeenglish",
    targetDurationS: "30–45s",
    whenUse: "Expressão com nuance/registro em cena forte de lesson existente.",
    rules: [
      "Vinheta de série curta (≤2s): identidade iHub + Parte N, cria coleção/retorno.",
      "Cena com legenda EN+PT e expressão destacada em laranja negrito, contexto antes/depois.",
      "Explicação em blocos curtos: significado → comparação → aviso de registro → quando usar.",
      "Fechamento Hubi + vídeo completo no iHub, link na bio.",
    ],
  },
];

interface ElOpts {
  y?: number; width?: number; height?: number; fontSize?: number;
  color?: string; accentColor?: string; backgroundColor?: string;
  entrance?: MotionElement["entrance"];
}

function el(kind: MotionElementKind, startMs: number, endMs: number, text: string, opts: ElOpts = {}): MotionElement {
  return {
    ...createMotionElement(kind, startMs, Math.max(endMs, 1000)),
    text,
    startMs: Math.max(0, Math.round(startMs)),
    endMs: Math.max(Math.round(startMs) + 300, Math.round(endMs)),
    x: SAFE_CENTER_X,
    y: opts.y ?? 50,
    width: Math.min(810, opts.width ?? 810),
    height: opts.height ?? 220,
    fontSize: opts.fontSize ?? 56,
    color: opts.color ?? IHUB_TOKENS.text,
    accentColor: opts.accentColor ?? IHUB_TOKENS.orange,
    backgroundColor: opts.backgroundColor ?? IHUB_TOKENS.panel,
    entrance: opts.entrance ?? "pop",
    entranceDurationMs: 450,
  };
}

/** Fração do total → ms, com piso pra vídeo curto não colapsar. */
function at(totalMs: number, fraction: number): number {
  return Math.round(Math.max(1000, totalMs) * fraction);
}

function expressaoEmContextos(totalMs: number): MotionElement[] {
  const seg = Math.max(1000, totalMs) / 4;
  return [
    el("lower-third", 0, totalMs, "@ihub_english", { y: 12, height: 70, fontSize: 36, color: IHUB_TOKENS.muted, backgroundColor: IHUB_TOKENS.navy, entrance: "none" }),
    // Cards fixos: estáticos o vídeo inteiro (âncora de leitura).
    el("title", 0, totalMs, "*hang out*", { y: 19, height: 150, fontSize: 84, color: IHUB_TOKENS.navy, accentColor: IHUB_TOKENS.navy, backgroundColor: IHUB_TOKENS.lime, entrance: "none" }),
    el("title", 0, totalMs, "passar um tempo junto", { y: 28, height: 130, fontSize: 60, color: IHUB_TOKENS.navy, accentColor: IHUB_TOKENS.navy, backgroundColor: "#ffffff", entrance: "none" }),
    // Contextos: corte seco a cada segmento, janela de cena y 35–83.
    ...[0, 1, 2, 3].map(i =>
      el("lower-third", seg * i, seg * (i + 1), `contexto ${i + 1} · *hang out*`, { y: 74, height: 150, fontSize: 52, entrance: "none" })),
  ];
}

const TENTE_FALAR_CORES = ["#f5b74a", "#b8f34a", "#e8a2d8", "#7fd4f7", "#ffffff"];
const TENTE_FALAR_FRASES: Array<[string, string, string]> = [
  ["Eu tenho que ir", "I gotta go", "ai gara gou"],
  ["Eu não sei", "I don't know", "ai dont nou"],
  ["De jeito nenhum!", "No way!", "nou uei"],
  ["Você tá de brincadeira", "You're kidding me", "iór kêrên mi"],
  ["Muito fácil", "Easy peasy", "ízi pizi"],
];

function tenteFalar(totalMs: number): MotionElement[] {
  const introEnd = at(totalMs, 0.18);
  const cycle = (Math.max(1000, totalMs) - introEnd) / TENTE_FALAR_FRASES.length;
  const items: MotionElement[] = [
    el("title", 0, introEnd, "Você consegue falar *essas frases* em inglês?", { y: 26, height: 300, fontSize: 72 }),
  ];
  TENTE_FALAR_FRASES.forEach(([pt, en, pron], i) => {
    const start = introEnd + cycle * i;
    items.push(el("title", start, start + cycle, `${pt}\n*${en}*\n${pron}`, {
      y: 28, height: 380, fontSize: 62,
      color: IHUB_TOKENS.navy, accentColor: IHUB_TOKENS.navy,
      backgroundColor: TENTE_FALAR_CORES[i % TENTE_FALAR_CORES.length],
      entrance: "none", // troca seca de cor marca o progresso
    }));
    // Pausa de tentativa: ~1,2s no meio do ciclo, Hubi pensando.
    items.push(el("lower-third", start + cycle * 0.35, start + cycle * 0.35 + 1200, "sua vez!", {
      y: 66, width: 430, height: 110, fontSize: 54,
      color: IHUB_TOKENS.navy, accentColor: IHUB_TOKENS.navy,
      backgroundColor: IHUB_TOKENS.lime,
    }));
  });
  return items;
}

function historiaEscolha(totalMs: number): MotionElement[] {
  // Proporções dos atos da ficha (regra→cliffhanger).
  const acts: Array<[number, number, string]> = [
    [0, 0.11, "A regra: *escolha* uma pílula"],
    [0.11, 0.19, "Exemplos: +$100, +$100"],
    [0.19, 0.27, "O twist: o dinheiro sai de *quem falou*"],
    [0.27, 0.38, "O protagonista em apuros"],
    [0.38, 0.44, "$10.000 em *7 dias*"],
    [0.44, 0.62, "Tentativas que falham…"],
    [0.62, 0.71, "O insight: *hello*"],
    [0.71, 0.85, "+$100 +$100 +$100"],
    [0.85, 1, "E agora? *Parte 2?*"],
  ];
  return [
    ...acts.map(([from, to, text]) =>
      el("title", at(totalMs, from), at(totalMs, to), text, { y: 30, height: 280, fontSize: 70 })),
    // Legenda 1 palavra: lime, centro-baixo, o vídeo inteiro.
    el("lower-third", 0, totalMs, "*hello*", {
      y: 74, width: 560, height: 140, fontSize: 76,
      color: IHUB_TOKENS.lime, accentColor: IHUB_TOKENS.lime,
      backgroundColor: IHUB_TOKENS.navy, entrance: "none",
    }),
    el("progress-bar", 0, totalMs, "", { height: 14, color: IHUB_TOKENS.orange, entrance: "none" }),
  ];
}

function cenaDeFilme(totalMs: number): MotionElement[] {
  return [
    el("title", 0, at(totalMs, 0.07), "Inglês de cena\n*Parte 1*", { y: 30, height: 340, fontSize: 84 }),
    el("lower-third", at(totalMs, 0.07), at(totalMs, 0.3), "REPARA AQUI", {
      y: 16, width: 430, height: 104, fontSize: 52,
      color: IHUB_TOKENS.navy, accentColor: IHUB_TOKENS.navy, backgroundColor: IHUB_TOKENS.lime,
    }),
    el("lower-third", at(totalMs, 0.07), at(totalMs, 0.3), "Sometimes I like to *hang out* with people.\nÀs vezes eu gosto de passar um tempo com as pessoas.", { y: 74, height: 230, fontSize: 50 }),
    el("title", at(totalMs, 0.3), at(totalMs, 0.52), "*hang out*\né passar um tempo junto, sem pressa", { y: 30, height: 320, fontSize: 66 }),
    el("lower-third", at(totalMs, 0.52), at(totalMs, 0.68), "Diferente de *go out*: sair pra um lugar", { y: 66, height: 180, fontSize: 52 }),
    el("lower-third", at(totalMs, 0.68), at(totalMs, 0.84), "Registro: informal, perfeito entre amigos", { y: 66, height: 180, fontSize: 52 }),
    el("title", at(totalMs, 0.84), totalMs, "Vídeo completo no *iHub*, link na bio", { y: 34, height: 300, fontSize: 72 }),
  ];
}

/** Monta os elementos do estilo escolhido, distribuídos no vídeo. */
export function createFramelabStyle(id: FramelabStyleId, totalMs: number): MotionElement[] {
  const total = Math.max(4000, Math.round(totalMs) || 12000);
  switch (id) {
    case "expressao-em-contextos": return expressaoEmContextos(total);
    case "tente-falar-pronuncia": return tenteFalar(total);
    case "historia-escolha-cliffhanger": return historiaEscolha(total);
    case "cena-de-filme-explicada": return cenaDeFilme(total);
  }
}
