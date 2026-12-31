/**
 * Open an emailed sign-in link and press the button on the page it shows.
 * Ticks the box a new teacher without a school is asked.
 */
export const openLink = (link, cookie = "", answers = { adult: "1" }) =>
  fetch(link, { method: "POST", body: new URLSearchParams(answers), redirect: "manual", headers: { cookie } });
