/**
 * Pausar/alternar produções (Juliano, 23/12/2026): pausar preserva o
 * estado e libera a fila; retomar com outra ativa alterna sem
 * simultaneidade. Rodar da raiz:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ai-edit/production.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/production-test.mjs && node /tmp/production-test.mjs
 */
import assert from "node:assert/strict";
import {
  activeProductions, isProductionActive, loadParkedProductions, loadProduction,
  loadProductions, MAX_ACTIVE_PRODUCTIONS, newProduction,
  parkProduction, parseProductionFields, pauseProduction, resumeParkedProduction,
  saveProduction, updateProduction,
} from "./production";

const store = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};
(globalThis as Record<string, unknown>).window = new EventTarget();

const fields = (name: string) => {
  const parsed = parseProductionFields({ url: "https://youtu.be/x", name });
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed;
};

// Linkin esperando agente em didactics -> pausa preserva tudo, libera fila
const linkin = { ...newProduction(fields("Linkin")), id: "prod-linkin",
  projectId: "p1", projectName: "Linkin", stage: "didactics" as const,
  status: "waiting_agent" as const, agentRequestId: "req-1", cuesCount: 16 };
saveProduction(linkin);
const paused = pauseProduction();
assert.equal(paused?.status, "suspended");
assert.equal(paused?.suspendedFrom, "waiting_agent");
assert.equal(paused?.agentRequestId, "req-1");
assert.equal(paused?.cuesCount, 16);
assert.equal(isProductionActive(loadProduction()), false); // fila liberada
// passo em voo não ressuscita pausada
assert.equal(updateProduction({ status: "running" })?.status, "suspended");

// Outra produção começa (beginProduction guarda a pausada) e roda
parkProduction(loadProduction()!);
const friends = { ...newProduction(fields("Friends")), id: "prod-friends",
  projectName: "Friends", status: "running" as const };
saveProduction(friends);
assert.equal(loadParkedProductions().length, 1);

// Multitarefas: retomar Linkin com Friends ativa NÃO pausa ninguém (<5)
const resumed = resumeParkedProduction("Linkin");
assert.equal(resumed?.id, "prod-linkin");
assert.equal(resumed?.status, "waiting_agent");
assert.equal(activeProductions().length, 2);
assert.equal(loadParkedProductions().length, 0);
assert.equal(loadProductions().filter(p=>p.status==="running").length, 1);
// 5 simultâneas: enche as vagas e confirma o teto
for (let i=3;i<=MAX_ACTIVE_PRODUCTIONS;i++)
  saveProduction({...newProduction(fields("P"+i)),id:"prod-p"+i,status:"running"});
assert.equal(activeProductions().length, MAX_ACTIVE_PRODUCTIONS);
assert.equal(resumeParkedProduction("sumiu"), null);

// Pausar sem ativa = null; retomar pausada do slot restaura status
saveProduction({ ...friends, status: "completed" });
assert.equal(pauseProduction("prod-friends"), null); // concluída não pausa
assert.equal(pauseProduction("prod-p3")?.status, "suspended"); // pausa só ela
assert.equal(activeProductions().length, MAX_ACTIVE_PRODUCTIONS - 2);

console.log("production pause/resume: todos os testes passaram");
