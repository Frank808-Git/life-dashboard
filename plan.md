# Life dashboard: v1 plan

## Goal
A read-only dashboard showing upcoming events, items needing a reply, and deadlines,
synced every 15 minutes. It doubles as a portfolio piece.

## Decisions
| Area | Plan |
|---|---|
| Gmail | Two accounts (one personal, one school), set in private config. Mail dated December 1, 2026 or later, except spam and trash. Metadata and snippet only, no bodies. |
| Calendar | One personal account only, set in private config (not in the repo). |
| Slack | Two workspaces, each with its own token, kept as a Worker secret. DMs, direct @mentions, and messages containing "important" or "due" (any case, whole word, channels you're in). They wait under Waiting on you, unless the message names a date, which makes it a deadline. Dates are found by rules, and a direct message needs "important" or "due" as well. |
| Canvas | Personal access token, kept as a Worker secret. Your school allows it. Reads your planner from 14 days back to 21 days ahead. |
| Needs a reply | Rules: someone else wrote last, you're in the To line, it's still in your inbox (archiving dismisses it), and it isn't a newsletter, mailing list, no-reply, or in Gmail's Promotions, Social, Updates or Forums tabs. |
| Checklists | Deadlines and Waiting on you can be ticked off. Ticked items move to Completed, can be unticked, and leave the page at midnight local time. Ticks are saved only in the dashboard's database, never sent to the source. A new message in a conversation is a new item. Calendar events can be ticked off too, but stay in their place, crossed out, for as long as their day is shown; today's stay until midnight, even once they have ended. In the demo, ticks live in the page's address. |
| Login | Cloudflare Access, limited to your email. The Worker also verifies the Access token and refuses if it can't. |
| Demo | Separate public deployment, fake data, no credentials, no sync. |
| Google tokens | AES-GCM encrypted in D1. Key is a Worker secret, with a key version for rotation. |
| Secrets | `.dev.vars` is gitignored. Secret scan runs in CI. |
| Pages | Server-rendered HTML, with one small script that keeps the page still when you tick something. |
| Cost | Cloudflare Free plan. |

## Approach
One Worker serves the pages and runs five Cron Triggers, one for each Google account and Slack
workspace and one for Canvas (five is the free plan's limit), so each run gets its own CPU limit. Calendar rereads its next 14 days
each run (one or two requests). Mail and Slack sync incrementally and save a cursor, so the
next run continues where it stopped.

Alternative: Cloudflare Queues or Workflows to split the work. More moving parts,
so only if the single Worker hits its limits.

## Main risks
- **Free plan limits:** 10 ms CPU and 50 subrequests per run
  ([Cloudflare limits](https://developers.cloudflare.com/workers/platform/limits/)).
  The first import (since December 1) runs newest first, in small batches over several runs.
  If it can't fit, the fix is the paid plan.
- **Gmail access:** publish the Google app "In production" (unverified) so logins don't expire weekly.
  The school account may block it, so test its sign-in early (step 3).
- **Slack:** the workspace may require admin approval.

## Build order
Each step ends with passing tests.
1. Done: project skeleton, database schema, demo mode with fake data.
2. Done: login check, token encryption, and the Cloudflare Access login.
3. Done: Google Calendar sync and the page that connects accounts. Both accounts connected,
   including the school one. The demo is online with the privacy and terms pages Google
   asks for. The Google app is published. Left: confirm that sign-ins
   still work after January 5, 2027, when ones made in Testing would have expired.
4. Built and tested against a fake Gmail: mail sync and the needs-a-reply rules. Live. Left: finish the
   first import and stay under the CPU limit.
5. Done: both Slack workspaces, through Slack's search. Live, and seen storing real direct messages. Left: see a real
   @mention and a real "important" or "due" message arrive. Slack calls this search "legacy". Its replacement forbids storing
   results, so if it is ever retired, the fallback is reading channels one by one.
6. Built and tested against a fake Canvas: the sync, on its own schedule. Live. Left: see submitted work drop off with real data.
7. Done: checklists and tickable calendar events. Live.
8. Done: README and architecture diagram. Left: put the project on GitHub and see CI pass there.

## Not in v1
Sending or editing anything, AI summaries, notifications, other users.
