"use client";

import { useEffect } from "react";

// ---------- retour navigateur ----------
/**
 * Empile une entrée d'historique tant qu'une vue superposée est ouverte —
 * fiche d'event, formulaire de création — et la referme quand le navigateur
 * revient en arrière.
 *
 * Sans ça l'app ne navigue nulle part aux yeux du navigateur : ouvrir un
 * event ne change qu'un état React. Le geste de bord sur iOS et le bouton
 * retour sur Android quittaient donc l'app au lieu de revenir à la liste.
 *
 * `close` doit être stable (useCallback) : une fonction recréée à chaque
 * rendu relancerait l'effet, et empilerait une entrée par rendu.
 */
export function useCloseOnBack(open, close) {
  useEffect(() => {
    if (!open) return;
    window.history.pushState({ hubOverlay: true }, "");
    const onPop = () => close();
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      // Fermeture par un bouton de l'app : l'entrée empilée n'a plus d'objet.
      // La retirer évite de laisser derrière soi un retour qui ne fait rien.
      if (window.history.state?.hubOverlay) window.history.back();
    };
  }, [open, close]);
}


/**
 * Lance `next` une fois dépilée l'entrée d'historique d'une vue superposée
 * (voir useCloseOnBack), tout de suite s'il n'y en a pas.
 */
export function afterOverlayBack(next) {
  if (!window.history.state?.hubOverlay) return next();
  window.addEventListener("popstate", () => setTimeout(next), { once: true });
}
