/**
 * Guia de área segura do TikTok (pedido do Juliano, 21/12/2026, a partir
 * do print real do WHILE postado). Zonas em % do canvas 1080x1920 que a
 * interface do TikTok cobre: topo (Seguindo/Para você/busca), coluna de
 * ações à direita (avatar/curtir/comentários/salvar/compartilhar),
 * rodapé (legenda/progresso) e ícones à esquerda. O retângulo útil é o
 * que sobra para texto/ilustração. Só guia de preview — nunca exporta.
 */
export const TIKTOK_SAFE_AREA = {
  /** Retângulo útil: x 4–82%, y 15–78%. */
  useful: { left: 4, right: 82, top: 15, bottom: 78 },
  zones: [
    { id: "top", label: "Seguindo · Para você · busca", left: 0, right: 100, top: 0, bottom: 15 },
    { id: "actions", label: "avatar · curtir · comentários", left: 82, right: 100, top: 48, bottom: 100 },
    { id: "bottom", label: "legenda · progresso", left: 0, right: 82, top: 78, bottom: 100 },
    { id: "left", label: "ícones", left: 0, right: 4, top: 15, bottom: 78 },
  ],
} as const;

/** Centro (x/y em %) fora do retângulo útil = risco de ficar sob a UI. */
export function isOutsideTikTokSafeArea(x: number, y: number): boolean {
  const u = TIKTOK_SAFE_AREA.useful;
  return x < u.left || x > u.right || y < u.top || y > u.bottom;
}
