import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// Pages that need a signed-in customer. API routes check the session themselves and answer 401;
// /admin pages also check ADMIN_EMAILS on the server.
const needsLogin = createRouteMatcher(["/dashboard(.*)", "/admin(.*)", "/account(.*)"]);

export default clerkMiddleware(
  async (auth, request) => {
    if (needsLogin(request)) await auth.protect();
  },
  { signInUrl: "/sign-in", signUpUrl: "/sign-in" },
);

export const config = {
  matcher: [
    // Skip Next.js internals and static files
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|glb|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
