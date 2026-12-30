# Life Dashboard

One private page that shows my week, who is waiting on me, and what is due. It reads Gmail, Google
Calendar, Canvas and Slack every 15 minutes, and can't send or change anything in them.

**[Try the demo](https://life-dashboard-demo.frankyeh808.workers.dev)**. It runs the same code with invented data.

![The demo: a seven-day calendar above two checklists, Waiting on you and Deadlines](docs/demo.png)

Built with TypeScript, Cloudflare Workers, D1 (SQLite) and Cron Triggers. The only runtime dependency is
[`jose`](https://github.com/panva/jose), which verifies logins.

## What it does

- **Calendar:** the next seven days, with deadlines on the day they fall.
- **Waiting on you:** emails that need a reply, Slack direct messages and @mentions, and Slack messages that say
  "important" or "due".
- **Deadlines:** Canvas assignments, plus Slack messages that name a date, such as "waivers are due Thursday".
- **Checklists:** ticked tasks move to Completed, can be unticked, and leave at midnight. Ticked events stay on
  their day, crossed out.

Rules decide what needs a reply and which date a message means, not AI. The same message always gives the
same result, each rule can be tested, and no message is sent to an AI service.

## How it works

```mermaid
flowchart LR
  subgraph sources["Read-only sources"]
    google["Gmail and<br/>Google Calendar"]
    canvas["Canvas"]
    slack["Slack"]
  end

  subgraph private["Private Worker"]
    sync["Sync<br/>5 Cron Triggers"]
    db[("D1 database")]
    web["Login check<br/>and web pages"]
  end

  access["Cloudflare Access<br/>login"]
  me(["Me"])
  visitor(["Anyone"])
  demo["Demo Worker<br/>invented data, no database"]

  google --> sync
  canvas --> sync
  slack --> sync
  sync --> db
  db <--> web
  me <--> access
  access <--> web
  visitor <--> demo
```

The syncs copy what the page needs into D1, and the page reads only from D1. Opening it never waits for
Google or Slack, and if a source fails, the page says so and shows the last copy. Ticks are saved in D1 only.

The demo is a separate deployment of the same code. It has no database, credentials or schedule, so it has no
private data to leak.

## Decisions worth explaining

**Five schedules, not one.** The free plan allows 10 ms of CPU time per run. Each Google account, Canvas and
each Slack workspace gets its own run, staggered across the 15 minutes. That uses all five Cron Triggers a free
account can have.

**Mail syncs resume where they stopped.** The first import is a queue of threads, read ten per run. After that,
Gmail's history feed says which threads changed, and those go to the front. The messages and the queue are saved in one
transaction, so a failed run can't skip mail.

**Ticks live in their own table.** Syncs rewrite and delete their rows freely. Keeping ticks apart means a task
that disappears and comes back is still done.

**The page works without JavaScript.** It is server-rendered, and each checkbox is a plain form. One small script
improves it by swapping in the new lists without scrolling or reloading.

**Slack uses search.** Reading every channel would take a request for each one and miss replies in threads. Slack calls this
search method "legacy", so the fallback, if it is ever retired, is reading channels one by one.

## Security and privacy

- **Two login checks.** Cloudflare Access blocks everyone but me. The Worker then verifies the signed login itself,
  so a misconfigured Access rule doesn't expose the page.
- **Encrypted Google tokens.** They are stored with AES-256-GCM, tied to their account, under a key kept outside the
  database. Keys have versions, so they can be replaced. Canvas and Slack tokens are Worker secrets and never enter the database.
- **Read-only access** to Gmail, Calendar and Slack. Canvas tokens can't be limited that way, so there the code only
  ever reads.
- **Little is stored.** Email bodies are never requested, only senders, recipients, subjects, dates and
  Gmail's short preview. Slack messages are cut to 300 characters.
- **Forms accept only the dashboard's own page**, and a strict Content Security Policy allows no outside scripts.
- **No secrets in this repository.** CI scans the full history with gitleaks.

## Run it

You need Node 24.

```sh
npm ci
npm run dev:demo    # the demo, on your computer
npm test            # runs in the Workers runtime with a local D1 database
npm run typecheck
```

The tests use fake versions of Google, Canvas and Slack, so they need no accounts. To run a private
dashboard of your own, follow [SETUP.md](SETUP.md).

## Where things are

| Path | What it holds |
|---|---|
| [`src/index.ts`](src/index.ts) | Routes and schedules |
| [`src/gmail.ts`](src/gmail.ts), [`calendar.ts`](src/calendar.ts), [`canvas.ts`](src/canvas.ts), [`slack.ts`](src/slack.ts) | One sync for each source |
| [`src/mail-rules.ts`](src/mail-rules.ts), [`due.ts`](src/due.ts) | Which senders are automated, and which date a message means |
| [`src/auth.ts`](src/auth.ts), [`crypto.ts`](src/crypto.ts) | Login check and token encryption |
| [`src/queries.ts`](src/queries.ts), [`render.ts`](src/render.ts) | What the page shows, and its HTML |
| [`migrations/`](migrations) | Database schema |

## Limits

- It is built for one person, two Slack workspaces and as many Google accounts as fit the CPU limit.
- The rules can be wrong. A question sent to a mailing list won't count as waiting on you, and dates are read the US way,
  so 3/4 is March 4.
- Mail from before December 1, 2026 is ignored. `FIRST_DAY` in [`src/gmail.ts`](src/gmail.ts) sets that date.
- Canvas tokens expire and have to be renewed by hand. The dashboard says when that happens.
