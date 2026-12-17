import { ReactNode } from "react";

/** Guest page header: the restaurant's photo (if any) behind its logo and name. */
export function BrandHero({ name, cover, logo, children }: { name: string; cover?: string | null; logo?: string | null; children?: ReactNode }) {
  const safe = (u?: string | null) => (u && /^https:\/\//.test(u) ? u : null);
  const c = safe(cover), l = safe(logo);
  return (
    <div className={`hero ${c ? "photo" : ""}`} style={c ? { backgroundImage: `linear-gradient(180deg, rgba(18,10,6,.10) 0%, rgba(18,10,6,.38) 45%, rgba(18,10,6,.82) 100%), url("${encodeURI(c)}")` } : undefined}>
      {l && <img className="hero-logo" src={l} alt={`${name} logo`} />}
      <h1>{name}</h1>
      {children}
    </div>
  );
}
