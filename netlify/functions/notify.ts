// POST /api/notify { kind, token } — called by guest pages right after a guest acts.
// No login: the private token proves the event, we check it really happened just now,
// and push_log makes sure each event alerts staff only once.
import { adminClient, json, UUID } from "../lib/shared";
import { sendPush, type PushKind, type PushMessage } from "../lib/push";

type Kind = "join" | "book" | "cancel_party" | "cancel_res" | "feedback";
const RECENT = 10 * 60 * 1000;
const recent = (iso?: string | null) => !!iso && Date.now() - new Date(iso).getTime() < RECENT;

function when(iso: string, tz: string) {
  return new Date(iso).toLocaleString("en-US", { timeZone: tz || "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  const admin = adminClient();
  if (!admin) return json(200, { ok: false });
  let kind = "" as Kind, token = "";
  try { ({ kind, token } = (await req.json()) as { kind: Kind; token: string }); } catch { return json(400, { error: "Bad request" }); }
  if (!UUID.test(token || "")) return json(400, { error: "Bad request" });

  let businessId = "", pushKind: PushKind, msg: PushMessage, key = "";
  if (kind === "join" || kind === "cancel_party") {
    const { data: p } = await admin.from("parties").select("id, business_id, name, size, source, status, added_at").eq("public_token", token).maybeSingle();
    if (!p) return json(200, { ok: false });
    if (kind === "join") {
      if (p.source !== "guest" || !recent(p.added_at) || !["waiting", "notified"].includes(p.status)) return json(200, { ok: false });
      pushKind = "join"; msg = { title: `New check-in: ${p.name}, ${p.size}`, body: "Joined the waitlist from their phone.", url: "/", tag: `party-${p.id}` };
    } else {
      if (p.status !== "cancelled") return json(200, { ok: false });
      pushKind = "cancel"; msg = { title: `${p.name} left the waitlist`, body: `Party of ${p.size} canceled from their phone.`, url: "/", tag: `party-${p.id}` };
    }
    businessId = p.business_id; key = `${kind}:${p.id}`;
  } else if (kind === "book" || kind === "cancel_res") {
    const { data: r } = await admin.from("reservations")
      .select("id, business_id, name, size, starts_at, status, source, created_at, event_id, businesses(timezone)").eq("public_token", token).maybeSingle();
    if (!r) return json(200, { ok: false });
    const tz = (r.businesses as unknown as { timezone?: string } | null)?.timezone || "America/Los_Angeles";
    let ev = "";
    if (r.event_id) { const { data: e } = await admin.from("booking_events").select("title").eq("id", r.event_id).maybeSingle(); ev = e?.title ? ` · ${e.title}` : ""; }
    if (kind === "book") {
      if (r.source !== "online" || !recent(r.created_at)) return json(200, { ok: false });
      pushKind = "book"; msg = { title: `New reservation: ${r.name}, ${r.size}`, body: `${when(r.starts_at, tz)}${ev}`, url: "/", tag: `res-${r.id}` };
    } else {
      if (r.status !== "cancelled") return json(200, { ok: false });
      pushKind = "cancel"; msg = { title: `Reservation canceled: ${r.name}, ${r.size}`, body: `Was ${when(r.starts_at, tz)}${ev}`, url: "/", tag: `res-${r.id}` };
    }
    businessId = r.business_id; key = `${kind}:${r.id}`;
  } else if (kind === "feedback") {
    const { data: f } = await admin.from("feedback").select("id, business_id, guest_name, party_size, rating, comment, submitted_at").eq("public_token", token).maybeSingle();
    if (!f || !f.rating || !recent(f.submitted_at)) return json(200, { ok: false });
    const stars = "★".repeat(f.rating) + "☆".repeat(5 - f.rating);
    pushKind = "feedback";
    msg = { title: `New feedback ${stars}`, body: f.comment ? `"${String(f.comment).slice(0, 140)}" (${f.guest_name || "Guest"})` : `From ${f.guest_name || "a guest"}${f.party_size ? `, party of ${f.party_size}` : ""}`, url: "/settings", tag: `fb-${f.id}` };
    businessId = f.business_id; key = `feedback:${f.id}`;
  } else return json(400, { error: "Bad request" });

  // Once per event.
  const { error: dup } = await admin.from("push_log").insert({ key });
  if (dup) return json(200, { ok: true, already: true });
  try { return json(200, { ok: true, ...(await sendPush(admin, msg, { businessId, kind: pushKind })) }); }
  catch (e) { console.error(e); return json(200, { ok: false }); }
};
