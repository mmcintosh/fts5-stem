// Embeds texts with Workers AI's @cf/baai/bge-m3 for embed.mjs. Run locally with
// `npx wrangler@latest dev` from this folder: the AI binding goes to Workers AI through Wrangler's login, so
// no API token is needed, and nothing is deployed. POST { "text": [...] }, get { "data": [[...], ...] }.
export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('POST { "text": [...] }', { status: 405 });
    const { text } = await request.json();
    try {
      const { data } = await env.AI.run('@cf/baai/bge-m3', { text, truncate_inputs: true });
      return Response.json({ data });
    } catch (e) {
      const status = /rate|429|capacity/i.test(String(e)) ? 429 : 502;
      return new Response(String(e), { status });
    }
  },
};
