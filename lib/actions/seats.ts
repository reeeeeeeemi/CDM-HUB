"use server";

import { createClient } from "@/lib/supabase/server";
import { sendPush, type PushTarget } from "@/lib/push-send";

/**
 * Réserver une place chez un hôte, un siège dans une voiture.
 *
 * Tout se joue en base, dans les fonctions seat_* : elles verrouillent
 * l'offre avant de compter, et rendent les notifications à envoyer, déjà
 * rédigées pour chacun. Ici on ne fait que les appeler puis pousser.
 *
 * Un refus (complet pour le +1, pas « je viens »…) remonte tel quel
 * jusqu'à l'écran, dans `error`.
 */

export type SeatKind = "hosting" | "car";
type SeatPush = PushTarget & { body: string };

async function run(fn: string, args: Record<string, unknown>, eventId: string, title: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { error: error.message };

  const rows = (data ?? []) as SeatPush[];
  // Un texte par destinataire : on regroupe les appareils qui partagent le
  // même, pour un envoi par message.
  const byBody = new Map<string, PushTarget[]>();
  for (const r of rows) {
    const list = byBody.get(r.body) ?? [];
    list.push({ endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth, prefix: r.prefix });
    byBody.set(r.body, list);
  }
  // Une notification ratée ne doit pas faire croire que la réservation a
  // échoué : elle est faite.
  await Promise.allSettled(
    [...byBody].map(([body, targets]) =>
      sendPush(targets, { title, body, url: `/event/${eventId}`, tag: `seats:${eventId}` })
    )
  );
  return {};
}

export async function seatJoin(kind: SeatKind, eventId: string, hostId: string, title: string) {
  return run("seat_join", { k: kind, ev: eventId, host: hostId }, eventId, title);
}

export async function seatLeave(kind: SeatKind, eventId: string, title: string) {
  return run("seat_leave", { k: kind, ev: eventId }, eventId, title);
}

export async function seatPlusOne(kind: SeatKind, eventId: string, on: boolean, title: string) {
  return run("seat_plus_one", { k: kind, ev: eventId, plus: on }, eventId, title);
}

export async function seatKick(kind: SeatKind, eventId: string, guestId: string, title: string) {
  return run("seat_kick", { k: kind, ev: eventId, guest: guestId }, eventId, title);
}

/** L'hôte retire son offre : à appeler avant de la supprimer ou de la changer. */
export async function seatReleaseAll(kind: SeatKind, eventId: string, title: string) {
  return run("seat_release_all", { k: kind, ev: eventId }, eventId, title);
}

/** L'hôte a ajouté des places : la file avance, ceux qui montent sont prévenus. */
export async function seatSync(kind: SeatKind, eventId: string, title: string) {
  return run("seat_sync", { k: kind, ev: eventId }, eventId, title);
}
