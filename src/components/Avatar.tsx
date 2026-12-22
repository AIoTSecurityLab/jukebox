/* eslint-disable @next/next/no-img-element */
export function Avatar({ src, name, size = 24 }: { src: string | null; name: string; size?: number }) {
  if (!src) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-zinc-700 font-semibold text-zinc-200"
        style={{ width: size, height: size, fontSize: size * 0.45 }}
      >
        {name.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return <img src={src} alt="" width={size} height={size} className="shrink-0 rounded-full" style={{ width: size, height: size }} />;
}

export function AlbumArt({ src, size = 48, className = "" }: { src: string | null; size?: number; className?: string }) {
  if (!src) return <div className={`shrink-0 rounded-md bg-zinc-800 ${className}`} style={{ width: size, height: size }} />;
  return <img src={src} alt="" width={size} height={size} className={`shrink-0 rounded-md object-cover ${className}`} style={{ width: size, height: size }} />;
}
