// GET /api/push-key → the public key browsers need to subscribe.
import { adminClient, json } from "../lib/shared";
import { vapidKeys } from "../lib/push";

export default async () => {
  const admin = adminClient();
  if (!admin) return json(500, { error: "Server is missing its Supabase settings." });
  try { return json(200, { publicKey: (await vapidKeys(admin)).publicKey }); }
  catch (e) { return json(500, { error: (e as Error).message }); }
};
