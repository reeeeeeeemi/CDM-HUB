"use client";

/**
 * La barre du bas sur les pages hors du hub — Lieux, Moi, le groupe.
 *
 * Le + y ouvre le formulaire de création sur place. Il vit dans le hub, qu'on
 * ne charge qu'au premier appui : ces pages n'ont pas à payer son poids.
 */

import { useCallback, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";

import { cachedHub } from "@/lib/hub-data";
import type { Group } from "@/lib/group";
import BottomNav, { type Scale, type Tab } from "./bottom-nav";
import { needsYou } from "./home";
import { useCloseOnBack } from "./close-on-back";

const QuickAdd = dynamic(() => import("./crew-hub").then((m) => m.QuickAdd), { ssr: false });

const never = () => () => {};

export default function TabNav({ active, me, group }: { active: Tab; me: string; group: Group }) {
  const [scale, setScale] = useState<Scale | null>(null);
  const close = useCallback(() => setScale(null), []);
  // Le retour du navigateur referme le formulaire, comme dans le hub.
  useCloseOnBack(scale !== null, close);

  // Le point rouge d'après le dernier passage sur le hub : rien n'est
  // redemandé à la base pour lui. Faux côté serveur, qui n'a pas ce cache.
  const dot = useSyncExternalStore(
    never,
    () => {
      const hub = cachedHub(group.id);
      return hub ? needsYou(hub.events, me) : false;
    },
    () => false,
  );

  return (
    <>
      <BottomNav active={active} onAdd={setScale} dot={dot} />
      {scale && <QuickAdd me={me} group={group} scale={scale} onClose={close} />}
    </>
  );
}
