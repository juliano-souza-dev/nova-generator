/**
 * Scheduler multitarefas do Nova — núcleo puro, sem React nem Tauri.
 *
 * Três lanes independentes:
 * - "creation": até {@link MAX_CREATIONS} criações simultâneas (slot ocupado
 *   durante toda a criação/produção); a 6ª espera em fila FIFO.
 * - "heavy": tarefas pesadas (export, transcription, word-by-word/alignment,
 *   hyperframes) rodam 1 por vez, em fila FIFO global — um export espera uma
 *   transcrição em andamento e vice-versa.
 * - "light": tarefas leves rodam em paralelo, sem fila, mesmo com a lane
 *   heavy ocupada ou todos os slots de criação cheios.
 *
 * Integração prevista:
 * - `runTrackedTask` (TaskCenter.tsx) delega a execução para
 *   {@link scheduleTrackedTask}, usando `onQueued`/`onStart` para publicar
 *   "na fila"/"iniciada" e {@link multitask}.subscribe/getSnapshot para a UI
 *   mostrar filas e cancelar enfileiradas via `multitask.cancel(id)`.
 * - A produção em segundo plano envolve o pipeline inteiro em
 *   `multitask.runCreation({ title }, async () => { ...passos via
 *   runTrackedTask... })`, segurando 1 dos 5 slots até terminar. Os passos
 *   pesados dentro dela continuam disputando a lane heavy global.
 *
 * Regras de cancelamento: só tarefas ENFILEIRADAS (heavy aguardando ou
 * criação aguardando slot) podem ser canceladas — a função nunca é chamada e
 * a promise rejeita com {@link MultitaskCancelledError}. Tarefa em execução
 * não é interrompida pelo scheduler (`cancel` retorna `false`); quem chama
 * pode passar um `AbortSignal` em `options.signal`, repassado em
 * `ctx.signal` para cancelamento cooperativo — o slot só é liberado quando a
 * função realmente termina, nunca antes (senão duas pesadas rodariam juntas).
 *
 * Atenção a aninhamento: uma tarefa heavy que submete outra heavy e aguarda o
 * resultado trava (a interna fica na fila atrás da externa). Idem criação
 * dentro de criação aguardando slot com todos os slots ocupados pelos pais.
 * Submeta os passos pesados a partir da criação, não de dentro de outra
 * pesada.
 */

/** Máximo de criações simultâneas; a próxima espera em fila. */
export const MAX_CREATIONS = 5;
/** Máximo de tarefas pesadas simultâneas (fila serial). */
export const MAX_HEAVY_TASKS = 1;

/** Kinds pesados por padrão (comparação sem caixa, `_`/`-`/espaço equivalentes). */
export const HEAVY_TASK_KINDS: ReadonlySet<string> = new Set([
  "export",
  "transcription",
  "transcribe",
  "hyperframes",
  "hyperframe",
  "alignment",
  "align",
  "word-by-word",
  "whisperx",
]);

export type MultitaskLane = "creation" | "heavy" | "light";
export type MultitaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/** Erro de rejeição de tarefa cancelada ainda na fila. */
export class MultitaskCancelledError extends Error {
  readonly code = "TASK_CANCELLED";
  constructor(message = "Tarefa cancelada antes de iniciar.") {
    super(message);
    this.name = "MultitaskCancelledError";
  }
}

export function isMultitaskCancelledError(
  error: unknown,
): error is MultitaskCancelledError {
  return (
    error instanceof MultitaskCancelledError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "TASK_CANCELLED")
  );
}

function normalizeKind(kind: string): string {
  return kind.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

/**
 * Classifica um kind (o `TaskKind` atual do TaskCenter ou qualquer string)
 * como pesado ou leve. O título também é considerado para capturar o
 * alinhamento word-by-word, que hoje entra como kind "transcription" com
 * títulos como "Alinhar palavras com WhisperX".
 */
export function isHeavyTaskKind(kind: string, title?: string): boolean {
  if (HEAVY_TASK_KINDS.has(normalizeKind(kind))) return true;
  if (title && /\b(alinh\w*|word[-\s]?by[-\s]?word|whisperx)\b/i.test(title)) {
    return true;
  }
  return false;
}

export function classifyTaskLane(
  kind: string,
  title?: string,
): "heavy" | "light" {
  return isHeavyTaskKind(kind, title) ? "heavy" : "light";
}

/** Contexto entregue à função da tarefa/criação. */
export interface MultitaskContext {
  /** Id no scheduler (o mesmo do snapshot; use para `cancel(id)`). */
  readonly id: string;
  readonly lane: MultitaskLane;
  /**
   * Sinal cooperativo: é o `options.signal` de quem submeteu, quando dado.
   * Abortar enquanto enfileirada cancela sem executar; abortar em execução só
   * tem efeito se a função observar o sinal.
   */
  readonly signal: AbortSignal;
}

export interface MultitaskSubmitOptions {
  /** Kind da tarefa (ex.: "export", "download"); define a lane por padrão. */
  kind: string;
  title: string;
  /** Força a lane, ignorando a classificação pelo kind/título. */
  lane?: "heavy" | "light";
  /** Abortar enquanto enfileirada cancela; em execução, vai para `ctx.signal`. */
  signal?: AbortSignal;
  /** Chamado só se a tarefa de fato entrar na fila (heavy ocupada). */
  onQueued?: (info: MultitaskEntrySnapshot) => void;
  /** Chamado imediatamente antes de a função começar a executar. */
  onStart?: (info: MultitaskEntrySnapshot) => void;
}

export interface MultitaskCreationOptions {
  title: string;
  /** Kind exibido no snapshot; padrão "creation". Não afeta a lane. */
  kind?: string;
  signal?: AbortSignal;
  /** Chamado só se todos os slots estiverem ocupados e a criação esperar. */
  onQueued?: (info: MultitaskEntrySnapshot) => void;
  onStart?: (info: MultitaskEntrySnapshot) => void;
}

/** Handle de uma submissão: promise do resultado + cancelamento da fila. */
export interface MultitaskHandle<T> {
  readonly id: string;
  readonly lane: MultitaskLane;
  readonly promise: Promise<T>;
  /**
   * Cancela se ainda estiver enfileirada (função nunca roda, promise rejeita
   * com {@link MultitaskCancelledError}). Retorna `false` se já estiver em
   * execução ou tiver terminado.
   */
  cancel: () => boolean;
}

/** Visão imutável de uma tarefa/criação para a UI. */
export interface MultitaskEntrySnapshot {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly lane: MultitaskLane;
  readonly status: MultitaskStatus;
  /** Posição 1-based na fila da lane; `null` fora da fila. */
  readonly queuePosition: number | null;
  readonly enqueuedAt: number;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  /** Mensagem do erro quando `status === "failed"`; senão `null`. */
  readonly error: string | null;
}

export interface MultitaskSnapshot {
  readonly creations: {
    readonly capacity: number;
    readonly activeCount: number;
    readonly waitingCount: number;
    readonly active: readonly MultitaskEntrySnapshot[];
    /** Fila FIFO de criações aguardando slot (primeira é a próxima). */
    readonly waiting: readonly MultitaskEntrySnapshot[];
  };
  readonly heavy: {
    readonly capacity: number;
    readonly active: MultitaskEntrySnapshot | null;
    /** Fila FIFO de pesadas aguardando (primeira é a próxima). */
    readonly queue: readonly MultitaskEntrySnapshot[];
  };
  readonly light: {
    readonly activeCount: number;
    readonly active: readonly MultitaskEntrySnapshot[];
  };
  /** Enfileiradas + em execução + histórico recente, mais recentes primeiro. */
  readonly tasks: readonly MultitaskEntrySnapshot[];
  readonly counts: {
    readonly queued: number;
    readonly running: number;
    /** Contagens apenas dentro do histórico retido. */
    readonly completed: number;
    readonly failed: number;
    readonly cancelled: number;
  };
  readonly isIdle: boolean;
}

export interface MultitaskSchedulerOptions {
  /** Slots de criação simultâneos. Padrão {@link MAX_CREATIONS} (5). */
  maxCreations?: number;
  /** Pesadas simultâneas. Padrão {@link MAX_HEAVY_TASKS} (1, serial). */
  maxHeavy?: number;
  /** Tarefas terminadas retidas no snapshot para a UI. Padrão 30. */
  historyLimit?: number;
  /** Relógio injetável (testes). Padrão `Date.now`. */
  now?: () => number;
  /** Gerador de ids injetável (testes). Padrão contador por instância. */
  idFactory?: () => string;
}

export interface MultitaskScheduler {
  /**
   * Submete uma tarefa: leve roda já em paralelo; pesada entra na fila serial
   * se outra pesada estiver em execução.
   */
  submit<T>(
    options: MultitaskSubmitOptions,
    run: (ctx: MultitaskContext) => Promise<T> | T,
  ): MultitaskHandle<T>;
  /** Atalho para `submit(options, run).promise`. */
  runTask<T>(
    options: MultitaskSubmitOptions,
    run: (ctx: MultitaskContext) => Promise<T> | T,
  ): Promise<T>;
  /**
   * Submete uma criação ocupando 1 slot até `run` terminar; sem slot livre,
   * espera em fila FIFO (cancelável enquanto espera).
   */
  submitCreation<T>(
    options: MultitaskCreationOptions,
    run: (ctx: MultitaskContext) => Promise<T> | T,
  ): MultitaskHandle<T>;
  /** Atalho para `submitCreation(options, run).promise`. */
  runCreation<T>(
    options: MultitaskCreationOptions,
    run: (ctx: MultitaskContext) => Promise<T> | T,
  ): Promise<T>;
  /**
   * Cancela uma tarefa/criação enfileirada pelo id do snapshot.
   * `false` para id desconhecido, em execução ou já terminado.
   */
  cancel(id: string): boolean;
  /**
   * Snapshot atual, cacheado: a mesma referência é retornada enquanto nada
   * mudar — seguro para `useSyncExternalStore(subscribe, getSnapshot)`.
   */
  getSnapshot(): MultitaskSnapshot;
  /**
   * Assina mudanças de snapshot (síncrono a cada transição). Não chama o
   * listener de imediato; leia `getSnapshot()` para o estado atual.
   * Retorna a função para cancelar a assinatura.
   */
  subscribe(listener: (snapshot: MultitaskSnapshot) => void): () => void;
  /** Remove do snapshot as tarefas já terminadas (não afeta filas/ativas). */
  clearFinished(): void;
  /** Resolve quando não houver nada enfileirado nem em execução. */
  whenIdle(): Promise<void>;
}

interface Entry {
  seq: number;
  id: string;
  kind: string;
  title: string;
  lane: MultitaskLane;
  status: MultitaskStatus;
  enqueuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  run: (ctx: MultitaskContext) => Promise<unknown> | unknown;
  resolve: (value: never) => void;
  reject: (error: unknown) => void;
  signal: AbortSignal;
  detachSignal: (() => void) | null;
  onStart?: (info: MultitaskEntrySnapshot) => void;
}

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} deve ser um inteiro >= 1 (recebido: ${value}).`);
  }
  return value;
}

export function createMultitaskScheduler(
  options: MultitaskSchedulerOptions = {},
): MultitaskScheduler {
  const maxCreations = positiveInt(options.maxCreations, MAX_CREATIONS, "maxCreations");
  const maxHeavy = positiveInt(options.maxHeavy, MAX_HEAVY_TASKS, "maxHeavy");
  const historyLimit = positiveInt(options.historyLimit, 30, "historyLimit");
  const now = options.now ?? Date.now;
  let sequence = 0;
  const nextId = options.idFactory ?? (() => `mt-${++sequence}`);

  const entries = new Map<string, Entry>();
  const creationQueue: Entry[] = [];
  const heavyQueue: Entry[] = [];
  const listeners = new Set<(snapshot: MultitaskSnapshot) => void>();
  const idleWaiters: Array<() => void> = [];
  let runningCreations = 0;
  let runningHeavy = 0;
  let cachedSnapshot: MultitaskSnapshot | null = null;
  let entrySeq = 0;
  let publishDepth = 0;
  let publishPending = false;

  const queueOf = (lane: MultitaskLane): Entry[] | null =>
    lane === "creation" ? creationQueue : lane === "heavy" ? heavyQueue : null;

  function entrySnapshot(entry: Entry): MultitaskEntrySnapshot {
    const queue = queueOf(entry.lane);
    const index =
      entry.status === "queued" && queue ? queue.indexOf(entry) : -1;
    return Object.freeze({
      id: entry.id,
      kind: entry.kind,
      title: entry.title,
      lane: entry.lane,
      status: entry.status,
      queuePosition: index >= 0 ? index + 1 : null,
      enqueuedAt: entry.enqueuedAt,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      error: entry.error,
    });
  }

  function buildSnapshot(): MultitaskSnapshot {
    const all = [...entries.values()];
    const byStart = (a: Entry, b: Entry) =>
      (a.startedAt ?? a.enqueuedAt) - (b.startedAt ?? b.enqueuedAt);
    const creationsActive = all
      .filter((e) => e.lane === "creation" && e.status === "running")
      .sort(byStart)
      .map(entrySnapshot);
    const lightActive = all
      .filter((e) => e.lane === "light" && e.status === "running")
      .sort(byStart)
      .map(entrySnapshot);
    const heavyActive =
      all
        .filter((e) => e.lane === "heavy" && e.status === "running")
        .sort(byStart)
        .map(entrySnapshot)[0] ?? null;
    const tasks = all
      .slice()
      .sort((a, b) => b.enqueuedAt - a.enqueuedAt || b.seq - a.seq)
      .map(entrySnapshot);
    const count = (status: MultitaskStatus) =>
      all.filter((e) => e.status === status).length;
    const queued = count("queued");
    const running = count("running");
    return Object.freeze({
      creations: Object.freeze({
        capacity: maxCreations,
        activeCount: creationsActive.length,
        waitingCount: creationQueue.length,
        active: Object.freeze(creationsActive),
        waiting: Object.freeze(creationQueue.map(entrySnapshot)),
      }),
      heavy: Object.freeze({
        capacity: maxHeavy,
        active: heavyActive,
        queue: Object.freeze(heavyQueue.map(entrySnapshot)),
      }),
      light: Object.freeze({
        activeCount: lightActive.length,
        active: Object.freeze(lightActive),
      }),
      tasks: Object.freeze(tasks),
      counts: Object.freeze({
        queued,
        running,
        completed: count("completed"),
        failed: count("failed"),
        cancelled: count("cancelled"),
      }),
      isIdle: queued === 0 && running === 0,
    });
  }

  /** Invalida o cache, avisa assinantes e libera quem espera `whenIdle`. */
  function publish(): void {
    if (publishDepth > 0) {
      publishPending = true;
      return;
    }
    cachedSnapshot = null;
    if (listeners.size > 0) {
      const snapshot = getSnapshot();
      for (const listener of [...listeners]) {
        try {
          listener(snapshot);
        } catch {
          // Listener quebrado não pode travar o scheduler.
        }
      }
    }
    if (idleWaiters.length > 0 && getSnapshot().isIdle) {
      for (const resolve of idleWaiters.splice(0)) resolve();
    }
  }

  function getSnapshot(): MultitaskSnapshot {
    if (!cachedSnapshot) cachedSnapshot = buildSnapshot();
    return cachedSnapshot;
  }

  function pruneHistory(): void {
    const finished = [...entries.values()]
      .filter(
        (e) =>
          e.status === "completed" ||
          e.status === "failed" ||
          e.status === "cancelled",
      )
      .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
    for (const entry of finished.slice(0, Math.max(0, finished.length - historyLimit))) {
      entries.delete(entry.id);
    }
  }

  function start(entry: Entry): void {
    entry.status = "running";
    entry.startedAt = now();
    if (entry.lane === "creation") runningCreations += 1;
    if (entry.lane === "heavy") runningHeavy += 1;
    publish();
    try {
      entry.onStart?.(entrySnapshot(entry));
    } catch {
      // Callback de UI não pode impedir a tarefa.
    }
    let result: Promise<unknown>;
    try {
      result = Promise.resolve(
        entry.run({ id: entry.id, lane: entry.lane, signal: entry.signal }),
      );
    } catch (error) {
      result = Promise.reject(error);
    }
    result.then(
      (value) => finish(entry, "completed", null, () => entry.resolve(value as never)),
      (error) =>
        finish(entry, "failed", error, () => entry.reject(error)),
    );
  }

  function finish(
    entry: Entry,
    status: "completed" | "failed",
    error: unknown,
    settle: () => void,
  ): void {
    entry.status = status;
    entry.finishedAt = now();
    entry.error =
      status === "failed"
        ? error instanceof Error
          ? error.message
          : String(error)
        : null;
    entry.detachSignal?.();
    entry.detachSignal = null;
    if (entry.lane === "creation") runningCreations -= 1;
    if (entry.lane === "heavy") runningHeavy -= 1;
    pruneHistory();
    // Próxima da fila assume antes de quem aguardava esta continuar, para a
    // ordem FIFO não ser furada por uma submissão feita no `await` seguinte.
    // Agrupa as transições (terminou + próxima começou) num snapshot só.
    publishDepth += 1;
    try {
      pump();
    } finally {
      publishDepth -= 1;
    }
    publishPending = false;
    publish();
    settle();
  }

  /** Promove enfileiradas enquanto houver capacidade na lane. */
  function pump(): void {
    while (runningCreations < maxCreations && creationQueue.length > 0) {
      start(creationQueue.shift() as Entry);
    }
    while (runningHeavy < maxHeavy && heavyQueue.length > 0) {
      start(heavyQueue.shift() as Entry);
    }
  }

  function cancelEntry(entry: Entry): boolean {
    if (entry.status !== "queued") return false;
    const queue = queueOf(entry.lane);
    const index = queue ? queue.indexOf(entry) : -1;
    if (index >= 0) queue?.splice(index, 1);
    entry.status = "cancelled";
    entry.finishedAt = now();
    entry.detachSignal?.();
    entry.detachSignal = null;
    pruneHistory();
    publish();
    entry.reject(new MultitaskCancelledError());
    return true;
  }

  function enqueue<T>(
    lane: MultitaskLane,
    kind: string,
    title: string,
    opts: {
      signal?: AbortSignal;
      onQueued?: (info: MultitaskEntrySnapshot) => void;
      onStart?: (info: MultitaskEntrySnapshot) => void;
    },
    run: (ctx: MultitaskContext) => Promise<T> | T,
  ): MultitaskHandle<T> {
    let resolvePromise!: (value: T) => void;
    let rejectPromise!: (error: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const entry: Entry = {
      seq: ++entrySeq,
      id: nextId(),
      kind,
      title,
      lane,
      status: "queued",
      enqueuedAt: now(),
      startedAt: null,
      finishedAt: null,
      error: null,
      run: run as Entry["run"],
      resolve: resolvePromise as Entry["resolve"],
      reject: rejectPromise,
      signal: opts.signal ?? new AbortController().signal,
      detachSignal: null,
      onStart: opts.onStart,
    };
    entries.set(entry.id, entry);

    if (opts.signal) {
      if (opts.signal.aborted) {
        // Nem enfileira: registra como cancelada e rejeita sem executar.
        entry.status = "cancelled";
        entry.finishedAt = now();
        pruneHistory();
        publish();
        entry.reject(new MultitaskCancelledError());
        return handle(entry, promise);
      }
      const onAbort = () => {
        // Em execução, o abort é só cooperativo via ctx.signal.
        if (entry.status === "queued") cancelEntry(entry);
      };
      opts.signal.addEventListener("abort", onAbort, { once: true });
      entry.detachSignal = () =>
        opts.signal?.removeEventListener("abort", onAbort);
    }

    const hasCapacity =
      lane === "light" ||
      (lane === "creation" && runningCreations < maxCreations) ||
      (lane === "heavy" && runningHeavy < maxHeavy);
    // Sem furar fila: se já há espera na lane, entra atrás mesmo com vaga
    // momentânea (vaga só existe entre finish e pump, mas a regra é FIFO).
    const queue = queueOf(lane);
    if (hasCapacity && (!queue || queue.length === 0)) {
      start(entry);
    } else {
      queue?.push(entry);
      publish();
      try {
        opts.onQueued?.(entrySnapshot(entry));
      } catch {
        // Callback de UI não pode impedir o enfileiramento.
      }
    }
    return handle(entry, promise);
  }

  function handle<T>(entry: Entry, promise: Promise<T>): MultitaskHandle<T> {
    return {
      id: entry.id,
      lane: entry.lane,
      promise,
      cancel: () => cancelEntry(entry),
    };
  }

  // Métodos como closures (sem `this`): podem ser passados soltos, ex.
  // useSyncExternalStore(multitask.subscribe, multitask.getSnapshot).
  const scheduler: MultitaskScheduler = {
    submit: (opts, run) =>
      enqueue(opts.lane ?? classifyTaskLane(opts.kind, opts.title), opts.kind, opts.title, opts, run),
    runTask: (opts, run) => scheduler.submit(opts, run).promise,
    submitCreation: (opts, run) =>
      enqueue("creation", opts.kind ?? "creation", opts.title, opts, run),
    runCreation: (opts, run) => scheduler.submitCreation(opts, run).promise,
    cancel: (id) => {
      const entry = entries.get(id);
      return entry ? cancelEntry(entry) : false;
    },
    getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clearFinished: () => {
      let changed = false;
      for (const entry of [...entries.values()]) {
        if (entry.status !== "queued" && entry.status !== "running") {
          entries.delete(entry.id);
          changed = true;
        }
      }
      if (changed) publish();
    },
    whenIdle: () =>
      getSnapshot().isIdle
        ? Promise.resolve()
        : new Promise<void>((resolve) => idleWaiters.push(resolve)),
  };
  return scheduler;
}

/** Scheduler global do app (5 criações, pesadas seriais). */
export const multitask: MultitaskScheduler = createMultitaskScheduler();

/**
 * Ponto de integração do `runTrackedTask`: mesma forma (kind, título, ação),
 * com a execução passando pelas lanes. Exemplo no TaskCenter:
 *
 * ```ts
 * return scheduleTrackedTask(kind, title, () => action(report), {
 *   onQueued: (info) => publishTaskEvent({ type: "progress", id, kind, title,
 *     message: `Na fila (${info.queuePosition}ª)…`, timestamp: Date.now() }),
 *   onStart: () => publishTaskEvent({ type: "started", id, kind, title,
 *     message: "Preparando tarefa...", timestamp: Date.now() }),
 * });
 * ```
 *
 * Note que kinds "export"/"transcription"/"hyperframes" viram fila serial —
 * inclusive usos leves com kind "export" (ex.: salvar JSON); nesses casos
 * passe `{ lane: "light" }` nas opções.
 */
export function scheduleTrackedTask<T>(
  kind: string,
  title: string,
  action: (ctx: MultitaskContext) => Promise<T> | T,
  options: Omit<MultitaskSubmitOptions, "kind" | "title"> = {},
): Promise<T> {
  return multitask.runTask({ ...options, kind, title }, action);
}
