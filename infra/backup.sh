#!/usr/bin/env bash
# Writes a dump of the database to the given directory. VAULT_MASTER_KEY is not in it: keep that elsewhere.
#   infra/backup.sh /var/backups/email-intelligence
set -euo pipefail
target="${1:?usage: $0 <directory>}"
cd "$(dirname "$(readlink -f "$0")")"
umask 077
mkdir -p "$target"
file="$target/eei-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f -- "$file.part"' EXIT
docker compose exec -T postgres pg_dump -U eei -d eei --format=custom > "$file.part"
mv -- "$file.part" "$file"
echo "$file"
