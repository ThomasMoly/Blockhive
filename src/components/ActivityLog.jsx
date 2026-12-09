
import { useEffect, useState } from "react";

const STALE_MS = 60000;

const formatElapsed = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${sec}`;
};

// Accepts the new { pct, startedAt, lastUpdate } shape or a bare number
const readSlice = (p) =>
  p !== null && typeof p === "object" ? p : { pct: p, startedAt: null, lastUpdate: null };

export default function ActivityLog({
  isRunning,
  activeTask,
  sliceProgress,
  minerOn,
  hashrateKnown,
  hashrate,
  log
}) {
  // Tick once a second while a DCP job runs so elapsed times stay current
  const [now, setNow] = useState(Date.now());
  const dcpActive = isRunning && activeTask === "dcp";
  useEffect(() => {
    if (!dcpActive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [dcpActive]);

  return (
    <div className="activity-log">
      <div className="activity-log-header">
        <span className="compute-label">LIVE ACTIVITY</span>
        {isRunning && <span className="live-indicator">● LIVE</span>}
      </div>

      {/* What's using the CPU right now */}
      {isRunning && (
        <div className="live-now">
          {activeTask === "dcp" ? (
            Object.keys(sliceProgress).length === 0 ? (
              <div className="live-now-row">
                <span className="live-now-label">DCP JOB</span>
                <span className="live-now-value">Preparing slices…</span>
              </div>
            ) : (
              Object.entries(sliceProgress).map(([id, raw]) => {
                const { pct, startedAt, lastUpdate } = readSlice(raw);
                const indeterminate = pct === null || pct === undefined;
                const sinceUpdate = lastUpdate ? now - lastUpdate : null;
                const stale = sinceUpdate !== null && sinceUpdate > STALE_MS;

                return (
                  <div className="slice-row" key={id}>
                    <div className="live-now-row">
                      <span className="live-now-label">SLICE {id}</span>
                      <span className="live-now-value">
                        {indeterminate
                          ? `Running · ${startedAt ? formatElapsed(now - startedAt) : "—"}`
                          : `${pct.toFixed(1)}%`}
                      </span>
                    </div>

                    <div className="progress-bar">
                      <div
                        className={`progress-fill${indeterminate ? " indeterminate" : ""}`}
                        style={indeterminate ? undefined : { width: `${pct}%` }}
                      ></div>
                    </div>

                    {sinceUpdate !== null && (
                      <span className={`slice-meta${stale ? " stale" : ""}`}>
                        {stale
                          ? `No update for ${formatElapsed(sinceUpdate)} — may be stalled`
                          : `Last update ${Math.round(sinceUpdate / 1000)}s ago`}
                      </span>
                    )}
                  </div>
                );
              })
            )
          ) : (
            <div className="live-now-row">
              <span className="live-now-label">MINING</span>
              <span className="live-now-value mining">
                {!minerOn
                  ? "Starting…"
                  : hashrateKnown
                  ? `${hashrate.toFixed(2)} KH/s`
                  : "Measuring…"}
              </span>
            </div>
          )}
        </div>
      )}

      <ul className="activity-log-list">
        {log.length === 0 ? (
          <li className="log-entry log-info">
            <span className="log-message">
              No activity yet. Press start to begin.
            </span>
          </li>
        ) : (
          log.map((entry) => (
            <li
              key={entry.id}
              className={`log-entry log-${entry.type}`}
            >
              <span className="log-time">{entry.time}</span>
              <span className="log-message">{entry.message}</span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
