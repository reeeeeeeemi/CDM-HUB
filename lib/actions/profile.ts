"use server";

import { revalidatePath } from "next/cache";

import { actionUser, createClient } from "@/lib/supabase/server";
import { isPseudoTaken } from "@/lib/group";

/**
 * Ville dont on veut être prévenu quand un event y est publié.
 * Stockée sur profiles.city — la politique RLS « chacun modifie sa fiche »
 * garantit qu'on n'écrit que la sienne.
 */
export async function setNotifyCity(city: string) {
  const supabase = await createClient();

  const { user, error: authError } = await actionUser(supabase);

  if (!user) return { error: authError };

  const { error } = await supabase
    .from("profiles")
    .update({ city: city.trim() || null })
    .eq("id", user.id);

  if (error) return { error: error.message };

  revalidatePath("/");
  return {};
}

/** Les trois interrupteurs de notification, sur la fiche de chacun. */
export async function setNotifyPrefs(prefs: {
  big?: boolean;
  city?: boolean;
  mine?: boolean;
  joined?: boolean;
  nudge?: boolean;
  birthday?: boolean;
  digest?: boolean;
  chat?: boolean;
  seats?: boolean;
}) {
  const supabase = await createClient();

  const { user, error: authError } = await actionUser(supabase);

  if (!user) return { error: authError };

  // Seules les clés fournies sont écrites : l'interface n'envoie que
  // l'interrupteur qu'on vient de basculer.
  const patch: Record<string, boolean> = {};
  if (prefs.big !== undefined) patch.notify_big = prefs.big;
  if (prefs.city !== undefined) patch.notify_city = prefs.city;
  if (prefs.mine !== undefined) patch.notify_mine = prefs.mine;
  if (prefs.joined !== undefined) patch.notify_joined = prefs.joined;
  if (prefs.nudge !== undefined) patch.notify_nudge = prefs.nudge;
  if (prefs.birthday !== undefined) patch.notify_birthday = prefs.birthday;
  if (prefs.digest !== undefined) patch.notify_digest = prefs.digest;
  if (prefs.chat !== undefined) patch.notify_chat = prefs.chat;
  if (prefs.seats !== undefined) patch.notify_seats = prefs.seats;
  if (Object.keys(patch).length === 0) return {};

  const { error } = await supabase.from("profiles").update(patch).eq("id", user.id);

  if (error) return { error: error.message };

  revalidatePath("/");
  return {};
}

/** Les villes dont on veut être prévenu. Le champ ville du profil reste à
 *  part : il dit où l'on vit, et sert à ouvrir l'onglet quotidien. */
export async function setNotifyCities(cities: string[]) {
  const supabase = await createClient();

  const { user, error: authError } = await actionUser(supabase);

  if (!user) return { error: authError };

  const { error } = await supabase
    .from("profiles")
    .update({ notify_cities: cities })
    .eq("id", user.id);

  if (error) return { error: error.message };

  revalidatePath("/");
  return {};
}

/**
 * Changer son blaze dans un groupe. Chacun en a un par groupe ; le dernier
 * choisi devient aussi celui que proposera le prochain groupe rejoint.
 */
export async function setPseudo(groupId: string, pseudo: string) {
  const name = pseudo.trim();
  if (name.length < 2) return { error: "Deux caractères minimum." };
  if (name.length > 40) return { error: "Quarante caractères maximum." };

  const supabase = await createClient();

  const { user, error: authError } = await actionUser(supabase);

  if (!user) return { error: authError };

  const { error } = await supabase
    .from("members")
    .update({ pseudo: name })
    .eq("group_id", groupId)
    .eq("user_id", user.id);

  if (isPseudoTaken(error)) return { error: "Ce pseudo est déjà pris dans le groupe." };
  if (error) return { error: error.message };

  await supabase.from("profiles").update({ pseudo: name }).eq("id", user.id);

  revalidatePath("/");
  return {};
}

/** Sa date de naissance, ou rien pour l'effacer. */
export async function setBirthday(date: string) {
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Date invalide." };

  const supabase = await createClient();

  const { user, error: authError } = await actionUser(supabase);

  if (!user) return { error: authError };

  const { error } = await supabase
    .from("profiles")
    .update({ birthday: date || null })
    .eq("id", user.id);

  if (error) return { error: error.message };

  revalidatePath("/");
  return {};
}
