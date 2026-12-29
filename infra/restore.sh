#!/usr/bin/env bash
# Replaces the database with a dump made by backup.sh. Everything stored since then is lost.
#   infra/restore.sh <file>
set -euo pipefail
file="$(readlink -f "${1:?usage: $0 <file>}")"
[ -r "$file" ] || { echo "cannot read $file" >&2; exit 1; }
cd "$(dirname "$(readlink -f "$0")")"
read -r -p "This replaces the whole database. Type restore to go on: " answer
[ "$answer" = restore ] || { echo "Nothing was changed."; exit 1; }
docker compose stop web api worker
docker compose up -d --wait postgres
docker compose exec -T postgres psql -U eei -d postgres -v ON_ERROR_STOP=1 \
  -c 'drop database if exists eei with (force)' -c 'create database eei' \
  -c "do \$\$ begin if not exists (select from pg_roles where rolname = 'eei_app') then create role eei_app nologin; end if; end \$\$" \
  -c 'grant eei_app to eei'
docker compose exec -T postgres pg_restore -U eei -d eei --exit-on-error < "$file"
echo "Restored. Start everything again with: docker compose up -d"
