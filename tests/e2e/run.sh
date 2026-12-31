#!/bin/bash
# Run one end-to-end suite against a fresh local server, then stop it.
#
#   npm run build                      # the suites drive the built SPA
#   tests/e2e/run.sh tenancy           # or: ai-designer, print, gradebook, answers, live, share, sso, ink
#
# Each run gets its own empty database and bucket under a temp directory, and
# the server runs with the local-only switches the suites need: the AI and
# Clever/ClassLink stand-ins, and sign-up links handed back in the response
# (all localhost only).
set -u
SUITE=${1:?which suite: tenancy, ai-designer, print, gradebook, answers, live, share, sso or ink}
PORT=${PORT:-8799}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
STATE=$(mktemp -d /tmp/notesanity-e2e-XXXXXX)
SHOTS=${SHOTS:-$STATE/shots}
mkdir -p "$SHOTS"
cd "$ROOT"

# District addresses are tested against a made-up base domain (subdomains suite).
npx wrangler dev --port "$PORT" --inspector-port $((PORT+1000)) --persist-to "$STATE/db" --var AI_STANDIN:1 --var AUTH_DEV_LINKS:1 --var SSO_STANDIN:1 --var BASE_DOMAIN:notesanity.test --var TURNSTILE_SECRET_KEY:${TURNSTILE_SECRET_KEY:-1x0000000000000000000000000000000AA} > "$STATE/server.log" 2>&1 &
SERVER=$!
cleanup() { kill "$SERVER" 2>/dev/null; pkill -f "workerd.*$PORT" 2>/dev/null; case "$STATE" in /tmp/notesanity-e2e-*) rm -rf -- "$STATE" ;; esac; }
trap cleanup EXIT
for _ in $(seq 1 120); do curl -sf "localhost:$PORT/api/status" > /dev/null && break; sleep 1; done

URL="http://localhost:$PORT"
PDF="tests/e2e/fixtures/two-pages.pdf"
case "$SUITE" in
  tenancy)     node tests/e2e/tenancy.mjs "$URL" ;;
  ai-designer) node tests/e2e/ai-designer.mjs "$URL" "$PDF" "$SHOTS" ;;
  print)       node tests/e2e/print.mjs "$URL" "$STATE" "$PDF" "$SHOTS" ;;
  gradebook)   node tests/e2e/gradebook.mjs "$URL" "$PDF" "$SHOTS" ;;
  answers)     node tests/e2e/answers.mjs "$URL" "$PDF" "$SHOTS" ;;
  live)        node tests/e2e/live.mjs "$URL" "$PDF" "$SHOTS" ;;
  share)       node tests/e2e/share.mjs "$URL" "$PDF" "$SHOTS" ;;
  sso)         node tests/e2e/sso.mjs "$URL" "$SHOTS" ;;
  ink)         node tests/e2e/ink.mjs "$URL" "$PDF" "$SHOTS" ;;
  backfill)    node tests/e2e/backfill.mjs "$URL" "$PDF" "$SHOTS" ;;
  assignment-save) node tests/e2e/assignment-save.mjs "$URL" "$PDF" "$SHOTS" ;;
  archived-notebooks) node tests/e2e/archived-notebooks.mjs "$URL" "$PDF" "$SHOTS" ;;
  retract-delete) node tests/e2e/retract-delete.mjs "$URL" "$PDF" "$SHOTS" ;;
  subdomains)  node tests/e2e/subdomains.mjs "$URL" "$STATE" "$SHOTS" ;;   # server needs BASE_DOMAIN, see below
  class-settings) node tests/e2e/class-settings.mjs "$URL" "$SHOTS" ;;
  zoom-default) node tests/e2e/zoom-default.mjs "$URL" "$PDF" "$SHOTS" ;;
  page-groups) node tests/e2e/page-groups.mjs "$URL" "$PDF" "$SHOTS" ;;
  sessions)    node tests/e2e/sessions.mjs "$URL" "$SHOTS" ;;
  newcomers)   node tests/e2e/newcomers.mjs "$URL" "$STATE" "$SHOTS" ;;
  contact)     node tests/e2e/contact.mjs "$URL" "$STATE" "$SHOTS" ;;
  perf)        node tests/e2e/perf.mjs "$URL" "${PERF_PDF:-$PDF}" "${PERF_OUT:-$SHOTS}" ;;   # timings, not a test
  demo)        node scripts/record-demo.mjs "$URL" public/media ;;   # the landing page's recording, not a test
  *) echo "unknown suite: $SUITE"; exit 2 ;;
esac
