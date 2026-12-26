#!/usr/bin/env bash
# Runs a command against a throwaway Postgres and Redis, then removes both.
#   scripts/with-test-services.sh pnpm test
set -euo pipefail

readonly PG_PORT=55432
readonly REDIS_PORT=56379

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <command> [args...]" >&2
  exit 2
fi

port_taken() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

for port in "$PG_PORT" "$REDIS_PORT"; do
  if port_taken "$port"; then
    echo "port $port is already in use" >&2
    exit 1
  fi
done

pg_bin="$(pg_config --bindir)"
dir="$(mktemp -d)"
pg_pid=""
redis_pid=""

cleanup() {
  # SIGINT is Postgres's "fast" shutdown: it does not wait for clients to leave.
  if [ -n "$pg_pid" ]; then kill -INT "$pg_pid" 2>/dev/null || true; fi
  if [ -n "$redis_pid" ]; then kill -TERM "$redis_pid" 2>/dev/null || true; fi
  if [ -n "$pg_pid" ]; then wait "$pg_pid" 2>/dev/null || true; fi
  if [ -n "$redis_pid" ]; then wait "$redis_pid" 2>/dev/null || true; fi
  rm -rf -- "$dir"
}
trap cleanup EXIT

redis-server --bind 127.0.0.1 --port "$REDIS_PORT" --dir "$dir" --save "" --appendonly no \
  >"$dir/redis.log" 2>&1 &
redis_pid=$!

if ! "$pg_bin/initdb" -D "$dir/pg" -U postgres -A trust -E UTF8 --no-locale --no-sync \
  >"$dir/initdb.log" 2>&1; then
  cat "$dir/initdb.log" >&2
  exit 1
fi
# No unix socket and no fsync: only TCP on loopback, and the data is thrown away.
"$pg_bin/postgres" -D "$dir/pg" -p "$PG_PORT" -c listen_addresses=127.0.0.1 \
  -c unix_socket_directories= -c fsync=off >"$dir/postgres.log" 2>&1 &
pg_pid=$!

# wait_ready <name> <pid> <log> <probe...>: fails if the process dies or never answers.
wait_ready() {
  local name="$1" pid="$2" log="$3"
  shift 3
  for _ in $(seq 1 150); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 0.1
  done
  echo "$name did not start" >&2
  cat "$log" >&2
  return 1
}
wait_ready postgres "$pg_pid" "$dir/postgres.log" "$pg_bin/pg_isready" -h 127.0.0.1 -p "$PG_PORT" -U postgres
wait_ready redis "$redis_pid" "$dir/redis.log" redis-cli -h 127.0.0.1 -p "$REDIS_PORT" ping

export EEI_TEST_DATABASE_URL="postgres://postgres@127.0.0.1:$PG_PORT/postgres"
export EEI_TEST_REDIS_URL="redis://127.0.0.1:$REDIS_PORT"

"$@"
