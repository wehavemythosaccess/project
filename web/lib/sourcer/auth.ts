// The token this app presents to the sourcing backend. The backend accepts the Clerk session
// token of a signed-in user (it checks the signature against Clerk's JWKS and the issuer against
// its AUTH_ISSUERS) and, for server-side calls, the token of an identity in SERVICE_IDENTITIES.

interface ClerkGlobal {
  loaded?: boolean;
  session?: { getToken(): Promise<string | null> } | null;
}

/**
 * In the browser the Clerk session token of the signed-in user, on the server SOURCER_TOKEN.
 * Undefined when nobody is signed in or no token is configured; the backend then treats the
 * caller as anonymous. Clerk session tokens live for about a minute, so ask for one per call.
 */
export async function sourcerToken(): Promise<string | undefined> {
  if (typeof window === "undefined") return process.env.SOURCER_TOKEN || undefined;
  const clerk = (window as { Clerk?: ClerkGlobal }).Clerk;
  try {
    return (await clerk?.session?.getToken()) ?? undefined;
  } catch {
    return undefined;
  }
}
