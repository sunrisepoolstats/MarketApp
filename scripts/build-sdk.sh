#!/bin/sh
# Bündelt das offizielle Anthropic-SDK als eine Browser-Datei (die App braucht keinen Build-Schritt).
# Aufruf im Repository-Ordner: sh scripts/build-sdk.sh [version]
set -e
V="${1:-latest}"
OUT="$(pwd)/js/vendor/anthropic-sdk.js"
T="$(mktemp -d)"
cd "$T"
npm init -y >/dev/null
npm i "@anthropic-ai/sdk@$V" esbuild >/dev/null
VER=$(node -p "require('@anthropic-ai/sdk/package.json').version")
printf "export { default, default as Anthropic } from '@anthropic-ai/sdk';\n" > entry.mjs
npx esbuild entry.mjs --bundle --format=esm --platform=browser --minify --legal-comments=eof --outfile=out.js
{ echo "/* @anthropic-ai/sdk $VER, gebündelt mit esbuild für den Browser (Apache-2.0, https://github.com/anthropics/anthropic-sdk-typescript). Neu erzeugen: scripts/build-sdk.sh */"; cat out.js; } > "$OUT"
echo "js/vendor/anthropic-sdk.js: SDK $VER"
