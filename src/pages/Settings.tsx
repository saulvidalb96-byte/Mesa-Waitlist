import { FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import QRCode from "qrcode";
import { applyBrand, APP_NAME, useBiz } from "../App";
import { friendlyError, supabase } from "../lib/supabase";
import { addStaff } from "../lib/api";
import type { BookingEvent, Business, Feedback, Member, Role } from "../lib/types";
import { fillTemplate } from "../lib/template";
import { DEFAULT_REVIEW_SMS } from "../components/party";
import { Chips, Sheet, useToast } from "../components/ui";
import { BrandHero } from "../components/BrandHero";
import { uploadBrandImage } from "../lib/branding";
import { ALL_KINDS, type AlertKind, currentSubscription, disablePush, enablePush, isIOS, pushSupport, saveKinds, savedKinds } from "../lib/push";
import { sendPushTest } from "../lib/api";

export default function Settings() {
  const { business, role, memberships, switchTo, reload, session } = useBiz();
  const toast = useToast();
  const isManager = role === "owner" || role === "manager";

  /* ---------- business + messages ---------- */
  const [name, setName] = useState(business.name);
  const [color, setColor] = useState(business.brand_color);
  const [ready, setReady] = useState(business.sms_ready);
  const [added, setAdded] = useState(business.sms_added);
  const hasRes = business.sms_res_confirm !== undefined;
  const [resConfirm, setResConfirm] = useState(business.sms_res_confirm || "");
  const [resReminder, setResReminder] = useState(business.sms_res_reminder || "");
  const [resLen, setResLen] = useState(business.res_duration_min || 90);
  const [seats, setSeats] = useState(business.seat_options.join(", "));
  const [quotes, setQuotes] = useState(business.quote_options.join(", "));
  const [saving, setSaving] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const quoteList = quotes.split(",").map(s => parseInt(s.trim())).filter(n => n >= 0 && n <= 600);
    const seatList = seats.split(",").map(s => s.trim()).filter(Boolean).slice(0, 12);
    setSaving(true);
    const { error } = await supabase.from("businesses").update({
      name: name.trim(), brand_color: color, sms_ready: ready.trim(), sms_added: added.trim(),
      seat_options: seatList, quote_options: quoteList.length ? quoteList : [5, 10, 15, 20, 30, 45, 60],
      ...(hasRes ? { sms_res_confirm: resConfirm.trim(), sms_res_reminder: resReminder.trim(), res_duration_min: resLen } : {}),
    }).eq("id", business.id);
    setSaving(false);
    if (error) return toast(friendlyError(error));
    applyBrand(color);
    await reload();
    toast("Settings saved");
  }

  /* ---------- self check-in ---------- */
  const joinUrl = `${location.origin}/join/${business.slug}`;
  const [qr, setQr] = useState("");
  useEffect(() => { QRCode.toDataURL(joinUrl, { width: 600, margin: 1, color: { dark: "#2B1A12" } }).then(setQr); }, [joinUrl]);
  async function toggleCheckin(on: boolean) {
    const { error } = await supabase.from("businesses").update({ self_checkin: on }).eq("id", business.id);
    if (error) return toast(friendlyError(error));
    await reload();
    toast(on ? "Guests can now join from the QR code" : "QR check-in turned off");
  }

  return (
    <div className="page">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <Link to="/" className="btn ghost">Back to host stand</Link>
        <span className="small">{APP_NAME}</span>
      </div>

      {memberships.length > 1 && (
        <div className="card">
          <h3>Business</h3>
          <Chips options={memberships.map(m => m.businesses.name)} value={business.name}
            onChange={n => { const m = memberships.find(x => x.businesses.name === n); if (m) switchTo(m.business_id); }} />
        </div>
      )}

      {isManager ? (
        <form className="card" onSubmit={save}>
          <h3>Your business</h3>
          <label className="f" htmlFor="bn">Name</label>
          <input id="bn" className="in" value={name} maxLength={80} onChange={e => setName(e.target.value)} />
          <label className="f" htmlFor="bc">Brand color</label>
          <div className="row">
            <input id="bc" type="color" value={color} onChange={e => setColor(e.target.value)} style={{ width: 56, height: 46, border: "none", background: "none" }} />
            <input className="in" value={color} onChange={e => /^#[0-9a-fA-F]{0,6}$/.test(e.target.value) && setColor(e.target.value)} />
          </div>

          <label className="f" htmlFor="sr">"Table ready" text</label>
          <textarea id="sr" className="in" maxLength={320} value={ready} onChange={e => setReady(e.target.value)} />
          <label className="f" htmlFor="sa">"You're on the list" text</label>
          <textarea id="sa" className="in" maxLength={320} value={added} onChange={e => setAdded(e.target.value)} />
          <p className="small">Fill-ins: <b>{"{name}"}</b> guest's first name · <b>{"{business}"}</b> · <b>{"{wait}"}</b> quoted minutes · <b>{"{link}"}</b> their live spot-in-line page.</p>

          {hasRes && <>
            <label className="f" htmlFor="rc">Reservation confirmation text</label>
            <textarea id="rc" className="in" maxLength={320} value={resConfirm} onChange={e => setResConfirm(e.target.value)} />
            <label className="f" htmlFor="rr">Reservation reminder text</label>
            <textarea id="rr" className="in" maxLength={320} value={resReminder} onChange={e => setResReminder(e.target.value)} />
            <p className="small">Reservation fill-ins: <b>{"{name}"}</b>, <b>{"{business}"}</b>, <b>{"{size}"}</b>, <b>{"{date}"}</b>, <b>{"{time}"}</b>.</p>
            <label className="f">Usual reservation length</label>
            <Chips options={[60, 90, 120, 150]} value={resLen} onChange={setResLen} label={v => (v % 60 ? `${Math.floor(v / 60)}h ${v % 60}m` : `${v / 60}h`)} />
          </>}

          <label className="f" htmlFor="so">Seating options</label>
          <input id="so" className="in" value={seats} onChange={e => setSeats(e.target.value)} />
          <label className="f" htmlFor="qo">Quote buttons (minutes)</label>
          <input id="qo" className="in" inputMode="numeric" value={quotes} onChange={e => setQuotes(e.target.value)} />
          <p className="small">Separate with commas.</p>
          <button className="btn primary block" style={{ marginTop: 14 }} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </form>
      ) : (
        <div className="card"><h3>{business.name}</h3><p className="small">You're signed in as host. A manager can change settings.</p></div>
      )}

      {isManager && (
        <div className="card">
          <h3>Floor plan</h3>
          <p className="small">Lay out your tables so hosts can seat parties on the map and see which tables are open.</p>
          <Link to="/settings/floor" className="btn ghost block" style={{ marginTop: 10 }}>Edit floor plan</Link>
        </div>
      )}

      {isManager && (
        <div className="card">
          <h3>QR code check-in</h3>
          <p className="small">Print this by the door. Guests scan it, add themselves, and get a page showing their spot in line.</p>
          <label className="switch" style={{ marginTop: 10 }}>
            <span><b>Let guests add themselves</b></span>
            <input type="checkbox" checked={business.self_checkin} onChange={e => toggleCheckin(e.target.checked)} />
          </label>
          {qr && <img className="qr" src={qr} alt="QR code for guest check-in" />}
          <p className="small center" style={{ wordBreak: "break-all" }}>{joinUrl}</p>
          {qr && <a className="btn ghost block" href={qr} download={`${business.slug}-waitlist-qr.png`}>Download QR code</a>}
        </div>
      )}

      <NotificationSettings business={business} />

      {isManager && <BrandingSettings business={business} onSaved={reload} />}

      {isManager && <BookingSettings business={business} onSaved={reload} />}

      {isManager && <EventSettings business={business} />}

      {isManager && <ReviewSettings business={business} onSaved={reload} />}

      {role === "owner" && <Staff businessId={business.id} me={session.user.id} />}

      <Account email={session.user.email || ""} />
    </div>
  );
}

/* ---------- branding ---------- */
function BrandingSettings({ business, onSaved }: { business: Business; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState<"" | "cover" | "logo">("");
  if (business.cover_url === undefined) return (
    <div className="card"><h3>Branding</h3>
      <p className="small">Run <b>update-005-branding.sql</b> in Supabase's SQL Editor, then refresh this page to add your restaurant's photo and logo.</p></div>
  );

  async function setImage(kind: "cover" | "logo", file: File | null) {
    setBusy(kind);
    try {
      const url = file ? await uploadBrandImage(business.id, file, kind) : null;
      const { error } = await supabase.from("businesses").update(kind === "cover" ? { cover_url: url } : { logo_url: url }).eq("id", business.id);
      if (error) throw error;
      await onSaved();
      toast(file ? (kind === "cover" ? "Photo updated" : "Logo updated") : (kind === "cover" ? "Photo removed" : "Logo removed"));
    } catch (e) { toast(friendlyError(e)); }
    finally { setBusy(""); }
  }
  const picker = (kind: "cover" | "logo", label: string) => (
    <label className={`btn ${kind === "cover" ? "primary" : "ghost"} block`} style={{ marginTop: 8, cursor: "pointer" }}>
      {busy === kind ? "Uploading…" : label}
      <input type="file" accept="image/*" hidden disabled={!!busy}
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setImage(kind, f); }} />
    </label>
  );

  return (
    <div className="card">
      <h3>Branding</h3>
      <p className="small">Your photo and logo appear at the top of your booking page, check-in page and guests' spot-in-line page.</p>
      <div className="brand-preview">
        <BrandHero name={business.name} cover={business.cover_url} logo={business.logo_url}>
          <p style={{ margin: "6px 0 0", opacity: .85 }}>Reserve a table</p>
        </BrandHero>
      </div>
      {picker("cover", business.cover_url ? "Change restaurant photo" : "Upload restaurant photo")}
      {business.cover_url && <button className="btn ghost block" style={{ marginTop: 8 }} disabled={!!busy} onClick={() => setImage("cover", null)}>Remove photo</button>}
      <p className="small">A wide photo works best: your dining room, bar or front of the restaurant. Your name sits over the bottom of it.</p>
      {picker("logo", business.logo_url ? "Change logo" : "Upload logo (optional)")}
      {business.logo_url && <button className="btn ghost block" style={{ marginTop: 8 }} disabled={!!busy} onClick={() => setImage("logo", null)}>Remove logo</button>}
      <p className="small">A white or light logo on a clear (PNG) background shows best over the photo.</p>
    </div>
  );
}

/* ---------- online reservations ---------- */
const TIMES = Array.from({ length: 37 }, (_, i) => { const m = 5 * 60 + i * 30; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; });
const tl = (hm: string) => { const [h, m] = hm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function BookingSettings({ business, onSaved }: { business: Business; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const ready = business.booking_enabled !== undefined;
  const [on, setOn] = useState(!!business.booking_enabled);
  const [open, setOpen] = useState((business.booking_open || "07:00").slice(0, 5));
  const [last, setLast] = useState((business.booking_last || "14:30").slice(0, 5));
  const [slotMin, setSlotMin] = useState(business.booking_slot_min || 30);
  const [cap, setCap] = useState(business.booking_cap || 20);
  const [minP, setMinP] = useState(business.booking_min_party || 1);
  const [maxP, setMaxP] = useState(business.booking_max_party || 18);
  const [ahead, setAhead] = useState(business.booking_days_ahead || 30);
  const [closed, setClosed] = useState<number[]>(business.booking_closed_days || []);
  const [note, setNote] = useState(business.booking_note || "");
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState("");
  const link = `${location.origin}/reserve/${business.slug}`;
  useEffect(() => { QRCode.toDataURL(link, { width: 600, margin: 1, color: { dark: "#2B1A12" } }).then(setQr); }, [link]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (last < open) return toast("Last seating has to be after the first seating.");
    if (maxP < minP) return toast("Largest party has to be at least the smallest party.");
    setBusy(true);
    const { error } = await supabase.from("businesses").update({
      booking_enabled: on, booking_open: open, booking_last: last, booking_slot_min: slotMin, booking_cap: cap,
      booking_min_party: minP, booking_max_party: maxP, booking_days_ahead: ahead, booking_closed_days: closed,
      booking_note: note.trim() || null,
    }).eq("id", business.id);
    setBusy(false);
    if (error) return toast(friendlyError(error));
    await onSaved();
    toast(on ? "Online reservations saved and open" : "Online reservation settings saved");
  }
  async function copy() {
    try { await navigator.clipboard.writeText(link); toast("Link copied"); } catch { toast("Press and hold the link to copy it"); }
  }
  const num = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, parseInt(v) || lo));

  if (!ready) return (
    <div className="card"><h3>Online reservations</h3>
      <p className="small">Run <b>update-004-online-booking.sql</b> in Supabase's SQL Editor, then refresh this page to set up your booking link.</p></div>
  );

  return (
    <form className="card" onSubmit={save}>
      <h3>Online reservations</h3>
      <p className="small">Share a link or QR code so guests can book a table themselves. Their bookings show up in the Reservations tab right away.</p>
      <label className="switch" style={{ marginTop: 10 }}>
        <span><b style={{ fontWeight: 500 }}>Let guests book online</b></span>
        <input type="checkbox" checked={on} onChange={e => setOn(e.target.checked)} />
      </label>

      <div className="two">
        <div><label className="f" htmlFor="bo">First seating</label>
          <select id="bo" className="in" value={open} onChange={e => setOpen(e.target.value)}>{TIMES.map(t => <option key={t} value={t}>{tl(t)}</option>)}</select></div>
        <div><label className="f" htmlFor="bl">Last seating</label>
          <select id="bl" className="in" value={last} onChange={e => setLast(e.target.value)}>{TIMES.map(t => <option key={t} value={t}>{tl(t)}</option>)}</select></div>
      </div>
      <label className="f">Times every</label>
      <Chips options={[15, 30, 60]} value={slotMin} onChange={setSlotMin} label={v => `${v} min`} />
      <label className="f" htmlFor="bc">Most guests per time slot</label>
      <input id="bc" className="in" type="number" inputMode="numeric" min={1} max={500} value={cap} onChange={e => setCap(num(e.target.value, 1, 500))} style={{ maxWidth: 140 }} />
      <p className="small">Once this many guests are booked for a time, it stops showing online. Your staff can still add more.</p>
      <div className="two">
        <div><label className="f" htmlFor="bmin">Smallest party online</label>
          <input id="bmin" className="in" type="number" inputMode="numeric" min={1} max={99} value={minP} onChange={e => setMinP(num(e.target.value, 1, 99))} /></div>
        <div><label className="f" htmlFor="bmax">Largest party online</label>
          <input id="bmax" className="in" type="number" inputMode="numeric" min={1} max={99} value={maxP} onChange={e => setMaxP(num(e.target.value, 1, 99))} /></div>
      </div>
      <label className="f" htmlFor="ba">How far ahead guests can book (days)</label>
      <input id="ba" className="in" type="number" inputMode="numeric" min={1} max={365} value={ahead} onChange={e => setAhead(num(e.target.value, 1, 365))} style={{ maxWidth: 140 }} />
      <label className="f">Closed days</label>
      <div className="chips">
        {DAYS.map((d, i) => (
          <button key={d} type="button" className={`chip ${closed.includes(i) ? "on" : ""}`}
            onClick={() => setClosed(c => (c.includes(i) ? c.filter(x => x !== i) : [...c, i]))}>{d}</button>
        ))}
      </div>
      <label className="f" htmlFor="bn">Note for guests (optional)</label>
      <textarea id="bn" className="in" maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder="We hold tables for 15 minutes. For parties over 10, please call (360) 232-8593." />
      <button className="btn primary block" style={{ marginTop: 16 }} disabled={busy}>{busy ? "Saving…" : "Save online reservations"}</button>

      <label className="f" style={{ marginTop: 22 }}>Your booking link</label>
      <div className="link-box"><span style={{ flex: 1 }}>{link}</span><button type="button" className="btn ghost sm" onClick={copy}>Copy</button></div>
      <p className="small">Put it in your Instagram bio, Google Business profile and website.</p>
      {qr && <img className="qr" src={qr} alt="QR code for online reservations" />}
      {qr && <a className="btn ghost block" href={qr} download={`${business.slug}-reservations-qr.png`}>Download QR code</a>}
      <a className="btn ghost block" style={{ marginTop: 8 }} href={link} target="_blank" rel="noopener">Preview the booking page</a>
    </form>
  );
}

/* ---------- staff ---------- */
function Staff({ businessId, me }: { businessId: string; me: string }) {
  const toast = useToast();
  const [members, setMembers] = useState<Member[]>([]);
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [role, setRole] = useState<Role>("host");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = async () => {
    const { data } = await supabase.from("members").select("*").eq("business_id", businessId).order("created_at");
    setMembers((data || []) as Member[]);
  };
  useEffect(() => { load(); }, [businessId]);

  async function add(e: FormEvent) {
    e.preventDefault(); setErr("");
    if (pw.length < 8) return setErr("Password needs at least 8 characters.");
    setBusy(true);
    try {
      const r = await addStaff(businessId, email.trim().toLowerCase(), pw, role);
      toast(r.existing ? "Added — they can sign in with their existing password" : "Staff login created");
      setEmail(""); setPw("");
      load();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  async function removeMember(m: Member) {
    const { error } = await supabase.from("members").delete().eq("business_id", businessId).eq("user_id", m.user_id);
    if (error) return toast(friendlyError(error));
    load(); toast("Removed");
  }

  return (
    <div className="card">
      <h3>Staff</h3>
      <p className="small">Make one login for the host-stand iPad, or one per person. Hosts run the list; managers can also change settings.</p>
      <div style={{ marginTop: 8 }}>
        {members.map(m => (
          <div className="member" key={m.user_id}>
            <div><div style={{ fontWeight: 600 }}>{m.email || "Staff"}</div><div className="small">{m.role}{m.user_id === me ? " · you" : ""}</div></div>
            {m.user_id !== me && <button className="btn danger" style={{ padding: "8px 12px" }} onClick={() => removeMember(m)}>Remove</button>}
          </div>
        ))}
      </div>
      <form onSubmit={add}>
        <label className="f" htmlFor="se">Add staff email</label>
        <input id="se" className="in" type="email" required placeholder="hoststand@canelabrunch.com" value={email} onChange={e => setEmail(e.target.value)} />
        <label className="f" htmlFor="sp">Their password</label>
        <input id="sp" className="in" type="text" autoComplete="off" required minLength={8} value={pw} onChange={e => setPw(e.target.value)} />
        <p className="small">Ignored if they already have an account. Share it with them in person.</p>
        <label className="f">Role</label>
        <Chips options={["host", "manager"] as Role[]} value={role} onChange={setRole} />
        <div className="err">{err}</div>
        <button className="btn primary block" disabled={busy}>{busy ? "Adding…" : "Add staff"}</button>
      </form>
    </div>
  );
}

/* ---------- my account ---------- */
function Account({ email }: { email: string }) {
  const toast = useToast();
  const [pw, setPw] = useState("");
  async function change(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 8) return toast("Use at least 8 characters");
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) return toast(friendlyError(error));
    setPw(""); toast("Password updated");
  }
  return (
    <form className="card" id="password" onSubmit={change}>
      <h3>My account</h3>
      <p className="small">Signed in as {email}</p>
      <label className="f" htmlFor="np">New password</label>
      <input id="np" className="in" type="password" autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} />
      <button className="btn ghost block" style={{ marginTop: 10 }}>Change password</button>
      <button type="button" className="btn danger block" style={{ marginTop: 10 }} onClick={() => supabase.auth.signOut()}>Sign out</button>
    </form>
  );
}

/* ---------- reviews + guest feedback ---------- */
function ReviewSettings({ business, onSaved }: { business: Business; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const ready = business.sms_review !== undefined;
  const [url, setUrl] = useState(business.google_review_url || "");
  const [msg, setMsg] = useState(business.sms_review || DEFAULT_REVIEW_SMS);
  const [trigger, setTrigger] = useState<"prompt" | "auto" | "off">(business.review_trigger || "prompt");
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<Feedback[] | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!ready) return;
    supabase.from("feedback").select("*").eq("business_id", business.id).not("submitted_at", "is", null)
      .order("submitted_at", { ascending: false }).limit(100)
      .then(({ data }) => setItems((data as Feedback[]) || []));
  }, [ready, business.id]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const u = url.trim();
    if (u && !/^https:\/\/\S+$/i.test(u)) return toast("Paste the full Google link, starting with https://");
    if (!msg.includes("{link}")) return toast("Keep {link} in the message so guests can open the feedback page.");
    setBusy(true);
    const { error } = await supabase.from("businesses").update({ google_review_url: u || null, sms_review: msg.trim(), ...(business.review_trigger !== undefined ? { review_trigger: trigger } : {}) }).eq("id", business.id);
    setBusy(false);
    if (error) return toast(friendlyError(error));
    await onSaved();
    toast("Review settings saved");
  }

  if (!ready) return (
    <div className="card"><h3>Reviews &amp; feedback</h3>
      <p className="small">Run <b>update-006-reviews.sql</b> in Supabase's SQL Editor, then refresh this page.</p></div>
  );

  const rated = items || [];
  const avg = rated.length ? rated.reduce((a, f) => a + (f.rating || 0), 0) / rated.length : 0;
  const shown = showAll ? rated : rated.slice(0, 5);
  const preview = fillTemplate(msg, { name: "Maria", business: business.name, link: `${location.origin}/f/…` });

  return (
    <form className="card" onSubmit={save}>
      <h3>Reviews &amp; feedback</h3>
      <p className="small">After a party is seated, tap <b>Ask for review</b> on their card. They get a text with a link to rate their visit. Every guest also sees a button to post on Google.</p>
      <label className="f" htmlFor="gurl">Google review link</label>
      <input id="gurl" className="in" inputMode="url" placeholder="https://g.page/r/…/review" value={url} onChange={e => setUrl(e.target.value)} />
      {!business.google_review_url && <p className="err" style={{ marginTop: 6 }}>No Google link saved yet, so guests won't be sent to Google. Paste it here and tap Save.</p>}
      <p className="small">In your Google Business Profile, tap <b>Ask for reviews</b> (or <b>Get more reviews</b>) and copy the link.</p>
      {business.review_trigger !== undefined && <>
        <label className="f">When a table is marked bussed</label>
        <div className="chips">
          {([["prompt", "Show host the text"], ["auto", "Send automatically"], ["off", "Do nothing"]] as const).map(([v, l]) => (
            <button type="button" key={v} className={`chip ${trigger === v ? "on" : ""}`} onClick={() => setTrigger(v)}>{l}</button>
          ))}
        </div>
        <p className="small">{trigger === "prompt" ? "The review text pops up for the party that just left. The host taps Send, or closes it to skip."
          : trigger === "auto" ? "The review text goes out on its own to the party that just left, if they gave a phone number."
          : "Hosts can still tap Ask for review on a seated party's card."}</p>
      </>}
      <label className="f" htmlFor="rmsg">Review text</label>
      <textarea id="rmsg" className="in" maxLength={320} rows={3} value={msg} onChange={e => setMsg(e.target.value)} />
      <p className="small">Preview: {preview}</p>
      <button className="btn primary block" style={{ marginTop: 12 }} disabled={busy}>{busy ? "Saving…" : "Save"}</button>

      <label className="f" style={{ marginTop: 22 }}>Guest feedback</label>
      {items === null ? <p className="small">Loading…</p> : rated.length === 0 ? (
        <p className="small">No feedback yet. It shows up here as guests send it.</p>
      ) : <>
        <div className="fb-avg"><b>{avg.toFixed(1)}</b><span className="small">average from {rated.length} {rated.length === 1 ? "guest" : "guests"}
          {" · "}{rated.filter(f => f.google_clicked_at).length} opened Google</span></div>
        <div className="fb-list">
          {shown.map(f => (
            <div className="fb-item" key={f.id}>
              <div className="fb-top">
                <span className="st" aria-label={`${f.rating} of 5`}>{"★".repeat(f.rating || 0)}<span className="off">{"★".repeat(5 - (f.rating || 0))}</span></span>
                <span className="small">{f.guest_name || "Guest"}{f.party_size ? `, ${f.party_size}` : ""} · {new Date(f.submitted_at || f.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
              </div>
              {f.comment && <p>{f.comment}</p>}
            </div>
          ))}
        </div>
        {rated.length > 5 && <button type="button" className="linkish" style={{ marginTop: 10 }} onClick={() => setShowAll(v => !v)}>{showAll ? "Show less" : `Show all ${rated.length}`}</button>}
      </>}
    </form>
  );
}

/* ---------- special event nights (e.g. Canela Nights) ---------- */
const todayIn = (tz: string) => new Date().toLocaleDateString("en-CA", { timeZone: tz || "America/Los_Angeles" });
const evDay = (ymd: string, o: Intl.DateTimeFormatOptions) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { ...o, timeZone: "UTC" }); };

function EventSettings({ business }: { business: Business }) {
  const toast = useToast();
  const [list, setList] = useState<BookingEvent[] | null | "missing">(null);
  const [edit, setEdit] = useState<Partial<BookingEvent> | null>(null);
  const [booked, setBooked] = useState<Record<string, number>>({});
  const [showPast, setShowPast] = useState(false);
  const today = todayIn(business.timezone || "America/Los_Angeles");

  async function load() {
    const { data, error } = await supabase.from("booking_events").select("*").eq("business_id", business.id).order("event_date");
    if (error) return setList("missing");
    setList((data as BookingEvent[]) || []);
    const { data: rs } = await supabase.from("reservations").select("event_id, size")
      .eq("business_id", business.id).not("event_id", "is", null).in("status", ["booked", "arrived", "seated"]);
    const by: Record<string, number> = {};
    for (const r of (rs as { event_id: string; size: number }[]) || []) by[r.event_id] = (by[r.event_id] || 0) + r.size;
    setBooked(by);
  }
  useEffect(() => { load(); }, [business.id]);

  async function toggle(e: BookingEvent) {
    const { error } = await supabase.from("booking_events").update({ enabled: !e.enabled }).eq("id", e.id);
    if (error) return toast(friendlyError(error));
    toast(e.enabled ? `${e.title} closed for online booking` : `${e.title} is open for booking`);
    load();
  }
  async function copy(e: BookingEvent) {
    const link = `${location.origin}/reserve/${business.slug}?event=${e.id}`;
    try { await navigator.clipboard.writeText(link); toast("Event link copied"); } catch { toast(link); }
  }

  if (list === "missing") return (
    <div className="card"><h3>Special events</h3>
      <p className="small">Run <b>update-009-events.sql</b> in Supabase's SQL Editor, then refresh this page.</p></div>
  );
  const upcoming = (list || []).filter(e => e.event_date >= today);
  const past = (list || []).filter(e => e.event_date < today).reverse();

  return (
    <div className="card">
      <h3>Special events</h3>
      <p className="small">Open specific nights for booking, like Canela Nights. Guests see them at the top of your booking page with their own times, even when regular online booking is off.</p>
      {list === null ? <p className="small">Loading…</p> : upcoming.length === 0 ? (
        <p className="small" style={{ marginTop: 10 }}>No upcoming events.</p>
      ) : (
        <div className="ev-admin">
          {upcoming.map(e => (
            <div className="ev-row" key={e.id}>
              <div className="ev-date" style={e.image_url ? { backgroundImage: `linear-gradient(rgba(30,16,10,.55),rgba(30,16,10,.55)),url("${encodeURI(e.image_url)}")`, backgroundSize: "cover", backgroundPosition: "center" } : undefined}><b>{evDay(e.event_date, { day: "numeric" })}</b>{evDay(e.event_date, { month: "short" })}</div>
              <div className="ev-body">
                <b>{e.title}</b>
                <span className="small">{evDay(e.event_date, { weekday: "short" })} · {tl(e.open_time.slice(0, 5))} to {tl(e.last_time.slice(0, 5))} · {booked[e.id] || 0} guests booked</span>
                <div className="ev-actions">
                  <button type="button" className={`chip ${e.enabled ? "on" : ""}`} onClick={() => toggle(e)}>{e.enabled ? "Open for booking" : "Closed"}</button>
                  <button type="button" className="linkish" onClick={() => copy(e)}>Copy link</button>
                  <button type="button" className="linkish" onClick={() => setEdit(e)}>Edit</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <button type="button" className="btn primary block" style={{ marginTop: 14 }}
        onClick={() => setEdit({ title: business.name.split(/\s|&/)[0] + " Nights", open_time: "18:00", last_time: "21:00", slot_min: 30, cap: 20, min_party: 1, max_party: 10, enabled: true })}>
        Add an event night
      </button>
      {past.length > 0 && <button type="button" className="linkish" style={{ marginTop: 10 }} onClick={() => setShowPast(v => !v)}>{showPast ? "Hide past events" : `Past events (${past.length})`}</button>}
      {showPast && past.map(e => <p className="small" key={e.id}>{evDay(e.event_date, { month: "short", day: "numeric", year: "numeric" })}: {e.title}, {booked[e.id] || 0} guests</p>)}
      {edit && <EventSheet business={business} ev={edit} today={today} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function EventSheet({ business, ev, today, onClose, onSaved }: {
  business: Business; ev: Partial<BookingEvent>; today: string; onClose: () => void; onSaved: () => void;
}) {
  const toast = useToast();
  const [date, setDate] = useState(ev.event_date || "");
  const [title, setTitle] = useState(ev.title || "");
  const [open, setOpen] = useState((ev.open_time || "18:00").slice(0, 5));
  const [last, setLast] = useState((ev.last_time || "21:00").slice(0, 5));
  const [slotMin, setSlotMin] = useState(ev.slot_min || 30);
  const [cap, setCap] = useState(ev.cap || 20);
  const [maxP, setMaxP] = useState(ev.max_party || 10);
  const [note, setNote] = useState(ev.note || "");
  const [on, setOn] = useState(ev.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [image, setImage] = useState<string | null>(ev.image_url || null);
  const [uploading, setUploading] = useState(false);
  const photosOn = ev.id ? ev.image_url !== undefined : true;   // column exists once update-010 is run
  async function pickPhoto(f?: File) {
    if (!f) return;
    setUploading(true);
    try { setImage(await uploadBrandImage(business.id, f, "event")); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn't upload that photo."); }
    setUploading(false);
  }
  const num = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, parseInt(v) || lo));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!date) return toast("Pick the date of the event.");
    if (!ev.id && date < today) return toast("Pick a date that hasn't passed.");
    if (!title.trim()) return toast("Give the event a name.");
    if (last < open) return toast("Last seating has to be after the first seating.");
    setBusy(true);
    const row = { business_id: business.id, event_date: date, title: title.trim(), open_time: open, last_time: last,
      slot_min: slotMin, cap, min_party: 1, max_party: maxP, note: note.trim() || null, enabled: on,
      ...(image || ev.image_url ? { image_url: image } : {}) };
    const { error } = ev.id
      ? await supabase.from("booking_events").update(row).eq("id", ev.id)
      : await supabase.from("booking_events").insert(row);
    setBusy(false);
    if (error) return toast(/duplicate|unique/i.test(error.message) ? "There's already an event that day. Edit that one instead."
      : /image_url/i.test(error.message) ? "Run update-010-event-photos.sql in Supabase to add event photos." : friendlyError(error));
    toast(ev.id ? "Event saved" : on ? `${title.trim()} is open for booking` : "Event saved, closed for now");
    onSaved();
  }
  async function remove() {
    if (!ev.id) return;
    const { error } = await supabase.from("booking_events").delete().eq("id", ev.id);
    if (error) return toast(friendlyError(error));
    toast("Event deleted. Its reservations are kept as regular reservations.");
    onSaved();
  }

  return (
    <Sheet title={ev.id ? "Edit event" : "Add an event night"} onClose={onClose}>
      <form onSubmit={save}>
        <label className="f" htmlFor="evt">Event name</label>
        <input id="evt" className="in" maxLength={60} value={title} onChange={e => setTitle(e.target.value)} placeholder="Canela Nights" />
        <label className="f" htmlFor="evd">Date</label>
        <input id="evd" className="in" type="date" min={ev.id ? undefined : today} value={date} onChange={e => setDate(e.target.value)} style={{ maxWidth: 220 }} />
        <div className="two">
          <div><label className="f" htmlFor="evo">First seating</label>
            <select id="evo" className="in" value={open} onChange={e => setOpen(e.target.value)}>{TIMES.map(t => <option key={t} value={t}>{tl(t)}</option>)}</select></div>
          <div><label className="f" htmlFor="evl">Last seating</label>
            <select id="evl" className="in" value={last} onChange={e => setLast(e.target.value)}>{TIMES.map(t => <option key={t} value={t}>{tl(t)}</option>)}</select></div>
        </div>
        <label className="f">Times every</label>
        <Chips options={[15, 30, 60]} value={slotMin} onChange={setSlotMin} label={v => `${v} min`} />
        <div className="two">
          <div><label className="f" htmlFor="evc">Most guests per time slot</label>
            <input id="evc" className="in" type="number" inputMode="numeric" min={1} max={500} value={cap} onChange={e => setCap(num(e.target.value, 1, 500))} /></div>
          <div><label className="f" htmlFor="evm">Largest party online</label>
            <input id="evm" className="in" type="number" inputMode="numeric" min={1} max={99} value={maxP} onChange={e => setMaxP(num(e.target.value, 1, 99))} /></div>
        </div>
        {photosOn && <>
          <label className="f">Photo or flyer (optional)</label>
          {image ? (
            <div className="ev-photo-edit">
              <img src={image} alt="Event photo" />
              <div className="ev-actions">
                <label className="linkish" style={{ cursor: "pointer" }}>Change photo
                  <input type="file" accept="image/*" hidden onChange={e => pickPhoto(e.target.files?.[0])} /></label>
                <button type="button" className="linkish" onClick={() => setImage(null)}>Remove</button>
              </div>
            </div>
          ) : (
            <label className="btn ghost block" style={{ cursor: "pointer" }}>
              {uploading ? "Uploading…" : "Upload a photo or flyer"}
              <input type="file" accept="image/*" hidden disabled={uploading} onChange={e => pickPhoto(e.target.files?.[0])} />
            </label>
          )}
          <p className="small">Shows on your booking page for this event. A square or portrait flyer works well. The whole image shows, so text on it won't get cut off.</p>
        </>}
        <label className="f" htmlFor="evn">Note for guests (optional)</label>
        <textarea id="evn" className="in" maxLength={300} rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Live music, dinner menu and cocktails. 21+ after 9 PM." />
        <label className="switch" style={{ marginTop: 14 }}>
          <span><b style={{ fontWeight: 500 }}>Open for online booking</b></span>
          <input type="checkbox" checked={on} onChange={e => setOn(e.target.checked)} />
        </label>
        <button className="btn primary block" style={{ marginTop: 16 }} disabled={busy}>{busy ? "Saving…" : ev.id ? "Save event" : "Add event"}</button>
        {ev.id && (confirmDel
          ? <div className="foot" style={{ marginTop: 10 }}>
              <button type="button" className="btn ghost" onClick={() => setConfirmDel(false)}>Keep it</button>
              <button type="button" className="btn danger" onClick={remove}>Delete event</button>
            </div>
          : <button type="button" className="linkish" style={{ marginTop: 12 }} onClick={() => setConfirmDel(true)}>Delete this event</button>)}
      </form>
    </Sheet>
  );
}

/* ---------- push notifications on this device ---------- */
const KIND_LABEL: Record<AlertKind, string> = { join: "Guest checks in", book: "New online reservation", cancel: "Guest cancels", feedback: "Guest feedback" };

function NotificationSettings({ business }: { business: Business }) {
  const toast = useToast();
  const support = pushSupport();
  const [on, setOn] = useState<boolean | null>(null);
  const [kinds, setKinds] = useState<AlertKind[]>(savedKinds());
  const [busy, setBusy] = useState(false);
  useEffect(() => { currentSubscription().then(s => setOn(Boolean(s) && Notification.permission === "granted")); }, []);

  async function turnOn() {
    setBusy(true);
    try { await enablePush(business.id, kinds.length ? kinds : ALL_KINDS); setOn(true); toast("Notifications are on for this device"); await test(true); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn't turn on notifications."); }
    setBusy(false);
  }
  async function turnOff() {
    setBusy(true);
    try { await disablePush(); setOn(false); toast("Notifications are off for this device"); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn't turn them off."); }
    setBusy(false);
  }
  async function test(quiet = false) {
    try { await sendPushTest(business.id); if (!quiet) toast("Test sent. It should pop up in a few seconds."); }
    catch (e) { if (!quiet) toast(e instanceof Error ? e.message : "Couldn't send a test."); }
  }
  async function toggleKind(k: AlertKind) {
    const next = kinds.includes(k) ? kinds.filter(x => x !== k) : [...kinds, k];
    setKinds(next);
    if (on) { try { await saveKinds(business.id, next); } catch (e) { toast(e instanceof Error ? e.message : "Couldn't save that."); } }
  }

  return (
    <div className="card">
      <h3>Notifications on this device</h3>
      {support === "ios-install" ? <>
        <p className="small">On {/iPhone/.test(navigator.userAgent) ? "iPhone" : "iPad"}, alerts only work from the Mesa app on your Home Screen:</p>
        <ol className="small steps-list">
          <li>Open this page in <b>Safari</b>.</li>
          <li>Tap the <b>Share</b> button, then <b>Add to Home Screen</b>.</li>
          <li>Open Mesa from the new Home Screen icon, sign in, and come back here.</li>
        </ol>
      </> : support === "unsupported" ? (
        <p className="small">This browser can't show notifications. Try Chrome, Edge or Safari{isIOS() ? " (from the Home Screen app)" : ""}.</p>
      ) : <>
        <p className="small">Get an alert on this {/Mobi|iPhone|Android/.test(navigator.userAgent) ? "phone" : "device"} when something happens, even when Mesa is closed. Each phone or tablet is set up on its own.</p>
        <label className="f">Alert me when</label>
        <div className="chips">
          {ALL_KINDS.map(k => (
            <button type="button" key={k} className={`chip ${kinds.includes(k) ? "on" : ""}`} aria-pressed={kinds.includes(k)} onClick={() => toggleKind(k)}>{KIND_LABEL[k]}</button>
          ))}
        </div>
        {on === null ? null : on ? (
          <div className="foot" style={{ marginTop: 14 }}>
            <button type="button" className="btn ghost" disabled={busy} onClick={turnOff}>Turn off</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => test()}>Send a test</button>
          </div>
        ) : (
          <button type="button" className="btn primary block" style={{ marginTop: 14 }} disabled={busy || kinds.length === 0} onClick={turnOn}>
            {busy ? "Turning on…" : "Turn on notifications"}
          </button>
        )}
      </>}
    </div>
  );
}
