#!/usr/bin/env bash
# Walks through the API against a running server (default http://localhost:3000).
#
#   BASE_URL=http://localhost:3000 ./examples/curl.sh
#
# Needs only bash and curl. Exits non-zero as soon as a status is not the expected one.
#
# Re-runs: the idempotency keys get a per-run suffix, so a second run does not replay
# the first run's stored reply. The last step cancels the second booking, so the
# 09:00 slot is free again for the next run. If the slot is already taken by some
# other booking, step 2 fails with 409; truncate appointment and idempotency_key first.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required but was not found on PATH" >&2
  exit 1
fi

CUSTOMER_ID=60000000-0000-4000-8000-000000000001
VEHICLE_ID=70000000-0000-4000-8000-000000000001
DEALERSHIP_ID=10000000-0000-4000-8000-000000000001
OIL_SERVICE_ID=50000000-0000-4000-8000-000000000001
START_AT=2026-11-28T09:00:00.000Z

RUN_ID="$(date +%s)-$$"
FIRST_KEY="curl-example-${RUN_ID}-1"
SECOND_KEY="curl-example-${RUN_ID}-2"

BOOKING="{\"customerId\":\"${CUSTOMER_ID}\",\"vehicleId\":\"${VEHICLE_ID}\",\"dealershipId\":\"${DEALERSHIP_ID}\",\"serviceTypeId\":\"${OIL_SERVICE_ID}\",\"startAt\":\"${START_AT}\"}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

STATUS=""
BODY=""

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# call EXPECTED_STATUS METHOD PATH [curl options...]
call() {
  local expected=$1 method=$2 path=$3
  shift 3
  STATUS="$(curl -sS -o "$TMP_DIR/body" -w '%{http_code}' -X "$method" "${BASE_URL}${path}" "$@")" || fail "could not reach ${BASE_URL}${path}"
  BODY="$(cat "$TMP_DIR/body")"
  echo "$method $path -> $STATUS"
  echo "$BODY"
  [[ "$STATUS" == "$expected" ]] || fail "expected $expected from $method $path, got $STATUS"
}

book() {
  call 201 POST /appointments \
    -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $1" \
    --data "$BOOKING"
}

get_appointment() {
  call 200 GET "/appointments/$1" -H "X-Customer-Id: ${CUSTOMER_ID}"
}

cancel_appointment() {
  call 200 POST "/appointments/$1/cancel" \
    -H 'Content-Type: application/json' \
    -H "X-Customer-Id: ${CUSTOMER_ID}"
}

appointment_id() {
  sed -n 's/^{"id":"\([0-9a-f-]*\)".*/\1/p' <<<"$BODY"
}

expect_status() {
  [[ "$BODY" == *"\"status\":\"$1\""* ]] || fail "expected appointment status $1"
}

section() {
  echo
  echo "== $* =="
}

section "1. Health and readiness"
call 200 GET /health
call 200 GET /ready

section "2. Book oil service at dealership A, ${START_AT} (Idempotency-Key: ${FIRST_KEY})"
book "$FIRST_KEY"
FIRST_BODY="$BODY"
FIRST_ID="$(appointment_id)"
[[ -n "$FIRST_ID" ]] || fail "no appointment id in the booking reply"
expect_status CONFIRMED

section "3. Repeat the same request with the same key"
book "$FIRST_KEY"
[[ "$BODY" == "$FIRST_BODY" ]] || fail "the replay body differs from the original body"
echo "Replay body is identical to the original."

section "4. Get appointment ${FIRST_ID}"
get_appointment "$FIRST_ID"
expect_status CONFIRMED

section "5. Cancel appointment ${FIRST_ID}, then get it again"
cancel_appointment "$FIRST_ID"
expect_status CANCELLED
get_appointment "$FIRST_ID"
expect_status CANCELLED

section "6. Book the same slot again with a new key (Idempotency-Key: ${SECOND_KEY})"
book "$SECOND_KEY"
SECOND_ID="$(appointment_id)"
[[ -n "$SECOND_ID" ]] || fail "no appointment id in the booking reply"
[[ "$SECOND_ID" != "$FIRST_ID" ]] || fail "the new booking reused the old appointment id"
expect_status CONFIRMED

section "7. Clean up: cancel ${SECOND_ID} so the slot is free for the next run"
cancel_appointment "$SECOND_ID"
expect_status CANCELLED

echo
echo "All steps returned the expected status."
