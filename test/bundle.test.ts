// What a consumer's bundler sees: importing one language must bring only that stemmer.
import { existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { languages } from '../src/all';
import type { Language } from '../src/language';

/** The stemmer's source file: src/snowball/<algorithm>.js, or src/ported/<name>.js for lucene-<name>. */
const stemmerFile = (l: Language) => (l.algorithm.includes('-') ? `ported/${l.algorithm.split('-')[1]}` : `snowball/${l.algorithm}`);

const root = new URL('..', import.meta.url).pathname;
const bundle = async (contents: string, minify: boolean) => {
  const out = await build({
    stdin: { contents, resolveDir: root, loader: 'ts' },
    bundle: true, minify, format: 'esm', platform: 'neutral', write: false, logLevel: 'silent', metafile: true,
  });
  // The stemmers whose source files esbuild pulled into the bundle.
  const stemmers = Object.keys(out.metafile.inputs)
    .map((f) => /src\/(?:snowball|ported)\/([\w-]+)\.js$/.exec(f)?.[1])
    .filter((name) => name && !['base-stemmer', 'java-char', 'lucene-core', 'indic'].includes(name));
  return { text: out.outputFiles[0]?.text ?? '', stemmers };
};

describe('bundles', () => {
  it('the core entry point contains no stemmer', async () => {
    expect((await bundle(`export * from './src/index';`, false)).stemmers).toEqual([]);
  });

  for (const language of languages) {
    it(`${language.code} bundles only ${language.algorithm}, within budget`, async () => {
      const entry = `export * from './src/languages/${language.code}';`;
      const minified = await bundle(entry, true);
      expect(minified.stemmers).toEqual(language.createSplitter || language.algorithm === 'none' ? [] : [stemmerFile(language).split('/')[1]]);
      // Measured at Snowball 3.2.1: 1.2 to 3 KB gzip for most, Serbian the largest at 11.9 KB. The
      // ported stemmers: 0.4 to 8.3 KB, Galician the largest.
      const gzip = gzipSync(minified.text).length;
      expect(gzip).toBeLessThan(13 * 1024);
    });
  }
});

// The same, from the built package, which is what consumers actually bundle. dist/ has no
// per-stemmer files to inspect (they are chunks), so a leaked stemmer is caught by size instead:
// a language bundle must be within 600 bytes gzip of its stemmer alone, and the smallest stemmer
// is about 1.2 KB. Runs after `pnpm build`; CI requires it (REQUIRE_DIST).
const built = existsSync(new URL('../dist/index.js', import.meta.url));
describe.skipIf(!built && !process.env.REQUIRE_DIST)('bundles from dist/', () => {
  const size = async (contents: string) => gzipSync((await bundle(contents, true)).text).length;

  it('the core entry point contains no stemmer code', async () => {
    const core = await bundle(`export * from './dist/index.js';`, true);
    expect(core.text).not.toContain('find_among');
  });

  it('every entry point bundles without warnings (Wrangler uses esbuild)', async () => {
    const entries = ['index', 'all', 'stopwords', 'postgres', 'mysql', ...languages.map((l) => `languages/${l.code}`)];
    for (const entry of entries) {
      const out = await build({
        stdin: { contents: `export * from './dist/${entry}.js';`, resolveDir: root, loader: 'js' },
        bundle: true, format: 'esm', platform: 'neutral', write: false, logLevel: 'silent',
      });
      expect(out.warnings.map((w) => w.text), entry).toEqual([]);
    }
  });

  it('one stop word list from dist/ is that list alone', async () => {
    // Spanish, one of the longest lists (308 words), measured at 863 bytes gzip.
    expect(await size(`export { spanishStopWords } from './dist/stopwords.js';`)).toBeLessThan(1200);
  });

  for (const language of languages) {
    it(`${language.code} from dist/ is its stemmer and little else`, async () => {
      // Split languages have no stemmer, only the splitter: measured at 0.9 KB gzip. Languages with
      // no stemmer have neither.
      const stemmerAlone = language.createSplitter || language.algorithm === 'none'
        ? 600
        : await size(`export { ${language.algorithm.includes('-') ? 'stem' : 'default'} } from './src/${stemmerFile(language)}.js';`);
      const entry = await size(`export * from './dist/languages/${language.code}.js';`);
      expect(entry - stemmerAlone).toBeLessThan(600);
    });
  }
});
