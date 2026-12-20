// The built package's analyzer fingerprints (see fingerprint.mjs).
import { createAnalyzer } from '../../dist/index.js';
import { languages } from '../../dist/all.js';
import { fingerprints } from './fingerprint.mjs';

export const hashes = () => fingerprints(createAnalyzer, languages);
