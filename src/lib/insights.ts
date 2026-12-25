// Business insights: load a restaurant's history and turn it into monthly numbers.
// Everything is bucketed in the restaurant's own time zone.
import { supabase } from "./supabase";

export interface ResRow { id: string; starts_at: string; created_at: string; size: number; status: string; source: string; event_id?: string | null }
export interface PartyRow { id: string; added_at: string; seated_at: string | null; size: number; status: string; source: string; quote_min: number | null }
export interface FbRow { rating: number | null; submitted_at: string | null; google_clicked_at: string | null; created_at: string }
export interface EventRow { id: string; event_date: string; title: string; image_url?: string | null }
export interface PinRow { id: string; pin_date: string; title: string; note: string | null; yearly: boolean }

export interface Data { res: ResRow[]; parties: PartyRow[]; feedback: FbRow[]; events: EventRow[]; pins: PinRow[]; pinsReady: boolean }

/* ---------- time zone helpers ---------- */
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function parts(iso: string, tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" });
    fmtCache.set(tz, f);
  }
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(iso))) o[p.type] = p.value;
  return { ymd: `${o.year}-${o.month}-${o.day}`, ym: `${o.year}-${o.month}`, hour: Number(o.hour) % 24, dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(o.weekday) };
}
export const ymOf = (iso: string, tz: string) => parts(iso, tz).ym;
export const ymdOf = (iso: string, tz: string) => parts(iso, tz).ymd;
export const todayYmd = (tz: string) => ymdOf(new Date().toISOString(), tz);
export function addMonths(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
export const monthLabel = (ym: string, o: Intl.DateTimeFormatOptions = { month: "long", year: "numeric" }) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
};
export const daysIn = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
export const dowOfYmd = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };

/* ---------- loading (pages past Supabase's 1,000-row cap) ---------- */
async function all<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 200000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data as T[]) || [];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/** Everything from `sinceIso` on (we load ~25 months so this year can be compared with last year). */
export async function loadInsights(businessId: string, sinceIso: string): Promise<Data> {
  const [res, parties, feedback, events, pinsResult] = await Promise.all([
    all<ResRow>((a, b) => supabase.from("reservations").select("id, starts_at, created_at, size, status, source, event_id")
      .eq("business_id", businessId).gte("starts_at", sinceIso).order("starts_at").range(a, b)),
    all<PartyRow>((a, b) => supabase.from("parties").select("id, added_at, seated_at, size, status, source, quote_min")
      .eq("business_id", businessId).gte("added_at", sinceIso).order("added_at").range(a, b)),
    all<FbRow>((a, b) => supabase.from("feedback").select("rating, submitted_at, google_clicked_at, created_at")
      .eq("business_id", businessId).gte("created_at", sinceIso).order("created_at").range(a, b)).catch(() => [] as FbRow[]),
    supabase.from("booking_events").select("id, event_date, title, image_url").eq("business_id", businessId).order("event_date")
      .then(r => (r.error ? [] : (r.data as EventRow[]))),
    supabase.from("calendar_pins").select("id, pin_date, title, note, yearly").eq("business_id", businessId).order("pin_date"),
  ]);
  return { res, parties, feedback, events, pins: (pinsResult.data as PinRow[]) || [], pinsReady: !pinsResult.error };
}

/* ---------- monthly numbers ---------- */
const kept = (r: ResRow) => r.status !== "cancelled" && r.status !== "noshow";
const isWalkIn = (p: PartyRow) => p.source === "host" || p.source === "guest";
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const i = Math.floor(s.length / 2); return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export interface Month {
  ym: string;
  reservations: number; resGuests: number; online: number; cancelled: number; noshows: number; resTotal: number;
  walkIns: number; walkInGuests: number; walkAways: number; waitlistTotal: number; selfCheckIns: number;
  guests: number; leadDays: number | null; waitMin: number | null; quoteMin: number | null;
  rating: number | null; ratings: number; googleOpens: number; eventGuests: number;
}

/** uptoDay: only count days 1..uptoDay (to compare a month in progress fairly). */
export function monthStats(d: Data, ym: string, tz: string, uptoDay?: number): Month {
  const inM = (iso: string) => { const p = parts(iso, tz); return p.ym === ym && (!uptoDay || Number(p.ymd.slice(8)) <= uptoDay); };
  const res = d.res.filter(r => inM(r.starts_at));
  const keep = res.filter(kept);
  const wl = d.parties.filter(p => isWalkIn(p) && inM(p.added_at));
  const seated = wl.filter(p => p.status === "seated");
  const fb = d.feedback.filter(f => f.submitted_at && f.rating && inM(f.submitted_at));
  const waits = seated.filter(p => p.seated_at).map(p => (new Date(p.seated_at!).getTime() - new Date(p.added_at).getTime()) / 60000).filter(m => m >= 0 && m < 300);
  const resGuests = keep.reduce((n, r) => n + r.size, 0), walkInGuests = seated.reduce((n, p) => n + p.size, 0);
  return {
    ym,
    reservations: keep.length, resGuests, online: keep.filter(r => r.source === "online").length,
    cancelled: res.filter(r => r.status === "cancelled").length, noshows: res.filter(r => r.status === "noshow").length, resTotal: res.length,
    walkIns: seated.length, walkInGuests, walkAways: wl.filter(p => p.status === "cancelled" || p.status === "noshow").length,
    waitlistTotal: wl.length, selfCheckIns: wl.filter(p => p.source === "guest").length,
    guests: resGuests + walkInGuests,
    leadDays: median(keep.map(r => (new Date(r.starts_at).getTime() - new Date(r.created_at).getTime()) / 86400000).filter(x => x >= 0)),
    waitMin: median(waits), quoteMin: avg(seated.filter(p => p.quote_min != null).map(p => p.quote_min!)),
    rating: avg(fb.map(f => f.rating!)), ratings: fb.length, googleOpens: fb.filter(f => f.google_clicked_at).length,
    eventGuests: keep.filter(r => r.event_id).reduce((n, r) => n + r.size, 0),
  };
}

/** Guests per day of a month: reservation guests (kept) + seated walk-in guests. */
export function dailyGuests(d: Data, ym: string, tz: string) {
  const out: Record<string, { res: number; walk: number; bookings: number }> = {};
  const get = (k: string) => (out[k] ||= { res: 0, walk: 0, bookings: 0 });
  for (const r of d.res) { if (!kept(r)) continue; const p = parts(r.starts_at, tz); if (p.ym === ym) { get(p.ymd).res += r.size; get(p.ymd).bookings++; } }
  for (const w of d.parties) { if (!isWalkIn(w) || w.status !== "seated") continue; const p = parts(w.seated_at || w.added_at, tz); if (p.ym === ym) get(p.ymd).walk += w.size; }
  return out;
}

/** Guests by weekday × hour they were seated (reservation start, or walk-in seat time). */
export function busyGrid(d: Data, ym: string, tz: string) {
  const g: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of d.res) { if (!kept(r)) continue; const p = parts(r.starts_at, tz); if (p.ym === ym) g[p.dow][p.hour] += r.size; }
  for (const w of d.parties) { if (!isWalkIn(w) || w.status !== "seated") continue; const p = parts(w.seated_at || w.added_at, tz); if (p.ym === ym) g[p.dow][p.hour] += w.size; }
  return g;
}

export interface EventResult { ev: EventRow; bookings: number; guests: number; typical: number | null; lift: number | null; dayGuests: number }
/** Each event in a month: its bookings, and how the day compared with a typical same weekday. */
export function eventResults(d: Data, ym: string, tz: string): EventResult[] {
  const evs = d.events.filter(e => e.event_date.startsWith(ym));
  if (!evs.length) return [];
  const daily = dailyGuests(d, ym, tz);
  const eventDays = new Set(evs.map(e => e.event_date));
  return evs.map(ev => {
    const mine = d.res.filter(r => r.event_id === ev.id && kept(r));
    const dow = dowOfYmd(ev.event_date);
    const same = Object.entries(daily).filter(([k]) => !eventDays.has(k) && dowOfYmd(k) === dow).map(([, v]) => v.res + v.walk);
    const typical = avg(same);
    const day = daily[ev.event_date]; const dayGuests = day ? day.res + day.walk : 0;
    return { ev, bookings: mine.length, guests: mine.reduce((n, r) => n + r.size, 0), typical, dayGuests,
      lift: typical && typical > 0 ? (dayGuests - typical) / typical : null };
  });
}

export const pct = (a: number, b: number) => (b > 0 ? (a - b) / b : null);

/* ---------- holidays worth planning for (US + Mexican celebrations) ---------- */
function nthDow(y: number, m: number, dow: number, n: number) { // n = 1..5, or -1 for last
  if (n > 0) { const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); return 1 + ((dow - first + 7) % 7) + (n - 1) * 7; }
  const last = new Date(Date.UTC(y, m, 0)); return last.getUTCDate() - ((last.getUTCDay() - dow + 7) % 7);
}
function easter(y: number) { // Anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return [mo, da];
}
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export function holidays(y: number): { date: string; title: string; big?: boolean }[] {
  const [em, ed] = easter(y);
  return [
    { date: ymd(y, 1, 1), title: "New Year's Day", big: true },
    { date: ymd(y, 1, 6), title: "Día de Reyes" },
    { date: ymd(y, 2, nthDow(y, 2, 0, 2)), title: "Super Bowl Sunday" },
    { date: ymd(y, 2, 14), title: "Valentine's Day", big: true },
    { date: ymd(y, 3, 17), title: "St. Patrick's Day" },
    { date: ymd(y, em, ed), title: "Easter", big: true },
    { date: ymd(y, 5, 5), title: "Cinco de Mayo", big: true },
    { date: ymd(y, 5, nthDow(y, 5, 0, 2)), title: "Mother's Day", big: true },
    { date: ymd(y, 5, 10), title: "Día de las Madres", big: true },
    { date: ymd(y, 5, nthDow(y, 5, 1, -1)), title: "Memorial Day" },
    { date: ymd(y, 6, nthDow(y, 6, 0, 3)), title: "Father's Day", big: true },
    { date: ymd(y, 7, 4), title: "Fourth of July" },
    { date: ymd(y, 9, nthDow(y, 9, 1, 1)), title: "Labor Day" },
    { date: ymd(y, 9, 16), title: "Mexican Independence Day" },
    { date: ymd(y, 10, 31), title: "Halloween" },
    { date: ymd(y, 11, 2), title: "Día de los Muertos" },
    { date: ymd(y, 11, nthDow(y, 11, 4, 4)), title: "Thanksgiving", big: true },
    { date: ymd(y, 12, 12), title: "Día de la Virgen de Guadalupe" },
    { date: ymd(y, 12, 24), title: "Christmas Eve" },
    { date: ymd(y, 12, 25), title: "Christmas Day", big: true },
    { date: ymd(y, 12, 31), title: "New Year's Eve", big: true },
  ];
}

/** CSV of the monthly table, for the accountant or a spreadsheet. */
export function monthsCsv(months: Month[]) {
  const head = ["Month", "Reservations", "Reservation guests", "Booked online", "No-shows", "Cancellations", "Walk-in parties seated", "Walk-in guests", "Left the waitlist", "Total guests", "Median wait (min)", "Avg rating", "Ratings"];
  const rows = months.map(m => [monthLabel(m.ym), m.reservations, m.resGuests, m.online, m.noshows, m.cancelled, m.walkIns, m.walkInGuests, m.walkAways, m.guests,
    m.waitMin == null ? "" : Math.round(m.waitMin), m.rating == null ? "" : m.rating.toFixed(2), m.ratings]);
  return [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
}
