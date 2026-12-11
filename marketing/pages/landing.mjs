import { layout } from "../layout.mjs";
import { BETA_FREE } from "../../src/shared/plans.mjs";
import { lessonLoop } from "./lesson-loop.mjs";

/**
 * The landing page.
 *
 * The hero does two things a static page usually can't: it rotates the noun in
 * the headline, and it shows the product rather than describing it.
 *
 * The rotating word is typed over a real one. `notebooks` is in the HTML, so a
 * crawler, a link preview, and anyone without JavaScript read a complete
 * headline; the script only takes over afterwards.
 *
 * It sits at the end of its line by design. The first attempt kept it mid-
 * sentence and reserved the width of the longest word so the rest of the line
 * wouldn't jump — which worked, and then pushed "your class" onto a line of its
 * own on every screen narrow enough to matter. Ending the line instead means a
 * changing width disturbs nothing at all, and the only thing that moves is the
 * caret, which is what a caret is for.
 *
 * The art is HTML and CSS rather than a screenshot. Screenshots of an app in
 * beta are stale within a fortnight, they carry real student names, and they
 * cost a download; these panels are a few kilobytes, stay sharp on any screen,
 * and can be corrected in the same commit as the feature they depict.
 *
 * The one recording below the fold answers those three objections another
 * way: `scripts/record-demo.mjs` makes it from the running app with an
 * invented class (run it again when those screens change), it is a third of a
 * megabyte, and it isn't fetched until someone scrolls to it.
 */

/**
 * Small line icons for the feature cards, in the brand's own stroke. Drawn
 * inline for the same reason as the hero: a few hundred bytes, never stale.
 */
const ICON = {
  file: "M7 3h7l5 5v13H7zM14 3v5h5M10 14l3-3 3 3M13 11v7",
  check: "M4 6h9M4 12h9M4 18h9M16 6l2 2 3-4M16 13l2 2 3-4",
  room: "M3 4h8v7H3zM13 4h8v7h-8zM3 13h8v7H3zM13 13h8v7h-8z",
  pen: "M4 20l4-1 11-11-3-3L5 16zM14 6l3 3M4 20c3 0 5-2 8 0",
  mic: "M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6",
  book: "M3 5h18v14H3zM3 10h18M9 5v14M15 5v14",
  share: "M8 12a3 3 0 1 1 0-.01M18 6a3 3 0 1 1 0-.01M18 18a3 3 0 1 1 0-.01M10.6 10.6l4.8-3M10.6 13.4l4.8 3",
  home: "M3 11l9-7 9 7M5 9v11h14V9M10 20v-6h4v6",
  cloud: "M7 18a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.7-1.5A4.5 4.5 0 0 1 17 18zM9 13l2 2 4-4",
};
const icon = (name) =>
  `<span class="ficon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="#20302C" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICON[name]}"/></svg></span>`;

const feature = (name, title, body) => `
  <div class="card fcard reveal">
    ${icon(name)}
    <h3>${title}</h3>
    <p class="small quiet" style="margin-bottom:0">${body}</p>
  </div>`;

/** Handwriting, drawn as paths — a suggestion of writing rather than lorem. */
const scribble = (paths, color = "#20302C", width = 2.2) =>
  paths
    .map(
      (d) =>
        `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join("");

const tile = (done, lines) => `
      <div class="tile${done ? " tile-done" : ""}"><svg viewBox="0 0 60 44">${scribble(lines, "#20302C", 1.6)}${done ? scribble(["M40 30l5 5 9-11"], "#A3341F", 2.2) : ""}</svg></div>`;

/**
 * The hero art: the product on the devices it runs on, so nobody mistakes a
 * paper-feeling page for a paper product. A laptop at the back shows the
 * teacher's live view of the class; a tablet in front shows one student's
 * notebook page, mid-answer, with a stylus beside it. Drawn in HTML and SVG
 * for the same reasons as before: sharp, tiny, and never out of date.
 */
const HERO_ART = `
<div class="hero-art devices" aria-hidden="true">

  <div class="laptop">
    <div class="lap-screen">
      <div class="app-bar">
        <span class="dotrow"><i></i><i></i><i></i></span>
        <span class="app-title">Live · Cell Structure</span>
        <span class="live-pill"><i></i>26 of 28 writing</span>
      </div>
      <div class="tiles">
        ${tile(true, ["M6 10c6-3 12 2 18-1s10-3 16 0", "M6 20c8-2 14 2 22 0", "M6 30c6-2 10 1 16 0"])}
        ${tile(false, ["M6 10c6-3 12 2 18-1s10-3 16 0", "M6 20c8-2 14 2 22 0"])}
        ${tile(true, ["M6 10c6-3 12 2 18-1s10-3 16 0", "M6 20c8-2 14 2 22 0", "M6 30c6-2 10 1 16 0"])}
        ${tile(false, ["M6 10c6-3 12 2 18-1"])}
        ${tile(true, ["M6 10c6-3 12 2 18-1s10-3 16 0", "M6 20c8-2 14 2 22 0", "M6 30c6-2 10 1 16 0"])}
        ${tile(false, ["M6 10c6-3 12 2 18-1s10-3 16 0", "M6 20c8-2 14 2 22 0"])}
      </div>
    </div>
    <div class="lap-base"></div>
  </div>

  <div class="tablet">
    <div class="tab-screen">
      <div class="tab-tools">
        <span class="tool on"></span><span class="tool t2"></span><span class="tool t3"></span>
        <span class="tab-page">Page 3 of 24</span>
      </div>
      <div class="page">
        <p class="page-title">Cell Structure</p>
        <p class="page-q">1. Label the nucleus.</p>
        <svg viewBox="0 0 200 62" class="cell">
          <ellipse cx="62" cy="31" rx="52" ry="26" fill="#EAF7F0" stroke="#20302C" stroke-width="2"/>
          <circle cx="58" cy="32" r="11" fill="#7FD1AE" stroke="#20302C" stroke-width="2"/>
          ${scribble(["M72 28c20-10 40-12 60-12", "M138 12c6 2 10 0 14 2s8 4 14 2 8-2 12 0"], "#20302C", 2)}
          ${scribble(["M178 34l6 7 11-14"], "#A3341F", 2.8)}
        </svg>
        <p class="page-q">2. What does it hold?</p>
        <svg viewBox="0 0 200 30" class="ans">
          ${scribble(["M6 16c10-6 18 4 28-1s16-5 26-1 18 3 28-1 14-4 22 0"], "#20302C", 2)}
        </svg>
        <span class="caret"></span>
      </div>
    </div>
  </div>
  <div class="stylus"></div>

  <div class="graded"><span class="chip chip-mint">Graded &amp; returned</span><span class="score">18<span class="of">/20</span></span></div>
</div>`;

const HERO_CSS = `
<style>
/* ---- hero layout ---- */
.hero{display:grid;gap:40px;align-items:center}
.hero h1{font-size:clamp(30px,4.2vw,44px)}
@media(min-width:1000px){.hero{grid-template-columns:minmax(0,1fr) minmax(0,470px);gap:44px}}

/* ---- the hero is a sheet of ruled notebook paper lying on the oat desk ----
   Paper for comfort (ruling, a margin line, punched holes, grain), and the
   crisp devices on top of it for the technology. */
.hero-sec{position:relative;padding:40px 0 40px}
.sheet-wrap{max-width:1200px}
.sheet{position:relative;background:
    linear-gradient(to right,transparent 63px,rgba(127,209,174,.9) 63px 65px,transparent 65px),
    repeating-linear-gradient(to bottom,transparent 0 31px,rgba(32,48,44,.075) 31px 32px) 0 14px,
    var(--grain),#fffefb;
  border:3px solid var(--pine);border-radius:22px;box-shadow:6px 6px 0 0 var(--pine);
  padding:52px clamp(20px,4vw,52px) 52px 96px}
.holes{position:absolute;left:22px;top:0;bottom:0;display:flex;flex-direction:column;justify-content:space-around;padding:40px 0}
.holes i{width:22px;height:22px;border-radius:999px;background:var(--oat);border:2px solid rgba(32,48,44,.25);
  box-shadow:inset 2px 2px 0 rgba(32,48,44,.12)}
@media(max-width:700px){
  .sheet{padding:36px 18px 36px 40px;background:
    linear-gradient(to right,transparent 27px,rgba(127,209,174,.9) 27px 29px,transparent 29px),
    repeating-linear-gradient(to bottom,transparent 0 31px,rgba(32,48,44,.075) 31px 32px) 0 14px,
    var(--grain),#fffefb}
  .holes{left:7px}.holes i{width:14px;height:14px}
  .sheet{overflow:hidden}
  .sheet .hero h1{font-size:clamp(30px,8.6vw,40px)}
  .sheet .hero>*{min-width:0}
}
/* Handwriting, used the way a teacher uses a pen: a note in the margin. */
.hand{font-family:'Caveat',cursive;font-weight:600;font-size:26px;line-height:1.1;color:#2E7D6B;max-width:none}
.hand-note{display:flex;align-items:flex-start;gap:6px;margin:6px 0 14px 18px}
.hand-note svg{flex:none;margin-top:-10px}
.hero h1{font-size:clamp(40px,5vw,58px);line-height:1.02;letter-spacing:-.025em;margin-bottom:22px}
/* A highlighter pass over the punchline, drawn once on load. */
.hl{white-space:nowrap;padding:0 .08em;margin:0 -.08em;
  background:linear-gradient(transparent 56%,var(--mint) 56%,var(--mint) 90%,transparent 90%) no-repeat 0 0/100% 100%;
  animation:hl-draw .9s cubic-bezier(.6,0,.2,1) .35s both}
@keyframes hl-draw{from{background-size:0 100%}}
.trust{display:inline-flex;align-items:center;gap:10px;margin:22px 0 0;padding:8px 16px 8px 8px;border:2px solid var(--pine);
  border-radius:22px;background:var(--white);font-size:15px;font-weight:700;max-width:none}
.trust i{flex-shrink:0;width:30px;height:30px;border-radius:999px;background:var(--mint);border:2px solid var(--pine);
  display:flex;align-items:center;justify-content:center;font-style:normal}


@keyframes pulse{70%{box-shadow:0 0 0 9px rgba(127,209,174,0)}100%{box-shadow:0 0 0 0 rgba(127,209,174,0)}}
@media (prefers-reduced-motion:reduce){.hl{animation:none}}
/* ---- devices ---- */
.hero-art{position:relative}
.chip{font-family:var(--display);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;
  padding:3px 9px;border-radius:999px;border:2px solid var(--pine);white-space:nowrap}
.chip-mint{background:var(--mint)}
.dotrow{display:flex;gap:4px}
.dotrow i{width:8px;height:8px;border-radius:999px;background:rgba(32,48,44,.22)}
.score{font-family:var(--display);font-size:22px;font-weight:700;line-height:1}
.score .of{font-size:13px;color:var(--quiet)}
.devices{min-height:400px}
@media(min-width:1000px){.devices{min-height:470px}}
.laptop{position:absolute;left:0;top:4%;width:88%}
.lap-screen{background:var(--white);border:9px solid var(--pine);border-bottom-width:12px;border-radius:16px 16px 6px 6px;overflow:hidden}
.lap-base{height:14px;margin:0 -7%;background:var(--pine);border-radius:3px 3px 14px 14px;position:relative}
.lap-base::after{content:"";position:absolute;left:42%;right:42%;top:0;height:5px;background:#3b4f49;border-radius:0 0 6px 6px}
.app-bar{display:flex;align-items:center;gap:8px;padding:7px 10px;background:var(--oat);border-bottom:2px solid var(--line)}
.app-title{font-family:var(--display);font-weight:700;font-size:12px;white-space:nowrap}
.live-pill{margin-left:auto;display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border-radius:999px;background:var(--pine);color:var(--oat);
  font-family:var(--display);font-size:10px;font-weight:700;white-space:nowrap}
.live-pill i{width:7px;height:7px;border-radius:999px;background:var(--mint);animation:pulse 1.8s infinite}
.tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:10px;background:#F8F6F1}
.tile{background:#fff;border:2px solid rgba(32,48,44,.25);border-radius:8px;padding:4px}
.tile-done{border-color:var(--mint)}
.tile svg{display:block;width:100%;height:auto}
.tablet{position:absolute;right:4%;bottom:0;width:50%;z-index:2;transform:rotate(3deg);
  background:var(--pine);border-radius:24px;padding:10px;box-shadow:6px 6px 0 0 var(--mint)}
.tab-screen{background:#fffefb;border-radius:15px;overflow:hidden;aspect-ratio:3/4;display:flex;flex-direction:column}
.tab-tools{display:flex;align-items:center;gap:6px;padding:7px 9px;border-bottom:2px solid var(--line);background:var(--oat)}
.tool{width:14px;height:14px;border-radius:999px;border:2px solid var(--pine);background:#20302C}
.tool.t2{background:#A3341F}.tool.t3{background:#F5D76E}
.tool.on{box-shadow:0 0 0 2px var(--mint)}
.tab-page{margin-left:auto;font-family:var(--display);font-size:9px;font-weight:700;color:var(--quiet);white-space:nowrap}
.page{position:relative;flex:1;padding:8px 10px;
  background:repeating-linear-gradient(to bottom,transparent 0 17px,rgba(32,48,44,.09) 17px 18px) 0 4px}
.page p{margin:0;max-width:none}
.page-title{font-family:var(--display);font-weight:700;font-size:13px;margin-bottom:4px!important}
.page-q{font-size:10px;line-height:1.5;color:var(--quiet)}
.cell,.ans{display:block;width:100%;height:auto;margin:2px 0 4px}
.caret{position:absolute;left:58%;bottom:22%;width:2px;height:12px;background:#2E7D6B;animation:blink 1s steps(1) infinite}
@keyframes blink{50%{opacity:0}}
.stylus{position:absolute;right:0;bottom:8%;width:10px;height:46%;z-index:3;transform:rotate(14deg);border-radius:6px 6px 3px 3px;
  background:linear-gradient(to right,#e9e6df,#fff 40%,#d9d5cc);border:2px solid var(--pine)}
.stylus::after{content:"";position:absolute;left:1px;right:1px;bottom:-9px;height:10px;background:var(--pine);clip-path:polygon(0 0,100% 0,50% 100%)}
.graded{position:absolute;left:4%;bottom:6%;z-index:4;display:flex;align-items:center;gap:10px;padding:8px 12px;background:var(--white);
  border:3px solid var(--pine);border-radius:16px;box-shadow:4px 4px 0 0 var(--pine);transform:rotate(-3deg)}
@media(max-width:520px){.devices{min-height:330px}.tablet{width:56%}.app-title{display:none}}
@media (prefers-reduced-motion:reduce){.live-pill i,.caret{animation:none}}

</style>`;

/** One row of "the usual way" against this one. */
const contrast = (usual, here) => `
  <li><span class="usual">${usual}</span><span class="here">${here}</span></li>`;

const PAGE_CSS = `
<style>
.contrast{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.contrast li{display:grid;gap:6px;padding:14px 16px;border:3px solid var(--pine);border-radius:18px;background:var(--white)}
@media(min-width:760px){.contrast li{grid-template-columns:1fr 1fr;gap:24px;align-items:center}}
.contrast .usual{color:var(--quiet);text-decoration:line-through;text-decoration-color:rgba(163,52,31,.55);text-decoration-thickness:2px}
.contrast .here{font-weight:700}
.contrast .here::before{content:"✓ ";color:#2E7D6B}
.contrast-head{display:none}
@media(min-width:760px){.contrast-head{display:grid;grid-template-columns:1fr 1fr;gap:24px;padding:0 19px 4px}}
.demo{margin:0;border:3px solid var(--pine);border-radius:22px;overflow:hidden;box-shadow:4px 4px 0 0 var(--pine);background:var(--white)}
.demo video{display:block;width:100%;height:auto;aspect-ratio:1200/750;background:var(--oat)}
.demo figcaption{padding:12px 16px;border-top:2px solid var(--line);font-size:16px;color:var(--quiet)}
.privacy-points{margin:12px 0 0;padding-left:20px}
.privacy-points li{margin:6px 0}
/* ---- what it works with ---- */
.works{display:flex;flex-wrap:wrap;align-items:center;gap:10px 12px;margin:0;padding:0;list-style:none}
.works-label{font-family:var(--display);font-size:14px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--quiet);margin-right:6px}
.works li{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 16px;border:2px solid var(--line);border-radius:999px;
  background:var(--white);font-family:var(--display);font-size:15px;font-weight:700}
.works img{width:20px;height:20px}

/* ---- a full-width pine band, for the two moments that should land hardest ---- */
.band{background:var(--pine);color:var(--oat);padding:80px 0;border-block:3px solid var(--pine)}
.band h2,.band h3{color:var(--oat)}
.band .eyebrow{color:var(--mint)}
.band .lede,.band .quiet{color:rgba(244,239,230,.75)}
.band a{color:var(--oat)}
.band .btn{color:var(--pine);border-color:var(--oat);box-shadow:4px 4px 0 0 var(--mint)}
.band .btn-primary{box-shadow:4px 4px 0 0 var(--oat)}
.band h2{font-size:clamp(30px,4.2vw,46px);line-height:1.08;letter-spacing:-.02em}
.band .contrast li{background:rgba(244,239,230,.06);border-color:rgba(244,239,230,.22)}
.band .contrast .usual{color:rgba(244,239,230,.55);text-decoration-color:rgba(232,120,96,.8)}
.band .contrast .here{color:var(--oat)}
.band .contrast .here::before{color:var(--mint)}
.band .contrast-head{color:rgba(244,239,230,.6)}
.band .contrast li:hover{border-color:var(--mint)}

/* ---- the demo, in a window frame ---- */
.demo-bar{display:flex;align-items:center;gap:6px;padding:10px 14px;border-bottom:2px solid var(--line);background:var(--oat)}
.demo-bar i{width:11px;height:11px;border-radius:999px;border:2px solid var(--pine);background:var(--white)}
.demo-bar i:first-child{background:var(--mint)}
.demo-bar span{margin-left:10px;font-family:var(--display);font-size:13px;font-weight:700;color:var(--quiet)}
.demo{box-shadow:8px 8px 0 0 var(--pine)}

/* ---- feature cards: an icon tile each, and a lift on hover ---- */
.fcard{transition:transform .15s,box-shadow .15s}
.fcard:hover{transform:translate(-3px,-3px);box-shadow:7px 7px 0 0 var(--pine)}
.ficon{width:52px;height:52px;border-radius:16px;border:3px solid var(--pine);background:var(--mint);
  display:flex;align-items:center;justify-content:center;margin-bottom:16px}
.fcard:nth-child(3n+2) .ficon{background:var(--oat)}
.ficon svg{width:26px;height:26px}

/* ---- reveal on scroll; only once the script has said it's running ---- */
.js .reveal{opacity:0;transform:translateY(18px);transition:opacity .6s ease,transform .6s cubic-bezier(.2,.7,.2,1)}
.js .reveal.in{opacity:1;transform:none}
@media (prefers-reduced-motion:reduce){.js .reveal{opacity:1;transform:none}}

.privacy-card{display:grid;gap:22px;background:var(--white)}
@media(min-width:760px){.privacy-card{grid-template-columns:auto 1fr;gap:30px}}
.shield{width:72px;height:72px;border-radius:20px;border:3px solid var(--pine);background:var(--mint);display:flex;align-items:center;justify-content:center}
.final h2{font-size:clamp(34px,5vw,56px)}

/* Oat is the page's paper, not every section's: white and mint carry most of it,
   so the one oat section left (the features) reads as warmth rather than beige. */
.bg-white{background:var(--white) var(--grain)}
:root{--grain:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .13 0 0 0 0 .19 0 0 0 0 .17 0 0 0 .07 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")}
.grain-bg{background:var(--grain),var(--oat)}
/* Graph paper for the feature list: a worksheet's own ruling, in pine at a whisper. */
.graph-bg{background:
  repeating-linear-gradient(to bottom,transparent 0 23px,rgba(32,48,44,.06) 23px 24px),
  repeating-linear-gradient(to right,transparent 0 23px,rgba(32,48,44,.06) 23px 24px),
  var(--white)}
.circled{position:relative;white-space:nowrap}
.circled::after{content:"";position:absolute;left:-14px;right:-12px;top:-8px;bottom:-10px;pointer-events:none;
  background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 60' preserveAspectRatio='none'%3E%3Cpath d='M12 34C10 14 90 5 160 6s132 8 130 26-80 24-150 23S8 50 14 30c3-10 30-18 60-20' fill='none' stroke='%237FD1AE' stroke-width='4' stroke-linecap='round'/%3E%3C/svg%3E") no-repeat 0 0/100% 100%}
@media(max-width:600px){.circled{white-space:normal}.circled::after{display:none}}
.bg-mint{background:var(--mint);border-block:3px solid var(--pine)}
.bg-mint .eyebrow{color:var(--pine)}
.bg-mint .demo figcaption{color:var(--pine)}
</style>`;

const DEMO_SCRIPT = `
<script>
(() => {
  const els = document.querySelectorAll(".reveal");
  if (!els.length || !("IntersectionObserver" in window)) return;
  document.documentElement.classList.add("js");
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
  }), { rootMargin: "0px 0px -8% 0px" });
  els.forEach((el) => io.observe(el));
})();
</script>`;

/**
 * The four steps, each with a small drawing of what that step looks like.
 *
 * Drawn rather than screenshotted for the same reasons as the hero, and kept
 * deliberately schematic: a page, a stack of copies, a check mark. They are
 * there to make the steps scannable at a glance, not to be read — which is why
 * they carry no words a translation would need and are hidden from screen
 * readers entirely. The heading beside each one already says it.
 */

export default () =>
  layout({
    path: "/",
    title: "Notesanity",
    description:
      "One notebook holds the whole class set. Hand out the worksheet you already have, watch it fill in, check it a question at a time, and send the grades to Google Classroom — no printing.",
    body: `
${HERO_CSS}
${PAGE_CSS}
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Caveat:wght@600&display=swap">
<section class="hero-sec grain-bg">
  <div class="wrap sheet-wrap">
  <div class="sheet">
  <div class="holes" aria-hidden="true"><i></i><i></i><i></i></div>
  <div class="hero">
    <div>
      <p class="eyebrow">For teachers and their classes</p>
      <h1>Hand it out, hand it in.<br><span class="hl">Nothing printed.</span></h1>
      <p class="lede">
        Going paperless usually means thirty copies in thirty students' folders, and grading by
        opening every one. Notesanity keeps the whole class set in one notebook: hand out the
        worksheet you already have, watch it fill in, check it a question at a time, and send the
        grades to Classroom. Keep your files, your Classroom and your gradebook.
      </p>
      <p style="margin-top:28px;display:flex;gap:12px;flex-wrap:wrap">
        <a class="btn btn-primary" href="/?signin=1">Start free</a>
        <a class="btn" href="#see-it">See it work</a>
      </p>
      <p class="hand-note" aria-hidden="true">
        <svg width="34" height="30" viewBox="0 0 34 30" fill="none" stroke="#2E7D6B" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M30 26C22 24 12 18 8 5M3 11l5-7 6 5"/></svg>
        <span class="hand">no card, no printer</span>
      </p>
      <p class="small quiet">
        ${BETA_FREE
          ? `<span class="beta">Beta</span>&nbsp;Free while we're in beta, with a full semester's notice before that changes — see <a href="/pricing">pricing</a>.`
          : `Free to start, Pro when you outgrow it — see <a href="/pricing">pricing</a>.`}
      </p>
      <p class="trust">
        <i aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#20302C" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10l9-6 9 6-9 6zM7 12.5V17c3 2.5 7 2.5 10 0v-4.5"/></svg></i>
        Built by a teacher at Woodward Academy, used by its students.
      </p>
    </div>
    ${HERO_ART}
  </div>
  </div>
  </div>
</section>

<section class="grain-bg" style="padding:16px 0 56px">
  <div class="wrap">
    <ul class="works">
      <li class="works-label" style="border:0;background:none;padding:0">Works with</li>
      <li><img src="/brand/google-classroom.svg" alt="" width="20" height="20">Google Classroom</li>
      <li><img src="/brand/google-drive.svg" alt="" width="20" height="20">Google Drive</li>
      <li>PDF, Word &amp; PowerPoint</li>
      <li>iPad &amp; Apple Pencil</li>
      <li>Chromebooks</li>
    </ul>
  </div>
</section>

<section class="band">
  <div class="wrap reveal">
    <p class="eyebrow">Why it finally sticks</p>
    <h2>The whole class set, in one place.</h2>
    <p class="lede" style="margin-bottom:20px">
      A PDF tool and an assignment post get a worksheet onto screens. Everything after that — finding
      each copy, grading it, getting the grade back — is still yours to stitch together. Here it's one
      loop.
    </p>
    <div class="contrast-head small quiet" aria-hidden="true"><span>The usual way</span><span>In Notesanity</span></div>
    <ul class="contrast">
      ${contrast("Thirty copies, one in each student's Drive", "One notebook, with every student's copy in it")}
      ${contrast("Find out who was stuck when it's handed in", "Watch every page fill in, live, from the front of the room")}
      ${contrast("Open each file and read question 1 thirty times", "Check question 1 for the whole class at once — the answer key has done the easy part")}
      ${contrast("Copy every grade into Classroom by hand", "Post the assignment to Classroom from here, and returned grades land in its gradebook")}
    </ul>
    <p class="small quiet" style="margin:16px 0 0">
      Coming from Kami, OneNote or Google Classroom on its own?
      <a href="/compare">See how Notesanity compares</a>.
    </p>
  </div>
</section>

<section class="bg-white">
  <div class="wrap">
    <p class="eyebrow">How it works</p>
    <h2>Build it, push it, assign it, grade it.</h2>
    <p class="lede" style="margin-bottom:0">The same four moves for every worksheet, from the copy you already have to a grade in Classroom.</p>
    ${lessonLoop([
      {
        title: "1 · Build it",
        caption: "Bring in a worksheet, a Drive file or blank paper. Add answer boxes, and a key if you like.",
        body: `Bring in a worksheet or start from blank paper. Add prompts and answer boxes where you
         want them, with an answer key on the ones that have a right answer. Group pages into
         sections so "the practice set" means something.`,
      },
      {
        title: "2 · Push it",
        caption: "One press gives every student their own copy. Add a page later, and the same press updates them all.",
        body: `One press sends it to the class, and every student gets their own copy. Fix a typo or
         add a page next week and the same press updates every copy — their writing stays
         exactly where they put it.`,
      },
      {
        title: "3 · Assign it",
        caption: "Not every notebook is homework. When one is, pick its pages and set a due date.",
        body: `Not every notebook is homework. When one is, pick the pages that make up the task and
         set a due date — one student can have their own — and those pages come back to you to be
         graded. A student who joins late gets caught up automatically.`,
      },
      {
        title: "4 · Grade it",
        caption: "Check each question across the class, or write on each student's page, and return it with a grade.",
        body: `Check the class a question at a time, with the key's marks to start from, or move
         between students and write on their page. Return it with a grade and a comment — or
         reopen it if they need another go.`,
      },
    ])}
  </div>
</section>

<section id="see-it" class="bg-mint">
  <div class="wrap">
    <p class="eyebrow">See it work</p>
    <h2>Thirty seconds of a worksheet coming back.</h2>
    <figure class="demo reveal">
      <div class="demo-bar" aria-hidden="true"><i></i><i></i><i></i><span>notesanity.com</span></div>
      <video src="/media/demo.mp4" poster="/media/demo-poster.jpg" controls playsinline preload="none"
        width="1200" height="750"
        aria-label="A class's worksheet pages filling in live; checking the first question with answers grouped and already marked, including one written by hand; turning scores into grades; and the gradebook."></video>
      <figcaption>
        A made-up class of six, in the app as it is today: the live view, Check by question with
        one answer written by hand, scores turned into grades, and the gradebook.
      </figcaption>
    </figure>
  </div>
</section>

<section class="graph-bg">
  <div class="wrap">
    <p class="eyebrow">What's in it</p>
    <h2>Everything a worksheet needs, and <span class="circled">nothing it doesn't.</span></h2>
    <div class="grid grid-3">
      ${feature("file", "Start from anything", `
        Upload a PDF, a Word file or a slide deck and it becomes a notebook, links and all. Start from
        blank paper — lined, graph, dot grid, staves. Or describe a page and <b>Design with AI</b> draws
        it, with the answer boxes placed and a draft answer key.`)}
      ${feature("check", "Check it question by question", `
        Give a box an answer key and every student's answer arrives already marked, identical answers
        grouped together. Overrule any of them, see the ones written by hand, and turn the scores into
        grades in one press.`)}
      ${feature("room", "See the whole room", `
        <b>Live</b> shows every student's page as they work, refreshed every few seconds. The student
        who stopped writing ten minutes ago stands out before the bell, not after it.`)}
      ${feature("pen", "Built for a stylus", `
        Pressure-sensitive ink, a highlighter that snaps straight along a line of text, an eraser that
        takes a stroke or just part of it, and palm rejection. <b>Read aloud</b> reads a page's printed
        words to a student who needs them.`)}
      ${feature("mic", "Ask for more than ink", `
        Drop text boxes, checkboxes, dropdowns, prompts, image uploads and audio recordings onto a page.
        A student can answer a question by talking to it.`)}
      ${feature("book", "Grades where you keep them", `
        A gradebook that reads like one — students down, assignments across, letter grades counted in
        the averages — and a CSV download. Post an assignment to Google Classroom and returned grades
        land in its gradebook too.`)}
      ${feature("share", "Share it with your team", `
        Build a template once and push it to every section; later changes go out with one press.
        <b>Send a copy to a colleague</b> gives another teacher their own copy, answer key and all, and
        never your students' work.`)}
      ${feature("home", "Families follow along", `
        Send a family code home and a parent or guardian sees their own child's notebooks, assignments
        and returned grades — to look at, never to change.`)}
      ${feature("cloud", "Nothing gets lost", `
        Work is saved as it's written and mirrored on the device first, so a dropped Wi-Fi connection
        doesn't cost a lesson. Need paper anyway? Print or download any pages, writing included.`)}
    </div>
  </div>
</section>


<section class="grain-bg">
  <div class="wrap">
    <div class="card privacy-card reveal">
      <div class="shield" aria-hidden="true"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#20302C" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5"/></svg></div>
      <div>
      <p class="eyebrow" style="margin-bottom:6px">Student privacy</p>
      <h2 style="margin-bottom:10px">Your students' work stays your school's.</h2>
      <ul class="privacy-points">
        <li>We don't sell data, show ads, or use trackers, and we don't train AI on student work.</li>
        <li>Design with AI sees only what you type or attach for that page — never a name, an answer or a grade.</li>
        <li>A copy you send a colleague carries your pages and your answer key, never your students.</li>
      </ul>
      <p style="margin:16px 0 0">
        Have a district student data privacy agreement? <a href="/contact">Send it to us</a> and
        we'll review it. The details are in the <a href="/privacy">privacy notice</a>, written for FERPA and COPPA.
      </p>
      </div>
    </div>
  </div>
</section>

<section class="band final" style="margin-bottom:-40px">
  <div class="wrap reveal">
    <div>
      <p class="eyebrow">${BETA_FREE ? "Free during the beta" : "Get started"}</p>
      <h2 style="margin-bottom:14px">${BETA_FREE
        ? "Free for your whole school while we're in beta."
        : "Free to start. Simple plans when you're ready."}</h2>
      <p class="lede" style="margin-bottom:28px">
        ${BETA_FREE
          ? "No card, no seat count, no trial clock. We're building this with teachers, and the fastest way to help is to use it and tell us what breaks."
          : "One teacher can start today for nothing. A department or a whole school buys on an invoice, and we switch it on."}
      </p>
      <p style="margin:0;display:flex;gap:12px;flex-wrap:wrap">
        <a class="btn btn-primary" href="/?signin=1">Start free</a>
        <a class="btn" href="/contact">Talk to us</a>
      </p>
    </div>
  </div>
</section>
${DEMO_SCRIPT}
`,
  });
