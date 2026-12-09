// Schema, defaults and validation for the Task Manager sections of src/config.json.
// loadConfig() deep-merges the user's file over DEFAULTS and throws on invalid values,
// so the rest of the code can trust the shape it receives.

export const MODES = ["mining", "llm", "idle", "hybrid"];
export const TRANSPORTS = ["websocket", "http"];
export const AFFINITY = ["none", "split"]; // "split" is a hint for a future native backend
export const LLM_BACKENDS = ["none", "demo"];

export const DEFAULTS = {
  $schemaVersion: 1,
  taskManager: {
    defaultMode: "mining",
    allowRemoteModeChange: true,
    statusIntervalMs: 15000,
    maxQueuedJobs: 32
  },
  controlChannel: {
    enabled: false,
    transport: "websocket",
    url: "",
    httpBaseUrl: "",
    httpPollMs: 5000,
    reconnectBaseMs: 1000,
    reconnectMaxMs: 30000,
    clientId: "auto"
  },
  resources: {
    totalThreads: "auto",
    reserveThreads: 1,
    memoryBudgetMB: "auto",
    memoryFraction: 0.5,
    affinity: "none",
    modes: {
      mining: { miningShare: 1, aiShare: 0 },
      llm: { miningShare: 0, aiShare: 1 },
      hybrid: { miningShare: 0.5, aiShare: 0.5 },
      idle: { miningShare: 0, aiShare: 0 }
    },
    minMiningThreads: 1,
    minAiThreads: 1
  },
  llm: {
    enabled: false,
    backend: "none",
    maxConcurrentJobs: 1,
    defaultTimeoutMs: 120000,
    maxTimeoutMs: 600000,
    allowedModels: [],
    defaultParams: { maxTokens: 256, temperature: 0.7, topP: 0.95 }
  }
};

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function deepMerge(base, override) {
  if (!isPlainObject(override)) return override === undefined ? base : override;
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = isPlainObject(v) && isPlainObject(base?.[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

const isPosInt = (v) => Number.isInteger(v) && v > 0;
const isNonNegInt = (v) => Number.isInteger(v) && v >= 0;
const isFraction = (v) => typeof v === "number" && v >= 0 && v <= 1;

export function validateConfig(cfg) {
  const errors = [];
  const check = (ok, msg) => { if (!ok) errors.push(msg); };

  const tm = cfg.taskManager;
  check(MODES.includes(tm.defaultMode), `taskManager.defaultMode must be one of ${MODES.join(", ")}`);
  check(typeof tm.allowRemoteModeChange === "boolean", "taskManager.allowRemoteModeChange must be boolean");
  check(isPosInt(tm.statusIntervalMs), "taskManager.statusIntervalMs must be a positive integer");
  check(isPosInt(tm.maxQueuedJobs), "taskManager.maxQueuedJobs must be a positive integer");

  const cc = cfg.controlChannel;
  check(typeof cc.enabled === "boolean", "controlChannel.enabled must be boolean");
  check(TRANSPORTS.includes(cc.transport), `controlChannel.transport must be one of ${TRANSPORTS.join(", ")}`);
  if (cc.enabled && cc.transport === "websocket") {
    check(/^wss?:\/\//.test(cc.url), "controlChannel.url must be a ws:// or wss:// URL when enabled");
  }
  if (cc.enabled && cc.transport === "http") {
    check(/^https?:\/\//.test(cc.httpBaseUrl), "controlChannel.httpBaseUrl must be an http(s) URL when enabled");
  }
  check(isPosInt(cc.httpPollMs), "controlChannel.httpPollMs must be a positive integer");
  check(isPosInt(cc.reconnectBaseMs) && isPosInt(cc.reconnectMaxMs) && cc.reconnectBaseMs <= cc.reconnectMaxMs,
    "controlChannel.reconnectBaseMs/reconnectMaxMs must be positive integers with base <= max");
  check(typeof cc.clientId === "string" && cc.clientId.length > 0, "controlChannel.clientId must be a non-empty string");

  const r = cfg.resources;
  check(r.totalThreads === "auto" || isPosInt(r.totalThreads), 'resources.totalThreads must be "auto" or a positive integer');
  check(isNonNegInt(r.reserveThreads), "resources.reserveThreads must be a non-negative integer");
  check(r.memoryBudgetMB === "auto" || isPosInt(r.memoryBudgetMB), 'resources.memoryBudgetMB must be "auto" or a positive integer');
  check(isFraction(r.memoryFraction), "resources.memoryFraction must be between 0 and 1");
  check(AFFINITY.includes(r.affinity), `resources.affinity must be one of ${AFFINITY.join(", ")}`);
  check(isNonNegInt(r.minMiningThreads) && isNonNegInt(r.minAiThreads), "resources.minMiningThreads/minAiThreads must be non-negative integers");
  for (const m of MODES) {
    const split = r.modes?.[m];
    check(split && isFraction(split.miningShare) && isFraction(split.aiShare),
      `resources.modes.${m} needs miningShare and aiShare between 0 and 1`);
    if (split) check(split.miningShare + split.aiShare <= 1.0001, `resources.modes.${m} shares must sum to <= 1`);
  }

  const l = cfg.llm;
  check(typeof l.enabled === "boolean", "llm.enabled must be boolean");
  check(LLM_BACKENDS.includes(l.backend), `llm.backend must be one of ${LLM_BACKENDS.join(", ")}`);
  check(isPosInt(l.maxConcurrentJobs), "llm.maxConcurrentJobs must be a positive integer");
  check(isPosInt(l.defaultTimeoutMs) && isPosInt(l.maxTimeoutMs) && l.defaultTimeoutMs <= l.maxTimeoutMs,
    "llm.defaultTimeoutMs/maxTimeoutMs must be positive integers with default <= max");
  check(Array.isArray(l.allowedModels) && l.allowedModels.every((m) => typeof m === "string"),
    "llm.allowedModels must be an array of strings (empty = allow any)");

  return errors;
}

export function loadConfig(userConfig = {}) {
  const merged = deepMerge(DEFAULTS, userConfig);
  const errors = validateConfig(merged);
  if (errors.length) {
    throw new Error(`Invalid config.json:\n  - ${errors.join("\n  - ")}`);
  }
  return merged;
}
