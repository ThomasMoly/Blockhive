// Task Manager: sits above the existing Miner / DCP backend and owns
//   - the compute mode (mining | llm | idle | hybrid)
//   - the resource allocation for that mode (via resourceArbiter)
//   - the LLM job queue (priority, timeout, cancellation)
//   - the control channel to the pool (Task Protocol v1)
//
// It doesn't start or stop the miner itself. It calls hooks.applyMode() and the app
// does the work with the modules it already has (createMiner, createDCPWorker, createComputeAgent).
//
// Consent rule: the pool can only change modes or send jobs after the user has pressed Start.
// Stop always wins and closes the channel.

import { loadConfig, MODES } from "./configSchema";
import { computeAllocation, detectHardware, allocationChanged } from "./resourceArbiter";
import { createControlChannel } from "./controlChannel";
import { createDemoLLMBackend } from "./demoLLMBackend";
import {
  PROTOCOL_VERSION, POOL_METHODS, CLIENT_METHODS, ERRORS,
  request, notification, response, errorResponse, parseMessage,
  validateModeCommand, validateJobDescriptor, normalizeJob, buildJobResult
} from "./protocol";

export function createUnavailableLLMBackend() {
  return {
    models: [],
    async run() {
      const err = new Error("No LLM backend installed yet (planned for Phase 2)");
      err.code = -32000;
      throw err;
    }
  };
}

const makeClientId = () =>
  (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID()
    : `bh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function createTaskManager({
  rawConfig = {},
  hooks,                       // { applyMode, getMiningStats, log, onStateChange }
  llmBackend,                  // optional override; otherwise chosen by config.llm.backend
  hardware = detectHardware(),
  channelFactory = createControlChannel
}) {
  const config = loadConfig(rawConfig);
  if (!llmBackend) {
    llmBackend = config.llm.backend === "demo" ? createDemoLLMBackend() : createUnavailableLLMBackend();
  }
  const log = hooks.log || (() => {});
  const clientId = config.controlChannel.clientId === "auto" ? makeClientId() : config.controlChannel.clientId;

  let mode = "idle";
  let allocation = computeAllocation("idle", config.resources, hardware);
  let userEnabled = false;
  let modeQueue = Promise.resolve();
  let statusTimer = null;
  let channel = null;
  const startedAt = Date.now();

  const queue = [];           // normalized jobs waiting to run
  const running = new Map();  // jobId -> { job, controller, startedAt, tokens, firstTokenAt }
  const counters = { completed: 0, failed: 0, timeout: 0, cancelled: 0, rejected: 0, tokens: 0 };
  const recent = [];          // last few JobResults, newest first (for the UI)

  // ---------- state + reporting ----------

  const getStatus = () => {
    const m = hooks.getMiningStats ? hooks.getMiningStats() : {};
    return {
      clientId,
      protocol: PROTOCOL_VERSION,
      mode,
      userEnabled,
      allocation,
      channel: !config.controlChannel.enabled ? "off" : channel?.isOpen() ? "connected" : userEnabled ? "connecting" : "closed",
      mining: m,
      llm: {
        enabled: config.llm.enabled,
        activeJobs: running.size,
        queuedJobs: queue.length,
        totals: { ...counters },
        backend: config.llm.backend,
        running: [...running.values()].map((r) => ({
          jobId: r.job.jobId,
          modelId: r.job.modelId,
          priority: r.job.priority,
          tokens: r.tokens,
          threads: r.threads,
          elapsedMs: Date.now() - r.startedAt
        })),
        queued: queue.map((j) => ({ jobId: j.jobId, modelId: j.modelId, priority: j.priority })),
        recent: recent.slice()
      },
      resources: {
        cores: hardware.cores,
        deviceMemoryGB: hardware.deviceMemoryGB,
        webgpu: hardware.webgpu
      },
      uptimeMs: Date.now() - startedAt
    };
  };

  const emitState = () => hooks.onStateChange && hooks.onStateChange(getStatus());
  const send = (msg) => channel && channel.send(msg);

  // ---------- mode ----------

  function setMode(next, source = "local", reason) {
    if (!MODES.includes(next)) return Promise.reject(new Error(`Unknown mode ${next}`));

    modeQueue = modeQueue.then(async () => {
      if (next === mode) return;
      const prev = mode;
      const nextAlloc = computeAllocation(next, config.resources, hardware);

      log(
        `Mode ${prev} → ${next} (${source}${reason ? `: ${reason}` : ""}) — ` +
        `mining ${nextAlloc.miningThreads} thr, AI ${nextAlloc.aiThreads} thr` +
        (nextAlloc.memoryBudgetMB ? `, ${nextAlloc.memoryBudgetMB} MB` : ""),
        "info"
      );

      // Preempt AI jobs the new allocation can't run
      if (nextAlloc.aiThreads === 0) {
        for (const jobId of [...running.keys()]) abortJob(jobId, "cancelled", "Preempted by mode change");
      }

      const changed = allocationChanged(allocation, nextAlloc);
      mode = next;
      allocation = nextAlloc;
      await hooks.applyMode(next, prev, nextAlloc, { allocationChanged: changed });

      send(notification(CLIENT_METHODS.MODE_CHANGED, { mode: next, previous: prev, allocation: nextAlloc, source }));
      emitState();
      pump();
    }).catch((err) => {
      log(`Mode change failed: ${err?.message || err}`, "error");
    });
    return modeQueue;
  }

  // ---------- jobs ----------

  function submitJob(rawJob, source = "local") {
    if (!config.llm.enabled) return { ok: false, error: ERRORS.LLM_DISABLED };
    const problems = validateJobDescriptor(rawJob);
    if (problems.length) return { ok: false, error: ERRORS.INVALID_PARAMS, data: problems };
    if (config.llm.allowedModels.length && !config.llm.allowedModels.includes(rawJob.modelId)) {
      return { ok: false, error: ERRORS.MODEL_NOT_ALLOWED, data: rawJob.modelId };
    }
    if (queue.length >= config.taskManager.maxQueuedJobs) return { ok: false, error: ERRORS.QUEUE_FULL };
    if (running.has(rawJob.jobId) || queue.some((j) => j.jobId === rawJob.jobId)) {
      return { ok: false, error: ERRORS.INVALID_PARAMS, data: "duplicate jobId" };
    }

    const job = normalizeJob(rawJob, config.llm);
    // Higher priority first; FIFO within the same priority
    const idx = queue.findIndex((q) => q.priority < job.priority);
    if (idx === -1) queue.push(job); else queue.splice(idx, 0, job);

    const queuePosition = queue.indexOf(job);
    log(`LLM job ${job.jobId} queued (${job.modelId}, priority ${job.priority}, ${source})`, "job");
    send(notification(CLIENT_METHODS.JOB_ACCEPTED, { jobId: job.jobId, queuePosition }));
    emitState();
    pump();
    return { ok: true, queuePosition };
  }

  function cancelJob(jobId) {
    if (running.has(jobId)) { abortJob(jobId, "cancelled", "Cancelled by request"); return true; }
    const i = queue.findIndex((j) => j.jobId === jobId);
    if (i === -1) return false;
    const [job] = queue.splice(i, 1);
    report(job, "cancelled", { error: { message: "Cancelled before start" } });
    return true;
  }

  function abortJob(jobId, status, message) {
    const r = running.get(jobId);
    if (!r) return;
    r.finalStatus = status;
    r.finalMessage = message;
    r.controller.abort();
  }

  function report(job, status, { output, error, run } = {}) {
    counters[status] = (counters[status] || 0) + 1;
    const now = Date.now();
    const result = buildJobResult({
      jobId: job.jobId,
      status,
      output,
      error,
      metrics: {
        tokensGenerated: run?.tokens ?? 0,
        latencyMs: run ? now - run.startedAt : null,
        timeToFirstTokenMs: run?.firstTokenAt ? run.firstTokenAt - run.startedAt : null,
        threadsUsed: run?.threads ?? null,
        memoryBudgetMB: run?.memoryMB ?? null
      }
    });
    counters.tokens += result.metrics.tokensGenerated;
    recent.unshift(result);
    if (recent.length > 5) recent.pop();
    log(`LLM job ${job.jobId} ${status}` + (error ? ` — ${error.message}` : ""), status === "completed" ? "job" : "error");
    send(notification(CLIENT_METHODS.JOB_RESULT, result));
    emitState();
    return result;
  }

  function expireQueued() {
    const now = Date.now();
    for (let i = queue.length - 1; i >= 0; i--) {
      const j = queue[i];
      if (now - j.receivedAt > j.timeoutMs) {
        queue.splice(i, 1);
        report(j, "timeout", { error: { message: "Timed out while queued" } });
      }
    }
  }

  function pump() {
    expireQueued();
    if (!userEnabled || allocation.aiThreads === 0 || !config.llm.enabled) return;

    const slots = config.llm.maxConcurrentJobs;
    while (running.size < slots && queue.length) {
      const job = queue.shift();
      const threads = Math.max(1, Math.floor(allocation.aiThreads / slots));
      const memoryMB = Math.floor(allocation.memoryBudgetMB / slots);
      runJob(job, threads, memoryMB);
    }
  }

  async function runJob(job, threads, memoryMB) {
    const controller = new AbortController();
    const run = { job, controller, startedAt: Date.now(), tokens: 0, firstTokenAt: null, threads, memoryMB };
    running.set(job.jobId, run);
    emitState();

    const remaining = Math.max(1, job.timeoutMs - (Date.now() - job.receivedAt));
    const timer = setTimeout(() => abortJob(job.jobId, "timeout", `Exceeded ${job.timeoutMs} ms`), remaining);

    let lastProgress = 0;
    const onToken = (n = 1) => {
      if (!run.firstTokenAt) run.firstTokenAt = Date.now();
      run.tokens += n;
      if (Date.now() - lastProgress > 1000) {
        lastProgress = Date.now();
        send(notification(CLIENT_METHODS.JOB_PROGRESS, { jobId: job.jobId, tokensGenerated: run.tokens }));
        emitState();
      }
    };

    try {
      const out = await llmBackend.run(job, { threads, memoryMB, signal: controller.signal, onToken });
      if (controller.signal.aborted) throw new Error(run.finalMessage || "Aborted");
      if (typeof out?.tokensGenerated === "number") run.tokens = out.tokensGenerated;
      report(job, "completed", { output: out?.output, run });
    } catch (err) {
      const status = controller.signal.aborted ? (run.finalStatus || "cancelled") : "failed";
      report(job, status, { error: { code: err?.code, message: run.finalMessage || err?.message || String(err) }, run });
    } finally {
      clearTimeout(timer);
      running.delete(job.jobId);
      emitState();
      pump();
    }
  }

  // ---------- control channel ----------

  async function handlePoolMessage(raw) {
    const parsed = parseMessage(raw);
    if (parsed.error) { send(errorResponse(null, parsed.error)); return; }
    if (parsed.kind === "response") return; // e.g. ack of task.hello

    const { msg } = parsed;
    const reply = (result) => parsed.kind === "request" && send(response(msg.id, result));
    const fail = (err, data) => parsed.kind === "request" && send(errorResponse(msg.id, err, data));

    switch (msg.method) {
      case POOL_METHODS.SET_MODE: {
        const problems = validateModeCommand(msg.params);
        if (problems.length) return fail(ERRORS.INVALID_PARAMS, problems);
        if (!config.taskManager.allowRemoteModeChange || !userEnabled) return fail(ERRORS.MODE_LOCKED);
        await setMode(msg.params.mode, "pool", msg.params.reason);
        return reply({ mode, allocation });
      }
      case POOL_METHODS.SUBMIT_JOB: {
        if (!userEnabled) return fail(ERRORS.MODE_LOCKED);
        const r = submitJob(msg.params, "pool");
        return r.ok ? reply({ jobId: msg.params.jobId, queuePosition: r.queuePosition }) : fail(r.error, r.data);
      }
      case POOL_METHODS.CANCEL_JOB: {
        const ok = cancelJob(msg.params?.jobId);
        return ok ? reply({ jobId: msg.params.jobId, cancelled: true }) : fail(ERRORS.UNKNOWN_JOB);
      }
      case POOL_METHODS.GET_STATUS:
        return reply(getStatus());
      default:
        return fail(ERRORS.METHOD_NOT_FOUND, msg.method);
    }
  }

  function openChannel() {
    if (!config.controlChannel.enabled || channel) return;
    channel = channelFactory({
      config: config.controlChannel,
      clientId,
      log,
      onMessage: (m) => { handlePoolMessage(m); },
      onOpen: () => {
        log("Control channel connected", "info");
        channel.send(request(CLIENT_METHODS.HELLO, {
          clientId,
          protocol: PROTOCOL_VERSION,
          capabilities: {
            modes: MODES,
            llm: config.llm.enabled,
            models: llmBackend.models || [],
            cores: hardware.cores,
            deviceMemoryGB: hardware.deviceMemoryGB,
            webgpu: hardware.webgpu,
            affinity: false
          }
        }));
        channel.send(notification(CLIENT_METHODS.STATUS, getStatus()));
      },
      onClose: () => log("Control channel disconnected", "info")
    });
    channel.connect();
  }

  // ---------- lifecycle (user-driven) ----------

  async function start(initialMode = config.taskManager.defaultMode) {
    userEnabled = true;
    openChannel();
    clearInterval(statusTimer);
    statusTimer = setInterval(() => {
      expireQueued();
      send(notification(CLIENT_METHODS.STATUS, getStatus()));
    }, config.taskManager.statusIntervalMs);
    await setMode(initialMode === "idle" ? config.taskManager.defaultMode : initialMode, "local", "user start");
  }

  async function stop() {
    for (const jobId of [...running.keys()]) abortJob(jobId, "cancelled", "Stopped by user");
    while (queue.length) report(queue.shift(), "cancelled", { error: { message: "Stopped by user" } });
    await setMode("idle", "local", "user stop");
    userEnabled = false;
    clearInterval(statusTimer);
    statusTimer = null;
    if (channel) { channel.close(); channel = null; }
    emitState();
  }

  return {
    config,
    clientId,
    start,
    stop,
    setMode,
    submitJob,
    cancelJob,
    getStatus,
    getMode: () => mode,
    getAllocation: () => allocation,
    handlePoolMessage // exposed for tests / alternate transports
  };
}
