#!/usr/bin/env bash
# Proves a query change did not change the numbers.
#
# Renders every DQL builder twice — as committed (HEAD) and as in the working
# tree — and, for each query whose text changed, runs both over the SAME fixed
# hour and compares every row and every column. Columns only the new query
# returns are reported, not compared. It also prints what each version
# scanned, so a cost change and its effect on the figures are read together.
#
# This is how 0.17.54 was validated: a classifier filter that cut the bytes
# 3.3× and returned identical rows. verify.sh proves a query parses; this
# proves it still says the same thing.
#
#   tools/dql-verify/compare.sh <dtctl-context> <rum-app-id> [<end ISO>] [query ...]
#
# The context must be a test tenant you may query (SSO login, never a stored
# token), never a customer's estate. The window is the hour before <end>
# (default: the last full hour, so it has settled). It reads Grail — about
# what each query costs for one hour of one application, twice.
set -uo pipefail
ctx="${1:?dtctl context}"; app="${2:?RUM application id}"; shift 2
end="${1:-$(date -u -v-1H +%Y-%m-%dT%H:00:00Z 2>/dev/null || date -u -d '-1 hour' +%Y-%m-%dT%H:00:00Z)}"
[ $# -gt 0 ] && shift
only=" $* "
root="$(cd "$(dirname "$0")/../.." && pwd)"
# inside the repo (git-ignored), so both versions resolve the same node_modules
work="$(mktemp -d "$root/.dt-app/compare.XXXXXX")"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/old" "$work/qo" "$work/qn"
git -C "$root" archive HEAD ui/app | tar -x -C "$work/old" || exit 2
for side in old new; do
  src="$work/old/ui/app/utils/dql.ts"; [ "$side" = new ] && src="$root/ui/app/utils/dql.ts"
  npx --yes esbuild "$src" --bundle --platform=node --format=esm \
    --outfile="$work/$side.mjs" --log-level=error || exit 2
done
node "$root/tools/dql-verify/render.mjs" "$work/old.mjs" "$work/qo" >/dev/null || exit 2
node "$root/tools/dql-verify/render.mjs" "$work/new.mjs" "$work/qn" >/dev/null || exit 2

# The fixed hour, the application, and no session sample: the same rows on
# both sides, every time.
fix() {
  sed -e "s/now()/toTimestamp(\"$end\")/g" \
      -e "s/00000000-0000-0000-0000-000000000000/$app/g" \
      -e "s/\"0123456789abcdef\"/\"$app\"/g" "$1" | grep -v hashSha256
}
run() { dtctl query -f "$1" --context "$ctx" -o json --plain --metadata=scannedBytes \
  --max-result-records 10000 2>/dev/null; }

changed=0; differ=0
for f in "$work/qn/"*.dql; do
  name="$(basename "$f" .dql)"
  [ "$only" != "  " ] && [[ "$only" != *" $name "* ]] && continue
  old="$work/qo/$name.dql"
  [ -f "$old" ] && cmp -s "$old" "$f" && continue
  grep -q "fetch user\.\|fetch logs\|fetch spans\|fetch bizevents" "$f" || continue
  changed=$((changed + 1))
  fix "$f" > "$work/n.dql"; run "$work/n.dql" > "$work/n.json"
  if [ -f "$old" ]; then fix "$old" > "$work/o.dql"; run "$work/o.dql" > "$work/o.json"
  else echo '{"records":[],"metadata":{}}' > "$work/o.json"; fi
  python3 - "$name" "$work/o.json" "$work/n.json" <<'EOF' || differ=$((differ + 1))
import json, sys
name, a, b = sys.argv[1:]
def load(p):
    try:
        d = json.loads(open(p).read() or "{}")
    except ValueError:
        return None, 0
    m = d.get("metadata") or {}
    return d.get("records"), int(m.get("scannedBytes") or (m.get("grail") or {}).get("scannedBytes") or 0)
ra, ba = load(a); rb, bb = load(b)
if ra is None or rb is None:
    print(f"✗ {name}: a query failed"); sys.exit(1)
extra = sorted(set(rb[0]) - set(ra[0])) if ra and rb else []
key = lambda rs: sorted(json.dumps({k: v for k, v in r.items() if k not in extra}, sort_keys=True) for r in rs)
same = key(ra) == key(rb)
note = f" (+{', '.join(extra)})" if extra else ""
print(f"{'=' if same else '≠'} {name}: {len(ra)}→{len(rb)} rows, "
      f"{ba // 10**6}→{bb // 10**6} MB{note}")
if not same:
    only_a = set(key(ra)) - set(key(rb))
    for r in list(only_a)[:3]:
        print("    was:", r[:300])
    sys.exit(1)
EOF
done
echo "changed=$changed differ=$differ (window: the hour before $end, app $app, context $ctx)"
[ "$differ" -eq 0 ]
