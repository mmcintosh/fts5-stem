// The search table, shared by the Worker and export.mjs so both describe the same index.
import { defineSearchTable, defineWordList } from 'fts5-stem';

export const passages = defineSearchTable({ name: 'passages_fts', columns: ['title', 'body'] });
export const words = defineWordList(passages, { minRows: 3 });
