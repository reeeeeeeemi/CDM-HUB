"use client";

/**
 * Ce qui s'affiche pendant que le serveur prépare une page : quelques blocs
 * gris, et la barre du bas déjà sur le bon onglet. Sans ça, toucher Lieux ou
 * Moi ne changeait rien à l'écran le temps de la réponse.
 */

import { usePathname } from "next/navigation";

import BottomNav, { type Tab } from "./bottom-nav";

const TAB_OF: Record<string, Tab> = {
  "/": "events",
  "/agenda": "agenda",
  "/lieux": "lieux",
  "/moi": "moi",
  "/groupe": "moi",
};

// Le + attend la vraie page : il n'y a encore rien par-dessus quoi l'ouvrir.
const later = () => {};

export default function TabSkeleton() {
  const tab = TAB_OF[usePathname()];
  return (
    <div className="sk" aria-busy="true" aria-label="Chargement">
      <div className="sk-title" />
      <div className="sk-card tall" />
      <div className="sk-card" />
      <div className="sk-card" />
      <div className="sk-card" />
      {tab && <BottomNav active={tab} onAdd={later} />}
    </div>
  );
}
