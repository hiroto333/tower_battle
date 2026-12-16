import { createHttpClient } from "@ably/pubsub-server";

// ブラウザに API キーを渡さず、短時間だけ使える接続許可を発行する
export async function GET(request: Request) {
  const key = process.env.ABLY_API_KEY;
  if (!key) return Response.json({ error: "ABLY_API_KEY is not set" }, { status: 503 });

  const clientId = new URL(request.url).searchParams.get("clientId") ?? "";
  if (!/^[a-z0-9-]{8,40}$/.test(clientId))
    return Response.json({ error: "invalid clientId" }, { status: 400 });

  try {
    const token = await createHttpClient({ key }).auth.createTokenRequest({
      clientId,
      capability: { "itoken:*": ["publish", "subscribe", "presence"] },
    });
    return Response.json(token, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "ABLY_API_KEY is invalid" }, { status: 500 });
  }
}
