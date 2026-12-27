/**
 * Biblioteca de assets do rig (personagem por programação).
 *
 * Porte fiel de ttk-studio/animacao-rig-assets/rig.py (27/12/2026):
 * cada parte do personagem é um asset separado gerado por código —
 * cabeça, olhos, sobrancelhas, bocas/visemas, braço esq/dir por pose,
 * pernas por pose/ciclo, torso — todos no mesmo canvas local 520×980.
 * Animar = TROCAR o asset em tempo de render (nunca balançar recorte).
 * Aqui o asset é SVG gerado por código: preview e export desenham o
 * mesmo SVG, sem arquivo externo nem download.
 *
 * Correções do Juliano (27/12): ciclo de caminhada de 8 poses
 * (contato→apoio→passagem→alcance ×2, pé de apoio plantado, braços em
 * oposição) e mão "beleza" com polegar curto/grosso na lateral do
 * punho fechado — nunca dedo fino no centro (lia como dedo do meio).
 */

export type RigCharacter = "rafa" | "sam";
export const RIG_W = 520;
export const RIG_H = 980;

type Pal = Record<string, string>;
const CHAR: Record<RigCharacter, Pal> = {
  rafa: { skin: "#f2b280", skinSh: "#d69262", hair: "#2b1e1a", top: "#4a7c3a",
    topSh: "#38622c", pants: "#264a70", pantsSh: "#1e3a5a", shoe: "#f5f0e8", accent: "#34261e" },
  sam: { skin: "#f6be8e", skinSh: "#dc9e6e", hair: "#6e3e20", top: "#eeece6",
    topSh: "#cdcabe", pants: "#26262a", pantsSh: "#1a1a1e", shoe: "#1e1c1e", accent: "#18181c" },
};

const n = (v: number) => Math.round(v * 10) / 10;
const ell = (cx: number, cy: number, rx: number, ry: number, fill: string, extra = "") =>
  `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}" fill="${fill}"${extra}/>`;
const boxEll = (x0: number, y0: number, x1: number, y1: number, fill: string, extra = "") =>
  ell((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, fill, extra);
const rect = (x0: number, y0: number, x1: number, y1: number, fill: string, r = 0, extra = "") =>
  `<rect x="${n(x0)}" y="${n(y0)}" width="${n(x1 - x0)}" height="${n(y1 - y0)}" rx="${n(r)}" fill="${fill}"${extra}/>`;
const line = (pts: Array<[number, number]>, stroke: string, w: number) =>
  `<polyline points="${pts.map(p => `${n(p[0])},${n(p[1])}`).join(" ")}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const poly = (pts: Array<[number, number]>, fill: string) =>
  `<polygon points="${pts.map(p => `${n(p[0])},${n(p[1])}`).join(" ")}" fill="${fill}"/>`;
/** Arco estilo PIL: graus a partir das 3h, sentido horário (y pra baixo). */
function arcPath(x0: number, y0: number, x1: number, y1: number, start: number, end: number) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  const pt = (deg: number): [number, number] => {
    const a = deg * Math.PI / 180;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  };
  const [sx, sy] = pt(start), [ex, ey] = pt(end);
  const large = ((end - start) % 360 + 360) % 360 > 180 ? 1 : 0;
  return { d: `M ${n(sx)} ${n(sy)} A ${n(rx)} ${n(ry)} 0 ${large} 1 ${n(ex)} ${n(ey)}`, cx, cy };
}
const arc = (x0: number, y0: number, x1: number, y1: number, s: number, e: number, stroke: string, w: number) =>
  `<path d="${arcPath(x0, y0, x1, y1, s, e).d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round"/>`;
const pieslice = (x0: number, y0: number, x1: number, y1: number, s: number, e: number, fill: string) => {
  const a = arcPath(x0, y0, x1, y1, s, e);
  return `<path d="${a.d} L ${n(a.cx)} ${n(a.cy)} Z" fill="${fill}"/>`;
};

function headBase(c: RigCharacter): string {
  const p = CHAR[c]; let s = "";
  for (const x of [162, 358]) {
    s += boxEll(x - 22, 138, x + 22, 196, p.skin) + boxEll(x - 11, 152, x + 11, 184, p.skinSh);
  }
  s += boxEll(168, 42, 352, 262, p.skin) + boxEll(196, 196, 324, 268, p.skin);
  s += line([[262, 158], [252, 184], [266, 188]], p.skinSh, 6);
  for (const x of [202, 318]) s += boxEll(x - 20, 178, x + 20, 206, "rgba(244,150,110,.35)");
  if (c === "rafa") {
    for (let i = 0; i < 26; i++) {
      const a = Math.PI * (i / 25);
      const x = 260 + 96 * Math.cos(a), y = 96 - 58 * Math.sin(a), r = 30 - 6 * Math.sin(a);
      s += boxEll(x - r, y - r, x + r, y + r, p.hair);
    }
    for (const [x, y, r] of [[178, 108, 26], [342, 108, 26], [206, 62, 28], [314, 62, 28], [260, 44, 30]] as const)
      s += boxEll(x - r, y - r, x + r, y + r, p.hair);
  } else {
    s += pieslice(160, -6, 368, 190, 180, 360, p.hair);
    s += poly([[164, 96], [210, 30], [330, 18], [362, 74], [330, 58], [240, 66], [186, 104]], p.hair);
    s += boxEll(196, 18, 352, 86, p.hair);
  }
  return s;
}

export const RIG_EYES = ["centro", "direita", "esquerda", "cima", "baixo", "piscada", "arregalado", "feliz", "preocupado"] as const;
const EYES: Record<string, [number, number, number, string]> = {
  centro: [0, 0, 1, "normal"], direita: [9, 0, 1, "normal"], esquerda: [-9, 0, 1, "normal"],
  cima: [4, -7, 1, "normal"], baixo: [0, 7, 0.8, "normal"], piscada: [0, 0, 0.06, "normal"],
  arregalado: [0, 0, 1.35, "normal"], feliz: [0, 0, 1, "arco"], preocupado: [6, -3, 0.85, "normal"],
};
function eyes(name: string): string {
  const [dx, dy, op, style] = EYES[name] ?? EYES.centro; let s = "";
  for (const cx of [222, 298]) {
    if (style === "arco") { s += arc(cx - 24, 132, cx + 24, 172, 200, 340, "#281c16", 9); continue; }
    const h = 17 * op;
    s += boxEll(cx - 23, 150 - h, cx + 23, 150 + h, "#ffffff");
    if (op > 0.2) {
      s += boxEll(cx + dx - 11, 150 + dy - 12, cx + dx + 11, 150 + dy + 12, "#4a2c1a");
      s += boxEll(cx + dx - 6, 150 + dy - 7, cx + dx + 6, 150 + dy + 7, "#16100c");
      s += boxEll(cx + dx - 4, 150 + dy - 10, cx + dx + 3, 150 + dy - 3, "#ffffff");
    }
    s += arc(cx - 23, 150 - h - 3, cx + 23, 150 + h + 3, 180, 360, "#281c16", 6);
  }
  return s;
}

export const RIG_BROWS = ["neutra", "levantada", "preocupada", "feliz", "triste"] as const;
const BROWS: Record<string, number> = { neutra: 0, levantada: -12, preocupada: 1, feliz: -7, triste: 2 };
function brows(c: RigCharacter, name: string): string {
  const p = CHAR[c], v = BROWS[name] ?? 0; let s = "";
  for (const [cx, sgn] of [[222, -1], [298, 1]] as const) {
    if (name === "preocupada") s += line([[cx - 26, 118], [cx + 22 * sgn, 104]], p.hair, 11);
    else if (name === "triste") s += line([[cx - 26, 104], [cx + 22 * sgn, 120]], p.hair, 11);
    else s += arc(cx - 28, 100 + v, cx + 28, 140 + v, 195, 345, p.hair, 11);
  }
  return s;
}

export const RIG_MOUTHS = ["fechada", "sorriso", "sorrisao", "aberta_pequena", "aberta_grande", "o", "e", "preocupada", "reta"] as const;
function mouth(name: string): string {
  const cx = 260, cy = 214, dark = "#602420", lip = "#a85446";
  switch (name) {
    case "sorriso": return arc(cx - 34, cy - 22, cx + 34, cy + 26, 10, 170, lip, 8);
    case "sorrisao": return pieslice(cx - 38, cy - 26, cx + 38, cy + 34, 0, 180, dark)
      + rect(cx - 34, cy - 2, cx + 34, cy + 12, "#ffffff")
      + arc(cx - 38, cy - 26, cx + 38, cy + 34, 0, 180, lip, 6);
    case "aberta_pequena": return boxEll(cx - 20, cy - 8, cx + 20, cy + 24, dark)
      + boxEll(cx - 13, cy + 8, cx + 13, cy + 24, "#c46060");
    case "aberta_grande": return boxEll(cx - 26, cy - 12, cx + 26, cy + 38, dark)
      + rect(cx - 22, cy - 10, cx + 22, cy + 2, "#ffffff")
      + boxEll(cx - 16, cy + 16, cx + 16, cy + 38, "#c46060");
    case "o": return boxEll(cx - 15, cy - 10, cx + 15, cy + 26, dark)
      + ell(cx, cy + 8, 15, 18, "none", ` stroke="${lip}" stroke-width="5"`);
    case "e": return rect(cx - 32, cy - 8, cx + 32, cy + 18, "#ffffff", 12, ` stroke="${lip}" stroke-width="5"`)
      + line([[cx - 32, cy + 5], [cx + 32, cy + 5]], "#bebebe", 3);
    case "preocupada": return line(
      Array.from({ length: 7 }, (_, i) => [cx - 30 + i * 10, cy + 6 + (i % 2 ? 6 : -6)] as [number, number]), lip, 7);
    case "reta": return line([[cx - 24, cy + 6], [cx + 24, cy + 6]], lip, 7);
    default: return arc(cx - 26, cy - 16, cx + 26, cy + 18, 0, 180, lip, 7);
  }
}

function torso(c: RigCharacter): string {
  const p = CHAR[c]; let s = rect(238, 238, 282, 292, p.skinSh);
  if (c === "rafa") {
    s += rect(148, 262, 372, 578, p.top, 46) + rect(148, 262, 372, 330, p.topSh, 46);
    s += boxEll(212, 252, 308, 318, p.topSh);
    s += poly([[228, 282], [292, 282], [260, 330]], "#f5f3ee");
    for (const x of [238, 282]) {
      s += line([[x, 318], [x - 4, 392]], "#dcd8c8", 7) + boxEll(x - 9, 388, x + 1, 404, "#dcd8c8");
    }
    s += rect(196, 452, 324, 552, p.topSh, 20);
    for (const x of [168, 352]) s += rect(x - 17, 286, x + 17, 520, p.accent, 16);
    s += rect(148, 540, 372, 578, p.topSh);
  } else {
    s += rect(152, 262, 368, 578, p.top, 40);
    s += poly([[226, 270], [294, 270], [260, 360]], p.top);
    s += poly([[152, 290], [226, 270], [252, 578], [158, 578]], p.accent);
    s += poly([[368, 290], [294, 270], [268, 578], [362, 578]], p.accent);
    for (const y of [392, 442, 492]) s += boxEll(254, y, 266, y + 12, "#5a5a60");
    s += poly([[260, 300], [216, 282], [216, 322]], "#121216");
    s += poly([[260, 300], [304, 282], [304, 322]], "#121216");
    s += boxEll(250, 290, 270, 312, "#121216");
    s += rect(158, 540, 362, 578, "#141418");
    s += rect(240, 546, 282, 574, "none", 6, ` stroke="#c8c8cd" stroke-width="6"`);
  }
  return s;
}

export const RIG_ARM_POSES = ["baixo", "bolso", "aceno_a", "aceno_b", "aponta", "joinha", "cocar",
  "encolhe", "comemora", "segura", "escreve_a", "escreve_b", "balanco_a", "balanco_b", "pensando"] as const;
const SHOULDER = { esq: [168, 300] as const, dir: [352, 300] as const };
const ARM_POSES: Record<string, { esq: [[number, number], [number, number]]; dir: [[number, number], [number, number]] }> = {
  baixo: { esq: [[128, 440], [122, 566]], dir: [[392, 440], [398, 566]] },
  bolso: { esq: [[128, 440], [196, 548]], dir: [[392, 440], [398, 566]] },
  aceno_a: { esq: [[128, 440], [122, 566]], dir: [[430, 330], [452, 196]] },
  aceno_b: { esq: [[128, 440], [122, 566]], dir: [[436, 344], [414, 206]] },
  aponta: { esq: [[128, 440], [122, 566]], dir: [[446, 352], [486, 332]] },
  joinha: { esq: [[128, 440], [122, 566]], dir: [[436, 430], [446, 318]] },
  cocar: { esq: [[128, 440], [122, 566]], dir: [[452, 300], [366, 116]] },
  encolhe: { esq: [[104, 420], [66, 486]], dir: [[416, 420], [454, 486]] },
  comemora: { esq: [[96, 330], [62, 196]], dir: [[424, 330], [458, 196]] },
  segura: { esq: [[128, 450], [212, 512]], dir: [[392, 450], [308, 512]] },
  escreve_a: { esq: [[128, 450], [212, 512]], dir: [[392, 450], [316, 478]] },
  escreve_b: { esq: [[128, 450], [212, 512]], dir: [[392, 450], [300, 492]] },
  balanco_a: { esq: [[132, 438], [176, 548]], dir: [[398, 442], [430, 568]] },
  balanco_b: { esq: [[122, 442], [92, 568]], dir: [[388, 438], [344, 548]] },
  pensando: { esq: [[128, 440], [196, 548]], dir: [[430, 430], [322, 268]] },
};
function arm(c: RigCharacter, side: "esq" | "dir", pose: string): string {
  const p = CHAR[c];
  const sh = SHOULDER[side];
  const [el, ha] = (ARM_POSES[pose] ?? ARM_POSES.baixo)[side];
  let s = line([[sh[0], sh[1]], el], p.top, 64)
    + boxEll(sh[0] - 34, sh[1] - 34, sh[0] + 34, sh[1] + 34, p.top)
    + line([el, ha], p.top, 52)
    + boxEll(el[0] - 27, el[1] - 27, el[0] + 27, el[1] + 27, p.top);
  if (pose === "joinha" && side === "dir") {
    // "Beleza" legível: punho fechado + polegar CURTO e GROSSO na
    // lateral esquerda do punho, com unha (correção 27/12).
    const [hx, hy] = ha;
    s += line([[hx - 8, hy + 18], [hx - 24, hy - 48]], p.skin, 36);
    s += boxEll(hx - 42, hy - 68, hx - 6, hy - 34, p.skin);
    s += boxEll(hx - 36, hy - 64, hx - 16, hy - 44, "#fad6be");
    s += arc(hx - 42, hy - 68, hx - 6, hy - 34, 120, 330, p.skinSh, 4);
    s += rect(hx - 14, hy - 34, hx + 38, hy + 42, p.skin, 18);
    for (const yy of [hy - 34, hy - 10, hy + 14])
      s += rect(hx - 12, yy, hx + 38, yy + 24, p.skin, 12, ` stroke="${p.skinSh}" stroke-width="4"`);
    s += line([[hx - 14, hy - 28], [hx - 10, hy + 34]], p.skinSh, 5);
  } else {
    s += boxEll(ha[0] - 27, ha[1] - 27, ha[0] + 27, ha[1] + 27, p.skin);
  }
  if (pose === "aponta" && side === "dir")
    s += rect(ha[0] + 6, ha[1] - 11, ha[0] + 34, ha[1] + 11, p.skin, 11);
  if (pose === "aceno_a" || pose === "aceno_b" || pose === "comemora")
    for (const dx of [-18, -6, 6, 18])
      s += line([[ha[0] + dx, ha[1] - 16], [ha[0] + dx * 1.4, ha[1] - 52]], p.skin, 13);
  return s;
}

function notepad(): string {
  let s = poly([[196, 452], [330, 428], [348, 540], [214, 564]], "#faf8f2")
    + poly([[214, 564], [348, 540], [348, 564], [214, 588]], "#146e68");
  for (let i = 0; i < 4; i++) {
    const y = 470 + i * 24;
    s += line([[222, y], [322, y - 18]], "#bec6c8", 4);
  }
  return s + line([[306, 470], [356, 392]], "#1e1e22", 9);
}

export const RIG_LEG_POSES = ["parado", "passo_e", "passo_d", "anda_1", "anda_2", "anda_3", "anda_4",
  "anda_5", "anda_6", "anda_7", "anda_8", "pulo", "cruza"] as const;
const HIP = { esq: [216, 566] as const, dir: [304, 566] as const };
type LegSide = [[number, number], [number, number], number];
const LEG_POSES: Record<string, { esq: LegSide; dir: LegSide }> = {
  parado: { esq: [[206, 758], [200, 928], -1], dir: [[314, 758], [322, 928], 1] },
  passo_e: { esq: [[176, 740], [140, 918], -1], dir: [[322, 752], [356, 926], 1] },
  passo_d: { esq: [[198, 752], [168, 926], -1], dir: [[344, 740], [380, 918], 1] },
  // Ciclo de caminhada 8 poses (correção 27/12): contato→apoio→
  // passagem→alcance ×2; cada perna do seu lado, pé de apoio plantado
  // (tornozelo y=928), pé livre levanta com joelho dobrado e volta.
  anda_1: { esq: [[206, 758], [198, 928], -1], dir: [[326, 752], [344, 912], 1] },
  anda_2: { esq: [[208, 764], [200, 928], -1], dir: [[340, 728], [330, 868], 1] },
  anda_3: { esq: [[210, 756], [202, 928], -1], dir: [[330, 742], [318, 900], 1] },
  anda_4: { esq: [[212, 752], [206, 916], -1], dir: [[318, 756], [324, 928], 1] },
  anda_5: { esq: [[196, 752], [180, 912], -1], dir: [[314, 758], [322, 928], 1] },
  anda_6: { esq: [[182, 728], [192, 868], -1], dir: [[312, 764], [320, 928], 1] },
  anda_7: { esq: [[192, 742], [204, 900], -1], dir: [[310, 756], [318, 928], 1] },
  anda_8: { esq: [[202, 756], [198, 928], -1], dir: [[310, 752], [316, 916], 1] },
  pulo: { esq: [[182, 724], [196, 856], -1], dir: [[338, 724], [326, 856], 1] },
  cruza: { esq: [[238, 758], [268, 928], 1], dir: [[300, 758], [252, 928], -1] },
};
function legs(c: RigCharacter, pose: string): string {
  const p = CHAR[c];
  let s = rect(168, 540, 352, 612, p.pants, 30);
  for (const side of ["esq", "dir"] as const) {
    const hip = HIP[side];
    const [knee, ank, sdir] = (LEG_POSES[pose] ?? LEG_POSES.parado)[side];
    const col = side === "dir" ? p.pants : p.pantsSh;
    s += line([[hip[0], hip[1]], knee], col, 72)
      + boxEll(knee[0] - 36, knee[1] - 36, knee[0] + 36, knee[1] + 36, col)
      + line([knee, ank], col, 58);
    const x0 = sdir < 0 ? ank[0] - 30 : ank[0] - 24;
    s += rect(x0, ank[1] - 8, x0 + 92, ank[1] + 34, p.shoe, 18)
      + rect(x0, ank[1] + 24, x0 + 92, ank[1] + 36, c === "rafa" ? "#d2cdc4" : "#101012");
  }
  return s;
}

/** Conteúdo SVG (sem a tag <svg>) de uma parte do rig. */
export function rigPartSvgInner(character: RigCharacter, part: string): string {
  if (part === "cabeca") return headBase(character);
  if (part === "torso") return torso(character);
  if (part === "bloco_caneta") return notepad();
  if (part.startsWith("olhos_")) return eyes(part.slice(6));
  if (part.startsWith("sobrancelha_")) return brows(character, part.slice(12));
  if (part.startsWith("boca_")) return mouth(part.slice(5));
  if (part.startsWith("braco_esq_")) return arm(character, "esq", part.slice(10));
  if (part.startsWith("braco_dir_")) return arm(character, "dir", part.slice(10));
  if (part.startsWith("pernas_")) return legs(character, part.slice(7));
  return "";
}

/** Asset completo: SVG 520×980 da parte (trocar asset = trocar este SVG). */
export function rigPartSvg(character: RigCharacter, part: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${RIG_W} ${RIG_H}" width="${RIG_W}" height="${RIG_H}">${rigPartSvgInner(character, part)}</svg>`;
}

export function rigPartDataUri(character: RigCharacter, part: string): string {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(rigPartSvg(character, part));
}

/** Todas as partes da biblioteca (manifesto, igual ao assets/manifest.json). */
export function rigPartNames(character: RigCharacter): string[] {
  const names = ["cabeca", "torso",
    ...RIG_EYES.map(e => "olhos_" + e),
    ...RIG_BROWS.map(b => "sobrancelha_" + b),
    ...RIG_MOUTHS.map(m => "boca_" + m)];
  for (const pose of RIG_ARM_POSES) names.push("braco_esq_" + pose, "braco_dir_" + pose);
  names.push(...RIG_LEG_POSES.map(l => "pernas_" + l));
  if (character === "sam") names.push("bloco_caneta");
  return names;
}
