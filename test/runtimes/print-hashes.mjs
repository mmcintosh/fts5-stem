// Prints this runtime's analyzer fingerprints as JSON (see hashes.mjs).
import { hashes } from './hashes.mjs';
console.log(JSON.stringify(hashes()));
