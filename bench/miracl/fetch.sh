#!/usr/bin/env bash
# fetch.sh LANG [SAMPLE_MOD]: MIRACL's dev and train questions and judgments for LANG, and its
# corpus: whole, or every judged passage plus 1 in SAMPLE_MOD of the others (chosen by a hash of
# the passage id, so the sample is the same every time).
#
# Pinned to fixed revisions of the datasets on Hugging Face (Apache 2.0), so results can be
# reproduced. Files go to $MIRACL_WORK/data/LANG (default bench/miracl/work).
set -euo pipefail
L=$1; MOD=${2:-}
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=${MIRACL_WORK:-$HERE/work}
D=$WORK/data/$L; mkdir -p "$D"
HF=https://huggingface.co/datasets/miracl
TOPICS_REV=5be20db9509754dadad47689368639fcec739c00   # miracl/miracl
CORPUS_REV=d921ec7e349ce0d28daf30b2da9da5ee698bef0d   # miracl/miracl-corpus

for split in dev train; do
  # Some languages have no train split.
  curl -sfL -o "$D/topics-$split.tsv" "$HF/miracl/resolve/$TOPICS_REV/miracl-v1.0-$L/topics/topics.miracl-v1.0-$L-$split.tsv" || rm -f "$D/topics-$split.tsv"
  curl -sfL -o "$D/qrels-$split.tsv" "$HF/miracl/resolve/$TOPICS_REV/miracl-v1.0-$L/qrels/qrels.miracl-v1.0-$L-$split.tsv" || rm -f "$D/qrels-$split.tsv"
done
[ -s "$D/topics-dev.tsv" ] || { echo "$L: no dev questions" >&2; exit 1; }

FILES=$(curl -sf "https://huggingface.co/api/datasets/miracl/miracl-corpus/tree/$CORPUS_REV/miracl-corpus-v1.0-$L" \
  | node -e 'let s="";process.stdin.on("data",(c)=>(s+=c)).on("end",()=>console.log(JSON.parse(s).map((e)=>e.path).filter((p)=>p.endsWith(".jsonl.gz")).join(" ")))')
[ -n "$FILES" ] || { echo "$L: no corpus files" >&2; exit 1; }

if [ -z "$MOD" ]; then
  for f in $FILES; do
    out=$D/$(basename "$f")
    [ -s "$out" ] && gzip -t "$out" 2>/dev/null && continue
    for _ in 1 2 3; do
      curl -sfL -o "$out.part" "$HF/miracl-corpus/resolve/$CORPUS_REV/$f" && gzip -t "$out.part" && mv "$out.part" "$out" && break
      sleep 10
    done
    [ -s "$out" ] || { echo "$L: failed to download $f" >&2; exit 1; }
  done
else
  cat "$D"/qrels-*.tsv > "$D/judged.tsv"
  for f in $FILES; do curl -sfL "$HF/miracl-corpus/resolve/$CORPUS_REV/$f" | gunzip; done \
    | node "$HERE/sample.mjs" "$D/judged.tsv" "$MOD" | gzip -1 > "$D/docs-sampled.jsonl.gz.part"
  mv "$D/docs-sampled.jsonl.gz.part" "$D/docs-sampled.jsonl.gz"
fi
echo "$L: dev $(wc -l < "$D/topics-dev.tsv") questions, train $([ -f "$D/topics-train.tsv" ] && wc -l < "$D/topics-train.tsv" || echo none), corpus $(ls "$D"/*.jsonl.gz | wc -l) file(s), $(du -sh "$D" | cut -f1)"
