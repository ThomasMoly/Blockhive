import { loadConfig, DEFAULTS } from "./configSchema";
import { computeAllocation } from "./resourceArbiter";
import {
  validateJobDescriptor, validateModeCommand, parseMessage, buildJobResult,
  POOL_METHODS, CLIENT_METHODS, ERRORS
} from "./protocol";
import { createTaskManager } from "./createTaskManager";
import userConfig from "../config.json";

const hw = { cores: 8, deviceMemoryGB: 8, webgpu: false };

describe("config", () => {
  test("shipped config.json is valid", () => {
    expect(() => loadConfig(userConfig)).not.toThrow();
  });
  test("rejects bad values", () => {
    expect(() => loadConfig({ taskManager: { defaultMode: "turbo" } })).toThrow(/defaultMode/);
    expect(() => loadConfig({ resources: { modes: { hybrid: { miningShare: 0.8, aiShare: 0.8 } } } })).toThrow(/sum/);
  });
});

describe("resource arbiter", () => {
  const r = DEFAULTS.resources;
  test("mining mode gives all usable threads to mining", () => {
    const a = computeAllocation("mining", r, hw);
    expect(a).toMatchObject({ usableThreads: 7, miningThreads: 7, aiThreads: 0, memoryBudgetMB: 0 });
  });
  test("hybrid splits and never oversubscribes", () => {
    const a = computeAllocation("hybrid", r, hw);
    expect(a.miningThreads + a.aiThreads).toBeLessThanOrEqual(7);
    expect(a.miningThreads).toBeGreaterThan(0);
    expect(a.aiThreads).toBeGreaterThan(0);
    expect(a.memoryBudgetMB).toBe(4096);
  });
  test("hybrid on a 2-core machine still gives each side a thread where possible", () => {
    const a = computeAllocation("hybrid", { ...r, reserveThreads: 0 }, { cores: 2, deviceMemoryGB: 4 });
    expect(a).toMatchObject({ miningThreads: 1, aiThreads: 1 });
  });
  test("idle allocates nothing", () => {
    expect(computeAllocation("idle", r, hw)).toMatchObject({ miningThreads: 0, aiThreads: 0 });
  });
  test("affinity is reported as unsupported in the browser", () => {
    const a = computeAllocation("hybrid", { ...r, affinity: "split" }, hw);
    expect(a.affinity.supported).toBe(false);
    expect(a.affinity.miningCores.length).toBe(a.miningThreads);
  });
});

describe("protocol", () => {
  const good = { jobId: "j1", type: "llm", modelId: "m", input: { prompt: "hi" }, priority: 7 };
  test("valid job passes", () => expect(validateJobDescriptor(good)).toEqual([]));
  test("bad job reports problems", () => {
    expect(validateJobDescriptor({ ...good, input: {} }).length).toBe(1);
    expect(validateJobDescriptor({ ...good, priority: 12 }).length).toBe(1);
  });
  test("mode command", () => {
    expect(validateModeCommand({ mode: "llm" })).toEqual([]);
    expect(validateModeCommand({ mode: "x" }).length).toBe(1);
  });
  test("parse", () => {
    expect(parseMessage("{bad").error).toBe(ERRORS.PARSE);
    expect(parseMessage({ jsonrpc: "2.0", id: 1, method: "a" }).kind).toBe("request");
  });
  test("job result computes tokens/sec", () => {
    const r = buildJobResult({ jobId: "j", status: "completed", metrics: { tokensGenerated: 100, latencyMs: 2000 } });
    expect(r.metrics.tokensPerSecond).toBe(50);
  });
});

describe("task manager", () => {
  const makeChannel = () => {
    const sent = [];
    let handlers;
    const factory = (opts) => {
      handlers = opts;
      return { connect: () => opts.onOpen(), send: (m) => sent.push(m), close: () => {}, isOpen: () => true };
    };
    return { sent, factory, deliver: (m) => handlers.onMessage(m) };
  };

  const setup = (backend, extra = {}) => {
    const applied = [];
    const ch = makeChannel();
    const tm = createTaskManager({
      rawConfig: {
        controlChannel: { enabled: true, url: "wss://x" },
        llm: { enabled: true, maxConcurrentJobs: 1 },
        ...extra
      },
      hooks: { applyMode: async (next, prev, alloc) => applied.push([next, alloc]), getMiningStats: () => ({}) },
      llmBackend: backend,
      hardware: hw,
      channelFactory: ch.factory
    });
    return { tm, ch, applied };
  };

  test("pool cannot change mode before the user starts", async () => {
    // The channel isn't opened until start(), so call the handler directly
    const { tm, applied } = setup({ run: async () => ({}) });
    await tm.handlePoolMessage({ jsonrpc: "2.0", id: 1, method: POOL_METHODS.SET_MODE, params: { mode: "llm" } });
    expect(tm.getMode()).toBe("idle");
    expect(applied).toEqual([]);
  });

  test("start → hello, then pool switches mode and runs a job", async () => {
    const backend = {
      models: ["m"],
      run: async (job, ctx) => { ctx.onToken(3); return { output: { text: "ok" }, tokensGenerated: 3 }; }
    };
    const { tm, ch, applied } = setup(backend);
    await tm.start("mining");
    expect(ch.sent[0].method).toBe(CLIENT_METHODS.HELLO);
    expect(applied[0][0]).toBe("mining");

    await ch.deliver({ jsonrpc: "2.0", id: 5, method: POOL_METHODS.SET_MODE, params: { mode: "hybrid" } });
    await new Promise((r) => setTimeout(r, 0));
    expect(tm.getMode()).toBe("hybrid");

    ch.deliver({ jsonrpc: "2.0", id: 6, method: POOL_METHODS.SUBMIT_JOB,
      params: { jobId: "j1", type: "llm", modelId: "m", input: { prompt: "hi" } } });
    await new Promise((r) => setTimeout(r, 10));
    const result = ch.sent.find((m) => m.method === CLIENT_METHODS.JOB_RESULT);
    expect(result.params).toMatchObject({ jobId: "j1", status: "completed", output: { text: "ok" } });
    expect(result.params.metrics.tokensGenerated).toBe(3);
    await tm.stop();
  });

  test("switching to mining preempts a running AI job", async () => {
    const backend = {
      run: (job, { signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))))
    };
    const { tm, ch } = setup(backend);
    await tm.start("llm");
    tm.submitJob({ jobId: "long", type: "llm", modelId: "m", input: { prompt: "x" } });
    await tm.setMode("mining");
    await new Promise((r) => setTimeout(r, 10));
    const result = ch.sent.find((m) => m.method === CLIENT_METHODS.JOB_RESULT);
    expect(result.params.status).toBe("cancelled");
    await tm.stop();
  });

  test("higher priority jobs run first", async () => {
    const order = [];
    const backend = { run: async (job) => { order.push(job.jobId); return {}; } };
    const { tm } = setup(backend);
    // queue while idle (aiThreads = 0) so nothing starts yet
    tm.submitJob({ jobId: "low", type: "llm", modelId: "m", input: { prompt: "x" }, priority: 1 });
    tm.submitJob({ jobId: "high", type: "llm", modelId: "m", input: { prompt: "x" }, priority: 9 });
    await tm.start("llm");
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(["high", "low"]);
    await tm.stop();
  });
});

describe("demo backend", () => {
  test("config backend: demo runs a job and reports tokens", async () => {
    const results = [];
    const tm = createTaskManager({
      rawConfig: { llm: { enabled: true, backend: "demo" } },
      hooks: { applyMode: async () => {}, onStateChange: (s) => results.push(s) },
      hardware: hw
    });
    await tm.start("llm");
    tm.submitJob({ jobId: "d1", type: "llm", modelId: "demo-echo", input: { prompt: "x" }, params: { maxTokens: 10 } });
    await new Promise((r) => setTimeout(r, 400));
    const last = tm.getStatus().llm.recent[0];
    expect(last).toMatchObject({ jobId: "d1", status: "completed" });
    expect(last.metrics.tokensGenerated).toBe(10);
    await tm.stop();
  });
});
