import { FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useBiz } from "../App";
import { supabase, friendlyError } from "../lib/supabase";
import { Spinner, useToast } from "../components/ui";
import {
  addMonths, busyGrid, dailyGuests, daysIn, dowOfYmd, eventResults, holidays, loadInsights, monthLabel, monthStats,
  monthsCsv, pct, todayYmd, type Data, type Month, type PinRow,
} from "../lib/insights";

const n0 = (x: number) => Math.round(x).toLocaleString("en-US");
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOW_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hourLabel = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? "a" : "p"}`;
const dayLabel = (ymd: string, o: Intl.DateTimeFormatOptions) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { ...o, timeZone: "UTC" }); };

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(640);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/* ---------- tiny shared tooltip ---------- */
function useTip() {
  const [tip, setTip] = useState<{ x: number; y: number; lines: [string, string][]; title: string } | null>(null);
  const el = tip && (
    <div className="viz-tip" style={{ left: tip.x, top: tip.y }} role="status">
      <b className="viz-tip-title">{tip.title}</b>
      {tip.lines.map(([v, l], i) => <div key={i}><strong>{v}</strong> {l}</div>)}
    </div>
  );
  return { el, show: setTip, hide: () => setTip(null) };
}

export default function Insights() {
  const { business, role } = useBiz();
  const toast = useToast();
  const tz = business.timezone || "America/Los_Angeles";
  const thisMonth = todayYmd(tz).slice(0, 7);
  const [ym, setYm] = useState(thisMonth);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");

  async function load() {
    try {
      const since = new Date(Date.UTC(Number(thisMonth.slice(0, 4)) - 2, Number(thisMonth.slice(5)) - 1, 1)).toISOString();
      setData(await loadInsights(business.id, since));
    } catch (e) { setErr(e instanceof Error ? e.message : "Couldn't load your numbers."); }
  }
  useEffect(() => { load(); }, [business.id]);

  const firstYm = useMemo(() => {
    if (!data) return thisMonth;
    const all = [...data.res.map(r => r.starts_at), ...data.parties.map(p => p.added_at)].sort();
    return all.length ? all[0].slice(0, 7) : thisMonth;
  }, [data]);
  const months = useMemo(() => (data ? Array.from({ length: 12 }, (_, i) => monthStats(data, addMonths(ym, i - 11), tz)) : []), [data, ym]);
  // A month in progress is compared with the same days of the other months (Dec 1–24 vs Nov 1–24).
  const upto = ym === thisMonth ? Number(todayYmd(tz).slice(8)) : undefined;
  const cur = months[11];
  const prev = useMemo(() => (data ? monthStats(data, addMonths(ym, -1), tz, upto) : null), [data, ym]);
  const lastYear = useMemo(() => (data ? monthStats(data, addMonths(ym, -12), tz, upto) : null), [data, ym]);

  if (role !== "owner" && role !== "manager") return (
    <div className="page center"><div className="card"><h3>Owners and managers only</h3><p className="small">Ask a manager for access to business insights.</p><Link to="/" className="linkish">Back to the waitlist</Link></div></div>
  );
  if (err) return <div className="page center"><div className="card"><h3>Couldn't load insights</h3><p className="small">{err}</p></div></div>;
  if (!data || !cur || !prev) return <Spinner />;

  const hasLastYear = !!lastYear && (lastYear.guests > 0 || lastYear.resTotal > 0);
  const empty = months.every(m => m.guests === 0 && m.resTotal === 0 && m.waitlistTotal === 0);

  function downloadCsv() {
    const blob = new Blob([monthsCsv(months)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `${business.slug}-insights-${months[0].ym}-to-${ym}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast("Downloaded");
  }

  return (
    <div className="insights">
      <header className="ins-head">
        <Link to="/" className="linkish">← Host stand</Link>
        <h1>Business insights</h1>
        <div className="month-pick" role="group" aria-label="Month">
          <button type="button" className="icon-btn" aria-label="Previous month" disabled={ym <= firstYm} onClick={() => setYm(addMonths(ym, -1))}>‹</button>
          <span>{monthLabel(ym)}{ym === thisMonth ? " so far" : ""}</span>
          <button type="button" className="icon-btn" aria-label="Next month" disabled={ym >= thisMonth} onClick={() => setYm(addMonths(ym, 1))}>›</button>
        </div>
      </header>

      {empty && <div className="card ins-empty"><h3>Your numbers will build up here</h3><p className="small">As you take reservations, seat walk-ins and collect feedback in Mesa, this page fills in month by month. Everything you see is from Mesa itself, not from Toast.</p></div>}

      <Kpis cur={cur} prev={prev} last={hasLastYear ? lastYear : null} ym={ym} upto={upto} />
      <Highlights data={data} cur={cur} prev={prev} ym={ym} tz={tz} thisMonth={thisMonth} />

      <section className="card">
        <div className="sec-head"><h3>Guests by month</h3>
          <div className="legend"><span><i className="sw s1" />Reservations</span><span><i className="sw s2" />Walk-ins</span></div></div>
        <TrendChart months={months} selected={ym} onPick={setYm} />
        <Growth months={months} />
      </section>

      <EventsSection data={data} ym={ym} tz={tz} cur={cur} />

      <CalendarSection data={data} ym={ym} tz={tz} onPinsChanged={load} />

      <section className="card">
        <div className="sec-head"><h3>When guests come in</h3><span className="small">{monthLabel(ym)}, guests seated by day and hour</span></div>
        <BusyHeatmap grid={busyGrid(data, ym, tz)} />
      </section>

      <section className="card">
        <div className="sec-head"><h3>Month by month</h3>
          <button type="button" className="btn ghost sm" onClick={downloadCsv}>Download spreadsheet (CSV)</button></div>
        <MonthTable months={months} />
      </section>
      <p className="small center" style={{ margin: "8px 0 40px" }}>Guests = reservation guests (not cancelled or no-show) + walk-in guests who were seated. Times are in your restaurant's time zone.</p>
    </div>
  );
}

/* ---------- headline numbers ---------- */
function Delta({ now, then, label, invert, unit = "pct" }: { now: number | null; then: number | null; label: string; invert?: boolean; unit?: "pct" | "pts" | "min" | "stars" }) {
  if (now == null || then == null) return null;
  let d: number | null, txt: string;
  if (unit === "pct") { d = pct(now, then); if (d == null) return null; txt = `${d >= 0 ? "+" : ""}${Math.round(d * 100)}%`; }
  else if (unit === "pts") { d = now - then; txt = `${d >= 0 ? "+" : ""}${Math.round(d * 100)} pts`; }
  else if (unit === "min") { d = now - then; txt = `${d >= 0 ? "+" : ""}${Math.round(d)} min`; }
  else { d = now - then; txt = `${d >= 0 ? "+" : ""}${d.toFixed(1)}`; }
  const good = Math.abs(d) < 0.005 ? "flat" : (d > 0) !== !!invert ? "up" : "down";
  return <span className={`delta ${good}`}><span aria-hidden="true">{good === "flat" ? "→" : d > 0 ? "▲" : "▼"}</span> {txt} <span className="vs">{label}</span></span>;
}

function Kpis({ cur, prev, last, ym, upto }: { cur: Month; prev: Month; last: Month | null; ym: string; upto?: number }) {
  const rate = (a: number, b: number) => (b ? a / b : null);
  const prevName = `${monthLabel(addMonths(ym, -1), { month: "short" })}${upto ? ` 1–${upto}` : ""}`;
  const tiles: { label: string; value: string; sub?: string; deltas: JSX.Element[] }[] = [
    { label: "Guests", value: n0(cur.guests), sub: `${n0(cur.resGuests)} reserved · ${n0(cur.walkInGuests)} walk-in`,
      deltas: [<Delta key="m" now={cur.guests} then={prev.guests} label={`vs ${prevName}`} />, ...(last ? [<Delta key="y" now={cur.guests} then={last.guests} label="vs last year" />] : [])] },
    { label: "Reservations", value: n0(cur.reservations), sub: `${n0(cur.online)} booked online`,
      deltas: [<Delta key="m" now={cur.reservations} then={prev.reservations} label={`vs ${prevName}`} />, ...(last ? [<Delta key="y" now={cur.reservations} then={last.reservations} label="vs last year" />] : [])] },
    { label: "Walk-ins seated", value: n0(cur.walkIns), sub: `${n0(cur.selfCheckIns)} checked in from their phone`,
      deltas: [<Delta key="m" now={cur.walkIns} then={prev.walkIns} label={`vs ${prevName}`} />] },
    { label: "No-show rate", value: cur.resTotal ? `${Math.round((cur.noshows / cur.resTotal) * 100)}%` : "–", sub: `${cur.noshows} no-shows · ${cur.cancelled} cancellations`,
      deltas: [<Delta key="m" now={rate(cur.noshows, cur.resTotal)} then={rate(prev.noshows, prev.resTotal)} label={`vs ${prevName}`} unit="pts" invert />] },
    { label: "Typical wait", value: cur.waitMin == null ? "–" : `${Math.round(cur.waitMin)} min`, sub: cur.quoteMin == null ? "for seated walk-ins" : `quoted ${Math.round(cur.quoteMin)} min on average`,
      deltas: [<Delta key="m" now={cur.waitMin} then={prev.waitMin} label={`vs ${prevName}`} unit="min" invert />] },
    { label: "Guest rating", value: cur.rating == null ? "–" : `${cur.rating.toFixed(1)} ★`, sub: cur.ratings ? `${cur.ratings} ratings · ${cur.googleOpens} opened Google` : "no ratings yet",
      deltas: [<Delta key="m" now={cur.rating} then={prev.rating} label={`vs ${prevName}`} unit="stars" />] },
  ];
  return (
    <div className="kpis">
      {tiles.map(t => (
        <div className="kpi" key={t.label}>
          <span className="kpi-label">{t.label}</span>
          <b className="kpi-value">{t.value}</b>
          {t.sub && <span className="kpi-sub">{t.sub}</span>}
          <div className="kpi-deltas">{t.deltas}</div>
        </div>
      ))}
    </div>
  );
}

/* ---------- plain-language highlights ---------- */
function Highlights({ data, cur, prev, ym, tz, thisMonth }: { data: Data; cur: Month; prev: Month; ym: string; tz: string; thisMonth: string }) {
  const items: { text: string; link?: { to: string; label: string } }[] = [];
  const prevName = monthLabel(addMonths(ym, -1), { month: "long" });
  const g = pct(cur.guests, prev.guests);
  if (g != null && cur.guests && ym !== thisMonth) items.push({ text: `Guests were ${g >= 0 ? "up" : "down"} ${Math.abs(Math.round(g * 100))}% from ${prevName} (${n0(cur.guests)} vs ${n0(prev.guests)}).` });
  const daily = dailyGuests(data, ym, tz);
  const best = Object.entries(daily).map(([d, v]) => [d, v.res + v.walk] as const).sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] > 0) {
    const ev = data.events.find(e => e.event_date === best[0]); const hol = holidays(Number(best[0].slice(0, 4))).find(h => h.date === best[0]);
    items.push({ text: `Busiest day: ${dayLabel(best[0], { weekday: "long", month: "short", day: "numeric" })} with ${n0(best[1])} guests${ev ? ` (${ev.title})` : hol ? ` (${hol.title})` : ""}.` });
  }
  if (cur.reservations >= 5) items.push({ text: `${Math.round((cur.online / cur.reservations) * 100)}% of reservations were booked online${cur.leadDays != null ? `, typically ${cur.leadDays < 1 ? "the same day" : `${Math.round(cur.leadDays)} days ahead`}` : ""}.` });
  if (cur.resTotal >= 10 && cur.noshows / cur.resTotal >= 0.08) items.push({ text: `No-shows were ${Math.round((cur.noshows / cur.resTotal) * 100)}% of reservations. Reminder texts the day before usually bring this down.` });
  if (cur.waitMin != null && cur.quoteMin != null && cur.walkIns >= 10 && cur.waitMin - cur.quoteMin >= 5) items.push({ text: `Walk-ins waited about ${Math.round(cur.waitMin)} min but were quoted ${Math.round(cur.quoteMin)}. Quoting a little longer keeps guests happier.` });
  if (cur.waitlistTotal >= 10 && cur.walkAways / cur.waitlistTotal >= 0.15) items.push({ text: `${cur.walkAways} of ${cur.waitlistTotal} waitlist parties left before being seated.` });
  if (cur.eventGuests && cur.resGuests) items.push({ text: `Events brought ${n0(cur.eventGuests)} reservation guests, ${Math.round((cur.eventGuests / cur.resGuests) * 100)}% of the month's reservations.` });
  // Next big holiday with nothing planned.
  const today = todayYmd(tz), y = Number(today.slice(0, 4));
  const soon = [...holidays(y), ...holidays(y + 1)].filter(h => h.big && h.date > today && (new Date(h.date).getTime() - new Date(today).getTime()) / 86400000 <= 60)
    .find(h => !data.events.some(e => e.event_date === h.date));
  if (soon) {
    const days = Math.round((new Date(soon.date).getTime() - new Date(today).getTime()) / 86400000);
    items.push({ text: `${soon.title} is ${days === 1 ? "tomorrow" : `in ${days} days`} (${dayLabel(soon.date, { weekday: "short", month: "short", day: "numeric" })}) and no event is set up for it yet.`, link: { to: "/settings", label: "Plan an event" } });
  }
  if (!items.length) return null;
  return (
    <section className="card highlights">
      <h3>What stood out</h3>
      <ul>{items.slice(0, 6).map((it, i) => <li key={i}>{it.text}{it.link && <> <Link to={it.link.to} className="linkish">{it.link.label}</Link></>}</li>)}</ul>
    </section>
  );
}

/* ---------- 12-month stacked bars ---------- */
function TrendChart({ months, selected, onPick }: { months: Month[]; selected: string; onPick: (ym: string) => void }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const tip = useTip();
  const H = 240, padL = 40, padB = 26, padT = 10, plotH = H - padB - padT, plotW = w - padL - 4;
  const max = Math.max(10, ...months.map(m => m.guests));
  const step = Math.pow(10, Math.floor(Math.log10(max))) * (max / Math.pow(10, Math.floor(Math.log10(max))) > 5 ? 2 : 1);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).filter((_, i, a) => a.length <= 6 || i % 2 === 0);
  const bw = Math.max(6, Math.min(44, (plotW / months.length) * 0.62));
  const x = (i: number) => padL + (plotW / months.length) * (i + 0.5);
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  return (
    <div className="viz" ref={ref} onPointerLeave={tip.hide}>
      <svg width={w} height={H} role="img" aria-label="Guests per month for the last 12 months, reservations and walk-ins">
        {ticks.map(t => <g key={t}><line x1={padL} x2={w - 4} y1={y(t)} y2={y(t)} className="grid" /><text x={padL - 6} y={y(t) + 4} className="axis" textAnchor="end">{t >= 1000 ? `${t / 1000}k` : t}</text></g>)}
        {months.map((m, i) => {
          const r = m.resGuests, k = m.walkInGuests, cx = x(i), sel = m.ym === selected;
          const yR = y(r), yT = y(r + k), gap = r && k ? 2 : 0;
          const show = (e: React.PointerEvent | React.FocusEvent) => {
            const box = (e.currentTarget as SVGGElement).ownerSVGElement!.getBoundingClientRect();
            tip.show({ x: Math.min(cx, w - 150), y: Math.max(0, yT - 70), title: `${monthLabel(m.ym)}${i === months.length - 1 && sel && m.ym >= todayYmd("UTC").slice(0, 7) ? " so far" : ""}`, lines: [[n0(m.guests), "guests"], [n0(r), "from reservations"], [n0(k), "walk-ins"]] });
            void box;
          };
          return (
            <g key={m.ym} className={`bar ${sel ? "sel" : ""}`} tabIndex={0} role="button" aria-label={`${monthLabel(m.ym)}: ${m.guests} guests`}
              onPointerMove={show} onFocus={show} onBlur={tip.hide} onClick={() => onPick(m.ym)} onKeyDown={e => (e.key === "Enter" || e.key === " ") && onPick(m.ym)}>
              <rect x={cx - (plotW / months.length) / 2} y={padT} width={plotW / months.length} height={plotH} fill="transparent" />
              {r > 0 && <path className="s1" d={barPath(cx - bw / 2, yR, bw, y(0) - yR, k === 0)} />}
              {k > 0 && <path className="s2" d={barPath(cx - bw / 2, yT, bw, yR - yT - gap, true)} />}
              <text x={cx} y={H - 8} className={`axis ${sel ? "axis-sel" : ""}`} textAnchor="middle">{monthLabel(m.ym, { month: "short" })}</text>
              {sel && <line x1={cx - bw / 2} x2={cx + bw / 2} y1={H - 3} y2={H - 3} className="sel-mark" />}
            </g>
          );
        })}
        <line x1={padL} x2={w - 4} y1={y(0)} y2={y(0)} className="baseline" />
      </svg>
      {tip.el}
    </div>
  );
}
/** Rect with 4px rounded top corners (when it's the top of the stack), square at the baseline. */
function barPath(x: number, y: number, w: number, h: number, roundTop: boolean) {
  if (h <= 0) return "";
  const r = roundTop ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function Growth({ months }: { months: Month[] }) {
  const first = months.findIndex(m => m.guests > 0);
  if (first < 0) return null;
  const a = months.slice(-3).reduce((n, m) => n + m.guests, 0), b = months.slice(-6, -3).reduce((n, m) => n + m.guests, 0);
  const g = pct(a, b);
  const total = months.reduce((n, m) => n + m.guests, 0);
  return (
    <div className="growth">
      <div><b>{n0(total)}</b><span>guests in 12 months</span></div>
      {g != null && <div><b className={g >= 0 ? "up" : "down"}>{g >= 0 ? "+" : ""}{Math.round(g * 100)}%</b><span>last 3 months vs the 3 before</span></div>}
      <div><b>{n0(total / Math.max(1, 12 - first))}</b><span>guests a month on average</span></div>
    </div>
  );
}

/* ---------- events ---------- */
function EventsSection({ data, ym, tz, cur }: { data: Data; ym: string; tz: string; cur: Month }) {
  const results = eventResults(data, ym, tz);
  return (
    <section className="card">
      <div className="sec-head"><h3>Events in {monthLabel(ym, { month: "long" })}</h3><Link to="/settings" className="linkish">Manage events</Link></div>
      {!results.length ? <p className="small">No special events this month. Events you add in Settings show up here with how many bookings they brought in.</p> : (
        <div className="ev-results">
          {results.map(r => (
            <div className="ev-result" key={r.ev.id}>
              {r.ev.image_url ? <img src={r.ev.image_url} alt="" /> : <div className="ev-date"><b>{dayLabel(r.ev.event_date, { day: "numeric" })}</b>{dayLabel(r.ev.event_date, { month: "short" })}</div>}
              <div>
                <b className="ev-name">{r.ev.title}</b>
                <span className="small">{dayLabel(r.ev.event_date, { weekday: "long", month: "short", day: "numeric" })}</span>
                <div className="ev-nums">
                  <span><strong>{r.bookings}</strong> bookings</span>
                  <span><strong>{n0(r.guests)}</strong> event guests</span>
                  <span><strong>{n0(r.dayGuests)}</strong> guests all day</span>
                </div>
                {r.lift != null && r.typical != null && <p className={`lift ${r.lift >= 0 ? "up" : "down"}`}>
                  {r.lift >= 0 ? "▲" : "▼"} {Math.abs(Math.round(r.lift * 100))}% {r.lift >= 0 ? "more" : "fewer"} guests than a typical {DOW_LONG[dowOfYmd(r.ev.event_date)]} this month ({n0(r.typical)})
                </p>}
              </div>
            </div>
          ))}
          {cur.resGuests > 0 && <p className="small">Event reservations were {Math.round((cur.eventGuests / cur.resGuests) * 100)}% of this month's reservation guests.</p>}
        </div>
      )}
    </section>
  );
}

/* ---------- calendar with holidays, pins and events ---------- */
function CalendarSection({ data, ym, tz, onPinsChanged }: { data: Data; ym: string; tz: string; onPinsChanged: () => void }) {
  const { business, role } = useBiz();
  const toast = useToast();
  const [day, setDay] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [yearly, setYearly] = useState(false);
  const daily = dailyGuests(data, ym, tz);
  const y = Number(ym.slice(0, 4));
  const hols = holidays(y).filter(h => h.date.startsWith(ym));
  const pinsOn = (d: string) => data.pins.filter(p => p.pin_date === d || (p.yearly && p.pin_date.slice(5) === d.slice(5)));
  const max = Math.max(1, ...Object.values(daily).map(v => v.res + v.walk));
  const n = daysIn(ym), lead = dowOfYmd(`${ym}-01`);
  const today = todayYmd(tz);
  const cells = [...Array(lead).fill(null), ...Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
  const canEdit = role === "owner" || role === "manager";

  async function addPin(e: FormEvent) {
    e.preventDefault();
    if (!day || !title.trim()) return;
    const { error } = await supabase.from("calendar_pins").insert({ business_id: business.id, pin_date: day, title: title.trim(), yearly });
    if (error) return toast(/calendar_pins/.test(error.message) ? "Run update-012-insights.sql in Supabase to pin dates." : friendlyError(error));
    setTitle(""); setYearly(false); toast("Date pinned"); onPinsChanged();
  }
  async function removePin(p: PinRow) {
    const { error } = await supabase.from("calendar_pins").delete().eq("id", p.id);
    if (error) return toast(friendlyError(error));
    toast("Pin removed"); onPinsChanged();
  }

  const sel = day && day.startsWith(ym) ? day : null;
  const selDaily = sel ? daily[sel] : null;
  return (
    <section className="card">
      <div className="sec-head"><h3>Calendar</h3>
        <div className="legend"><span><i className="mk ev" />Event</span><span><i className="mk hol" />Holiday</span><span><i className="mk pin" />Your pin</span></div></div>
      <div className="cal" role="grid" aria-label={`${monthLabel(ym)} calendar`}>
        {DOW.map(d => <div key={d} className="cal-dow" role="columnheader">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={`x${i}`} className="cal-cell blank" />;
          const v = daily[d]; const guests = v ? v.res + v.walk : 0;
          const ev = data.events.filter(e => e.event_date === d), hol = hols.filter(h => h.date === d), pins = pinsOn(d);
          const shade = guests ? 0.08 + 0.5 * (guests / max) : 0;
          return (
            <button type="button" key={d} role="gridcell" aria-selected={sel === d}
              className={`cal-cell ${sel === d ? "on" : ""} ${d === today ? "today" : ""} ${d > today ? "future" : ""}`}
              style={{ background: guests ? `color-mix(in srgb, var(--brand) ${Math.round(shade * 100)}%, var(--card))` : undefined }}
              aria-label={`${dayLabel(d, { weekday: "long", month: "long", day: "numeric" })}: ${guests} guests${[...ev.map(e => e.title), ...hol.map(h => h.title), ...pins.map(p => p.title)].map(t => `, ${t}`).join("")}`}
              onClick={() => setDay(sel === d ? null : d)}>
              <span className="cal-num">{Number(d.slice(8))}</span>
              {guests > 0 && <span className={`cal-guests ${shade > 0.38 ? "light" : ""}`}>{n0(guests)}</span>}
              <span className="cal-tags">
                {ev.map(e => <span key={e.id} className="cal-tag ev">{e.title}</span>)}
                {hol.map(h => <span key={h.title} className="cal-tag hol">{h.title}</span>)}
                {pins.map(p => <span key={p.id} className="cal-tag pin">{p.title}</span>)}
              </span>
            </button>
          );
        })}
      </div>
      <p className="small" style={{ marginTop: 8 }}>Darker days had more guests. Tap a day for details{canEdit ? " or to pin it" : ""}.</p>

      {sel && (
        <div className="day-detail">
          <h4>{dayLabel(sel, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</h4>
          {selDaily ? <p><b>{n0(selDaily.res + selDaily.walk)}</b> guests: {n0(selDaily.res)} from {selDaily.bookings} reservation{selDaily.bookings === 1 ? "" : "s"}, {n0(selDaily.walk)} walk-in.</p>
            : <p className="small">{sel > today ? "Upcoming." : "No guests recorded in Mesa this day."}</p>}
          {[...data.events.filter(e => e.event_date === sel).map(e => ({ k: e.id, t: `Event: ${e.title}` })), ...hols.filter(h => h.date === sel).map(h => ({ k: h.title, t: h.title }))]
            .map(x => <p key={x.k} className="small">{x.t}</p>)}
          {pinsOn(sel).map(p => (
            <p key={p.id} className="small pin-row">📌 {p.title}{p.yearly ? " (every year)" : ""}
              {canEdit && <button type="button" className="linkish" onClick={() => removePin(p)}>Remove</button>}</p>
          ))}
          {canEdit && data.pinsReady && (
            <form className="pin-form" onSubmit={addPin}>
              <input className="in" maxLength={60} placeholder="Pin a note, e.g. Longview Home Show" value={title} onChange={e => setTitle(e.target.value)} aria-label="Pin title" />
              <label className="small"><input type="checkbox" checked={yearly} onChange={e => setYearly(e.target.checked)} /> Every year</label>
              <button className="btn primary sm" disabled={!title.trim()}>Pin date</button>
            </form>
          )}
          {canEdit && !data.pinsReady && <p className="small">Run <b>update-012-insights.sql</b> in Supabase to pin your own dates.</p>}
        </div>
      )}
    </section>
  );
}

/* ---------- day × hour heatmap ---------- */
function BusyHeatmap({ grid }: { grid: number[][] }) {
  const tip = useTip();
  const hours = grid[0].map((_, h) => h).filter(h => grid.some(r => r[h] > 0));
  if (!hours.length) return <p className="small">No seatings recorded this month yet.</p>;
  const from = Math.min(...hours), to = Math.max(...hours);
  const span = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const max = Math.max(...grid.flat());
  const order = [1, 2, 3, 4, 5, 6, 0];
  return (
    <div className="heat-wrap" onPointerLeave={tip.hide}>
      <div className="heat" style={{ gridTemplateColumns: `44px repeat(${span.length}, minmax(22px, 1fr))` }} role="table" aria-label="Guests seated by day of week and hour">
        <div />
        {span.map(h => <div key={h} className="heat-h" role="columnheader">{hourLabel(h)}</div>)}
        {order.map(d => [
          <div key={`l${d}`} className="heat-d" role="rowheader">{DOW[d]}</div>,
          ...span.map(h => {
            const v = grid[d][h];
            return <div key={`${d}-${h}`} role="cell" tabIndex={v ? 0 : -1} className="heat-c"
              style={{ background: v ? `color-mix(in srgb, var(--brand) ${Math.round(12 + 80 * (v / max))}%, var(--card))` : undefined }}
              aria-label={`${DOW_LONG[d]} ${hourLabel(h)}: ${v} guests`}
              onPointerMove={e => { const r = (e.currentTarget.parentElement!.parentElement!).getBoundingClientRect(), c = e.currentTarget.getBoundingClientRect();
                tip.show({ x: Math.min(c.left - r.left, r.width - 150), y: c.top - r.top - 58, title: `${DOW_LONG[d]}s, ${hourLabel(h)}`, lines: [[n0(v), "guests seated"]] }); }} />;
          }),
        ])}
      </div>
      {tip.el}
      <div className="heat-key"><span className="small">Fewer</span><i /><span className="small">More guests</span></div>
    </div>
  );
}

/* ---------- table view ---------- */
function MonthTable({ months }: { months: Month[] }) {
  return (
    <div className="table-scroll">
      <table className="ins-table">
        <thead><tr><th>Month</th><th>Guests</th><th>Change</th><th>Reservations</th><th>Online</th><th>Walk-ins</th><th>No-shows</th><th>Wait</th><th>Rating</th></tr></thead>
        <tbody>
          {[...months].reverse().map((m, i, a) => {
            const prev = a[i + 1]; const g = prev ? pct(m.guests, prev.guests) : null;
            return (
              <tr key={m.ym}>
                <th scope="row">{monthLabel(m.ym, { month: "short", year: "numeric" })}</th>
                <td>{n0(m.guests)}</td>
                <td className={g == null ? "" : g >= 0 ? "up" : "down"}>{g == null ? "–" : `${g >= 0 ? "+" : ""}${Math.round(g * 100)}%`}</td>
                <td>{n0(m.reservations)}</td>
                <td>{m.reservations ? `${Math.round((m.online / m.reservations) * 100)}%` : "–"}</td>
                <td>{n0(m.walkIns)}</td>
                <td>{n0(m.noshows)}</td>
                <td>{m.waitMin == null ? "–" : `${Math.round(m.waitMin)} min`}</td>
                <td>{m.rating == null ? "–" : `${m.rating.toFixed(1)} ★`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
