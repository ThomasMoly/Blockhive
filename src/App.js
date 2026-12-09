
import React, { useState, useRef, useEffect, useCallback } from "react";
import "./CSS/App.css";
import Tutorial from "./Tutorial";

import HeroSection from "./components/HeroSection";
import ComputePanel from "./components/ComputePanel";
import NetworkInfo from "./components/NetworkInfo";

import { createMiner } from "./mining/createMiner";
import { createComputeAgent } from "./agent/createComputeAgent";
import { createDCPWorker } from "./compute/createDCPWorker";
import { createHeartbeat } from "./livekeep/createHeartbeat";
import { createTaskManager } from "./taskmanager/createTaskManager";
import appConfig from "./config.json";

const HEARTBEAT_MS = 10000;
const DCP_QUIET_MS = 5000;
const MAX_LOG_ENTRIES = 60;

// -------------------------
// DISPLAY HELPERS
// -------------------------

const shortId = (id) =>
  id && id.length > 14
    ? `${id.slice(0, 8)}…${id.slice(-4)}`
    : id;

const formatDCC = (n) => `${n.toFixed(6)} DCC`;

const timeStamp = () =>
  new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });

export default function App() {
  // -------------------------
  // APPLICATION STATE
  // -------------------------

  const [view, setView] = useState("home");
  const [mode, setMode] = useState("idle");
  const [activeTask, setActiveTask] = useState(null);

  // Miner
  const [hashrate, setHashrate] = useState(0);
  const [hashrateKnown, setHashrateKnown] = useState(false);
  const [sharesFound, setSharesFound] = useState(0);
  const [lastShareTime, setLastShareTime] = useState(null);
  const [minerStatus, setMinerStatus] = useState("Off");

  // DCP worker
  const [workerStatus, setWorkerStatus] = useState("Off");
  const [workerActivity, setWorkerActivity] = useState("Not started");
  const [jobsFound, setJobsFound] = useState(0);
  const [slicesCompleted, setSlicesCompleted] = useState(0);
  const [currentJob, setCurrentJob] = useState(null);
  const [sliceProgress, setSliceProgress] = useState({});

  // Payouts
  const [lastPayout, setLastPayout] = useState(null);
  const [totalEarned, setTotalEarned] = useState(0);
  const [payoutCount, setPayoutCount] = useState(0);

  // Activity log
  const [log, setLog] = useState([]);

  // Task Manager (compute mode: mining | llm | idle | hybrid)
  const [computeMode, setComputeMode] = useState("idle");
  const [allocation, setAllocation] = useState(null);
  const [tmStatus, setTmStatus] = useState(null);

  // -------------------------
  // REFS
  // -------------------------

  const modeRef = useRef("idle");
  const workerRef = useRef(null);
  const minerOnRef = useRef(false);
  const workerOnRef = useRef(false);

  const hashrateRef = useRef(0);
  const hashrateKnownRef = useRef(false);
  const workerActivityRef = useRef("Not started");

  const pendingSlicesRef = useRef(0);
  const heartbeatRef = useRef(null);
  const pivotQueueRef = useRef(Promise.resolve());

  const sandboxCounterRef = useRef(0);
  const milestoneRef = useRef({});
  const lastDcpActivityRef = useRef(0);
  const resumeTimerRef = useRef(null);

  // Set by the Task Manager's resource arbiter
  const miningAllowedRef = useRef(true);
  const miningThreadsRef = useRef(1);
  const taskManagerRef = useRef(null);
  const taskManagerErrorRef = useRef(null);
  const appHooksRef = useRef({});

  // -------------------------
  // HELPERS
  // -------------------------

  const dcp = window.dcp;

  const changeMode = (nextMode) => {
    modeRef.current = nextMode;
    setMode(nextMode);
  };

  const addLog = useCallback((message, type = "info") => {
    setLog((prev) =>
      [
        {
          id: Date.now() + Math.random(),
          time: timeStamp(),
          message,
          type
        },
        ...prev
      ].slice(0, MAX_LOG_ENTRIES)
    );
  }, []);

  const updateWorkerActivity = (text) => {
    workerActivityRef.current = text;
    setWorkerActivity(text);
  };

  // -------------------------
  // MINER MODULE
  // -------------------------

  const { startMiner, stopMiner } = createMiner({
    addLog,
    timeStamp,

    setHashrate,
    setHashrateKnown,
    setSharesFound,
    setLastShareTime,
    setMinerStatus,
    setActiveTask,

    minerOnRef,
    hashrateRef,
    hashrateKnownRef,
    miningThreadsRef
  });

  // -------------------------
  // COMPUTE AGENT MODULE
  // -------------------------

  const {
    queuePivot,
    pivotToDCP,
    pivotToMining
  } = createComputeAgent({
    addLog,
    startMiner,
    stopMiner,

    modeRef,
    minerOnRef,
    pendingSlicesRef,
    lastDcpActivityRef,
    resumeTimerRef,
    pivotQueueRef,
    miningAllowedRef,

    setActiveTask,
    setMinerStatus,
    setCurrentJob,
    setSliceProgress,
    milestoneRef,
    updateWorkerActivity,

    DCP_QUIET_MS
  });

  // -------------------------
  // DCP WORKER MODULE
  // -------------------------

  const { startWorker, stopWorker } = createDCPWorker({
    dcp,
    addLog,
    timeStamp,
    shortId,
    formatDCC,

    workerRef,
    workerOnRef,
    minerOnRef,
    modeRef,

    pendingSlicesRef,
    sandboxCounterRef,
    milestoneRef,
    lastDcpActivityRef,
    resumeTimerRef,

    setWorkerStatus,
    updateWorkerActivity,
    setJobsFound,
    setSlicesCompleted,
    setCurrentJob,
    setSliceProgress,
    setPayoutCount,
    setLastPayout,
    setTotalEarned,

    pivotToDCP,
    pivotToMining
  });

  // -------------------------
  // HEARTBEAT MODULE
  // -------------------------

  const { startHeartbeat, stopHeartbeat } = createHeartbeat({
    heartbeatRef,
    modeRef,
    workerOnRef,
    minerOnRef,
    workerActivityRef,
    pendingSlicesRef,
    hashrateRef,
    hashrateKnownRef,

    addLog,
    HEARTBEAT_MS
  });

  // Cleanup when App unmounts
  useEffect(() => {
    return () => {
      if (heartbeatRef.current) {
        clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
      }

      if (resumeTimerRef.current) {
        clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }

      if (taskManagerRef.current) {
        taskManagerRef.current.stop();
      }
    };
  }, []);

  // -------------------------
  // COMBINED START / STOP
  // -------------------------

  // These two start/stop the existing Miner + DCP backend.
  // The Task Manager calls them through applyMode() below.

  const safeStartWorker = async () => {
    try {
      await startWorker();
    } catch (error) {
      console.error("Failed to start DCP worker:", error);

      workerRef.current = null;
      workerOnRef.current = false;

      setWorkerStatus("Failed");
      updateWorkerActivity("Failed to start worker");

      addLog(
        `Failed to start worker: ${error?.message || error}`,
        "error"
      );
    }
  };

  const safeStartMiner = () => {
    try {
      startMiner();
    } catch (error) {
      console.error("Failed to start miner:", error);

      setMinerStatus("Failed");

      addLog(
        `Failed to start miner: ${error?.message || error}`,
        "error"
      );
    }
  };

  const startCompute = async (nextComputeMode) => {
    if (modeRef.current !== "idle") return;

    changeMode("starting");
    addLog("Starting Blockhive compute…", "info");

    // Miner + DCP worker only run when this mode gives mining threads
    if (miningAllowedRef.current) {
      // Start the DCP worker first
      await safeStartWorker();

      // Mine only if no DCP slices are pending
      if (pendingSlicesRef.current === 0) {
        safeStartMiner();
      }
    } else {
      setMinerStatus(`Paused (${nextComputeMode} mode)`);
      setActiveTask(nextComputeMode);
    }

    if (minerOnRef.current || workerOnRef.current || !miningAllowedRef.current) {
      changeMode("running");
      startHeartbeat();
    } else {
      changeMode("idle");
      addLog("Nothing could be started", "error");
    }
  };

  const stopCompute = async () => {
    if (modeRef.current !== "running") return;

    changeMode("stopping");
    stopHeartbeat();

    addLog("Stopping Blockhive compute…", "info");

    await queuePivot(async () => {
      try {
        await stopMiner();
      } catch (error) {
        console.error("Failed to stop miner:", error);

        addLog(
          `Failed to stop miner: ${error?.message || error}`,
          "error"
        );
      }
    });

    setMinerStatus("Off");

    try {
      await stopWorker();
    } catch (error) {
      console.error("Failed to stop DCP worker:", error);

      addLog(
        `Failed to stop worker: ${error?.message || error}`,
        "error"
      );
    }

    setActiveTask(null);
    changeMode("idle");

    addLog("All compute stopped", "info");
  };

  // Moves the running Miner/DCP backend to match a new mode + allocation
  const applyMode = async (next, prev, alloc, { allocationChanged }) => {
    const threadsChanged = miningThreadsRef.current !== alloc.miningThreads;
    miningAllowedRef.current = alloc.miningThreads > 0;
    miningThreadsRef.current = Math.max(1, alloc.miningThreads);

    setComputeMode(next);
    setAllocation(alloc);

    if (next === "idle") {
      await stopCompute();
      return;
    }

    if (modeRef.current === "idle") {
      await startCompute(next);
      return;
    }

    // Already running: adjust what's on
    if (!miningAllowedRef.current) {
      await queuePivot(async () => {
        await stopMiner(`Mining paused (${next} mode)`);
        setMinerStatus(`Paused (${next} mode)`);
        setActiveTask(next);
      });
      if (workerOnRef.current) await stopWorker();
      return;
    }

    if (!workerOnRef.current) await safeStartWorker();

    await queuePivot(async () => {
      if (minerOnRef.current && threadsChanged && allocationChanged) {
        await stopMiner(`Restarting miner with ${alloc.miningThreads} thread(s)`);
      }
      if (!minerOnRef.current && pendingSlicesRef.current === 0) {
        safeStartMiner();
      }
    });
  };

  // Refreshed every render so the long-lived Task Manager calls current closures
  appHooksRef.current = {
    applyMode,
    onStateChange: (status) => setTmStatus(status),
    getMiningStats: () => ({
      active: minerOnRef.current,
      hashrateKHs: hashrateKnownRef.current ? hashrateRef.current : null,
      dcpWorkerOn: workerOnRef.current,
      dcpPendingSlices: pendingSlicesRef.current
    })
  };

  if (!taskManagerRef.current && !taskManagerErrorRef.current) {
    try {
      taskManagerRef.current = createTaskManager({
        rawConfig: appConfig,
        hooks: {
          applyMode: (...args) => appHooksRef.current.applyMode(...args),
          getMiningStats: () => appHooksRef.current.getMiningStats(),
          onStateChange: (status) => appHooksRef.current.onStateChange(status),
          log: (message, type) => addLog(message, type)
        }
      });
    } catch (error) {
      // Logged on Start. Calling setState here (during render) would loop.
      console.error(error);
      taskManagerErrorRef.current = error.message;
    }
  }

  // Show the Task Manager's initial state, and expose it in the browser console
  // as window.blockhive for experiments (e.g. blockhive.getStatus()).
  useEffect(() => {
    const tm = taskManagerRef.current;
    if (!tm) return;
    setTmStatus(tm.getStatus());
    window.blockhive = tm;
    return () => {
      if (window.blockhive === tm) delete window.blockhive;
    };
  }, []);

  const testJobCounterRef = useRef(0);

  const handleSetMode = (next) => {
    if (taskManagerRef.current) taskManagerRef.current.setMode(next, "local", "mode button");
  };

  const handleSubmitTestJob = (priority) => {
    const tm = taskManagerRef.current;
    if (!tm) return;
    testJobCounterRef.current += 1;
    const jobId = `test-${testJobCounterRef.current}`;
    const r = tm.submitJob({
      jobId,
      type: "llm",
      modelId: "demo-echo",
      input: { prompt: "Say something about Blockhive" },
      params: { maxTokens: 150 },
      priority,
      timeoutMs: 60000
    });
    if (!r.ok) addLog(`Test job rejected: ${r.error.message}${r.data ? ` (${JSON.stringify(r.data)})` : ""}`, "error");
  };

  // -------------------------
  // USER START / STOP
  // -------------------------

  const startAll = async () => {
    if (modeRef.current !== "idle") return;
    if (!taskManagerRef.current) {
      addLog(
        `Task Manager failed to load — ${taskManagerErrorRef.current || "check config.json"}`,
        "error"
      );
      return;
    }
    await taskManagerRef.current.start();
  };

  const stopAll = async () => {
    if (modeRef.current !== "running") return;
    await taskManagerRef.current.stop();
  };

  // -------------------------
  // DISPLAY
  // -------------------------

  if (view === "tutorial") {
    return <Tutorial onBack={() => setView("home")} />;
  }

  return (
    <>
      <main className="homepage">
        <div className="hero-container">
          <HeroSection
            onSetupWallet={() => setView("tutorial")}
          />

          <ComputePanel
            mode={mode}
            activeTask={activeTask}
            computeMode={computeMode}
            allocation={allocation}
            tmStatus={tmStatus}
            onSetMode={handleSetMode}
            onSubmitTestJob={handleSubmitTestJob}

            minerStatus={minerStatus}
            hashrate={hashrate}
            hashrateKnown={hashrateKnown}
            sharesFound={sharesFound}
            lastShareTime={lastShareTime}
            minerOn={minerOnRef.current}

            workerStatus={workerStatus}
            workerActivity={workerActivity}
            jobsFound={jobsFound}
            slicesCompleted={slicesCompleted}

            currentJob={currentJob}
            sliceProgress={sliceProgress}

            totalEarned={totalEarned}
            lastPayout={lastPayout}
            payoutCount={payoutCount}

            log={log}

            shortId={shortId}
            formatDCC={formatDCC}

            startAll={startAll}
            stopAll={stopAll}
          />
        </div>
      </main>
      <NetworkInfo onJoin={() => setView("tutorial")}/>
    </>
  );
}
