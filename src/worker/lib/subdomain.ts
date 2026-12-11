/**
 * District addresses: woodward.notesanity.com and the like.
 *
 * Cloudflare sends every `*.notesanity.com` to this Worker (one wildcard DNS
 * record and one wildcard route, set up once), so a district's address is
 * nothing but the `orgs.subdomain` column. A school made today gets one from
 * its email domain (woodward.edu → woodward) and nobody touches Cloudflare.
 *
 * Two things the subdomain does not change, and why:
 *
 * - **Signing in with Google, Clever or ClassLink happens on the main
 *   address.** Each of those needs every return address registered with it in
 *   advance, and none of them accept a wildcard. So those buttons on a
 *   district's page go to notesanity.com, and the session comes back because
 *   the cookie is set for the whole of notesanity.com (see `cookieDomain`).
 * - **Where a signed-in person works** is the main address unless the school's
 *   `subdomain_home` is on. Classroom import, posting to Classroom and the
 *   Drive tools run in the browser against Google, which only answers pages
 *   whose exact address is listed in the Google Cloud console. Switch a school
 *   to home only once its address is listed there.
 */

import type { Context } from "hono";
import { currentEnv, db } from "../platform";

/** The domain districts hang off. A var so tests can use a made-up one. */
export function baseDomain(): string {
  const v = (currentEnv() as Record<string, unknown>).BASE_DOMAIN;
  return (typeof v === "string" && v.trim() ? v.trim() : "notesanity.com").toLowerCase();
}

/**
 * Names a district can never have: ours, the mail records on the zone, and
 * anything that would read as an official page of Notesanity itself.
 */
export const RESERVED_SUBDOMAINS = new Set([
  "www", "api", "app", "apps", "admin", "superadmin", "mail", "email", "smtp", "imap", "pop", "mx",
  "cf-bounce", "bounce", "status", "help", "support", "docs", "blog", "news", "about", "pricing",
  "billing", "pay", "login", "signin", "signup", "auth", "sso", "account", "accounts", "id",
  "static", "assets", "cdn", "media", "img", "files", "dev", "staging", "test", "beta", "demo",
  "notesanity", "family", "parents", "teachers", "students", "school", "schools", "district",
]);

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** Why a name can't be used, or null when it can. Doesn't check whether it's taken. */
export function subdomainProblem(slug: string): string | null {
  if (!SLUG.test(slug)) return "Use 1–40 lowercase letters, numbers or dashes, starting and ending with a letter or number.";
  if (slug.includes("--")) return "Use single dashes only.";
  if (RESERVED_SUBDOMAINS.has(slug)) return `"${slug}" is reserved.`;
  return null;
}

/** The subdomain a request came in on, or null for the main address, www, localhost and the rest. */
export function slugFromHost(hostname: string, base = baseDomain()): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host.endsWith(`.${base}`)) return null;
  const sub = host.slice(0, -(base.length + 1));
  if (!sub || sub.includes(".") || sub === "www") return null;
  return sub;
}

/** True when the request is on the main address or one of its subdomains. */
export function onBaseDomain(hostname: string, base = baseDomain()): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === base || host.endsWith(`.${base}`);
}

/**
 * The `Domain=` a session cookie should carry, so one sign-in counts on every
 * district address. Empty on localhost and workers.dev, where a host-only
 * cookie is right.
 */
export function cookieDomain(c: Context): string {
  const host = new URL(c.req.url).hostname;
  return onBaseDomain(host) ? baseDomain() : "";
}

/** Where the main address lives, as an origin, for links and redirects; null off-domain. */
export function baseOrigin(c: Context): string | null {
  const url = new URL(c.req.url);
  if (!onBaseDomain(url.hostname)) return null;
  return `${url.protocol}//${baseDomain()}${url.port ? `:${url.port}` : ""}`;
}

/** A district's own origin. */
export function districtOrigin(c: Context, slug: string): string | null {
  const url = new URL(c.req.url);
  if (!onBaseDomain(url.hostname)) return null;
  return `${url.protocol}//${slug}.${baseDomain()}${url.port ? `:${url.port}` : ""}`;
}

/** The first suggestion for a school's address: its email domain's first word. */
export function suggestSubdomain(domain: string): string {
  const first = domain.toLowerCase().replace(/^@/, "").split(".")[0] ?? "";
  return first.replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

/**
 * Give a school its address if it has none: the suggestion, or the
 * suggestion with -2, -3… when another school has it. A personal space, a
 * placeholder domain, or a name that can't be used gets nothing — a
 * superadmin can still set one by hand.
 */
export async function assignSubdomain(orgId: string): Promise<string> {
  const org = await db
    .prepare(`SELECT primary_domain, subdomain, solo FROM orgs WHERE id = ?`)
    .bind(orgId)
    .first<{ primary_domain: string; subdomain: string; solo: number }>();
  if (!org || org.subdomain || org.solo || org.primary_domain.startsWith("unset:")) return org?.subdomain ?? "";
  const stem = suggestSubdomain(org.primary_domain);
  if (!stem) return "";
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? stem : `${stem.slice(0, 37)}-${n}`;
    if (subdomainProblem(slug)) continue;
    const taken = await db.prepare(`SELECT id FROM orgs WHERE subdomain = ?`).bind(slug).first();
    if (taken) continue;
    // The unique index is the real guard against two schools racing for one name.
    const res = await db
      .prepare(`UPDATE orgs SET subdomain = ? WHERE id = ? AND subdomain = ''`)
      .bind(slug, orgId)
      .run()
      .catch(() => null);
    if (res?.meta?.changes) return slug;
  }
  return "";
}

export interface District {
  name: string;
  subdomain: string;
  home: boolean;
  clever: boolean;
  classlink: boolean;
}

/** The school a subdomain belongs to, for the sign-in page. Public: names only, nothing private. */
export async function districtForSlug(slug: string): Promise<District | null> {
  const row = await db
    .prepare(`SELECT name, subdomain, subdomain_home, clever_district_id, classlink_tenant_id FROM orgs WHERE subdomain = ?`)
    .bind(slug)
    .first<{ name: string; subdomain: string; subdomain_home: number; clever_district_id: string; classlink_tenant_id: string }>();
  if (!row) return null;
  return {
    name: row.name,
    subdomain: row.subdomain,
    home: !!row.subdomain_home,
    clever: !!row.clever_district_id,
    classlink: !!row.classlink_tenant_id,
  };
}

/**
 * Set (or, with maxAge 0, clear) one of our cookies so it counts on every
 * district address. On the main domain that means `Domain=notesanity.com`, and
 * the host-only cookie of the same name an older sign-in left behind is
 * cleared alongside it, so the browser never holds two that disagree.
 * Off-domain (localhost, workers.dev) it is the plain host-only cookie.
 */
export function setSiteCookie(c: Context, name: string, value: string, maxAgeSeconds: number) {
  const secure = new URL(c.req.url).protocol === "https:" ? "; Secure" : "";
  const domain = cookieDomain(c);
  const tail = `Path=/; HttpOnly; SameSite=Lax`;
  if (domain) {
    c.header("Set-Cookie", `${name}=${value}; Domain=${domain}; ${tail}; Max-Age=${maxAgeSeconds}${secure}`, { append: true });
    c.header("Set-Cookie", `${name}=; ${tail}; Max-Age=0${secure}`, { append: true });
  } else {
    c.header("Set-Cookie", `${name}=${value}; ${tail}; Max-Age=${maxAgeSeconds}${secure}`, { append: true });
  }
}

/** Every value a cookie has in this request — two, while an old host-only one lingers. */
export function cookieValues(c: Context, name: string): string[] {
  const raw = c.req.header("Cookie") ?? "";
  return [...raw.matchAll(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`, "g"))].map((m) => m[1]);
}
