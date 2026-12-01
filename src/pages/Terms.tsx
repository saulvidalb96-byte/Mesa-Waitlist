import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { applyBrand, APP_NAME } from "../App";
import { supabase } from "../lib/supabase";

const UPDATED = "December 1, 2026";

/** Privacy policy + SMS terms. /terms is generic; /terms/:slug names the restaurant. */
export default function Terms() {
  const { slug } = useParams();
  const [biz, setBiz] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) return;
    supabase.rpc("get_join_info", { p_slug: slug }).then(({ data }) => {
      const d = data as { name: string; brand_color: string } | null;
      if (d) { setBiz(d.name); applyBrand(d.brand_color); }
    });
  }, [slug]);

  const who = biz || "the restaurant";
  useEffect(() => { document.title = `Privacy Policy & SMS Terms${biz ? " · " + biz : ""}`; }, [biz]);

  return (
    <div className="page" style={{ maxWidth: 720, lineHeight: 1.6 }}>
      <div className="logo">{biz || APP_NAME}</div>
      <h1 style={{ fontSize: 28, margin: "10px 0 4px" }}>Privacy Policy &amp; SMS Terms</h1>
      <p className="small">Waitlist text messages{biz ? ` from ${biz}` : ""} · Last updated {UPDATED}</p>

      <div className="card">
        <h3>What this covers</h3>
        <p>
          {biz ? `${biz} uses` : "Restaurants use"} the {APP_NAME} waitlist to hold guests' places in line and let them know by text when their table
          is ready. This page explains what we collect, how we use it, and your choices.
        </p>

        <h3>Information we collect</h3>
        <p>When you join the waitlist, either with the host or on our online check-in page, we collect your name, mobile phone number and party size,
          plus optional notes you give us, such as seating preference or a high chair. We also record when you joined and when you were seated.</p>

        <h3>How we use it</h3>
        <p>We use your information only to manage the waitlist: to hold your place, estimate your wait, and text you about your table.
          We do not use your number for marketing or advertising.</p>

        <h3>Sharing</h3>
        <p><b>We do not sell, rent or share your mobile number or SMS opt-in information with third parties or affiliates for marketing or
          promotional purposes.</b> Text messaging originator opt-in data and consent will not be shared with any third parties.
          We share information only with the service providers that run the waitlist and deliver the texts (for example, our hosting, database and SMS
          carriers), and only as needed to provide this service.</p>

        <h3>How long we keep it</h3>
        <p>Waitlist records are kept for a limited time for day-to-day operations and wait-time reporting, then deleted.
          You can ask {who} to delete your information at any time.</p>
      </div>

      <div className="card">
        <h3>SMS terms</h3>
        <ul style={{ paddingLeft: 20, margin: "6px 0" }}>
          <li><b>Program:</b> {biz ? `${biz} waitlist` : "Restaurant waitlist"} notifications.</li>
          <li><b>How you opt in:</b> by giving your mobile number to the host to join the waitlist, or by entering it and checking the consent box on our online check-in page.</li>
          <li><b>What we send:</b> a confirmation that you're on the list (with a link to see your place in line) and a message when your table is ready. Up to 3 messages per visit.</li>
          <li><b>Opt out:</b> reply <b>STOP</b> at any time to stop receiving texts. You'll get one message confirming you've opted out.</li>
          <li><b>Help:</b> reply <b>HELP</b> for help, or ask the host.</li>
          <li><b>Cost:</b> message and data rates may apply. Consent to receive texts is not a condition of joining the waitlist or of any purchase.</li>
          <li>Carriers are not liable for delayed or undelivered messages.</li>
        </ul>
      </div>

      <div className="card">
        <h3>Contact</h3>
        <p>Questions, or want your information deleted? Ask the host at {who}, or reply HELP to any of our texts.</p>
      </div>
    </div>
  );
}
