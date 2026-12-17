import { ReactNode, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { applyBrand, APP_NAME } from "../App";
import { supabase } from "../lib/supabase";

const UPDATED = "December 1, 2026";

/**
 * Business name for the legal pages. Looked up by web name (/privacy/:slug);
 * ?name=… is a fallback so the registered brand name always shows for carrier reviewers.
 */
function useBrand(): string | null {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const fallback = (params.get("name") || "").trim().slice(0, 80) || null;
  const [name, setName] = useState<string | null>(fallback);
  useEffect(() => {
    if (!slug) return;
    supabase.rpc("get_join_info", { p_slug: slug }).then(({ data }) => {
      const d = data as { name: string; brand_color: string } | null;
      if (d?.name) { setName(d.name); applyBrand(d.brand_color); }
    });
  }, [slug]);
  return name;
}

function Shell({ title, brand, children }: { title: string; brand: string | null; children: ReactNode }) {
  useEffect(() => { document.title = brand ? `${title} · ${brand}` : title; }, [title, brand]);
  return (
    <div className="page" style={{ maxWidth: 720, lineHeight: 1.6 }}>
      <div className="logo">{brand || APP_NAME}</div>
      <h1 style={{ fontSize: 30, margin: "10px 0 4px" }}>{title}</h1>
      <p className="small">{brand ? `${brand} · ` : ""}Last updated {UPDATED}</p>
      {children}
    </div>
  );
}

/* ---------------- Privacy Policy ---------------- */
export function Privacy() {
  const brand = useBrand();
  const who = brand || "the restaurant";
  return (
    <Shell title="Privacy Policy" brand={brand}>
      <div className="card">
        <p>
          This Privacy Policy explains how {brand ? <b>{brand}</b> : "the restaurant"} ("we", "us") collects and uses information
          through our waitlist, reservations and text messages, operated with the {APP_NAME} waitlist service.
        </p>
        <h3>Information we collect</h3>
        <p>When you join our waitlist, we collect your name, mobile phone number and party size, plus any optional notes you give us,
          such as seating preference or a high chair. We also record when you joined and when you were seated.</p>
        <h3>How we use your information</h3>
        <p>We use your information only to manage the waitlist: to hold your place in line, estimate your wait, and send you text
          messages about your table or reservation, and one follow-up asking how your visit went. We do not use your phone number for marketing or advertising.</p>
        <h3>Sharing</h3>
        <p><b>We do not sell or share your SMS opt-in data or personal information with third parties for marketing purposes.</b></p>
        <p>Text messaging originator opt-in data and consent are not shared with any third parties. We share information only with the
          service providers that operate the waitlist and deliver our text messages (hosting, database and SMS delivery providers),
          and only as needed to provide this service.</p>
        <h3>How long we keep it</h3>
        <p>Waitlist records are kept for a limited time for daily operations and wait-time reporting, then deleted.</p>
        <h3>Your choices</h3>
        <p>You can reply STOP to any message to stop receiving texts. To ask us to delete your information, speak with the host at {who}.</p>
        <h3>Contact</h3>
        <p>Questions about this policy? Ask the host at {who}, or reply HELP to any of our texts.</p>
      </div>
    </Shell>
  );
}

/* ---------------- Terms & Conditions (with SMS Terms) ---------------- */
export default function Terms() {
  const brand = useBrand();
  const who = brand || "the restaurant";
  const program = brand ? `${brand} Waitlist Alerts` : "Restaurant Waitlist Alerts";
  return (
    <Shell title="Terms & Conditions" brand={brand}>
      <div className="card">
        <p>These Terms &amp; Conditions apply to the waitlist, reservations and text messages of {brand ? <b>{brand}</b> : "the restaurant"},
          operated with the {APP_NAME} waitlist service. By joining our waitlist you agree to these terms.</p>
        <h3>Waitlist</h3>
        <p>Wait times are estimates and may change. We do our best to seat parties in order, but party size, table availability and
          seating preferences can affect the order. If you don't return when your table is ready, we may release it to the next party.</p>
      </div>

      <div className="card">
        <h3>SMS Terms</h3>
        <ul style={{ paddingLeft: 20, margin: "6px 0" }}>
          <li><b>Program name:</b> {program}.</li>
          <li><b>Description:</b> {who} sends text messages to guests who join our waitlist, to confirm they're on the list and to tell them when their table is ready, and to guests who ask for texts about a reservation, to confirm and remind them of it. After the visit, we may send one message with a link to tell us how it went. We never send promotions or advertising.</li>
          <li><b>Reservations:</b> when you book online, you can check a box to get a confirmation and reminder text. Leave it unchecked and we won't text you about the reservation.</li>
          <li><b>How you opt in:</b> by agreeing when our host asks, "Would you like a text from {who} when your table is ready, plus a quick note after your visit asking how it went? Up to 4 texts per visit. Msg &amp; data rates may apply. Reply STOP anytime to opt out, or HELP for help," and giving your mobile number.</li>
          <li><b>Message frequency:</b> varies; up to 4 messages per visit.</li>
          <li><b>Message and data rates may apply.</b></li>
          <li><b>Opt out:</b> reply <b>STOP</b> at any time. You'll receive one final message confirming you've been unsubscribed.</li>
          <li><b>Help:</b> reply <b>HELP</b> for help, or ask the host at {who}.</li>
          <li>Consent to receive text messages is not a condition of joining the waitlist or of any purchase.</li>
          <li>Carriers are not liable for delayed or undelivered messages.</li>
          <li>Your information is handled as described in our <a className="linkish" href={location.pathname.replace("/terms", "/privacy") + location.search}>Privacy Policy</a>.</li>
        </ul>
      </div>
    </Shell>
  );
}
