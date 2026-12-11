"use client";

import { createClient } from "@/lib/supabase/client";

/**
 * Traduction entre la base, normalisée, et la forme imbriquée que l'interface
 * manipule depuis le prototype. Tout ce qui touche à Supabase vit ici : les
 * composants ne connaissent que les fonctions de ce fichier.
 */

const supabase = createClient();

/**
 * Pseudos par identifiant, pour l'affichage. Rempli à chaque chargement, avec
 * les pseudos du groupe ouvert : chacun en a un par groupe.
 */
export const NAMES = {};
/** Dates de naissance par identifiant, pour le bandeau du jour J. */
export const BIRTHDAYS = {};
export const nameOf = (id) => NAMES[id] || "quelqu'un";

const ms = (iso) => (iso ? new Date(iso).getTime() : 0);

// ---------- lecture ----------

const EVENT_QUERY = `
  id, title, category, scale, city,
  starts_on, ends_on, starts_at, ends_at,
  place, place_url, place_id, description, links, modules,
  created_by, created_at, nudged_at,
  event_rsvps ( user_id, status ),
  event_comments ( id, author_id, body, created_at, reply_to, comment_reactions ( user_id, emoji ) ),
  event_todos ( id, label, done, kind, created_by, done_by, created_at ),
  date_options ( id, on_date, end_date, added_by, date_votes ( user_id ) ),
  place_options ( id, label, url, place_id, added_by, place_votes ( user_id ) ),
  event_transport ( user_id, mode, seats, at_date, at_time ),
  event_hosting ( user_id, seeking, spots ),
  event_seats ( kind, host_id, guest_id, plus_one, waiting, queued_at )
`;

/** Un message du chat : les réactions regroupées par emoji, avec qui. */
export function toMessage(c) {
  const reactions = {};
  for (const x of c.comment_reactions || []) (reactions[x.emoji] = reactions[x.emoji] || []).push(x.user_id);
  return { id: c.id, by: c.author_id, text: c.body, at: ms(c.created_at), replyTo: c.reply_to || "", reactions };
}

function toEvent(r) {
  const rsvps = {};
  for (const v of r.event_rsvps || []) rsvps[v.user_id] = v.status;

  return {
    id: r.id,
    title: r.title,
    category: r.category,
    scale: r.scale,
    city: r.city || "",
    date: r.starts_on || "",
    endDate: r.ends_on || "",
    time: r.starts_at ? r.starts_at.slice(0, 5) : "",
    endTime: r.ends_at ? r.ends_at.slice(0, 5) : "",
    place: r.place || "",
    placeUrl: r.place_url || "",
    placeId: r.place_id || "",
    description: r.description || "",
    links: r.links || [],
    modules: r.modules || undefined,
    createdBy: r.created_by,
    createdAt: ms(r.created_at),
    nudgedAt: ms(r.nudged_at),
    rsvps,
    comments: (r.event_comments || []).map(toMessage).sort((a, b) => a.at - b.at),
    // Rempli par loadHub : les messages des autres depuis la dernière lecture.
    unread: 0,
    todos: (r.event_todos || [])
      .map((t) => ({ id: t.id, text: t.label, kind: t.kind || "todo", done: t.done, by: t.created_by, doneBy: t.done_by }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    datePoll: (r.date_options || []).map((o) => ({
      id: o.id, date: o.on_date, endDate: o.end_date || "", by: o.added_by,
      votes: (o.date_votes || []).map((v) => v.user_id),
    })),
    placePoll: (r.place_options || []).map((o) => ({
      id: o.id, label: o.label, url: o.url || "", placeId: o.place_id || "", by: o.added_by,
      votes: (o.place_votes || []).map((v) => v.user_id),
    })),
    transport: (r.event_transport || []).map((t) => ({
      id: t.user_id, by: t.user_id, mode: t.mode, seats: t.seats, at: t.at_time ? t.at_time.slice(0, 5) : "", atDate: t.at_date || "",
    })),
    hosting: (r.event_hosting || []).map((h) => ({
      id: h.user_id, by: h.user_id, seeking: h.seeking, spots: h.spots,
    })),
    seats: toSeats(r.event_seats),
  };
}

/**
 * Les inscriptions chez les hôtes et dans les voitures, rangées par type
 * puis par ordre d'arrivée : c'est l'ordre de la file d'attente.
 */
function toSeats(rows) {
  const seats = { hosting: [], car: [] };
  for (const s of [...(rows || [])].sort((a, b) => ms(a.queued_at) - ms(b.queued_at))) {
    seats[s.kind]?.push({ host: s.host_id, guest: s.guest_id, plusOne: s.plus_one, waiting: s.waiting });
  }
  return seats;
}

/**
 * Relit ce qui fait le décompte d'un event — les offres et les
 * inscriptions — sans tout recharger. Sert après un shotgun, et quand le
 * temps réel signale qu'un autre a bougé.
 */
export async function loadSeats(eventId) {
  const { data, error } = await supabase.from("events")
    .select("event_transport ( user_id, mode, seats, at_date, at_time ), event_hosting ( user_id, seeking, spots ), event_seats ( kind, host_id, guest_id, plus_one, waiting, queued_at )")
    .eq("id", eventId).single();
  if (error) throw error;
  const e = toEvent({ ...data, id: eventId });
  return { transport: e.transport, hosting: e.hosting, seats: e.seats };
}

/**
 * Le décompte en direct : une inscription, une place libérée, une offre
 * qui change chez quelqu'un d'autre. On ne reconstruit rien à partir de
 * l'événement reçu : on relit, c'est plus sûr.
 *
 * Les suppressions ne se filtrent pas par event (Realtime ne le permet
 * pas) : elles arrivent avec la seule clé, qui contient l'event.
 */
export function subscribeSeats(eventId, onChange) {
  // Un shotgun touche plusieurs lignes d'un coup (l'inscription, la ligne
  // « cherche », la file qui avance) : une seule relecture pour la salve.
  let timer = null;
  const changed = () => { clearTimeout(timer); timer = setTimeout(onChange, 250); };
  let ch = supabase.channel(`seats:${eventId}`);
  for (const table of ["event_seats", "event_hosting", "event_transport"]) {
    ch = ch
      .on("postgres_changes", { event: "INSERT", schema: "public", table, filter: `event_id=eq.${eventId}` }, changed)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table, filter: `event_id=eq.${eventId}` }, changed)
      .on("postgres_changes", { event: "DELETE", schema: "public", table },
        ({ old }) => old?.event_id === eventId && changed());
  }
  ch.subscribe();
  return () => { clearTimeout(timer); supabase.removeChannel(ch); };
}

/**
 * Le dernier chargement, gardé en mémoire le temps de la session. Revenir
 * au hub depuis Réglages ou Nos lieux remonte l'écran : avec ça, il
 * s'affiche aussitôt et se met à jour derrière, au lieu d'un sablier.
 *
 * Seulement pour le même groupe : celui d'un autre ne doit pas s'afficher,
 * même une fraction de seconde.
 */
let lastHub = null;
export const cachedHub = (groupId) => (lastHub?.groupId === groupId ? lastHub : null);

/** Charge tout ce dont l'app a besoin pour un groupe, en une salve de requêtes. */
export async function loadHub(groupId) {
  const [members, departed, events, places, unread] = await Promise.all([
    // Seule cette liste dit qui est du groupe, et donc qui une relance
    // toucherait. Elle porte aussi les pseudos, propres à chaque groupe.
    supabase.from("members").select("user_id, pseudo, profiles ( birthday )").eq("group_id", groupId),
    // Ceux qui sont partis signent encore leurs events et commentaires.
    supabase.from("departed").select("user_id, pseudo").eq("group_id", groupId),
    supabase.from("events").select(EVENT_QUERY).eq("group_id", groupId).order("created_at", { ascending: false }),
    // Les lieux du groupe, et le chez-soi de chacun de ses membres.
    supabase.rpc("group_places", { g: groupId })
      .select("id, owner_id, name, address, door_code, access, wifi_name, wifi_password").order("name"),
    // Les messages non lus de chaque chat, comptés en base : ils suivent
    // d'un appareil à l'autre.
    supabase.rpc("chat_unread", { g: groupId }),
  ]);

  const error = members.error || departed.error || events.error || places.error || unread.error;
  if (error) throw error;

  for (const k of Object.keys(NAMES)) delete NAMES[k];
  for (const k of Object.keys(BIRTHDAYS)) delete BIRTHDAYS[k];
  for (const d of departed.data || []) NAMES[d.user_id] = d.pseudo;
  for (const m of members.data || []) {
    NAMES[m.user_id] = m.pseudo;
    if (m.profiles?.birthday) BIRTHDAYS[m.user_id] = m.profiles.birthday;
  }

  lastHub = {
    groupId,
    events: (events.data || []).map((r) => ({
      ...toEvent(r),
      unread: (unread.data || []).find((u) => u.event_id === r.id)?.unread || 0,
    })),
    members: (members.data || []).map((m) => m.user_id),
    places: (places.data || []).map((p) => ({
      id: p.id, ownerId: p.owner_id, name: p.name,
      address: p.address || "", doorCode: p.door_code || "", access: p.access || "",
      wifiName: p.wifi_name || "", wifiPassword: p.wifi_password || "",
    })),
  };
  return lastHub;
}

// ---------- écriture ----------
// Chaque fonction écrit une seule chose. L'interface met son état à jour de
// son côté ; ces appels persistent, ils ne relisent pas.

const orNull = (v) => (v ? v : null);

export async function insertEvent(e, me, groupId) {
  return supabase.from("events").insert({
    id: e.id, group_id: groupId, title: e.title, category: e.category, scale: e.scale,
    city: orNull(e.city), starts_on: orNull(e.date), ends_on: orNull(e.endDate),
    starts_at: orNull(e.time), ends_at: orNull(e.endTime),
    place: orNull(e.place), place_id: orNull(e.placeId), description: orNull(e.description),
    links: e.links || [], modules: e.modules, created_by: me,
  });
}

export const deleteEvent = (id) => supabase.from("events").delete().eq("id", id);

export const patchEvent = (id, patch) => supabase.from("events").update(patch).eq("id", id);

export const setRsvp = (eventId, me, status) =>
  status === null
    ? supabase.from("event_rsvps").delete().eq("event_id", eventId).eq("user_id", me)
    : supabase.from("event_rsvps").upsert({ event_id: eventId, user_id: me, status, updated_at: new Date().toISOString() });

// ---------- le chat ----------
export const addComment = (id, eventId, me, text, replyTo) =>
  supabase.from("event_comments").insert({ id, event_id: eventId, author_id: me, body: text, reply_to: orNull(replyTo) });
export const delComment = (id) => supabase.from("event_comments").delete().eq("id", id);
export const react = (commentId, eventId, me, emoji, on) =>
  on
    ? supabase.from("comment_reactions").insert({ comment_id: commentId, event_id: eventId, user_id: me, emoji })
    : supabase.from("comment_reactions").delete().eq("comment_id", commentId).eq("user_id", me).eq("emoji", emoji);
// Une requête Supabase ne part que lorsqu'on l'attend. Lancée sans suite,
// celle-ci n'arrivait jamais : rien n'était marqué lu, les non-lus revenaient
// à chaque ouverture et la base ne notifiait plus personne après la première
// fois — elle attend une lecture avant de prévenir à nouveau.
export const markChatRead = (eventId) =>
  supabase.rpc("mark_chat_read", { event_id: eventId }).then(() => {});

/**
 * Le chat d'un event en direct : messages et réactions des autres arrivent
 * sans recharger. Le RLS s'applique au temps réel comme aux lectures.
 *
 * Les suppressions ne se filtrent pas par event (Realtime ne le permet
 * pas) : elles arrivent avec la seule clé, et l'appelant ignore celles qui
 * ne le concernent pas.
 */
export function subscribeChat(eventId, on) {
  const ch = supabase
    .channel(`chat:${eventId}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "event_comments", filter: `event_id=eq.${eventId}` },
      ({ new: c }) => on.message(toMessage(c)))
    .on("postgres_changes", { event: "DELETE", schema: "public", table: "event_comments" },
      ({ old }) => old?.id && on.messageGone(old.id))
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "comment_reactions", filter: `event_id=eq.${eventId}` },
      ({ new: r }) => on.reaction(r.comment_id, r.user_id, r.emoji, true))
    .on("postgres_changes", { event: "DELETE", schema: "public", table: "comment_reactions" },
      ({ old }) => old?.comment_id && on.reaction(old.comment_id, old.user_id, old.emoji, false))
    .subscribe();
  return () => { supabase.removeChannel(ch); };
}

export const addTodo = (id, eventId, me, label, kind) =>
  supabase.from("event_todos").insert({ id, event_id: eventId, created_by: me, label, kind });
export const setTodoDone = (id, done, me) =>
  supabase.from("event_todos").update({ done, done_by: done ? me : null }).eq("id", id);
export const delTodo = (id) => supabase.from("event_todos").delete().eq("id", id);

export const addDateOption = (id, eventId, me, date, endDate) =>
  supabase.from("date_options").insert({ id, event_id: eventId, added_by: me, on_date: date, end_date: orNull(endDate) });
export const delDateOption = (id) => supabase.from("date_options").delete().eq("id", id);
export const voteDate = (optionId, me, on) =>
  on
    ? supabase.from("date_votes").insert({ option_id: optionId, user_id: me })
    : supabase.from("date_votes").delete().eq("option_id", optionId).eq("user_id", me);

export const addPlaceOption = (id, eventId, me, label, url, placeId) =>
  supabase.from("place_options").insert({ id, event_id: eventId, added_by: me, label, url: orNull(url), place_id: orNull(placeId) });
export const delPlaceOption = (id) => supabase.from("place_options").delete().eq("id", id);
export const votePlace = (optionId, me, on) =>
  on
    ? supabase.from("place_votes").insert({ option_id: optionId, user_id: me })
    : supabase.from("place_votes").delete().eq("option_id", optionId).eq("user_id", me);

export const setTransport = (eventId, me, entry) =>
  supabase.from("event_transport").upsert({
    event_id: eventId, user_id: me, mode: entry.mode,
    seats: entry.seats || 0, at_date: orNull(entry.atDate), at_time: orNull(entry.at),
  });
export const delTransport = (eventId, me) =>
  supabase.from("event_transport").delete().eq("event_id", eventId).eq("user_id", me);

export const setHosting = (eventId, me, entry) =>
  supabase.from("event_hosting").upsert({
    event_id: eventId, user_id: me, seeking: entry.seeking, spots: entry.spots || 0,
  });
export const delHosting = (eventId, me) =>
  supabase.from("event_hosting").delete().eq("event_id", eventId).eq("user_id", me);

