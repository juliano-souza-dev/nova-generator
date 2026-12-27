/**
 * Guia de área segura do TikTok (calibrado em 22/12/2026 pelo print real
 * do Juliano: tela do TikTok no celular dele, 945×2048, vídeo Suits do
 * @ihub_english aberto pela busca).
 *
 * Medidas no print (% da tela): barra de busca y 5,2–9,7; coluna de
 * ações x 84,3–100, y ~42–84 (avatar/curtir/comentários/salvar/
 * compartilhar, com o disco do perfil descendo até ~91); rodapé com
 * usuário/legenda y 83,4–91,5, progresso ~92 e campo de comentário
 * y 92,7–98,2. O vídeo 9:16 é exibido na largura toda da tela
 * (fit-width), então x da tela = x do canvas 1080×1920; em y ele ocupa
 * ~82% da altura da tela, deslocado pra cima — por isso as constantes
 * abaixo mantêm uma margem de segurança pro feed (abas no topo,
 * legenda + navegação no rodapé), em vez de copiar o y cru desta tela
 * de busca, onde o rodapé cobre menos do canvas.
 *
 * Antes (print do WHILE, 21/12): útil x 4–82%, y 15–78% — conservador
 * demais no topo e no rodapé, e a coluna de ações começava antes do
 * real. Agora: útil x 3–84%, y 10–83%.
 *
 * Só guia de preview — nunca exporta.
 */
export const TIKTOK_SAFE_AREA = {
  /** Retângulo útil: x 3–84%, y 10–83%. */
  useful: { left: 3, right: 84, top: 10, bottom: 83 },
  zones: [
    { id: "top", label: "busca · abas", left: 0, right: 100, top: 0, bottom: 10 },
    { id: "actions", label: "avatar · curtir · comentários · salvar · compartilhar", left: 84, right: 100, top: 42, bottom: 92 },
    { id: "bottom", label: "usuário · legenda · progresso · comentário", left: 0, right: 84, top: 83, bottom: 100 },
    { id: "left", label: "margem", left: 0, right: 3, top: 10, bottom: 83 },
  ],
} as const;

/** Centro (x/y em %) fora do retângulo útil = risco de ficar sob a UI. */
export function isOutsideTikTokSafeArea(x: number, y: number): boolean {
  const u = TIKTOK_SAFE_AREA.useful;
  return x < u.left || x > u.right || y < u.top || y > u.bottom;
}

/** Centro horizontal da área útil (3–84) — eixo padrão de todo texto/card. */
export const SAFE_CENTER_X = (TIKTOK_SAFE_AREA.useful.left + TIKTOK_SAFE_AREA.useful.right) / 2; // 43.5
/** Largura máxima útil em px do canvas 1080 (81% = 874,8; margem interna). */
export const SAFE_MAX_WIDTH_PX = 810;

/**
 * Trava uma caixa (centro % + tamanho px do canvas 1080×1920) dentro da
 * área útil inteira — não só o centro. Elemento maior que a área é
 * reduzido; centro é empurrado pra dentro. É o enforcement que faltava:
 * antes só havia aviso de centro fora e o export saía sob a UI do TikTok.
 */
export function clampBoxToSafeArea(x: number, y: number, widthPx: number, heightPx: number) {
  const u = TIKTOK_SAFE_AREA.useful;
  const width = Math.min(Math.max(8, widthPx), SAFE_MAX_WIDTH_PX);
  const maxHeightPx = (u.bottom - u.top) / 100 * 1920;
  const height = Math.min(Math.max(4, heightPx), maxHeightPx);
  const halfW = width / 1080 * 100 / 2;
  const halfH = height / 1920 * 100 / 2;
  return {
    x: Math.max(u.left + halfW, Math.min(u.right - halfW, x)),
    y: Math.max(u.top + halfH, Math.min(u.bottom - halfH, y)),
    width, height,
  };
}

/** Largura de texto dentro do card (810 - respiro lateral 32+32). */
export const SAFE_TEXT_WIDTH_PX = SAFE_MAX_WIDTH_PX - 64;

/** Estimativa de largura (mesmos fatores do export Rust captions.rs). */
export function estimateTextWidthPx(text: string, fontSize: number): number {
  let w = 0;
  for (const c of text.replace(/\*/g, "")) {
    const f = "ilI!.,:;'|".includes(c) ? 0.28
      : "ftr()[]".includes(c) ? 0.36
      : "mwMW@%".includes(c) ? 0.88
      : c === " " ? 0.30
      : c >= "A" && c <= "Z" ? 0.66
      : c >= "0" && c <= "9" ? 0.56 : 0.54;
    w += f * fontSize;
  }
  return w;
}

/** Linhas que o texto ocupa quebrando por palavra numa largura dada. */
export function wrappedLineCount(text: string, fontSize: number, widthPx: number): number {
  let lines = 0;
  for (const raw of text.split("\n")) {
    lines += 1; let cur = "";
    for (const word of raw.split(/\s+/).filter(Boolean)) {
      const cand = cur ? cur + " " + word : word;
      if (cur && estimateTextWidthPx(cand, fontSize) > widthPx) { lines += 1; cur = word; }
      else cur = cand;
      while (estimateTextWidthPx(cur, fontSize) > widthPx && cur.length > 1) {
        lines += 1; cur = cur.slice(Math.max(1, Math.floor(cur.length / 2)));
      }
    }
  }
  return Math.max(1, lines);
}

/**
 * Maturação visual: fonte que CABE na caixa segura. Antes a caixa era
 * travada (clampBox) mas o texto renderizava nowrap/pre por cima dela e
 * saía cortado nas bordas (prints 23/12). Agora quebra por palavra e,
 * se passar de maxLines/altura, a fonte encolhe até caber — nunca corta.
 */
export function fitFontSizeToSafeBox(
  text: string, fontSize: number,
  widthPx = SAFE_TEXT_WIDTH_PX, heightPx = 300, maxLines = 3,
): number {
  let size = Math.max(18, Math.min(180, fontSize));
  const width = Math.max(120, widthPx); // teto é do chamador (formato)
  while (size > 28) {
    const lines = wrappedLineCount(text, size, width);
    if (lines <= maxLines && lines * size * 1.18 <= Math.max(60, heightPx)) break;
    size -= 2;
  }
  return size;
}

/** Tokens visuais padrão iHub (hang out/shadowing): contraste sempre. */
export const IHUB_TOKENS = {
  navy: "#0b1425", panel: "#101b31", text: "#ffffff", muted: "#c7d2e4",
  orange: "#ff8a1e", amber: "#ffb020", lime: "#b8f34a", blue: "#2fb9f0",
  cardBg: "rgba(11,20,37,0.88)", captionBg: "rgba(0,0,0,0.82)",
} as const;

/** Luminância relativa WCAG de um #rrggbb. */
export function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex); if (!m) return 0;
  const v = parseInt(m[1], 16);
  const f = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(v >> 16 & 255) + 0.7152 * f(v >> 8 & 255) + 0.0722 * f(v & 255);
}
export function contrastRatio(a: string, b: string): number {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}
/** Garante texto legível: se contraste < 4.5, troca pra branco/navy. */
export function ensureContrast(text: string, bg: string): string {
  if (contrastRatio(text, bg) >= 4.5) return text;
  return contrastRatio("#ffffff", bg) >= contrastRatio(IHUB_TOKENS.navy, bg) ? "#ffffff" : IHUB_TOKENS.navy;
}
