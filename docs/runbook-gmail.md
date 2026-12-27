# Runbook: Gmail ingest

How to connect a Gmail mailbox and run the worker on your own machine or server.
The worker reads new mail, removes personal data locally and stores only the
sanitized result in Postgres.

Not tried yet: real Google (Gmail and Pub/Sub), and a real Ollama model. The automated tests use
stand-ins for both, so how fast a local model handles real mail is unknown.
The steps in Google's console follow Google's documentation as read on 2026-12-26.

## 1. What you need

- Node 24.2 or newer, pnpm 12, Postgres and Redis. CI uses Postgres 18 and Redis 8.
- [Ollama](https://ollama.com) for the local model.
- A Google account that may create a Google Cloud project.

**Do not expose Postgres or Redis to the internet.** Let them listen on
`127.0.0.1` or a private network only, and give both a password on a shared
network. Postgres holds the sanitized mail and the encrypted tokens; anyone who
can write to Redis can queue jobs. The worker needs no inbound port itself.

**Set `maxmemory-policy noeviction` in Redis.** With another policy Redis may
delete keys when memory runs low, and a queued message that loses some of its keys
can get stuck.

## 2. Google Cloud

1. Create a project in the [Google Cloud console](https://console.cloud.google.com/).
2. Enable the **Gmail API** for it.
3. Open **Google Auth platform** and set up the consent screen. Under **Audience**
   choose:
   - **Internal** for a mailbox in your own Google Workspace organization. This is
     the right choice for a company mailbox.
   - **External** for a personal Gmail account. Leave the publishing status on
     **Testing** and add the mailbox's address as a **test user**.
4. Under **Clients**, create a client with application type **Desktop app**. Copy
   its client ID and client secret.

An external app in **Testing** gets refresh tokens that
[expire after 7 days](https://developers.google.com/identity/protocols/oauth2#expiration).
The mailbox then becomes `needs_reauth` every week and has to be connected again.
Internal apps do not have this limit.

For such an app Google shows the warning
["Google hasn't verified this app"](https://support.google.com/cloud/answer/7454865)
before the consent page. That is expected for your own app: check that it shows the
name you gave it, then choose **Continue**, or **Advanced** and **Go to (app name)
(unsafe)**. Turn back if you did not start `mailbox:connect` yourself.

With `GMAIL_ACTIONS=off`, the default, the worker asks only for `gmail.readonly` and
cannot change anything. With `GMAIL_ACTIONS=on` it asks for `gmail.modify`, to add labels,
save drafts and put the morning digest into the inbox. Google's permission would also
allow sending; the worker has no code that sends. After changing the setting, connect the
mailbox again with `pnpm mailbox:connect`.

## 3. Settings

Copy `.env.example` to `.env` in the repository root and fill in:

| Variable | Value |
|---|---|
| `DATABASE_URL` | `postgres://` URL. Use the same login role for migrating and running |
| `REDIS_URL` | `redis://` or `rediss://` URL |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From step 2 |
| `VAULT_MASTER_KEY` | Output of `openssl rand -base64 32` |
| `LLM_SANITIZE` | A model that runs locally, such as `ollama:llama3.2:3b` |
| `ORG_DOMAINS` | Your company's mail domains, separated by commas |
| `BACKFILL_DAYS` | Set `1` for the first try, although `.env.example` says `7`. See [Backfill](#backfill) |
| `PII_DETECTOR_TIMEOUT_MS` | How long each detector may take per 6,000-character chunk of a message, in milliseconds; 20000 (20 seconds) by default |

`PII_DETECTOR_TIMEOUT_MS` matters most for the local model, which can be slow
without a graphics card. A longer message gets the limit once per chunk: about
20,000 characters make 4 chunks, so 80 seconds by default. A message whose last of
five attempts exceeds the limit becomes `needs_review`. At startup the worker tries
each detector on a text of about 3,000 characters with this limit and refuses to
start if it is too slow. A full chunk takes longer than that check, and so do several
messages at once (`INGEST_CONCURRENCY`, 2 by default), so leave a wide margin.

`SYNC_INTERVAL_MS` can stay at its default of 2 minutes. With
[Pub/Sub](#faster-syncs-with-pubsub) keep it below 24 hours (86400000): Gmail's
notifications are renewed after a sync, and they end if that does not happen in time.

Keep a copy of `VAULT_MASTER_KEY` somewhere safe. Without it the stored refresh
tokens and name maps cannot be decrypted, and it cannot be replaced yet. Never
commit `.env`.

## 4. First start

The role that runs the migrations must be allowed to create a role, because they
create `eei_app`, which the row-level security rules use. Create such a role and a
database once, as a Postgres administrator, and use them in `DATABASE_URL`
(`postgres://eei:<password>@127.0.0.1:5432/eei`):

```bash
sudo -u postgres createuser --createrole --pwprompt eei
sudo -u postgres createdb --owner=eei eei
```

Start Redis and Ollama if they are not running as services already, each in its own
terminal:

```bash
redis-server --bind 127.0.0.1 --maxmemory-policy noeviction
ollama serve
```

Then:

```bash
ollama pull llama3.2:3b   # the model named in LLM_SANITIZE
pnpm install
pnpm db:migrate           # again after every update; safe to repeat
pnpm mailbox:connect
pnpm worker
```

`mailbox:connect` prints the address of Google's consent page. Open it in a
browser **on the same computer**, because Google sends the answer to `127.0.0.1`.
Sign in as the mailbox owner and allow access. It waits up to 10 minutes; Ctrl-C
cancels. If you cancel, nothing is stored. When it is done it prints the
mailbox's ID.

`worker` checks the detectors, the database and Redis, and then syncs at once and
every `SYNC_INTERVAL_MS` (2 minutes by default). The first start downloads a
language model of about 135 MB. Ctrl-C or `SIGTERM` lets running jobs finish
before it exits, for at most 2 minutes. Run one worker per database and Redis.

For the first try, set `BACKFILL_DAYS=1` before the mailbox is synced for the first
time, then check the status and [look for leaks](#look-for-leaks). If messages end up as `detector_timeout`, stop the
worker, raise the limit, start it again and run `pnpm mailbox:retry`. Days left out of the
first backfill cannot be added later yet.

## 5. Check the status

```bash
pnpm mailbox:status
```

It prints the state of each mailbox, the time of its last sync and message counts.
It never prints an address or any text.

| Line | Meaning |
|---|---|
| `status active` | The mailbox is being synced |
| `status needs_reauth` | Google no longer accepts the stored token |
| `sanitized` | Messages stored with personal data removed |
| `needs_review` | Messages that could not be sanitized, by reason |
| `pending` | Messages found but not stored yet |

### needs_reauth

The token expired (see the 7 days above), the owner removed the app's access, or
the owner changed their password. Google lists
[further reasons](https://developers.google.com/identity/protocols/oauth2#expiration).
Syncing of this mailbox stops; other mailboxes continue. Run
`pnpm mailbox:connect` again and sign in with the **same** Google account; another
account is added as a second mailbox. The worker can keep running. Messages that
were pending are then stored, and the sync continues where it stopped.

### needs_review

The message could not be sanitized safely, so only its ID and a reason are stored,
never its text. The message itself is still in Gmail. Correct the cause first, then
have the messages processed again:

```bash
pnpm mailbox:retry                # every mailbox
pnpm mailbox:retry <mailbox ID>   # one mailbox; mailbox:status prints the IDs
```

It makes the messages `pending` again and prints how many. The next sync queues them,
so the worker has to be running, but it need not be restarted for this. Sanitized
messages are not touched. Use it after an outage of Ollama, after raising
`PII_DETECTOR_TIMEOUT_MS` (restart the worker for that), or after an update that
improves the detectors or the parser. Without such a change the same messages come back
to `needs_review`.

| Reason | Meaning |
|---|---|
| `detector_failed` | A detector failed on the last of five attempts, for example because Ollama was down |
| `detector_timeout` | A detector exceeded its time limit on the last of five attempts. Raise `PII_DETECTOR_TIMEOUT_MS`, or use a smaller or faster model |
| `tripwire` | Personal data was still found after sanitizing |
| `parse_failed`, `invalid_input` | The message could not be read |
| `internal` | Another failure, such as a job that crashed repeatedly |

### pending does not go down

While Gmail refuses a message or limits the rate, it stays pending and every sync
queues it again. Messages of a `needs_reauth` mailbox also stay pending. A few
pending messages right after new mail are normal.

### Look for leaks

After the first sync, check that nothing of your own address is in the stored text. This
prints **only the number** of suspicious messages, never their text. It looks for the
part of your address before the `@`, as it is and in base64, and for any
percent-encoded `@`:

```bash
read -r -p "Part before the @: " part
psql "<DATABASE_URL>" -At -v part="$part" <<'SQL'
with stored as (select concat_ws(' ', subject, text) as body from messages)
select count(*) from stored
where strpos(lower(body), lower(:'part')) > 0
   or strpos(body, left(encode(convert_to(:'part', 'UTF8'), 'base64'), octet_length(:'part') / 3 * 4)) > 0
   or body ~ '%(25)*40';
SQL
```

It should print `0`. A part that is also a common word, such as `info`, or part of your
company's name gives harmless hits; one shorter than 3 characters matches everything.
Repeat it with your surname. If a hit is not harmless, stop the worker and
report it as a bug, without the text.

## Backfill

`BACKFILL_DAYS` (7 by default) sets how many days of mail from **before**
connecting are read on the first sync. `0` reads only mail that arrives after
connecting. It is used once per mailbox: changing it later does not read older
mail for a mailbox that has already been synced. Spam, trash, drafts, chats and
promotions are skipped. A message is judged once, when the worker first sees it: mail that
is moved from Spam or Promotions to the inbox later is not picked up.

## Faster syncs with Pub/Sub

Optional. Without it the worker polls every `SYNC_INTERVAL_MS`. With it, Gmail also
announces changes on a Google Cloud Pub/Sub topic, and the worker syncs that mailbox
right away. The worker **pulls** the notifications, so it still needs no inbound port.
Polling continues in any case, because Google may delay or drop notifications.

This has **not been tried against real Google yet**. The commands follow Google's
documentation. Use the same project as the OAuth client:

```bash
gcloud services enable pubsub.googleapis.com
gcloud pubsub topics create gmail-changes

# Lets Gmail publish to the topic
gcloud pubsub topics add-iam-policy-binding gmail-changes \
  --member=serviceAccount:gmail-api-push@system.gserviceaccount.com \
  --role=roles/pubsub.publisher

# A pull subscription, which is the default type
gcloud pubsub subscriptions create gmail-changes-worker --topic=gmail-changes \
  --min-retry-delay=10s --expiration-period=never

# Lets the worker's account read it
gcloud pubsub subscriptions add-iam-policy-binding gmail-changes-worker \
  --member=serviceAccount:<worker account> --role=roles/pubsub.subscriber
```

If granting Gmail's publish right is refused, your organization may restrict sharing to its own
domains; Gmail's service account then needs an exception.

Set both variables in `.env`, as full names:

```bash
PUBSUB_TOPIC=projects/<project>/topics/gmail-changes
PUBSUB_SUBSCRIPTION=projects/<project>/subscriptions/gmail-changes-worker
```

**Credentials.** The worker reads Pub/Sub with Google's
[application default credentials](https://cloud.google.com/docs/authentication/application-default-credentials),
not with the mailbox's sign-in. On Google Cloud, attach the service account to the
machine. Elsewhere, set `GOOGLE_APPLICATION_CREDENTIALS` to the path of a credentials
file outside the repository, or run `gcloud auth application-default login` for a try
on your own computer.

**Notifications contain the mailbox's address.** They stay in Pub/Sub until the worker
has handled them, for at most 7 days by default. The worker never logs the address or
puts it into Redis.

**Does it work?** After a start the log shows `"job":"watch"` with `watching` for each
mailbox. Gmail then sends a first notification at once. Send a mail to the mailbox: a
`"job":"sync"` line should follow within seconds instead of at the next poll. A watch
ends after 7 days, so the worker renews it daily; after a failure it tries again an
hour later.

| Log line | Meaning |
|---|---|
| `watch`, `failed`, `fetch_failed` | Gmail refused the watch. Check the topic's full name and the publish right |
| `push`, `subscription_error`, `not_found` | The subscription does not exist |
| `push`, `subscription_error`, `permission_denied` or `unauthenticated` | The worker's account may not read the subscription |
| `push`, `subscription_error`, `pubsub_failed` | Another failure; right after a start, usually missing credentials |
| `push`, `subscription_closed` | Pub/Sub's library has given up, and notifications are off until the worker restarts |
| `push`, `ignored`, `unknown_mailbox` | A notification for a mailbox that is not connected or is `needs_reauth` |

The library retries short network problems by itself. After a permanent error, such as a
missing subscription or permission, it stops: correct the cause and **restart the
worker**. The same happens if Google cannot be reached for the first minutes after a
start. Polling continues meanwhile, so no mail is missed.

To turn it off, empty both variables and restart. Notifications that Gmail still sends
stop within 7 days.

## When it does not start

| Message | What to do |
|---|---|
| `Invalid configuration: ...` | Correct the named variables in `.env` |
| `LLM_SANITIZE must name a model that runs locally.` | Use an `ollama:` model and a local `OLLAMA_BASE_URL` |
| `Detector "contextual" failed its startup check.` | Start Ollama and pull the model. If both are done, the model returned output that is not valid: try again, or use another model |
| `Detector "ner" failed its startup check.` | Check the network for the first download, and that `EEI_MODEL_CACHE` is writable |
| `Detector "contextual" is too slow for mail of normal length...` | Raise `PII_DETECTOR_TIMEOUT_MS`, or use a smaller or faster model |
| `The database is not migrated.` | `pnpm db:migrate` |
| `DATABASE_URL must log in as the role that owns the tables...` | Use the role that ran the migrations |
| `Redis cannot be used.` | Start Redis and check `REDIS_URL` |

If Redis loses its data while the worker runs, there is nothing to do: the worker
checks its sync schedule every `SYNC_INTERVAL_MS`, restores it if it is gone, and
logs `schedule_restored`. No mail is lost, because the list of unfinished
messages is in Postgres.
