"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface Box {
  left: number;
  right: number;
}

/**
 * A row of links with a glass highlight behind the one being pointed at (or focused). It flows from
 * link to link like a drop: the edge in front moves first and the one behind catches up. Decoration
 * only: the current page is marked by the links themselves. Links need no wrapper of their own.
 */
export default function GlideNav({ children, className }: { children: ReactNode; className?: string }) {
  const nav = useRef<HTMLElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [shown, setShown] = useState(false);
  const [forward, setForward] = useState(true);

  const follow = (target: EventTarget) => {
    const link = (target as HTMLElement).closest?.("a");
    if (!link || !nav.current?.contains(link)) return;
    const next = { left: link.offsetLeft, right: nav.current.offsetWidth - link.offsetLeft - link.offsetWidth };
    // appears in place, then glides between links
    if (shown && box) setForward(next.left >= box.left);
    setBox(next);
    setShown(true);
  };

  const lead = "0.28s var(--glide)";
  const trail = "0.5s var(--glide)";
  const style: CSSProperties = box
    ? {
        left: box.left,
        right: box.right,
        opacity: shown ? 1 : 0,
        transition: shown ? `left ${forward ? trail : lead}, right ${forward ? lead : trail}, opacity 0.2s` : "opacity 0.25s",
      }
    : { opacity: 0 };

  return (
    <nav
      ref={nav}
      className={cn("relative", className)}
      onPointerOver={(e) => e.pointerType === "mouse" && follow(e.target)}
      onPointerLeave={() => setShown(false)}
      onFocus={(e) => follow(e.target)}
      onBlur={() => setShown(false)}
    >
      <span aria-hidden="true" data-glide className="glide-pill [pointer-events:none] absolute inset-y-0" style={style} />
      {children}
    </nav>
  );
}
