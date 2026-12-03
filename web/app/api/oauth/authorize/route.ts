import { getCustomer } from "@/lib/account";
import { checkAuthorize, issueCode, oauthConfigured } from "@/lib/oauth";

// Consent for an agent's authorization request; the page is /dashboard/agents/authorize.
//   GET  ?<authorization request>  -> {client, redirectHost, user} to show, or {error}; 401 when signed out
//   POST form {decision, ...request} -> 303 to the client's redirect URI with a code (or access_denied)

export async function GET(request: Request) {
  if (!oauthConfigured) return Response.json({ error: "OAuth is not configured on this deployment." }, { status: 503 });
  const checked = checkAuthorize(new URL(request.url).searchParams);
  if ("error" in checked) return Response.json({ error: checked.error }, { status: 400 });
  const customer = await getCustomer();
  if (!customer) return Response.json({ error: "Sign in first." }, { status: 401 });
  return Response.json({
    client: checked.client.name,
    redirectHost: new URL(checked.request.redirectUri).host,
    user: customer.email || customer.name,
  });
}

export async function POST(request: Request) {
  // The consent form posts from this origin only.
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "Cross-site request." }, { status: 403 });
  const form = new URLSearchParams(await request.text());
  const checked = checkAuthorize(form);
  if ("error" in checked) return Response.json({ error: checked.error }, { status: 400 });
  const customer = await getCustomer();
  if (!customer) return Response.json({ error: "Sign in first." }, { status: 401 });

  const target = new URL(checked.request.redirectUri);
  if (form.get("decision") === "allow") target.searchParams.set("code", issueCode(checked.request, customer));
  else target.searchParams.set("error", "access_denied");
  if (checked.request.state) target.searchParams.set("state", checked.request.state);
  return Response.redirect(target.toString(), 303);
}
