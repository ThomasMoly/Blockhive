// Secondary channel to the pool for Task Protocol messages. It runs next to the miner's
// Stratum socket, which cpu-web-miner owns and can't be extended.
//
// - websocket: one persistent socket with exponential-backoff reconnect.
// - http:      POST {httpBaseUrl}/rpc with outgoing messages,
//              GET  {httpBaseUrl}/poll?clientId=... every httpPollMs for incoming ones
//              (returns a JSON array of JSON-RPC messages).
//
// Outgoing messages are queued while disconnected and flushed on (re)connect.

const MAX_OUTBOX = 200;

export function createControlChannel({
  config,          // config.controlChannel
  clientId,
  onMessage,       // (rawStringOrObject) => void
  onOpen = () => {},
  onClose = () => {},
  log = () => {},
  WebSocketImpl = typeof WebSocket !== "undefined" ? WebSocket : null,
  fetchImpl = typeof fetch !== "undefined" ? (...args) => fetch(...args) : null
}) {
  let ws = null;
  let open = false;
  let closedByUser = false;
  let attempt = 0;
  let reconnectTimer = null;
  let pollTimer = null;
  const outbox = [];

  const enqueue = (msg) => {
    outbox.push(msg);
    if (outbox.length > MAX_OUTBOX) outbox.shift();
  };

  const scheduleReconnect = () => {
    if (closedByUser) return;
    const delay = Math.min(config.reconnectMaxMs, config.reconnectBaseMs * 2 ** attempt);
    attempt++;
    log(`Control channel reconnecting in ${Math.round(delay / 1000)}s`, "info");
    reconnectTimer = setTimeout(connect, delay);
  };

  // ---------- websocket ----------
  const connectWs = () => {
    if (!WebSocketImpl) throw new Error("WebSocket not available in this environment");
    ws = new WebSocketImpl(config.url);

    ws.onopen = () => {
      open = true;
      attempt = 0;
      onOpen();
      while (outbox.length && open) ws.send(JSON.stringify(outbox.shift()));
    };
    ws.onmessage = (ev) => onMessage(ev.data);
    ws.onerror = () => log("Control channel socket error", "error");
    ws.onclose = () => {
      const wasOpen = open;
      open = false;
      ws = null;
      if (wasOpen) onClose();
      scheduleReconnect();
    };
  };

  // ---------- http ----------
  const postMessages = async (msgs) => {
    const res = await fetchImpl(`${config.httpBaseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Blockhive-Client": clientId },
      body: JSON.stringify(msgs)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  };

  const poll = async () => {
    if (closedByUser) return;
    try {
      if (outbox.length) {
        const batch = outbox.splice(0, outbox.length);
        try {
          await postMessages(batch);
        } catch (e) {
          outbox.unshift(...batch);
          throw e;
        }
      }
      const res = await fetchImpl(
        `${config.httpBaseUrl}/poll?clientId=${encodeURIComponent(clientId)}`,
        { headers: { "X-Blockhive-Client": clientId } }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const msgs = await res.json();
      if (!open) { open = true; attempt = 0; onOpen(); }
      (Array.isArray(msgs) ? msgs : [msgs]).forEach((m) => onMessage(m));
      pollTimer = setTimeout(poll, config.httpPollMs);
    } catch (e) {
      if (open) { open = false; onClose(); }
      log(`Control channel poll failed: ${e?.message || e}`, "error");
      scheduleReconnect();
    }
  };

  // ---------- public ----------
  function connect() {
    reconnectTimer = null;
    closedByUser = false;
    if (config.transport === "http") {
      if (!fetchImpl) throw new Error("fetch not available in this environment");
      poll();
    } else {
      connectWs();
    }
  }

  function send(msg) {
    if (config.transport === "websocket" && open && ws) {
      ws.send(JSON.stringify(msg));
    } else {
      enqueue(msg); // flushed on open (ws) or the next poll (http)
    }
  }

  function close() {
    closedByUser = true;
    clearTimeout(reconnectTimer);
    clearTimeout(pollTimer);
    reconnectTimer = pollTimer = null;
    if (ws) ws.close();
    ws = null;
    if (open) { open = false; onClose(); }
  }

  return { connect, send, close, isOpen: () => open };
}
