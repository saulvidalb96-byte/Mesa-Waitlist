import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { useBiz } from "../App";
import { friendlyError, supabase } from "../lib/supabase";
import { missingTable } from "../lib/useHostData";
import type { DiningTable, Shape } from "../lib/types";
import { isSeatable, roomList, roomOf } from "../lib/types";
import { FloorCanvas, ROOM, RoomTabs } from "../components/floor";
import { Chips, Sheet, Spinner, useToast } from "../components/ui";

const PRESETS: { name: string; shape: Shape; seats: number; w: number; h: number }[] = [
  { name: "Round for 2", shape: "round", seats: 2, w: 56, h: 56 },
  { name: "Round for 4", shape: "round", seats: 4, w: 80, h: 80 },
  { name: "Square for 4", shape: "square", seats: 4, w: 76, h: 76 },
  { name: "Long for 6", shape: "rect", seats: 6, w: 140, h: 72 },
  { name: "Long for 8", shape: "rect", seats: 8, w: 180, h: 72 },
  { name: "Booth for 4", shape: "booth", seats: 4, w: 110, h: 60 },
  { name: "Bar counter", shape: "counter", seats: 0, w: 420, h: 44 },
  { name: "Bar seat", shape: "bar", seats: 1, w: 32, h: 32 },
];
const SEAT_SHAPES: Shape[] = ["round", "square", "rect", "booth", "bar"];
const SHAPE_NAMES: Record<Shape, string> = { round: "Round", square: "Square", rect: "Long", booth: "Booth", bar: "Bar seat", counter: "Bar counter" };

export default function FloorEditor() {
  const { business, role, reload } = useBiz();
  const toast = useToast();
  const [tables, setTables] = useState<DiningTable[] | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [rooms, setRooms] = useState<string[]>([]);
  const [room, setRoom] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [needsUpdate, setNeedsUpdate] = useState<"" | "002" | "003">("");
  const [roomSheet, setRoomSheet] = useState<{ mode: "add" | "rename" } | null>(null);

  useEffect(() => {
    supabase.from("dining_tables").select("*").eq("business_id", business.id).then(({ data, error }) => {
      if (error) { if (missingTable(error)) setNeedsUpdate("002"); else toast(friendlyError(error)); setTables([]); return; }
      const ts = (data || []).map(t => ({ ...t, x: Number(t.x), y: Number(t.y), w: Number(t.w), h: Number(t.h) })) as DiningTable[];
      if (ts.length && ts[0].room === undefined) setNeedsUpdate("003");
      if (business.rooms === undefined) setNeedsUpdate(n => n || "003");
      const rs = roomList(business.rooms, ts);
      setTables(ts); setRooms(rs); setRoom(r => (rs.includes(r) ? r : rs[0]));
    });
  }, [business.id, business.rooms, toast]);

  const sections = useMemo(() => [...new Set((tables || []).map(t => t.section).filter(Boolean) as string[])], [tables]);
  if (role === "host") return <Navigate to="/settings" replace />;

  const inRoom = (tables || []).filter(t => roomOf(t) === room);
  const selected = tables?.find(t => t.id === sel) || null;
  const change = (id: string, p: Partial<DiningTable>) => { setTables(ts => ts!.map(t => (t.id === id ? { ...t, ...p } : t))); setDirty(true); };

  function nextLabel(kind: "bar" | "counter" | "table", taken = new Set((tables || []).map(t => t.label))) {
    const prefix = kind === "bar" ? "B" : kind === "counter" ? "Bar " : "";
    if (kind === "counter" && !taken.has("Bar")) return "Bar";
    let i = 1; while (taken.has(`${prefix}${i}`)) i++; return `${prefix}${i}`;
  }

  /** Somewhere visible and empty-ish in the current room. */
  function spot(w: number, h: number) {
    const n = inRoom.length;
    const clamp = (v: number, size: number, max: number) => Math.min(max - size / 2 - 40, Math.max(size / 2 + 40, v));
    return { x: clamp(160 + ((n * 150) % 1200), w, ROOM.w), y: clamp(150 + (Math.floor((n * 150) / 1200) * 160) % 700, h + 70, ROOM.h) };
  }

  function addTable(p: typeof PRESETS[number], from?: DiningTable) {
    const at = from ? { x: Math.min(ROOM.w - p.w / 2 - 20, from.x + from.w + 40), y: from.y } : spot(p.w, p.h);
    const t: DiningTable = {
      id: crypto.randomUUID(), business_id: business.id, room,
      label: nextLabel(p.shape === "bar" ? "bar" : p.shape === "counter" ? "counter" : "table"),
      seats: p.seats, shape: p.shape, section: from?.section ?? null,
      w: p.w, h: p.h, rotation: from?.rotation ?? 0, needs_bussing: false, ...at,
    };
    setTables(ts => [...(ts || []), t]); setSel(t.id); setDirty(true);
  }

  /** Line bar seats up along the guest side of a counter. */
  function addStools(c: DiningTable) {
    const vertical = c.rotation % 180 === 90;
    const len = c.w, count = Math.max(1, Math.floor(len / 52));
    const taken = new Set((tables || []).map(t => t.label));
    const stools: DiningTable[] = [];
    for (let i = 0; i < count; i++) {
      const along = -len / 2 + (len * (i + 0.5)) / count;
      const off = c.h / 2 + 30;
      const label = nextLabel("bar", taken); taken.add(label);
      stools.push({
        id: crypto.randomUUID(), business_id: business.id, room: roomOf(c), label, seats: 1, shape: "bar",
        section: c.section, w: 32, h: 32, rotation: 0, needs_bussing: false,
        x: Math.round(vertical ? c.x + off : c.x + along), y: Math.round(vertical ? c.y + along : c.y + off),
      });
    }
    setTables(ts => [...(ts || []), ...stools]); setDirty(true);
    toast(`Added ${count} bar seats along ${c.label}`);
  }

  function del(id: string) {
    setTables(ts => ts!.filter(t => t.id !== id));
    setRemoved(r => [...r, id]); setSel(null); setDirty(true);
  }

  function submitRoom(name: string) {
    const n = name.trim().slice(0, 30);
    if (!n) return;
    if (rooms.some(r => r.toLowerCase() === n.toLowerCase() && r !== room)) return toast("There's already a room with that name.");
    if (roomSheet?.mode === "add") { setRooms(rs => [...rs, n]); setRoom(n); }
    else {
      setRooms(rs => rs.map(r => (r === room ? n : r)));
      setTables(ts => ts!.map(t => (roomOf(t) === room ? { ...t, room: n } : t)));
      setRoom(n);
    }
    setRoomSheet(null); setDirty(true); setSel(null);
  }
  function deleteRoom() {
    if (inRoom.length) return toast("Move or remove this room's tables first.");
    const rest = rooms.filter(r => r !== room);
    setRooms(rest.length ? rest : ["Dining room"]); setRoom(rest[0] || "Dining room"); setDirty(true);
  }

  async function save() {
    if (!tables) return;
    const labels = tables.map(t => t.label.trim());
    if (labels.some(l => !l)) return toast("Every table needs a name or number.");
    const dup = labels.find((l, i) => labels.indexOf(l) !== i);
    if (dup) return toast(`Two tables are named "${dup}". Give each one its own name.`);
    setSaving(true);
    const rows = tables.map(({ id, label, seats, shape, section, room: r, x, y, w, h, rotation }) =>
      ({ id, business_id: business.id, label: label.trim(), seats, shape, section: section?.trim() || null, room: r || "Dining room", x, y, w, h, rotation }));
    const errs = [
      rows.length ? (await supabase.from("dining_tables").upsert(rows)).error : null,
      removed.length ? (await supabase.from("dining_tables").delete().in("id", removed)).error : null,
      (await supabase.from("businesses").update({ rooms }).eq("id", business.id)).error,
    ].filter(Boolean);
    setSaving(false);
    if (errs.length) {
      const e = errs[0]!;
      return toast(missingTable(e) || /room|counter|check constraint/i.test(e.message) ? "Run update-003-rooms.sql in Supabase first, then save again." : friendlyError(e));
    }
    setRemoved([]); setDirty(false); toast("Floor plan saved");
    reload();
  }

  if (!tables) return <Spinner />;
  return (
    <div className="page" style={{ maxWidth: 1240 }}>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <Link to="/settings" className="btn ghost">{dirty ? "Discard changes" : "Back to settings"}</Link>
        <button className="btn primary" disabled={!dirty || saving} onClick={save}>{saving ? "Saving…" : dirty ? "Save floor plan" : "Saved"}</button>
      </div>
      <h1 style={{ fontSize: 36, margin: "18px 0 2px" }}>Floor plan</h1>
      <p className="small" style={{ marginTop: 0 }}>Choose a room, add tables, then drag them into place. Use + and −, or pinch, to zoom.</p>

      {needsUpdate === "002" ? (
        <div className="banner">Run <b>update-002-floor-and-reservations.sql</b> in Supabase's SQL Editor first, then reload this page.</div>
      ) : <>
        {needsUpdate === "003" && <div className="banner" style={{ marginBottom: 12 }}>To use more than one room and bar counters, run <b>update-003-rooms.sql</b> in Supabase's SQL Editor, then reload this page.</div>}
        <div className="row" style={{ flexWrap: "wrap", gap: 6, alignItems: "flex-start" }}>
          <RoomTabs rooms={rooms} room={room} onChange={r => { setRoom(r); setSel(null); }}
            counts={Object.fromEntries(rooms.map(r => [r, String(tables.filter(t => roomOf(t) === r && isSeatable(t)).length || "")]))} />
          <div className="rooms">
            <button className="add" type="button" disabled={needsUpdate === "003"} onClick={() => setRoomSheet({ mode: "add" })}>+ Add room</button>
            <button type="button" disabled={needsUpdate === "003"} onClick={() => setRoomSheet({ mode: "rename" })}>Rename</button>
            {rooms.length > 1 && <button type="button" onClick={deleteRoom}>Delete room</button>}
          </div>
        </div>

        <div className="editor">
          <div>
            <div className="palette" style={{ marginBottom: 12 }}>
              {PRESETS.map(p => <button key={p.name} className="btn ghost sm" disabled={p.shape === "counter" && needsUpdate === "003"} onClick={() => addTable(p)}>+ {p.name}</button>)}
            </div>
            <div className="floor-wrap">
              <FloorCanvas tables={inRoom} editable selectedId={sel} onSelect={setSel} fitKey={room}
                onMove={(id, x, y) => change(id, { x, y })} />
            </div>
            <p className="small">{room}: {inRoom.filter(isSeatable).length} tables, {inRoom.reduce((n, t) => n + t.seats, 0)} seats</p>
          </div>

          <div className="card" style={{ marginTop: 0 }}>
            {!selected ? (
              <p className="small" style={{ margin: 0 }}>Tap a table on the plan to edit it.</p>
            ) : <>
              <h3>{isSeatable(selected) ? `Table ${selected.label || "…"}` : selected.label || "Bar counter"}</h3>
              <label className="f" htmlFor="tl">Name or number</label>
              <input id="tl" className="in" maxLength={12} value={selected.label} onChange={e => change(selected.id, { label: e.target.value })} />

              {isSeatable(selected) ? <>
                <label className="f">Seats</label>
                <div className="stepper">
                  <button aria-label="Fewer seats" onClick={() => change(selected.id, { seats: Math.max(1, selected.seats - 1) })}>−</button>
                  <b>{selected.seats}</b>
                  <button aria-label="More seats" onClick={() => change(selected.id, { seats: Math.min(40, selected.seats + 1) })}>+</button>
                </div>
                <label className="f">Shape</label>
                <Chips options={SEAT_SHAPES} value={selected.shape} label={s => SHAPE_NAMES[s]}
                  onChange={s => change(selected.id, s === "round" || s === "square" || s === "bar"
                    ? { shape: s, h: selected.w > 120 ? 80 : selected.w, w: selected.w > 120 ? 80 : selected.w }
                    : { shape: s })} />
              </> : (
                <button className="btn primary block" style={{ marginTop: 14 }} onClick={() => addStools(selected)}>Add bar seats along this counter</button>
              )}

              <label className="f">{selected.shape === "counter" ? "Length and depth" : "Size"}</label>
              <div className="two">
                <div className="stepper"><button aria-label="Narrower" onClick={() => change(selected.id, { w: Math.max(24, selected.w - (selected.shape === "counter" ? 40 : 10)), ...(selected.shape === "round" || selected.shape === "square" ? { h: Math.max(24, selected.h - 10) } : {}) })}>−</button><b>{selected.w}</b><button aria-label="Wider" onClick={() => change(selected.id, { w: Math.min(1200, selected.w + (selected.shape === "counter" ? 40 : 10)), ...(selected.shape === "round" || selected.shape === "square" ? { h: Math.min(400, selected.h + 10) } : {}) })}>+</button></div>
                {selected.shape !== "round" && selected.shape !== "square" && selected.shape !== "bar" &&
                  <div className="stepper"><button aria-label="Shallower" onClick={() => change(selected.id, { h: Math.max(24, selected.h - 10) })}>−</button><b>{selected.h}</b><button aria-label="Deeper" onClick={() => change(selected.id, { h: Math.min(400, selected.h + 10) })}>+</button></div>}
              </div>
              <label className="f">Turn</label>
              <Chips options={[0, 45, 90, 135]} value={selected.rotation} label={v => `${v}°`} onChange={v => change(selected.id, { rotation: v })} />
              {rooms.length > 1 && <>
                <label className="f" htmlFor="tr">Room</label>
                <select id="tr" className="in" value={roomOf(selected)} onChange={e => { change(selected.id, { room: e.target.value }); setSel(null); toast(`Moved to ${e.target.value}`); }}>
                  {rooms.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </>}
              {isSeatable(selected) && <>
                <label className="f" htmlFor="ts">Section</label>
                <input id="ts" className="in" list="sections" maxLength={30} placeholder="Window, Server A…" value={selected.section || ""}
                  onChange={e => change(selected.id, { section: e.target.value })} />
                <datalist id="sections">{sections.map(s => <option key={s} value={s} />)}</datalist>
              </>}
              <div className="two" style={{ marginTop: 18 }}>
                <button className="btn ghost" onClick={() => addTable({ name: "", shape: selected.shape, seats: selected.seats, w: selected.w, h: selected.h }, selected)}>Duplicate</button>
                <button className="btn danger" onClick={() => del(selected.id)}>Remove</button>
              </div>
            </>}
          </div>
        </div>
      </>}

      {roomSheet && <RoomSheet mode={roomSheet.mode} current={room} onClose={() => setRoomSheet(null)} onSubmit={submitRoom} />}
    </div>
  );
}

function RoomSheet({ mode, current, onSubmit, onClose }: { mode: "add" | "rename"; current: string; onSubmit: (n: string) => void; onClose: () => void }) {
  const [name, setName] = useState(mode === "rename" ? current : "");
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(name); };
  return (
    <Sheet title={mode === "add" ? "Add a room" : `Rename ${current}`} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="f" htmlFor="rn">Room name</label>
        <input id="rn" className="in" autoFocus maxLength={30} value={name} onChange={e => setName(e.target.value)} placeholder="Bar, Patio, Private room…" />
        {mode === "add" && <div className="chips" style={{ marginTop: 10 }}>
          {["Bar", "Patio", "Private room", "Lounge"].map(s => <button key={s} type="button" className="chip" onClick={() => setName(s)}>{s}</button>)}
        </div>}
        <div className="foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim()}>{mode === "add" ? "Add room" : "Rename room"}</button>
        </div>
      </form>
    </Sheet>
  );
}
