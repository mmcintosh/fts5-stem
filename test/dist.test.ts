// The built package, loaded the way consumers load it: import and require. Runs after `pnpm build`.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const dist = new URL('../dist/', import.meta.url);
const built = existsSync(new URL('index.js', dist));
// CI sets REQUIRE_DIST, so a missing build fails instead of skipping these tests.
if (!built && process.env.REQUIRE_DIST) throw new Error('dist/ is missing: run pnpm build first');

describe.skipIf(!built)('built package', () => {
  it('loads a language through import and require, with the same result', async () => {
    const esm = await import(new URL('languages/es.js', dist).href);
    const cjs = createRequire(import.meta.url)(new URL('languages/es.cjs', dist).pathname);
    expect(esm.spanish.createStemmer().stemWord('noches')).toBe('noch');
    expect(cjs.spanish.createStemmer().stemWord('noches')).toBe('noch');
  });

  it('exposes the core through import and require', async () => {
    const esm = await import(new URL('index.js', dist).href);
    const cjs = createRequire(import.meta.url)(new URL('index.cjs', dist).pathname);
    expect(esm.LANGUAGE_CODES).toHaveLength(57);
    expect(cjs.LANGUAGE_CODES).toEqual(esm.LANGUAGE_CODES);
  });

  it('exposes the PostgreSQL table through import and require, with the same result', async () => {
    const esm = await import(new URL('postgres.js', dist).href);
    const cjs = createRequire(import.meta.url)(new URL('postgres.cjs', dist).pathname);
    const { spanish } = await import(new URL('languages/es.js', dist).href);
    const [a, b] = [esm, cjs].map((m) => m.definePostgresTable({ name: 'docs', columns: ['body'] }).match('noches', spanish));
    expect(a).toBe("('noches':AB | 'esnoch':CD)");
    expect(b).toBe(a);
  });

  it('exposes the MySQL table through import and require, with the same result', async () => {
    const esm = await import(new URL('mysql.js', dist).href);
    const cjs = createRequire(import.meta.url)(new URL('mysql.cjs', dist).pathname);
    const { spanish } = await import(new URL('languages/es.js', dist).href);
    const [a, b] = [esm, cjs].map((m) => m.defineMysqlTable({ name: 'docs', columns: ['body'] }).match('noches', spanish));
    expect(a).toBe('+(0wnoches 0sesnoch)');
    expect(b).toBe(a);
  });
});
