import { addDays, dateKey, zonedTime } from "./time";
import type { CalendarEvent, DashboardData } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An invented student's week, always relative to now so the demo never goes stale. */
export function demoDashboard(now: number, timeZone: string): DashboardData {
  const today = dateKey(now, timeZone);
  const at = (day: number, hour: number, minute = 0) => zonedTime(addDays(today, day), hour, minute, timeZone);
  const event = (title: string, day: number, hour: number, minutes: number, location: string | null = null): CalendarEvent => ({
    title, location, startsAt: at(day, hour), endsAt: at(day, hour) + minutes * MINUTE, allDay: false, url: null,
  });
  return {
    events: [
      event("Fluid mechanics lecture", 0, 9, 80, "Harbor Hall 120"),
      event("Rowing club practice", 0, 16, 90, "Boathouse"),
      event("Dinner with Priya", 0, 19, 90),
      event("Robotics standup", 1, 10, 30, "Video call"),
      event("Office hours, Dr. Okafor", 1, 14, 60, "Room 318"),
      event("Statistics lecture", 2, 11, 80, "Harbor Hall 204"),
      event("Internship interview", 3, 13, 45, "Video call"),
      { title: "Regional robotics meet", location: "San Marlo", startsAt: at(4, 0), endsAt: at(6, 0), allDay: true, url: null },
      event("Call home", 6, 18, 30),
    ].filter((e) => e.endsAt > now),
    messages: [
      { kind: "dm", sender: "Theo Lindqvist", title: "Robotics", snippet: "Can you check the motor mount before I send it to print?", sentAt: now - 25 * MINUTE, url: null },
      { kind: "email", sender: "Dr. Okafor", title: "Your project proposal", snippet: "I like the direction. Which dataset are you planning to use for the second part?", sentAt: now - 3 * HOUR, url: null },
      { kind: "mention", sender: "Mina Castellanos", title: "#travel", snippet: "Are you driving to the meet or do you need a seat in the van?", sentAt: now - 6 * HOUR, url: null },
      { kind: "keyword", sender: "Mina Castellanos", title: "#announcements", snippet: "Waivers are due Thursday. No waiver, no van.", sentAt: now - 8 * HOUR, url: null },
      { kind: "email", sender: "Halden Instruments", title: "Interview confirmation", snippet: "Please confirm that the time below still works for you.", sentAt: now - 26 * HOUR, url: null },
      { kind: "keyword", sender: "Theo Lindqvist", title: "#build", snippet: "IMPORTANT: the lab is closed this weekend, so take your parts home.", sentAt: now - 30 * HOUR, url: null },
    ],
    deadlines: [
      { title: "Lab report 4", course: "Fluid Mechanics", dueAt: now - 14 * HOUR, url: null },
      { title: "Problem set 6", course: "Statistics", dueAt: at(1, 23) + 59 * MINUTE, url: null },
      { title: "Project proposal, final", course: "Data Methods", dueAt: at(3, 17), url: null },
      { title: "Reading response", course: "History of Technology", dueAt: at(5, 23) + 59 * MINUTE, url: null },
      { title: "Midterm review quiz", course: "Fluid Mechanics", dueAt: at(9, 12), url: null },
    ],
    sources: [
      { label: "Calendar", lastSyncedAt: now - 4 * MINUTE, failing: false },
      { label: "Canvas", lastSyncedAt: now - 4 * MINUTE, failing: false },
      { label: "Mail", lastSyncedAt: now - 4 * MINUTE, failing: false },
      { label: "Slack", lastSyncedAt: now - 4 * MINUTE, failing: false },
    ],
  };
}
