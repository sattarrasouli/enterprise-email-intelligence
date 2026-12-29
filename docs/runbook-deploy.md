# Runbook: run it on a server

For one company on one Linux server. Everything runs in containers; only the dashboard has a port.

## What you need

- A server with 4 or more CPU cores, 16 GB of memory and 40 GB of disk. No graphics card.
- Docker with the Compose plugin, and `git`.
- An HTTPS address for the dashboard, such as `https://mail.company.com`, ending at a proxy you already have. It may be reachable only inside your network.
- Outgoing HTTPS to Google and, if you use a cloud model, to its provider. Nothing has to reach the server from the internet.

## 1. Google

In the Google Cloud console, in a project of the company:

1. Enable the **Gmail API**.
2. **OAuth consent screen:** choose **Internal**. Only people of your Google Workspace can then sign in, and Google does not have to verify the app. For a private Gmail account choose External and add yourself as a test user; Google then ends access after 7 days, so mailboxes have to be connected again each week.
3. **Credentials:** create an OAuth client of type **Web application**. Add one redirect address: your dashboard's address followed by `/api/auth/callback`.

## 2. Settings

```bash
git clone <repository> email-intelligence && cd email-intelligence/infra
cp .env.example .env && chmod 600 .env
openssl rand -hex 24      # POSTGRES_PASSWORD
openssl rand -base64 32   # VAULT_MASTER_KEY
```

Fill in `.env`. **Keep a copy of `VAULT_MASTER_KEY` outside the server, and not next to the backups.** Without it neither hidden values nor Gmail access can be recovered.

Choose the models: `LLM_ANALYZE` and `LLM_DRAFT` only ever see sanitized text. If no mail text may leave the company even so, use `ollama:<model>` for both. DeepSeek's API is run from China; some companies rule that out.

`LLM_CHOICES` lists the models that admins may switch to in the dashboard. Mail that cannot be sanitized is never shown to a cloud model; if the chosen reading model runs here (`ollama:`), it sorts such mail too, without storing any of its text.

To follow single steps, set `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS` to an OpenTelemetry server, for example your own Langfuse. It gets IDs, codes, timings and token counts, never text.

## 3. Start

```bash
docker compose build
docker compose up -d
docker compose run --rm worker node dist/cli.js user:add you@company.com
```

The first start downloads about 2 GB of models. The worker starts once they are there.

Send your proxy's traffic for the dashboard's address to `127.0.0.1:3000`. Then open it, sign in, and connect your mailbox. Invite others under **People**; no message is sent to them, so tell them the address.

Check it:

```bash
docker compose ps                                                # everything "healthy" or "running"
docker compose logs worker --tail 50                             # codes and IDs only, never mail
docker compose run --rm worker node dist/cli.js mailbox:status   # counts per mailbox
```

## Daily running

| Task | How |
|---|---|
| Back up | `infra/backup.sh /var/backups/email-intelligence`, for example nightly from cron. Copy the files elsewhere. |
| Restore | `infra/restore.sh <file>`, then `docker compose up -d` |
| Upgrade | Back up, `git pull`, `docker compose build`, `docker compose up -d`. The tables are updated before the new version starts. |
| Go back | Check out the earlier version, build, and restore the backup made before the upgrade |
| Process failed mail again | `docker compose run --rm worker node dist/cli.js mailbox:retry` |
| Stop | `docker compose stop` |

Real values are deleted 30 days after the last message of a conversation. Owners and admins change this under **Settings**. Backups still hold older ones, so delete backups on the same schedule.

## Change the master key

```bash
infra/backup.sh /var/backups/email-intelligence && cd infra
docker compose stop api worker
NEW=$(openssl rand -base64 32)
docker compose run --rm -e NEW_VAULT_MASTER_KEY="$NEW" worker node dist/cli.js vault:rotate
echo "$NEW"    # put this in .env as VAULT_MASTER_KEY, and in your safe copy
docker compose up -d
```

Backups made before this need the old key.

## Change other secrets

- **Google client secret:** add a second secret in the console, put it in `.env`, run `docker compose up -d`, then delete the first. A new client *ID* means that every mailbox has to be connected again.
- **`POSTGRES_PASSWORD`:** `docker compose exec postgres psql -U eei -c '\password'`, then change `.env` and run `docker compose up -d`.

## When something is wrong

| What you see | What to do |
|---|---|
| Google says `redirect_uri_mismatch` | The redirect address in the console must be exactly `WEB_URL` plus `/api/auth/callback` |
| "This Google account has no access yet" | Invite exactly this address under People, or run `user:add` for the first owner |
| Every button fails, reading works | `WEB_URL` is not the address in the browser |
| A mailbox "has to be connected again" | Its owner took back access, changed their password, or the Google app is in test mode. They press Connect a mailbox. |
| Messages stay "Not analyzed yet" | `LLM_ANALYZE` is empty, or the provider refuses: look for `llm_failed` in the worker's log |
| No labels or drafts | `GMAIL_ACTIONS=on` has to be set *before* a mailbox is connected. Connect it again. |
| The worker stops with `Detector ... too slow` | Raise `PII_DETECTOR_TIMEOUT_MS`, or use a smaller `LLM_SANITIZE` model |

More messages of the worker are explained in the [Gmail runbook](runbook-gmail.md).
