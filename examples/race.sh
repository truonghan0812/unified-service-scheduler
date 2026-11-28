#!/usr/bin/env bash
# Fires concurrent bookings against a running server (default http://localhost:3000)
# to show that the last slot is never double-booked and that a repeated key is safe.
#
#   BASE_URL=http://localhost:3000 ./examples/race.sh
#
# Needs only bash and curl. Exits non-zero if any reply is not the expected one.
#
# Dealership B has one bay and one oil technician, so only one oil change fits a slot.
#   1. Three different bookings race for 13:00: exactly one 201, two 409 NO_CAPACITY.
#   2. The same booking with the same Idempotency-Key is sent twice at once for 15:00:
#      both 201 with the same appointment and byte-identical bodies.
#   3. Every appointment the script created is cancelled, also when a check fails,
#      so the slots are free for the next run.
#
# Re-runs: the idempotency keys get a per-run suffix. If the slots are already taken by
# other bookings, step 1 fails; truncate appointment and idempotency_key first.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required but was not found on PATH" >&2
  exit 1
fi

CUSTOMER_1=60000000-0000-4000-8000-000000000001
CUSTOMER_2=60000000-0000-4000-8000-000000000002
VEHICLE_1=70000000-0000-4000-8000-000000000001
VEHICLE_2=70000000-0000-4000-8000-000000000002
VEHICLE_3=70000000-0000-4000-8000-000000000003
DEALERSHIP_B=10000000-0000-4000-8000-000000000002
OIL_SERVICE_ID=50000000-0000-4000-8000-000000000001
RACE_START_AT=2026-11-28T13:00:00.000Z
REPLAY_START_AT=2026-11-28T15:00:00.000Z

RUN_ID="$(date +%s)-$$"

TMP_DIR="$(mktemp -d)"

# "appointmentId customerId" for every booking still to be cancelled.
CREATED=()

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

booking() {
  echo "{\"customerId\":\"$1\",\"vehicleId\":\"$2\",\"dealershipId\":\"${DEALERSHIP_B}\",\"serviceTypeId\":\"${OIL_SERVICE_ID}\",\"startAt\":\"$3\"}"
}

# fire NAME IDEMPOTENCY_KEY BODY: one POST /appointments, reply saved as NAME.status / NAME.body
fire() {
  local name=$1 key=$2 body=$3
  curl -sS -o "$TMP_DIR/$name.body" -w '%{http_code}' -X POST "${BASE_URL}/appointments" \
    -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $key" \
    --data "$body" >"$TMP_DIR/$name.status" 2>"$TMP_DIR/$name.err" ||
    echo 000 >"$TMP_DIR/$name.status"
}

status_of() {
  cat "$TMP_DIR/$1.status"
}

body_of() {
  cat "$TMP_DIR/$1.body" 2>/dev/null || true
}

show() {
  echo "POST /appointments [$1] -> $(status_of "$1")"
  echo "$(body_of "$1")"
  if [[ "$(status_of "$1")" == 000 ]]; then
    cat "$TMP_DIR/$1.err" >&2
  fi
}

appointment_id() {
  sed -n 's/^{"id":"\([0-9a-f-]*\)".*/\1/p' <<<"$1"
}

remember() {
  local id=$1 customer=$2 entry
  for entry in ${CREATED[@]+"${CREATED[@]}"}; do
    [[ "$entry" == "$id $customer" ]] && return 0
  done
  CREATED+=("$id $customer")
}

# cancel_all: cancels every remembered booking, prints each reply, returns 1 if any is not 200
cancel_all() {
  local entry id customer status rc=0
  for entry in ${CREATED[@]+"${CREATED[@]}"}; do
    id="${entry% *}"
    customer="${entry#* }"
    status="$(curl -sS -o "$TMP_DIR/cancel.body" -w '%{http_code}' -X POST "${BASE_URL}/appointments/${id}/cancel" \
      -H 'Content-Type: application/json' \
      -H "X-Customer-Id: ${customer}")" || status=000
    echo "POST /appointments/${id}/cancel -> $status"
    cat "$TMP_DIR/cancel.body" 2>/dev/null && echo
    if [[ "$status" != 200 ]]; then
      echo "cancel of ${id} returned $status, expected 200" >&2
      rc=1
    fi
  done
  CREATED=()
  return $rc
}

on_exit() {
  local rc=$?
  if ((${#CREATED[@]} > 0)); then
    echo
    echo "== Cleanup after failure: cancel the bookings made so far =="
    cancel_all || rc=1
  fi
  rm -rf "$TMP_DIR"
  exit $rc
}

trap on_exit EXIT

section() {
  echo
  echo "== $* =="
}

section "0. Readiness"
READY="$(curl -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/ready")" || fail "could not reach ${BASE_URL}/ready"
echo "GET /ready -> $READY"
[[ "$READY" == 200 ]] || fail "expected 200 from GET /ready, got $READY"

section "1. Three bookings race for the last slot at dealership B, ${RACE_START_AT}"
NAMES=(a b c)
VEHICLES=("$VEHICLE_1" "$VEHICLE_2" "$VEHICLE_3")
CUSTOMERS=("$CUSTOMER_1" "$CUSTOMER_1" "$CUSTOMER_2")
for i in 0 1 2; do
  echo "[${NAMES[$i]}] vehicle ${VEHICLES[$i]}, customer ${CUSTOMERS[$i]}, Idempotency-Key race-${RUN_ID}-${NAMES[$i]}"
done
for i in 0 1 2; do
  fire "${NAMES[$i]}" "race-${RUN_ID}-${NAMES[$i]}" "$(booking "${CUSTOMERS[$i]}" "${VEHICLES[$i]}" "$RACE_START_AT")" &
done
wait

CONFIRMED=0
NO_CAPACITY=0
OTHER=0
WINNER=""
for i in 0 1 2; do
  name=${NAMES[$i]}
  show "$name"
  status="$(status_of "$name")"
  body="$(body_of "$name")"
  if [[ "$status" == 201 ]]; then
    CONFIRMED=$((CONFIRMED + 1))
    id="$(appointment_id "$body")"
    [[ -n "$id" ]] || fail "no appointment id in the 201 reply for [$name]"
    remember "$id" "${CUSTOMERS[$i]}"
    WINNER="[$name] vehicle ${VEHICLES[$i]}"
  elif [[ "$status" == 409 && "$body" == *"\"code\":\"NO_CAPACITY\""* ]]; then
    NO_CAPACITY=$((NO_CAPACITY + 1))
  else
    OTHER=$((OTHER + 1))
  fi
done

echo "Result: ${CONFIRMED} x 201, ${NO_CAPACITY} x 409 NO_CAPACITY, ${OTHER} x other"
((CONFIRMED <= 1)) || fail "DOUBLE BOOKING: ${CONFIRMED} bookings were confirmed for one bay and one technician"
((CONFIRMED == 1 && NO_CAPACITY == 2 && OTHER == 0)) ||
  fail "expected exactly one 201 and two 409 NO_CAPACITY"
echo "Winner: ${WINNER}"

section "2. The same booking with the same key twice at once, ${REPLAY_START_AT}"
REPLAY_KEY="race-${RUN_ID}-same"
REPLAY_BODY="$(booking "$CUSTOMER_1" "$VEHICLE_1" "$REPLAY_START_AT")"
echo "vehicle ${VEHICLE_1}, customer ${CUSTOMER_1}, Idempotency-Key ${REPLAY_KEY} (both requests)"
fire first "$REPLAY_KEY" "$REPLAY_BODY" &
fire second "$REPLAY_KEY" "$REPLAY_BODY" &
wait

for name in first second; do
  show "$name"
  if [[ "$(status_of "$name")" == 201 ]]; then
    id="$(appointment_id "$(body_of "$name")")"
    [[ -n "$id" ]] && remember "$id" "$CUSTOMER_1"
  fi
done
for name in first second; do
  [[ "$(status_of "$name")" == 201 ]] || fail "expected 201 from [$name], got $(status_of "$name")"
done
FIRST_ID="$(appointment_id "$(body_of first)")"
SECOND_ID="$(appointment_id "$(body_of second)")"
[[ -n "$FIRST_ID" ]] || fail "no appointment id in the booking reply"
[[ "$FIRST_ID" == "$SECOND_ID" ]] || fail "same key created two appointments: ${FIRST_ID} and ${SECOND_ID}"
cmp -s "$TMP_DIR/first.body" "$TMP_DIR/second.body" || fail "the two reply bodies differ"
echo "Both replies are 201 for appointment ${FIRST_ID} with byte-identical bodies."

section "3. Clean up: cancel every appointment this run created"
cancel_all || fail "cleanup did not cancel every appointment"

echo
echo "All race checks returned the expected result."
echo "Hint: 'docker compose logs api' shows the matching 'booking outcome' lines (confirmed / conflict / idempotent_replay)."
