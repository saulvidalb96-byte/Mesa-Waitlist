import { useEffect, useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { useBiz } from "../App";
import { friendlyError, supabase } from "../lib/supabase";
import { missingTable } from "../lib/useHostData";
import type { DiningTable, Shape } from "../lib/types";
import { FloorCanvas, ROOM } from "../components/floor";
import { Chips, Spinner, useToast } from "../components/ui";

const PRESETS: { name: string; shape: Shape; seats: number; w: number; h: number }[] = [
  { name: "Round for 2", shape: "round", seats: 2, w: 56, h: 56 },
  { name: "Round for 4", shape: "round", seats: 4, w: 80, h: 80 },
  { name: "Square for 4", shape: "square", seats: 4, w: 76, h: 76 },
  { name: "Long for 6", shape: "rect", seats: 6, w: 140, h: 72 },
  { name: "Long for 8", shape: "rect", seats: 8, w: 180, h: 72 },
  { name: "Booth for 4", shape: "booth", seats: 4, w: 110, h: 60 },
  { name: "Bar seat", shape: "bar", seats: 1, w: 32, h: 32 },
];
const SHAPES: Shape[] = ["round", "square", "rect", "booth", "bar"];
const SHAPE_NAMES: Record<Shape, string> = { round: "Round", square: "Square", rect: "Long", booth: "Booth", bar: "Bar seat" };

export default function FloorEditor() {
  const { business, role } = useBiz();
  const toast = useToast();
  const [tables, setTables] = useState<DiningTable[] | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [needsUpdate, setNeedsUpdate] = useState(false);

  useEffect(() => {
    supabase.from("dining_tables").select("*").eq("business_id", business.id).then(({ data, error }) => {
      if (error) { if (missingTable(error)) setNeedsUpdate(true); else toast(friendlyError(error)); setTables([]); return; }
      setTables((data || []).map(t => ({ ...t, x: Number(t.x), y: Number(t.y), w: Number(t.w), h: Number(t.h) })) as DiningTable[]);
    });
  }, [business.id, toast]);

  const sections = useMemo(() => [...new Set((tables || []).map(t => t.section).filter(Boolean) as string[])], [tables]);
  if (role === "host") return <Navigate to="/settings" replace />;

  const selected = tables?.find(t => t.id === sel) || null;
  const change = (id: string, p: Partial<DiningTable>) => { setTables(ts => ts!.map(t => (t.id === id ? { ...t, ...p } : t))); setDirty(true); };

  function nextLabel(bar: boolean) {
    const used = new Set((tables || []).map(t => t.label));
    if (bar) { let i = 1; while (used.has(`B${i}`)) i++; return `B${i}`; }
    let i = 1; while (used.has(String(i))) i++; return String(i);
  }

  function addTable(p: typeof PRESETS[number], from?: DiningTable) {
    const n = (tables || []).length;
    const t: DiningTable = {
      id: crypto.randomUUID(), business_id: business.id,
      label: nextLabel(p.shape === "bar"), seats: p.seats, shape: p.shape, section: from?.section ?? null,
      w: p.w, h: p.h, rotation: from?.rotation ?? 0, needs_bussing: false,
      x: from ? Math.min(ROOM.w - p.w / 2, from.x + from.w + 40) : 120 + ((n * 130) % 760),
      y: from ? from.y : 110 + Math.floor((n * 130) / 760) * 130 % 440,
    };
    setTables(ts => [...(ts || []), t]); setSel(t.id); setDirty(true);
  }

  function del(id: string) {
    setTables(ts => ts!.filter(t => t.id !== id));
    setRemoved(r => [...r, id]); setSel(null); setDirty(true);
  }

  async function save() {
    if (!tables) return;
    const labels = tables.map(t => t.label.trim());
    if (labels.some(l => !l)) return toast("Every table needs a name or number.");
    if (new Set(labels).size !== labels.length) return toast("Two tables have the same name. Give each one its own.");
    setSaving(true);
    const rows = tables.map(({ id, label, seats, shape, section, x, y, w, h, rotation }) =>
      ({ id, business_id: business.id, label: label.trim(), seats, shape, section: section?.trim() || null, x, y, w, h, rotation }));
    const up = rows.length ? await supabase.from("dining_tables").upsert(rows) : { error: null };
    const delRes = removed.length ? await supabase.from("dining_tables").delete().in("id", removed) : { error: null };
    setSaving(false);
    const error = up.error || delRes.error;
    if (error) return toast(friendlyError(error));
    setRemoved([]); setDirty(false); toast("Floor plan saved");
  }

  if (!tables) return <Spinner />;
  return (
    <div className="page" style={{ maxWidth: 1200 }}>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <Link to="/settings" className="btn ghost">{dirty ? "Discard changes" : "Back to settings"}</Link>
        <button className="btn primary" disabled={!dirty || saving} onClick={save}>{saving ? "Saving…" : dirty ? "Save floor plan" : "Saved"}</button>
      </div>
      <h1 style={{ fontSize: 36, margin: "18px 0 2px" }}>Floor plan</h1>
      <p className="small" style={{ marginTop: 0 }}>Add tables, then drag them into place. Tap a table to rename it, change its seats or section.</p>

      {needsUpdate ? (
        <div className="banner">Run <b>supabase/update-002-floor-and-reservations.sql</b> in Supabase's SQL Editor first, then reload this page.</div>
      ) : (
        <div className="editor">
          <div>
            <div className="palette" style={{ marginBottom: 12 }}>
              {PRESETS.map(p => <button key={p.name} className="btn ghost sm" onClick={() => addTable(p)}>+ {p.name}</button>)}
            </div>
            <div className="floor-wrap">
              <FloorCanvas tables={tables} editable selectedId={sel} onSelect={setSel}
                onMove={(id, x, y) => change(id, { x, y })} />
            </div>
            <p className="small">{tables.length} tables, {tables.reduce((n, t) => n + t.seats, 0)} seats</p>
          </div>

          <div className="card" style={{ marginTop: 0 }}>
            {!selected ? (
              <p className="small" style={{ margin: 0 }}>Tap a table on the plan to edit it.</p>
            ) : <>
              <h3>Table {selected.label || "…"}</h3>
              <label className="f" htmlFor="tl">Name or number</label>
              <input id="tl" className="in" maxLength={12} value={selected.label} onChange={e => change(selected.id, { label: e.target.value })} />
              <label className="f">Seats</label>
              <div className="stepper">
                <button aria-label="Fewer seats" onClick={() => change(selected.id, { seats: Math.max(1, selected.seats - 1) })}>−</button>
                <b>{selected.seats}</b>
                <button aria-label="More seats" onClick={() => change(selected.id, { seats: Math.min(40, selected.seats + 1) })}>+</button>
              </div>
              <label className="f">Shape</label>
              <Chips options={SHAPES} value={selected.shape} label={s => SHAPE_NAMES[s]}
                onChange={s => change(selected.id, s === "round" || s === "square" || s === "bar"
                  ? { shape: s, h: selected.w > 120 ? 80 : selected.w, w: selected.w > 120 ? 80 : selected.w }
                  : { shape: s })} />
              <label className="f">Size</label>
              <div className="two">
                <div className="stepper"><button aria-label="Narrower" onClick={() => change(selected.id, { w: Math.max(24, selected.w - 10), ...(selected.shape === "round" || selected.shape === "square" ? { h: Math.max(24, selected.h - 10) } : {}) })}>−</button><b>{selected.w}</b><button aria-label="Wider" onClick={() => change(selected.id, { w: Math.min(400, selected.w + 10), ...(selected.shape === "round" || selected.shape === "square" ? { h: Math.min(400, selected.h + 10) } : {}) })}>+</button></div>
                {selected.shape !== "round" && selected.shape !== "square" && selected.shape !== "bar" &&
                  <div className="stepper"><button aria-label="Shorter" onClick={() => change(selected.id, { h: Math.max(24, selected.h - 10) })}>−</button><b>{selected.h}</b><button aria-label="Taller" onClick={() => change(selected.id, { h: Math.min(400, selected.h + 10) })}>+</button></div>}
              </div>
              <label className="f">Turn</label>
              <Chips options={[0, 45, 90, 135]} value={selected.rotation} label={v => `${v}°`} onChange={v => change(selected.id, { rotation: v })} />
              <label className="f" htmlFor="ts">Section</label>
              <input id="ts" className="in" list="sections" maxLength={30} placeholder="Patio, Bar, Main room…" value={selected.section || ""}
                onChange={e => change(selected.id, { section: e.target.value })} />
              <datalist id="sections">{sections.map(s => <option key={s} value={s} />)}</datalist>
              <div className="two" style={{ marginTop: 18 }}>
                <button className="btn ghost" onClick={() => addTable({ name: "", shape: selected.shape, seats: selected.seats, w: selected.w, h: selected.h }, selected)}>Duplicate</button>
                <button className="btn danger" onClick={() => del(selected.id)}>Remove</button>
              </div>
            </>}
          </div>
        </div>
      )}
    </div>
  );
}
