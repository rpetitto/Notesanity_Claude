import type { Question } from "./newcomer";

/**
 * Where a link from an email lands.
 *
 * Opening the link does nothing by itself; pressing the button does. School
 * mail systems open every link in a message to check it, and when opening was
 * enough they used up the sign-in before the person ever saw it.
 *
 * A page of its own rather than part of the app: it works before the app has
 * loaded and with scripts off, and it carries no script at all.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const COPY: Record<string, { heading: string; button: string }> = {
  magic: { heading: "Sign in to Notesanity", button: "Sign in" },
  verify: { heading: "Confirm your email", button: "Confirm and sign in" },
  reset: { heading: "Set a new password", button: "Continue" },
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function fields(question: Question | null): string {
  if (question === "adult") {
    return `<label class="tick"><input type="checkbox" name="adult" value="1" required>
      <span>I'm 18 or older, and I teach or work with students.</span></label>`;
  }
  if (question === "birth") {
    const year = new Date().getUTCFullYear();
    return `<fieldset><legend>When were you born?</legend><div class="two">
      <label>Month<select name="birthMonth" required><option value="">Choose</option>${MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("")}</select></label>
      <label>Year<select name="birthYear" required><option value="">Choose</option>${Array.from({ length: 100 }, (_, i) => `<option>${year - i}</option>`).join("")}</select></label>
      </div><p class="quiet">We check this once and don't keep it.</p></fieldset>`;
  }
  return "";
}

export function confirmPage(o: { token: string; email: string; purpose: string; question: Question | null; problem?: string }): string {
  const copy = COPY[o.purpose] ?? COPY.magic;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#20302C">
<title>${copy.heading} · Notesanity</title>
<link rel="icon" href="/notesanity.svg" type="image/svg+xml">
<link rel="stylesheet" href="/fonts/fonts.css">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:24px 16px;background:#F4EFE6;color:#20302C;font:17px/1.5 Nunito,system-ui,sans-serif}
.brand{display:flex;align-items:center;gap:10px;font:700 24px 'Space Grotesk',system-ui,sans-serif}
main{width:100%;max-width:440px;background:#fff;border:3px solid #20302C;border-radius:22px;box-shadow:4px 4px 0 0 #20302C;padding:26px}
h1{margin:0 0 8px;font:700 26px/1.2 'Space Grotesk',system-ui,sans-serif}
p{margin:0 0 18px}
b{overflow-wrap:anywhere}
.quiet{margin:10px 0 0;font-size:16px;color:#4a5a55}
fieldset{margin:0 0 20px;padding:0;border:0}
legend{padding:0}
legend,.two label{font-weight:700}
.two{display:grid;grid-template-columns:3fr 2fr;gap:12px;margin-top:8px}
select{display:block;width:100%;min-height:48px;margin-top:4px;padding:0 10px;border:3px solid #20302C;border-radius:12px;background:#fff;color:inherit;font:inherit}
.tick{display:flex;gap:12px;align-items:flex-start;margin:0 0 20px;padding:12px;border-radius:14px;background:#F4EFE6}
.tick input{flex:none;width:24px;height:24px;margin:1px 0 0;accent-color:#20302C}
button{width:100%;min-height:52px;border:3px solid #20302C;border-radius:999px;background:#7FD1AE;color:#20302C;font:700 18px 'Space Grotesk',system-ui,sans-serif;box-shadow:4px 4px 0 0 #20302C;cursor:pointer}
button:active{transform:translate(3px,3px);box-shadow:none}
:focus-visible{outline:3px solid #20302C;outline-offset:3px}
.problem{padding:12px 14px;border:3px solid #8a6a1f;border-radius:14px;background:#f7e6bf;color:#5c4611}
</style></head>
<body>
<div class="brand"><img src="/notesanity.svg" alt="" width="34" height="34">Notesanity</div>
<main>
<h1>${copy.heading}</h1>
${o.problem ? `<p class="problem" role="alert">${esc(o.problem)}</p>` : ""}
<p>You're signing in as <b>${esc(o.email)}</b>.</p>
<form method="post" action="/api/auth/magic/callback">
<input type="hidden" name="token" value="${esc(o.token)}">
${fields(o.question)}
<button type="submit">${copy.button}</button>
</form>
</main>
</body></html>`;
}
