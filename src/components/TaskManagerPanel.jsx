// Shows the Task Manager at work: current mode, thread/memory split, LLM job queue,
// and recent results. Mode buttons and test jobs act locally, the same way pool
// commands would arrive over the control channel.

const MODES = ["mining", "hybrid", "llm", "idle"];

const secs = (ms) => (ms === null || ms === undefined ? "—" : `${(ms / 1000).toFixed(1)}s`);

export default function TaskManagerPanel({ status, isRunning, onSetMode, onSubmitTestJob }) {
  if (!status) return null;

  const { mode, allocation, llm, resources, channel } = status;

  return (
    <div className="compute-info tm-panel">
      <span className="compute-section-title">TASK MANAGER</span>

      <div className="tm-modes">
        {MODES.map((m) => (
          <button
            key={m}
            className={`tm-mode-btn${mode === m ? " active" : ""}`}
            disabled={!isRunning || mode === m}
            onClick={() => onSetMode(m)}
          >
            {m.toUpperCase()}
          </button>
        ))}
      </div>
      {!isRunning && (
        <span className="compute-value muted">Press START COMPUTING to switch modes and run jobs.</span>
      )}

      <div className="compute-stat">
        <span className="compute-label">CPU SPLIT ({resources.cores} cores, {allocation.usableThreads} usable)</span>
        <div className="tm-split">
          {Array.from({ length: allocation.usableThreads }, (_, i) => (
            <span
              key={i}
              className={`tm-core ${
                i < allocation.miningThreads ? "mine" : i < allocation.miningThreads + allocation.aiThreads ? "ai" : "free"
              }`}
              title={i < allocation.miningThreads ? "Mining" : i < allocation.miningThreads + allocation.aiThreads ? "AI" : "Unused"}
            />
          ))}
        </div>
        <span className="compute-value">
          Mining {allocation.miningThreads} thr · AI {allocation.aiThreads} thr
          {allocation.memoryBudgetMB ? ` · AI memory ${allocation.memoryBudgetMB} MB` : ""}
        </span>
      </div>

      <div className="compute-stat">
        <span className="compute-label">LLM JOBS (backend: {llm.backend}{llm.enabled ? "" : ", disabled"})</span>
        <div className="tm-actions">
          <button className="tm-mode-btn" disabled={!llm.enabled} onClick={() => onSubmitTestJob(5)}>
            + TEST JOB
          </button>
          <button className="tm-mode-btn" disabled={!llm.enabled} onClick={() => onSubmitTestJob(9)}>
            + URGENT JOB
          </button>
        </div>

        {llm.running.map((r) => (
          <span key={r.jobId} className="compute-value">
            ▶ {r.jobId} · {r.tokens} tokens · {r.threads} thr · {secs(r.elapsedMs)}
          </span>
        ))}
        {llm.queued.length > 0 && (
          <span className="compute-value muted">
            Queued: {llm.queued.map((q) => `${q.jobId} (p${q.priority})`).join(", ")}
            {allocation.aiThreads === 0 ? " — waiting for a mode with AI threads" : ""}
          </span>
        )}
        {llm.running.length === 0 && llm.queued.length === 0 && (
          <span className="compute-value muted">No LLM jobs</span>
        )}
      </div>

      {llm.recent.length > 0 && (
        <div className="compute-stat">
          <span className="compute-label">RECENT RESULTS</span>
          {llm.recent.map((r, i) => (
            <span key={`${r.jobId}-${i}`} className={`compute-value tm-result ${r.status}`}>
              {r.jobId}: {r.status} · {r.metrics.tokensGenerated} tok
              {r.metrics.tokensPerSecond ? ` · ${r.metrics.tokensPerSecond} tok/s` : ""}
              {r.metrics.latencyMs ? ` · ${secs(r.metrics.latencyMs)}` : ""}
              {r.error ? ` · ${r.error.message}` : ""}
            </span>
          ))}
        </div>
      )}

      <div className="compute-stat">
        <span className="compute-label">POOL CHANNEL</span>
        <span className="compute-value">
          {channel === "off" ? "Off (controlChannel.enabled is false)" : channel}
        </span>
      </div>
    </div>
  );
}
