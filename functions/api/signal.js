export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const sid = (url.searchParams.get("s") || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  const role = url.searchParams.get("role"); // "offer" | "answer"

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: cors });
  }

  if (!sid || (role !== "offer" && role !== "answer")) {
    return Response.json({ error: "invalid params" }, { status: 400, headers: cors });
  }

  const key = `sig:${sid}:${role}`;

  if (request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || !body.sdp) {
      return Response.json({ error: "missing sdp" }, { status: 400, headers: cors });
    }
    await env.MOBIMOUSE_DISCOVERY.put(key, JSON.stringify(body), { expirationTtl: 60 });
    return Response.json({ ok: true }, { headers: cors });
  }

  if (request.method === "GET") {
    const data = await env.MOBIMOUSE_DISCOVERY.get(key, "json");
    if (!data) {
      return Response.json({ pending: true }, { headers: cors });
    }
    return Response.json(data, { headers: cors });
  }

  return new Response("Method Not Allowed", { status: 405, headers: cors });
}
