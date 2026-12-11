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

const HERO_ART = `
<div class="hero-art" aria-hidden="true">

  <!-- a rubber stamp: the promise, said once more in ink -->
  <svg class="stamp" viewBox="0 0 120 120">
    <defs><path id="stamp-ring" d="M60,60 m-43,0 a43,43 0 1,1 86,0 a43,43 0 1,1 -86,0"/></defs>
    <circle cx="60" cy="60" r="56" fill="#7FD1AE" stroke="#20302C" stroke-width="3"/>
    <circle cx="60" cy="60" r="31" fill="#F4EFE6" stroke="#20302C" stroke-width="2.5"/>
    <g class="stamp-ring"><text font-family="Space Grotesk,sans-serif" font-size="12" font-weight="700" letter-spacing="1.5" fill="#20302C">
      <textPath href="#stamp-ring" textLength="268" lengthAdjust="spacing">ZERO COPIES · NO PRINTER · NO PILE ·</textPath></text></g>
    <path d="M47 61l9 9 18-21" fill="none" stroke="#20302C" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>

  <div class="live"><i></i>Live · 26 of 28 writing</div>

  <!-- back: the notebook, and the fact that it reaches everyone at once -->
  <div class="panel panel-a">
    <div class="panel-bar">
      <span class="dotrow"><i></i><i></i><i></i></span>
      <span class="panel-title">Cell Structure</span>
      <span class="chip chip-quiet">24 pages</span>
    </div>
    <div class="paper">
      <svg viewBox="0 0 240 74" class="ink">
        ${scribble([
          "M14 22c14-6 26 4 40-2s24-8 38-3 22 6 34 1",
          "M14 44c18-5 30 3 46-1s28-6 40-2",
          "M14 66c12-4 22 3 34 0s20-5 30-2 18 4 28 1",
        ])}
      </svg>
    </div>
    <div class="panel-foot">
      <span class="small">Sent to 28</span>
      <span class="faces"><i>AM</i><i>JT</i><i>RK</i><i>+25</i></span>
    </div>
  </div>

  <!-- middle: a teacher's marks sitting on top of a student's work -->
  <div class="panel panel-b">
    <div class="panel-bar">
      <span class="panel-title">Ade&nbsp;M. · Page&nbsp;3</span>
      <span class="chip chip-mint">Annotating</span>
    </div>
    <div class="paper paper-grid">
      <svg viewBox="0 0 240 108" class="ink">
        ${scribble([
          "M16 30c12-7 22 5 34-1s22-7 33-2",
          "M16 52c16-4 26 4 40 0s24-5 34-1",
        ])}
        ${scribble(["M120 26c10 8 16 18 18 30", "M138 56c8-14 20-24 34-30"], "#A3341F", 3)}
        ${scribble(["M158 78l10 10 20-24"], "#A3341F", 3.4)}
      </svg>
      <span class="tooltip">Ms. Petitto · 2:14&nbsp;pm</span>
    </div>
  </div>

  <!-- front: what the student gets back -->
  <div class="panel panel-c">
    <div class="panel-bar">
      <span class="chip chip-mint">Graded &amp; returned</span>
      <span class="score">18<span class="of">/20</span></span>
    </div>
    <p class="feedback">
      “Nice work on Q3 — check your units in Q5.”
    </p>
  </div>

</div>`;

const HERO_CSS = `
<style>
/* ---- hero layout ---- */
.hero{display:grid;gap:40px;align-items:center}
.hero h1{font-size:clamp(30px,4.2vw,44px)}
@media(min-width:1000px){.hero{grid-template-columns:minmax(0,1fr) minmax(0,460px);gap:48px}}

/* ---- the panels ---- */
.hero-art{position:relative;min-height:330px;margin-top:8px}
@media(min-width:1000px){.hero-art{min-height:420px;margin-top:0}}
.panel{position:absolute;background:var(--white);border:3px solid var(--pine);border-radius:18px;
  box-shadow:5px 5px 0 0 var(--pine);overflow:hidden}
.panel-bar{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:2px solid var(--line);background:var(--oat)}
.panel-title{font-family:var(--display);font-weight:700;font-size:14px;white-space:nowrap}
.chip{font-family:var(--display);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;
  padding:3px 9px;border-radius:999px;border:2px solid var(--pine);white-space:nowrap}
.chip-mint{background:var(--mint)}
.chip-quiet{background:transparent;border-color:rgba(32,48,44,.3);color:var(--quiet)}
.dotrow{display:flex;gap:4px}
.dotrow i{width:8px;height:8px;border-radius:999px;background:rgba(32,48,44,.22)}
.paper{position:relative;background:#fff;padding:10px 0}
/* The ruling is drawn, not an image, so it stays sharp and weighs nothing. */
.paper::before{content:"";position:absolute;inset:0;
  background:repeating-linear-gradient(to bottom,transparent 0 21px,rgba(32,48,44,.13) 21px 22px)}
.paper-grid::before{background:
  repeating-linear-gradient(to bottom,transparent 0 21px,rgba(32,48,44,.10) 21px 22px),
  repeating-linear-gradient(to right,transparent 0 21px,rgba(32,48,44,.07) 21px 22px)}
.ink{position:relative;display:block;width:100%;height:auto}
.panel-foot{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:2px solid var(--line);background:var(--oat)}
.panel-foot .small{font-size:12px;color:var(--quiet)}
.faces{display:flex}
.faces i{width:22px;height:22px;margin-right:-6px;border-radius:999px;border:2px solid var(--pine);background:var(--mint);
  font-family:var(--display);font-size:9px;font-weight:700;font-style:normal;display:flex;align-items:center;justify-content:center}
.faces i:last-child{background:var(--oat);color:var(--quiet)}
.tooltip{position:absolute;right:10px;bottom:8px;background:var(--pine);color:var(--oat);
  font-family:var(--display);font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px;white-space:nowrap}
.score{margin-left:auto;font-family:var(--display);font-size:22px;font-weight:700;line-height:1}
.score .of{font-size:13px;color:var(--quiet)}
.feedback{margin:0;padding:12px 14px;font-size:14px;line-height:1.45;color:var(--pine)}

/* Placement. Percentages so the stack keeps its shape as the column narrows. */
.panel-a{left:0;top:0;width:66%;transform:rotate(-4deg)}
.panel-b{right:0;top:21%;width:66%;transform:rotate(3deg);z-index:2}
.panel-c{left:6%;bottom:0;width:60%;transform:rotate(-2deg);z-index:3}
@media(max-width:520px){
  .panel-a{width:76%}
  .panel-b{width:76%;top:20%}
  .panel-c{width:70%;left:2%}
  .hero-art{min-height:300px}
}
/* ---- the hero is a sheet of ruled notebook paper lying on the oat desk ----
   Paper for comfort (ruling, a margin line, punched holes, grain), and the
   crisp app panels and a live chip on top of it for the technology. */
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
  .live{top:-8%;right:0}
}
/* Handwriting, used the way a teacher uses a pen: a note in the margin. */
.hand{font-family:'Caveat',cursive;font-weight:600;font-size:26px;line-height:1.1;color:#2E7D6B;max-width:none}
.hand-note{display:flex;align-items:flex-start;gap:6px;margin:6px 0 14px 18px}
.hand-note svg{flex:none;margin-top:-10px}
.live{position:absolute;right:2%;top:-2%;z-index:5;display:inline-flex;align-items:center;gap:8px;padding:6px 14px;
  background:var(--pine);color:var(--oat);border-radius:999px;font-family:var(--display);font-size:13px;font-weight:700;
  box-shadow:3px 3px 0 0 var(--mint)}
.live i{width:9px;height:9px;border-radius:999px;background:var(--mint);box-shadow:0 0 0 0 rgba(127,209,174,.7);animation:pulse 1.8s infinite}
@keyframes pulse{70%{box-shadow:0 0 0 9px rgba(127,209,174,0)}100%{box-shadow:0 0 0 0 rgba(127,209,174,0)}}
@media (prefers-reduced-motion:reduce){.live i{animation:none}}
.hero h1{font-size:clamp(40px,6.2vw,68px);line-height:1.02;letter-spacing:-.025em;margin-bottom:22px}
/* A highlighter pass over the punchline, drawn once on load. */
.hl{white-space:nowrap;padding:0 .08em;margin:0 -.08em;
  background:linear-gradient(transparent 56%,var(--mint) 56%,var(--mint) 90%,transparent 90%) no-repeat 0 0/100% 100%;
  animation:hl-draw .9s cubic-bezier(.6,0,.2,1) .35s both}
@keyframes hl-draw{from{background-size:0 100%}}
.trust{display:inline-flex;align-items:center;gap:10px;margin:22px 0 0;padding:8px 16px 8px 8px;border:2px solid var(--pine);
  border-radius:22px;background:var(--white);font-size:15px;font-weight:700;max-width:none}
.trust i{flex-shrink:0;width:30px;height:30px;border-radius:999px;background:var(--mint);border:2px solid var(--pine);
  display:flex;align-items:center;justify-content:center;font-style:normal}

/* The panels drift a little, out of step with each other, like paper on a desk. */
.stamp{position:absolute;right:-6px;bottom:-4px;width:118px;height:118px;z-index:4;transform:rotate(12deg);
  filter:drop-shadow(3px 3px 0 #20302C)}
.stamp-ring{transform-origin:60px 60px;animation:spin 24s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes drift-a{50%{transform:rotate(-5deg) translateY(-6px)}}
@keyframes drift-b{50%{transform:rotate(2deg) translateY(-9px)}}
@keyframes drift-c{50%{transform:rotate(-1deg) translateY(-5px)}}
.panel-a{animation:drift-a 7s ease-in-out infinite}
.panel-b{animation:drift-b 8s ease-in-out .6s infinite}
.panel-c{animation:drift-c 6s ease-in-out 1.2s infinite}
@media(max-width:520px){.stamp{width:88px;height:88px;right:0}}
@media (prefers-reduced-motion:reduce){.panel,.stamp-ring,.hl{animation:none!important}}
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
