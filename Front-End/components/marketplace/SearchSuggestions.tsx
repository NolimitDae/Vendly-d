"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ImageIcon, Search, Store, Tag } from "lucide-react";
import { MarketplaceService } from "@/service/marketplace/marketplace.service";

export interface Suggestions {
  categories: { id: string; name: string }[];
  services: { id: string; title: string; image: string | null; category: string | null }[];
  vendors: { id: string; name: string | null; business_name: string | null; handle: string | null; logo_url: string | null; avatar_url: string | null; avg_rating: number | null }[];
}

/** Suggestions for what's typed (at least 2 letters), fetched once typing pauses. */
export function useSearchSuggestions(text: string, enabled = true) {
  const [found, setFound] = useState<Suggestions | null>(null);
  useEffect(() => {
    const q = text.trim();
    if (!enabled || q.length < 2 || !MarketplaceService.suggest) {
      setFound(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      MarketplaceService.suggest(q)
        .then((r: any) => live && setFound(r?.data?.data ?? null))
        .catch(() => live && setFound(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, enabled]);
  return found;
}

/**
 * The list under a search box while typing: matching kinds of service (picked as the category filter),
 * packages and vendors (each opens its page). Links keep their click when the box loses focus.
 */
export default function SearchSuggestions({
  text,
  open,
  onCategory,
  onSearch,
  onClose,
}: {
  text: string;
  open: boolean;
  onCategory: (c: { id: string; name: string }) => void;
  onSearch: () => void;
  onClose: () => void;
}) {
  const found = useSearchSuggestions(text, open);
  const q = text.trim();
  if (!open || !found || q.length < 2) return null;
  if (!found.categories.length && !found.services.length && !found.vendors.length) return null;

  const row = "flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-gray-700";
  const thumb = "relative grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-500";
  // keep focus in the box until the click lands
  const keep = (e: React.MouseEvent) => e.preventDefault();

  return (
    <div role="listbox" aria-label="Search suggestions" className="absolute left-0 right-0 top-full z-30 mt-2 overflow-hidden rounded-xl border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-800">
      <button type="button" role="option" aria-selected={false} onMouseDown={keep} onClick={onSearch} className={row}>
        <span className={thumb}><Search className="h-4 w-4" /></span>
        <span className="truncate text-sm text-gray-900 dark:text-white">Search for “{q}”</span>
      </button>
      {found.categories.map((c) => (
        <button key={c.id} type="button" role="option" aria-selected={false} onMouseDown={keep} onClick={() => onCategory(c)} className={row}>
          <span className={thumb}><Tag className="h-4 w-4" /></span>
          <span className="min-w-0">
            <span className="block truncate text-sm text-gray-900 dark:text-white">{c.name}</span>
            <span className="block text-xs text-gray-500 dark:text-gray-400">Kind of service</span>
          </span>
        </button>
      ))}
      {found.services.map((l) => (
        <Link key={l.id} href={`/marketplace/${l.id}`} role="option" aria-selected={false} onMouseDown={keep} onClick={onClose} className={row}>
          <span className={thumb}>
            {/* eslint-disable-next-line @next/next/no-img-element -- small thumbnail from the listing's own storage */}
            {l.image ? <img src={l.image} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="h-4 w-4" />}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm text-gray-900 dark:text-white">{l.title}</span>
            <span className="block truncate text-xs text-gray-500 dark:text-gray-400">{l.category ?? "Service"}</span>
          </span>
        </Link>
      ))}
      {found.vendors.map((v) => {
        const photo = v.logo_url || v.avatar_url;
        return (
          <Link key={v.id} href={v.handle ? `/v/${v.handle}` : `/marketplace/vendors/${v.id}`} role="option" aria-selected={false} onMouseDown={keep} onClick={onClose} className={row}>
            <span className={`${thumb} rounded-full`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- vendor's logo or photo */}
              {photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : <Store className="h-4 w-4" />}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm text-gray-900 dark:text-white">{v.business_name || v.name || "Vendor"}</span>
              <span className="block text-xs text-gray-500 dark:text-gray-400">Vendor{v.avg_rating != null ? ` · ★ ${Number(v.avg_rating).toFixed(1)}` : ""}</span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}
