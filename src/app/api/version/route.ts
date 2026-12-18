/** いま公開している版。画面に埋め込まれた版と違えば、画面のほうが古い */
export function GET() {
  return Response.json({ version: process.env.APP_VERSION }, { headers: { "Cache-Control": "no-store" } });
}
