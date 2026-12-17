// Shared by the browser (preview) and the send-sms function (real send),
// so the guest gets exactly the text the host saw.
export interface TemplateVars {
  name: string;
  business: string;
  wait?: number | null;
  link?: string;
  size?: number;
  date?: string;
  time?: string;
}

export function fillTemplate(tpl: string, v: TemplateVars): string {
  const first = (v.name || "").trim().split(/\s+/)[0] || "there";
  return tpl
    .replace(/\{name\}/g, first)
    .replace(/\{business\}/g, v.business)
    .replace(/\{wait\}/g, String(v.wait ?? 15))
    .replace(/\{link\}/g, v.link || "")
    .replace(/\{size\}/g, v.size ? `${v.size}` : "your party")
    .replace(/\{date\}/g, v.date || "")
    .replace(/\{time\}/g, v.time || "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export const feedbackLink = (origin: string, token: string) => `${origin.replace(/\/$/, "")}/f/${token}`;
export const statusLink = (origin: string, token: string) => `${origin.replace(/\/$/, "")}/s/${token}`;

/** "Fri, Dec 5" and "6:30 PM" in a given time zone (server) or the device's (browser). */
export function resDateTime(iso: string, timeZone?: string) {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone });
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  return { date, time };
}
