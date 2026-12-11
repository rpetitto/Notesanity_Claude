/**
 * Which district's address this is, for the sign-in page.
 *
 * Public on purpose: a district's address is printed on posters and in
 * emails home, and all this says is the school's name and which sign-in
 * buttons it uses. `mainOrigin` is where Google, Clever and ClassLink sign-in
 * happen (see lib/subdomain.ts for why they can't happen here).
 */

import { app } from "../platform";
import { handler } from "../lib/session";
import { baseOrigin, districtForSlug, slugFromHost } from "../lib/subdomain";

app.get("/api/district", handler(async (c) => {
  // `?slug=` is the main address asking on a district's behalf: its sign-in
  // buttons send people there with the name, so the page can still say whose
  // sign-in this is.
  const asked = (c.req.query("slug") ?? "").toLowerCase();
  const slug = slugFromHost(new URL(c.req.url).hostname) ?? (/^[a-z0-9-]{1,40}$/.test(asked) ? asked : null);
  const onSubdomain = !!slugFromHost(new URL(c.req.url).hostname);
  if (!slug) return c.json({ subdomain: null, district: null, mainOrigin: baseOrigin(c) });
  return c.json({
    subdomain: onSubdomain ? slug : null,
    district: await districtForSlug(slug),
    mainOrigin: baseOrigin(c),
  });
}));
