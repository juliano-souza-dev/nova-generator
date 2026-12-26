/**
 * Testes Node do painel de estilos. Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/editor-panel.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/editor-panel-test.mjs && node /tmp/editor-panel-test.mjs
 */
import assert from "node:assert/strict";
import {
  createEditorPanelElements, EDITOR_PANEL_STYLES, editorPanelCaptionStyle,
  editorPanelEntranceMs, normalizeEditorPanelIdentity, withoutEditorPanelElements,
} from "./editor-panel";
import { createMotionElement, normalizeStoredMotionElements } from "./elements";
import { SAFE_CENTER_X } from "./safe-area";

let passed = 0;
function check(name: string, fn: () => void) { fn(); passed += 1; console.log(`ok - ${name}`); }

check("5 estilos do fluxo", () => {
  assert.deepEqual(EDITOR_PANEL_STYLES.map(s => s.id), [
    "reels-premium", "motion-2d", "tela-dividida", "legenda-elementos", "referencia",
  ]);
});

check("identidade normaliza @, cores e velocidade", () => {
  const id = normalizeEditorPanelIdentity({
    handle: "ihub_english", primary: "red", accent: "#FF8A1E", speed: "turbo" as never, karaoke: false,
  });
  assert.equal(id.handle, "@ihub_english");
  assert.equal(id.primary, "#ffffff");
  assert.equal(id.accent, "#ff8a1e");
  assert.equal(id.speed, "normal");
  assert.equal(id.karaoke, false);
  assert.ok(editorPanelEntranceMs("rapida") < editorPanelEntranceMs("calma"));
});

check("todo estilo: pacote marcado, safe area, @/CTA/progresso, timing válido", () => {
  for (const style of EDITOR_PANEL_STYLES) {
    const items = createEditorPanelElements(style.id, 60000, {
      handle: "@ihub_english", cta: "Segue pra mais", reference: "cards grandes, corte seco",
    });
    assert.ok(items.length >= 5, style.id);
    assert.ok(items.every(i => i.editorPanelStyleId === style.id));
    assert.ok(items.some(i => i.text === "@ihub_english"));
    assert.ok(items.some(i => i.text === "Segue pra mais"));
    assert.ok(items.some(i => i.kind === "progress-bar"));
    for (const item of items) {
      if (item.kind !== "background" && item.kind !== "progress-bar") {
        assert.equal(item.x, SAFE_CENTER_X);
        assert.ok(item.width <= 810);
        assert.ok(item.y >= 10 && item.y <= 83, `${style.id} y=${item.y}`);
      }
      assert.ok(item.startMs >= 0 && item.endMs > item.startMs && item.endMs <= 60000);
    }
    const bg = items.findIndex(i => i.kind === "background");
    if (bg >= 0) assert.equal(bg, 0);
  }
});

check("referência entra no pacote; karaokê liga/desliga legenda", () => {
  const items = createEditorPanelElements("referencia", 30000, { reference: "letra gigante amarela" });
  assert.ok(items.some(i => i.text.includes("letra gigante amarela")));
  const on = editorPanelCaptionStyle(normalizeEditorPanelIdentity({ karaoke: true, accent: "#b8f34a" }));
  const off = editorPanelCaptionStyle(normalizeEditorPanelIdentity({ karaoke: false }));
  assert.equal(on.captionMode, "karaoke");
  assert.equal(on.accent, "#b8f34a");
  assert.equal(off.captionMode, "bilingual");
});

check("reaplicar remove só o pacote; marca sobrevive ao reload", () => {
  const manual = createMotionElement("title", 0, 30000);
  const pack = createEditorPanelElements("motion-2d", 30000);
  assert.deepEqual(withoutEditorPanelElements([manual, ...pack]), [manual]);
  const restored = normalizeStoredMotionElements(JSON.parse(JSON.stringify(pack)));
  assert.equal(restored.length, pack.length);
  assert.ok(restored.every(i => i.editorPanelStyleId === "motion-2d"));
});

console.log(`\n${passed} testes passaram`);
