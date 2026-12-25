import { notifyStaff } from "../lib/api";
import { FormEvent, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { BrandHero } from "../components/BrandHero";
import { applyBrand } from "../App";
import { supabase } from "../lib/supabase";
import { Spinner } from "../components/ui";

interface Info {
  business: string; brand_color: string; cover_url?: string | null; logo_url?: string | null;
  google_url: string | null; name: string; rating: number | null; comment: string | null; submitted: boolean;
}

const LABELS = ["", "Not good", "Could be better", "It was okay", "Really good", "Loved it"];

export default function GuestFeedback() {
  const { token = "" } = useParams();
  const [info, setInfo] = useState<Info | null | undefined>(undefined);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [count, setCount] = useState<number | null>(null);   // seconds until we open Google

  useEffect(() => {
    if (!/^[0-9a-f-]{36}$/i.test(token)) { setInfo(null); return; }
    supabase.rpc("get_feedback", { p_token: token }).then(({ data, error }) => {
      if (error || !data) return setInfo(null);
      const i = data as Info;
      setInfo(i); applyBrand(i.brand_color); document.title = i.business;
      if (i.submitted) { setRating(i.rating || 0); setComment(i.comment || ""); setDone(true); }
    });
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!rating) return setErr("Tap a star to rate your visit.");
    setBusy(true); setErr("");
    const { error } = await supabase.rpc("submit_feedback", { p_token: token, p_rating: rating, p_comment: comment });
    setBusy(false);
    if (error) return setErr("Couldn't send that. Check your connection and try again.");
    notifyStaff("feedback", token);
    setDone(true);
    if (info?.google_url) setCount(4);   // every guest, whatever they rated
  }

  useEffect(() => {
    if (count === null || !info?.google_url) return;
    if (count <= 0) { google(); window.location.href = info.google_url; return; }
    const t = window.setTimeout(() => setCount(c => (c === null ? null : c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [count, info]);

  function google() {
    supabase.rpc("feedback_google_click", { p_token: token }).then(() => undefined);
  }

  if (info === undefined) return <Spinner />;
  if (info === null) return (
    <div className="page center"><div className="card"><h3>This link has expired</h3><p className="small">Thanks for visiting us.</p></div></div>
  );

  const googleBtn = (primary: boolean) => info.google_url && (
    <a className={`btn ${primary ? "primary" : "ghost"} block`} href={info.google_url} target="_blank" rel="noopener noreferrer" onClick={google}>
      Leave a Google review
    </a>
  );

  return (
    <>
      <BrandHero name={info.business} cover={info.cover_url} logo={info.logo_url}>
        <p style={{ margin: "6px 0 0", opacity: .9 }}>{info.name ? `Thanks for coming in, ${info.name}` : "Thanks for coming in"}</p>
      </BrandHero>
      <div className="page center">
        {!done ? (
          <form className="card feedback" onSubmit={submit}>
            <h2>How was your visit?</h2>
            <div className="stars" role="radiogroup" aria-label="Your rating">
              {[1, 2, 3, 4, 5].map(n => (
                <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? "s" : ""}`}
                  className={n <= rating ? "on" : ""} onClick={() => { setRating(n); setErr(""); }}>★</button>
              ))}
            </div>
            <p className="star-label">{LABELS[rating] || "Tap to rate"}</p>
            <label className="f" htmlFor="fc">Anything you'd like us to know? <span className="small">(optional)</span></label>
            <textarea id="fc" className="in" maxLength={1000} rows={4}
              placeholder={rating && rating <= 3 ? "What could we have done better?" : "Your favorite dish, your server, anything at all"}
              value={comment} onChange={e => setComment(e.target.value)} />
            <div className="err">{err}</div>
            <button className="btn primary block" disabled={busy}>{busy ? "Sending…" : "Send feedback"}</button>
            {info.google_url && <p className="small" style={{ marginTop: 14 }}>
              Prefer to post publicly? <a className="linkish" href={info.google_url} target="_blank" rel="noopener noreferrer" onClick={google}>Leave a Google review</a>
            </p>}
          </form>
        ) : (
          <div className="card feedback">
            <h2>Gracias{info.name ? `, ${info.name}` : ""}!</h2>
            <div className="stars done" aria-label={`You rated ${rating} of 5`}>
              {[1, 2, 3, 4, 5].map(n => <span key={n} className={n <= rating ? "on" : ""}>★</span>)}
            </div>
            <p>Your feedback goes straight to our team.</p>
            {info.google_url && <>
              <p className="small" style={{ margin: "18px 0 12px" }}>
                {count !== null && count > 0
                  ? `Taking you to Google to share your experience in ${count}…`
                  : "Would you also share your experience on Google? It helps other guests find us."}
              </p>
              {googleBtn(true)}
              {count !== null && count > 0 && <button className="linkish" style={{ marginTop: 12 }} onClick={() => setCount(null)}>Stay on this page</button>}
            </>}
          </div>
        )}
      </div>
    </>
  );
}
