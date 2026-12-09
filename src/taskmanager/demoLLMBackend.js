// Demo LLM backend: a stand-in for the real inference engine (Phase 2) so you can
// watch the Task Manager schedule, run, time out and preempt jobs.
// It runs NO model and uses almost no CPU. It "generates" filler tokens on a timer at a
// speed that grows with the threads the arbiter gives it. Turn it on with
// "llm": { "enabled": true, "backend": "demo" } in config.json.

const TOKENS_PER_SEC_PER_THREAD = 6;
const WORDS = ["the", "hive", "computes", "a", "block", "of", "useful", "work", "while", "miners", "rest", "and", "tokens", "flow"];

export function createDemoLLMBackend() {
  return {
    models: ["demo-echo"],

    run(job, { threads, signal, onToken }) {
      const prompts = job.input.batch || [job.input.prompt];
      const target = job.params.maxTokens * prompts.length;
      const intervalMs = Math.max(20, Math.round(1000 / (TOKENS_PER_SEC_PER_THREAD * threads)));

      return new Promise((resolve, reject) => {
        let produced = 0;
        const words = [];

        const timer = setInterval(() => {
          produced++;
          words.push(WORDS[produced % WORDS.length]);
          onToken(1);
          if (produced >= target) {
            clearInterval(timer);
            const text = `[demo-echo, ${threads} thread(s)] ${words.join(" ")}`;
            resolve({
              tokensGenerated: produced,
              output: job.input.batch ? { batch: prompts.map(() => text) } : { text }
            });
          }
        }, intervalMs);

        signal.addEventListener("abort", () => {
          clearInterval(timer);
          reject(new Error("Aborted"));
        });
      });
    }
  };
}
