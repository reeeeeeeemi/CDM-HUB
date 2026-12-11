"use client";

/**
 * La barre du bas : Events, Agenda, le + au milieu, Lieux, Moi.
 *
 * Une route par onglet, pour que le retour du navigateur et les liens
 * suivent. Absente de la fiche d'un event : on y entre et on en ressort, ce
 * n'est pas une destination.
 *
 * Le + demande d'abord quel genre de plan, puis laisse la page ouvrir le
 * formulaire par-dessus elle-même (`onAdd`) : on ne quitte pas l'onglet pour
 * créer un event.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, List, MapPin, Plus, Sparkles, Sun, UserRound } from "lucide-react";

import { afterOverlayBack, useCloseOnBack } from "./close-on-back";
import "./bottom-nav.css";

export type Tab = "events" | "agenda" | "lieux" | "moi";
export type Scale = "daily" | "big";

const TABS: { key: Tab; label: string; href: string; Icon: typeof List }[] = [
  { key: "events", label: "Events", href: "/", Icon: List },
  { key: "agenda", label: "Agenda", href: "/agenda", Icon: CalendarDays },
  { key: "lieux", label: "Lieux", href: "/lieux", Icon: MapPin },
  { key: "moi", label: "Moi", href: "/moi", Icon: UserRound },
];

/** Émis quand on retouche l'onglet ouvert : la page remonte, les menus se ferment. */
export const RETAP = "nav:retap";

export default function BottomNav({ active, onAdd, onTab, dot = false }: {
  /** Sur une sous-page (le groupe), l'onglet de son parent : Moi. */
  active: Tab;
  onAdd: (scale: Scale) => void;
  /** Laisse la page changer d'onglet elle-même ; vrai si elle s'en est chargée. */
  onTab?: (tab: Tab) => boolean;
  /** Point rouge sur Events : quelque chose attend ta réponse, ou un chat a parlé. */
  dot?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  // L'onglet touché s'allume tout de suite, sans attendre la page : le
  // serveur peut mettre un moment à répondre, l'appui doit se voir.
  const [pending, setPending] = useState<{ tab: Tab; from: string } | null>(null);
  const pathname = usePathname();
  const shown = pending && pending.from === pathname ? pending.tab : active;
  const stopPicking = useCallback(() => setPicking(false), []);
  // Le retour du navigateur (le geste de bord, le bouton d'Android) ferme le
  // panneau au lieu de quitter la page.
  useCloseOnBack(picking, stopPicking);

  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPicking(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);

  // Le formulaire empile sa propre entrée d'historique : on attend que celle
  // du panneau soit dépilée, sinon ce retour-là refermerait le formulaire.
  const pick = (scale: Scale) => {
    afterOverlayBack(() => onAdd(scale));
    setPicking(false);
  };

  const tab = (t: (typeof TABS)[number]) => {
    const on = shown === t.key;
    return (
      <Link key={t.key} href={t.href} className={"bn-tab" + (on ? " on" : "")} aria-current={on ? "page" : undefined}
        onClick={(e) => {
          // Retoucher l'onglet ouvert remonte en haut, comme partout ailleurs.
          if (active === t.key && window.location.pathname === t.href) {
            e.preventDefault();
            window.scrollTo({ top: 0, behavior: "smooth" });
            window.dispatchEvent(new Event(RETAP));
            return;
          }
          if (onTab?.(t.key)) { e.preventDefault(); return; }
          setPending({ tab: t.key, from: pathname });
        }}>
        <span className="bn-ic">
          <t.Icon size={22} strokeWidth={on ? 2.5 : 1.9} />
          {t.key === "events" && dot && <span className="bn-dot" aria-label="Du nouveau" />}
        </span>
        <span>{t.label}</span>
      </Link>
    );
  };

  return (
    <>
      {/* Réserve la hauteur de la barre en fin de page : rien ne reste caché dessous. */}
      <div className="bn-spacer" aria-hidden="true" />
      <nav className="bn" aria-label="Navigation">
        {TABS.slice(0, 2).map(tab)}
        <div className="bn-mid">
          <button type="button" className="bn-plus" aria-label="Ajouter un event" aria-haspopup="dialog"
            onClick={() => setPicking(true)}>
            <Plus size={28} strokeWidth={2.6} />
          </button>
        </div>
        {TABS.slice(2).map(tab)}
      </nav>

      {picking && (
        <>
          <div className="bn-sheet-bg" onClick={() => setPicking(false)} />
          <div className="bn-sheet" role="dialog" aria-label="Nouvel event">
            <div className="bn-grip" />
            <h3>Qu&apos;est-ce qu&apos;on prévoit ?</h3>
            <button type="button" onClick={() => pick("daily")}>
              <Sun size={22} />
              <span><b>Au quotidien</b><small>Une soirée, un resto, un ciné</small></span>
            </button>
            <button type="button" onClick={() => pick("big")}>
              <Sparkles size={22} />
              <span><b>Big event</b><small>Un voyage, un week-end, un festival</small></span>
            </button>
          </div>
        </>
      )}
    </>
  );
}
