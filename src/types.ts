export interface CalendarEvent {
  /** Unique across accounts. */
  id: string;
  title: string;
  location: string | null;
  startsAt: number;
  /** Exclusive. */
  endsAt: number;
  allDay: boolean;
  url: string | null;
  /** Ticked off. It keeps its place in the calendar. */
  done: boolean;
}

export interface Message {
  /** Unique across accounts. */
  id: string;
  kind: "email" | "dm" | "mention" | "keyword";
  sender: string;
  /** Email subject or Slack channel. */
  title: string;
  snippet: string;
  sentAt: number;
  url: string | null;
}

export interface Deadline {
  /** Unique across accounts. */
  id: string;
  title: string;
  course: string;
  dueAt: number;
  url: string | null;
}

/** Where you can tick things off. */
export type TaskList = "waiting" | "deadlines" | "events";

export interface Source {
  label: string;
  lastSyncedAt: number | null;
  failing: boolean;
}

export interface DashboardData {
  events: CalendarEvent[];
  messages: Message[];
  deadlines: Deadline[];
  /** Ticked off today, latest first. */
  completed: { messages: Message[]; deadlines: Deadline[] };
  sources: Source[];
}
