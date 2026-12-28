/**
 * The public half of the contact form's bot check (Cloudflare Turnstile).
 *
 * A site key is public by design: it sits in the page source. The secret half
 * is the worker secret TURNSTILE_SECRET_KEY and never appears here.
 *
 * While this is empty the page shows no check, and while the secret is unset
 * the worker asks for none, so neither half alone can lock a real person out.
 * To switch it on: set the secret, fill this in, deploy.
 */
export const TURNSTILE_SITE_KEY = "";

/** Cloudflare's always-passes key, used when the page is served from localhost. */
export const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
