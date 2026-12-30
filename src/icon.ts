/** The Times New Roman L is drawn as a shape, so it looks the same on devices without the font. */
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="#12302b" d="M0 0h64v64H0z"/><path fill="#fff" d="M49.8 41.8 50.9 42.1 47.2 54H13.1V52.8H14.7Q17.5 52.8 18.7 51Q19.4 49.9 19.4 46.2V17.8Q19.4 13.7 18.5 12.6Q17.2 11.2 14.7 11.2H13.1V10H33V11.2Q29.5 11.2 28.1 11.8Q26.7 12.5 26.2 13.6Q25.6 14.6 25.6 18.5V46.2Q25.6 48.9 26.2 49.9Q26.5 50.6 27.4 50.9Q28.2 51.2 32.4 51.2H35.6Q40.7 51.2 42.7 50.5Q44.8 49.7 46.5 47.8Q48.2 45.9 49.8 41.8Z"/></svg>';

/** Kept inside the page, so the private site needs no address that works without a login. */
export const ICON = `data:image/svg+xml,${encodeURIComponent(SVG)}`;
