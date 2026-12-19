import { supabase } from "./supabase";

/** Shrink a photo in the browser before upload so guest pages load fast on phones. */
async function shrink(file: File, maxSide: number, keepAlpha: boolean): Promise<{ blob: Blob; ext: string; type: string }> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  c.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
  const type = keepAlpha ? "image/png" : "image/jpeg";
  const blob = await new Promise<Blob>((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error("Couldn't read that image."))), type, 0.82));
  return { blob, ext: keepAlpha ? "png" : "jpg", type };
}

/** Upload a cover photo or logo for a business and return its public link. */
export async function uploadBrandImage(businessId: string, file: File, kind: "cover" | "logo" | "event"): Promise<string> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) && !/\.(jpe?g|png|webp|heic)$/i.test(file.name)) {
    throw new Error("Choose a photo (JPG or PNG).");
  }
  const keepAlpha = kind === "logo" && file.type === "image/png";
  const { blob, ext, type } = await shrink(file, kind === "logo" ? 600 : kind === "event" ? 1600 : 2000, keepAlpha);
  const path = `${businessId}/${kind}-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from("branding").upload(path, blob, { contentType: type, cacheControl: "31536000", upsert: false });
  if (error) throw new Error(/row-level|not authorized|Unauthorized/i.test(error.message) ? "Only owners and managers can upload photos." : /bucket/i.test(error.message) ? "Run update-005-branding.sql in Supabase first." : error.message);
  return supabase.storage.from("branding").getPublicUrl(path).data.publicUrl;
}
