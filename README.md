# Mac mini 32GB restock watcher (Canada)

Runs in GitHub Actions every 15 minutes and alerts you when a **Mac mini with
32GB unified memory** appears at:

- **Apple Certified Refurbished** (Apple.ca)
- **openbox.ca** (new or open-box, 1-year warranty)
- **Best Buy Canada** (in stock online or at a store)

Notifications go to **ntfy** (free, no account, phone push) and optionally a
**Discord** webhook. Each unit is announced once; if it sells out and returns,
you get a new alert.

## Deploy (5 minutes)

### 1. Create the repository

On GitHub: **New repository** → private → **Create**. Do not add a README.

Then, from this folder:

```sh
git init
git add .
git commit -m "Mac mini 32GB watcher"
git branch -M main
git remote add origin https://github.com/<YOUR-USER>/mac-mini-watcher.git
git push -u origin main
```

### 2. Pick an ntfy topic

Install the **ntfy** app (iOS/Android) or open <https://ntfy.sh/app>.
Subscribe to a topic name that is hard to guess, for example
`mm-watch-7f3k9q2x`. Anyone who knows the topic can read it, so treat it as a
password.

In the repo: **Settings → Secrets and variables → Actions → New repository
secret**, add:

| Secret | Value |
|---|---|
| `NTFY_TOPIC` | your topic, e.g. `mm-watch-7f3k9q2x` |
| `NTFY_SERVER` | optional, only for self-hosted ntfy |
| `DISCORD_WEBHOOK` | optional, a Discord webhook URL |

### Email alerts (instead of or alongside ntfy)

Email is sent through your own mail provider's SMTP server, so no third-party
service is involved. Add these **secrets** (Settings → Secrets and variables →
Actions → **Secrets** tab) — secrets stay hidden even if the repo is public:

| Secret | Example |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | `you@gmail.com` |
| `SMTP_PASS` | an app password for that mailbox |
| `EMAIL_TO` | where alerts go (can be the same) |
| `EMAIL_FROM` | optional, defaults to `SMTP_USER` |

Provider settings:

| Provider | Host | Port | Password |
|---|---|---|---|
| Gmail | `smtp.gmail.com` | 465 | App password (needs 2-Step Verification) |
| iCloud | `smtp.mail.me.com` | 587 | App-specific password |
| Outlook | `smtp-mail.outlook.com` | 587 | App password |
| Yahoo | `smtp.mail.yahoo.com` | 465 | App password |

Use an app password, never your normal login password. If sending fails the
workflow run turns red and the item is not marked as seen, so the next run
retries.

### 3. Turn it on

**Actions** tab → enable workflows if prompted → select **Mac mini 32GB
restock watcher** → **Run workflow** to test. You should get a run in a few
seconds; it only sends a notification if something is in stock.

## Good to know

- **Timing:** GitHub's cron is best-effort and can run a few minutes late.
  That is fine for restocks that last hours, but it is not a millisecond bot.
- **Staying enabled:** GitHub disables scheduled workflows after 60 days with
  no repository commits. The job commits `state.json` when stock changes and a
  `.heartbeat` file weekly, which keeps it active.
- **Cost:** free on a private repo within GitHub's Actions free tier (this job
  uses well under a minute per run).
- **ntfy topic privacy:** use a random topic; don't reuse a common word.

## Test locally

```sh
node watch.mjs --dry-run
```

Prints current matches without notifying or writing state. Useful when a
store changes its page layout.

## Run on a NAS (recommended for reliability)

GitHub's cron scheduler is best-effort and can be delayed by hours, so an
always-on machine is the dependable option. A NAS with Docker works well:

```sh
cp .env.example .env      # then fill in the Gmail app password
mkdir -p data
docker compose up -d --build
docker logs -f mac-mini-watcher
```

The container checks every `CHECK_INTERVAL` seconds (300 by default), keeps
its dedupe state in `./data/state.json`, and restarts automatically. Nothing
leaves your network except the store requests and the SMTP connection.

If the NAS can't run Docker but has a task scheduler, it can instead call the
GitHub workflow every 5 minutes:

```sh
curl -fsS -X POST \
  -H "Authorization: Bearer <fine-grained PAT>" \
  -H "Accept: application/vnd.github+json" \
  -d '{"ref":"main"}' \
  https://api.github.com/repos/<owner>/<repo>/actions/workflows/watch.yml/dispatches
```

## Tuning

- `MIN_MEMORY_GB`: set to `24` in the workflow to also include 24GB units.
- Add a store: write an async function returning
  `{ source, id, title, config, price, url, note }` objects and add it to
  `SOURCES` in `watch.mjs`.
- Memory Express blocks automated requests (HTTP 403), so it is not included.
