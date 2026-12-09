// Decides how many CPU threads and how much memory mining and AI workers get in each mode.
//
// Browser limits:
// - Thread counts are the only CPU lever. cpu-web-miner takes a thread count at start,
//   and an AI backend will take one too. The OS schedules those threads.
// - Real CPU affinity (pinning threads to cores) is not possible from a web page.
//   `affinity` is kept in the plan so a future native backend can honour it.
// - navigator.deviceMemory is coarse (rounded, capped at 8 GB) and not available in
//   every browser, so the memory budget is a soft limit that AI backends should respect.

export function detectHardware(nav = typeof navigator !== "undefined" ? navigator : {}) {
  return {
    cores: Number.isInteger(nav.hardwareConcurrency) && nav.hardwareConcurrency > 0 ? nav.hardwareConcurrency : 4,
    deviceMemoryGB: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    webgpu: !!nav.gpu
  };
}

/**
 * @returns {{
 *   mode, totalThreads, usableThreads, miningThreads, aiThreads,
 *   memoryBudgetMB, affinity: { requested, supported, miningCores, aiCores }
 * }}
 */
export function computeAllocation(mode, resourcesConfig, hardware = detectHardware()) {
  const r = resourcesConfig;
  const totalThreads = r.totalThreads === "auto" ? hardware.cores : r.totalThreads;
  const usableThreads = Math.max(1, totalThreads - r.reserveThreads);
  const split = r.modes[mode] || { miningShare: 0, aiShare: 0 };

  let miningThreads = split.miningShare > 0
    ? Math.max(r.minMiningThreads, Math.round(usableThreads * split.miningShare))
    : 0;
  let aiThreads = split.aiShare > 0
    ? Math.max(r.minAiThreads, Math.round(usableThreads * split.aiShare))
    : 0;

  // Never hand out more than usableThreads. If minimums push us over, take from
  // whichever side has the larger share, but leave the other side at least one thread.
  while (miningThreads + aiThreads > usableThreads) {
    if (miningThreads > 1 && (split.miningShare >= split.aiShare || aiThreads <= 1)) miningThreads--;
    else if (aiThreads > 1) aiThreads--;
    else if (miningThreads > 0 && split.aiShare > split.miningShare) miningThreads--;
    else aiThreads = Math.max(0, aiThreads - 1);
  }

  let memoryBudgetMB = 0;
  if (aiThreads > 0) {
    memoryBudgetMB = r.memoryBudgetMB === "auto"
      ? Math.floor((hardware.deviceMemoryGB ?? 4) * 1024 * r.memoryFraction)
      : r.memoryBudgetMB;
  }

  const affinity = {
    requested: r.affinity,
    supported: false,
    // Suggested core layout for a native backend: mining on the low cores, AI above them.
    miningCores: r.affinity === "split" ? range(0, miningThreads) : null,
    aiCores: r.affinity === "split" ? range(miningThreads, miningThreads + aiThreads) : null
  };

  return { mode, totalThreads, usableThreads, miningThreads, aiThreads, memoryBudgetMB, affinity };
}

const range = (a, b) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);

export function allocationChanged(a, b) {
  if (!a || !b) return true;
  return a.miningThreads !== b.miningThreads ||
    a.aiThreads !== b.aiThreads ||
    a.memoryBudgetMB !== b.memoryBudgetMB;
}
