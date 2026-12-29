/** Local parts used by machines, whole or before a separator: noreply@, no-reply-orders@, notifications@. */
const ROBOT = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|mailer-daemon|postmaster|bounces?)(?![a-z])/;

/** True for newsletters, mailing lists, and anything else a person didn't write to you directly. */
export function isAutomated(headers: Map<string, string>): boolean {
  const autoSubmitted = headers.get("auto-submitted")?.trim().toLowerCase();
  return headers.has("list-unsubscribe")
    || headers.has("list-id")
    || /^\s*(bulk|list|junk)\b/i.test(headers.get("precedence") ?? "")
    || (autoSubmitted !== undefined && autoSubmitted !== "no")
    || addresses(headers.get("from") ?? "").some((address) => ROBOT.test(address));
}

export function isSentTo(email: string, to: string): boolean {
  const mine = mailbox(email);
  return addresses(to).some((address) => mailbox(address) === mine);
}

/** The name in `"Park, Ada" <ada@example.org>`, or the address when there is none. */
export function senderName(from: string): string {
  const name = from.replace(/<[^<>]*>\s*$/, "").trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1").trim();
  return name || addresses(from)[0] || "Unknown sender";
}

function addresses(header: string): string[] {
  return header.toLowerCase().match(/[^\s<>,;:"()]+@[^\s<>,;:"()]+/g) ?? [];
}

/** Drops what mail providers ignore: a +tag, and dots in gmail.com addresses. */
function mailbox(address: string): string {
  const [local = "", domain = ""] = address.toLowerCase().split("@");
  const name = local.split("+")[0]!;
  return `${domain === "gmail.com" ? name.replaceAll(".", "") : name}@${domain}`;
}
