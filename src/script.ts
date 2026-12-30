/**
 * Swaps in the new lists after a tick, so the page stays where it is. Without it the checkboxes
 * still work as plain forms, but each tick reloads the page.
 */
export const SCRIPT = `
// An event over several days is on the page once for each day.
const copies = (id) => [...document.querySelectorAll(".task")].filter((task) => task.dataset.task === id);
let last = Promise.resolve();

document.addEventListener("submit", (event) => {
  const task = event.target.closest(".task");
  if (!task) return;
  event.preventDefault();
  const box = task.querySelector(".tick");
  box.setAttribute("aria-checked", box.getAttribute("aria-checked") !== "true");
  // One at a time, so quick clicks can't undo each other.
  last = last.then(() => send(task.dataset.task));
});

async function send(id) {
  const form = copies(id)[0]?.querySelector("form");
  if (!form) return;
  const fields = new URLSearchParams(new FormData(form));
  const saves = form.method === "post";
  const url = new URL(form.action);
  if (!saves) url.search = fields;
  try {
    const response = await fetch(url, saves ? { method: "POST", body: fields } : {});
    const main = new DOMParser().parseFromString(await response.text(), "text/html").querySelector("main:has(.lists)");
    if (!response.ok || !main) throw new Error("Unexpected answer");
    const { scrollX, scrollY } = window;
    const focused = document.activeElement?.closest(".task");
    const position = focused && copies(focused.dataset.task).indexOf(focused);
    document.querySelector("main").replaceWith(main);
    if (!saves) history.replaceState(null, "", url);
    if (focused) copies(focused.dataset.task)[position]?.querySelector(".tick").focus({ preventScroll: true });
    window.scrollTo(scrollX, scrollY);
  } catch {
    form.submit(); // the ordinary way, which leads to the login page if that has expired
  }
}
`;
