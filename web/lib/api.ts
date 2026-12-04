import "server-only";
import { BackendError } from "./sourcer/server";

/** The JSON error response for a failed backend call. */
export function backendFailure(error: unknown): Response {
  if (error instanceof BackendError) return Response.json({ error: error.message }, { status: error.status });
  console.error(error);
  return Response.json({ error: "Something went wrong on our side." }, { status: 500 });
}
