import { addDays, dateKey, formatter, zonedTime } from "./time";
import type { CalendarEvent, DashboardData } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An invented student's week, always relative to now so the demo never goes stale. `done` holds the IDs ticked off. */
export function demoDashboard(now: number, timeZone: string, done: string[] = []): DashboardData {
  const today = dateKey(now, timeZone);
  const at = (day: number, hour: number, minute = 0) => zonedTime(addDays(today, day), hour, minute, timeZone);
  const event = (id: string, title: string, day: number, hour: number, minutes: number, location: string | null = null): CalendarEvent => ({
    id, done: done.includes(id), title, location, startsAt: at(day, hour), endsAt: at(day, hour) + minutes * MINUTE, allDay: false, url: null,
  });
  const weekday = (ms: number) => formatter(timeZone, { weekday: "long" }).format(ms);
  const all: Omit<DashboardData, "completed"> = {
    events: [
      event("e1", "Fluid mechanics lecture", 0, 9, 80, "Harbor Hall 120"),
      event("e2", "Rowing club practice", 0, 16, 90, "Boathouse"),
      event("e3", "Dinner with Priya", 0, 19, 90),
      event("e4", "Robotics standup", 1, 10, 30, "Video call"),
      event("e5", "Office hours, Dr. Okafor", 1, 14, 60, "Room 318"),
      event("e6", "Statistics lecture", 2, 11, 80, "Harbor Hall 204"),
      event("e7", "Internship interview", 3, 13, 45, "Video call"),
      { id: "e9", done: done.includes("e9"), title: "Regional robotics meet", location: "San Marlo", startsAt: at(4, 0), endsAt: at(6, 0), allDay: true, url: null },
      event("e8", "Call home", 6, 18, 30),
    ],
    messages: [
      { id: "m1", kind: "dm", sender: "Theo Lindqvist", title: "Robotics", snippet: "Can you check the motor mount before I send it to print?", sentAt: now - 25 * MINUTE, url: null },
      { id: "m2", kind: "email", sender: "Dr. Okafor", title: "Your project proposal", snippet: "I like the direction. Which dataset are you planning to use for the second part?", sentAt: now - 3 * HOUR, url: null },
      { id: "m3", kind: "mention", sender: "Mina Castellanos", title: "#travel", snippet: "Are you driving to the meet or do you need a seat in the van?", sentAt: now - 6 * HOUR, url: null },
      { id: "m5", kind: "email", sender: "Halden Instruments", title: "Interview confirmation", snippet: "Please confirm that the time below still works for you.", sentAt: now - 26 * HOUR, url: null },
      { id: "m6", kind: "keyword", sender: "Theo Lindqvist", title: "#build", snippet: "IMPORTANT: the lab is closed this weekend, so take your parts home.", sentAt: now - 30 * HOUR, url: null },
    ],
    deadlines: [
      { id: "d1", title: "Lab report 4", course: "Fluid Mechanics", dueAt: now - 14 * HOUR, url: null },
      { id: "d2", title: "Problem set 6", course: "Statistics", dueAt: at(1, 23) + 59 * MINUTE, url: null },
      { id: "m4", title: `Waivers are due ${weekday(at(2, 12))}. No waiver, no van.`, course: "Mina Castellanos in #announcements", dueAt: at(2, 23) + 59 * MINUTE, url: null },
      { id: "d3", title: "Project proposal, final", course: "Data Methods", dueAt: at(3, 17), url: null },
      { id: "d4", title: "Reading response", course: "History of Technology", dueAt: at(5, 23) + 59 * MINUTE, url: null },
      { id: "d5", title: "Midterm review quiz", course: "Fluid Mechanics", dueAt: at(9, 12), url: null },
    ],
    sources: [
      { label: "Calendar", lastSyncedAt: now - 4 * MINUTE, failing: false },
      { label: "Canvas", lastSyncedAt: now - 4 * MINUTE, failing: false },
      { label: "Mail", lastSyncedAt: now - 4 * MINUTE, failing: false },
      { label: "Slack", lastSyncedAt: now - 4 * MINUTE, failing: false },
    ],
  };
  const isDone = ({ id }: { id: string }) => done.includes(id);
  const isOpen = (task: { id: string }) => !isDone(task);
  return {
    ...all,
    messages: all.messages.filter(isOpen),
    deadlines: all.deadlines.filter(isOpen),
    completed: { messages: all.messages.filter(isDone), deadlines: all.deadlines.filter(isDone) },
  };
}
