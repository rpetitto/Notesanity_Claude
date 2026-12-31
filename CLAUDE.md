# Notesanity

The worksheet you already made, handed out and handed back without printing.

Teachers build notebooks from PDFs or blank paper, students write on them with a
stylus or a keyboard, teachers grade the work in place. The message is written to
one teacher, never a school: the promise is no more paper, the reason it is
finally true is that the whole loop lives in one place, and the offer is that they
keep Classroom, their files and their gradebook.

Runs on Cloudflare — Workers, D1, R2 and Email Sending — in Robert's own account.
It was migrated off the Fling platform in September 2026; nothing depends on that
vendor any more.

## Layout

```
src/worker/        the API (Hono) and the platform layer over Cloudflare bindings
src/worker/platform/   db, storage, email, billing, cron, migrations — the seam over the bindings
src/shared/        constants the worker, the SPA and the marketing build all read (plans, the beta switch)
src/react-app/     the SPA
marketing/         the static marketing pages (landing, help, pricing, terms, privacy, status)
scripts/           build and one-off migration tooling
```

`src/worker/platform` exists on purpose. Application code imports `db`, `storage`,
`app`, `migrate` and `cron` from there rather than reaching for bindings directly,
so a change of database or mail provider is a file rather than an edit across 150
call sites. `databaseFor()` in `entry.ts` is where a request gets pointed at one
district's database once sharding is needed.

## Commands

```
npm install --legacy-peer-deps   a fresh clone needs the flag: glide-data-grid pins marked@4, the app uses 18
npm run dev        wrangler dev — the whole thing with real bindings, port 8787
npm run dev:ui     vite with HMR, proxying /api to wrangler on 8787
npm run build      builds the SPA and renders the marketing pages
npm run deploy     build then deploy
npx wrangler d1 execute notesanity --remote --command "SELECT ..."
npx wrangler secret put STRIPE_SECRET_KEY        Stripe; also STRIPE_WEBHOOK_SECRET (test mode until launch)
npx wrangler secret put AWS_ACCESS_KEY_ID        SES, if switching mail off Cloudflare; also AWS_SECRET_ACCESS_KEY
npx wrangler secret put ANTHROPIC_API_KEY        Design with AI (Claude); without it the feature says it isn't switched on
npx wrangler dev --var AI_STANDIN:1              Design with AI against a free stand-in instead of Claude (tests use this)
npx wrangler secret put CLEVER_CLIENT_ID          Clever sign-in; also CLEVER_CLIENT_SECRET, CLASSLINK_CLIENT_ID, CLASSLINK_CLIENT_SECRET
                                                 redirect URI to register: https://<host>/api/auth/sso/{clever|classlink}/callback
npx wrangler secret put TURNSTILE_SECRET_KEY      the contact form's bot check; its public half is src/shared/turnstile.mjs
npx wrangler dev --var SSO_STANDIN:1             Clever and ClassLink against a local stand-in page (localhost only; tests use this)
npx wrangler dev --var AUTH_DEV_LINKS:1          sign-up/sign-in links come back in the response (localhost only)
tests/e2e/run.sh tenancy                         end-to-end suites on a fresh local server: tenancy, ai-designer, print, gradebook, answers, live, share, sso, contact, newcomers
tests/e2e/run.sh demo                            re-records the landing page's screen recording (public/media), invented class; rerun when those screens change
```

Run `npm run build` before the suites (they drive the built SPA), and run
`tenancy` after any change to a route: it is the check that schools, teachers,
students and families stay apart.

Deploying needs Cloudflare credentials in `.cf-credentials` (gitignored):
`. ./.cf-credentials` first. If that token has been revoked, ask rather than
working around it. Worker secrets go in with `wrangler secret put` and never in
`wrangler.jsonc`; locally they live in `.dev.vars` (gitignored) under the same
names.

## Things worth knowing before changing them

- **Migrations run themselves** on first request, tracked in `_migrations`. Three
  of them mutate data rather than schema, so never let them run against a
  database that was populated some other way — see the comment in
  `scripts/export-fling.mjs`, which explains both ways to get that wrong.
- **Ink lives in R2, not D1.** A page's strokes are one object per layer under
  `notebooks/{id}/ink/`; the `layers` row keeps only `rev`, `updated_at` and
  `byte_length`, which is what lets the roster-wide "who has started" queries
  stay one query each. Every asset a notebook owns sits under its own prefix,
  and deleting the notebook sweeps that prefix — so nothing else may point into
  it (the page library copies bytes out for exactly this reason).
- **The beta switch is `src/shared/plans.mjs`.** The worker's plan gates,
  Checkout, and the static pricing page all read it. While `BETA_FREE` is true
  no gate refuses anything and prices render struck through. Flip it in one
  deliberate commit, a full semester after the notice the pricing page promises.
- **The root path is decided in the Worker.** `/` serves the static landing page
  to a visitor and the app to anyone with a session; every other marketing page
  is a static file and never reaches the Worker.
- **Marketing pages are static HTML, not app routes**, so a reader doesn't
  download the app bundle and link previews still work.
- **Design with AI is metered even in the beta.** `AI_PAGES_FREE` / `AI_PAGES_PAID`
  in `src/shared/plans.mjs`, counted per teacher per month in `ai_usage` when a
  design is made (refunded if it fails); refining a design is free, up to ten
  changes. Only the teacher's description and chosen source material go to
  Anthropic — keep it that way, and keep the privacy page's list in step.
- **There is no row-level security; every route is the rule.** Use the guards
  (`requireClassTeacher`, `requireClassMember`, `notebookAccess` +
  `requireNotebookTeacher`) and tie every id from a request back to the
  caller's class or notebook in the same WHERE clause. A teacher never creates
  an account on another school's domain (`addressBelongsElsewhere`), domains
  go through `checkSchoolDomains`, uploaded files are served with
  `fileHeaders`, and anything guessable goes through `throttle`.
- **Signing up proves the address.** A password sign-up is held, hashed, with
  a single-use link and only becomes an account when the link is opened —
  never set a password or start a session for an address nobody has proven.
- **Opening an emailed link changes nothing.** `GET /api/auth/magic/callback`
  shows a button; its POST signs in. School mail scanners open every link, so
  never make a GET use a token up. Tests go through `tests/e2e/open-link.mjs`.
- **Where no school speaks for a student, a parent does** (`lib/parents.ts`, `shared/age.ts`, `pages/Waiting.tsx`,
  `pages/Parent.tsx`; the same rules as Flipisode). In a teacher's own space every student says when they were
  born before anything opens; keep `users.age_ok_at` / `under_13_at`, never the date, and never hint at which age
  counts. `ageGate` in `requireUser` stops them everywhere else, so a new route must go through `requireUser`.
  Under 13 they wait: a parent's one press sets `age_ok_at`; until then nothing they do may be written down.
  `under_13_at` stays after a yes, and a yes by email only holds while a child's work isn't passed on: anything
  new that shares, records or shows work outside the class checks `isUnder13`. No answer in 14 days, or a no, and
  `forgetStudent` erases it all at once. The email the day after a yes is required by the rules; don't drop it.
- **New teachers no school vouches for** (`lib/newcomer.ts`): 18 or over to open a classroom, asked after the
  address is proven. On a domain staff and students share, a new teacher is `pending` until an admin confirms.
  `tests/e2e/run.sh newcomers` covers both of these.
- **Every uploaded picture goes through `withoutPhotoDetails`** (`lib/photo.ts`)
  before `storage.put`, so no photo carries where it was taken.
- **What's kept, and for how long, is on the privacy page.** `purgeOldRecords`
  and `purgeExpired` in `lib/trash.ts` carry it out; change them together.
- **Blocking is checked where a session is read, not only where one starts.**
  `users.blocked_at` is in the session lookups in `routes/auth.ts`, and
  `findOrCreateUser` refuses a blocked address for every link and provider.
  Anything that should end someone's access runs `endAccessStatements`
  (sessions, unopened email links, support views). `tests/e2e/run.sh sessions`.
- **A district vouches only for its own school.** Clever/ClassLink sign-in
  (`routes/sso.ts`) is accepted only when the email's domain belongs to a
  school (`orgForDomain`, never the superadmin fallback in `resolveOrgFor`),
  that school's admin linked the provider, and the signed token names that
  same district or tenant. Superadmin addresses never sign in this way.
- **Answer keys never reach a student.** `fields.answer_key` and `points` are
  selected only for a teacher (`GET /api/notebooks/:id`, the check routes in
  `assignments.ts`); every student and family route names its columns, so never
  `SELECT *` from `fields` into a response. Marks overruling the key live in
  `answer_marks`, per assignment. The `answers` suite checks both.
- **District addresses (woodward.notesanity.com) are one column.** Cloudflare
  sends every `*.notesanity.com` to this Worker (a wildcard AAAA record and a
  `*.notesanity.com/*` route, made once in the dashboard/API, not in
  `wrangler.jsonc`); `orgs.subdomain` names the school, set automatically from
  its email domain. Google, Clever and ClassLink only accept sign-ins on the
  main address, so on a district address those buttons go there, and the
  session cookie is set for the whole domain (`setSiteCookie`). People work on
  the main address unless the school's `subdomain_home` is on — Classroom and
  Drive run in the browser and need the exact origin in the Google console.
  See `lib/subdomain.ts`; `tests/e2e/run.sh subdomains` checks it.
- **`/api/status` really probes.** Keep it that way — a status page that reports
  a value someone set by hand is worse than none.

## Public pages

`marketing/` holds the website. When a user-visible change ships, the changelog,
the landing page and the help center have to keep up with it — use the
`notesanity-docs` skill, which says which of the three a given change touches and
how entries are written.

## Brand

Pine `#20302C`, mint `#7FD1AE`, oat `#F4EFE6`. Space Grotesk for display, Nunito
for body. 3px outlines, 22px card corners, 999px pills, a hard 4px offset shadow,
16px interface text floor, 44px tap targets.
