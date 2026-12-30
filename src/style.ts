/** Sea-glass page, deep green ink, and berry reserved for things that are due. */
export const STYLE = `
:root {
  --page: #e4ecea; --ink: #12302b; --quiet: #48625c; --line: #bccfca; --due: #9c1553; --due-on-ink: #ffb3d1;
  font-family: Optima, Candara, "Gill Sans Nova", "Noto Sans", sans-serif;
  font-variant-numeric: lining-nums tabular-nums;
  line-height: 1.4; color: var(--ink); background: var(--page);
}
* { box-sizing: border-box; margin: 0; }
body { max-width: 84rem; margin: 0 auto; padding: 2rem clamp(1rem, 3vw, 2.5rem) 4rem; }
ul, ol { list-style: none; padding: 0; }
a { color: inherit; text-decoration-color: var(--line); text-underline-offset: 0.2em; }
a:hover { text-decoration-color: currentColor; }
:is(a, button):focus-visible { outline: 3px solid var(--due); outline-offset: 2px; }
li, p { overflow-wrap: anywhere; }

.demo { margin-bottom: 1.5rem; }
.demo, header p, .where, .snippet, .none, .from span, time { color: var(--quiet); }
.failing { margin-bottom: 1rem; color: var(--due); }
header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 2rem; margin-bottom: 1.5rem; }
h1 { font-size: clamp(2rem, 5vw, 3.25rem); font-weight: 400; line-height: 1.1; letter-spacing: -0.01em; }
h2 { font-size: 1.5rem; font-weight: 400; margin-bottom: 0.75rem; }
h3 { font-size: 1rem; font-weight: 700; margin-bottom: 0.75rem; }

.week { display: grid; grid-template-columns: 2.2fr repeat(6, 1fr); }
.day { padding: 1rem; border-left: 1px solid var(--line); min-width: 0; }
.day li + li { margin-top: 0.75rem; }
.day .when, .day .where { display: block; font-size: 0.875rem; }
.day .when { color: var(--quiet); }
.day .due .when, .overdue .when { color: var(--due); font-weight: 700; }
.day:first-child { background: var(--ink); color: #fff; padding: 1.25rem 1.5rem 2rem; border: 0; font-size: 1.25rem; }
.day:first-child h3 { font-size: 1.25rem; }
.day:first-child :is(.when, .where, .none) { color: #b9d2cb; font-size: 1rem; }
.day:first-child .due .when { color: var(--due-on-ink); }
.day:nth-child(2) { border-left: 0; }
/* In narrow days, the title goes under the box instead of beside it. */
.day .task { column-gap: 0; align-items: center; }
.day .task > div { grid-column: span 2; }
.day .tick { margin: -0.6875rem 0 -0.6875rem -0.6875rem; }
.day:first-child .tick::before { border-color: #b9d2cb; }
.day:first-child .tick:hover::before { border-color: #fff; background: #1f4a42; }
.day:first-child .tick[aria-checked="true"]::before { background: #b9d2cb; color: var(--ink); }
.day:first-child .done .subject { color: #b9d2cb; }
/* A deadline from a message can be a whole paragraph. */
.day .due :is(a, span:not(.when)) { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }

.lists { display: grid; grid-template: auto 1fr / 1.6fr 1fr; gap: 3rem; margin-top: 3rem; }
#waiting { grid-row: span 2; }
.items li { padding: 0.875rem 0; border-top: 1px solid var(--line); }
.items .subject { font-size: 1.125rem; }
.items .when { font-size: 0.9375rem; }

.task { display: grid; grid-template-columns: auto 1fr; gap: 0.25rem; }
/* The button is larger than the box it draws, to be easy to tap. */
.tick { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; margin: -0.5rem 0 0 -0.6875rem; padding: 0; border: 0; background: none; color: #fff; font: inherit; cursor: pointer; }
.tick::before { content: ""; display: grid; place-items: center; width: 1.375rem; height: 1.375rem; border: 2px solid var(--quiet); border-radius: 3px; line-height: 1; }
.tick:hover::before { border-color: var(--ink); background: var(--line); }
.tick[aria-checked="true"]::before { content: "✓"; border-color: var(--ink); background: var(--ink); }
.done .subject { color: var(--quiet); text-decoration: line-through; }
#completed > .none { padding-top: 0.875rem; border-top: 1px solid var(--line); }

.narrow { max-width: 40rem; }
.narrow > p, .narrow main > p { margin-bottom: 1rem; }
.narrow h2 { margin-top: 2rem; }
.plain li { margin-bottom: 0.75rem; }
footer { max-width: 40rem; margin-top: 3rem; color: var(--quiet); }
footer a { margin-left: 0.5rem; }
.items .failing { margin: 0.25rem 0 0; }
.button { display: inline-block; margin-top: 0.75rem; padding: 0.5rem 1.25rem; background: var(--ink); color: #fff; text-decoration: none; }
.button:hover { background: #1f4a42; }

@media (max-width: 60rem) {
  .week { grid-template-columns: 1fr; }
  .day, .day:nth-child(2) { display: grid; grid-template-columns: 6.5rem 1fr; gap: 0.75rem; padding: 0.875rem 0; border: 0; border-bottom: 1px solid var(--line); }
  .day:first-child { display: block; padding: 1.25rem; }
  .day h3 { margin: 0; }
  .day:first-child h3 { margin-bottom: 0.75rem; }
  .lists { grid-template: none / 1fr; gap: 2.5rem; }
  #waiting { grid-row: auto; }
}
`;
