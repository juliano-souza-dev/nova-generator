/**
 * Testes Node do scheduler multitarefas. Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/tasks/multitask.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/multitask-test.mjs && node /tmp/multitask-test.mjs
 */
import assert from "node:assert/strict";
import {
  MAX_CREATIONS,
  MAX_HEAVY_TASKS,
  MultitaskCancelledError,
  classifyTaskLane,
  createMultitaskScheduler,
  isHeavyTaskKind,
  isMultitaskCancelledError,
  multitask,
  scheduleTrackedTask,
} from "./multitask";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// --- Classificação de lanes -------------------------------------------------
assert.equal(MAX_CREATIONS, 5);
assert.equal(MAX_HEAVY_TASKS, 1);
for (const kind of ["export", "transcription", "hyperframes", "alignment", "word-by-word", "word_by_word", "EXPORT"]) {
  assert.equal(isHeavyTaskKind(kind), true, kind);
  assert.equal(classifyTaskLane(kind), "heavy", kind);
}
for (const kind of ["download", "import", "trim", "translation", "voice", "local-ai", "materials", "installation", "dependencies"]) {
  assert.equal(isHeavyTaskKind(kind), false, kind);
  assert.equal(classifyTaskLane(kind), "light", kind);
}
// Alinhamento disfarçado de outro kind é capturado pelo título.
assert.equal(classifyTaskLane("transcription", "Alinhar palavras com WhisperX"), "heavy");
assert.equal(classifyTaskLane("trim", "Alinhamento word-by-word"), "heavy");
assert.equal(classifyTaskLane("export", "Salvar transcrição e tradução"), "heavy");

// --- 5 criações simultâneas; 6ª e 7ª esperam em FIFO -----------------------
{
  const scheduler = createMultitaskScheduler();
  const gates = Array.from({ length: 7 }, () => deferred());
  const started: number[] = [];
  const queued: number[] = [];
  const handles = gates.map((gate, i) =>
    scheduler.submitCreation(
      { title: `Criação ${i + 1}`, onQueued: () => queued.push(i + 1) },
      async () => {
        started.push(i + 1);
        await gate.promise;
        return i + 1;
      },
    ),
  );
  assert.deepEqual(started, [1, 2, 3, 4, 5], "só 5 criações começam");
  assert.deepEqual(queued, [6, 7]);
  let snap = scheduler.getSnapshot();
  assert.equal(snap.creations.capacity, 5);
  assert.equal(snap.creations.activeCount, 5);
  assert.equal(snap.creations.waitingCount, 2);
  assert.deepEqual(snap.creations.waiting.map((e) => e.queuePosition), [1, 2]);
  assert.equal(snap.isIdle, false);

  gates[2].resolve(); // libera 1 slot -> entra a 6ª (FIFO), não a 7ª
  assert.equal(await handles[2].promise, 3);
  assert.deepEqual(started, [1, 2, 3, 4, 5, 6]);
  snap = scheduler.getSnapshot();
  assert.equal(snap.creations.activeCount, 5);
  assert.deepEqual(snap.creations.waiting.map((e) => e.title), ["Criação 7"]);

  for (const gate of gates) gate.resolve();
  assert.deepEqual(await Promise.all(handles.map((h) => h.promise)), [1, 2, 3, 4, 5, 6, 7]);
  await scheduler.whenIdle();
  snap = scheduler.getSnapshot();
  assert.equal(snap.isIdle, true);
  assert.equal(snap.counts.completed, 7);
}

// --- Pesadas seriais (fila global entre kinds), leves em paralelo -----------
{
  const scheduler = createMultitaskScheduler();
  const order: string[] = [];
  let heavyRunning = 0;
  let heavyMax = 0;
  const heavy = (kind: string, title: string) =>
    scheduler.submit({ kind, title }, async () => {
      heavyRunning += 1;
      heavyMax = Math.max(heavyMax, heavyRunning);
      order.push(`start:${title}`);
      await tick();
      order.push(`end:${title}`);
      heavyRunning -= 1;
      return title;
    });
  const exp = heavy("export", "exportar");
  const tra = heavy("transcription", "transcrever");
  const ali = heavy("alignment", "alinhar");
  const hyp = heavy("hyperframes", "hyperframes");
  assert.deepEqual(order, ["start:exportar"], "só 1 pesada por vez");
  const snap = scheduler.getSnapshot();
  assert.equal(snap.heavy.active?.title, "exportar");
  assert.deepEqual(
    snap.heavy.queue.map((e) => [e.title, e.queuePosition]),
    [["transcrever", 1], ["alinhar", 2], ["hyperframes", 3]],
  );

  // Leves furam a fila das pesadas e rodam em paralelo entre si.
  const lightOrder: string[] = [];
  const lights = ["download", "translation", "voice"].map((kind) =>
    scheduler.runTask({ kind, title: kind }, async () => {
      lightOrder.push(`start:${kind}`);
      await tick();
      lightOrder.push(`end:${kind}`);
      return kind;
    }),
  );
  assert.deepEqual(lightOrder, ["start:download", "start:translation", "start:voice"]);

  assert.deepEqual(await Promise.all([exp.promise, tra.promise, ali.promise, hyp.promise]),
    ["exportar", "transcrever", "alinhar", "hyperframes"]);
  await Promise.all(lights);
  assert.equal(heavyMax, 1, "nunca duas pesadas juntas");
  assert.deepEqual(order, [
    "start:exportar", "end:exportar",
    "start:transcrever", "end:transcrever",
    "start:alinhar", "end:alinhar",
    "start:hyperframes", "end:hyperframes",
  ]);
}

// --- Override de lane --------------------------------------------------------
{
  const scheduler = createMultitaskScheduler();
  const gate = deferred();
  const blocking = scheduler.runTask({ kind: "export", title: "export longo" }, () => gate.promise);
  // kind pesado, mas uso leve (ex.: salvar JSON): não espera a fila.
  let ran = false;
  const light = scheduler.runTask(
    { kind: "export", title: "Salvar JSON", lane: "light" },
    async () => { ran = true; return "ok"; },
  );
  assert.equal(ran, true);
  assert.equal(await light, "ok");
  // kind leve forçado a pesado espera.
  let forcedRan = false;
  const forced = scheduler.runTask(
    { kind: "download", title: "download pesado", lane: "heavy" },
    async () => { forcedRan = true; },
  );
  assert.equal(forcedRan, false);
  gate.resolve();
  await blocking;
  await forced;
  assert.equal(forcedRan, true);
}

// --- Cancelamento de enfileiradas (heavy e criação) --------------------------
{
  const scheduler = createMultitaskScheduler();
  const gate = deferred();
  const running = scheduler.submit({ kind: "export", title: "rodando" }, () => gate.promise);
  let queuedRan = false;
  const queued = scheduler.submit({ kind: "transcription", title: "na fila" }, async () => {
    queuedRan = true;
  });
  const next = scheduler.submit({ kind: "hyperframes", title: "próxima" }, async () => "next");

  assert.equal(scheduler.cancel(running.id), false, "em execução não cancela");
  assert.equal(scheduler.cancel("id-inexistente"), false);
  assert.equal(queued.cancel(), true);
  assert.equal(queued.cancel(), false, "segundo cancel é no-op");
  await assert.rejects(queued.promise, (error: unknown) => {
    assert.ok(error instanceof MultitaskCancelledError);
    assert.ok(isMultitaskCancelledError(error));
    return true;
  });
  assert.equal(queuedRan, false, "função cancelada nunca roda");
  const snap = scheduler.getSnapshot();
  assert.deepEqual(snap.heavy.queue.map((e) => e.title), ["próxima"]);
  assert.equal(snap.counts.cancelled, 1);
  assert.equal(snap.tasks.find((e) => e.id === queued.id)?.status, "cancelled");

  gate.resolve();
  await running.promise;
  assert.equal(await next.promise, "next", "fila avança após cancelamento");

  // Criação aguardando slot também cancela sem executar.
  const small = createMultitaskScheduler({ maxCreations: 1 });
  const gate2 = deferred();
  const first = small.submitCreation({ title: "primeira" }, () => gate2.promise);
  let secondRan = false;
  const second = small.submitCreation({ title: "segunda" }, async () => { secondRan = true; });
  assert.equal(small.cancel(second.id), true);
  await assert.rejects(second.promise, MultitaskCancelledError);
  gate2.resolve();
  await first.promise;
  await small.whenIdle();
  assert.equal(secondRan, false);
}

// --- AbortSignal externo ------------------------------------------------------
{
  const scheduler = createMultitaskScheduler();
  const gate = deferred();
  const running = scheduler.runTask({ kind: "export", title: "rodando" }, () => gate.promise);
  const controller = new AbortController();
  let ran = false;
  const queued = scheduler.runTask(
    { kind: "transcription", title: "abortável", signal: controller.signal },
    async () => { ran = true; },
  );
  controller.abort();
  await assert.rejects(queued, MultitaskCancelledError);
  assert.equal(ran, false);

  // Sinal já abortado na submissão: nem enfileira.
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(
    scheduler.runTask({ kind: "download", title: "pré-abortada", signal: pre.signal }, async () => "x"),
    MultitaskCancelledError,
  );
  gate.resolve();
  await running;
  await scheduler.whenIdle();
}

// --- Erro propaga, libera a lane e aparece no snapshot -----------------------
{
  const scheduler = createMultitaskScheduler();
  const boom = new Error("ffmpeg explodiu");
  const failing = scheduler.runTask({ kind: "export", title: "falha" }, async () => { throw boom; });
  const after = scheduler.runTask({ kind: "transcription", title: "depois" }, async () => "ok");
  await assert.rejects(failing, (error: unknown) => error === boom);
  assert.equal(await after, "ok", "erro libera a lane heavy");
  const snap = scheduler.getSnapshot();
  const failed = snap.tasks.find((e) => e.title === "falha");
  assert.equal(failed?.status, "failed");
  assert.equal(failed?.error, "ffmpeg explodiu");
  assert.equal(snap.counts.failed, 1);
  assert.equal(snap.isIdle, true);
}

// --- Snapshot cacheado + subscribe -------------------------------------------
{
  const scheduler = createMultitaskScheduler();
  const seen: string[] = [];
  const unsubscribe = scheduler.subscribe((snap) => {
    seen.push(`${snap.counts.queued}/${snap.counts.running}`);
  });
  const before = scheduler.getSnapshot();
  assert.equal(scheduler.getSnapshot(), before, "sem mudança, mesma referência");
  assert.deepEqual(seen, [], "subscribe não chama de imediato");

  const gate = deferred();
  const a = scheduler.runTask({ kind: "export", title: "a" }, () => gate.promise);
  const b = scheduler.runTask({ kind: "export", title: "b" }, async () => "b");
  assert.notEqual(scheduler.getSnapshot(), before);
  assert.ok(seen.length >= 2, "transições notificam");
  // Snapshot é imutável para a UI não corromper o cache.
  assert.ok(Object.isFrozen(scheduler.getSnapshot()));
  assert.ok(Object.isFrozen(scheduler.getSnapshot().tasks));

  unsubscribe();
  const seenCount = seen.length;
  gate.resolve();
  await a;
  assert.equal(await b, "b");
  assert.equal(seen.length, seenCount, "unsubscribe para de notificar");

  scheduler.clearFinished();
  assert.equal(scheduler.getSnapshot().tasks.length, 0);
}

// --- Cenário integrado: 6 criações, cada uma com passo pesado + leve ---------
{
  const scheduler = createMultitaskScheduler();
  let creationsRunning = 0;
  let creationsMax = 0;
  let heavyRunning = 0;
  let heavyMax = 0;
  const productions = Array.from({ length: 6 }, (_, i) =>
    scheduler.runCreation({ title: `Produção ${i + 1}` }, async () => {
      creationsRunning += 1;
      creationsMax = Math.max(creationsMax, creationsRunning);
      try {
        await scheduler.runTask({ kind: "download", title: `baixar ${i + 1}` }, tick);
        await scheduler.runTask({ kind: "transcription", title: `transcrever ${i + 1}` }, async () => {
          heavyRunning += 1;
          heavyMax = Math.max(heavyMax, heavyRunning);
          await tick();
          heavyRunning -= 1;
        });
        return i + 1;
      } finally {
        creationsRunning -= 1;
      }
    }),
  );
  assert.deepEqual(await Promise.all(productions), [1, 2, 3, 4, 5, 6]);
  assert.equal(creationsMax, 5, "no máximo 5 criações juntas");
  assert.equal(heavyMax, 1, "passos pesados seriais entre criações");
  await scheduler.whenIdle();
}

// --- Singleton + scheduleTrackedTask (forma do runTrackedTask) ---------------
{
  const events: string[] = [];
  const gate = deferred();
  const first = scheduleTrackedTask("export", "Exportação de vídeo", () => gate.promise, {
    onStart: () => events.push("start:export"),
    onQueued: () => events.push("queued:export"),
  });
  const second = scheduleTrackedTask("transcription", "Transcrever vídeo", async () => "texto", {
    onQueued: (info) => events.push(`queued:transcription:${info.queuePosition}`),
    onStart: () => events.push("start:transcription"),
  });
  assert.deepEqual(events, ["start:export", "queued:transcription:1"]);
  gate.resolve();
  await first;
  assert.equal(await second, "texto");
  assert.deepEqual(events, ["start:export", "queued:transcription:1", "start:transcription"]);
  await multitask.whenIdle();
  multitask.clearFinished();
}

console.log("multitask: ok");
