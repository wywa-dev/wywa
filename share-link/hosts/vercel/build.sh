#!/bin/sh
# Checks the home page's generated files are current, then bundles the handler into the one function Vercel deploys.
# @vercel/blob stays external and is installed by Vercel from package.json.
set -eu
cd "$(dirname "$0")"
node ../../scripts/build-look.mjs --check
node ../../scripts/build-home.mjs --check-inputs
bun build entry.mjs --target=node --format=esm --external @vercel/blob --outfile api/index.mjs
