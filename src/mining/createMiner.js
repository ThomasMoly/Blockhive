import * as cpuWebMiner from "@marco_ciaramella/cpu-web-miner";
import { stratum } from "./miningConfig";

const SHARE_REJECTED_PREFIX = "Share found is not valid:";

// Turn whatever the miner passes (string, Error, { error }, nested objects) into readable text
export function describeMinerError(err) {
  if (err === null || err === undefined) return "Unknown error";
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === "object") {
    const inner = err.error ?? err.message ?? err.reason;
    if (inner !== undefined && inner !== err) return describeMinerError(inner);
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

export function createMiner({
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
  miningThreadsRef // set by the Task Manager's resource arbiter
}) {

  const startMiner = () => {
     if (minerOnRef.current) return;
 
     const threads = Math.max(1, miningThreadsRef?.current || 1);

     setMinerStatus("Connecting");
     addLog(`Connecting to pool ${stratum.server}:${stratum.port} with ${threads} thread(s)`, "mining");
 
     cpuWebMiner.start(
       cpuWebMiner.ghostrider,
       stratum,
       null,
       threads,
 
       // New work from the pool
       (work) => {
         console.log("Mining work received:", work);
         setMinerStatus("Mining");
       },
 
       // Hashrate updates
       // (fires only when a share is found and submitted to the pool)
       (result) => {
         console.log("Hashrate received:", result);
         const rate = Number(result?.hashrateKHs);
         const safeRate = Number.isFinite(rate) ? rate : 0;
         const firstShare = !hashrateKnownRef.current;
         hashrateRef.current = safeRate;
         hashrateKnownRef.current = true;
         setHashrate(safeRate);
         setHashrateKnown(true);
         setSharesFound((n) => n + 1);
         setLastShareTime(timeStamp());
         setMinerStatus("Mining");
         addLog(
           `Share found & submitted — ${safeRate.toFixed(2)} KH/s${
             firstShare ? " (first measurement)" : ""
           }`,
           "mining"
         );
       },
 
       // Mining errors. cpu-web-miner calls this with { error: ... }:
       //  - "Share found is not valid: <reason>" when the pool rejects a share
       //  - the raw socket error for connection problems
       (error) => {
         console.error("Mining error:", error);
         const message = describeMinerError(error);

         if (message.startsWith(SHARE_REJECTED_PREFIX)) {
           // The miner keeps running; only this share was refused
           const reason = message.slice(SHARE_REJECTED_PREFIX.length).trim();
           addLog(`Share rejected by pool${reason ? `: ${reason}` : ""}`, "error");
           return;
         }

         setMinerStatus("Error");
         addLog(`Miner error: ${message}`, "error");
       }
     );
 
     minerOnRef.current = true;
     setActiveTask("mining");
     addLog("Mining started", "mining");
   };
 

  const stopMiner = async (reason = "Mining stopped") => {
      if (!minerOnRef.current) return;
      await cpuWebMiner.stop();
      minerOnRef.current = false;
      hashrateRef.current = 0;
      hashrateKnownRef.current = false;
      setHashrate(0);
      setHashrateKnown(false);
      addLog(reason, "mining");
    };
  
  return { startMiner, stopMiner };
}