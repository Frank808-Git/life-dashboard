import type { Fetch } from "../src/google";

export interface FakeMail {
  id: string;
  labelIds: string[];
  internalDate: string;
  snippet: string;
  payload: { headers: { name: string; value: string }[] };
}

/** One mailbox. Change `threads` and add to `history` to simulate new activity. */
export interface FakeMailbox {
  historyId: number;
  /** Newest first, as Gmail lists them. */
  threads: Record<string, FakeMail[]>;
  history: { id: string; [change: string]: unknown }[];
  /** Changes with a lower ID are no longer available, and asking for them gives a 404. */
  oldestHistory: number;
  /** Forces a status for single threads inside a batch. */
  threadStatus: Record<string, number>;
  pageSize: number;
}

export interface FakeGoogle {
  fetch: Fetch;
  requests: { url: URL; init: RequestInit | undefined }[];
  /** One entry per page of calendar results. An entry can be a Response, to simulate an error. */
  pages: (object[] | Response)[];
  mail: FakeMailbox;
  token: () => Response;
  /** The answer when a sign-in code is exchanged. */
  code: () => Response;
}

/** Answers like Google's token, Calendar and Gmail endpoints, and records what was asked. */
export function fakeGoogle(...pages: (object[] | Response)[]): FakeGoogle {
  const google: FakeGoogle = {
    requests: [],
    pages,
    mail: { historyId: 100, threads: {}, history: [], oldestHistory: 0, threadStatus: {}, pageSize: 100 },
    token: () => Response.json({ access_token: "access-1", expires_in: 3599, token_type: "Bearer" }),
    code: () => new Response(null, { status: 500 }),
    fetch: async (input, init) => {
      const url = new URL(input);
      google.requests.push({ url, init });
      if (url.href === "https://oauth2.googleapis.com/token") {
        return new URLSearchParams(String(init?.body)).get("grant_type") === "authorization_code" ? google.code() : google.token();
      }
      if (url.origin === "https://gmail.googleapis.com") return gmail(google.mail, url, init);
      if (url.origin + url.pathname !== "https://www.googleapis.com/calendar/v3/calendars/primary/events") {
        return new Response("Not Found", { status: 404 });
      }
      const index = Number(url.searchParams.get("pageToken") ?? 0);
      const page = google.pages[index] ?? [];
      if (page instanceof Response) return page.clone();
      return Response.json({ items: page, ...(index + 1 < google.pages.length ? { nextPageToken: String(index + 1) } : {}) });
    },
  };
  return google;
}

function gmail(mail: FakeMailbox, url: URL, init?: RequestInit): Response {
  const paged = <T>(name: string, all: T[], more: object = {}) => {
    const start = Number(url.searchParams.get("pageToken") ?? 0);
    const next = start + mail.pageSize;
    return Response.json({ [name]: all.slice(start, next), ...(next < all.length ? { nextPageToken: String(next) } : {}), ...more });
  };
  switch (url.pathname) {
    case "/gmail/v1/users/me/profile":
      return Response.json({ emailAddress: "me@example.com", historyId: String(mail.historyId) });
    case "/gmail/v1/users/me/threads": {
      const after = Number(/^after:(\d+)$/.exec(url.searchParams.get("q") ?? "")?.[1]) * 1000;
      const matches = Object.entries(mail.threads).filter(([, messages]) =>
        messages.some((m) => Number(m.internalDate) >= after && !m.labelIds.some((l) => l === "TRASH" || l === "SPAM")));
      return paged("threads", matches.map(([id]) => ({ id })));
    }
    case "/gmail/v1/users/me/history": {
      const start = Number(url.searchParams.get("startHistoryId"));
      if (start < mail.oldestHistory) return new Response("{}", { status: 404 });
      return paged("history", mail.history.filter((h) => Number(h.id) > start), { historyId: String(mail.historyId) });
    }
    case "/batch/gmail/v1": {
      const parts = [...String(init?.body).matchAll(/^GET \/gmail\/v1\/users\/me\/threads\/(\w+)\?/gm)].map(([, id], i) => {
        const messages = mail.threads[id!];
        const status = mail.threadStatus[id!] ?? (messages ? 200 : 404);
        const body = status === 200 ? { id, messages } : { error: { code: status } };
        return `--batch_x\r\nContent-Type: application/http\r\nContent-ID: <response-${i}>\r\n\r\nHTTP/1.1 ${status} X\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(body, null, 2)}\r\n`;
      });
      return new Response(`${parts.join("")}--batch_x--\r\n`, { headers: { "Content-Type": "multipart/mixed; boundary=batch_x" } });
    }
  }
  return new Response("Not Found", { status: 404 });
}
