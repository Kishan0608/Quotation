import { cn } from "@/lib/cn";

const SEGMENTS = Array.from({ length: 12 }, (_, i) => i);

/**
 * The loading ring: 12 rounded bars round a circle, the bright one going clockwise and the ones
 * behind it fading out. Drawn in the text colour; `size` in px.
 */
export function RingSpinner({ size = 16, className, label }: { size?: number; className?: string; label?: string }) {
  return (
    <span className={cn("ring-spinner", className)} style={{ fontSize: size }} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {SEGMENTS.map((i) => (
        <span key={i} style={{ transform: `rotate(${i * 30}deg)`, animationDelay: `${((i - 12) / 12).toFixed(3)}s` }} />
      ))}
    </span>
  );
}
