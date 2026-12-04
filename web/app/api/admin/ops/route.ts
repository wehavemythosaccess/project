import { requireAdmin } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { getOps, rescue, saveSettings } from "@/lib/sourcer/server";

// Admin: the rules of the System page, rescues and the integrations the workers report.
//   GET                                                        the module's ops document
//   POST { settings: {marginPct, onTimeTarget, minLines, autoRescueDays} }
//   POST { rescue: ["<orderId>:<lineIndex>", ...] } | { unrescue: "<orderId>:<lineIndex>" }

export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  try {
    return Response.json(await getOps());
  } catch (error) {
    return backendFailure(error);
  }
}

export async function POST(request: Request) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const body = await request.json().catch(() => null);
  try {
    if (body?.settings) {
      const s = body.settings;
      await saveSettings({ marginPct: Number(s.marginPct), onTimeTarget: Number(s.onTimeTarget), minLines: Number(s.minLines), autoRescueDays: Number(s.autoRescueDays) });
    } else if (Array.isArray(body?.rescue)) {
      await rescue({ keys: body.rescue.map(String).slice(0, 200) });
    } else if (typeof body?.unrescue === "string") {
      await rescue({ unrescue: body.unrescue });
    } else {
      return Response.json({ error: "Send settings, rescue or unrescue." }, { status: 400 });
    }
    return Response.json(await getOps());
  } catch (error) {
    return backendFailure(error);
  }
}
