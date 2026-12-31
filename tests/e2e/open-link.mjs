/**
 * Open an emailed sign-in link and press the button on the page it shows.
 * Answers the questions a newcomer without a school is asked, as an adult.
 */
export const openLink = (link, cookie = "", answers = { adult: "1", birthYear: "2000", birthMonth: "1" }) =>
  fetch(link, { method: "POST", body: new URLSearchParams(answers), redirect: "manual", headers: { cookie } });
