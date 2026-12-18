// Hand-written declaration for albanian.js.
/** One lowercase word through the ported analyzer chain after the tokenizer: its stem. */
export declare function stem(word: string): string;
/** The chain's parts on their own, for Lucene's tests of each. Not part of the package's API. */
export declare const parts: {
  normalize(word: string): string;
  stem(word: string): string;
  analyzerNormalize(word: string): string;
};
