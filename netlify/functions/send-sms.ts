// POST /api/send-sms  { partyId, kind: "ready" | "added" }                    → waitlist text
// POST /api/send-sms  { reservationId, kind: "res_confirm" | "res_reminder" } → reservation text
// GET  /api/send-sms                                                         → { enabled } (are Twilio keys set?)
import { adminClient, caller, lastAuthError, json, roleIn, UUID } from "../lib/shared";
import { feedbackLink, fillTemplate, resDateTime, statusLink } from "../../src/lib/template";

const DAILY_LIMIT_PER_BUSINESS = 500;
const LIMIT_PER_GUEST = 4; // matches "up to 4 texts per visit" in the consent script

function twilioReady() {
  const e = process.env;
  return Boolean(e.TWILIO_ACCOUNT_SID && e.TWILIO_AUTH_TOKEN && (e.TWILIO_MESSAGING_SERVICE_SID || e.TWILIO_FROM_NUMBER));
}

function friendlyTwilio(code: number | undefined, message: string | undefined): string {
  switch (code) {
    case 21610: return "This guest replied STOP, so they can't be texted.";
    case 21211: case 21614: return "That number can't receive texts. Double-check it.";
    case 21408: return "Texting to that country isn't turned on.";
    case 20003: return "Twilio login failed. Check the Twilio keys in Netlify.";
    default: return message ? `Text failed: ${message}` : "Text failed. Please try again.";
  }
}

interface Biz { name: string; sms_ready: string; sms_added: string; sms_review?: string; sms_res_confirm?: string; sms_res_reminder?: string; timezone?: string }

export default async (req: Request) => {
  if (req.method === "GET") return json(200, { enabled: twilioReady() });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  if (!twilioReady()) return json(503, { error: "Texting isn't set up yet.", code: "not_configured" });

  const admin = adminClient();
  if (!admin) return json(500, { error: "Server is missing its Supabase settings." });
  const user = await caller(req, admin);
  if (!user) return json(401, { error: "Please sign in again.", detail: lastAuthError || "no login token was sent" });

  let input: { partyId?: string; reservationId?: string; kind?: string };
  try { input = await req.json(); } catch { return json(400, { error: "Bad request" }); }
  const { partyId, reservationId, kind } = input;
  const origin = process.env.URL || new URL(req.url).origin;

  // ---- work out who gets what ----
  let businessId: string, phone: string | null, body: string, guestCol: "party_id" | "reservation_id", guestId: string;
  let after: () => PromiseLike<unknown>;

  if (partyId && UUID.test(partyId) && (kind === "ready" || kind === "added")) {
    const { data: party } = await admin.from("parties").select("*, businesses(*)").eq("id", partyId).maybeSingle();
    if (!party) return json(404, { error: "That party is no longer on the list." });
    const biz = party.businesses as Biz;
    businessId = party.business_id; phone = party.phone; guestCol = "party_id"; guestId = party.id;
    body = fillTemplate(kind === "ready" ? biz.sms_ready : biz.sms_added, {
      name: party.name, business: biz.name, wait: party.quote_min, link: statusLink(origin, party.public_token),
    });
    after = () => kind === "ready"
      ? admin.from("parties").update({ status: "notified", notified_at: new Date().toISOString() }).eq("id", party.id).in("status", ["waiting", "notified"])
      : Promise.resolve();
  } else if (partyId && UUID.test(partyId) && kind === "review") {
    // The host screen makes the feedback link first (request_feedback) so the preview shows it.
    const { data: fb } = await admin.from("feedback").select("public_token, parties(*, businesses(*))").eq("party_id", partyId).maybeSingle();
    const party = fb?.parties as unknown as ({ id: string; business_id: string; name: string; phone: string | null; status: string; businesses: Biz }) | null;
    if (!fb || !party) return json(404, { error: "Close this and tap Ask for review again." });
    if (party.status !== "seated") return json(400, { error: "Only seated guests can be asked for a review." });
    const biz = party.businesses;
    if (!biz.sms_review) return json(400, { error: "Review texts aren't set up. Run the database update first." });
    businessId = party.business_id; phone = party.phone; guestCol = "party_id"; guestId = party.id;
    body = fillTemplate(biz.sms_review, { name: party.name, business: biz.name, link: feedbackLink(origin, fb.public_token as string) });
    after = () => admin.from("parties").update({ review_asked_at: new Date().toISOString() }).eq("id", party.id);
  } else if (reservationId && UUID.test(reservationId) && (kind === "res_confirm" || kind === "res_reminder")) {
    const { data: r } = await admin.from("reservations").select("*, businesses(*)").eq("id", reservationId).maybeSingle();
    if (!r) return json(404, { error: "That reservation no longer exists." });
    const biz = r.businesses as Biz;
    const tpl = kind === "res_confirm" ? biz.sms_res_confirm : biz.sms_res_reminder;
    if (!tpl) return json(400, { error: "Reservation texts aren't set up. Run the database update first." });
    const { date, time } = resDateTime(r.starts_at, biz.timezone || "America/Los_Angeles");
    businessId = r.business_id; phone = r.phone; guestCol = "reservation_id"; guestId = r.id;
    body = fillTemplate(tpl, { name: r.name, business: biz.name, size: r.size, date, time });
    after = () => admin.from("reservations")
      .update(kind === "res_confirm" ? { confirmed_at: new Date().toISOString() } : { reminded_at: new Date().toISOString() })
      .eq("id", r.id);
  } else {
    return json(400, { error: "Bad request" });
  }

  if (!(await roleIn(admin, businessId, user.id))) return json(403, { error: "You don't have access to this business." });
  if (!phone) return json(400, { error: "This guest has no phone number." });

  const since = new Date(Date.now() - 86400000).toISOString();
  const [{ count: dayCount }, { count: guestCount }] = await Promise.all([
    admin.from("messages").select("id", { count: "exact", head: true }).eq("business_id", businessId).gte("created_at", since),
    admin.from("messages").select("id", { count: "exact", head: true }).eq(guestCol, guestId).eq("status", "sent"),
  ]);
  if ((dayCount ?? 0) >= DAILY_LIMIT_PER_BUSINESS) return json(429, { error: "Daily text limit reached." });
  if ((guestCount ?? 0) >= LIMIT_PER_GUEST) return json(429, { error: "This guest has already gotten 4 texts this visit, the most they agreed to." });

  const { data: priv } = await admin.from("business_private").select("sms_from").eq("business_id", businessId).maybeSingle();
  const e = process.env;
  const params = new URLSearchParams({ To: phone, Body: body });
  if (priv?.sms_from) params.set("From", priv.sms_from);
  else if (e.TWILIO_MESSAGING_SERVICE_SID) params.set("MessagingServiceSid", e.TWILIO_MESSAGING_SERVICE_SID);
  else params.set("From", e.TWILIO_FROM_NUMBER!);

  let ok = false, sid: string | undefined, errMsg: string | undefined;
  try {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${e.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(`${e.TWILIO_ACCOUNT_SID}:${e.TWILIO_AUTH_TOKEN}`).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });
    const tw = (await r.json().catch(() => ({}))) as { sid?: string; code?: number; message?: string };
    ok = r.ok; sid = tw.sid;
    if (!ok) errMsg = friendlyTwilio(tw.code, tw.message);
  } catch {
    errMsg = "Couldn't reach Twilio. Please try again.";
  }

  await admin.from("messages").insert({
    business_id: businessId, [guestCol]: guestId, to_phone: phone, body, kind,
    status: ok ? "sent" : "failed", provider_id: sid ?? null, error: errMsg ?? null, sent_by: user.id,
  });
  if (!ok) return json(502, { error: errMsg });
  await after();
  return json(200, { ok: true });
};
