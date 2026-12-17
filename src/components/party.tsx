import { FormEvent, useEffect, useState } from "react";
import type { Business, Party } from "../lib/types";
import { isActive } from "../lib/types";
import { fmtClock, fmtDur, fmtPhone, minutesSince, smsHref, toE164 } from "../lib/format";
import { feedbackLink, fillTemplate, statusLink } from "../lib/template";
import { smsEnabled } from "../lib/api";
import { Chips, MultiChips, Sheet, useToast } from "./ui";

export const TAGS = ["High chair", "Booster", "Wheelchair", "Birthday 🎂", "VIP", "Stroller"];
const SIZES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/* ---------- one party on the board ---------- */
export function PartyCard({ p, index, canWrite, tableLabel, onText, onSeat, onRestore, onMenu, onClear, onReview }: {
  p: Party; index: number; canWrite: boolean; tableLabel?: string | null;
  onText: () => void; onSeat: () => void; onRestore: () => void; onMenu: () => void; onClear?: () => void;
  onReview?: () => void;
}) {
  const active = isActive(p);
  const now = Date.now();
  const end = active ? null : p.seated_at || p.removed_at;
  const waited = end ? Math.max(0, Math.floor((new Date(end).getTime() - new Date(p.added_at).getTime()) / 60000)) : minutesSince(p.added_at, now);
  const late = active && p.quote_min != null && waited > p.quote_min;
  const atTable = p.status === "seated" && tableLabel && !p.cleared_at;

  return (
    <div className={`party ${p.status} ${late ? "late" : ""}`}>
      <div className="row1">
        {active && <div className="pos" aria-label={`Position ${index + 1}`}>{index + 1}</div>}
        <div className="who">
          <div className="name">{p.name}</div>
          <div className="meta">{p.pager ? `Pager ${p.pager}` : p.phone ? fmtPhone(p.phone) : "No phone"} · added {fmtClock(p.added_at)}</div>
        </div>
        <div className="size" aria-label={`Party of ${p.size}`}>{p.size}</div>
        <div className="timebox">
          <div className="elapsed">{fmtDur(waited)}</div>
          <div className="quote">{p.quote_min != null ? `quoted ${p.quote_min}m` : "waited"}</div>
        </div>
      </div>
      <div className="tags">
        {late && <span className="tag red">Past quote</span>}
        {p.pager != null && isActive(p) && <span className="tag pager">Pager {p.pager}</span>}
        {p.status === "notified" && <span className="tag gold">{p.pager ? "Buzzed" : "Texted"} {fmtDur(minutesSince(p.notified_at, now))} ago</span>}
        {p.status === "seated" && <span className="tag green">Seated {fmtClock(p.seated_at)}{tableLabel ? ` at table ${tableLabel}` : ""}</span>}
        {p.status === "noshow" && <span className="tag red">No-show</span>}
        {p.status === "cancelled" && <span className="tag">Left or cancelled</span>}
        {p.source === "guest" && <span className="tag brand">Self check-in</span>}
        {p.source === "reservation" && <span className="tag gold">Reservation</span>}
        {p.seat && p.seat !== "Any" && <span className="tag">{p.seat}</span>}
        {p.tags.map(t => <span className="tag" key={t}>{t}</span>)}
      </div>
      {p.notes && <div className="notes">{p.notes}</div>}
      {active ? (
        <div className="actions">
          <button className="btn text" disabled={(!p.phone && !p.pager) || !canWrite} onClick={onText}>
            {p.pager ? (p.status === "notified" ? `Buzz ${p.pager} again` : `Buzz pager ${p.pager}`)
              : !p.phone ? "No phone" : p.status === "notified" ? "Text again" : "Table ready"}
          </button>
          <button className="btn seat" disabled={!canWrite} onClick={onSeat}>Seat</button>
          <button className="btn more" onClick={onMenu} aria-label="More options">⋯</button>
        </div>
      ) : (
        <div className="actions" style={{ gridTemplateColumns: "1fr auto" }}>
          {atTable && onClear
            ? <button className="btn ghost" disabled={!canWrite} onClick={onClear}>Clear table {tableLabel}</button>
            : p.status === "seated" && p.phone && onReview
              ? <button className={`btn ${p.review_asked_at ? "ghost" : "text"}`} disabled={!canWrite} onClick={onReview}>
                  {p.review_asked_at ? `Review asked ${fmtClock(p.review_asked_at)} ✓` : "Ask for review"}
                </button>
              : <button className="btn ghost" disabled={!canWrite} onClick={onRestore}>Back to waitlist</button>}
          <button className="btn more" onClick={onMenu} aria-label="More options">⋯</button>
        </div>
      )}
    </div>
  );
}

/* ---------- text consent (same script carriers approved) ---------- */
export function ConsentBox({ business, checked, onChange, reservation }: {
  business: Business; checked: boolean; onChange: (v: boolean) => void; reservation?: boolean;
}) {
  return (
    <label className="switch" style={{ marginTop: 8, alignItems: "flex-start" }}>
      <span className="small" style={{ color: "var(--ink)" }}>
        <b style={{ fontWeight: 500 }}>Guest agreed to texts</b><br />
        {reservation
          ? <>Ask: "Would you like texts from {business.name} to confirm and remind you of your reservation, plus a quick note after your visit asking how it went? Up to 4 texts per visit. Msg &amp; data rates may apply. Reply STOP anytime to opt out, or HELP for help."</>
          : <>Ask: "Would you like a text from {business.name} when your table is ready, plus a quick note after your visit asking how it went? Up to 4 texts per visit. Msg &amp; data rates may apply. Reply STOP anytime to opt out, or HELP for help."</>}
      </span>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
    </label>
  );
}

/* ---------- add / edit form ---------- */
export interface PartyInput {
  name: string; phone: string | null; size: number; quote_min: number | null;
  seat: string; tags: string[]; notes: string | null; pager?: number | null;
}

export function PartyForm({ business, party, onSave, onClose, pagersOn, pagersOut }: {
  business: Business; party: Party | null;
  onSave: (v: PartyInput) => Promise<boolean>; onClose: () => void;
  pagersOn?: boolean;                       // database has the pager column
  pagersOut?: Map<number, { id: string; name: string }>; // pager number → party holding it now
}) {
  const [name, setName] = useState(party?.name || "");
  const [phone, setPhone] = useState(party?.phone ? fmtPhone(party.phone) : "");
  const [size, setSize] = useState(party?.size || 2);
  const [bigSize, setBigSize] = useState(party && party.size > 10 ? String(party.size) : "");
  const [quote, setQuote] = useState<number | null>(party ? party.quote_min : 15);
  const [seat, setSeat] = useState(party?.seat || business.seat_options[0] || "Any");
  const [tags, setTags] = useState<string[]>(party?.tags || []);
  const [notes, setNotes] = useState(party?.notes || "");
  const [consent, setConsent] = useState(Boolean(party?.phone));
  const [reach, setReach] = useState<"Text" | "Pager">(party?.pager ? "Pager" : "Text");
  const [pager, setPager] = useState(party?.pager ? String(party.pager) : "");
  const out = [...(pagersOut || new Map()).entries()].filter(([, who]) => who.id !== party?.id).map(([n]) => n).sort((a, b) => a - b);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErr("Add a name for the party.");
    const usePager = pagersOn && reach === "Pager";
    let pagerNum: number | null = null;
    if (usePager) {
      pagerNum = parseInt(pager, 10);
      if (!pagerNum || pagerNum < 1 || pagerNum > 999) return setErr("Enter the number on the pager you're handing them.");
      if (out.includes(pagerNum)) return setErr(`Pager ${pagerNum} is already out with ${pagersOut?.get(pagerNum)?.name || "another party"}. Pick a different one.`);
    }
    const e164 = usePager ? null : toE164(phone);
    if (e164 === "invalid") return setErr("That phone number looks short — use 10 digits, or leave it blank.");
    if (e164 && !consent) return setErr("Ask the guest if we can text them and check the box, or leave the phone blank.");
    const finalSize = size === 10 && bigSize ? Math.min(99, Math.max(10, parseInt(bigSize) || 10)) : size;
    setBusy(true);
    const ok = await onSave({ name: name.trim(), phone: e164, size: finalSize, quote_min: quote, seat, tags, notes: notes.trim() || null,
      ...(pagersOn ? { pager: pagerNum } : {}) });
    setBusy(false);
    if (ok) onClose(); else setErr("Couldn't save — check your connection and try again.");
  }

  return (
    <Sheet title={party ? "Edit party" : "New party"} onClose={onClose}>
      <form onSubmit={submit} autoComplete="off">
        <label className="f" htmlFor="pn">Name</label>
        <input id="pn" className="in" autoFocus={!party} placeholder="Guest name" maxLength={60} value={name} onChange={e => setName(e.target.value)} />
        {pagersOn && <>
          <label className="f">How should we let them know?</label>
          <Chips options={["Text", "Pager"] as ("Text" | "Pager")[]} value={reach} onChange={v => { setReach(v); setErr(""); }} label={v => (v === "Text" ? "Text message" : "Pager")} />
        </>}
        {pagersOn && reach === "Pager" ? <>
          <label className="f" htmlFor="pg">Pager number</label>
          <input id="pg" className="in" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={3} placeholder="Number on the pager"
            autoFocus={!party} value={pager} onChange={e => setPager(e.target.value.replace(/\D/g, "").slice(0, 3))} />
          <p className="small">{out.length ? `Out right now: ${out.join(", ")}` : "No pagers are out right now."}</p>
        </> : <>
          <label className="f" htmlFor="pp">Mobile (for text alerts)</label>
          <input id="pp" className="in" type="tel" inputMode="tel" placeholder="(360) 555-0123" maxLength={20}
            value={phone} onChange={e => setPhone(e.target.value)} onBlur={() => toE164(phone)?.startsWith("+1") && setPhone(fmtPhone(phone))} />
          {phone.trim() !== "" && <ConsentBox business={business} checked={consent} onChange={setConsent} />}
        </>}
        <label className="f">Party size</label>
        <Chips options={SIZES} value={size} onChange={setSize} label={v => (v === 10 ? "10+" : String(v))} />
        {size === 10 && (
          <input className="in" style={{ marginTop: 8 }} type="number" inputMode="numeric" min={10} max={99}
            placeholder="Exact size (10 or more)" value={bigSize} onChange={e => setBigSize(e.target.value)} />
        )}
        <label className="f">Quoted wait</label>
        <Chips options={business.quote_options} value={quote} onChange={setQuote} label={v => `${v}m`} />
        {business.seat_options.length > 0 && <>
          <label className="f">Seating</label>
          <Chips options={business.seat_options} value={seat} onChange={setSeat} />
        </>}
        <label className="f">Tags</label>
        <MultiChips options={TAGS} value={tags} onChange={setTags} />
        <label className="f" htmlFor="pnotes">Notes</label>
        <textarea id="pnotes" className="in" maxLength={300} placeholder="Allergies, celebrating, waiting at the bar…" value={notes} onChange={e => setNotes(e.target.value)} />
        <div className="err">{err}</div>
        <div className="foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : party ? "Save changes" : "Add to waitlist"}</button>
        </div>
      </form>
    </Sheet>
  );
}

/* ---------- texting ---------- */
/** Shows a text before it goes out. Sends through Twilio when connected; otherwise hands it to this device. */
export function TextSheet({ title, toName, phone, body, send, onManual, onClose }: {
  title: string; toName: string; phone: string; body: string;
  send: () => Promise<unknown>;          // server send (Twilio)
  onManual?: () => void;                 // copied / opened Messages
  onClose: () => void;
}) {
  const toast = useToast();
  const [auto, setAuto] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [marked, setMarked] = useState(false);
  useEffect(() => { smsEnabled().then(setAuto); }, []);

  const mark = () => { if (!marked) { setMarked(true); onManual?.(); } };

  async function doSend() {
    setBusy(true); setErr("");
    try {
      await send();
      toast(`Text sent to ${toName.split(" ")[0]}`);
      onClose();
    } catch (e) {
      setErr((e as Error).message + " You can still send it from your phone below.");
      setAuto(false);
    } finally { setBusy(false); }
  }

  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); toast(`${what} copied`); }
    catch { toast("Couldn't copy. Press and hold the text to copy it."); }
  }

  return (
    <Sheet title={title} onClose={onClose}>
      <label className="f">To</label>
      <div className="notes" style={{ fontSize: 17, fontWeight: 500 }}>{toName} · {fmtPhone(phone)}</div>
      <label className="f">Message</label>
      <div className="notes" style={{ fontSize: 15, lineHeight: 1.5 }}>{body}</div>
      <div className="err">{err}</div>
      <div className="stack">
        {auto === null && <button className="btn primary" disabled>Checking…</button>}
        {auto && <button className="btn primary" style={{ justifyContent: "center" }} disabled={busy} onClick={doSend}>{busy ? "Sending…" : "Send text"}</button>}
        {auto === false && <>
          <a className="btn primary" href={smsHref(phone, body)} onClick={mark}>Open in Messages</a>
          <button className="btn ghost" onClick={() => { copy(body, "Message"); mark(); }}>Copy message</button>
          <button className="btn ghost" onClick={() => copy(fmtPhone(phone), "Number")}>Copy phone number</button>
          <p className="small">Texts send from this device until Twilio is connected. If Messages doesn't open, copy the message and number into a new text.</p>
        </>}
      </div>
    </Sheet>
  );
}

/** Waitlist texts: "table ready" and "you're on the list". */
export function partyText(business: Business, party: Party, kind: "ready" | "added") {
  return fillTemplate(kind === "ready" ? business.sms_ready : business.sms_added, {
    name: party.name, business: business.name, wait: party.quote_min, link: statusLink(location.origin, party.public_token),
  });
}

export const DEFAULT_REVIEW_SMS = "Thanks for joining us at {business}, {name}! How was everything? Tell us in 10 seconds: {link}";

/** "How was your visit?" text with the guest's own feedback link. */
export function reviewText(business: Business, party: Party, token: string) {
  return fillTemplate(business.sms_review || DEFAULT_REVIEW_SMS, {
    name: party.name, business: business.name, link: feedbackLink(location.origin, token),
  });
}
