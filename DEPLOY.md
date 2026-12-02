# Deploying NerKyot to chat.heineraboka.site

Everything runs in Docker behind Caddy, the same shape as the gateway.

---

## 1. DNS

Point the name at the server, then confirm it resolves before touching Caddy —
Caddy can't issue a certificate for a name that doesn't reach it.

```
A    chat.heineraboka.site    <server IP>
```

```bash
dig +short chat.heineraboka.site   # should print the server IP
```

## 2. Get the code onto the server

```bash
git clone https://github.com/Hner123/ner-AI && cd ner-AI
```

Docker must be installed and running on the server. The app publishes port
3000 on loopback by default — check whether that's free:

```bash
sudo ss -lptn 'sport = :3000'
```

If something already has it, pick another host port (the app still listens on
3000 *inside* the container — only the host side moves):

```bash
echo "APP_PORT=3080" > .env
```

That file is read by Docker Compose itself, which is why this one value lives
in `.env` rather than `.env.docker`. Whatever you choose has to match the port
in your Caddy block.

## 3. Configure

```bash
cp .env.docker.example .env.docker
nano .env.docker
```

Fill in, in this order:

Generate the two secrets first (`openssl` is on every server; Node isn't,
since everything here runs in containers):

```bash
echo "AUTH_SECRET=$(openssl rand -base64 32)"
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
```

`openssl rand -hex` for the database password on purpose: that value also goes
*inside* `DATABASE_URL`, and base64 can emit `/` `+` `=`, which would break the
URL and produce a confusing authentication failure.

| Value | Notes |
|---|---|
| `POSTGRES_PASSWORD` | paste the **same** value into `DATABASE_URL` too |
| `AUTH_SECRET` | **generate a fresh one** — never reuse the development value |
| `AUTH_URL` | your public `https://…` address, no trailing slash (see below) |
| `GDS_GATEWAY_KEY` | a `gds_live_…` key from the gateway dashboard |
| `ALLOWED_MODELS` | must be a subset of that key's `model_whitelist` |

`AUTH_URL` matters because the container never sees your domain — Caddy
forwards it a request for `localhost:3000`. Without it, Auth.js builds
absolute URLs against that, and anything it redirects lands the browser on
`https://localhost:3000`, which is nothing at all on a phone. Check it with:

```bash
curl -s https://your-domain/api/auth/csrf -c /tmp/j >/dev/null && \
curl -s -b /tmp/j -X POST https://your-domain/api/auth/signout \
  -H 'X-Auth-Return-Redirect: 1' \
  --data-urlencode "csrfToken=$(curl -s -b /tmp/j https://your-domain/api/auth/csrf | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/')" \
  --data-urlencode 'callbackUrl=/login'
```

It should print your own domain. If it prints `localhost:3000`, `AUTH_URL`
isn't reaching the container — check it's in `.env.docker` and that you
recreated the container (`docker compose up -d`), not just restarted it.

## 4. Start it

```bash
docker compose up -d --build
docker compose exec ner-ai npx prisma migrate deploy
```

## 5. Put Caddy in front

Add the block from [Caddyfile.example](Caddyfile.example) to your Caddyfile,
then reload. **`flush_interval -1` is required** — without it Caddy buffers the
response and streamed replies arrive all at once, seconds late, looking like
the app has frozen. (Same setting the gateway needs, same reason.)

```bash
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy          # or: docker compose exec caddy caddy reload ...
```

## 6. Create your account

There is no signup page — accounts only exist because an admin makes them.

```bash
docker compose exec ner-ai npm run create-user -- you@gds.ph "a-strong-password" "Your Name" --admin
```

Then sign in at <https://chat.heineraboka.site> and add everyone else from
**Settings** (the gear in the sidebar).

## 7. Check it actually works

```bash
curl -I https://chat.heineraboka.site/login     # 200, and https
docker compose logs -f ner-ai
```

In the browser: sign in, send a message, and confirm the reply **streams in
word by word**. If it appears all at once after a pause, `flush_interval -1`
isn't applied.

---

## Feishu account linking (optional)

Create a custom app in the [Feishu developer console](https://open.feishu.cn).
Under the app's **Security Settings**, add this redirect URL, replacing the
domain with yours:

```text
https://<your-domain>/api/feishu/link/callback
```

It must match exactly. Make the app available to your organization's members
and publish it.

Put `FEISHU_APP_ID` and `FEISHU_APP_SECRET` in `.env.docker`, never in git or
chat. Set `FEISHU_TENANT_KEY` too if linking should be restricted to your
organization's tenant. `AUTH_URL` is required and must be your public origin
(for example, `https://chat.heineraboka.site`); it determines the callback URL.

Rebuild and apply the migration:

```bash
docker compose up -d --build
docker compose exec ner-ai npx prisma migrate deploy
```

Signed-in users can open **Settings** and choose **Link Feishu account**.
They'll be sent to Feishu to scan its QR code with the Feishu app, or sign in,
then approve. Settings also lets them unlink. This links an identity to an
existing account; it doesn't add sign-in with Feishu.

To turn it off, empty `FEISHU_APP_ID` and `FEISHU_APP_SECRET` in `.env.docker`
and recreate the container with `docker compose up -d --force-recreate`.
The Settings section disappears; existing links stay in the table.

**Rollback.** Redeploying the previous image is safe with the extra table left
in place. To remove it fully, first take a database backup, then run
`DROP TABLE "FeishuAccount";` and delete only the row for
`20261202090000_add_feishu_account` from `_prisma_migrations`. This erases all
Feishu links; do it only after rolling back the code that uses the table.

## Feishu bots (optional)

Each person can create a Feishu bot that answers through their Chatbot account.
Messages and answers appear as normal conversations, and tokens count toward
that person's usage. This is separate from linking a Feishu identity above.

Generate the encryption key on the server:

```bash
openssl rand -base64 32
```

Put the result in `FEISHU_BOT_ENC_KEY` in `.env.docker`, never in git or chat.
Back it up securely alongside your database backup. Changing or losing this
key orphans every stored bot: their encrypted secrets can no longer be read.

Rebuild and apply the migration:

```bash
docker compose up -d --build
docker compose exec ner-ai npx prisma migrate deploy
```

The worker retries if the tables aren't there yet. Run exactly one
`feishu-worker` replica. It holds one long connection per bot; the web app
only runs on requests. Feishu sends each event to one connection per app, and
the worker's ordering and in-memory rate limits assume a single process.

In **Settings**, choose **Create my Feishu bot**, scan the QR code, and name
the bot. Then message it in Feishu. Send `/new` to start a fresh conversation.
Removing a bot in Settings stops its connection within about 5 seconds; it
does **not** delete the bot inside Feishu.

Owners can set personal **Instructions** (up to 4000 characters) and view or
delete **Memory** in the Feishu bot card in Settings. Changes apply to the next
message. The bot can remember short facts (up to 300 characters each, 50 per
account). In Feishu, use `/memory` to list them, `/forget <n>` to delete one,
`/forget all` to clear them, and `/help` for commands. `/new` clears the
conversation, not memory; memories also survive removing and recreating a bot.
Instructions belong to the bot and are removed with it. Memories live in the
database and are included in database backups. This release requires
`prisma migrate deploy` to apply `20261202150000_add_bot_instructions_memory`
before running the updated web app and worker.

Only the owner can use their bot, in private chats, with text messages.
Each bot accepts up to 30 messages per rolling hour and queues up to five
waiting messages. All bots share the same gateway key and budget as web chat.
The in-memory limits reset when the worker restarts. Text-message deduplication
uses saved message IDs (including `/new`); deleting those conversations also
deletes that protection. Notices for unsupported, busy or rate-limited messages
are deduplicated in memory for up to 24 hours, subject to a 10,000-ID cap per bot.
After a crash or failed send, a saved turn isn't automatically replayed to
Feishu; send a new message to try again. Answers over five 4,000-character
parts are truncated in Feishu; the full answer stays in Chatbot.

Check the worker:

```bash
docker compose logs -f feishu-worker
```

Logs contain app IDs and fixed reason codes, never message text or secrets.
With no key configured the worker logs that it is disabled and stays idle.
To turn the feature off, empty `FEISHU_BOT_ENC_KEY` in `.env.docker` and run
`docker compose up -d --force-recreate`. To pause answering only, leaving
Settings available, run `docker compose stop feishu-worker`; resume with
`docker compose start feishu-worker`.

**Rollback.** Stop `feishu-worker` before redeploying the previous image.
The extra tables and nullable `"FeishuBot"."instructions"` column can safely
stay in place. To remove only instructions and memory after rolling back the
code, take a database backup, drop `"BotMemory"` and the `"instructions"` column
from `"FeishuBot"`, and remove only `20261202150000_add_bot_instructions_memory`
from `_prisma_migrations`. This erases instructions and saved memories.
For full bot removal, also drop `"FeishuBotSetup"` and `"FeishuBot"` and delete
the `20261202120000_add_feishu_bot` migration row. This additionally erases all
stored bot credentials and pending setups.

## Before you share the link

- [ ] `AUTH_SECRET` is new, not the development value.
- [ ] `FEISHU_APP_SECRET`, if configured, is only in `.env.docker`, never in git or chat.
- [ ] `FEISHU_BOT_ENC_KEY`, if configured, is only in `.env.docker`, never in git or chat, and is backed up securely.
- [ ] `POSTGRES_PASSWORD` is long and random, and matches inside `DATABASE_URL`.
- [ ] No account is still using a password that was typed into a chat window or
      a shared doc — including the first admin. Change it from Settings.
- [ ] `docker compose ps` shows port `127.0.0.1:3000`, **not** `0.0.0.0:3000`.
      If it's on `0.0.0.0`, the app is reachable over plain HTTP on the
      server's IP, bypassing TLS entirely.
- [ ] `.env.docker` is not in git (`git check-ignore .env.docker` prints it).

## Ongoing

**Everyone shares one gateway key.** Its token budget, daily cap and rate
limit apply to all users combined — one person can exhaust the quota for
everyone. Settings shows tokens per user so you can see who's consuming what.
Anyone with an account can spend from that budget, so only create accounts for
people you'd hand the key to.

**Backups run themselves.** The database holds every account and conversation
and lives in the `pgdata` volume — nothing else does. The `backup` service in
the compose stack dumps it every 24h into `./backups/` and prunes anything
older than 7 days. It takes one immediately on startup (so a broken setup
shows up at deploy time, not at 3am), skips that if a dump under an hour old
already exists, and retries in 15 minutes rather than a full day if an attempt
fails. Tune with `BACKUP_KEEP_DAYS`, `BACKUP_INTERVAL_SECONDS` and
`BACKUP_RETRY_SECONDS` in `.env.docker`.

Check on it:

```bash
docker compose logs backup | tail    # what it's been doing
ls -lh backups/                      # what it has
```

**Copy them off the server.** A backup that only exists on the machine it's
protecting is not a backup — if that disk dies, both go together. Pull them
down periodically:

```bash
scp 'you@your-server:~/ner-AI/backups/*.sql.gz' ./
```

Dumps contain every message and every password hash, so keep them somewhere
you'd be comfortable keeping the database itself. `./backups/` is gitignored.

**Restore.** Verify a backup restores *before* you need it — into a scratch
database, so the live one is untouched:

```bash
docker compose exec postgres createdb -U ner_ai restore_test
gunzip -c backups/nerkyot-YYYYMMDD-HHMMSS.sql.gz | docker compose exec -T postgres psql -U ner_ai -d restore_test
docker compose exec postgres psql -U ner_ai -d restore_test -c 'SELECT count(*) FROM "Message";'
docker compose exec postgres dropdb -U ner_ai restore_test
```

To restore for real, over the live database:

```bash
docker compose stop ner-ai feishu-worker                     # stop writes first
docker compose exec postgres dropdb -U ner_ai ner_ai
docker compose exec postgres createdb -U ner_ai ner_ai
gunzip -c backups/nerkyot-YYYYMMDD-HHMMSS.sql.gz | docker compose exec -T postgres psql -U ner_ai -d ner_ai
docker compose start ner-ai feishu-worker
```

**Updating.**

```bash
git pull
docker compose up -d --build
docker compose exec ner-ai npx prisma migrate deploy   # only if migrations changed
```

Env-only change? `docker compose up -d --force-recreate` is enough — no rebuild.

**Never run `docker compose down -v`** unless you intend to erase the database.
