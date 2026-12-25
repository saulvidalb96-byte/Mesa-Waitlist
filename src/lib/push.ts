// Staff push notifications on this device (phone, tablet or computer).
import { supabase } from "./supabase";

export type AlertKind = "join" | "book" | "cancel" | "feedback";
export const ALL_KINDS: AlertKind[] = ["join", "book", "cancel", "feedback"];
const KINDS_KEY = "mesa.push.kinds";

export const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isInstalled = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

/** "ok", or why push can't work here yet. */
export function pushSupport(): "ok" | "ios-install" | "unsupported" {
  const has = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isIOS() && !isInstalled()) return "ios-install";      // iPhone/iPad only allow it from the Home Screen app
  return has ? "ok" : "unsupported";
}

async function registration() {
  return (await navigator.serviceWorker.getRegistration("/")) || navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== "ok") return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

export function savedKinds(): AlertKind[] {
  try { const k = JSON.parse(localStorage.getItem(KINDS_KEY) || "null"); if (Array.isArray(k)) return k.filter(x => ALL_KINDS.includes(x)); } catch { /* ignore */ }
  return [...ALL_KINDS];
}

const b64ToBytes = (b64: string) => {
  const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, c => c.charCodeAt(0));
};

function deviceName() {
  const ua = navigator.userAgent;
  const kind = /iPad/.test(ua) || (isIOS() && !/iPhone/.test(ua)) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android phone" : "Android tablet") : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows computer" : "Device";
  return kind;
}

/** Ask permission (must run from a tap), subscribe, and save this device for the business. */
export async function enablePush(businessId: string, kinds: AlertKind[]) {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(perm === "denied"
    ? "Notifications are blocked for this site. Allow them in this device's settings, then try again."
    : "Notifications weren't allowed.");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const res = await fetch("/api/push-key");
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.publicKey) throw new Error(body.error || "Couldn't reach the notification server.");
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(body.publicKey) });
  }
  await saveKinds(businessId, kinds, sub);
}

export async function saveKinds(businessId: string, kinds: AlertKind[], sub?: PushSubscription | null) {
  sub = sub || (await currentSubscription());
  if (!sub) throw new Error("Turn notifications on first.");
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  const { error } = await supabase.rpc("save_push_subscription", {
    p_business: businessId, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_kinds: kinds, p_device: deviceName(),
  });
  if (error) throw new Error(/function|does not exist/i.test(error.message) ? "Run update-011-push.sql in Supabase first." : error.message);
  localStorage.setItem(KINDS_KEY, JSON.stringify(kinds));
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await supabase.rpc("remove_push_subscription", { p_endpoint: sub.endpoint });
  await sub.unsubscribe();
}
