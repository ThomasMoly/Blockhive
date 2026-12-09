// Blockhive Task Protocol v1 — JSON-RPC 2.0 messages carried on a secondary
// WebSocket/HTTP channel next to the pool's Stratum connection.
// Method names follow Stratum's "namespace.verb" style (cf. mining.notify).
// Full spec: docs/phase1-task-manager.md

import { MODES } from "./configSchema";

export const PROTOCOL_VERSION = "blockhive-task/1";

// Pool -> client
export const POOL_METHODS = {
  SET_MODE: "task.set_mode",     // request:      { mode, reason? }
  SUBMIT_JOB: "task.submit_job", // request:      JobDescriptor
  CANCEL_JOB: "task.cancel_job", // request:      { jobId }
  GET_STATUS: "task.get_status"  // request:      {}  -> result: StatusReport
};

// Client -> pool
export const CLIENT_METHODS = {
  HELLO: "task.hello",               // request:      { clientId, protocol, capabilities }
  STATUS: "task.status",             // notification: StatusReport
  JOB_ACCEPTED: "task.job_accepted", // notification: { jobId, queuePosition }
  JOB_PROGRESS: "task.job_progress", // notification: { jobId, tokensGenerated }
  JOB_RESULT: "task.job_result",     // notification: JobResult
  MODE_CHANGED: "task.mode_changed"  // notification: { mode, previous, allocation, source }
};

export const JOB_STATUS = ["completed", "failed", "timeout", "cancelled", "rejected"];

// JSON-RPC error codes (-32000..-32099 is the implementation-defined range)
export const ERRORS = {
  PARSE: { code: -32700, message: "Parse error" },
  INVALID_REQUEST: { code: -32600, message: "Invalid request" },
  METHOD_NOT_FOUND: { code: -32601, message: "Method not found" },
  INVALID_PARAMS: { code: -32602, message: "Invalid params" },
  MODE_LOCKED: { code: -32001, message: "Remote mode changes disabled" },
  QUEUE_FULL: { code: -32002, message: "Job queue full" },
  MODEL_NOT_ALLOWED: { code: -32003, message: "Model not allowed" },
  LLM_DISABLED: { code: -32004, message: "LLM workloads disabled" },
  UNKNOWN_JOB: { code: -32005, message: "Unknown job" }
};

// ---------- builders ----------

let nextId = 1;
export const request = (method, params) => ({ jsonrpc: "2.0", id: nextId++, method, params });
export const notification = (method, params) => ({ jsonrpc: "2.0", method, params });
export const response = (id, result) => ({ jsonrpc: "2.0", id, result });
export const errorResponse = (id, err, data) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: data === undefined ? { ...err } : { ...err, data }
});

export function parseMessage(raw) {
  let msg;
  try {
    msg = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return { error: ERRORS.PARSE };
  }
  if (!msg || msg.jsonrpc !== "2.0") return { error: ERRORS.INVALID_REQUEST };
  if (typeof msg.method === "string") return { kind: "id" in msg ? "request" : "notification", msg };
  if ("result" in msg || "error" in msg) return { kind: "response", msg };
  return { error: ERRORS.INVALID_REQUEST };
}

// ---------- validators (return an array of problems; empty = valid) ----------

export function validateModeCommand(params) {
  const p = [];
  if (!params || !MODES.includes(params.mode)) p.push(`mode must be one of ${MODES.join(", ")}`);
  if (params?.reason !== undefined && typeof params.reason !== "string") p.push("reason must be a string");
  return p;
}

/**
 * JobDescriptor
 * {
 *   jobId:     string                       unique per pool
 *   type:      "llm"
 *   modelId:   string                       e.g. "qwen2.5-0.5b-instruct-q4"
 *   input:     { prompt: string } | { batch: string[] }
 *   params?:   { maxTokens?, temperature?, topP?, stop?: string[] }
 *   priority?: integer 0..9                 9 = most urgent, default 5
 *   timeoutMs?: integer                     clamped to llm.maxTimeoutMs
 * }
 */
export function validateJobDescriptor(job) {
  const p = [];
  if (!job || typeof job !== "object") return ["job must be an object"];
  if (typeof job.jobId !== "string" || !job.jobId) p.push("jobId must be a non-empty string");
  if (job.type !== "llm") p.push('type must be "llm"');
  if (typeof job.modelId !== "string" || !job.modelId) p.push("modelId must be a non-empty string");

  const input = job.input;
  const hasPrompt = input && typeof input.prompt === "string";
  const hasBatch = input && Array.isArray(input.batch) && input.batch.length > 0 &&
    input.batch.every((s) => typeof s === "string");
  if (!hasPrompt && !hasBatch) p.push("input must contain a prompt string or a non-empty batch of strings");
  if (hasPrompt && hasBatch) p.push("input must contain prompt or batch, not both");

  if (job.params !== undefined) {
    const { maxTokens, temperature, topP, stop } = job.params || {};
    if (maxTokens !== undefined && !(Number.isInteger(maxTokens) && maxTokens > 0)) p.push("params.maxTokens must be a positive integer");
    if (temperature !== undefined && !(typeof temperature === "number" && temperature >= 0 && temperature <= 2)) p.push("params.temperature must be 0..2");
    if (topP !== undefined && !(typeof topP === "number" && topP > 0 && topP <= 1)) p.push("params.topP must be in (0, 1]");
    if (stop !== undefined && !(Array.isArray(stop) && stop.every((s) => typeof s === "string"))) p.push("params.stop must be an array of strings");
  }
  if (job.priority !== undefined && !(Number.isInteger(job.priority) && job.priority >= 0 && job.priority <= 9)) {
    p.push("priority must be an integer 0..9");
  }
  if (job.timeoutMs !== undefined && !(Number.isInteger(job.timeoutMs) && job.timeoutMs > 0)) {
    p.push("timeoutMs must be a positive integer");
  }
  return p;
}

/** Fill defaults and clamp limits from config.llm. Assumes the job already validated. */
export function normalizeJob(job, llmConfig) {
  return {
    ...job,
    params: { ...llmConfig.defaultParams, ...(job.params || {}) },
    priority: job.priority ?? 5,
    timeoutMs: Math.min(job.timeoutMs ?? llmConfig.defaultTimeoutMs, llmConfig.maxTimeoutMs),
    receivedAt: Date.now()
  };
}

/**
 * JobResult
 * {
 *   jobId, status: one of JOB_STATUS,
 *   output?: { text: string } | { batch: string[] },
 *   metrics: { tokensGenerated, latencyMs, timeToFirstTokenMs, tokensPerSecond,
 *              threadsUsed, memoryBudgetMB },
 *   error?:  { code, message }
 * }
 */
export function buildJobResult({ jobId, status, output, metrics = {}, error }) {
  if (!JOB_STATUS.includes(status)) throw new Error(`Unknown job status ${status}`);
  const tokensGenerated = metrics.tokensGenerated ?? 0;
  const latencyMs = metrics.latencyMs ?? null;
  const result = {
    jobId,
    status,
    metrics: {
      tokensGenerated,
      latencyMs,
      timeToFirstTokenMs: metrics.timeToFirstTokenMs ?? null,
      tokensPerSecond: latencyMs ? +(tokensGenerated / (latencyMs / 1000)).toFixed(2) : null,
      threadsUsed: metrics.threadsUsed ?? null,
      memoryBudgetMB: metrics.memoryBudgetMB ?? null
    }
  };
  if (output !== undefined) result.output = output;
  if (error) result.error = { code: error.code ?? -32000, message: error.message ?? String(error) };
  return result;
}
