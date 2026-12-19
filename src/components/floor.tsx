import { PointerEvent as RPointerEvent, WheelEvent as RWheelEvent, useEffect, useMemo, useRef, useState } from "react";
import type { DiningTable, Party, Reservation } from "../lib/types";
import { isSeatable, partyTables, resIsOpen, roomOf, roomList } from "../lib/types";
import { fmtDur, minutesSince } from "../lib/format";
import { Sheet } from "./ui";

/** Each room is drawn in a 1600 × 1000 space; the view zooms and pans within it. */
export const ROOM = { w: 1600, h: 1000 };
const RATIO = ROOM.w / ROOM.h;
const GRID = 10;
const MIN_W = 320;           // most zoomed in
const MARGIN = 40;           // space kept around tables when fitting

export type TableState = "open" | "seated" | "reserved" | "bussing";
export interface TableInfo { state: TableState; line1?: string; line2?: string; late?: boolean; group?: string[] }

/* ---------- live status of every table ---------- */
export function tableStates(tables: DiningTable[], parties: Party[], reservations: Reservation[], now = Date.now()) {
  const out: Record<string, TableInfo & { party?: Party; reservation?: Reservation }> = {};
  const dayAgo = now - 12 * 3600_000;
  for (const t of tables) {
    if (!isSeatable(t)) continue;
    const party = parties.find(p => partyTables(p).includes(t.id) && p.status === "seated" && !p.cleared_at
      && p.seated_at && new Date(p.seated_at).getTime() > dayAgo);
    if (party) {
      const m = minutesSince(party.seated_at, now);
      const group = partyTables(party);
      out[t.id] = { state: "seated", party, line1: firstName(party.name), line2: `${party.size} · ${fmtDur(m)}`, late: m > 120,
        ...(group.length > 1 ? { group } : {}) };
      continue;
    }
    if (t.needs_bussing) { out[t.id] = { state: "bussing", line1: "Bussing", line2: "" }; continue; }
    const res = reservations
      .filter(r => r.table_id === t.id && resIsOpen(r))
      .map(r => ({ r, mins: (new Date(r.starts_at).getTime() - now) / 60000 }))
      .filter(x => x.mins > -45 && x.mins < 90)
      .sort((a, b) => a.mins - b.mins)[0];
    if (res) {
      out[t.id] = { state: "reserved", reservation: res.r, line1: firstName(res.r.name),
        line2: new Date(res.r.starts_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) };
      continue;
    }
    out[t.id] = { state: "open" };
  }
  return out;
}
const firstName = (n: string) => { const f = n.trim().split(/\s+/)[0] || n; return f.length > 10 ? f.slice(0, 9) + "…" : f; };

/* ---------- chairs around a table ---------- */
function chairs(t: DiningTable): { x: number; y: number; r: number }[] {
  const n = t.seats, hw = t.w / 2, hh = t.h / 2, out: { x: number; y: number; r: number }[] = [];
  if (t.shape === "bar" || t.shape === "booth" || t.shape === "counter") return out;
  if (t.shape === "round") {
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n - Math.PI / 2;
      out.push({ x: Math.cos(a) * (hw + 9), y: Math.sin(a) * (hh + 9), r: (a * 180) / Math.PI + 90 });
    }
    return out;
  }
  if (t.shape === "square" && n === 4) {
    return [{ x: 0, y: -hh - 9, r: 0 }, { x: hw + 9, y: 0, r: 90 }, { x: 0, y: hh + 9, r: 180 }, { x: -hw - 9, y: 0, r: 270 }];
  }
  const horizontal = t.w >= t.h;
  const a = Math.ceil(n / 2), b = Math.floor(n / 2);
  const len = horizontal ? t.w : t.h;
  const place = (count: number, side: 1 | -1) => {
    for (let i = 0; i < count; i++) {
      const pos = -len / 2 + (len * (i + 0.5)) / count;
      out.push(horizontal ? { x: pos, y: side * (hh + 9), r: side === 1 ? 180 : 0 }
                          : { x: side * (hw + 9), y: pos, r: side === 1 ? 90 : 270 });
    }
  };
  place(a, -1); place(b, 1);
  return out;
}

function TableShape({ t }: { t: DiningTable }) {
  const hw = t.w / 2, hh = t.h / 2;
  if (t.shape === "counter") return <rect className="counter" x={-hw} y={-hh} width={t.w} height={t.h} rx={Math.min(10, hh)} />;
  return (
    <>
      {chairs(t).map((c, i) => (
        <rect key={i} className="chair" x={-7} y={-4} width={14} height={8} rx={3} transform={`translate(${c.x} ${c.y}) rotate(${c.r})`} />
      ))}
      {t.shape === "round" || t.shape === "bar"
        ? <ellipse className="top-shape" rx={hw} ry={hh} />
        : t.shape === "booth"
          ? <>
              <rect className="chair" x={-hw} y={-hh - 14} width={t.w} height={12} rx={5} />
              <rect className="chair" x={-hw} y={hh + 2} width={t.w} height={12} rx={5} />
              <rect className="top-shape" x={-hw} y={-hh} width={t.w} height={t.h} rx={6} />
            </>
          : <rect className="top-shape" x={-hw} y={-hh} width={t.w} height={t.h} rx={6} />}
    </>
  );
}

type View = { x: number; y: number; w: number };   // visible window; height = w / RATIO

function clampView(v: View): View {
  const w = Math.min(ROOM.w, Math.max(MIN_W, v.w)), h = w / RATIO;
  return { w, x: Math.min(ROOM.w - w, Math.max(0, v.x)), y: Math.min(ROOM.h - h, Math.max(0, v.y)) };
}

/** Smallest window (at the plan's shape) that shows every table with a margin. */
export function fitView(tables: DiningTable[]): View {
  if (!tables.length) return { x: 0, y: 0, w: ROOM.w };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const t of tables) {
    const r = Math.max(t.w, t.h) / 2 + 22;
    x0 = Math.min(x0, t.x - r); y0 = Math.min(y0, t.y - r);
    x1 = Math.max(x1, t.x + r); y1 = Math.max(y1, t.y + r);
  }
  x0 -= MARGIN; y0 -= MARGIN; x1 += MARGIN; y1 += MARGIN;
  const w = Math.min(ROOM.w, Math.max(MIN_W * 1.5, x1 - x0, (y1 - y0) * RATIO));
  return clampView({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - w / RATIO / 2, w });
}

/* ---------- the drawing ---------- */
export function FloorCanvas({ tables, info, selectedId, onSelect, editable, onMove, fitKey }: {
  tables: DiningTable[];
  info?: Record<string, TableInfo>;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  editable?: boolean;
  onMove?: (id: string, x: number, y: number) => void;
  fitKey?: string;            // re-fit the view when this changes (e.g. the room)
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>(() => fitView(tables));
  const viewRef = useRef(view); viewRef.current = view;
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pan = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const pinch = useRef<{ dist: number; view: View; mid: { x: number; y: number } } | null>(null);

  // Fit when the room changes, or when the first tables arrive.
  const hadTables = useRef(tables.length > 0);
  useEffect(() => { setView(fitView(tables)); hadTables.current = tables.length > 0; }, [fitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!hadTables.current && tables.length) { setView(fitView(tables)); hadTables.current = true; } }, [tables]);

  const toRoom = (clientX: number, clientY: number) => {
    const s = svg.current!; const pt = s.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const m = s.getScreenCTM(); if (!m) return { x: 0, y: 0 };
    const p = pt.matrixTransform(m.inverse()); return { x: p.x, y: p.y };
  };

  const zoomBy = (factor: number, at?: { x: number; y: number }) => setView(v => {
    const w = Math.min(ROOM.w, Math.max(MIN_W, v.w * factor));
    const c = at || { x: v.x + v.w / 2, y: v.y + v.w / RATIO / 2 };
    const k = w / v.w;
    return clampView({ w, x: c.x - (c.x - v.x) * k, y: c.y - (c.y - v.y) * k });
  });

  const tapId = useRef<string | null>(null);
  const tableDown = (e: RPointerEvent, t: DiningTable) => {
    if (!editable) {                                      // during service: open the table on a tap, not on a drag
      tapId.current = isSeatable(t) ? t.id : null;        // counters aren't tappable
      return;                                             // let the room handle panning
    }
    e.stopPropagation();
    onSelect?.(t.id);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = toRoom(e.clientX, e.clientY);
    drag.current = { id: t.id, dx: p.x - t.x, dy: p.y - t.y };
    svg.current?.setPointerCapture(e.pointerId);
  };

  const down = (e: RPointerEvent) => {
    if (e.target === svg.current || (e.target as Element).classList?.contains("room")) tapId.current = null;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { svg.current?.setPointerCapture(e.pointerId); } catch { /* */ }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, view: viewRef.current, mid: toRoom((a.x + b.x) / 2, (a.y + b.y) / 2) };
      pan.current = null; drag.current = null;
      return;
    }
    pan.current = { x: e.clientX, y: e.clientY, view: viewRef.current, moved: false };
  };

  const move = (e: RPointerEvent) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const st = pinch.current, w = Math.min(ROOM.w, Math.max(MIN_W, st.view.w * (st.dist / d))), k = w / st.view.w;
      setView(clampView({ w, x: st.mid.x - (st.mid.x - st.view.x) * k, y: st.mid.y - (st.mid.y - st.view.y) * k }));
      return;
    }
    const d = drag.current;
    if (d && onMove) {
      const p = toRoom(e.clientX, e.clientY);
      const t = tables.find(x => x.id === d.id); if (!t) return;
      const mx = t.w / 2 + 20, my = t.h / 2 + 20;
      const x = Math.min(ROOM.w - mx, Math.max(mx, Math.round((p.x - d.dx) / GRID) * GRID));
      const y = Math.min(ROOM.h - my, Math.max(my, Math.round((p.y - d.dy) / GRID) * GRID));
      if (x !== t.x || y !== t.y) onMove(d.id, x, y);
      return;
    }
    const pn = pan.current;
    if (pn) {
      const dx = e.clientX - pn.x, dy = e.clientY - pn.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) pn.moved = true;
      if (pn.moved) {
        const u = pn.view.w / (svg.current?.clientWidth || 1);
        setView(clampView({ ...pn.view, x: pn.view.x - dx * u, y: pn.view.y - dy * u }));
      }
    }
  };

  const up = (e: RPointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pan.current && !pan.current.moved && !drag.current && pointers.current.size === 0) onSelect?.(tapId.current);
    if (pointers.current.size === 0) tapId.current = null;
    if (pointers.current.size === 0) { pan.current = null; drag.current = null; }
    try { svg.current?.releasePointerCapture(e.pointerId); } catch { /* */ }
  };

  // Trackpad pinch / ctrl+scroll zooms; a plain scroll still scrolls the page.
  useEffect(() => {
    const s = svg.current; if (!s) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy(Math.exp(e.deltaY * 0.01), toRoom(e.clientX, e.clientY));
    };
    s.addEventListener("wheel", onWheel, { passive: false });
    return () => s.removeEventListener("wheel", onWheel);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const noop = (_: RWheelEvent) => {};

  const vh = view.w / RATIO;
  const grid = useMemo(() => ({
    v: Array.from({ length: ROOM.w / 40 - 1 }, (_, i) => (i + 1) * 40),
    h: Array.from({ length: ROOM.h / 40 - 1 }, (_, i) => (i + 1) * 40),
  }), []);
  const ordered = [...tables].sort((a, b) => Number(isSeatable(a)) - Number(isSeatable(b))); // counters underneath

  return (
    <div className="floor-stage">
      <svg ref={svg} className="floor-svg" viewBox={`${view.x} ${view.y} ${view.w} ${vh}`} role="img" aria-label="Floor plan"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={noop}>
        <defs>
          <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="8" height="8" fill="#fff" /><line x1="0" y1="0" x2="0" y2="8" stroke="#E6DED4" strokeWidth="4" />
          </pattern>
        </defs>
        <rect className="room" x={1} y={1} width={ROOM.w - 2} height={ROOM.h - 2} rx={12} />
        {editable && (
          <g className="grid">
            {grid.v.map(x => <line key={"v" + x} x1={x} y1={0} x2={x} y2={ROOM.h} />)}
            {grid.h.map(y => <line key={"h" + y} x1={0} y1={y} x2={ROOM.w} y2={y} />)}
          </g>
        )}
        {(() => {
          // Dashed links between tables pushed together for one party.
          const seen = new Set<string>(), links: JSX.Element[] = [];
          for (const t of tables) {
            const g = info?.[t.id]?.group;
            if (!g || seen.has(g.join())) continue;
            seen.add(g.join());
            const pts = g.map(id => tables.find(x => x.id === id)).filter(Boolean) as DiningTable[];
            for (let k = 1; k < pts.length; k++)
              links.push(<line key={g.join() + k} className="join-link" x1={pts[k - 1].x} y1={pts[k - 1].y} x2={pts[k].x} y2={pts[k].y} />);
          }
          return links;
        })()}
        {ordered.map(t => {
          const i = info?.[t.id];
          const counter = !isSeatable(t);
          const cls = ["tbl", counter ? "fixture" : i?.state || "open", i?.late ? "late" : "", selectedId === t.id ? "selected" : ""].join(" ");
          const fs = counter ? Math.max(14, Math.min(22, t.h * 0.5)) : Math.max(14, Math.min(26, Math.min(t.w, t.h) * 0.34));
          const showLines = !counter && i && i.state !== "open" && Math.min(t.w, t.h) >= 60;
          return (
            <g key={t.id} className={cls} transform={`translate(${t.x} ${t.y})`} onPointerDown={e => tableDown(e, t)}
              role={counter ? undefined : "button"} aria-label={counter ? `${t.label} counter` : `Table ${t.label}, ${t.seats} seats, ${i?.state || "open"}`}>
              <g transform={`rotate(${t.rotation})`}><TableShape t={t} /></g>
              <text className="lbl" textAnchor="middle" y={showLines ? -fs * 0.35 : fs * 0.35} fontSize={fs}
                transform={counter && t.rotation % 180 !== 0 ? `rotate(${t.rotation})` : undefined}>{t.label}</text>
              {showLines && i?.line1 && <text className="sub" textAnchor="middle" y={fs * 0.55} fontSize={12}>{i.line1}</text>}
              {showLines && i?.line2 && <text className="sub" textAnchor="middle" y={fs * 0.55 + 14} fontSize={11}>{i.line2}</text>}
              {i?.group && <title>{`Combined: tables ${i.group.map(id => tables.find(x => x.id === id)?.label).join(" + ")}`}</title>}
            </g>
          );
        })}
      </svg>
      <div className="zoom" role="group" aria-label="Zoom">
        <button type="button" onClick={() => zoomBy(0.8)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom out">−</button>
        <button type="button" className="fit" onClick={() => setView(fitView(tables))}>Fit</button>
      </div>
    </div>
  );
}

/* ---------- room tabs ---------- */
export function RoomTabs({ rooms, room, onChange, counts }: { rooms: string[]; room: string; onChange: (r: string) => void; counts?: Record<string, string> }) {
  return (
    <div className="rooms" role="tablist" aria-label="Rooms">
      {rooms.map(r => (
        <button key={r} type="button" role="tab" aria-selected={r === room} className={r === room ? "on" : ""} onClick={() => onChange(r)}>
          {r}{counts?.[r] ? <span>{counts[r]}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Legend() {
  return (
    <div className="legend">
      <span><i />Open</span>
      <span><i className="seated" />Seated</span>
      <span><i className="reserved" />Reserved soon</span>
      <span><i className="bussing" />Cleared, needs bussing</span>
    </div>
  );
}

/* ---------- choose a table when seating ---------- */
export function TablePicker({ title, size, tables, info, suggested, rooms, onPick, onClose, canCombine, preset, actionLabel }: {
  title: string; size: number; tables: DiningTable[]; info: Record<string, TableInfo>;
  suggested?: string | null; rooms?: string[];
  onPick: (tableIds: string[]) => void;      // [] = no table; first is the main table
  onClose: () => void;
  canCombine?: boolean;                       // database supports joined tables
  preset?: string[];                          // start in combine mode with these picked
  actionLabel?: (labels: string) => string;   // button text once 2+ tables are picked
}) {
  const seatable = tables.filter(isSeatable);
  const [combine, setCombine] = useState(Boolean(preset?.length));
  const [picked, setPicked] = useState<string[]>(preset || []);
  const groups = roomList(rooms, seatable).map(r => ({
    room: r,
    list: seatable.filter(t => roomOf(t) === r).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
  })).filter(g => g.list.length);
  const seats = picked.reduce((n, id) => n + (tables.find(t => t.id === id)?.seats || 0), 0);
  const labels = picked.map(id => tables.find(t => t.id === id)?.label).join(" + ");
  const biggest = Math.max(0, ...seatable.map(t => t.seats));
  const tap = (id: string) => {
    if (!combine) return onPick([id]);
    setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]));
  };
  return (
    <Sheet title={title} onClose={onClose}>
      {canCombine && (
        <div className="combine-bar">
          <button type="button" className={`chip ${combine ? "on" : ""}`} onClick={() => { setCombine(c => !c); setPicked([]); }}>
            {combine ? "Combining tables" : "Combine tables"}
          </button>
          <span className="small">{combine ? "Tap each table you're pushing together." : size > biggest ? `No single table fits ${size}. Combine tables instead.` : ""}</span>
        </div>
      )}
      {!combine && size > 0 && <p className="small" style={{ marginTop: -6 }}>Tables that fit a party of {size} are outlined in green.</p>}
      {groups.map(g => (
        <div key={g.room}>
          {groups.length > 1 && <label className="f">{g.room}</label>}
          <div className="table-pick">
            {g.list.map(t => {
              const st = info[t.id]?.state || "open";
              const fit = !combine && st !== "seated" && t.seats >= size && t.seats <= size + 2;
              const on = picked.includes(t.id);
              return (
                <button key={t.id} type="button" className={[fit || (!combine && suggested === t.id) ? "fit" : "", on ? "picked" : ""].join(" ")}
                  aria-pressed={combine ? on : undefined} disabled={st === "seated"} onClick={() => tap(t.id)}>
                  <b>{t.label}</b>
                  <span>{t.seats} {t.seats === 1 ? "seat" : "seats"}{st === "bussing" ? " · bus" : st === "reserved" ? " · reserved" : st === "seated" ? " · taken" : ""}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {combine ? (
        <div className="combine-foot">
          <p className="small">{picked.length ? <>Tables {labels}: <b className={size && seats < size ? "short" : ""}>{seats} seats</b>{size ? ` for ${size} guests` : ""}</> : "No tables picked yet."}</p>
          <button className="btn primary block" disabled={picked.length < 2} onClick={() => onPick(picked)}>
            {picked.length < 2 ? "Pick at least 2 tables" : actionLabel ? actionLabel(labels) : `Seat at tables ${labels}`}
          </button>
        </div>
      ) : (
        <button className="btn ghost block" style={{ marginTop: 14 }} onClick={() => onPick([])}>Seat without a table</button>
      )}
    </Sheet>
  );
}
