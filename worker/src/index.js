/**
 * MobiMouse signaling relay.
 *
 * This Worker only relays WebRTC handshake messages (offer / answer / ICE
 * candidates) between one laptop ("host") and one phone ("phone") in a room
 * named by the one-time token printed in the desktop QR code.
 *
 * Mouse movement NEVER goes through this Worker: after the handshake the two
 * devices talk directly over an encrypted WebRTC DataChannel on the local
 * network. The Worker keeps no database and stores nothing.
 */

const MAX_TOKEN_LEN = 32;

export class SignalRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    if (role !== "host" && role !== "phone") {
      return new Response("invalid role", { status: 400 });
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }

    // Only one host and one phone per room. A new connection replaces a stale
    // one (for example after a laptop sleep or a phone tab reload).
    for (const old of this.state.getWebSockets(role)) {
      try { old.close(4001, "replaced"); } catch {}
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.state.acceptWebSocket(server, [role]);

    const otherRole = role === "host" ? "phone" : "host";
    const peers = this.state.getWebSockets(otherRole);

    // Tell each side whether the other one is already here. The phone uses
    // this to show "Laptop offline" instantly instead of waiting forever.
    try {
      server.send(JSON.stringify({
        type: "room",
        role,
        peer: peers.length > 0 ? otherRole : null,
      }));
    } catch {}

    for (const peer of peers) {
      try {
        peer.send(JSON.stringify({ type: "peer-joined", role }));
      } catch {}
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    // Keep-alive from the laptop: answer it directly so the host can tell a
    // healthy socket from a dead one without disturbing the phone.
    if (typeof message === "string" && message.includes('"ping"')) {
      try { ws.send(JSON.stringify({ type: "pong" })); } catch {}
      return;
    }

    const tags = this.state.getTags(ws);
    const role = tags[0];
    const otherRole = role === "host" ? "phone" : "host";
    for (const peer of this.state.getWebSockets(otherRole)) {
      try { peer.send(message); } catch {}
    }
  }

  async webSocketClose(ws, code, reason, wasClean) {
    const tags = this.state.getTags(ws);
    const role = tags[0];
    const otherRole = role === "host" ? "phone" : "host";
    const remaining = this.state.getWebSockets(role).filter((w) => w !== ws);
    if (remaining.length === 0) {
      for (const peer of this.state.getWebSockets(otherRole)) {
        try {
          peer.send(JSON.stringify({ type: "peer-left", role }));
        } catch {}
      }
    }
    try { ws.close(code, reason); } catch {}
  }

  async webSocketError(ws, error) {
    try { ws.close(1011, "error"); } catch {}
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "mobimouse-signal" });
    }

    const sid = (url.searchParams.get("s") || "")
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, MAX_TOKEN_LEN);
    if (sid.length < 6) {
      return new Response("missing session", { status: 400 });
    }

    const id = env.ROOM.idFromName(sid);
    return env.ROOM.get(id).fetch(request);
  },
};
