import { PointerEvent as RPointerEvent, useRef } from "react";
import type { DiningTable, Party, Reservation } from "../lib/types";
import { resIsOpen } from "../lib/types";
import { fmtDur, minutesSince } from "../lib/format";
import { Sheet } from "./ui";

/** The room is drawn in a fixed 1000 × 640 space and scaled to the screen. */
export const ROOM = { w: 1000, h: 640 };
const GRID = 10;

export type TableState = "open" | "seated" | "reserved" | "bussing";
export interface TableInfo { state: TableState; line1?: string; line2?: string; late?: boolean }

/* ---------- live status of every table ---------- */
export function tableStates(tables: DiningTable[], parties: Party[], reservations: Reservation[], now = Date.now()) {
  const out: Record<string, TableInfo & { party?: Party; reservation?: Reservation }> = {};
  const dayAgo = now - 12 * 3600_000;
  for (const t of tables) {
    const party = parties.find(p => p.table_id === t.id && p.status === "seated" && !p.cleared_at
      && p.seated_at && new Date(p.seated_at).getTime() > dayAgo);
    if (party) {
      const m = minutesSince(party.seated_at, now);
      out[t.id] = { state: "seated", party, line1: firstName(party.name), line2: `${party.size} · ${fmtDur(m)}`, late: m > 120 };
      continue;
    }
    if (t.needs_bussing) { out[t.id] = { state: "bussing", line1: "Bus", line2: "" }; continue; }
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
  if (t.shape === "bar" || t.shape === "booth") return out;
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

/* ---------- the drawing ---------- */
export function FloorCanvas({ tables, info, selectedId, onSelect, editable, onMove }: {
  tables: DiningTable[];
  info?: Record<string, TableInfo>;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  editable?: boolean;
  onMove?: (id: string, x: number, y: number) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);

  const toRoom = (e: { clientX: number; clientY: number }) => {
    const s = svg.current!; const pt = s.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const m = s.getScreenCTM(); if (!m) return { x: 0, y: 0 };
    const p = pt.matrixTransform(m.inverse()); return { x: p.x, y: p.y };
  };

  const down = (e: RPointerEvent, t: DiningTable) => {
    e.stopPropagation();
    onSelect?.(t.id);
    if (!editable) return;
    const p = toRoom(e);
    drag.current = { id: t.id, dx: p.x - t.x, dy: p.y - t.y, moved: false };
    svg.current?.setPointerCapture(e.pointerId);
  };
  const move = (e: RPointerEvent) => {
    const d = drag.current; if (!d || !onMove) return;
    const p = toRoom(e);
    const t = tables.find(x => x.id === d.id); if (!t) return;
    const mx = t.w / 2 + 20, my = t.h / 2 + 20;   // keep chairs inside the room
    const x = Math.min(ROOM.w - mx, Math.max(mx, Math.round((p.x - d.dx) / GRID) * GRID));
    const y = Math.min(ROOM.h - my, Math.max(my, Math.round((p.y - d.dy) / GRID) * GRID));
    if (x !== t.x || y !== t.y) { d.moved = true; onMove(d.id, x, y); }
  };
  const up = (e: RPointerEvent) => { drag.current = null; try { svg.current?.releasePointerCapture(e.pointerId); } catch { /* */ } };

  return (
    <svg ref={svg} className="floor-svg" viewBox={`0 0 ${ROOM.w} ${ROOM.h}`} role="img" aria-label="Floor plan"
      onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerDown={() => onSelect?.(null)}>
      <defs>
        <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill="#fff" /><line x1="0" y1="0" x2="0" y2="8" stroke="#E6DED4" strokeWidth="4" />
        </pattern>
      </defs>
      <rect className="room" x={1} y={1} width={ROOM.w - 2} height={ROOM.h - 2} rx={10} />
      {editable && (
        <g className="grid">
          {Array.from({ length: ROOM.w / 40 - 1 }, (_, i) => <line key={"v" + i} x1={(i + 1) * 40} y1={0} x2={(i + 1) * 40} y2={ROOM.h} />)}
          {Array.from({ length: ROOM.h / 40 - 1 }, (_, i) => <line key={"h" + i} x1={0} y1={(i + 1) * 40} x2={ROOM.w} y2={(i + 1) * 40} />)}
        </g>
      )}
      {tables.map(t => {
        const i = info?.[t.id];
        const cls = ["tbl", i?.state || "open", i?.late ? "late" : "", selectedId === t.id ? "selected" : ""].join(" ");
        const fs = Math.max(14, Math.min(26, Math.min(t.w, t.h) * 0.34));
        const showLines = i && i.state !== "open" && Math.min(t.w, t.h) >= 60;
        return (
          <g key={t.id} className={cls} transform={`translate(${t.x} ${t.y})`} onPointerDown={e => down(e, t)}
            role="button" aria-label={`Table ${t.label}, ${t.seats} seats, ${i?.state || "open"}`}>
            <g transform={`rotate(${t.rotation})`}><TableShape t={t} /></g>
            <text className="lbl" textAnchor="middle" y={showLines ? -fs * 0.35 : fs * 0.35} fontSize={fs}>{t.label}</text>
            {showLines && i?.line1 && <text className="sub" textAnchor="middle" y={fs * 0.55} fontSize={12}>{i.line1}</text>}
            {showLines && i?.line2 && <text className="sub" textAnchor="middle" y={fs * 0.55 + 14} fontSize={11}>{i.line2}</text>}
          </g>
        );
      })}
    </svg>
  );
}

export function Legend() {
  return (
    <div className="legend">
      <span><i />Open</span>
      <span><i className="seated" />Seated</span>
      <span><i className="reserved" />Reserved soon</span>
      <span><i className="bussing" />Needs bussing</span>
    </div>
  );
}

/* ---------- choose a table when seating ---------- */
export function TablePicker({ title, size, tables, info, suggested, onPick, onClose }: {
  title: string; size: number; tables: DiningTable[]; info: Record<string, TableInfo>;
  suggested?: string | null;
  onPick: (tableId: string | null) => void; onClose: () => void;
}) {
  const sorted = [...tables].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const usable = (t: DiningTable) => info[t.id]?.state !== "seated";
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="small" style={{ marginTop: -6 }}>Tables that fit a party of {size} are outlined in green.</p>
      <div className="table-pick">
        {sorted.map(t => {
          const st = info[t.id]?.state || "open";
          const fit = st !== "seated" && t.seats >= size && t.seats <= size + 2;
          return (
            <button key={t.id} type="button" className={fit || suggested === t.id ? "fit" : ""} disabled={!usable(t)} onClick={() => onPick(t.id)}>
              <b>{t.label}</b>
              <span>{t.seats} seats{st === "bussing" ? " · bus" : st === "reserved" ? " · reserved" : st === "seated" ? " · taken" : ""}</span>
            </button>
          );
        })}
      </div>
      <button className="btn ghost block" style={{ marginTop: 14 }} onClick={() => onPick(null)}>Seat without a table</button>
    </Sheet>
  );
}
