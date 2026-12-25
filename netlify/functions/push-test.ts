// POST /api/push-test { businessId } → sends a test to the signed-in staff member's devices.
import { adminClient, caller, json, lastAuthError, roleIn, UUID } from "../lib/shared";
import { sendPush } from "../lib/push";

export default async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  const admin = adminClient();
  if (!admin) return json(500, { error: "Server is missing its Supabase settings." });
  const user = await caller(req, admin);
  if (!user) return json(401, { error: "Please sign in again.", detail: lastAuthError });
  let businessId = "";
  try { businessId = ((await req.json()) as { businessId?: string }).businessId || ""; } catch { /* empty */ }
  if (!UUID.test(businessId) || !(await roleIn(admin, businessId, user.id))) return json(403, { error: "Not allowed." });
  try {
    const r = await sendPush(admin, { title: "Notifications are on", body: "This device will get Mesa alerts.", url: "/", tag: "test" },
      { businessId, userId: user.id });
    if (!r.devices) return json(404, { error: "This device isn't set up yet. Turn notifications on first." });
    return json(200, r);
  } catch (e) { return json(500, { error: (e as Error).message }); }
};
