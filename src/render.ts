import { ago, escape, page } from "./html";
import { addDays, dateKey, formatter, zonedTime } from "./time";
import type { CalendarEvent, DashboardData, Deadline, Message, Source, TaskList } from "./types";

export interface RenderOptions {
  now: number;
  timeZone: string;
  demo: boolean;
}

export function renderDashboard(data: DashboardData, { now, timeZone, demo }: RenderOptions): string {
  const format = (ms: number, options: Intl.DateTimeFormatOptions) =>
    // Intl puts a narrow no-break space before AM and PM, which some fonts lack.
    formatter(timeZone, options).format(ms).replace(/\u202f/g, " ");
  const time = (ms: number) => format(ms, { hour: "numeric", minute: "2-digit" });
  const today = dateKey(now, timeZone);

  const dayName = (key: string) =>
    key === today ? "Today"
    : key === addDays(today, 1) ? "Tomorrow"
    : format(zonedTime(key, 12, 0, timeZone), { weekday: "short", month: "short", day: "numeric" });

  const eventTime = (event: CalendarEvent, key: string) => {
    const startsToday = dateKey(event.startsAt, timeZone) === key;
    const endsToday = dateKey(event.endsAt - 1, timeZone) === key;
    if (event.allDay || (!startsToday && !endsToday)) return "All day";
    if (event.endsAt <= now) return `Ended ${time(event.endsAt)}`;
    if (!startsToday) return `Until ${time(event.endsAt)}`;
    return event.startsAt <= now ? `Now, until ${time(event.endsAt)}` : time(event.startsAt);
  };

  const day = (key: string) => {
    const events = data.events.filter(
      (e) => dateKey(e.startsAt, timeZone) <= key && key <= dateKey(e.endsAt - 1, timeZone),
    );
    const due = data.deadlines.filter((d) => d.dueAt >= now && dateKey(d.dueAt, timeZone) === key);
    const items = [
      ...events.map((e) => task("events", e, e.title, `<p class="subject">${link(e.title, e.url)}</p>${e.location ? `<p class="where">${escape(e.location)}</p>` : ""}`,
        { done: e.done, before: `<span class="when">${eventTime(e, key)}</span>` })),
      ...due.map((d) => `<li class="due"><span class="when">Due ${time(d.dueAt)}</span> ${link(d.title, d.url)}</li>`),
    ];
    const nothing = key === today ? "Nothing left today" : "Free";
    return `<li class="day" data-day="${key}"><h3>${dayName(key)}</h3>${items.length ? `<ul>${items.join("")}</ul>` : `<p class="none">${nothing}</p>`}</li><!--day-->`;
  };

  const completed = [...data.completed.messages, ...data.completed.deadlines, ...data.events.filter((e) => e.done)].map((task) => task.id);
  /** A form, so it works even without the script. The demo has nowhere to save ticks, so its page address lists them. */
  const checkbox = (list: TaskList, id: string, label: string, done: boolean) => {
    const fields = demo
      ? { done: (done ? completed.filter((other) => other !== id) : [...completed, id]).join(",") }
      : { list, id, done: done ? "0" : "1" };
    return `<form ${demo ? 'action="/"' : 'method="post" action="/tasks"'}>${Object.entries(fields)
      .map(([name, value]) => `<input type="hidden" name="${name}" value="${escape(value)}">`).join("")
    }<button class="tick" role="checkbox" aria-checked="${done}" aria-label="${escape(label)}"></button></form>`;
  };
  const task = (list: TaskList, item: { id: string }, label: string, content: string, { done = false, overdue = false, before = "" } = {}) =>
    `<li class="task${done ? " done" : ""}${overdue ? " overdue" : ""}" data-task="${escape(item.id)}">${checkbox(list, item.id, label, done)}${before}<div>${content}</div></li>`;

  const messageText = (m: Message) => (m.kind === "email" ? m.title : m.snippet);
  const messageBody = (m: Message) =>
    `<p class="from"><strong>${escape(m.sender)}</strong> <span>${channel(m)},</span> <time datetime="${new Date(m.sentAt).toISOString()}">${ago(now - m.sentAt)}</time></p>
<p class="subject">${link(messageText(m), m.url)}</p>${m.kind === "email" && m.snippet ? `<p class="snippet">${escape(m.snippet)}</p>` : ""}`;

  const deadlineItem = (d: Deadline) => {
    const when = d.dueAt < now ? "Overdue" : `${dayName(dateKey(d.dueAt, timeZone))}, ${time(d.dueAt)}`;
    return task("deadlines", d, d.title, `<p class="when">${when}</p><p class="subject">${link(d.title, d.url)}</p><p class="where">${escape(d.course)}</p>`, { overdue: d.dueAt < now });
  };

  const doneItems = [
    ...data.completed.messages.map((m) => task("waiting", m, messageText(m),
      `<p class="subject">${link(messageText(m), m.url)}</p><p class="where">${escape(m.sender)}, ${channel(m)}</p>`, { done: true })),
    ...data.completed.deadlines.map((d) => task("deadlines", d, d.title,
      `<p class="subject">${link(d.title, d.url)}</p><p class="where">${escape(d.course)}</p>`, { done: true })),
  ];

  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i));

  const body = `${demo ? '<p class="demo">This is a demo. Every person, message and event here is made up.</p>' : ""}
<header>
<h1>${format(now, { weekday: "long", month: "long", day: "numeric" })}</h1>
<p>${freshness(data.sources, now)}${demo ? "" : ' <a href="/accounts">Accounts</a>'}</p>
</header>
<main>
${data.sources.filter((s) => s.failing).map((s) => `<p class="failing">${escape(s.label)} didn't sync. ${s.lastSyncedAt === null ? "It has never synced." : `What you see is from ${ago(now - s.lastSyncedAt)}.`}</p>`).join("")}
<section aria-label="Next seven days"><ol class="week">${week.map(day).join("")}</ol></section>
<div class="lists">
<section id="waiting"><h2>Waiting on you</h2>${list(data.messages.map((m) => task("waiting", m, messageText(m), messageBody(m))), "Nobody is waiting on you.")}</section>
<section id="deadlines"><h2>Deadlines</h2>${list(data.deadlines.map(deadlineItem), "Nothing due in the next two weeks.")}</section>
${doneItems.length ? `<section id="completed"><h2>Completed</h2>${list(doneItems, "")}${demo ? "" : '<p class="none">These leave the dashboard tomorrow.</p>'}</section>` : ""}
</div>
</main>
${demo ? '<footer>Life Dashboard is a personal project that shows one person\'s calendar, email and deadlines on a single private page. <a href="/privacy">Privacy</a> <a href="/terms">Terms</a></footer>' : ""}`;
  return page(demo ? "Life dashboard demo" : "Life dashboard", body,
    // The demo has nothing new to load.
    `<script src="/app.js" defer></script>\n${demo ? "" : '<meta http-equiv="refresh" content="900">\n'}`);
}

function list(items: string[], empty: string): string {
  return items.length ? `<ul class="items">${items.join("")}</ul>` : `<p class="none">${empty}</p>`;
}

function channel(m: Message): string {
  if (m.kind === "email") return "by email";
  if (m.kind === "dm") return "in a direct message";
  return `in ${escape(m.title)}`;
}

function freshness(sources: Source[], now: number): string {
  if (!sources.length) return "No accounts connected yet.";
  const synced = sources.flatMap((s) => (s.lastSyncedAt === null ? [] : [s.lastSyncedAt]));
  return synced.length ? `Updated ${ago(now - Math.min(...synced))}.` : "Waiting for the first sync.";
}

function link(text: string, url: string | null): string {
  const safe = url !== null && URL.canParse(url) && new URL(url).protocol === "https:";
  return safe ? `<a href="${escape(url)}" rel="noreferrer">${escape(text)}</a>` : `<span>${escape(text)}</span>`;
}

