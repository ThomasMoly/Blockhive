# Phase 1 — Task Manager, Task Protocol & Resource Arbitration

Status: design + scaffolding implemented. The LLM inference backend is a stub (Phase 2).

## 1. Architecture

```
                 ┌───────────────────────── Pool ─────────────────────────┐
                 │  Stratum (GhostRider)          Task Protocol v1         │
                 └──────▲───────────────────────────────▲─────────────────┘
                        │ owned by cpu-web-miner        │ WebSocket (or HTTP poll)
┌───────────────────────┼───────────────────────────────┼─────────────────┐
│ Browser               │                               │                 │
│                       │          ┌────────────────────┴──────────────┐  │
│                       │          │ Task Manager  (createTaskManager) │  │
│                       │          │  · mode: mining|llm|idle|hybrid   │  │
│                       │          │  · LLM job queue (prio, timeout)  │  │
│                       │          │  · status / result reporting      │  │
│                       │          └───┬───────────────┬───────────────┘  │
│                       │   allocation │               │ run(job, {threads, memoryMB})
│                       │   applyMode()│               ▼                  │
│              ┌────────┴─────────┐    │      ┌──────────────────┐        │
│              │ Miner            │◄───┤      │ LLM backend      │        │
│              │ (createMiner)    │    │      │ (stub → Phase 2) │        │
│              └────────▲─────────┘    │      └──────────────────┘        │
│                       │ pivots       │                                  │
│              ┌────────┴─────────┐    │      ┌──────────────────┐        │
│              │ Compute Agent    │◄───┴─────►│ Resource Arbiter │        │
│              │ + DCP worker     │           │ (resourceArbiter)│        │
│              └──────────────────┘           └──────────────────┘        │
└─────────────────────────────────────────────────────────────────────────┘
```

The Task Manager sits **above** the existing Miner/DCP backend. It doesn't replace
`createMiner`, `createDCPWorker` or `createComputeAgent`. It decides the mode, asks the
arbiter for an allocation, and calls `hooks.applyMode(next, prev, allocation)`. App.js
then starts, stops or restarts the existing modules to match.

| File | Role |
|---|---|
| `src/config.json` | User config (new sections below) |
| `src/taskmanager/configSchema.js` | Defaults, deep-merge, validation |
| `src/taskmanager/protocol.js` | Message types, builders, validators |
| `src/taskmanager/controlChannel.js` | WebSocket / HTTP-poll transport with reconnect |
| `src/taskmanager/resourceArbiter.js` | Thread + memory split per mode |
| `src/taskmanager/createTaskManager.js` | Mode state machine, job queue, pool dispatch |
| `src/taskmanager/taskmanager.test.js` | Unit tests (`npm test`) |

### Modes

| Mode | Miner + DCP worker | AI workers |
|---|---|---|
| `mining` | on, all usable threads | off (running jobs preempted) |
| `llm` | off | all usable threads |
| `hybrid` | on, `miningShare` of threads | on, `aiShare` of threads |
| `idle` | off | off |

The DCP worker counts as part of the mining side. It runs only when mining gets
threads, and the existing DCP↔mining switching still works inside that share.

### Consent rule

The pool can change modes or send jobs **only after the user presses Start**. Before
that, `task.set_mode` and `task.submit_job` return `MODE_LOCKED`. Stop always wins: it
cancels running and queued jobs, switches to `idle` and closes the control channel.
`taskManager.allowRemoteModeChange: false` turns off pool-driven mode changes entirely.

## 2. Task Protocol v1 (`blockhive-task/1`)

**Transport choice.** `cpu-web-miner` opens and owns the Stratum socket, so custom Stratum
methods can't be added on the client without forking it. The protocol therefore runs on a
**secondary channel**: a WebSocket (`controlChannel.url`) or, as a fallback, HTTP
(`POST {httpBaseUrl}/rpc` for outgoing, `GET {httpBaseUrl}/poll?clientId=…` for incoming).
Messages are JSON-RPC 2.0. Method names use Stratum's `namespace.verb` style, so a pool
that runs its own Stratum proxy could later carry the same methods on the Stratum socket.

### Pool → client

| Method | Kind | Params | Result |
|---|---|---|---|
| `task.set_mode` | request | `{ mode, reason? }` | `{ mode, allocation }` |
| `task.submit_job` | request | JobDescriptor | `{ jobId, queuePosition }` |
| `task.cancel_job` | request | `{ jobId }` | `{ jobId, cancelled: true }` |
| `task.get_status` | request | `{}` | StatusReport |

### Client → pool

| Method | Kind | Params |
|---|---|---|
| `task.hello` | request | `{ clientId, protocol, capabilities }` — sent on every connect |
| `task.status` | notification | StatusReport — every `statusIntervalMs` |
| `task.mode_changed` | notification | `{ mode, previous, allocation, source: "local"\|"pool" }` |
| `task.job_accepted` | notification | `{ jobId, queuePosition }` |
| `task.job_progress` | notification | `{ jobId, tokensGenerated }` — at most 1/s per job |
| `task.job_result` | notification | JobResult |

### JobDescriptor

```json
{
  "jobId": "pool-7f3a",
  "type": "llm",
  "modelId": "qwen2.5-0.5b-instruct-q4",
  "input": { "prompt": "Summarize: ..." },
  "params": { "maxTokens": 256, "temperature": 0.7, "topP": 0.95, "stop": ["</s>"] },
  "priority": 7,
  "timeoutMs": 60000
}
```

- `input` is either `{ "prompt": string }` or `{ "batch": string[] }`.
- `priority`: 0–9, 9 = most urgent, default 5. Higher runs first; FIFO within a level.
- `timeoutMs` is a deadline from **receipt**, so time spent queued counts. It's clamped to
  `llm.maxTimeoutMs`. Missing params come from `llm.defaultParams`.

### JobResult

```json
{
  "jobId": "pool-7f3a",
  "status": "completed",
  "output": { "text": "..." },
  "metrics": {
    "tokensGenerated": 212,
    "latencyMs": 8400,
    "timeToFirstTokenMs": 950,
    "tokensPerSecond": 25.24,
    "threadsUsed": 3,
    "memoryBudgetMB": 4096
  }
}
```

`status` ∈ `completed | failed | timeout | cancelled | rejected`. Non-completed results
carry `error: { code, message }`.

### StatusReport

```json
{
  "clientId": "…", "protocol": "blockhive-task/1",
  "mode": "hybrid", "userEnabled": true,
  "allocation": { "miningThreads": 4, "aiThreads": 3, "memoryBudgetMB": 4096, "...": "..." },
  "mining": { "active": true, "hashrateKHs": 1.42, "dcpWorkerOn": true, "dcpPendingSlices": 0 },
  "llm": { "enabled": true, "activeJobs": 1, "queuedJobs": 2,
           "totals": { "completed": 10, "failed": 0, "timeout": 1, "cancelled": 0, "rejected": 0, "tokens": 2410 } },
  "resources": { "cores": 8, "deviceMemoryGB": 8, "webgpu": true },
  "uptimeMs": 360000
}
```

### Error codes

| Code | Meaning |
|---|---|
| -32700 / -32600 / -32601 / -32602 | JSON-RPC parse / invalid request / unknown method / bad params |
| -32001 | `MODE_LOCKED` — user hasn't started, or remote mode change disabled |
| -32002 | `QUEUE_FULL` — `taskManager.maxQueuedJobs` reached |
| -32003 | `MODEL_NOT_ALLOWED` — not in `llm.allowedModels` |
| -32004 | `LLM_DISABLED` — `llm.enabled` is false |
| -32005 | `UNKNOWN_JOB` |

## 3. Resource arbitration

`computeAllocation(mode, resources, hardware)`:

1. `totalThreads` = `navigator.hardwareConcurrency` (or the configured number).
   `usableThreads = max(1, total − reserveThreads)` keeps one core for the UI and OS.
2. Each side gets `round(usable × share)`, raised to `minMiningThreads` / `minAiThreads`
   if its share is above 0.
3. If minimums push the total past `usableThreads`, threads come off the larger side first
   while the other side keeps at least one. The total is **never** oversubscribed.
4. Memory: when AI has threads, the budget is `memoryBudgetMB`, or with `"auto"`
   `deviceMemoryGB × 1024 × memoryFraction`. `deviceMemory` is rounded and capped at 8 GB
   by browsers, and defaults to 4 GB where it isn't available. This is a soft budget that
   AI backends must respect. A browser can't enforce it.
5. Affinity: **browsers can't pin threads to cores.** `affinity: "split"` produces a
   suggested layout (`miningCores`, `aiCores`) with `supported: false`, so a future native
   backend can use it. In the browser, the thread counts are the only lever.

Switching modes follows these rules:
- Running AI jobs are **preempted** (`cancelled`) when the new mode gives AI 0 threads.
  Queued jobs stay queued until a mode gives AI threads again or their deadline passes.
- `cpu-web-miner` fixes its thread count at start, so the miner is **restarted** when its
  thread count changes (e.g. `mining` → `hybrid`).
- AI threads per job = `floor(aiThreads / llm.maxConcurrentJobs)`, minimum 1.

## 4. `config.json` schema additions

`src/config.json` is imported at build time (Create React App only bundles files in `src/`).
Missing keys fall back to defaults in `configSchema.js`. Invalid values stop the Task
Manager from loading, and the reason shows in the activity log when Start is pressed.

| Key | Type | Default | Notes |
|---|---|---|---|
| `taskManager.defaultMode` | mode | `"mining"` | Mode entered on Start. Switch to `hybrid`/`llm` once an LLM backend exists |
| `taskManager.allowRemoteModeChange` | bool | `true` | Pool may send `task.set_mode` |
| `taskManager.statusIntervalMs` | int | `15000` | `task.status` cadence |
| `taskManager.maxQueuedJobs` | int | `32` | |
| `controlChannel.enabled` | bool | `false` | Off until a pool endpoint exists |
| `controlChannel.transport` | `"websocket"`\|`"http"` | `"websocket"` | |
| `controlChannel.url` | ws(s) URL | — | Required for websocket when enabled |
| `controlChannel.httpBaseUrl` | http(s) URL | — | Required for http when enabled |
| `controlChannel.httpPollMs` | int | `5000` | |
| `controlChannel.reconnectBaseMs` / `reconnectMaxMs` | int | `1000` / `30000` | Exponential backoff |
| `controlChannel.clientId` | string | `"auto"` | `"auto"` = random UUID per page load |
| `resources.totalThreads` | `"auto"`\|int | `"auto"` | |
| `resources.reserveThreads` | int | `1` | |
| `resources.memoryBudgetMB` | `"auto"`\|int | `"auto"` | |
| `resources.memoryFraction` | 0–1 | `0.5` | Used with `"auto"` |
| `resources.affinity` | `"none"`\|`"split"` | `"none"` | Hint only in the browser |
| `resources.modes.<mode>` | `{ miningShare, aiShare }` | see file | Shares sum ≤ 1 |
| `resources.minMiningThreads` / `minAiThreads` | int | `1` / `1` | |
| `llm.enabled` | bool | `false` | Jobs are rejected while false |
| `llm.maxConcurrentJobs` | int | `1` | |
| `llm.defaultTimeoutMs` / `maxTimeoutMs` | int | `120000` / `600000` | |
| `llm.allowedModels` | string[] | `[]` | Empty = any model |
| `llm.defaultParams` | object | `{maxTokens:256, temperature:0.7, topP:0.95}` | |

## 5. Behaviour changes in existing code

- **Miner threads:** `createMiner` used a hard-coded 14 threads. It now uses the arbiter's
  allocation (e.g. 7 on an 8-core machine in `mining` mode, about half that in `hybrid`).
- **Start/Stop** buttons go through `taskManager.start()` / `stop()`. The old
  `startAll`/`stopAll` bodies are now `startCompute`/`stopCompute`, which `applyMode` calls.
- **Compute Agent:** `pivotToMining` won't restart the miner when the current mode gives
  mining 0 threads (`miningAllowedRef`).
- **UI:** the panel shows `MODE: … · MINING n THR · AI n THR` while running.

## 6. Left for Phase 2

- A real LLM backend implementing `{ models, run(job, { threads, memoryMB, signal, onToken }) }`,
  e.g. a WASM or WebGPU runtime in a Web Worker pool sized to `threads`.
- The pool-side server for Task Protocol v1, plus authentication for the control channel
  (e.g. a signed token in `task.hello`).
- A mode picker in the UI. Today the mode comes from `defaultMode` or the pool.
