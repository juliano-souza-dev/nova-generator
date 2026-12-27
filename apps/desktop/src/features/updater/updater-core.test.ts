/**
 * Testes Node das regras do updater. Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/updater/updater-core.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/updater-core-test.mjs && node /tmp/updater-core-test.mjs
 */
import assert from "node:assert/strict";
import {
  CHECK_TIMEOUT_MS,
  FOCUS_RECHECK_MIN_MS,
  RECHECK_INTERVAL_MS,
  shouldRunCheck,
  summarizeUpdaterError,
  updaterLogLine,
} from "./updater-core";

// Intervalos: rechecagem periódica entre 15 e 30 min, foco com respiro.
assert.ok(RECHECK_INTERVAL_MS >= 15 * 60_000 && RECHECK_INTERVAL_MS <= 30 * 60_000);
assert.ok(FOCUS_RECHECK_MIN_MS > 0 && FOCUS_RECHECK_MIN_MS < RECHECK_INTERVAL_MS);
assert.equal(CHECK_TIMEOUT_MS, 30_000);

// Manual sempre roda (se não estiver ocupado); automática respeita o respiro.
assert.equal(shouldRunCheck({ manual: true, busy: false, lastCheckAt: 1000, now: 1001 }), true);
assert.equal(shouldRunCheck({ manual: true, busy: true, lastCheckAt: 0, now: 999_999 }), false);
assert.equal(shouldRunCheck({ manual: false, busy: true, lastCheckAt: 0, now: 999_999 }), false);
assert.equal(
  shouldRunCheck({ manual: false, busy: false, lastCheckAt: 0, now: FOCUS_RECHECK_MIN_MS - 1 }),
  false,
);
assert.equal(
  shouldRunCheck({ manual: false, busy: false, lastCheckAt: 0, now: FOCUS_RECHECK_MIN_MS }),
  true,
);

// Erro resumido: legível, sem quebra de linha, com teto de tamanho.
assert.equal(summarizeUpdaterError(new Error("network  error\n timeout")), "network error timeout");
assert.equal(summarizeUpdaterError("falha"), "falha");
assert.equal(summarizeUpdaterError(""), "erro desconhecido");
assert.ok(summarizeUpdaterError(new Error("x".repeat(500))).length <= 220);

// Linha de log com timestamp e detalhe normalizado.
const line = updaterLogLine("check-failed", "erro:  timeout", new Date("2026-12-27T20:00:00Z"));
assert.equal(line, "2026-12-27T20:00:00.000Z [updater] check-failed erro: timeout");
assert.equal(
  updaterLogLine("check-started", "", new Date("2026-12-27T20:00:00Z")),
  "2026-12-27T20:00:00.000Z [updater] check-started",
);

console.log("updater-core: ok");
