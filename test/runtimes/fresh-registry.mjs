// A stand-in for JSR that passes every request through to it, but says each version was published
// a minute ago: to check, in CI, that the release's install from JSR (tools/jsr-install.sh) takes a
// version minutes old, as it must right after a release. Deno and Bun can refuse young versions.
//
//   node test/runtimes/fresh-registry.mjs PORT
//
// /jsr/... goes to jsr.io, for Deno (JSR_URL=http://127.0.0.1:PORT/jsr/), and /npm/... to
// npm.jsr.io, JSR's npm registry, for Bun. Only the publish times are changed. Bun fetches the
// package's tarball from npm.jsr.io itself, at the address the metadata gives.
import { createServer } from 'node:http';

const port = Number(process.argv[2]);
const upstreams = { jsr: 'https://jsr.io', npm: 'https://npm.jsr.io' };

createServer(async (req, res) => {
  try {
    const [, prefix, ...rest] = (req.url ?? '').split('/');
    const upstream = upstreams[prefix];
    if (!upstream || req.method !== 'GET') return void res.writeHead(404).end();
    const path = `/${rest.join('/')}`;
    const r = await fetch(upstream + path, { headers: { accept: req.headers.accept ?? '*/*' } });
    let body = Buffer.from(await r.arrayBuffer());
    const now = new Date(Date.now() - 60_000).toISOString();
    if (r.ok && prefix === 'jsr' && /^\/@[^/]+\/[^/]+\/meta\.json$/.test(path)) {
      const meta = JSON.parse(body.toString());
      for (const v of Object.values(meta.versions)) v.createdAt = now;
      body = Buffer.from(JSON.stringify(meta));
    } else if (r.ok && prefix === 'npm' && (r.headers.get('content-type') ?? '').includes('json')) {
      const doc = JSON.parse(body.toString());
      if (doc.time) {
        for (const v of Object.keys(doc.versions ?? {})) doc.time[v] = now;
        doc.time.modified = now;
      }
      body = Buffer.from(JSON.stringify(doc));
    }
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream' }).end(body);
  } catch (e) {
    res.writeHead(502).end(String(e));
  }
}).listen(port, '127.0.0.1', () => console.log(`fresh registry on ${port}`));
