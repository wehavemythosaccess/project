import { NextResponse } from "next/server";
import { dbConfigured, withinLimit } from "@/lib/db";
import { CV_EXTENSIONS, MAX_BUILT_CHARS, MAX_CV_BYTES, saveApplication } from "@/lib/careers";

// POST /api/careers (multipart: `built` text, `cv` file) stores one application. Public, so it is
// limited per IP address.

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  if (!dbConfigured()) return fail("Applications are not open right now.", 503);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail("Send the form as multipart/form-data.");
  }

  const built = String(form.get("built") ?? "").trim();
  const cv = form.get("cv");
  if (!built) return fail("Tell us the most impressive thing you have built.");
  if (built.length > MAX_BUILT_CHARS) return fail(`Keep it under ${MAX_BUILT_CHARS.toLocaleString("en")} characters.`);
  if (!(cv instanceof File) || cv.size === 0) return fail("Attach your CV.");
  if (cv.size > MAX_CV_BYTES) return fail("Your CV is larger than 4 MB.");
  const name = cv.name.toLowerCase();
  if (!CV_EXTENSIONS.some((ext) => name.endsWith(ext))) return fail("Attach your CV as a PDF or Word file.");

  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  if (!(await withinLimit(`ip:${ip || "unknown"}`, "careers", 5, 60 * 60 * 1000))) {
    return fail("Too many applications from here. Try again in an hour.", 429);
  }

  const id = await saveApplication({
    built,
    cv: new Uint8Array(await cv.arrayBuffer()),
    cvName: cv.name.slice(0, 200),
    cvType: cv.type.slice(0, 100),
    ip,
    userAgent: (request.headers.get("user-agent") ?? "").slice(0, 300),
  });
  return NextResponse.json({ id });
}
