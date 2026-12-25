import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useBiz } from "../App";
import { friendlyError, supabase } from "../lib/supabase";
import type { DiningTable, Party, Reservation, Status } from "../lib/types";
import { isActive, isSeatable, resIsOpen, roomList, roomOf, partyTables } from "../lib/types";
import { fmtDur, fmtPhone, startOfTodayISO } from "../lib/format";
import { sendReviewSms, sendSms, smsEnabled } from "../lib/api";
import { useHostData } from "../lib/useHostData";
import { PartyCard, PartyForm, PartyInput, partyText, reviewText, TextSheet } from "../components/party";
import { FloorCanvas, Legend, RoomTabs, TablePicker, tableStates } from "../components/floor";
import { Chips, Sheet, Spinner, useTick, useToast } from "../components/ui";
import ReservationsView from "./Reservations";

type View = "waitlist" | "floor" | "reservations";
type Tab = "active" | "seated" | "removed";

export default function Board() {
  const { business, role } = useBiz();
  const toast = useToast();
  useTick(30000);
  const d = useHostData(business.id);
  const { parties, tables, todayRes } = d;

  const [view, setView] = useState<View>(() => (sessionStorage.getItem("mesa.view") as View) || "waitlist");
  const go = (v: View) => { setView(v); try { sessionStorage.setItem("mesa.view", v); } catch { /* */ } };
  const [tab, setTab] = useState<Tab>("active");
  const [form, setForm] = useState<{ party: Party | null } | null>(null);
  const [menu, setMenu] = useState<Party | null>(null);
  const [text, setText] = useState<{ party: Party; kind: "ready" | "added" } | null>(null);
  // Pagers: on once update-007 adds the column (probe once; older databases just hide the option).
  const [pagersOn, setPagersOn] = useState(false);
  const [combineOn, setCombineOn] = useState(false);   // update-008 adds joined tables
  useEffect(() => {
    supabase.from("parties").select("pager").limit(1).then(({ error }) => setPagersOn(!error));
    supabase.from("parties").select("joined_table_ids").limit(1).then(({ error }) => setCombineOn(!error));
  }, []);
  const tableFields = (ids: string[]) => ({ table_id: ids[0] ?? null, ...(combineOn ? { joined_table_ids: ids.slice(1) } : {}) });
  const [review, setReview] = useState<{ party: Party; token: string } | null>(null);
  const reviewsOn = business.sms_review !== undefined;
  const [pick, setPick] = useState<{ party?: Party; reservation?: Reservation; moving?: boolean; preset?: string[]; walkIn?: { size: number; name: string }; combineOnly?: boolean } | null>(null);
  const [tableSheet, setTableSheet] = useState<DiningTable | null>(null);
  const [walkIn, setWalkIn] = useState<{ ids: string[]; size?: number; name?: string; chooser?: boolean } | null>(null);
  const isManager = role === "owner" || role === "manager";
  const rooms = useMemo(() => roomList(business.rooms, tables), [business.rooms, tables]);
  const [room, setRoom] = useState<string>(() => sessionStorage.getItem("mesa.room") || "");
  const curRoom = rooms.includes(room) ? room : rooms[0];
  const pickRoom = (r: string) => { setRoom(r); try { sessionStorage.setItem("mesa.room", r); } catch { /* */ } };
  const roomTables = tables.filter(t => roomOf(t) === curRoom);

  const info = useMemo(() => tableStates(tables, parties || [], todayRes), [tables, parties, todayRes]);
  const tableLabel = (id?: string | null) => tables.find(t => t.id === id)?.label || null;
  /** "4" or "4+5+6" for combined tables. */
  const tablesLabel = (ids: string[]) => ids.map(tableLabel).filter(Boolean).join("+") || null;
  const atTables = (ids: string[]) => (ids.length ? ` at table${ids.length > 1 ? "s" : ""} ${tablesLabel(ids)}` : "");

  /* ---------- actions ---------- */
  async function update(p: Party, patch: Partial<Party>, msg?: string) {
    const { data, error } = await supabase.from("parties").update(patch).eq("id", p.id).select().single();
    if (error) { toast(friendlyError(error)); return false; }
    d.upsertParty(data as Party);
    if (msg) toast(msg);
    return true;
  }
  async function add(v: PartyInput) {
    const { data, error } = await supabase.from("parties").insert({ ...v, business_id: business.id }).select().single();
    if (error) { toast(friendlyError(error)); return false; }
    d.upsertParty(data as Party);
    toast(`${v.name} added, party of ${v.size}`);
    return true;
  }
  async function remove(p: Party) {
    const { error } = await supabase.from("parties").delete().eq("id", p.id);
    if (error) return toast(friendlyError(error));
    d.setParties(ps => ps?.filter(x => x.id !== p.id) || ps);
    toast("Deleted");
  }
  /** Table is bussed. askReview=false when we're seating someone right onto it. */
  async function readyTable(id: string | null, askForReview = true) {
    const t = tables.find(x => x.id === id);
    if (t?.needs_bussing) {
      await supabase.from("dining_tables").update({ needs_bussing: false }).eq("id", t.id);
      d.upsertTable({ ...t, needs_bussing: false });
      if (askForReview) reviewAfterBussing(t.id);
    }
  }
  /** Table just got bussed: the party that last ate there gets the review text (per Settings). */
  async function reviewAfterBussing(tableId: string) {
    const mode = business.review_trigger || "prompt";
    if (!reviewsOn || mode === "off") return;
    const recent = Date.now() - 4 * 3600 * 1000;
    const p = (parties || [])
      .filter(x => partyTables(x).includes(tableId) && x.status === "seated" && x.cleared_at && x.phone && !x.review_asked_at
        && new Date(x.cleared_at).getTime() > recent)
      .sort((a, b) => new Date(b.cleared_at!).getTime() - new Date(a.cleared_at!).getTime())[0];
    if (!p) return;
    if (mode === "auto" && await smsEnabled()) {
      const { data: token, error } = await supabase.rpc("request_feedback", { p_party: p.id });
      if (!error && token) {
        try {
          await sendReviewSms(p.id);
          d.upsertParty({ ...p, review_asked_at: new Date().toISOString() });
          return toast(`Review text sent to ${p.name.split(" ")[0]}`);
        } catch { /* fall through: let the host send it */ }
      }
    }
    askReview(p);
  }
  async function buzz(p: Party) {
    if (p.pager == null) return;
    await update(p, { status: "notified", notified_at: new Date().toISOString() },
      `Press ${p.pager} on the pager base to buzz ${p.name.split(" ")[0]}`);
  }
  async function seatParty(p: Party, ids: string[]) {
    const ok = await update(p, { status: "seated", ...(tables.length ? tableFields(ids) : {}) } as Partial<Party>,
      `${p.name} seated${atTables(ids)}${p.pager ? `. Collect pager ${p.pager}` : ""}`);
    if (ok) ids.forEach(id => readyTable(id, false));
  }
  async function moveParty(p: Party, ids: string[]) {
    if (await update(p, tableFields(ids) as Partial<Party>, ids.length ? `Moved${atTables(ids)}` : "Table removed"))
      ids.forEach(id => readyTable(id, false));
  }
  async function clearTable(p: Party) {
    const ts = partyTables(p).map(id => tables.find(x => x.id === id)).filter(Boolean) as DiningTable[];
    await update(p, { cleared_at: new Date().toISOString() } as Partial<Party>,
      ts.length > 1 ? `Tables ${ts.map(t => t.label).join("+")} cleared` : `Table ${ts[0]?.label || ""} cleared`);
    if (ts.length) {
      await supabase.from("dining_tables").update({ needs_bussing: true }).in("id", ts.map(t => t.id));
      ts.forEach(t => d.upsertTable({ ...t, needs_bussing: true }));
    }
  }
  async function askReview(p: Party) {
    const { data, error } = await supabase.rpc("request_feedback", { p_party: p.id });
    if (error || !data) return toast(error ? friendlyError(error) : "Couldn't make the review link. Try again.");
    setReview({ party: p, token: data as string });
  }
  async function seatReservation(r: Reservation, ids: string[]) {
    const tableId = ids[0] ?? null;
    const { data, error } = await supabase.from("parties").insert({
      business_id: business.id, name: r.name, phone: r.phone, size: r.size, notes: r.notes, tags: r.tags,
      status: "seated", source: "reservation", ...tableFields(ids), reservation_id: r.id,
    }).select().single();
    if (error) return toast(friendlyError(error));
    d.upsertParty(data as Party);
    const { error: e2 } = await supabase.from("reservations").update({ status: "seated", party_id: (data as Party).id, table_id: tableId }).eq("id", r.id);
    if (e2) toast(friendlyError(e2)); else toast(`${r.name} seated${atTables(ids)}`);
    ids.forEach(id => readyTable(id, false));
    d.reload();
  }
  async function seatWalkIn(ids: string[], size: number, name: string) {
    const { data, error } = await supabase.from("parties").insert({
      business_id: business.id, name: name.trim() || "Walk-in", size, status: "seated", ...tableFields(ids),
    }).select().single();
    if (error) return toast(friendlyError(error));
    d.upsertParty(data as Party); ids.forEach(id => readyTable(id, false));
    toast(`${name.trim() || "Walk-in"} seated${atTables(ids)}`);
  }

  /** Seat button: choose a table first if the floor plan is set up. */
  /** Tapped a table, then a party: too big for it? Open the picker in combine mode with this table already picked. */
  const startSeatAt = (p: Party, t: DiningTable) =>
    (combineOn && p.size > t.seats ? setPick({ party: p, preset: [t.id] }) : seatParty(p, [t.id]));
  const startResAt = (r: Reservation, t: DiningTable) =>
    (combineOn && r.size > t.seats ? setPick({ reservation: r, preset: [t.id] }) : seatReservation(r, [t.id]));
  const startSeat = (p: Party) => (seatable.length ? setPick({ party: p }) : seatParty(p, []));

  /* ---------- views ---------- */
  const today = startOfTodayISO();
  const { active, seated, removed, avgWait, guests } = useMemo(() => {
    const ps = parties || [];
    const active = ps.filter(isActive).sort((a, b) => a.added_at.localeCompare(b.added_at));
    const seated = ps.filter(p => p.status === "seated" && ((p.seated_at || "") >= today || (p.table_id && !p.cleared_at)))
      .sort((a, b) => (b.seated_at || "").localeCompare(a.seated_at || ""));
    const removed = ps.filter(p => (p.status === "cancelled" || p.status === "noshow") && (p.removed_at || p.added_at) >= today)
      .sort((a, b) => (b.removed_at || "").localeCompare(a.removed_at || ""));
    const waits = seated.filter(p => p.source !== "reservation" && (p.seated_at || "") >= today)
      .map(p => (new Date(p.seated_at!).getTime() - new Date(p.added_at).getTime()) / 60000).filter(m => m > 0.5);
    const avgWait = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null;
    return { active, seated, removed, avgWait, guests: active.reduce((n, p) => n + p.size, 0) };
  }, [parties, today]);

  const seatable = tables.filter(isSeatable);
  const openTables = seatable.filter(t => info[t.id]?.state === "open").length;
  const openByRoom = Object.fromEntries(rooms.map(r => {
    const ts = seatable.filter(t => roomOf(t) === r);
    return [r, ts.length ? `${ts.filter(t => info[t.id]?.state === "open").length}/${ts.length}` : ""];
  }));
  const upcoming = todayRes.filter(r => resIsOpen(r) && new Date(r.starts_at).getTime() > Date.now() - 30 * 60000).length;
  const rows = tab === "active" ? active : tab === "seated" ? seated : removed;

  return (
    <>
      <header className="top">
        <div className="top-row">
          <div>
            <h1>{business.name}</h1>
            <small>{new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</small>
          </div>
          <div className="top-links">
            {isManager && <Link to="/insights" className="top-link">Insights</Link>}
            <Link to="/settings" className="icon-btn" aria-label="Settings">⚙︎</Link>
          </div>
        </div>
        <div className="stats">
          <div className="stat"><b>{active.length}</b><span>{active.length === 1 ? "party" : "parties"} waiting</span></div>
          <div className="stat"><b>{guests}</b><span>guests</span></div>
          {seatable.length > 0
            ? <div className="stat"><b>{openTables}</b><span>of {seatable.length} tables open</span></div>
            : <div className="stat"><b>{avgWait == null ? "–" : fmtDur(avgWait)}</b><span>avg wait</span></div>}
        </div>
        <nav className="views" aria-label="Host views">
          <button className={view === "waitlist" ? "on" : ""} onClick={() => go("waitlist")}>Waitlist{active.length ? <span className="count">{active.length}</span> : null}</button>
          <button className={view === "floor" ? "on" : ""} onClick={() => go("floor")}>Floor</button>
          <button className={view === "reservations" ? "on" : ""} onClick={() => go("reservations")}>Reservations{upcoming ? <span className="count">{upcoming}</span> : null}</button>
        </nav>
      </header>

      {!d.live && <div className="banner-wrap"><div className="banner">Reconnecting. The list refreshes every minute until it's back.</div></div>}
      {d.needsUpdate && view !== "waitlist" && (
        <div className="banner-wrap"><div className="banner">
          Floor plans and reservations need a one-time database update. In Supabase, open SQL Editor, run <b>supabase/update-002-floor-and-reservations.sql</b> from your GitHub repository, then refresh this page.
        </div></div>
      )}

      {/* ---------- WAITLIST ---------- */}
      {view === "waitlist" && <>
        <div className="tabs" role="tablist">
          {(["active", "seated", "removed"] as Tab[]).map(t => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              {{ active: "Waiting", seated: "Seated", removed: "Removed" }[t]}
              {(t === "active" ? active : t === "seated" ? seated : removed).length ? ` ${(t === "active" ? active : t === "seated" ? seated : removed).length}` : ""}
            </button>
          ))}
        </div>
        <main className="wrap">
          {!parties ? <Spinner /> : rows.length === 0 ? (
            tab === "active"
              ? <div className="empty"><div className="big">No one is waiting</div>Tap Add party when guests arrive.</div>
              : <div className="empty">Nothing here yet today.</div>
          ) : (
            <div className="list">
              {rows.map((p, i) => (
                <PartyCard key={p.id} p={p} index={i} canWrite tableLabel={tablesLabel(partyTables(p))}
                  onText={() => (p.pager != null ? buzz(p) : setText({ party: p, kind: "ready" }))}
                  onSeat={() => startSeat(p)}
                  onClear={() => clearTable(p)}
                  onReview={reviewsOn ? () => askReview(p) : undefined}
                  onRestore={() => update(p, { status: "waiting" as Status }, `${p.name} is back on the list`).then(ok => ok && setTab("active"))}
                  onMenu={() => setMenu(p)} />
              ))}
            </div>
          )}
        </main>
        <button className="fab" onClick={() => setForm({ party: null })}><span>+</span> Add party</button>
      </>}

      {/* ---------- FLOOR ---------- */}
      {view === "floor" && (
        <main className="wrap" style={{ paddingTop: 18 }}>
          {!d.needsUpdate && tables.length === 0 ? (
            <div className="empty">
              <div className="big">Your floor plan is empty</div>
              {isManager
                ? <>Lay out your dining room once and it shows here live.<br /><Link to="/settings/floor" className="btn primary" style={{ display: "inline-flex", marginTop: 16 }}>Set up floor plan</Link></>
                : "Ask a manager to set up the floor plan in Settings."}
            </div>
          ) : tables.length > 0 && <>
            {rooms.length > 1 && <RoomTabs rooms={rooms} room={curRoom} onChange={pickRoom} counts={openByRoom} />}
            <div className="floor-wrap">
              {roomTables.length
                ? <FloorCanvas tables={roomTables} info={info} fitKey={curRoom} onSelect={id => { const t = tables.find(x => x.id === id); if (t) setTableSheet(t); }} />
                : <div className="empty">No tables in {curRoom} yet.{isManager && <><br /><Link to="/settings/floor" className="linkish">Add some in the floor plan editor</Link></>}</div>}
            </div>
            <Legend />
          </>}
        </main>
      )}

      {/* ---------- RESERVATIONS ---------- */}
      {view === "reservations" && !d.needsUpdate && (
        <ReservationsView tables={tables} onSeat={r => (seatable.length ? setPick({ reservation: r }) : seatReservation(r, []))} />
      )}

      {/* ---------- sheets ---------- */}
      {form && (
        <PartyForm business={business} party={form.party} onClose={() => setForm(null)}
          pagersOn={pagersOn} pagersOut={new Map(active.filter(p => p.pager != null).map(p => [p.pager as number, { id: p.id, name: p.name }]))}
          onSave={v => (form.party ? update(form.party, v, "Saved") : add(v))} />
      )}

      {text && text.party.phone && (
        <TextSheet title={text.kind === "ready" ? "Table ready" : "On the list"} toName={text.party.name} phone={text.party.phone}
          body={partyText(business, text.party, text.kind)} onClose={() => setText(null)}
          send={() => sendSms(text.party.id, text.kind)}
          onManual={() => text.kind === "ready" && update(text.party, { status: "notified", notified_at: new Date().toISOString() })} />
      )}

      {review && review.party.phone && (
        <TextSheet title="Ask for a review" toName={review.party.name} phone={review.party.phone}
          body={reviewText(business, review.party, review.token)} onClose={() => setReview(null)}
          send={async () => { await sendReviewSms(review.party.id); d.upsertParty({ ...review.party, review_asked_at: new Date().toISOString() }); }}
          onManual={() => update(review.party, { review_asked_at: new Date().toISOString() } as Partial<Party>)} />
      )}

      {pick && (
        <TablePicker
          title={pick.combineOnly ? "Combine tables" : pick.walkIn ? `Seat ${pick.walkIn.name.trim() || "walk-in"}, ${pick.walkIn.size}`
            : pick.moving ? `Move ${pick.party?.name}` : `Seat ${pick.party?.name || pick.reservation?.name}`}
          size={pick.combineOnly ? 0 : pick.walkIn?.size || pick.party?.size || pick.reservation?.size || 2} tables={tables} info={info} rooms={business.rooms}
          actionLabel={pick.combineOnly ? l => `Next: who's sitting at ${l}` : undefined}
          suggested={pick.reservation?.table_id}
          canCombine={combineOn} preset={pick.preset}
          onClose={() => setPick(null)}
          onPick={ids => {
            const p = pick; setPick(null);
            if (p.combineOnly) setWalkIn({ ids, chooser: true });
            else if (p.walkIn) seatWalkIn(ids, p.walkIn.size, p.walkIn.name);
            else if (p.reservation) seatReservation(p.reservation, ids);
            else if (p.party && p.moving) moveParty(p.party, ids);
            else if (p.party) seatParty(p.party, ids);
          }} />
      )}

      {tableSheet && (() => {
        const t = tables.find(x => x.id === tableSheet.id) || tableSheet;
        const st = info[t.id] || { state: "open" };
        const party = (st as { party?: Party }).party;
        const resToday = todayRes.filter(r => r.table_id === t.id && resIsOpen(r));
        const close = () => setTableSheet(null);
        return (
          <Sheet title={`Table ${t.label}`} onClose={close}>
            <p className="small" style={{ marginTop: -8 }}>{t.seats} seats, {roomOf(t)}{t.section ? `, ${t.section}` : ""}</p>
            {party && <div className="card" style={{ marginTop: 8 }}>
              <div className="serif" style={{ fontSize: 24 }}>{party.name}</div>
              <div className="small">Party of {party.size} · seated {fmtDur(Math.floor((Date.now() - new Date(party.seated_at!).getTime()) / 60000))} ago{party.phone ? ` · ${fmtPhone(party.phone)}` : ""}</div>
              {party.notes && <div className="notes" style={{ marginTop: 10 }}>{party.notes}</div>}
            </div>}
            {resToday.length > 0 && <>
              <label className="f">Reserved today</label>
              {resToday.map(r => (
                <div key={r.id} className="member">
                  <div><b style={{ fontWeight: 500 }}>{new Date(r.starts_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</b> · {r.name}, {r.size}</div>
                  {!party && <button className="btn seat sm" onClick={() => { close(); startResAt(r, t); }}>Seat</button>}
                </div>
              ))}
            </>}
            <div className="stack" style={{ marginTop: 16 }}>
              {party && <>
                <button className="btn primary" onClick={() => { close(); clearTable(party); }}>Clear table</button>
                <button className="btn ghost" onClick={() => { close(); setPick({ party, moving: true }); }}>Move to another table</button>
              </>}
              {!party && st.state === "bussing" && <button className="btn primary" onClick={() => { close(); readyTable(t.id); toast(`Table ${t.label} is ready`); }}>Mark table ready</button>}
              {!party && <>
                <button className="btn primary" onClick={() => { close(); setWalkIn({ ids: [t.id] }); }}>Seat a walk-in</button>
                {combineOn && <button className="btn ghost" onClick={() => { close(); setPick({ combineOnly: true, preset: [t.id] }); }}>Combine with other tables</button>}
                <label className="f" style={{ marginTop: 4 }}>Seat from the waitlist</label>
                {active.length === 0 && <p className="small">No one is waiting.</p>}
                {active.slice(0, 6).map(p => (
                  <button key={p.id} className="btn ghost" onClick={() => { close(); startSeatAt(p, t); }}>
                    {p.name}, {p.size}{p.size > t.seats ? " (larger than table)" : ""}
                  </button>
                ))}
              </>}
            </div>
          </Sheet>
        );
      })()}

      {walkIn && (
        <WalkInSheet tables={walkIn.ids.map(id => tables.find(t => t.id === id)).filter(Boolean) as DiningTable[]}
          size0={walkIn.size} name0={walkIn.name} canCombine={combineOn}
          waitlist={walkIn.chooser ? active : undefined}
          onClose={() => setWalkIn(null)}
          onSeat={(size, name) => { const w = walkIn; setWalkIn(null); seatWalkIn(w.ids, size, name); }}
          onSeatParty={p => { const w = walkIn; setWalkIn(null); seatParty(p, w.ids); }}
          onCombine={(size, name) => { const w = walkIn; setWalkIn(null); setPick({ walkIn: { size, name }, preset: w.ids }); }} />
      )}

      {menu && (
        <Sheet title={`${menu.name}, ${menu.size}`} onClose={() => setMenu(null)}>
          <div className="stack">
            {menu.phone && <>
              {isActive(menu) && <button className="btn ghost" onClick={() => { setText({ party: menu, kind: "added" }); setMenu(null); }}>Text "you're on the list"</button>}
              {reviewsOn && menu.status === "seated" && <button className="btn ghost" onClick={() => { askReview(menu); setMenu(null); }}>{menu.review_asked_at ? "Ask for a review again" : "Ask for a review"}</button>}
              <a className="btn ghost" href={`tel:${menu.phone}`}>Call {fmtPhone(menu.phone)}</a>
            </>}
            <button className="btn ghost" onClick={() => { setForm({ party: menu }); setMenu(null); }}>Edit party</button>
            {menu.status === "seated" && seatable.length > 0 && !menu.cleared_at &&
              <button className="btn ghost" onClick={() => { setPick({ party: menu, moving: true }); setMenu(null); }}>{menu.table_id ? "Move to another table" : "Assign a table"}</button>}
            {isActive(menu) && <>
              <button className="btn ghost" onClick={() => { update(menu, { status: "cancelled" }, menu.pager ? `Removed. Collect pager ${menu.pager}` : "Removed from waitlist"); setMenu(null); }}>Left or cancelled</button>
              <button className="btn danger" onClick={() => { update(menu, { status: "noshow" }, menu.pager ? `Marked no-show. Collect pager ${menu.pager}` : "Marked no-show"); setMenu(null); }}>No-show</button>
            </>}
            {menu.status === "seated" && <button className="btn ghost" onClick={() => { update(menu, { status: "waiting" as Status }, `${menu.name} is back on the list`); setMenu(null); }}>Back to waitlist</button>}
            {isManager && <button className="btn danger" onClick={() => { remove(menu); setMenu(null); }}>Delete permanently</button>}
          </div>
        </Sheet>
      )}
    </>
  );
}

function WalkInSheet({ tables, size0, name0, canCombine, waitlist, onSeat, onSeatParty, onCombine, onClose }: {
  tables: DiningTable[]; size0?: number; name0?: string; canCombine: boolean;
  waitlist?: Party[];                                   // after combining: also offer waiting parties
  onSeat: (size: number, name: string) => void; onSeatParty: (p: Party) => void;
  onCombine: (size: number, name: string) => void; onClose: () => void;
}) {
  const seats = tables.reduce((n, t) => n + t.seats, 0);
  const labels = tables.map(t => t.label).join("+");
  const [size, setSize] = useState(size0 || Math.min(Math.max(seats, 1), tables.length > 1 ? seats : 4));
  const [name, setName] = useState(name0 || "");
  const sizes = Array.from({ length: Math.max(12, Math.min(40, seats + 4)) }, (_, i) => i + 1);
  const tooBig = size > seats;
  return (
    <Sheet title={tables.length > 1 ? `Tables ${labels}` : `Walk-in at table ${labels}`} onClose={onClose}>
      <p className="small" style={{ marginTop: -8 }}>{seats} seats{tables.length > 1 ? " combined" : ""}</p>
      {waitlist && waitlist.length > 0 && <>
        <label className="f">Seat from the waitlist</label>
        <div className="stack">
          {waitlist.slice(0, 6).map(p => (
            <button key={p.id} type="button" className="btn ghost" onClick={() => onSeatParty(p)}>{p.name}, {p.size}{p.size > seats ? " (larger than these tables)" : ""}</button>
          ))}
        </div>
        <label className="f" style={{ marginTop: 18 }}>Or seat a walk-in</label>
      </>}
      <label className="f" htmlFor="wn">Name (optional)</label>
      <input id="wn" className="in" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="Walk-in" />
      <label className="f">Party size</label>
      <Chips options={sizes} value={size} onChange={setSize} />
      {tooBig && <div className="notes" style={{ marginTop: 10 }}>
        That's more than {seats} seats.{canCombine ? " Push more tables together?" : ""}
        {canCombine && <button type="button" className="btn ghost block" style={{ marginTop: 8 }} onClick={() => onCombine(size, name)}>Combine with more tables</button>}
      </div>}
      <div className="foot">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={() => onSeat(size, name)}>Seat at table{tables.length > 1 ? "s" : ""} {labels}</button>
      </div>
    </Sheet>
  );
}
