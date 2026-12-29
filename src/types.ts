export interface CalendarEvent {
  title: string;
  location: string | null;
  startsAt: number;
  /** Exclusive. */
  endsAt: number;
  allDay: boolean;
  url: string | null;
}

export interface Message {
  kind: "email" | "dm" | "mention" | "keyword";
  sender: string;
  /** Email subject or Slack channel. */
  title: string;
  snippet: string;
  sentAt: number;
  url: string | null;
}

export interface Deadline {
  title: string;
  course: string;
  dueAt: number;
  url: string | null;
}

export interface Source {
  label: string;
  lastSyncedAt: number | null;
  failing: boolean;
}

export interface DashboardData {
  events: CalendarEvent[];
  messages: Message[];
  deadlines: Deadline[];
  sources: Source[];
}
