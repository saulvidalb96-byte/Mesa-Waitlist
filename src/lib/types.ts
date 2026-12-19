export type Role = "owner" | "manager" | "host";
export type Status = "waiting" | "notified" | "seated" | "cancelled" | "noshow";

export interface Business {
  id: string;
  slug: string;
  name: string;
  brand_color: string;
  sms_ready: string;
  sms_added: string;
  sms_res_confirm?: string;
  sms_res_reminder?: string;
  res_duration_min?: number;
  timezone?: string;
  self_checkin: boolean;
  seat_options: string[];
  quote_options: number[];
  rooms?: string[];
  booking_enabled?: boolean;
  booking_open?: string;        // "07:00:00"
  booking_last?: string;        // "14:30:00"
  booking_slot_min?: number;
  booking_cap?: number;
  booking_min_party?: number;
  booking_max_party?: number;
  booking_days_ahead?: number;
  booking_closed_days?: number[];
  booking_note?: string | null;
  cover_url?: string | null;
  logo_url?: string | null;
  google_review_url?: string | null;
  sms_review?: string;
  review_trigger?: "prompt" | "auto" | "off";
}

export interface Membership {
  business_id: string;
  role: Role;
  businesses: Business;
}

export interface Party {
  id: string;
  business_id: string;
  name: string;
  phone: string | null;
  size: number;
  quote_min: number | null;
  seat: string | null;
  tags: string[];
  notes: string | null;
  status: Status;
  source: "host" | "guest" | "reservation";
  public_token: string;
  added_at: string;
  notified_at: string | null;
  seated_at: string | null;
  removed_at: string | null;
  table_id?: string | null;
  cleared_at?: string | null;
  reservation_id?: string | null;
  review_asked_at?: string | null;
  pager?: number | null;
  joined_table_ids?: string[];
}

export interface Feedback {
  id: string;
  party_id: string | null;
  guest_name: string | null;
  party_size: number | null;
  rating: number | null;
  comment: string | null;
  created_at: string;
  submitted_at: string | null;
  google_clicked_at: string | null;
}

export type Shape = "round" | "square" | "rect" | "booth" | "bar" | "counter";

export interface DiningTable {
  id: string;
  business_id: string;
  label: string;
  seats: number;
  shape: Shape;
  section: string | null;
  room?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  needs_bussing: boolean;
}

export type ResStatus = "booked" | "arrived" | "seated" | "cancelled" | "noshow";

export interface BookingEvent {
  id: string; business_id: string; event_date: string; title: string; note: string | null;
  open_time: string; last_time: string; slot_min: number; cap: number;
  min_party: number; max_party: number; enabled: boolean; created_at: string;
  image_url?: string | null;
}

export interface Reservation {
  id: string;
  business_id: string;
  name: string;
  phone: string | null;
  size: number;
  starts_at: string;
  duration_min: number;
  table_id: string | null;
  notes: string | null;
  tags: string[];
  status: ResStatus;
  source: "staff" | "online";
  party_id: string | null;
  confirmed_at: string | null;
  reminded_at: string | null;
  sms_consent?: boolean;
  email?: string | null;
  event_id?: string | null;
}

export interface Member {
  business_id: string;
  user_id: string;
  role: Role;
  email: string | null;
}

export const ACTIVE: Status[] = ["waiting", "notified"];
export const isActive = (p: Party) => ACTIVE.includes(p.status);
export const resIsOpen = (r: Reservation) => r.status === "booked" || r.status === "arrived";

/** A bar counter is drawn on the plan but can't be seated. */
/** Every table a party is using: its main table plus any pushed together with it. */
export const partyTables = (p: Pick<Party, "table_id" | "joined_table_ids">) =>
  p.table_id ? [p.table_id, ...(p.joined_table_ids || []).filter(id => id !== p.table_id)] : [];
export const isSeatable = (t: DiningTable) => t.shape !== "counter";
export const roomOf = (t: DiningTable) => t.room || "Dining room";
/** Rooms in tab order: the business's saved list, then any a table uses that isn't listed. */
export function roomList(saved: string[] | undefined, tables: DiningTable[]) {
  const out = [...(saved && saved.length ? saved : ["Dining room"])];
  for (const t of tables) if (!out.includes(roomOf(t))) out.push(roomOf(t));
  return out;
}
