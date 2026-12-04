// Stand-in for @clerk/nextjs/server in the demo deployment (see ./client.tsx). Nobody is signed in on
// the server: the demo answers the API calls in the browser and its workspace layout asks no one.
type Handler = (auth: { protect: () => Promise<void> }, request: Request) => unknown;

export const auth = async () => ({ userId: null as string | null, getToken: async () => null });
export const currentUser = async () => null;
export const clerkClient = async () => ({
  users: { getUserList: async () => ({ data: [] }), deleteUser: async () => undefined },
});
export const createRouteMatcher = () => () => false;
export const clerkMiddleware = (handler?: Handler) => async (request: Request) => {
  await handler?.({ protect: async () => {} }, request);
};
