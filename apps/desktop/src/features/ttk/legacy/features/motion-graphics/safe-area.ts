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
