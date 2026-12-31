import { useQuery } from "@tanstack/react-query";
import { api, type Me } from "./api";
import { setGoogleAccount } from "./google";

export interface Impersonating {
  superadminEmail: string;
  reason: string;
  expiresAt: string;
}

/** What the person has and what it means today — see the worker's lib/plans.ts. */
export interface Plan {
  tier: "free" | "pro" | "school";
  source: "school" | "department" | "pro" | "free";
  label: string;
  /** True while everything is free: every gate is open and prices are struck through. */
  beta: boolean;
  quota: { used: number; limit: number | null; remaining: number | null; unlimited: boolean };
  renewsAt: string | null;
  cancelAtPeriodEnd: boolean;
  canUpgrade: boolean;
  hasPortal: boolean;
  seats: { used: number; total: number } | null;
  prices: { pro: number; department: number; school: number };
}

interface MeResponse {
  user: Me | null;
  org: { name: string; primaryDomain: string; subdomain: string | null; solo: boolean } | null;
  /** The origin this person should be on (their school's address or the main one); null to stay put. */
  home: string | null;
  impersonating: Impersonating | null;
  plan: Plan | null;
}

export function useSession() {
  const q = useQuery({
    queryKey: ["me"],
    queryFn: () => api.get<MeResponse>("/api/me"),
    retry: false,
    staleTime: 60_000,
  });
  // Google's remembered tokens belong to this account and no other.
  if (!q.isLoading) setGoogleAccount(q.data?.user ? { email: q.data.user.email, id: q.data.user.id } : null);
  return {
    user: q.data?.user ?? null,
    org: q.data?.org ?? null,
    impersonating: q.data?.impersonating ?? null,
    plan: q.data?.plan ?? null,
    home: q.data?.home ?? null,
    isLoading: q.isLoading,
    error: q.error as Error | null,
    refetch: q.refetch,
  };
}

/**
 * Signing in is no longer a link to somewhere else — Google is asked in the
 * page and answered by our own endpoint — so only signing out is a href.
 */
export const signOutHref = "/api/auth/leave";

/**
 * The district address a page was opened on, from /api/district. `subdomain`
 * is set whenever the address has one, `district` only when a school owns it;
 * `mainOrigin` is where Google, Clever and ClassLink sign-in happen.
 */
export interface DistrictInfo {
  subdomain: string | null;
  district: { name: string; subdomain: string; home: boolean; clever: boolean; classlink: boolean } | null;
  mainOrigin: string | null;
}

export function useDistrict(slug?: string | null) {
  return useQuery({
    queryKey: ["district", slug ?? ""],
    queryFn: () => api.get<DistrictInfo>(`/api/district${slug ? `?slug=${encodeURIComponent(slug)}` : ""}`),
    staleTime: Infinity,
    retry: false,
  });
}
