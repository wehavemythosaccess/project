import "server-only";
import { db, ensureSchema } from "./db";

// Applications from the public /careers page (table `applications`, lib/db.ts). Nothing reads
// them in the app yet; look at them in the database.

/** Vercel functions take request bodies up to 4.5 MB, so the CV stays below that. */
export const MAX_CV_BYTES = 4 * 1024 * 1024;
export const MAX_BUILT_CHARS = 10_000;
export const CV_EXTENSIONS = [".pdf", ".doc", ".docx"];

export interface NewApplication {
  built: string;
  cv: Uint8Array;
  cvName: string;
  cvType: string;
  ip: string;
  userAgent: string;
}

export async function saveApplication(app: NewApplication): Promise<string> {
  await ensureSchema();
  const sql = db();
  const [row] = await sql.query(
    `insert into applications (built, cv, cv_name, cv_type, ip, user_agent)
     values ($1, $2, $3, $4, $5, $6) returning id::text as id`,
    [app.built, Buffer.from(app.cv), app.cvName, app.cvType, app.ip, app.userAgent],
  );
  return String(row.id);
}
