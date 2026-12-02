#!/usr/bin/env bash
# Stamp asset URLs with a fresh version (busts browser cache), commit and deploy to GitHub Pages.
set -euo pipefail
cd "$(dirname "$0")"
v=$(date +%Y%m%d%H%M%S)
sed -i -E "s#\?v=[0-9]+#?v=${v}#g" index.html
git add -A
git -c user.name="FranConnect Brand" -c user.email="brand@franconnect.local" commit -qm "${1:-Update site}" || true
git -c push.negotiate=true push -q origin main main:gh-pages
echo "published v=${v}"
