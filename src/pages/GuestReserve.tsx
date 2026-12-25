import { notifyStaff } from "../lib/api";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BrandHero } from "../components/BrandHero";
import { applyBrand } from "../App";
import { friendlyError, supabase } from "../lib/supabase";
import { toE164 } from "../lib/format";
import { Chips, Spinner } from "../components/ui";

interface Info {
  name: string; brand_color: string; enabled: boolean; open: string; last: string; slot_min: number;
  min_party: number; max_party: number; days_ahead: number; closed_days: number[]; note: string | null;
  timezone: string; today: string; cover_url?: string | null; logo_url?: string | null;
  events?: GuestEvent[];
}
interface GuestEvent { id: string; date: string; title: string; note: string | null; open: string; last: string; min_party: number; max_party: number; image_url?: string | null }
interface Slot { time: string; starts_at: string; available: boolean }

/* Dates are handled as YYYY-MM-DD in the restaurant's own time zone, so a guest in another zone sees the restaurant's days. */
const addDays = (ymd: string, n: number) => { const [y, m, d] = ymd.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10); };
const dow = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const dayLabel = (ymd: string, opts: Intl.DateTimeFormatOptions) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" }); };
const timeLabel = (hm: string) => { const [h, m] = hm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };

export default function GuestReserve() {
  const { slug = "" } = useParams();
  const nav = useNavigate();
  const [info, setInfo] = useState<Info | null | undefined>(undefined);
  const [size, setSize] = useState(2);
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [texts, setTexts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [params] = useSearchParams();
  const [ev, setEv] = useState<GuestEvent | null>(null);     // booking an event night instead of a regular day
  const events = info?.events || [];
  const minP = ev ? ev.min_party : info?.min_party ?? 1;
  const maxP = ev ? ev.max_party : info?.max_party ?? 1;

  useEffect(() => {
    supabase.rpc("get_booking_info", { p_slug: slug }).then(({ data }) => {
      const i = (data as Info) || null;
      setInfo(i);
      if (i) {
        applyBrand(i.brand_color);
        document.title = `Reserve a table · ${i.name}`;
        setSize(Math.max(i.min_party, Math.min(2, i.max_party)));
        let d = i.today; for (let k = 0; k < 14 && i.closed_days.includes(dow(d)); k++) d = addDays(d, 1);
        setDate(d);
        // ?event=… link, or regular booking is off and there's just one event: go straight to it.
        const evs = i.events || [];
        const pick = evs.find(x => x.id === params.get("event")) || (!i.enabled && evs.length === 1 ? evs[0] : null);
        if (pick) chooseEvent(pick, i);
      }
    });
  }, [slug]);

  function chooseEvent(x: GuestEvent | null, i = info) {
    setEv(x); setSlot(null); setErr("");
    if (x) { setDate(x.date); setSize(s => Math.max(x.min_party, Math.min(s, x.max_party))); }
    else if (i) { setSize(s => Math.max(i.min_party, Math.min(s, i.max_party))); if (!i.enabled) setDate(""); }
  }
  const slotArgs = () => ({ p_slug: slug, p_date: date, p_size: size, ...(ev ? { p_event: ev.id } : {}) });

  useEffect(() => {
    if (!info || !date || (!info.enabled && !ev)) return;
    setSlots(null); setSlot(null);
    supabase.rpc("get_booking_slots", slotArgs()).then(({ data }) => setSlots((data as Slot[]) || []));
  }, [slug, info, date, size, ev]);

  const days = useMemo(() => info ? Array.from({ length: Math.min(info.days_ahead + 1, 21) }, (_, i) => addDays(info.today, i)) : [], [info]);
  const sizes = useMemo(() => Array.from({ length: Math.max(0, maxP - minP + 1) }, (_, i) => minP + i), [minP, maxP]);

  async function submit(e: FormEvent) {
    e.preventDefault(); setErr("");
    if (!slot) return setErr("Choose a time.");
    if (!name.trim()) return setErr("Please enter your name.");
    const p = toE164(phone);
    if (!p || p === "invalid") return setErr("Please enter a 10-digit mobile number so we can reach you.");
    if (email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setErr("That email doesn't look right.");
    setBusy(true);
    const { data, error } = await supabase.rpc("guest_book", {
      p_slug: slug, p_name: name.trim(), p_phone: p, p_email: email.trim() || null, p_size: size,
      p_starts_at: slot.starts_at, p_notes: notes.trim() || null, p_sms_consent: texts,
      ...(ev ? { p_event: ev.id } : {}),
    });
    setBusy(false);
    if (error) {
      setErr(friendlyError(error));
      if (/filled up|not available/i.test(error.message)) supabase.rpc("get_booking_slots", slotArgs()).then(({ data: d }) => { setSlots((d as Slot[]) || []); setSlot(null); });
      return;
    }
    notifyStaff("book", data as string);
    nav(`/r/${data}`, { replace: true });
  }

  if (info === undefined) return <Spinner />;
  if (info === null) return <div className="page center"><div className="card"><h3>Restaurant not found</h3><p className="small">Check the link and try again.</p></div></div>;

  return (
    <>
      <BrandHero name={info.name} cover={info.cover_url} logo={info.logo_url}>
        <p style={{ margin: "6px 0 0", opacity: .85 }}>Reserve a table</p>
      </BrandHero>
      <div className="page" style={{ maxWidth: 620 }}>
        {events.length > 0 && (
          <div className="card events-card" style={{ marginTop: 0 }}>
            <h3>Special events</h3>
            <div className="event-list">
              {events.map(x => (
                <button key={x.id} type="button" className={`event-pick ${ev?.id === x.id ? "on" : ""} ${x.image_url ? "has-photo" : ""}`} aria-pressed={ev?.id === x.id}
                  onClick={() => chooseEvent(ev?.id === x.id ? null : x)}>
                  {x.image_url && /^https:\/\//.test(x.image_url) && <img className="ev-photo" src={x.image_url} alt={`${x.title} flyer`} loading="lazy" />}
                  <span className="ev-date"><b>{dayLabel(x.date, { day: "numeric" })}</b>{dayLabel(x.date, { month: "short" })}</span>
                  <span className="ev-body">
                    <b>{x.title}</b>
                    <span>{dayLabel(x.date, { weekday: "long" })} · {timeLabel(x.open)} to {timeLabel(x.last)} seatings</span>
                    {x.note && <span className="ev-note">{x.note}</span>}
                  </span>
                  <span className="ev-cta">{ev?.id === x.id ? "Selected" : "Book"}</span>
                </button>
              ))}
            </div>
            {ev && info.enabled && <button type="button" className="linkish" style={{ marginTop: 10 }} onClick={() => chooseEvent(null)}>Book a regular reservation instead</button>}
          </div>
        )}
        {!info.enabled && !ev ? (
          events.length === 0
            ? <div className="card center"><h3>Online reservations are closed</h3><p className="small">Please call the restaurant to book.</p></div>
            : <p className="small center" style={{ marginTop: 12 }}>Choose an event above to see times.</p>
        ) : (
          <form className="card" onSubmit={submit} style={{ marginTop: events.length ? 14 : 0 }}>
            {!ev && events.length > 0 && <h3 style={{ marginBottom: 4 }}>Reserve a table</h3>}
            {ev ? <div className="notes" style={{ marginBottom: 6 }}>Booking for <b>{ev.title}</b>, {dayLabel(ev.date, { weekday: "long", month: "long", day: "numeric" })}</div>
              : info.note && <div className="notes" style={{ marginBottom: 6 }}>{info.note}</div>}

            <label className="f">Party size</label>
            <Chips options={sizes} value={size} onChange={setSize} />
            <div className="notes" style={{ marginTop: 10 }}>Need room for more than {maxP} guests? Please call the restaurant and we'll be happy to arrange it.</div>

            {!ev && <>
            <label className="f">Date</label>
            <div className="day-strip" role="listbox" aria-label="Choose a date">
              {days.map(d => {
                const closed = info.closed_days.includes(dow(d));
                return (
                  <button key={d} type="button" role="option" aria-selected={d === date} disabled={closed}
                    className={`day ${d === date ? "on" : ""}`} onClick={() => setDate(d)}>
                    <span>{d === info.today ? "Today" : dayLabel(d, { weekday: "short" })}</span>
                    <b>{dayLabel(d, { day: "numeric" })}</b>
                    <span>{dayLabel(d, { month: "short" })}</span>
                  </button>
                );
              })}
            </div>
            {info.days_ahead > 20 && (
              <input type="date" className="in" style={{ marginTop: 8, maxWidth: 220 }} aria-label="Pick another date"
                min={info.today} max={addDays(info.today, info.days_ahead)} value={date} onChange={e => e.target.value && setDate(e.target.value)} />
            )}
            </>}

            <label className="f">Time</label>
            {!slots ? <p className="small">Checking available times…</p>
              : slots.length === 0 ? <p className="small">{ev ? "Online booking for this event is closed. Please call us." : info.closed_days.includes(dow(date)) ? "We're closed this day." : "No times available this day. Try another date."}</p>
              : slots.every(s => !s.available) ? <p className="small">{ev ? `This event is fully booked for a party of ${size}. Try a smaller party or call us.` : `This day is fully booked for a party of ${size}. Try another date or a smaller party.`}</p>
              : (
                <div className="slot-grid">
                  {slots.map(s => (
                    <button key={s.time} type="button" disabled={!s.available} className={`chip ${slot?.time === s.time ? "on" : ""}`} onClick={() => setSlot(s)}>
                      {timeLabel(s.time)}
                    </button>
                  ))}
                </div>
              )}

            {slot && <>
              <label className="f" htmlFor="gn">Name</label>
              <input id="gn" className="in" autoComplete="name" maxLength={60} value={name} onChange={e => setName(e.target.value)} />
              <label className="f" htmlFor="gp">Mobile number</label>
              <input id="gp" className="in" type="tel" inputMode="tel" autoComplete="tel" placeholder="(360) 555-0123" value={phone} onChange={e => setPhone(e.target.value)} />
              <label className="f" htmlFor="ge">Email (optional)</label>
              <input id="ge" className="in" type="email" autoComplete="email" maxLength={120} value={email} onChange={e => setEmail(e.target.value)} />
              <label className="f" htmlFor="gx">Anything we should know? (optional)</label>
              <textarea id="gx" className="in" maxLength={300} placeholder="Birthday, high chair, allergies…" value={notes} onChange={e => setNotes(e.target.value)} />
              <label className="row small" style={{ marginTop: 14, alignItems: "flex-start" }}>
                <input type="checkbox" checked={texts} onChange={e => setTexts(e.target.checked)} style={{ width: 20, height: 20, marginTop: 1, flex: "none", accentColor: "var(--brand)" }} />
                <span>Text me a confirmation and reminder for this reservation from {info.name}, and a quick note after my visit asking how it went. Up to 4 messages per visit. Msg &amp; data rates may apply. Reply STOP to opt out, HELP for help. <Link className="linkish" to={`/terms/${slug}`} target="_blank">Terms</Link> · <Link className="linkish" to={`/privacy/${slug}`} target="_blank">Privacy</Link></span>
              </label>
              <div className="err">{err}</div>
              <button className="btn primary block" disabled={busy}>
                {busy ? "Reserving…" : `Reserve ${ev ? `${ev.title} ` : ""}for ${size} · ${dayLabel(date, { weekday: "short", month: "short", day: "numeric" })} at ${timeLabel(slot.time)}`}
              </button>
            </>}
            {!slot && err && <div className="err">{err}</div>}
          </form>
        )}
      </div>
    </>
  );
}
