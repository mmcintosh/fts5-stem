#!/usr/bin/env bash
# Fetches the dictionaries and treebanks quality.mjs scores the stemmers on, at pinned commits, into
# bench/stemmers/work (git-ignored). They are only read here: nothing from them is in the package.
#   UniMorph (https://unimorph.github.io): inflected forms with their lemma and features. CC BY-SA 3.0.
#   Universal Dependencies (https://universaldependencies.org): annotated running text with each word's
#   lemma. Licences differ by treebank (CC BY-SA, CC BY-NC-SA, LGPL-LR); see each one's LICENSE.txt.
set -euo pipefail
WORK="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/work"
mkdir -p "$WORK/unimorph" "$WORK/ud"
fetch() { # dir url commit
  [ -d "$1/.git" ] || git clone -q --filter=blob:none "$2" "$1"
  git -C "$1" fetch -q origin "$3" 2>/dev/null || true
  git -C "$1" checkout -q "$3"
}
while read -r lang commit; do
  fetch "$WORK/unimorph/$lang" "https://github.com/unimorph/$lang.git" "$commit"
done <<'LIST'
ben 55a44fa60e9b7a3a5ff7acbed66b07571ceefa79
bul b60b78dbf1d65867419a260e91ca213dc355c2f3
hin ae6231f736fa5a08205c768ca23ff6c19e80d25e
lav 0103e8ae2f0921378763c7d7875765a3ca3dc8df
slv 92e4836ba766cfde14586dbb53feafe76a0b4b85
spa b9655efb0e5ce0f99809badaa7f4e93017ab8430
sqi 63fed8fdd510d14a75d2d2dacb1c5ab1475617e7
tel 551f60f5f43448e4503580e8dd6d338c7b5a7c6e
ukr d7d0284e926b7d4947c52aaafd1d7f8a40a2dec0
LIST
while read -r bank commit; do
  fetch "$WORK/ud/$bank" "https://github.com/UniversalDependencies/UD_$bank.git" "$commit"
done <<'LIST'
Albanian-STAF bb6c2086d18b0f2a4509e83bb8aa2314a11f4bc1
Albanian-TSA 455dae266d93bcbc6e8ff2f6cd30b5a5c39f9967
Bulgarian-BTB 6c3b72132e6cddc0d33480270e2ea233827e7796
Galician-CTG 91d3bc6e26e938873f597401f2c43a7913acc3b2
Galician-TreeGal 7a8e6b60cadd3a190aa4447b8c41c408a45eed6b
Hindi-HDTB a18f6decfaeaf02c09ebc15cc754b070360cd797
Latvian-LVTB 972f50182ee0d6ce7886288cef4b225c1a43d4f2
Slovenian-SSJ 92437ad68396ac1873dc648335f5374b72a1526f
Spanish-AnCora 3ea1f747220979d91787a6d04b85734a42bf22a4
Ukrainian-IU 5a6f51dc7c516f7187f20c800f3f2333d88cd76c
LIST
echo "fetched into $WORK"
