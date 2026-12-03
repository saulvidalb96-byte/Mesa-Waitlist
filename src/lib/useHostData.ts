import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";
import type { DiningTable, Party, Reservation } from "./types";
import { startOfTodayISO } from "./format";

/** True when Supabase says a table or column doesn't exist yet (update-002 not run). */
export const missingTable = (e: { message?: string; code?: string } | null) =>
  !!e && (e.code === "42P01" || e.code === "PGRST205" || e.code === "42703" || /does not exist|Could not find the table/i.test(e.message || ""));

export function dayRange(day: Date) {
  const a = new Date(day); a.setHours(0, 0, 0, 0);
  const b = new Date(a); b.setDate(b.getDate() + 1);
  return { from: a.toISOString(), to: b.toISOString() };
}

function upsert<T extends { id: string }>(list: T[] | null, row: T): T[] {
  if (!list) return [row];
  const i = list.findIndex(x => x.id === row.id);
  if (i < 0) return [...list, row];
  const next = list.slice(); next[i] = row; return next;
}

/** Parties (active + today), all tables, and today's reservations — kept live. */
export function useHostData(businessId: string) {
  const [parties, setParties] = useState<Party[] | null>(null);
  const [tables, setTables] = useState<DiningTable[]>([]);
  const [todayRes, setTodayRes] = useState<Reservation[]>([]);
  const [needsUpdate, setNeedsUpdate] = useState(false);
  const [live, setLive] = useState(true);

  const loadParties = useCallback(async () => {
    const { data, error } = await supabase.from("parties").select("*").eq("business_id", businessId)
      .or(`status.in.(waiting,notified),added_at.gte.${startOfTodayISO()},and(status.eq.seated,cleared_at.is.null,seated_at.gte.${new Date(Date.now() - 12 * 3600_000).toISOString()})`)
      .order("added_at");
    if (!error) setParties(data as Party[]);
    else if (missingTable(error)) {
      // database not updated yet: fall back to the original waitlist query
      const r = await supabase.from("parties").select("*").eq("business_id", businessId)
        .or(`status.in.(waiting,notified),added_at.gte.${startOfTodayISO()}`).order("added_at");
      if (!r.error) setParties(r.data as Party[]);
    }
  }, [businessId]);

  const loadTables = useCallback(async () => {
    const { data, error } = await supabase.from("dining_tables").select("*").eq("business_id", businessId).order("label");
    if (error) { if (missingTable(error)) setNeedsUpdate(true); return; }
    setNeedsUpdate(false);
    setTables((data || []).map(t => ({ ...t, x: Number(t.x), y: Number(t.y), w: Number(t.w), h: Number(t.h) })) as DiningTable[]);
  }, [businessId]);

  const loadTodayRes = useCallback(async () => {
    const { from, to } = dayRange(new Date());
    const { data, error } = await supabase.from("reservations").select("*").eq("business_id", businessId)
      .gte("starts_at", from).lt("starts_at", to).order("starts_at");
    if (!error) setTodayRes(data as Reservation[]);
  }, [businessId]);

  const loadAll = useCallback(() => { loadParties(); loadTables(); loadTodayRes(); }, [loadParties, loadTables, loadTodayRes]);
  const loadRef = useRef(loadAll); loadRef.current = loadAll;

  useEffect(() => {
    setParties(null); setTables([]); setTodayRes([]);
    loadRef.current();
    const f = `business_id=eq.${businessId}`;
    const ch = supabase.channel(`host-${businessId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "parties", filter: f }, p => {
        if (p.eventType === "DELETE") setParties(ps => ps?.filter(x => x.id !== (p.old as Party).id) || ps);
        else setParties(ps => upsert(ps, p.new as Party));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "dining_tables", filter: f }, () => loadTables())
      .on("postgres_changes", { event: "*", schema: "public", table: "reservations", filter: f }, () => loadTodayRes())
      .subscribe(s => {
        if (s === "SUBSCRIBED") { setLive(true); loadRef.current(); }
        if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") setLive(false);
      });
    const wake = () => document.visibilityState === "visible" && loadRef.current();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    const poll = window.setInterval(() => loadRef.current(), 60000);
    return () => {
      supabase.removeChannel(ch);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.clearInterval(poll);
    };
  }, [businessId, loadTables, loadTodayRes]);

  return {
    parties, tables, todayRes, needsUpdate, live,
    setParties, setTables, setTodayRes,
    upsertParty: (row: Party) => setParties(ps => upsert(ps, row)),
    upsertTable: (row: DiningTable) => setTables(ts => upsert(ts, row)),
    reload: loadAll,
  };
}
