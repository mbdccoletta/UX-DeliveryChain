#!/usr/bin/env bash
# Deploys the built app, one tenant after another, logging in as rarely as
# possible.
#
# dt-app keeps ONE login, in .dt-app/.tokens.json, for one tenant at a time.
# Deploying to five tenants in a row overwrote it four times, so every deploy
# opened a browser login for every tenant. This script keeps a login per
# tenant in .dt-app/sso/<tenant>.json (git-ignored, never printed) and puts
# the right one in place before each deploy; dt-app then refreshes it on its
# own and only asks the browser when that tenant's refresh token has expired.
#
# SSO ONLY. Platform tokens are not used, even when a token file exists: the
# deploy runs as the person's own SSO session. (A stored token was also the
# one route that failed silently — "Forbidden" on a revoked scope.)
#
#   tools/deploy/deploy.sh <tenant-id> [<tenant-id> ...]
#
# Tenants listed in .dt-app/deploy-refuse.txt (one id per line, git-ignored) are
# refused — a production estate on hold stays out of every deploy loop.
set -uo pipefail
unset DT_APP_PLATFORM_TOKEN   # SSO only, whatever the calling shell carries
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
live="$root/.dt-app/.tokens.json"
store="$root/.dt-app/sso"
mkdir -p "$store" && chmod 700 "$store"
# --skip-build below deploys whatever is in dist/. A dist older than the code
# shipped 0.17.35–0.17.37 as a stale bundle under new version numbers, so a
# stale dist is refused: run `npx dt-app build` first.
bundle="$root/dist/ui/main.js"
if [ ! -s "$bundle" ] || [ -n "$(find "$root/ui/app" "$root/app.config.json" -newer "$bundle" -type f -print -quit)" ]; then
  echo "dist is older than the code — run: npx dt-app build"; exit 1
fi
for t in "$@"; do
  if [ -s "$root/.dt-app/deploy-refuse.txt" ] && grep -qx "$t" "$root/.dt-app/deploy-refuse.txt"; then
    echo "== $t: refused (listed in .dt-app/deploy-refuse.txt)"; continue
  fi
  # a tenant outside apps.dynatrace.com is mapped in .dt-app/tenant-urls
  # ("<id> <url>" per line, git-ignored) — no environment is named here
  map="$(grep -s "^$t " "$root/.dt-app/tenant-urls" | awk '{print $2}' | head -1)"
  case "$t" in
    *.*) url="https://$t" ;;
    *) url="${map:-https://$t.apps.dynatrace.com}" ;;
  esac
  echo "== $t"
  # this tenant's own login, if we have kept one
  if [ -s "$store/$t.json" ]; then cp "$store/$t.json" "$live"; else rm -f "$live"; fi
  npx dt-app deploy --skip-build --environment-url "$url" </dev/null 2>&1 \
    | grep -i -E "deployed|error|denied|forbidden|401|403" | tail -2
  # keep whatever login this deploy ended with, for next time
  if [ -s "$live" ]; then cp "$live" "$store/$t.json" && chmod 600 "$store/$t.json"; fi
done
