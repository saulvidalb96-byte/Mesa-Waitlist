// Web push to staff devices. Signing (VAPID) keys are made once and kept in app_secrets,
// so there is nothing to configure in Netlify.
import type { SupabaseClient } from "@supabase/supabase-js";
import webpush from "web-push";

export type PushKind = "join" | "book" | "cancel" | "feedback";
export interface PushMessage { title: string; body: string; url: string; tag?: string }

let cached: { publicKey: string; privateKey: string } | null = null;

export async function vapidKeys(admin: SupabaseClient) {
  if (cached) return cached;
  const { data } = await admin.from("app_secrets").select("name, value").in("name", ["vapid_public", "vapid_private"]);
  const got = Object.fromEntries((data || []).map(r => [r.name, r.value]));
  if (got.vapid_public && got.vapid_private) return (cached = { publicKey: got.vapid_public, privateKey: got.vapid_private });
  const k = webpush.generateVAPIDKeys();
  // ignoreDuplicates: if two requests race, the first saved pair wins; re-read it.
  await admin.from("app_secrets").upsert([{ name: "vapid_public", value: k.publicKey }, { name: "vapid_private", value: k.privateKey }],
    { onConflict: "name", ignoreDuplicates: true });
  const { data: again } = await admin.from("app_secrets").select("name, value").in("name", ["vapid_public", "vapid_private"]);
  const g2 = Object.fromEntries((again || []).map(r => [r.name, r.value]));
  if (!g2.vapid_public || !g2.vapid_private) throw new Error("Run update-011-push.sql in Supabase first.");
  return (cached = { publicKey: g2.vapid_public, privateKey: g2.vapid_private });
}

interface Sub { id: string; endpoint: string; p256dh: string; auth: string }

/** Send to devices of a business that want this kind (or the given rows). Removes dead devices. */
export async function sendPush(admin: SupabaseClient, msg: PushMessage, opts: { businessId: string; kind?: PushKind; userId?: string }) {
  const keys = await vapidKeys(admin);
  webpush.setVapidDetails("mailto:support@mesa-waitlist.app", keys.publicKey, keys.privateKey);
  let q = admin.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("business_id", opts.businessId);
  if (opts.kind) q = q.contains("kinds", [opts.kind]);
  if (opts.userId) q = q.eq("user_id", opts.userId);
  const { data } = await q;
  const subs = (data || []) as Sub[];
  let sent = 0;
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(msg), { TTL: 60 * 30, urgency: "high" });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from("push_subscriptions").delete().eq("id", s.id);
      else console.error("push failed", code, (e as Error).message);
    }
  }));
  return { devices: subs.length, sent };
}
