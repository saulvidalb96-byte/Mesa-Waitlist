import { notifyStaff } from "../lib/api";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { BrandHero } from "../components/BrandHero";
import { applyBrand } from "../App";
import { supabase } from "../lib/supabase";
import { Spinner } from "../components/ui";

interface R {
  business: string; brand_color: string; slug: string; timezone: string;
  name: string; size: number; starts_at: string; status: string; can_cancel: boolean; event?: string | null;
  cover_url?: string | null; logo_url?: string | null;
}

export default function GuestReservation() {
  const { token = "" } = useParams();
  const [r, setR] = useState<R | null | undefined>(undefined);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!/^[0-9a-f-]{36}$/i.test(token)) return setR(null);
    const { data, error } = await supabase.rpc("get_guest_reservation", { p_token: token });
    if (error) return setR(null);
    setR((data as R) || null);
    if (data) { applyBrand((data as R).brand_color); document.title = `Your reservation · ${(data as R).business}`; }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  async function cancel() {
    setBusy(true);
    await supabase.rpc("guest_cancel_reservation", { p_token: token });
    notifyStaff("cancel_res", token);
    await load(); setBusy(false); setConfirm(false);
  }

  if (r === undefined) return <Spinner />;
  if (r === null) return <div className="page center"><div className="card"><h3>Reservation not found</h3><p className="small">This link may have expired. Please call the restaurant.</p></div></div>;

  const d = new Date(r.starts_at);
  const date = d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: r.timezone });
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: r.timezone });
  const end = new Date(d.getTime() + 90 * 60000);
  const gcal = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(`${r.event ? `${r.event} at ` : ""}${r.business}, party of ${r.size}`)}&dates=${d.toISOString().replace(/[-:]|\.\d{3}/g, "")}/${end.toISOString().replace(/[-:]|\.\d{3}/g, "")}`;
  const cancelled = r.status === "cancelled" || r.status === "noshow";

  return (
    <>
      <BrandHero name={r.business} cover={r.cover_url} logo={r.logo_url}>
        <p style={{ margin: "6px 0 0", opacity: .85 }}>{cancelled ? "Reservation cancelled" : `You're booked, ${r.name}`}</p>
      </BrandHero>
      <div className="page center">
        <div className="card" style={{ marginTop: 0 }}>
          {r.event && <p className="ev-tag">{r.event}</p>}
          <div className="serif" style={{ fontSize: 30 }}>{time}</div>
          <p style={{ margin: "4px 0 0", fontSize: 18 }}>{date}</p>
          <p className="small" style={{ marginTop: 6 }}>Party of {r.size}</p>
          {r.status === "seated" && <p style={{ color: "var(--sage)" }}>You've been seated. Enjoy!</p>}
          {cancelled && <p className="small">This reservation is no longer active.</p>}
        </div>

        {!cancelled && r.status !== "seated" && <>
          <a className="btn ghost block" style={{ marginTop: 14 }} href={gcal} target="_blank" rel="noopener">Add to Google Calendar</a>
          <p className="small" style={{ marginTop: 14 }}>Save this page. You can use it to cancel if your plans change.</p>
          {r.can_cancel && (confirm ? (
            <div className="card">
              <p>Cancel this reservation?</p>
              <div className="foot" style={{ marginTop: 8 }}>
                <button className="btn ghost" onClick={() => setConfirm(false)}>Keep it</button>
                <button className="btn danger" disabled={busy} onClick={cancel}>{busy ? "Cancelling…" : "Yes, cancel"}</button>
              </div>
            </div>
          ) : <button className="linkish" style={{ marginTop: 10 }} onClick={() => setConfirm(true)}>Cancel reservation</button>)}
        </>}
        <p style={{ marginTop: 24 }}><Link className="linkish" to={`/reserve/${r.slug}`}>Make another reservation</Link></p>
      </div>
    </>
  );
}
