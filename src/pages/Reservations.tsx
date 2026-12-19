import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useBiz } from "../App";
import { friendlyError, supabase } from "../lib/supabase";
import type { BookingEvent, Business, DiningTable, Reservation } from "../lib/types";
import { isSeatable, resIsOpen, roomList, roomOf } from "../lib/types";
import { fmtPhone, toE164 } from "../lib/format";
import { fillTemplate, resDateTime } from "../lib/template";
import { sendResSms } from "../lib/api";
import { dayRange } from "../lib/useHostData";
import { ConsentBox, TAGS, TextSheet } from "../components/party";
import { Chips, MultiChips, Sheet, Spinner, useToast } from "../components/ui";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const SLOTS = Array.from({ length: 72 }, (_, i) => { const m = 6 * 60 + i * 15; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; });
const slotLabel = (s: string) => { const [h, m] = s.split(":").map(Number); const d = new Date(); d.setHours(h, m, 0, 0); return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function resText(business: Business, r: Reservation, kind: "res_confirm" | "res_reminder") {
  const tpl = (kind === "res_confirm" ? business.sms_res_confirm : business.sms_res_reminder) || "";
  const { date, time } = resDateTime(r.starts_at);
  return fillTemplate(tpl, { name: r.name, business: business.name, size: r.size, date, time });
}

export default function ReservationsView({ tables, onSeat }: { tables: DiningTable[]; onSeat: (r: Reservation) => void }) {
  const { business, role } = useBiz();
  const toast = useToast();
  const [day, setDay] = useState(() => new Date());
  const [list, setList] = useState<Reservation[] | null>(null);
  const [events, setEvents] = useState<BookingEvent[]>([]);   // event nights on this day
  const [form, setForm] = useState<{ r: Reservation | null } | null>(null);
  const [menu, setMenu] = useState<Reservation | null>(null);
  const [text, setText] = useState<{ r: Reservation; kind: "res_confirm" | "res_reminder" } | null>(null);
  const isManager = role === "owner" || role === "manager";
  const label = (id: string | null) => tables.find(t => t.id === id)?.label;
  const evTitle = (r: Reservation) => (r.event_id ? events.find(e => e.id === r.event_id)?.title || "Event" : undefined);

  const load = useCallback(async () => {
    const { from, to } = dayRange(day);
    const { data, error } = await supabase.from("reservations").select("*").eq("business_id", business.id)
      .gte("starts_at", from).lt("starts_at", to).order("starts_at");
    if (error) { toast(friendlyError(error)); setList([]); return; }
    setList(data as Reservation[]);
    const { data: evs } = await supabase.from("booking_events").select("*").eq("business_id", business.id).eq("event_date", ymd(day));
    setEvents((evs as BookingEvent[]) || []);
  }, [business.id, day, toast]);

  useEffect(() => {
    setList(null); load();
    const ch = supabase.channel(`res-${business.id}-${ymd(day)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "reservations", filter: `business_id=eq.${business.id}` }, () => load())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [business.id, day, load]);

  async function patch(r: Reservation, p: Partial<Reservation>, msg?: string) {
    const { error } = await supabase.from("reservations").update(p).eq("id", r.id);
    if (error) return toast(friendlyError(error));
    if (msg) toast(msg);
    load();
  }

  const shift = (n: number) => setDay(d => { const x = new Date(d); x.setDate(x.getDate() + n); return x; });
  const isToday = ymd(day) === ymd(new Date());
  const groups = useMemo(() => {
    const l = list || [];
    return {
      open: l.filter(resIsOpen),
      seated: l.filter(r => r.status === "seated"),
      gone: l.filter(r => r.status === "cancelled" || r.status === "noshow"),
    };
  }, [list]);
  const covers = groups.open.reduce((n, r) => n + r.size, 0) + groups.seated.reduce((n, r) => n + r.size, 0);

  return (
    <>
      <div className="datebar">
        <button className="btn ghost sm" onClick={() => shift(-1)} aria-label="Previous day">‹</button>
        <div className="day">{isToday ? "Today" : day.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
        <input type="date" className="in" value={ymd(day)} aria-label="Choose a date"
          onChange={e => { if (e.target.value) { const [y, m, dd] = e.target.value.split("-").map(Number); setDay(new Date(y, m - 1, dd)); } }} />
        <button className="btn ghost sm" onClick={() => shift(1)} aria-label="Next day">›</button>
      </div>
      <main className="wrap">
        {list && list.length > 0 && <p className="small" style={{ margin: "6px 2px 0" }}>{list.filter(r => r.status !== "cancelled" && r.status !== "noshow").length} reservations, {covers} guests</p>}
        {events.map(e => {
          const guests = (list || []).filter(r => r.event_id === e.id && resIsOpen(r)).reduce((n, r) => n + r.size, 0);
          const t = (x: string) => { const [h, m] = x.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
          return <div key={e.id} className="ev-banner"><b>{e.title}</b> · {t(e.open_time.slice(0, 5))} to {t(e.last_time.slice(0, 5))} seatings · {guests} guests booked{e.enabled ? "" : " · closed online"}</div>;
        })}
        {!list ? <Spinner /> : list.length === 0 ? (
          <div className="empty"><div className="big">No reservations {isToday ? "today" : "this day"}</div>Tap Add reservation to book a guest.</div>
        ) : <>
          {groups.open.length > 0 && <><div className="res-group">Upcoming</div><div className="list">{groups.open.map(r => <ResCard key={r.id} r={r} eventTitle={evTitle(r)} table={label(r.table_id)} onSeat={() => onSeat(r)} onText={() => setText({ r, kind: r.confirmed_at ? "res_reminder" : "res_confirm" })} onMenu={() => setMenu(r)} />)}</div></>}
          {groups.seated.length > 0 && <><div className="res-group">Seated</div><div className="list">{groups.seated.map(r => <ResCard key={r.id} r={r} eventTitle={evTitle(r)} table={label(r.table_id)} onMenu={() => setMenu(r)} />)}</div></>}
          {groups.gone.length > 0 && <><div className="res-group">Cancelled and no-shows</div><div className="list">{groups.gone.map(r => <ResCard key={r.id} r={r} eventTitle={evTitle(r)} table={label(r.table_id)} onMenu={() => setMenu(r)} />)}</div></>}
        </>}
      </main>

      <button className="fab" onClick={() => setForm({ r: null })}><span>+</span> Add reservation</button>

      {form && <ResForm business={business} r={form.r} day={day} tables={tables} existing={list || []}
        onClose={() => setForm(null)}
        onSaved={(saved, isNew) => {
          setForm(null); toast(isNew ? `Booked ${saved.name} for ${timeOf(saved.starts_at)}` : "Saved");
          const sd = new Date(saved.starts_at); if (ymd(sd) !== ymd(day)) setDay(sd); else load();
          if (isNew && saved.phone) setText({ r: saved, kind: "res_confirm" });
        }} />}

      {text && text.r.phone && (
        <TextSheet title={text.kind === "res_confirm" ? "Confirm reservation" : "Reservation reminder"} toName={text.r.name} phone={text.r.phone}
          body={resText(business, text.r, text.kind)} onClose={() => setText(null)}
          send={() => sendResSms(text.r.id, text.kind).then(load)}
          onManual={() => patch(text.r, text.kind === "res_confirm" ? { confirmed_at: new Date().toISOString() } : { reminded_at: new Date().toISOString() })} />
      )}

      {menu && (
        <Sheet title={`${menu.name}, ${menu.size}`} onClose={() => setMenu(null)}>
          <p className="small" style={{ marginTop: -8 }}>{new Date(menu.starts_at).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{label(menu.table_id) ? `, table ${label(menu.table_id)}` : ""}</p>
          <div className="stack">
            {resIsOpen(menu) && <button className="btn seat" onClick={() => { onSeat(menu); setMenu(null); }}>Seat now</button>}
            {menu.phone && resIsOpen(menu) && menu.sms_consent !== false && <>
              <button className="btn ghost" onClick={() => { setText({ r: menu, kind: "res_confirm" }); setMenu(null); }}>Text confirmation</button>
              <button className="btn ghost" onClick={() => { setText({ r: menu, kind: "res_reminder" }); setMenu(null); }}>Text reminder</button>
            </>}
            {menu.phone && <a className="btn ghost" href={`tel:${menu.phone}`}>Call {fmtPhone(menu.phone)}</a>}
            {menu.status !== "seated" && <button className="btn ghost" onClick={() => { setForm({ r: menu }); setMenu(null); }}>Edit reservation</button>}
            {menu.status === "booked" && <button className="btn ghost" onClick={() => { patch(menu, { status: "arrived" }, `${menu.name} has arrived`); setMenu(null); }}>Mark arrived</button>}
            {resIsOpen(menu) && <>
              <button className="btn ghost" onClick={() => { patch(menu, { status: "cancelled" }, "Reservation cancelled"); setMenu(null); }}>Cancel reservation</button>
              <button className="btn danger" onClick={() => { patch(menu, { status: "noshow" }, "Marked no-show"); setMenu(null); }}>No-show</button>
            </>}
            {!resIsOpen(menu) && menu.status !== "seated" && <button className="btn ghost" onClick={() => { patch(menu, { status: "booked" }, "Reservation restored"); setMenu(null); }}>Restore reservation</button>}
            {isManager && <button className="btn danger" onClick={async () => {
              const { error } = await supabase.from("reservations").delete().eq("id", menu.id);
              setMenu(null); if (error) toast(friendlyError(error)); else { toast("Deleted"); load(); }
            }}>Delete permanently</button>}
          </div>
        </Sheet>
      )}
    </>
  );
}

function ResCard({ r, table, onSeat, onText, onMenu, eventTitle }: { r: Reservation; table?: string; onSeat?: () => void; onText?: () => void; onMenu: () => void; eventTitle?: string }) {
  const mins = (new Date(r.starts_at).getTime() - Date.now()) / 60000;
  const late = resIsOpen(r) && mins < -15;
  return (
    <div className={`party ${late ? "late" : ""}`} style={r.status === "arrived" ? { boxShadow: "inset 3px 0 0 var(--sage)" } : undefined}>
      <div className="row1">
        <div className="res-time">{timeOf(r.starts_at).replace(/ (AM|PM)$/, "")}<small>{timeOf(r.starts_at).slice(-2)} · {r.duration_min}m</small></div>
        <div className="who">
          <div className="name">{r.name}</div>
          <div className="meta">{r.phone ? fmtPhone(r.phone) : "No phone"}{table ? ` · table ${table}` : " · no table yet"}</div>
        </div>
        <div className="size" aria-label={`Party of ${r.size}`}>{r.size}</div>
      </div>
      <div className="tags">
        {late && <span className="tag red">{Math.round(-mins)}m late</span>}
        {r.status === "arrived" && <span className="tag green">Arrived</span>}
        {r.status === "seated" && <span className="tag green">Seated</span>}
        {r.status === "cancelled" && <span className="tag">Cancelled</span>}
        {r.status === "noshow" && <span className="tag red">No-show</span>}
        {eventTitle && <span className="tag pager">{eventTitle}</span>}
        {r.source === "online" && <span className="tag brand">Booked online</span>}
        {r.phone && r.sms_consent === false && <span className="tag">No texts</span>}
        {r.confirmed_at && <span className="tag gold">Confirmation sent</span>}
        {r.reminded_at && <span className="tag gold">Reminder sent</span>}
        {r.tags.map(t => <span className="tag" key={t}>{t}</span>)}
      </div>
      {r.notes && <div className="notes">{r.notes}</div>}
      {onSeat ? (
        <div className="actions">
          {r.phone && r.sms_consent === false
            ? <a className="btn text" href={`tel:${r.phone}`}>Call</a>
            : <button className="btn text" disabled={!r.phone} onClick={onText}>{!r.phone ? "No phone" : r.confirmed_at ? "Remind" : "Confirm"}</button>}
          <button className="btn seat" onClick={onSeat}>Seat</button>
          <button className="btn more" onClick={onMenu} aria-label="More options">⋯</button>
        </div>
      ) : (
        <div className="actions" style={{ gridTemplateColumns: "1fr" }}>
          <button className="btn ghost" onClick={onMenu}>Options</button>
        </div>
      )}
    </div>
  );
}

function ResForm({ business, r, day, tables, existing, onSaved, onClose }: {
  business: Business; r: Reservation | null; day: Date; tables: DiningTable[]; existing: Reservation[];
  onSaved: (r: Reservation, isNew: boolean) => void; onClose: () => void;
}) {
  const start = r ? new Date(r.starts_at) : (() => {
    const d = new Date(day); const now = new Date();
    if (ymd(d) === ymd(now)) { const m = Math.ceil((now.getHours() * 60 + now.getMinutes() + 30) / 15) * 15; d.setHours(Math.floor(m / 60), m % 60, 0, 0); }
    else d.setHours(18, 0, 0, 0);
    return d;
  })();
  const [name, setName] = useState(r?.name || "");
  const [phone, setPhone] = useState(r?.phone ? fmtPhone(r.phone) : "");
  const [consent, setConsent] = useState(Boolean(r?.phone) && r?.sms_consent !== false);
  const [size, setSize] = useState(r?.size || 2);
  const [date, setDate] = useState(ymd(start));
  const [time, setTime] = useState(() => { const t = hm(start); return SLOTS.includes(t) ? t : "18:00"; });
  const [duration, setDuration] = useState(r?.duration_min || business.res_duration_min || 90);
  const [tableId, setTableId] = useState<string>(r?.table_id || "");
  const [notes, setNotes] = useState(r?.notes || "");
  const [tags, setTags] = useState<string[]>(r?.tags || []);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const [y, mo, dd] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const startsAt = new Date(y, mo - 1, dd, hh, mm);
  const clash = tableId && existing.find(x => x.id !== r?.id && x.table_id === tableId && resIsOpen(x) &&
    Math.abs(new Date(x.starts_at).getTime() - startsAt.getTime()) < Math.max(x.duration_min, duration) * 60000);
  const seatable = tables.filter(isSeatable);
  const tableGroups = roomList(business.rooms, seatable).map(r => ({
    room: r, list: seatable.filter(t => roomOf(t) === r).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
  })).filter(g => g.list.length);

  async function submit(e: FormEvent) {
    e.preventDefault(); setErr("");
    if (!name.trim()) return setErr("Add the guest's name.");
    const p = toE164(phone);
    if (p === "invalid") return setErr("That phone number looks short. Use 10 digits, or leave it blank.");
    if (p && !consent && r?.source !== "online") return setErr("Ask the guest if we can text them and check the box, or leave the phone blank.");
    if (isNaN(startsAt.getTime())) return setErr("Choose a date and time.");
    setBusy(true);
    // During an event night's hours? Link it so it counts toward that night's capacity.
    const { data: evs, error: evErr } = await supabase.from("booking_events").select("id, open_time, last_time")
      .eq("business_id", business.id).eq("event_date", date);
    const ev = (evs as { id: string; open_time: string; last_time: string }[] | null)?.find(x => time >= x.open_time.slice(0, 5) && time <= x.last_time.slice(0, 5));
    const row = { name: name.trim(), phone: p, size, starts_at: startsAt.toISOString(), duration_min: duration,
      table_id: tableId || null, notes: notes.trim() || null, tags,
      ...(r && r.sms_consent !== undefined ? { sms_consent: Boolean(p && consent) } : {}),
      ...(evErr ? {} : { event_id: ev?.id ?? null }) };
    const q = r
      ? supabase.from("reservations").update(row).eq("id", r.id).select().single()
      : supabase.from("reservations").insert({ ...row, business_id: business.id }).select().single();
    const { data, error } = await q;
    setBusy(false);
    if (error) return setErr(friendlyError(error));
    onSaved(data as Reservation, !r);
  }

  return (
    <Sheet title={r ? "Edit reservation" : "New reservation"} onClose={onClose}>
      <form onSubmit={submit} autoComplete="off">
        <label className="f" htmlFor="rn">Name</label>
        <input id="rn" className="in" autoFocus={!r} maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="Guest name" />
        <label className="f" htmlFor="rp">Mobile (for confirmation texts)</label>
        <input id="rp" className="in" type="tel" inputMode="tel" placeholder="(360) 555-0123" maxLength={20} value={phone}
          onChange={e => setPhone(e.target.value)} onBlur={() => toE164(phone)?.startsWith("+1") && setPhone(fmtPhone(phone))} />
        {phone.trim() !== "" && <ConsentBox business={business} checked={consent} onChange={setConsent} reservation />}
        <label className="f">Party size</label>
        <Chips options={[1, 2, 3, 4, 5, 6, 7, 8, 10, 12]} value={size} onChange={setSize} />
        <input className="in" style={{ marginTop: 8, maxWidth: 160 }} type="number" min={1} max={99} inputMode="numeric"
          aria-label="Exact party size" value={size} onChange={e => setSize(Math.max(1, Math.min(99, parseInt(e.target.value) || 1)))} />
        <div className="two">
          <div><label className="f" htmlFor="rd">Date</label><input id="rd" className="in" type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} /></div>
          <div><label className="f" htmlFor="rt">Time</label>
            <select id="rt" className="in" value={time} onChange={e => setTime(e.target.value)}>
              {SLOTS.map(s => <option key={s} value={s}>{slotLabel(s)}</option>)}
            </select></div>
        </div>
        <label className="f">Length of stay</label>
        <Chips options={[60, 90, 120, 150, 180]} value={duration} onChange={setDuration} label={v => (v % 60 ? `${Math.floor(v / 60)}h ${v % 60}m` : `${v / 60}h`)} />
        {seatable.length > 0 && <>
          <label className="f" htmlFor="rtab">Table</label>
          <select id="rtab" className="in" value={tableId} onChange={e => setTableId(e.target.value)}>
            <option value="">Assign when they arrive</option>
            {tableGroups.map(g => (
              <optgroup key={g.room} label={g.room}>
                {g.list.map(t => <option key={t.id} value={t.id}>{t.label}, {t.seats} {t.seats === 1 ? "seat" : "seats"}{t.section ? `, ${t.section}` : ""}</option>)}
              </optgroup>
            ))}
          </select>
          {clash && <p className="small" style={{ color: "var(--red)" }}>Table {tables.find(t => t.id === tableId)?.label} is already booked for {clash.name} at {timeOf(clash.starts_at)}.</p>}
        </>}
        <label className="f">Tags</label>
        <MultiChips options={[...TAGS, "Anniversary", "Canela Nights"]} value={tags} onChange={setTags} />
        <label className="f" htmlFor="rnotes">Notes</label>
        <textarea id="rnotes" className="in" maxLength={300} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Allergies, occasion, seating request…" />
        <div className="err">{err}</div>
        <div className="foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : r ? "Save changes" : "Book reservation"}</button>
        </div>
      </form>
    </Sheet>
  );
}
