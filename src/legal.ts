import { page } from "./html";

// Public pages that Google asks for. Keep them true: update them when a sync reads or stores something new.
const UPDATED = "December 29, 2026";

const PRIVACY = `
<p>Life Dashboard is a personal project. It puts one person's calendar, messages and school deadlines on a private page. The owner is its only user, and it isn't offered to anyone else.</p>

<h2>This public demo</h2>
<p>Everything in the demo is made up. It has no accounts, cookies or tracking, and it isn't connected to the private dashboard's data. Items you tick off are kept only in the page's address. Cloudflare, which hosts it, handles technical details such as IP addresses to deliver and protect the site.</p>

<h2>What the private dashboard reads</h2>
<p>With the account holder's permission, it reads the following from Google every 15 minutes. It can't send, change or delete anything in a Google account.</p>
<ul class="plain">
<li><strong>Google account email address,</strong> to check that the account is one the owner has allowed.</li>
<li><strong>Gmail</strong> (gmail.readonly): the sender, recipients, subject, date, labels, Gmail's short preview, and the headers that identify newsletters and automatic mail. It covers mail from December 1, 2026 onward. This permission would allow reading whole messages, but the dashboard never requests message bodies or attachments.</li>
<li><strong>Google Calendar</strong> (calendar.events.readonly): the title, place, time, link and status of events in the next two weeks, and whether the owner declined them. This is read from one account only.</li>
</ul>
<p>It also reads the owner's own planner from Canvas, their school's course site: the titles, courses, due dates and links of assignments, and whether they have been handed in.</p>
<p>From the owner's Slack workspaces, it searches for direct messages to the owner, messages that mention them, and messages in their channels that contain the words “important” or “due”. It also reads the owner's own messages, to tell what they have already answered. It can't post in Slack.</p>

<h2>What it stores</h2>
<p>It stores the account's email address, event titles, places, times and links, and for each email the sender, subject, date, preview, a link to it, and whether it seems to need a reply. For assignments, it stores the title, course, due date, link, and whether the work is done. For Slack messages, it stores the sender, channel, time, a link, up to 300 characters of text, and the date the message names as a deadline, if any. For the owner's own Slack messages it stores no text. Recipients, labels and other headers are checked and not stored. It also stores which items the owner has ticked off, and when. Ticks aren't sent to Google, Canvas or Slack.</p>
<p>The data is kept in a Cloudflare database. The dashboard's page is behind a login that accepts only the owner. The keys that give access to Google accounts are encrypted before they are stored.</p>

<h2>How it is used</h2>
<p>The data is used only to show the dashboard to its owner. It is never sold, used for advertising, used to train AI models, or shared with anyone, apart from being stored and processed by Cloudflare as the hosting provider.</p>
<p>Life Dashboard's use of information received from Google APIs follows the <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noreferrer">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>

<h2>Keeping and deleting data</h2>
<p>Events are removed once they have passed, and assignments two weeks after they were due. Slack messages are erased after two weeks, or once a deadline they name has passed if that is later, and sooner if they are deleted in Slack within a day. Emails deleted in Gmail are removed at a later sync. Other stored email details stay until the owner deletes them from the database.</p>
<p>Access can be withdrawn at any time in the <a href="https://myaccount.google.com/connections" rel="noreferrer">Google Account settings</a>. That stops all further reading. It doesn't erase what is already stored, which the owner can delete.</p>

<h2>Contact</h2>
<p>Use the support address shown on Google's sign-in screen for Life Dashboard.</p>`;

const TERMS = `
<p>Life Dashboard is a personal, non-commercial project. By using this public demo, you agree to these terms.</p>

<h2>The demo</h2>
<p>You're welcome to look around. Every person, message and event in it is made up. Please don't try to disrupt it or get into the private dashboard.</p>

<h2>The private dashboard</h2>
<p>Only its owner may use it, with Google accounts the owner holds. It isn't a service for other people, and there is no sign-up.</p>

<h2>No guarantees</h2>
<p>The project is provided as it is, without warranty of any kind. It may be wrong, out of date or unavailable, and it may change or go offline at any time. To the extent the law allows, its owner isn't liable for any loss that comes from using it or relying on it.</p>

<h2>Privacy</h2>
<p>The <a href="/privacy">privacy page</a> explains what is read and stored.</p>`;

function legalPage(title: string, body: string): string {
  return page(`${title} | Life Dashboard`, `<div class="narrow">
<header><h1>${title}</h1><p><a href="/">Back to the demo</a></p></header>
<main>${body}
<p class="none">Last updated ${UPDATED}.</p></main>
</div>`);
}

export const privacyPage = () => legalPage("Privacy", PRIVACY);
export const termsPage = () => legalPage("Terms", TERMS);
