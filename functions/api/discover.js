export async function onRequest(context) {
  const { request, env } = context;
  const pubIp = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = `net:${pubIp}`;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: cors });
  }

  if (request.method === "POST") {
    try {
      const body = await request.json();
      if (!body || !body.ip) {
        return Response.json({ error: "missing ip" }, { status: 400, headers: cors });
      }
      const now = Date.now();
      let list = [];
      try {
        const existing = await env.MOBIMOUSE_DISCOVERY.get(key, "json");
        if (Array.isArray(existing)) {
          list = existing.filter((d) => now - d.ts < 60000 && d.ip !== body.ip);
        }
      } catch {}

      list.push({
        name: String(body.name || "Laptop").slice(0, 48),
        ip: String(body.ip).slice(0, 48),
        port: Number(body.port || 8788),
        os: String(body.os || ""),
        ts: now,
      });

      await env.MOBIMOUSE_DISCOVERY.put(key, JSON.stringify(list), { expirationTtl: 65 });
      return Response.json({ ok: true }, { headers: cors });
    } catch {
      return Response.json({ error: "bad json" }, { status: 400, headers: cors });
    }
  }

  if (request.method === "GET") {
    let devices = [];
    try {
      const existing = await env.MOBIMOUSE_DISCOVERY.get(key, "json");
      const now = Date.now();
      if (Array.isArray(existing)) {
        devices = existing.filter((d) => now - d.ts < 60000);
      }
    } catch {}
    return Response.json({ devices }, { headers: cors });
  }

  return new Response("Method Not Allowed", { status: 405, headers: cors });
}
