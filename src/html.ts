import { ICON } from "./icon";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Everything around the page's own content. `head` and `body` must already be escaped. */
export function page(title: string, body: string, head = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${head}<title>${escape(title)}</title>
<link rel="icon" href="${ICON}">
<link rel="stylesheet" href="/style.css">
</head>
<body>
${body}
</body>
</html>`;
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);
}

export function ago(ms: number): string {
  if (ms < MINUTE) return "just now";
  const [count, unit] =
    ms < HOUR ? [Math.floor(ms / MINUTE), "minute"]
    : ms < DAY ? [Math.floor(ms / HOUR), "hour"]
    : [Math.floor(ms / DAY), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}
