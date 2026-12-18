"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef, createContext, useContext } from "react";
import {
  Plus, CalendarDays, MapPin, ChevronLeft, ChevronDown, Check, HelpCircle,
  X, Trash2, Sparkles, Wallet, MessageCircle, Link2,
  ExternalLink, ListTodo, CheckCircle2, Circle, CalendarClock, Lock,
  Car, Plane, TrainFront, UserPlus, Navigation, AlertTriangle, CalendarPlus,
  House, Map as MapIcon, MapPinned, ShoppingCart, BedDouble, Share2, Pencil, BellRing, KeyRound, Building, Wifi, Copy,
  Hourglass,
} from "lucide-react";

/* ------------------------------------------------------------------ *
 *  HUB Events — le hub de plans d'un groupe d'amis
 *  NOTE backend (Supabase) : notifications push quand un event est créé
 *  dans une ville suivie / en global ; synchro Google Calendar (OAuth)
 *  pour remplir les Dispos via free/busy. Apple = pas d'API propre.
 * ------------------------------------------------------------------ */

// ---------- données ----------
// Tout passe par lib/hub-data : la base est normalisée, l'interface travaille
// sur la forme imbriquée héritée du prototype, et la traduction vit là-bas.
import * as db from "@/lib/hub-data";
import { nameOf, BIRTHDAYS } from "@/lib/hub-data";
import { APP_NAME } from "@/lib/brand";
import { categoryOf, groupCategories, CATEGORIES } from "@/lib/catalog";
import { cityEmoji as cityEmojiIn, groupBadge } from "@/lib/group";
import { rememberGroup, openGroup } from "@/lib/actions/group";
import { notifyNewEvent, notifyEventActivity, notifyAttendees, nudgeEvent, notifyChat } from "@/lib/actions/push";
import { seatJoin, seatLeave, seatPlusOne, seatKick, seatReleaseAll, seatSync } from "@/lib/actions/seats";
import Chat, { CHAT_CSS } from "./chat";
import Home, { needsYou } from "./home";
import BottomNav, { RETAP } from "./bottom-nav";
import { useCloseOnBack, afterOverlayBack } from "./close-on-back";
import { useRouter } from "next/navigation";

// ---------- config ----------
// Les catégories viennent du catalogue (lib/catalog.ts) ; chaque groupe en
// choisit quelques-unes. Les villes, elles, sont celles du groupe.

/**
 * Le groupe ouvert : ses villes et ses catégories. Lu là où il sert, plutôt
 * que passé de main en main à travers toute la fiche.
 */
const GroupCtx = createContext({ id: "", name: "", emoji: null, cities: [], categories: [] });

/** Les villes du groupe. Une ville hors liste garde une épingle. */
function useCities() {
  const { cities } = useContext(GroupCtx);
  return useMemo(() => ({
    list: cities.map((c) => c.name),
    has: (name) => cities.some((c) => c.name === name),
    emoji: (name) => cityEmojiIn(cities, name),
  }), [cities]);
}
// Initiales : une lettre par mot, deux au plus. « Ankara Messi » → AM,
// « Kenny » → KE. Sert de pastille devant le nom, jamais à sa place.
const initials = (name) => {
  const w = String(name || "").trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : String(name || "").slice(0, 2)).toUpperCase();
};
// `time` dit quelle heure a du sens pour ce mode — et donc s'il faut
// afficher le champ. Toujours facultatif.
const TRANSPORT = {
  voiture: { label: "Je conduis",        icon: Car,        color: "#0F766E", driver: true, time: "depart" },
  covoit:  { label: "Cherche une place", icon: UserPlus,   color: "#B45309", seeker: true },
  train:   { label: "En train",          icon: TrainFront, color: "#2563EB", time: "arrivee" },
  avion:   { label: "En avion",          icon: Plane,      color: "#7C3AED", time: "arrivee" },
  autre:   { label: "Par mes moyens",    icon: Navigation, color: "#64748B" },
};
const TIME_LABEL = { depart: "Départ", arrivee: "Arrivée sur place" };
const TIME_SHORT = { depart: "part", arrivee: "arrive" };
// « part le sam. 12 oct. à 08:00 », ou la moitié qu'on a renseignée.
const tripWhen = (verb, date, time) =>
  [verb, date && `le ${shortDate(date)}`, time && `à ${time}`].filter(Boolean).join(" ");
// modules par défaut selon le type d'event
// Big comme quotidien : rien par défaut, on coche ce dont on a besoin.
const MODULES_BIG   = { transport: false, hosting: false, datePoll: false, placePoll: false, todos: false, courses: false, comments: false };
// Un event quotidien part vierge : on ajoute seulement ce dont on a besoin.
const MODULES_DAILY = { transport: false, hosting: false, datePoll: false, placePoll: false, todos: false, courses: false, comments: false };
const MODULE_LABELS = [
  ["transport", "Qui y va comment"],
  ["hosting", "Qui peut héberger"],
  ["datePoll", "Sondage de dates"],
  ["placePoll", "Sondage de lieu"],
  ["todos", "To-Do"],
  ["courses", "Liste de courses"],
];

// Ce que chaque section apportera à l'event — sert l'aperçu du formulaire.
const MODULE_META = {
  transport: { icon: Car,           title: "Qui y va comment ?",  hint: "Chacun dit s'il conduit, cherche une place, ou arrive en train." },
  hosting:   { icon: BedDouble,     title: "Qui peut héberger ?", hint: "Qui offre des places, qui cherche un lit." },
  datePoll:  { icon: CalendarClock, title: "Sondage de dates",    hint: "Proposez des créneaux, chacun vote selon ses dispos." },
  placePoll: { icon: MapPinned,     title: "Sondage de lieu",     hint: "Proposez des endroits avec leur lien Maps, chacun vote." },
  todos:     { icon: ListTodo,      title: "To-Do",               hint: "Ce qu'il y a à faire, chacun coche ce qu'il prend en charge." },
  courses:   { icon: ShoppingCart,  title: "Liste de courses",    hint: "Ce qu'il faut acheter, et qui le ramène." },
};

// Les identifiants sont générés ici pour que l'affichage optimiste et la
// ligne écrite en base portent le même id.
//
// crypto.randomUUID n'existe qu'en contexte sécurisé : en HTTPS ou sur
// localhost, mais pas sur http://192.168.x.x, d'où un repli. getRandomValues,
// lui, reste disponible partout.
const uid = () => {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variante RFC 4122
  const h = [...b].map((x) => x.toString(16).padStart(2, "0"));
  return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h.slice(6, 8).join("")}-${h.slice(8, 10).join("")}-${h.slice(10, 16).join("")}`;
};
const normUrl = (u) => (!u ? "" : /^https?:\/\//i.test(u) ? u : "https://" + u);
// Toujours le jour local : toISOString donne celui de Londres, et entre
// minuit et deux heures du matin à Paris on était encore la veille.
const pad2 = (n) => String(n).padStart(2, "0");
const localIso = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const todayStr = () => localIso(new Date());
const isPastEvent = (e) => Boolean((e.endDate || e.date) && (e.endDate || e.date) < todayStr());

const mapsSearch = (address) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

/**
 * Qui fête son anniv aujourd'hui, avec son âge. Un 29 février se fête le 28
 * les années qui n'en ont pas — la même règle que la notification du matin.
 */
function birthdaysToday(birthdays) {
  const now = new Date();
  const m = now.getMonth() + 1, d = now.getDate(), y = now.getFullYear();
  const leap = new Date(y, 1, 29).getDate() === 29;
  return Object.entries(birthdays).flatMap(([id, iso]) => {
    const [by, bm, bd] = iso.split("-").map(Number);
    const hit = (bm === m && bd === d) || (!leap && bm === 2 && bd === 29 && m === 2 && d === 28);
    return hit ? [{ id, age: y - by }] : [];
  });
}

/** « Rémi », « Rémi et Léa », « Rémi, Léa et Tom ». */
function joinNames(names) {
  return names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " et " + names.at(-1);
}

const CONFETTI_COLORS = ["#FDE047", "#FFFFFF", "#A5F3FC", "#FDBA74", "#C4B5FD"];
// Tirés une fois pour toutes : la pluie est la même d'un rendu à l'autre.
const CONFETTI = Array.from({ length: 28 }, (_, i) => ({
  left: (i * 37) % 100,
  delay: ((i * 53) % 90) / 100,
  dur: 1.6 + ((i * 29) % 10) / 10,
  rot: (i * 71) % 360,
  color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
}));

/**
 * La carte du jour J, en tête de l'accueil. Une seule carte même à plusieurs
 * fêtés ; la personne fêtée y lit un mot pour elle. Les confettis ne tombent
 * qu'à la première ouverture du jour, sur cet appareil.
 */
function BirthdayCard({ people, me }) {
  const [burst, setBurst] = useState(false);
  const ids = people.map((p) => p.id).join(",");

  useEffect(() => {
    if (!ids) return;
    const now = new Date();
    const key = `bday-confetti:${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    try {
      if (localStorage.getItem(key)) return;
    } catch { /* stockage bloqué : la fête sans confettis */ return; }
    // Un temps pour que la carte soit à l'écran avant la pluie. Le jour n'est
    // marqué qu'au départ des confettis : un effet annulé avant ne le grille pas.
    const start = setTimeout(() => {
      try { localStorage.setItem(key, "1"); } catch { /* tant pis */ }
      setBurst(true);
    }, 200);
    const stop = setTimeout(() => setBurst(false), 3700);
    return () => { clearTimeout(start); clearTimeout(stop); };
  }, [ids]);

  if (!people.length) return null;
  const mine = people.find((p) => p.id === me);
  const others = people.filter((p) => p.id !== me);

  let title, sub;
  if (mine) {
    title = <>Joyeux anniv <b>{nameOf(me)}</b> !</>;
    sub = `${mine.age} ans aujourd'hui. Toute la bande pense à toi.`;
    if (others.length) sub += ` Et c'est aussi celui de ${joinNames(others.map((p) => nameOf(p.id)))}.`;
  } else {
    title = <>C&apos;est l&apos;anniv de <b>{joinNames(others.map((p) => nameOf(p.id)))}</b></>;
    sub = others.length === 1
      ? `${others[0].age} ans aujourd'hui`
      : others.map((p) => `${nameOf(p.id)} ${p.age} ans`).join(" · ");
  }

  return (
    <section className="bday" aria-label="Anniversaire du jour">
      {burst && (
        <div className="bday-confetti" aria-hidden="true">
          {CONFETTI.map((c, i) => (
            <i key={i} style={{ left: c.left + "%", background: c.color, animationDelay: c.delay + "s", animationDuration: c.dur + "s", "--r": c.rot + "deg" }} />
          ))}
        </div>
      )}
      <span className="bday-cake" aria-hidden="true">🎂</span>
      <div className="bday-text">
        <h2>{title}</h2>
        <p>{sub}</p>
      </div>
    </section>
  );
}

function fmtDate(d) {
  if (!d) return "Date à définir";
  return new Date(d + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
}
const shortDate = (d) => new Date(d + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
// Les créneaux d'un sondage peuvent tomber l'an prochain : l'année compte.
const pollDate = (d) =>
  new Date(d + "T00:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const pollRange = (start, end) =>
  !end || end === start ? pollDate(start) : `${pollDate(start)} – ${pollDate(end)}`;

function fmtRange(start, end) {
  if (!start) return "Date à définir";
  if (!end || end === start) return fmtDate(start);
  return `Du ${shortDate(start)} au ${shortDate(end)}`;
}
// Un jour du calendrier en nombre entier : midi UTC n'a pas de changement
// d'heure, la différence de deux dates tombe donc toujours juste.
const dayNumber = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };

/**
 * Le compte à rebours d'un event.
 *
 * En jours du calendrier, pas en tranches de 24 h : mardi soir, un apéro de
 * jeudi est à J-2, et un plan de demain matin est « Demain ». La fin compte
 * aussi : une soirée de 19 h à 22 h n'est plus « En cours » à 23 h, et une
 * heure de fin plus petite que celle du début tombe le lendemain.
 */
function countdown(start, end, time, endTime) {
  if (!start) return null;
  const now = new Date();
  const startAt = new Date(`${start}T${time || "00:00"}`);
  let endAt;
  if (!end && time && endTime) {
    endAt = new Date(`${start}T${endTime}`);
    if (endTime <= time) endAt.setDate(endAt.getDate() + 1);
  } else {
    endAt = new Date(`${end || start}T23:59:59`);
  }
  if (now > endAt) return { past: true, text: "Passé" };
  // Sans heure, un plan d'un jour n'est pas « en cours » dès minuit.
  if (now >= startAt && (time || (end && end !== start))) return { text: "En cours", live: true };
  const days = dayNumber(start) - dayNumber(todayStr());
  if (days >= 2) return { text: `J-${days}` };
  if (days === 1) return { text: time ? `Demain · ${time}` : "Demain" };
  if (!time) return { text: "Aujourd'hui !", soon: true };
  const mins = Math.round((startAt - now) / 60000);
  if (mins > 90) return { text: `Aujourd'hui · ${time}`, soon: true };
  return { text: `Dans ${Math.max(1, mins)} min`, soon: true };
}
function timeAgo(ms) {
  if (!ms) return "";
  const diff = Date.now() - ms;
  if (diff < 60000) return "à l'instant";
  const m = Math.floor(diff / 60000); if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(diff / 3600000); if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(diff / 86400000); if (d === 1) return "hier"; if (d < 7) return `il y a ${d} j`;
  return new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}
// label : sur les boutons de réponse et les groupes de la fiche.
// short : sur la carte, où la place manque et où la couleur suffit à dire
// qu'il s'agit de ta propre réponse.
const RS = {
  in:    { label: "Je viens",  short: "Présent",   color: "#0F766E", icon: Check },
  maybe: { label: "Peut-être", short: "Peut-être", color: "#B45309", icon: HelpCircle },
  out:   { label: "Pas dispo", short: "Absent",    color: "#64748B", icon: X },
};
const LINK_KINDS = {
  tricount:  { label: "Tricount",  icon: Wallet,        color: "#1BA0A6" },
  messenger: { label: "Messenger", icon: MessageCircle, color: "#0A7CFF" },
  airbnb:    { label: "Airbnb",    icon: House,         color: "#FF5A5F" },
  maps:      { label: "Google Maps", icon: MapIcon,     color: "#1A73E8" },
  other:     { label: "Lien",      icon: Link2,         color: "#B4451F" },
};
const modOn = (ev, key) => (ev.modules || (ev.scale === "big" ? MODULES_BIG : MODULES_DAILY))[key] !== false;

// ---------- le shotgun : places chez un hôte, sièges dans une voiture ----------
// Les mêmes règles pour les deux, seuls les mots changent.
const SEAT = {
  hosting: {
    color: "#0F766E", reserve: "Réserver ma place", hint: "Dès qu'une place se libère",
    change: (n) => `Changer pour chez ${n}`,
  },
  car: {
    color: "#0F766E", reserve: "Réserver mon siège", hint: "Dès qu'un siège se libère",
    change: (n) => `Changer pour la voiture de ${n}`,
  },
};
/** Cette personne propose-t-elle des places (hôte, ou conducteur) ? */
const offersSeats = (ev, kind, who) => kind === "hosting"
  ? (ev?.hosting || []).some((h) => h.by === who && !h.seeking)
  : (ev?.transport || []).some((t) => t.by === who && t.mode === "voiture");
/** Les places prises chez un hôte : chaque inscrit, plus son +1. */
const seatsUsed = (ev, kind, host) =>
  (ev.seats?.[kind] || []).filter((x) => x.host === host && !x.waiting).reduce((n, x) => n + 1 + (x.plusOne ? 1 : 0), 0);

// ---------- export agenda (.ics + Google) ----------
function toICSDate(date, time, allDay) {
  if (allDay) return date.replace(/-/g, "");
  const t = (time || "00:00").replace(":", "") + "00";
  return date.replace(/-/g, "") + "T" + t;
}
// Le jour local, encore : en UTC le lendemain d'un jour retombait sur lui-même,
// et un week-end exporté dans l'agenda s'arrêtait un jour trop tôt.
function addDay(date) { const x = new Date(date + "T00:00:00"); x.setDate(x.getDate() + 1); return localIso(x); }
function icsContent(ev) {
  const allDay = ev.scale === "big" || !ev.time;
  const start = ev.date;
  const end = ev.endDate || ev.date;
  let dtStart, dtEnd;
  if (allDay) { dtStart = `DTSTART;VALUE=DATE:${toICSDate(start, null, true)}`; dtEnd = `DTEND;VALUE=DATE:${toICSDate(addDay(end), null, true)}`; }
  else {
    dtStart = `DTSTART:${toICSDate(start, ev.time)}`;
    dtEnd = `DTEND:${toICSDate(end, ev.endTime || ev.time)}`;
  }
  const esc = (s) => (s || "").replace(/[,;\\]/g, (m) => "\\" + m).replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//${APP_NAME}//FR`, "BEGIN:VEVENT",
    `UID:${ev.id}@cdm-hub`, `SUMMARY:${esc(ev.title)}`, dtStart, dtEnd,
    ev.place ? `LOCATION:${esc(ev.place + (ev.city ? ", " + ev.city : ""))}` : "",
    ev.description ? `DESCRIPTION:${esc(ev.description)}` : "",
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean).join("\r\n");
}
function downloadICS(ev) {
  try {
    const blob = new Blob([icsContent(ev)], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${ev.title.replace(/[^\w]+/g, "_")}.ics`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) { console.error(e); }
}
function googleCalUrl(ev) {
  const allDay = ev.scale === "big" || !ev.time;
  const start = allDay ? toICSDate(ev.date, null, true) : toICSDate(ev.date, ev.time);
  const end = allDay ? toICSDate(addDay(ev.endDate || ev.date), null, true) : toICSDate(ev.endDate || ev.date, ev.endTime || ev.time);
  const p = new URLSearchParams({ action: "TEMPLATE", text: ev.title, dates: `${start}/${end}`,
    details: ev.description || "", location: (ev.place || "") + (ev.city ? ", " + ev.city : "") });
  return "https://calendar.google.com/calendar/render?" + p.toString();
}

/**
 * Champ de lieu, avec rappel de ce que le groupe a déjà saisi.
 *
 * Les suggestions n'apparaissent qu'à partir de 3 caractères : en deçà la
 * liste proposerait presque tout, et gênerait la frappe au lieu de l'aider.
 */
function PlaceInput({ value, onChange, places, placeholder, onEnter, saved = [], onPick }) {
  const [open, setOpen] = useState(true);
  const q = value.trim().toLowerCase();
  // Les lieux du carnet dès la première lettre : on les cherche par leur nom,
  // et ils sont peu nombreux. Le texte libre attend toujours 3 caractères.
  const savedHits = onPick && q.length >= 1
    ? saved.filter((p) => p.name.toLowerCase().includes(q) && p.name.toLowerCase() !== q).slice(0, 4)
    : [];
  const taken = new Set(saved.map((p) => p.name.toLowerCase()));
  const hits =
    q.length >= 3
      ? (places || []).filter((p) => {
          const l = p.toLowerCase();
          return l.includes(q) && l !== q && !taken.has(l);
        }).slice(0, 5)
      : [];

  return (
    <div className="ac">
      <input
        value={value}
        placeholder={placeholder}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          if (e.key === "Enter") { setOpen(false); onEnter?.(); }
        }}
      />
      {open && (hits.length > 0 || savedHits.length > 0) && (
        <div className="ac-list">
          {savedHits.map((pl) => (
            <button key={pl.id} type="button" className="ac-item saved"
              onClick={() => { onPick(pl); setOpen(false); }}>
              <House size={13} /> {pl.name} <em>{nameOf(pl.ownerId)}</em>
            </button>
          ))}
          {hits.map((pl) => (
            <button key={pl} type="button" className="ac-item"
              onClick={() => { onChange(pl); setOpen(false); }}>
              <MapPin size={13} /> {pl}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}


// ---------- création d'un event ----------
/** Les lieux déjà écrits par le groupe : ceux des events et ceux des sondages. */
function knownPlaces(events) {
  const all = new Set();
  events.forEach((e) => {
    if (e.place) all.add(e.place.trim());
    (e.placePoll || []).forEach((o) => o.label && all.add(o.label.trim()));
  });
  return [...all].filter(Boolean).sort((a, b) => a.localeCompare(b, "fr"));
}

const newEventRow = (e, me) => ({ ...e, id: uid(), createdBy: me, createdAt: Date.now() });

/**
 * Écrit un nouvel event, son créateur chaud par défaut, et l'annonce.
 * Renvoie la première erreur de la base, s'il y en a une, et si l'event
 * lui-même existe : le refaire en créerait un second.
 */
async function createEvent(row, me, groupId) {
  const made = await db.insertEvent(row, me, groupId);
  if (made?.error) return { error: made.error, created: false };
  // Le créateur est chaud par défaut : une ligne de plus, à part.
  const rsvp = await db.setRsvp(row.id, me, "in");
  if (rsvp?.error) return { error: rsvp.error, created: true };
  // Règles 1 et 2 : big event pour tout le groupe, plan du quotidien pour
  // ceux qui vivent dans la ville. La base tranche, on ne fait qu'annoncer.
  // Volontairement sans await : une notification qui échoue ne doit pas
  // remonter comme un échec de création.
  notifyNewEvent(row.id, row.title, row.scale, row.city || "", fmtRange(row.date, row.endDate)).catch(() => {});
  return { created: true };
}

/**
 * Le formulaire de création, hors du hub : sur Lieux et Moi, le + de la barre
 * du bas l'ouvre par-dessus la page. Les suggestions de lieux viennent du
 * dernier chargement du hub, rafraîchi derrière. L'entrée d'historique est
 * l'affaire de qui l'ouvre (voir app/tab-nav.tsx).
 */
export function QuickAdd({ me, group, scale, onClose }) {
  const router = useRouter();
  const [hub, setHub] = useState(() => db.cachedHub(group.id));
  const [err, setErr] = useState("");
  // Le formulaire reste ouvert pendant l'écriture : un second appui sur
  // « Créer » ne doit pas faire un second event.
  const saving = useRef(false);
  useEffect(() => {
    db.loadHub(group.id).then(setHub).catch(() => {});
  }, [group.id]);
  const places = useMemo(() => knownPlaces(hub?.events || []), [hub]);

  const save = async (e) => {
    if (saving.current) return;
    saving.current = true;
    setErr("");
    const row = newEventRow(e, me);
    const { error, created } = await createEvent(row, me, group.id);
    // L'event existe mais sans ta réponse : on l'ouvre quand même, tu
    // pourras dire « chaud » sur sa fiche.
    if (error && !created) { saving.current = false; setErr(error.message || "La création a échoué."); return; }
    afterOverlayBack(() => router.push(`/event/${row.id}`));
    onClose();
  };

  return (
    <GroupCtx.Provider value={group}>
      {/* .root porte les couleurs du hub ; à hauteur nulle, il ne pousse rien. */}
      <div className="root" style={{ minHeight: 0 }}>
        <style>{CSS}</style>
        {err && <div className="load-err qa-err" role="alert"><AlertTriangle size={15} /><span>{err}</span></div>}
        <EventForm defScale={scale} onClose={onClose} onSave={save} places={places} savedPlaces={hub?.places || []} />
      </div>
    </GroupCtx.Provider>
  );
}

/** La vue du hub d'après l'URL ; `fallback` hors des deux onglets du hub. */
const viewOf = (path, fallback) => (path === "/agenda" ? "cal" : path === "/" ? "list" : fallback);

// ---------- app ----------
/**
 * `me` vient du compte connecté (voir app/page.tsx). Quand il est fourni,
 * l'écran Onboarding ne s'affiche plus : l'identité est déjà connue.
 *
 * `view` dit quel onglet de la barre du bas on ouvre : la liste (/) ou le
 * calendrier (/agenda). Passer de l'un à l'autre se fait ensuite dans la
 * page, sans repasser par le serveur : les données sont déjà là.
 *
 * @param {{ me?: string | null, meName?: string, notifyCity?: string,
 *          initialEvent?: string | null, openChat?: boolean, openPoll?: "date" | "place",
 *          group: import("@/lib/group").Group,
 *          groups?: import("@/lib/group").GroupChip[], remember?: boolean, view?: "list" | "cal" }} props
 */
export default function App({ me: meFromAuth = null, meName = "", notifyCity = "", initialEvent = null, openChat = false, openPoll = undefined, group, groups = [], remember = false, view: initialView = "list" }) {
  const [me, setMe] = useState(meFromAuth);
  // L'URL fait foi : un retour arrière peut ramener cette page sur /agenda
  // alors qu'elle avait été servie pour /.
  const [view, setView] = useState(() => viewOf(typeof window === "undefined" ? "" : window.location.pathname, initialView));
  const cities = useMemo(() => ({
    list: group.cities.map((c) => c.name),
    has: (name) => group.cities.some((c) => c.name === name),
  }), [group.cities]);
  // Une seule liste, big events et quotidien mêlés : elle s'ouvre sur
  // toutes les villes, un ski à Rome ne doit pas disparaître parce qu'on vit
  // à Paris.
  const [city, setCity] = useState("all");
  // Au retour sur le hub, on repart du dernier chargement : l'écran est là
  // tout de suite, et reload() le rafraîchit derrière.
  const [cached] = useState(() => db.cachedHub(group.id));
  const [events, setEvents] = useState(cached?.events || []);
  const [members, setMembers] = useState(cached?.members || []);
  const [savedPlaces, setSavedPlaces] = useState(cached?.places || []);
  // Renseigné quand on arrive par un lien partagé ou une notification.
  const [selected, setSelected] = useState(initialEvent || null);
  const [modal, setModal] = useState(null);
  // Le genre de plan choisi depuis le + de la barre du bas.
  const [newScale, setNewScale] = useState("daily");
  const [loading, setLoading] = useState(!cached);
  const [newCities, setNewCities] = useState(new Set());

  const [loadError, setLoadError] = useState("");
  const [news, setNews] = useState(false);

  /**
   * Ouvrir un event change l'URL sans recharger la page. pushState est
   * intégré au routeur de Next, qui reste donc d'accord avec ce qui est
   * affiché — et le lien devient partageable.
   */
  const openEvent = useCallback((id) => {
    setSelected(id);
    window.history.pushState({ hubEvent: true }, "", `/event/${id}`);
  }, []);

  const closeEvent = useCallback(() => {
    setSelected(null);
    // Si c'est nous qui avons empilé l'entrée, on la dépile : le bouton
    // Retour de la fiche et celui du navigateur laissent le même historique.
    if (window.history.state?.hubEvent) window.history.back();
    // Sinon on vient d'un lien externe : réécrire l'URL sans toucher à
    // l'historique, pour ne pas renvoyer le visiteur d'où il venait.
    else if (window.location.pathname !== "/") window.history.replaceState(null, "", "/");
  }, []);

  // Le retour du navigateur fait foi : on relit l'URL plutôt que de deviner.
  useEffect(() => {
    const onPop = () => {
      const m = window.location.pathname.match(/^\/event\/([^/]+)/);
      setSelected(m ? m[1] : null);
      setView((v) => viewOf(window.location.pathname, v));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const closeModal = useCallback(() => setModal(null), []);
  useCloseOnBack(Boolean(modal), closeModal);

  const reload = useCallback(async () => {
    try {
      const { events: evs, members: mb, places: pl } = await db.loadHub(group.id);
      setEvents(evs);
      setMembers(mb);
      setSavedPlaces(pl);
      setLoadError("");
      return evs;
    } catch (e) {
      setLoadError(e?.message || "Impossible de joindre le hub.");
      return null;
    }
  }, [group.id]);

  // Arrivé par l'event d'un autre groupe que le dernier ouvert : on retient
  // celui-ci, pour que revenir à l'accueil y reste.
  useEffect(() => {
    if (remember) rememberGroup(group.id).catch(() => {});
  }, [remember, group.id]);

  const closeNews = useCallback(() => {
    setNews(false);
    try { window.localStorage.setItem("cdm:news", String(NEWS_VERSION)); } catch {}
  }, []);

  useEffect(() => {
    (async () => {
      if (meFromAuth) setMe(meFromAuth);
      // Lu avant que cdm:lastSeen soit réécrit plus bas : sans visite
      // précédente, on arrive tout juste et rien n'est « nouveau ».
      let returning = false, seenNews = 0;
      try {
        returning = Boolean(window.localStorage.getItem("cdm:lastSeen"));
        seenNews = Number(window.localStorage.getItem("cdm:news") || 0);
        if (!returning) window.localStorage.setItem("cdm:news", String(NEWS_VERSION));
      } catch {}
      const evs = await reload();
      if (returning && seenNews < NEWS_VERSION) setNews(true);
      // Signale les villes où un plan est apparu depuis la dernière visite.
      // lastSeen reste local : c'est une préférence d'affichage, pas une donnée
      // du groupe.
      const lastSeen = Number(window.localStorage.getItem("cdm:lastSeen") || 0);
      if (evs && meFromAuth && lastSeen) {
        setNewCities(new Set(
          evs.filter((e) => (e.createdAt || 0) > lastSeen && e.createdBy !== meFromAuth && e.city).map((e) => e.city)
        ));
      }
      try { window.localStorage.setItem("cdm:lastSeen", String(Date.now())); } catch {}
      setLoading(false);
    })();
  }, [meFromAuth, reload]);

  // Les données ne sont chargées qu'au montage. Or sur l'écran d'accueil, iOS
  // ré-affiche l'app telle qu'elle était sans recharger la page : sans ça on
  // peut consulter l'état de la base d'il y a plusieurs heures sans le savoir.
  // Date.now() resterait un appel impur pendant le rendu : on l'amorce
  // depuis l'effet, qui ne tourne qu'une fois.
  const lastLoad = useRef(0);
  useEffect(() => {
    lastLoad.current = Date.now();
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      // Marge de 30 s : passer deux secondes sur une autre app ne justifie
      // pas de tout redemander à la base.
      if (Date.now() - lastLoad.current < 30_000) return;
      lastLoad.current = Date.now();
      reload();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [reload]);

  // Les 5 villes habituelles, plus toute ville libre qui a au moins un event —
  // sinon un event à Lisbonne ne serait atteignable que par « Toutes ».
  const cityChips = useMemo(() => {
    // La ville du profil figure toujours, même sans event : sinon le filtre
    // serait actif sans qu'aucune pastille ne montre laquelle est retenue.
    const free = [...events.map((e) => e.city), notifyCity];
    const extra = [...new Set(free.filter((c) => c && !cities.has(c)))].sort();
    return [...cities.list, ...extra];
  }, [events, notifyCity, cities]);

  // Toute action suit le même schéma : l'écran change tout de suite, l'écriture
  // part derrière, et si la base refuse on recharge pour revenir au vrai.
  const persist = useCallback(async (run) => {
    const { error } = (await run()) || {};
    if (error) { console.error(error); setLoadError(error.message); await reload(); }
  }, [reload]);

  const updateEvent = useCallback((id, updater) => {
    setEvents((prev) => prev.map((e) => (e.id === id ? updater(e) : e)));
  }, []);

  // Les actions asynchrones du shotgun ont besoin de l'état au moment où
  // elles partent (qui héberge, qui est inscrit), pas de celui du rendu.
  const eventsRef = useRef(events);
  useEffect(() => { eventsRef.current = events; }, [events]);

  /** Relit offres et inscriptions d'un event : la base a le dernier mot. */
  const refreshSeats = useCallback(async (id) => {
    try {
      const fresh = await db.loadSeats(id);
      updateEvent(id, (e) => ({ ...e, ...fresh }));
    } catch (e) { console.error(e); }
  }, [updateEvent]);

  const addEvent = async (e) => {
    const row = newEventRow(e, me);
    setEvents((prev) => [{ ...row, rsvps: { [me]: "in" }, comments: [], todos: [], datePoll: [], placePoll: [], transport: [], hosting: [], seats: { hosting: [], car: [] } }, ...prev]);
    // On atterrit sur la fiche du plan qu'on vient de créer. Fermer le
    // formulaire dépile son entrée d'historique : on attend que ce retour soit
    // fait, sinon il emporterait la fiche avec lui.
    afterOverlayBack(() => openEvent(row.id));
    setModal(null);
    await persist(() => createEvent(row, me, group.id));
  };

  /**
   * Events ↔ Agenda : l'URL change pour le retour du navigateur et le lien,
   * mais rien ne part au serveur. Les autres onglets naviguent normalement.
   */
  const switchTab = useCallback((tab) => {
    if (tab !== "events" && tab !== "agenda") return false;
    const href = tab === "agenda" ? "/agenda" : "/";
    if (window.location.pathname !== href) window.history.pushState({}, "", href);
    setView(tab === "agenda" ? "cal" : "list");
    window.scrollTo({ top: 0 });
    return true;
  }, []);

  const openNew = useCallback((scale) => {
    setNewScale(scale);
    setModal("event");
  }, []);

  /**
   * Le formulaire renvoie l'event entier, on écrit tout d'un bloc. Seuls la
   * date, l'horaire et le lieu valent une notification : une faute corrigée
   * dans le titre ne mérite pas de faire vibrer un téléphone.
   */
  const editEvent = async (id, e) => {
    const old = events.find((x) => x.id === id);
    if (!old) return;
    const placeChanged = e.place !== old.place || e.placeId !== old.placeId;
    // Le lien posé en figeant le sondage pointait vers l'ancien lieu.
    const placeUrl = placeChanged ? "" : old.placeUrl;
    updateEvent(id, (x) => ({ ...x, ...e, placeUrl }));
    setModal(null);
    await persist(() => db.patchEvent(id, {
      title: e.title, category: e.category, scale: e.scale,
      city: e.city || null, starts_on: e.date || null, ends_on: e.endDate || null,
      starts_at: e.time || null, ends_at: e.endTime || null,
      place: e.place || null, place_url: placeUrl || null, place_id: e.placeId || null,
      description: e.description || null, links: e.links, modules: e.modules,
    }));

    const changes = [];
    if (old.date && !e.date) changes.push("Date remise au vote");
    else if (e.date !== old.date || e.endDate !== old.endDate) changes.push(`Nouvelle date : ${fmtRange(e.date, e.endDate)}`);
    if (e.time !== old.time || e.endTime !== old.endTime) {
      changes.push(e.time ? `Nouvel horaire : ${e.endTime ? `${e.time} – ${e.endTime}` : e.time}` : "Horaire retiré");
    }
    if (placeChanged) changes.push(e.place ? `Nouveau lieu : ${e.place}` : "Lieu retiré");
    if (changes.length) notifyAttendees(id, e.title, changes.join(" · ")).catch(() => {});
  };

  const delEvent = useCallback(async (id, title = "") => {
    setEvents((prev) => prev.filter((e) => e.id !== id));
    closeEvent();
    // Avant la suppression : les réponses sont effacées en cascade avec
    // l'event, et il ne resterait donc personne à prévenir.
    await notifyAttendees(id, title || "Plan annulé", "L'event a été annulé.").catch(() => {});
    await persist(() => db.deleteEvent(id));
  }, [persist, closeEvent]);

  const actions = useMemo(() => ({
    // Recliquer sur sa réponse la retire : on redevient « sans réponse »,
    // ce qui n'est pas la même chose que « pas dispo ».
    rsvp: (id, s) => {
      let status = s, title = "";
      updateEvent(id, (e) => {
        title = e.title;
        const next = { ...e.rsvps };
        if (next[me] === s) { delete next[me]; status = null; }
        else next[me] = s;
        return { ...e, rsvps: next };
      });
      // Ne plus venir libère sa place chez un hôte ou dans une voiture. La
      // base le ferait seule, mais sans prévenir l'hôte : on passe d'abord
      // par la porte qui prévient.
      const cur = eventsRef.current.find((e) => e.id === id);
      const leaving = cur && cur.rsvps?.[me] !== s && s !== "in"
        ? ["hosting", "car"].filter((k) => (cur.seats?.[k] || []).some((x) => x.guest === me))
        : [];
      persist(async () => {
        for (const k of leaving) await seatLeave(k, id, cur.title).catch(() => {});
        return db.setRsvp(id, me, status);
      }).then(() => { if (leaving.length) refreshSeats(id); });
      // Règle 3, versant réponses. Seul « chaud » prévient l'auteur : un
      // « peut-être » ou un désistement ne vaut pas de faire vibrer un
      // téléphone, et la base écarte déjà le cas de son propre event.
      if (status === "in") notifyEventActivity(id, title, `${meName} est chaud`).catch(() => {});
    },
    del: delEvent,
    // La base a le dernier mot (créateur, délai d'un jour) : en cas de refus,
    // on remet la date d'avant et on rend son message au bouton.
    // Un mot perso part signé, comme un commentaire : sans nom, on ne saurait
    // pas qui relance. Le texte par défaut, lui, se suffit.
    nudge: async (id, text, fallback) => {
      const what = text ? `${meName} : ${text}` : fallback;
      let title = "", before = 0;
      updateEvent(id, (e) => { title = e.title; before = e.nudgedAt; return { ...e, nudgedAt: Date.now() }; });
      const r = await nudgeEvent(id, title, what).catch((e) => ({ error: e?.message || "Relance impossible." }));
      if (r?.error) updateEvent(id, (e) => ({ ...e, nudgedAt: before }));
      return r;
    },
    setModule: (id, key, val) => {
      let modules;
      updateEvent(id, (e) => {
        modules = { ...(e.modules || (e.scale === "big" ? MODULES_BIG : MODULES_DAILY)), [key]: val };
        return { ...e, modules };
      });
      persist(() => db.patchEvent(id, { modules }));
    },

    // ---------- le chat ----------
    addComment: (id, text, replyTo = "") => {
      const cid = uid();
      let title = "";
      updateEvent(id, (e) => {
        title = e.title;
        return { ...e, comments: [...(e.comments || []), { id: cid, by: me, text, at: Date.now(), replyTo, reactions: {} }] };
      });
      persist(() => db.addComment(cid, id, me, text, replyTo));
      // Le texte part dans la notification : le plus souvent il se suffit.
      // La base choisit qui prévenir, et une seule fois tant qu'il n'a pas relu.
      notifyChat(id, title, `${meName} : ${text}`).catch(() => {});
    },
    delComment: (id, cid) => {
      updateEvent(id, (e) => ({ ...e, comments: (e.comments || []).filter((c) => c.id !== cid) }));
      persist(() => db.delComment(cid));
    },
    // Toucher une réaction déjà posée la retire.
    react: (id, cid, emoji) => {
      let on;
      updateEvent(id, (e) => ({ ...e, comments: (e.comments || []).map((c) => {
        if (c.id !== cid) return c;
        const who = c.reactions?.[emoji] || [];
        on = !who.includes(me);
        return { ...c, reactions: { ...c.reactions, [emoji]: on ? [...who, me] : who.filter((x) => x !== me) } };
      }) }));
      persist(() => db.react(cid, id, me, emoji, on));
    },
    markRead: (id) => {
      updateEvent(id, (e) => (e.unread ? { ...e, unread: 0 } : e));
      db.markChatRead(id);
    },
    // Ce que le temps réel apporte des autres. Le sien revient aussi, déjà
    // affiché : même identifiant, on l'ignore.
    receiveComment: (id, c) => updateEvent(id, (e) =>
      (e.comments || []).some((x) => x.id === c.id) ? e
        : { ...e, comments: [...(e.comments || []), c], unread: (e.unread || 0) + (c.by === me ? 0 : 1) }),
    dropComment: (id, cid) => updateEvent(id, (e) =>
      (e.comments || []).some((x) => x.id === cid) ? { ...e, comments: e.comments.filter((x) => x.id !== cid) } : e),
    receiveReaction: (id, cid, by, emoji, on) => updateEvent(id, (e) => {
      if (!(e.comments || []).some((c) => c.id === cid)) return e;
      return { ...e, comments: e.comments.map((c) => {
        if (c.id !== cid) return c;
        const who = (c.reactions?.[emoji] || []).filter((x) => x !== by);
        return { ...c, reactions: { ...c.reactions, [emoji]: on ? [...who, by] : who } };
      }) };
    }),

    addTodo: (id, text, kind = "todo") => {
      const tid = uid();
      updateEvent(id, (e) => ({ ...e, todos: [...(e.todos || []), { id: tid, text, kind, by: me, done: false }] }));
      persist(() => db.addTodo(tid, id, me, text, kind));
    },
    toggleTodo: (id, tid) => {
      let done;
      updateEvent(id, (e) => ({ ...e, todos: (e.todos || []).map((t) => {
        if (t.id !== tid) return t;
        done = !t.done;
        return { ...t, done, doneBy: done ? me : null };
      }) }));
      persist(() => db.setTodoDone(tid, done, me));
    },
    delTodo: (id, tid) => {
      updateEvent(id, (e) => ({ ...e, todos: (e.todos || []).filter((t) => t.id !== tid) }));
      persist(() => db.delTodo(tid));
    },

    addDate: (id, date, endDate = "") => {
      const oid = uid();
      updateEvent(id, (e) => ({ ...e, datePoll: [...(e.datePoll || []), { id: oid, date, endDate, by: me, votes: [me] }] }));
      // Proposer, c'est voter pour : deux lignes, une seule intention.
      persist(async () => {
        const r = await db.addDateOption(oid, id, me, date, endDate);
        return r.error ? r : await db.voteDate(oid, me, true);
      });
    },
    delDate: (id, oid) => {
      updateEvent(id, (e) => ({ ...e, datePoll: (e.datePoll || []).filter((o) => o.id !== oid) }));
      persist(() => db.delDateOption(oid));
    },
    voteDate: (id, oid) => {
      let on;
      updateEvent(id, (e) => ({ ...e, datePoll: (e.datePoll || []).map((o) => {
        if (o.id !== oid) return o;
        on = !o.votes.includes(me);
        return { ...o, votes: on ? [...o.votes, me] : o.votes.filter((v) => v !== me) };
      }) }));
      persist(() => db.voteDate(oid, me, on));
    },
    // Figer un sondage, c'est fixer la date : « le sondage se clôt » et « la
    // date change » sont le même instant, qu'une seule notification couvre.
    lockDate: (id, oid) => {
      let patch, title = "";
      updateEvent(id, (e) => {
        title = e.title;
        const o = (e.datePoll || []).find((x) => x.id === oid);
        if (!o) return e;
        patch = { starts_on: o.date, ends_on: o.endDate || null };
        return { ...e, date: o.date, endDate: o.endDate || "" };
      });
      if (patch) {
        persist(() => db.patchEvent(id, patch));
        notifyAttendees(id, title, `Date fixée : ${fmtRange(patch.starts_on, patch.ends_on)}`).catch(() => {});
      }
    },

    // Ne plus conduire libère ses passagers : on les prévient d'abord,
    // puis on change le trajet. Ajouter des places fait avancer la file.
    setTransport: async (id, entry) => {
      const ev = eventsRef.current.find((e) => e.id === id);
      const was = offersSeats(ev, "car", me), will = entry.mode === "voiture";
      if (was && !will) await seatReleaseAll("car", id, ev?.title || "").catch(() => {});
      updateEvent(id, (e) => ({ ...e, transport: [...(e.transport || []).filter((t) => t.by !== me), { id: me, by: me, ...entry }] }));
      await persist(() => db.setTransport(id, me, entry));
      if (will) await seatSync("car", id, ev?.title || "").catch(() => {});
      refreshSeats(id);
    },
    delTransport: async (id) => {
      const ev = eventsRef.current.find((e) => e.id === id);
      if (offersSeats(ev, "car", me)) await seatReleaseAll("car", id, ev?.title || "").catch(() => {});
      updateEvent(id, (e) => ({ ...e, transport: (e.transport || []).filter((t) => t.by !== me) }));
      await persist(() => db.delTransport(id, me));
      refreshSeats(id);
    },

    addPlace: (id, label, url, placeId = "") => {
      const oid = uid();
      updateEvent(id, (e) => ({ ...e, placePoll: [...(e.placePoll || []), { id: oid, label, url, placeId, by: me, votes: [me] }] }));
      persist(async () => {
        const r = await db.addPlaceOption(oid, id, me, label, url, placeId);
        return r.error ? r : await db.votePlace(oid, me, true);
      });
    },
    votePlace: (id, oid) => {
      let on;
      updateEvent(id, (e) => ({ ...e, placePoll: (e.placePoll || []).map((o) => {
        if (o.id !== oid) return o;
        on = !o.votes.includes(me);
        return { ...o, votes: on ? [...o.votes, me] : o.votes.filter((v) => v !== me) };
      }) }));
      persist(() => db.votePlace(oid, me, on));
    },
    delPlace: (id, oid) => {
      updateEvent(id, (e) => ({ ...e, placePoll: (e.placePoll || []).filter((o) => o.id !== oid) }));
      persist(() => db.delPlaceOption(oid));
    },
    lockPlace: (id, oid) => {
      let patch, title = "";
      updateEvent(id, (e) => {
        title = e.title;
        const o = (e.placePoll || []).find((x) => x.id === oid);
        if (!o) return e;
        patch = { place: o.label, place_url: o.url || null, place_id: o.placeId || null };
        return { ...e, place: o.label, placeUrl: o.url || "", placeId: o.placeId || "" };
      });
      if (patch) {
        persist(() => db.patchEvent(id, patch));
        notifyAttendees(id, title, `Lieu fixé : ${patch.place}`).catch(() => {});
      }
    },

    setHosting: async (id, entry) => {
      const ev = eventsRef.current.find((e) => e.id === id);
      const was = offersSeats(ev, "hosting", me), will = !entry.seeking;
      if (was && !will) await seatReleaseAll("hosting", id, ev?.title || "").catch(() => {});
      updateEvent(id, (e) => ({ ...e, hosting: [...(e.hosting || []).filter((h) => h.by !== me), { id: me, by: me, ...entry }] }));
      await persist(() => db.setHosting(id, me, entry));
      if (will) await seatSync("hosting", id, ev?.title || "").catch(() => {});
      refreshSeats(id);
    },
    delHosting: async (id) => {
      const ev = eventsRef.current.find((e) => e.id === id);
      if (offersSeats(ev, "hosting", me)) await seatReleaseAll("hosting", id, ev?.title || "").catch(() => {});
      updateEvent(id, (e) => ({ ...e, hosting: (e.hosting || []).filter((h) => h.by !== me) }));
      await persist(() => db.delHosting(id, me));
      refreshSeats(id);
    },

    // ---------- le shotgun ----------
    // La base tranche (place libre, file, refus) : on appelle, puis on
    // relit. Un refus revient au bloc, qui l'affiche.
    refreshSeats,
    seat: async (id, op, kind, arg) => {
      const title = eventsRef.current.find((e) => e.id === id)?.title || "";
      const call = {
        join:    () => seatJoin(kind, id, arg, title),
        leave:   () => seatLeave(kind, id, title),
        plusOne: () => seatPlusOne(kind, id, arg, title),
        kick:    () => seatKick(kind, id, arg, title),
      }[op];
      const r = await call().catch((e) => ({ error: e?.message || "Action impossible, réessaie." }));
      await refreshSeats(id);
      return r;
    },
  }), [me, meName, updateEvent, persist, delEvent, refreshSeats]);

  // Le titre du header ramène à la liste, quel que soit l'endroit où on est.
  const goHome = () => closeEvent();

  const pickCity = (c) => {
    setCity(c);
    setNewCities((prev) => { const n = new Set(prev); if (c === "all") return new Set(); n.delete(c); return n; });
  };

  const filtered = useMemo(() => events.filter((e) => city === "all" || e.city === city), [events, city]);

  // Rien à demander à la base pour les lieux déjà écrits : tout est chargé.
  const places = useMemo(() => knownPlaces(events), [events]);

  const selectedEvent = events.find((e) => e.id === selected);

  return (
    <GroupCtx.Provider value={group}>
    <div className="root">
      <style>{CSS + CHAT_CSS}</style>
      {loading ? (
        <div className="center"><div className="spinner" /></div>
      ) : (
        <>
          {/* Le header reste en place partout : liste comme fiche d'event. */}
          <Header onHome={goHome} group={group} groups={groups} />
          {/* Au-dessus des deux vues : c'est sur la fiche que se font presque
              toutes les écritures, un échec ne doit pas y passer inaperçu. */}
          {loadError && (
            <div className="load-err" role="alert">
              <AlertTriangle size={15} />
              <span>{loadError}</span>
              <button onClick={() => reload()}>Réessayer</button>
            </div>
          )}
          {selectedEvent ? (
            <EventDetail openChat={openChat && selectedEvent.id === initialEvent} openPoll={selectedEvent.id === initialEvent ? openPoll : undefined} ev={selectedEvent} me={me} members={members} actions={actions} onBack={closeEvent} onEdit={() => setModal("edit")} places={places} savedPlaces={savedPlaces} />
          ) : (
            <>
          <main className="wrap">
                <BirthdayCard people={birthdaysToday(BIRTHDAYS)} me={me} />
                <Home view={view} events={events} filtered={filtered} me={me} group={group} onOpen={openEvent} onRsvp={actions.rsvp}
                  cityBar={cities.list.length > 0 && (
                    // Un groupe sans villes n'a pas de filtre : tout s'affiche.
                    <div className="cities">
                      <button className={"citychip" + (city === "all" ? " on" : "")} onClick={() => pickCity("all")}>Toutes</button>
                      {cityChips.map((c) => (
                        <button key={c} className={"citychip" + (city === c ? " on" : "")} onClick={() => pickCity(c)}>
                          {cityEmojiIn(group.cities, c)} {c}{newCities.has(c) && <span className="dot" />}
                        </button>
                      ))}
                    </div>
                  )} />
          </main>
            </>
          )}
        </>
      )}
      {/* Pas sur la fiche : on y entre et on en ressort, ce n'est pas un onglet. */}
      {!selectedEvent && (
        <BottomNav active={view === "cal" ? "agenda" : "events"} onAdd={openNew} onTab={switchTab} dot={!loading && needsYou(events, me)} />
      )}
      {modal === "event" && <EventForm defScale={newScale} defCity={city !== "all" ? city : ""} onClose={closeModal} onSave={addEvent} places={places} savedPlaces={savedPlaces} />}
      {news && !modal && !loading && <WhatsNew onClose={closeNews} />}
      {modal === "edit" && selectedEvent && <EventForm initial={selectedEvent} onClose={closeModal} onSave={(e) => editEvent(selectedEvent.id, e)} places={places} savedPlaces={savedPlaces} />}
    </div>
    </GroupCtx.Provider>
  );
}


// ---------- header + tabs ----------
function Header({ onHome, group, groups }) {
  // La liste des groupes s'ouvre depuis le nom du groupe. Le compte, lui,
  // vit dans l'onglet Moi de la barre du bas.
  const [switching, setSwitching] = useState(false);
  const [stuck, setStuck] = useState(false);

  // Le filet sous le header n'apparaît qu'une fois du contenu passé dessous.
  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Retoucher l'onglet ouvert remet l'écran à plat, menu compris.
  useEffect(() => {
    const close = () => setSwitching(false);
    window.addEventListener(RETAP, close);
    return () => window.removeEventListener(RETAP, close);
  }, []);

  return (
    <header className={"hd" + (stuck ? " stuck" : "")}>
      <div className="hd-menu-wrap left">
        <h1 className="hd-title-wrap">
          <button type="button" className="hd-kicker" aria-haspopup="menu" aria-expanded={switching}
            onClick={() => { onHome(); setSwitching((s) => !s); }} title="Changer de groupe">
            <span className="hd-badge" aria-hidden="true">{groupBadge(group)}</span> {group.name}
            <ChevronDown size={14} className={"hd-caret" + (switching ? " open" : "")} />
          </button>
        </h1>
        {switching && (
          <>
            <div className="hd-backdrop" onClick={() => setSwitching(false)} />
            {/* Un formulaire par groupe : l'action pose le cookie et recharge
                l'accueil sur le groupe choisi, côté serveur. */}
            <div className="hd-menu left" role="menu">
              <div className="hd-menu-sec">Mes groupes</div>
              <div className="hd-groups">
                {groups.map((g) => g.id === group.id ? (
                  <button key={g.id} type="button" className="hd-group on" onClick={() => setSwitching(false)}>
                    <span className="hd-group-badge">{groupBadge(g)}</span> {g.name} <Check size={15} />
                  </button>
                ) : (
                  <form key={g.id} action={openGroup.bind(null, g.id)}>
                    <button type="submit" className="hd-group">
                      <span className="hd-group-badge">{groupBadge(g)}</span> {g.name}
                    </button>
                  </form>
                ))}
              </div>
              <a className="hd-menu-link" href="/groupes/nouveau">
                <Plus size={15} /> Créer un groupe
              </a>
            </div>
          </>
        )}
      </div>
    </header>
  );
}

// ---------- event detail ----------
function EventDetail({ ev, me, members, actions, onBack, onEdit, places, savedPlaces, openChat = false, openPoll = undefined }) {
  const [confirmDel, setConfirmDel] = useState(false);
  // Le décompte des places bouge en direct pendant un shotgun. Seulement
  // si l'event a l'hébergement ou le transport.
  const seatsLive = modOn(ev, "hosting") || modOn(ev, "transport");
  const { refreshSeats } = actions;
  useEffect(() => {
    if (!seatsLive) return;
    return db.subscribeSeats(ev.id, () => refreshSeats(ev.id));
  }, [ev.id, seatsLive, refreshSeats]);
  const cities = useCities();
  const [shared, setShared] = useState(false);
  // L'agenda ne se déplie qu'à la demande : les deux destinations
  // occupaient en permanence une place qu'on ne leur utilise qu'une fois.
  const [calOpen, setCalOpen] = useState(false);

  /**
   * Le partage natif ouvre le menu du téléphone — WhatsApp, Messenger, SMS,
   * selon ce qui est installé. Absent sur ordinateur et hors HTTPS : on
   * recopie le lien, ce qui revient au même en deux gestes de plus.
   */
  const share = async () => {
    const url = `${window.location.origin}/event/${ev.id}`;
    const line = ev.date ? `${ev.title} — ${fmtRange(ev.date, ev.endDate)}` : ev.title;
    if (navigator.share) {
      // Annuler le partage lève une exception : ce n'est pas une erreur.
      try { await navigator.share({ title: ev.title, text: line, url }); } catch {}
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setShared(true);
      setTimeout(() => setShared(false), 2000);
    } catch {}
  };
  const cat = categoryOf(ev.category);
  const cd = countdown(ev.date, ev.endDate, ev.time, ev.endTime);
  const groups = { in: [], maybe: [], out: [] };
  Object.entries(ev.rsvps || {}).forEach(([n, s]) => groups[s]?.push(n));
  const mine = ev.rsvps?.[me];
  const isBig = (ev.scale || "daily") === "big";
  const links = (ev.links || []).filter((l) => l.url);
  const isCreator = ev.createdBy === me;
  const home = ev.placeId ? savedPlaces.find((p) => p.id === ev.placeId) : null;
  // Fin inférieure au début : l'event court jusqu'au lendemain.
  const overnight = Boolean(ev.time && ev.endTime && ev.endTime < ev.time);
  const timeLabel = ev.time
    ? (ev.endTime ? `${ev.time} – ${ev.endTime}${overnight ? " (le lendemain)" : ""}` : ev.time)
    : "";

  // L'en-tête : la couleur de la catégorie en teinte, le titre, une ligne
  // d'infos. Les boutons en icônes, pour laisser la place au plan.
  const head = (
    <div className="dh" style={{ "--c": cat.color }}>
      <div className="dh-top">
        <button className="dh-ic" onClick={onBack} aria-label="Retour"><ChevronLeft size={19} /></button>
        <div className="dh-acts">
          {ev.date && <button className={"dh-ic" + (calOpen ? " on" : "")} aria-label="Ajouter à mon agenda" aria-expanded={calOpen} onClick={() => setCalOpen((o) => !o)}><CalendarPlus size={17} /></button>}
          <button className="dh-ic" aria-label="Partager" onClick={share}>{shared ? <Check size={17} /> : <Share2 size={17} />}</button>
        </div>
      </div>
      {calOpen && (
        <div className="dh-cal">
          <button className="cal-btn" onClick={() => { downloadICS(ev); setCalOpen(false); }}>Apple / iCal</button>
          <a className="cal-btn" href={googleCalUrl(ev)} target="_blank" rel="noopener noreferrer">Google Agenda</a>
        </div>
      )}
      <div className="dh-main">
        <span className="dh-emoji">{cat.emoji}</span>
        <h1 className="dh-title">{ev.title}</h1>
      </div>
      <div className="dh-meta">
        <span style={{ color: cat.color, fontWeight: 700 }}>{cat.label}</span>
        {isBig && <span><Sparkles size={12} /> Big event</span>}
        {ev.city && <span>{cities.emoji(ev.city)} {ev.city}</span>}
        {ev.date ? (cd && !cd.past && <span className="dh-cd">{cd.text}</span>)
          : <span className="dh-cd"><CalendarClock size={12} /> Date à voter</span>}
        {!ev.place && modOn(ev, "placePoll") && <span className="dh-cd"><MapPinned size={12} /> Lieu à voter</span>}
      </div>
    </div>
  );

  return (
    <div className="detail">
      {head}

      <div className="wrap">
        <div className="info-row"><CalendarDays size={18} /><div><b>{fmtRange(ev.date, ev.endDate)}</b>{timeLabel && <span className="soft"> · {timeLabel}</span>}</div></div>
        {ev.place && <div className="info-row"><MapPin size={18} /><div><b>{ev.place}</b></div></div>}
        {/* Un lieu du carnet : on lit ses infos à la source, toujours à jour
            si son propriétaire change le code. */}
        {home && (home.address || home.doorCode || home.access || home.wifiName || home.wifiPassword) && (
          <div className="home-info">
            {home.address && <a href={mapsSearch(home.address)} target="_blank" rel="noopener noreferrer"><MapIcon size={14} /> {home.address}</a>}
            {home.doorCode && <span><KeyRound size={14} /> Code : <b>{home.doorCode}</b><CopyBtn text={home.doorCode} label="Copier le code" /></span>}
            {home.access && <span><Building size={14} /> {home.access}</span>}
            {(home.wifiName || home.wifiPassword) && (
              <span className="home-wifi"><Wifi size={14} />
                <span>{home.wifiName && <>{home.wifiName}</>}{home.wifiName && home.wifiPassword && " · "}{home.wifiPassword && <>mdp <b>{home.wifiPassword}</b></>}</span>
                {home.wifiPassword && <CopyBtn text={home.wifiPassword} label="Copier le mot de passe wifi" />}
              </span>
            )}
          </div>
        )}

        {ev.description && <OrganizerNote text={ev.description} by={ev.createdBy} color={cat.color} />}

        <div className="rsvp-box">
          <div className="rsvp-q">Tu es chaud ?</div>
          <div className="rsvp-btns">
            {Object.entries(RS).map(([k, v]) => {
              const Icon = v.icon; const on = mine === k;
              return <button key={k} className={"rsvp" + (on ? " on" : "")} title={on ? "Reclique pour retirer ta réponse" : v.label} style={on ? { background: v.color, borderColor: v.color, color: "#fff" } : { color: v.color }} onClick={() => actions.rsvp(ev.id, k)}><Icon size={16} /> {v.label}</button>;
            })}
          </div>
          {mine && <p className="rsvp-undo">Reclique sur ta réponse pour la retirer.</p>}
        </div>

        {isCreator && !isPastEvent(ev) && <Nudge ev={ev} me={me} members={members} onNudge={actions.nudge} />}

        {["in", "maybe", "out"].map((k) => groups[k].length > 0 && (
          <div className="people" key={k}>
            <div className="people-label" style={{ color: RS[k].color }}>{RS[k].label} · {groups[k].length}</div>
            {/* Le nom en entier : sur mobile une infobulle `title` ne s'ouvre
                jamais, des initiales seules ne disent donc rien à personne. */}
            <div className="avatars">{groups[k].map((n) => (
              <span className="person" key={n} style={{ borderColor: RS[k].color }}>
                <span className="person-ini" style={{ background: RS[k].color }}>{initials(nameOf(n))}</span>
                <span className="person-name">{nameOf(n)}{n === me && " (toi)"}</span>
              </span>
            ))}</div>
          </div>
        ))}

        {modOn(ev, "transport") && <Transport ev={ev} me={me} actions={actions} />}
        {modOn(ev, "hosting") && <Hosting ev={ev} me={me} actions={actions} />}
        {modOn(ev, "datePoll") && <DatePoll ev={ev} me={me} isCreator={isCreator} actions={actions} focus={openPoll === "date"} />}
        {modOn(ev, "placePoll") && <PlacePoll ev={ev} me={me} isCreator={isCreator} actions={actions} places={places} savedPlaces={savedPlaces} focus={openPoll === "place"} />}
        {modOn(ev, "todos") && <TodoList ev={ev} me={me} actions={actions} kind="todo" />}
        {modOn(ev, "courses") && <TodoList ev={ev} me={me} actions={actions} kind="course" />}

        {links.length > 0 && (
          <div className="links-box">
            <div className="links-title">Les liens du plan</div>
            {links.map((l, i) => {
              const k = LINK_KINDS[l.kind] || LINK_KINDS.other; const Icon = k.icon;
              return (
                <a key={i} className="link-btn" href={normUrl(l.url)} target="_blank" rel="noopener noreferrer" style={{ "--lc": k.color }}>
                  <span className="link-ic"><Icon size={18} /></span><span className="link-lbl">{l.label || k.label}</span><ExternalLink size={15} className="link-out" />
                </a>
              );
            })}
          </div>
        )}

        {/* Le chat remplace les commentaires : il est sur tous les events. */}
        <Chat ev={ev} me={me} actions={actions} initialOpen={openChat} />

        {isCreator && <ModuleToggles ev={ev} actions={actions} />}
        <div className="detail-by">Créé par {nameOf(ev.createdBy)}</div>
        {/* Un event passé est figé : on ne réécrit pas l'histoire. */}
        {isCreator && !isPastEvent(ev) && (
          <button className="ghost-btn edit-btn" onClick={onEdit}><Pencil size={15} /> Modifier l&apos;event</button>
        )}
        {isCreator && (confirmDel ? (
          <div className="del-confirm" role="alertdialog" aria-label="Confirmer la suppression">
            <p><AlertTriangle size={15} /> Supprimer «&nbsp;{ev.title}&nbsp;» ?</p>
            <p className="del-confirm-sub">Les réponses, commentaires et listes partiront avec. C&apos;est définitif.</p>
            <div className="del-confirm-acts">
              <button className="ghost-btn" onClick={() => setConfirmDel(false)}>Annuler</button>
              <button className="del-btn danger" onClick={() => actions.del(ev.id, ev.title)}><Trash2 size={15} /> Oui, supprimer</button>
            </div>
          </div>
        ) : (
          <button className="del-btn" onClick={() => setConfirmDel(true)}><Trash2 size={15} /> Supprimer l&apos;event</button>
        ))}
      </div>
    </div>
  );
}

// ---------- le mot de l'organisateur ----------
const URL_RE = /(https?:\/\/[^\s]+|www\.[^\s]+)/;
// Sans drapeau g : un test répété ne garde pas de position d'un appel à l'autre.
const IS_URL = /^(https?:\/\/|www\.)/;

/** Les liens deviennent cliquables, le reste reste du texte. */
function linkify(line) {
  return line.split(URL_RE).map((part, i) =>
    IS_URL.test(part)
      ? <a key={i} href={normUrl(part)} target="_blank" rel="noopener noreferrer">{part.replace(/^https?:\/\//, "")}</a>
      : part);
}

/**
 * La description lue comme ce qu'elle est : un message de l'organisateur.
 * Des paragraphes séparés par une ligne vide, des lignes en « - » qui
 * deviennent une vraie liste, et un pli au-delà de quelques lignes.
 */
function OrganizerNote({ text, by, color }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const body = useRef(null);
  useEffect(() => {
    const el = body.current;
    if (el) setLong(el.scrollHeight > 168);
  }, [text]);

  const blocks = text.trim().split(/\n\s*\n/).map((block, b) => {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const out = [];
    let list = [];
    const flush = () => { if (list.length) { out.push(<ul key={`l${out.length}`}>{list.map((x, i) => <li key={i}>{linkify(x)}</li>)}</ul>); list = []; } };
    for (const l of lines) {
      const m = l.match(/^[-•*]\s+(.*)$/);
      if (m) list.push(m[1]);
      else { flush(); out.push(<p key={`p${out.length}`}>{linkify(l)}</p>); }
    }
    flush();
    return <div className="note-block" key={b}>{out}</div>;
  });

  return (
    <section className="note" style={{ "--c": color }}>
      <div className="note-head">
        <span className="note-av">{initials(nameOf(by))}</span>
        <span>Le mot de <b>{nameOf(by)}</b></span>
      </div>
      <div className={"note-body" + (long && !open ? " folded" : "")} ref={body}>{blocks}</div>
      {long && (
        <button className="note-more" onClick={() => setOpen((o) => !o)}>
          {open ? "Réduire" : "Lire la suite"} <ChevronDown size={15} style={{ transform: open ? "rotate(180deg)" : "" }} />
        </button>
      )}
    </section>
  );
}

/** Copie un code ; la coche dit que c'est fait, sans toast à part. */
function CopyBtn({ text, label }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      // Hors HTTPS le presse-papier est refusé : le code reste lisible.
    }
  };
  return (
    <button type="button" className={"copy-btn" + (done ? " done" : "")} aria-label={label} onClick={copy}>
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

// ---------- quoi de neuf ----------
// À chaque nouveau lot : réécrire la liste et augmenter NEWS_VERSION. La
// fenêtre s'ouvre une fois par téléphone, pour qui avait déjà l'app.
const NEWS_VERSION = 3;
const NEWS = [
  ["🧭", "Une barre en bas", "Events, Agenda, Lieux et Moi à portée de pouce, et le + au milieu pour lancer un plan"],
];

function WhatsNew({ onClose }) {
  return (
    <Modal title="Quoi de neuf 🎉" onClose={onClose}>
      <ul className="news">
        {NEWS.map(([icon, title, text]) => (
          <li key={title}><span className="news-ic">{icon}</span><span><b>{title}</b> : {text}</span></li>
        ))}
      </ul>
      <button className="btn-primary big" onClick={onClose}>Compris !</button>
    </Modal>
  );
}

// ---------- relance ----------
const NUDGE_DELAY = 24 * 3600 * 1000;
const nudgeWaiting = (at) => Boolean(at) && Date.now() - at < NUDGE_DELAY;

/**
 * Le créateur relance ceux qui n'ont pas répondu, et les « peut-être ».
 * Le compte affiché est celui des membres visés : qui a coupé les relances
 * ou n'a pas activé les notifs ne recevra rien, mais on ne le sait pas d'ici.
 */
function Nudge({ ev, me, members, onNudge }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const targets = members.filter((m) => m !== me && (!ev.rsvps?.[m] || ev.rsvps[m] === "maybe")).length;
  const wait = nudgeWaiting(ev.nudgedAt);
  // Tant qu'un sondage est ouvert, on ne demande pas « tu viens ? » à un
  // plan sans date : on demande de voter.
  const fallback = !ev.date && modOn(ev, "datePoll") ? "Vote pour la date"
    : !ev.place && modOn(ev, "placePoll") ? "Vote pour le lieu"
    : "Tu viens ? Dis-le en un clic";

  const send = async () => {
    setBusy(true); setErr("");
    const r = await onNudge(ev.id, text.trim(), fallback);
    setBusy(false);
    if (r?.error) { setErr(r.error); return; }
    setOpen(false); setText("");
  };

  if (wait || targets === 0) {
    return (
      <div className="nudge">
        <button className="nudge-btn" disabled><BellRing size={15} />
          {wait ? `Relancé ${timeAgo(ev.nudgedAt)}` : "Tout le monde a répondu"}</button>
        {wait && <p className="nudge-hint">Prochaine relance possible demain.</p>}
      </div>
    );
  }
  return (
    <div className="nudge">
      {!open ? (
        <button className="nudge-btn" onClick={() => setOpen(true)}><BellRing size={15} />
          Relancer {targets} fréro{targets > 1 ? "s" : ""}</button>
      ) : (
        <div className="nudge-form">
          <p className="nudge-hint">Ceux qui n&apos;ont pas répondu, et les « peut-être ». Une relance par jour.</p>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={140}
            placeholder={`Un petit mot ? Sinon : « ${fallback} »`} />
          {err && <p className="field-err" role="alert"><AlertTriangle size={14} /> {err}</p>}
          <div className="nudge-acts">
            <button className="ghost-btn" onClick={() => { setOpen(false); setErr(""); }}>Annuler</button>
            <button className="btn-primary sm" disabled={busy} onClick={send}><BellRing size={15} /> {busy ? "Envoi…" : "Envoyer la relance"}</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- qui y va comment ----------
function Transport({ ev, me, actions }) {
  const list = ev.transport || [];
  const mine = list.find((t) => t.by === me);
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState(mine?.mode || "voiture");
  const [seats, setSeats] = useState(mine?.seats ? String(mine.seats) : "");
  const [at, setAt] = useState(mine?.at || "");
  // Le jour de l'event par défaut : c'est le plus souvent celui du trajet.
  const [atDate, setAtDate] = useState(mine?.atDate || ev.date || "");
  const timeKind = TRANSPORT[mode]?.time;
  const [err, setErr] = useState("");
  // Mes passagers : je ne descends pas en dessous, et ne plus conduire les
  // libère — on demande avant.
  const taken = seatsUsed(ev, "car", me);
  const booked = (ev.seats?.car || []).filter((x) => x.host === me).length;
  const releaseOk = () => !booked || !offersSeats(ev, "car", me) ||
    window.confirm(`${booked} personne${booked > 1 ? "s sont inscrites" : " est inscrite"} dans ta voiture : ${booked > 1 ? "elles seront libérées et prévenues" : "elle sera libérée et prévenue"}. Continuer ?`);
  const save = () => {
    if (mode === "voiture" && (Number(seats) || 0) < taken) { setErr(`${taken} sièges sont déjà pris : retire quelqu'un d'abord.`); return; }
    if (mode !== "voiture" && !releaseOk()) return;
    setErr("");
    actions.setTransport(ev.id, {
      mode,
      seats: mode === "voiture" ? (Number(seats) || 0) : 0,
      at: timeKind ? at : "",
      atDate: timeKind ? atDate : "",
    });
    setEditing(false);
  };
  return (
    <section className="block">
      <div className="block-head"><Car size={17} /> Qui y va comment ?</div>
      {list.length === 0 && !editing && <p className="block-hint">Dis comment tu comptes t&apos;y rendre — pratique pour s&apos;organiser en covoiturage.</p>}
      {list.map((t) => {
        const m = TRANSPORT[t.mode] || TRANSPORT.autre; const Icon = m.icon;
        return (
          <div className="tprow" key={t.id}>
            <span className="tp-ic" style={{ background: m.color }}><Icon size={16} /></span>
            <div className="tp-info st-info">
              <b>{nameOf(t.by)}</b> · {m.label}
              {(t.at || t.atDate) && m.time && <span className="tp-at">{tripWhen(TIME_SHORT[m.time], t.atDate, t.at)}</span>}
              {t.mode === "voiture" && <SeatOffer ev={ev} me={me} kind="car" host={t.by} spots={Number(t.seats) || 0} actions={actions} />}
            </div>
          </div>
        );
      })}
      {editing ? (
        <div className="tp-edit">
          <div className="catpick">
            {Object.entries(TRANSPORT).map(([k, v]) => (
              <button key={k} type="button" className={"catchip" + (mode === k ? " on" : "")}
                style={mode === k ? { background: v.color, borderColor: v.color, color: "#fff" } : { color: v.color, borderColor: v.color + "55" }}
                onClick={() => setMode(k)}>{v.label}</button>
            ))}
          </div>
          {mode === "voiture" && <input className="tp-seats" type="number" min={taken} value={seats} placeholder="Places dispo" onChange={(e) => setSeats(e.target.value)} />}
          {timeKind && (
            <div className="tp-time">
              <span>{TIME_LABEL[timeKind]} <em>(optionnel)</em></span>
              <div className="tp-when">
                <input type="date" value={atDate} onChange={(e) => setAtDate(e.target.value)} aria-label={`${TIME_LABEL[timeKind]} : jour`} />
                <input type="time" value={at} onChange={(e) => setAt(e.target.value)} aria-label={`${TIME_LABEL[timeKind]} : heure`} />
              </div>
            </div>
          )}
          {err && <p className="st-err" role="alert">{err}</p>}
          <div className="tp-actions"><button className="btn-primary sm" onClick={save}>Enregistrer</button><button className="ghost-btn" onClick={() => { setEditing(false); setErr(""); }}>Annuler</button></div>
        </div>
      ) : (
        <div className="tp-cta">
          <button className="btn-soft" onClick={() => setEditing(true)}>{mine ? "Modifier mon trajet" : "Ajouter comment j'y vais"}</button>
          {mine && <button className="ghost-btn danger" onClick={() => releaseOk() && actions.delTransport(ev.id)}>Retirer</button>}
        </div>
      )}
    </section>
  );
}

// ---------- sondages : le gagnant, et l'arrivée depuis une relance ----------
/**
 * Arrivé d'une relance (?poll=date|place), la fiche se place sur le
 * sondage et le fait briller un instant : c'est là qu'on tranche.
 */
function usePollFocus(focus) {
  const ref = useRef(null);
  useEffect(() => {
    if (!focus || !ref.current) return;
    const el = ref.current;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("poll-focus");
    const t = setTimeout(() => el.classList.remove("poll-focus"), 2400);
    return () => clearTimeout(t);
  }, [focus]);
  return ref;
}

/**
 * Pour le créateur, tant que rien n'est fixé : l'option en tête et de quoi
 * l'appliquer d'un geste. En cas d'égalité, un bouton par option ex aequo —
 * c'est à lui de trancher. Rien tant que personne n'a voté.
 *
 * `poll` arrive trié, le plus de votes d'abord.
 */
function PollWinner({ poll, labelOf, what, onPick }) {
  const top = poll[0]?.votes.length || 0;
  if (top === 0) return null;
  const leaders = poll.filter((o) => o.votes.length === top);
  const votes = `${top} vote${top > 1 ? "s" : ""}`;
  if (leaders.length === 1) {
    const o = leaders[0];
    return (
      <div className="poll-win">
        <span className="poll-win-txt">🏆 <b>{labelOf(o)}</b> en tête · {votes}</span>
        <button className="poll-win-btn" onClick={() => onPick(o)}><Lock size={14} /> Fixer {what}</button>
      </div>
    );
  }
  return (
    <div className="poll-win">
      <span className="poll-win-txt">⚖️ Égalité à {votes} : à toi de trancher</span>
      <div className="poll-win-tie">
        {leaders.map((o) => (
          <button key={o.id} className="poll-win-btn" onClick={() => onPick(o)}><Lock size={14} /> {labelOf(o)}</button>
        ))}
      </div>
    </div>
  );
}

// ---------- sondage de lieu ----------
function PlacePoll({ ev, me, isCreator, actions, places, savedPlaces, focus = false }) {
  const ref = usePollFocus(focus);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [placeId, setPlaceId] = useState("");
  const poll = [...(ev.placePoll || [])].sort((a, b) => b.votes.length - a.votes.length);
  const add = () => {
    if (!label.trim()) return;
    actions.addPlace(ev.id, label.trim(), url.trim(), placeId);
    setLabel(""); setUrl(""); setPlaceId("");
  };
  const lock = (o) => window.confirm(`Figer « ${o.label} » ? Les présents seront prévenus.`) && actions.lockPlace(ev.id, o.id);
  return (
    <section className="block" ref={ref}>
      <div className="block-head"><MapPinned size={17} /> Sondage de lieu</div>
      {isCreator && !ev.place && <PollWinner poll={poll} labelOf={(o) => o.label} what="ce lieu" onPick={lock} />}
      {poll.length === 0 && <p className="block-hint">Proposez des endroits avec leur lien Maps, chacun vote. Le créateur fige le gagnant.</p>}
      {ev.place && poll.length > 0 && <p className="block-hint">Lieu fixé : {ev.place}. Vous pouvez proposer autre chose.</p>}
      {poll.map((o) => {
        const voted = o.votes.includes(me);
        return (
          <div className="pollrow" key={o.id}>
            <button className={"pollvote" + (voted ? " on" : "")} onClick={() => actions.votePlace(ev.id, o.id)}><Check size={14} /> {o.votes.length}</button>
            <div className="pollinfo">
              <b>{o.placeId && <House size={13} className="poll-home" />}{o.label}</b>
              {o.url && <a className="poll-maps" href={normUrl(o.url)} target="_blank" rel="noopener noreferrer"><MapIcon size={12} /> Voir sur Maps</a>}
              {o.votes.length > 0 && <div className="pollnames">{o.votes.map(nameOf).join(", ")}</div>}
            </div>
            {isCreator && <button className="polllock" aria-label="Figer ce lieu" title="Figer ce lieu"
              onClick={() => lock(o)}><Lock size={14} /></button>}
            {(isCreator || (o.by ?? o.votes[0]) === me) && <button className="tododel" aria-label="Retirer ce lieu" title="Retirer ce lieu" onClick={() => actions.delPlace(ev.id, o.id)}><X size={15} /></button>}
          </div>
        );
      })}
      <div className="placeadd">
        <PlaceInput value={label} onChange={(v) => { setLabel(v); setPlaceId(""); }} places={places}
          saved={savedPlaces} onPick={(p) => { setLabel(p.name); setPlaceId(p.id); setUrl(p.address ? mapsSearch(p.address) : ""); }}
          placeholder="Nom du lieu — Ex. Le Bibent, chez Max" onEnter={add} />
        <div className="placeadd-row">
          <input value={url} placeholder="Lien Google Maps (optionnel)" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <button className="addbtn" onClick={add} disabled={!label.trim()}><Plus size={18} /></button>
        </div>
      </div>
    </section>
  );
}

// ---------- le shotgun ----------
/**
 * Ce qui pend sous un hôte ou un conducteur : le décompte, les inscrits,
 * la file d'attente, et le bouton pour réserver. Mon nom est toujours le
 * dernier des inscrits, avec mon +1 à cocher et une croix pour me libérer.
 * L'hôte, lui, a une croix sur chacun.
 */
function SeatOffer({ ev, me, kind, host, spots, actions }) {
  const S = SEAT[kind];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const all = ev.seats?.[kind] || [];
  const mine = all.find((x) => x.guest === me);
  const guests = all.filter((x) => x.host === host && !x.waiting);
  const queue = all.filter((x) => x.host === host && x.waiting);
  const used = seatsUsed(ev, kind, host);
  const free = spots - used;
  const isHost = host === me;
  const here = mine?.host === host;
  const coming = ev.rsvps?.[me] === "in";
  const ordered = [...guests.filter((g) => g.guest !== me), ...guests.filter((g) => g.guest === me)];

  const act = async (op, arg) => {
    if (busy) return;
    setBusy(true); setErr("");
    const r = await actions.seat(ev.id, op, kind, arg);
    setBusy(false);
    if (r?.error) setErr(r.error);
  };

  const label = (g) => `${nameOf(g.guest)}${g.plusOne ? " +1" : ""}`;
  const kick = (g) => isHost && (
    <button className="st-x" onClick={() => act("kick", g.guest)} aria-label={`Retirer ${nameOf(g.guest)}`} title="Retirer"><X size={12} /></button>
  );
  const myTag = (g, wait) => (
    <span key={g.guest} className={"st-tag mine" + (wait ? " wait" : "")}>
      {nameOf(me)}
      <button className={"st-plus" + (g.plusOne ? " on" : "")} disabled={busy} onClick={() => act("plusOne", !g.plusOne)}
        aria-pressed={g.plusOne} title={g.plusOne ? "Retirer ton +1" : "Ajouter un +1"}>+1</button>
      <button className="st-x" disabled={busy} onClick={() => act("leave")} title={wait ? "Quitter la file" : "Me libérer"}
        aria-label={wait ? "Quitter la file" : "Me libérer"}><X size={12} /></button>
    </span>
  );

  return (
    <>
      <div className="st-head">
        <span className="st-dots" aria-hidden="true">
          {Array.from({ length: Math.max(spots, used) }).map((_, i) => <i key={i} className={i < used ? "on" : ""} />)}
        </span>
        <span className={"st-count" + (free <= 0 ? " full" : "")}>{used}/{spots}</span>
      </div>
      {ordered.length > 0 && (
        <div className="st-tags">
          {ordered.map((g) => g.guest === me ? myTag(g, false) : <span key={g.guest} className="st-tag">{label(g)}{kick(g)}</span>)}
        </div>
      )}
      {queue.length > 0 && (
        <div className="st-queue">
          <div className="st-queue-head"><Hourglass size={13} /> File d&apos;attente · {queue.length} personne{queue.length > 1 ? "s" : ""}</div>
          {queue.map((g, i) => (
            <div key={g.guest} className="st-queue-row">
              <b>{i + 1}</b> {g.guest === me ? myTag(g, true) : <>{label(g)}{kick(g)}</>}
            </div>
          ))}
          <div className="st-queue-hint">{S.hint}, le premier de la file qui rentre est inscrit automatiquement et prévenu.</div>
        </div>
      )}
      {!isHost && !here && (
        coming ? (
          <button className={"st-act" + (free > 0 ? "" : " wait")} disabled={busy} onClick={() => act("join", host)}>
            {free > 0
              ? <><Plus size={14} /> {mine ? S.change(nameOf(host)) : S.reserve}</>
              : <><Hourglass size={14} /> Rejoindre la file d&apos;attente (tu serais {queue.length + 1}ᵉ)</>}
          </button>
        ) : <p className="st-soft">Réponds « je viens » pour réserver.</p>
      )}
      {err && <p className="st-err" role="alert">{err}</p>}
    </>
  );
}

// ---------- hébergement ----------
function Hosting({ ev, me, actions }) {
  const list = ev.hosting || [];
  const mine = list.find((h) => h.by === me);
  const [editing, setEditing] = useState(false);
  const [seeking, setSeeking] = useState(mine?.seeking ?? false);
  const [spots, setSpots] = useState(mine?.spots ? String(mine.spots) : "");
  const [err, setErr] = useState("");
  // Ceux qui dorment déjà chez moi : je ne descends pas en dessous, et
  // retirer mon offre les libère — on demande avant.
  const taken = seatsUsed(ev, "hosting", me);
  const booked = (ev.seats?.hosting || []).filter((x) => x.host === me).length;
  const releaseOk = () => !booked || !offersSeats(ev, "hosting", me) ||
    window.confirm(`${booked} personne${booked > 1 ? "s sont inscrites" : " est inscrite"} chez toi : ${booked > 1 ? "elles seront libérées et prévenues" : "elle sera libérée et prévenue"}. Continuer ?`);
  const save = () => {
    const n = seeking ? 0 : (Number(spots) || 0);
    if (!seeking && n < taken) { setErr(`${taken} places sont déjà prises : retire quelqu'un d'abord.`); return; }
    if (seeking && !releaseOk()) return;
    setErr("");
    actions.setHosting(ev.id, { seeking, spots: n });
    setEditing(false);
  };
  return (
    <section className="block">
      <div className="block-head"><BedDouble size={17} /> Qui peut héberger ?</div>
      {list.length === 0 && !editing && <p className="block-hint">Dis si tu peux loger du monde, ou si tu cherches une place.</p>}
      {list.map((h) => (
        <div className="tprow" key={h.id}>
          <span className="tp-ic" style={{ background: h.seeking ? "#B45309" : "#0F766E" }}>
            {h.seeking ? <UserPlus size={16} /> : <BedDouble size={16} />}
          </span>
          <div className="tp-info st-info">
            <b>{nameOf(h.by)}</b> · {h.seeking ? "Cherche un lit" : "Peut héberger"}
            {!h.seeking && <SeatOffer ev={ev} me={me} kind="hosting" host={h.by} spots={Number(h.spots) || 0} actions={actions} />}
          </div>
        </div>
      ))}
      {editing ? (
        <div className="tp-edit">
          <div className="catpick">
            <button type="button" className={"catchip" + (!seeking ? " on" : "")}
              style={!seeking ? { background: "#0F766E", borderColor: "#0F766E", color: "#fff" } : { color: "#0F766E", borderColor: "#0F766E55" }}
              onClick={() => setSeeking(false)}>Je peux héberger</button>
            <button type="button" className={"catchip" + (seeking ? " on" : "")}
              style={seeking ? { background: "#B45309", borderColor: "#B45309", color: "#fff" } : { color: "#B45309", borderColor: "#B4530955" }}
              onClick={() => setSeeking(true)}>Je cherche un lit</button>
          </div>
          {!seeking && <input className="tp-seats" type="number" min={taken} value={spots} placeholder="Places dispo" onChange={(e) => setSpots(e.target.value)} />}
          {err && <p className="st-err" role="alert">{err}</p>}
          <div className="tp-actions"><button className="btn-primary sm" onClick={save}>Enregistrer</button><button className="ghost-btn" onClick={() => { setEditing(false); setErr(""); }}>Annuler</button></div>
        </div>
      ) : (
        <div className="tp-cta">
          <button className="btn-soft" onClick={() => setEditing(true)}>{mine ? "Modifier" : "Me positionner"}</button>
          {mine && <button className="ghost-btn danger" onClick={() => releaseOk() && actions.delHosting(ev.id)}>Retirer</button>}
        </div>
      )}
    </section>
  );
}

// ---------- sondage de dates ----------
function DatePoll({ ev, me, isCreator, actions, focus = false }) {
  const ref = usePollFocus(focus);
  const isBig = (ev.scale || "daily") === "big";
  const [d, setD] = useState("");
  const [d2, setD2] = useState("");
  const poll = [...(ev.datePoll || [])].sort((a, b) => b.votes.length - a.votes.length);
  const badRange = Boolean(d && d2 && d2 < d);
  const add = () => {
    if (!d || badRange) return;
    actions.addDate(ev.id, d, isBig && d2 && d2 !== d ? d2 : "");
    setD(""); setD2("");
  };
  const lock = (o) => window.confirm(`Figer ${pollRange(o.date, o.endDate)} ? Les présents seront prévenus.`) && actions.lockDate(ev.id, o.id);
  return (
    <section className="block" ref={ref}>
      <div className="block-head"><CalendarClock size={17} /> Sondage de dates</div>
      {isCreator && !ev.date && <PollWinner poll={poll} labelOf={(o) => pollRange(o.date, o.endDate)} what="cette date" onPick={lock} />}
      {!ev.date && poll.length === 0 && <p className="block-hint">Pas encore de date. Proposez des créneaux, chacun vote pour ses dispos.</p>}
      {ev.date && <p className="block-hint">Date fixée : {fmtRange(ev.date, ev.endDate)}. Vous pouvez proposer d&apos;autres créneaux.</p>}
      {poll.map((o) => {
        const voted = o.votes.includes(me);
        return (
          <div className="pollrow" key={o.id}>
            <button className={"pollvote" + (voted ? " on" : "")} onClick={() => actions.voteDate(ev.id, o.id)}><Check size={14} /> {o.votes.length}</button>
            <div className="pollinfo">
              <span className="polldate">{pollRange(o.date, o.endDate)}</span>
              {o.votes.length > 0 && <div className="pollnames">{o.votes.map(nameOf).join(", ")}</div>}
            </div>
            {isCreator && <button className="polllock" aria-label="Figer ce créneau" title="Figer ce créneau"
              onClick={() => lock(o)}><Lock size={14} /></button>}
            {(isCreator || (o.by ?? o.votes[0]) === me) && <button className="tododel" aria-label="Retirer ce créneau" title="Retirer ce créneau" onClick={() => actions.delDate(ev.id, o.id)}><X size={15} /></button>}
          </div>
        );
      })}
      <div className="polladd">
        <label className="polladd-f"><span>{isBig ? "Du" : "Date"}</span>
          <input type="date" value={d} onChange={(e) => {
            const v = e.target.value; setD(v);
            // Même raison que dans le formulaire : placer le calendrier de fin.
            if (v && (!d2 || d2 < v)) setD2(v);
          }} />
        </label>
        {isBig && (
          <label className="polladd-f"><span>Au</span>
            <input type="date" value={d2} min={d} onChange={(e) => setD2(e.target.value)} />
          </label>
        )}
        <button className="polladd-btn" onClick={add} disabled={!d || badRange}><Plus size={16} /></button>
      </div>
      {badRange && <p className="field-err" role="alert"><AlertTriangle size={14} /> La fin du créneau est avant son début.</p>}
    </section>
  );
}

// ---------- to-do / liste ----------
// Une seule mécanique, deux listes : les tâches et les courses ne se
// mélangent pas, mais se cochent pareil.
const LIST_KINDS = {
  todo:   { label: "To-Do",            icon: ListTodo,     hint: "Ce qu'il y a à faire — chacun peut cocher ce qu'il prend en charge.", ph: "Ex. Réserver l'Airbnb, appeler le resto…" },
  course: { label: "Liste de courses", icon: ShoppingCart, hint: "Ce qu'il faut acheter — chacun coche ce qu'il ramène.",             ph: "Ex. Charbon, salade, enceinte…" },
};

function TodoList({ ev, me, actions, kind = "todo" }) {
  const [text, setText] = useState("");
  const conf = LIST_KINDS[kind];
  const Icon = conf.icon;
  const todos = (ev.todos || []).filter((t) => (t.kind || "todo") === kind);
  const add = () => { if (!text.trim()) return; actions.addTodo(ev.id, text.trim(), kind); setText(""); };
  return (
    <section className="block">
      <div className="block-head"><Icon size={17} /> {conf.label}</div>
      {todos.length === 0 && <p className="block-hint">{conf.hint}</p>}
      {todos.map((t) => (
        <div className={"todorow" + (t.done ? " done" : "")} key={t.id}>
          <button className="todocheck" aria-label={t.done ? "Décocher" : "Cocher"} onClick={() => actions.toggleTodo(ev.id, t.id)}>{t.done ? <CheckCircle2 size={20} /> : <Circle size={20} />}</button>
          <div className="todotext"><span>{t.text}</span><small>{t.done ? `pris par ${nameOf(t.doneBy)}` : `ajouté par ${nameOf(t.by)}`}</small></div>
          {/* Seul l'auteur : la base refuse la suppression au créateur de l'event,
              la croix lui promettait un geste qui revenait au rechargement. */}
          {t.by === me && <button className="tododel" aria-label="Retirer" onClick={() => actions.delTodo(ev.id, t.id)}><X size={15} /></button>}
        </div>
      ))}
      <div className="addrow">
        <input value={text} placeholder={conf.ph} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <button className="addbtn" onClick={add} disabled={!text.trim()}><Plus size={18} /></button>
      </div>
    </section>
  );
}

// ---------- toggles de sections (créateur) ----------
function ModuleToggles({ ev, actions }) {
  const mods = ev.modules || (ev.scale === "big" ? MODULES_BIG : MODULES_DAILY);
  return (
    <div className="modrow">
      <div className="modrow-lbl">Sections affichées sur l'event (réglable par toi, créateur·rice)</div>
      <div className="catpick">
        {MODULE_LABELS.map(([k, l]) => {
          const on = mods[k] !== false;
          return <button key={k} type="button" className={"catchip mod" + (on ? " on" : "")} onClick={() => actions.setModule(ev.id, k, !on)}>{on ? <Check size={13} /> : <Plus size={13} />} {l}</button>;
        })}
      </div>
    </div>
  );
}

// ---------- form bits ----------
// Un <label> transmet tout clic reçu à son premier contrôle. Pour un champ
// unique c'est ce qu'on veut ; pour un groupe de boutons ça cochait le
// premier du lot dès qu'on cliquait à côté — d'où `group`, qui rend un div.
function Field({ label, children, hint, group }) {
  const Tag = group ? "div" : "label";
  return (
    <Tag className="field" {...(group ? { role: "group", "aria-label": label } : {})}>
      <span>{label}</span>
      {children}
      {hint && <em className="field-hint">{hint}</em>}
    </Tag>
  );
}
/** Les catégories du groupe, plus `keep` : celle de l'event qu'on modifie. */
function CatPicker({ value, onChange, keep = "" }) {
  const { categories } = useContext(GroupCtx);
  return (
    <div className="catpick">
      {groupCategories(categories, keep).map((k) => [k, CATEGORIES[k]]).map(([k, v]) => (
        <button key={k} type="button" className={"catchip" + (value === k ? " on" : "")}
          style={value === k ? { background: v.color, borderColor: v.color, color: "#fff" } : { color: v.color, borderColor: v.color + "55" }}
          onClick={() => onChange(k)}>{v.emoji} {v.label}</button>
      ))}
    </div>
  );
}
// Montre, pendant la création, ce que les sections cochées donneront.
function ModulePreview({ modules, usePoll }) {
  const on = MODULE_LABELS.filter(([k]) => (k === "datePoll" ? usePoll || modules[k] : modules[k]));
  return (
    <div className="preview">
      <div className="preview-lbl">Ce que ton event affichera</div>
      {on.length === 0 ? (
        <p className="preview-empty">Aucune section — l&apos;event montrera juste son titre, sa date, son lieu et qui vient.</p>
      ) : on.map(([k]) => {
        const m = MODULE_META[k];
        const Icon = m.icon;
        return (
          <div className="preview-block" key={k}>
            <div className="preview-head"><Icon size={15} /> {m.title}</div>
            <p className="preview-hint">{m.hint}</p>
          </div>
        );
      })}
    </div>
  );
}

// Les champs date/heure natifs n'offrent aucun moyen de se vider sur mobile.
// Le bouton est placé SOUS le champ, jamais par-dessus : sur iOS le sélecteur
// natif capte tout toucher qui tombe dans sa surface, même au-dessus de lui.
function Clearable({ value, onClear, children }) {
  return (
    <div className="clearable">
      {children}
      {value && (
        <button type="button" className="clearbtn" onClick={onClear}>
          <X size={12} /> Effacer
        </button>
      )}
    </div>
  );
}

function CityPicker({ value, onChange }) {
  const cities = useCities();
  // Une ville hors de la liste du groupe bascule le champ libre en mode ouvert.
  const [free, setFree] = useState(Boolean(value) && !cities.has(value));
  return (
    <>
      <div className="catpick">
        {cities.list.map((c) => (
          <button key={c} type="button" className={"catchip city" + (value === c ? " on" : "")}
            onClick={() => { setFree(false); onChange(value === c ? "" : c); }}>{cities.emoji(c)} {c}</button>
        ))}
        <button type="button" className={"catchip city" + (free ? " on" : "")}
          onClick={() => { const next = !free; setFree(next); if (!next) onChange(""); else if (cities.has(value)) onChange(""); }}>
          📍 Autre…
        </button>
      </div>
      {free && (
        <input className="city-free" autoFocus value={cities.has(value) ? "" : value}
          placeholder="Ex. Lisbonne, Berlin, Biarritz…" onChange={(e) => onChange(e.target.value)} />
      )}
    </>
  );
}
function ScaleSeg({ value, onChange }) {
  return (
    <div className="seg inline">
      <button type="button" className={value === "big" ? "on" : ""} onClick={() => onChange("big")}><Sparkles size={15} /> Big event</button>
      <button type="button" className={value === "daily" ? "on" : ""} onClick={() => onChange("daily")}>Au quotidien</button>
    </div>
  );
}

/** Remet un event existant à plat dans les champs du formulaire. */
function formFromEvent(ev) {
  const link = (kind) => (ev.links || []).find((l) => l.kind === kind) || {};
  const maps = link("maps"), other = link("other");
  return {
    title: ev.title, category: ev.category, scale: ev.scale || "daily", city: ev.city,
    date: ev.date, endDate: ev.endDate, time: ev.time, endTime: ev.endTime,
    place: ev.place, placeId: ev.placeId || "", description: ev.description,
    // Sans date, l'event est forcément en sondage.
    usePoll: !ev.date,
    tricount: link("tricount").url || "", messenger: link("messenger").url || "", airbnb: link("airbnb").url || "",
    mapsLabel: maps.url ? maps.label : "", mapsUrl: maps.url || "",
    otherLabel: other.url ? other.label : "", otherUrl: other.url || "",
    modules: { ...(ev.modules || (ev.scale === "big" ? MODULES_BIG : MODULES_DAILY)) },
  };
}

// Un big event est le plus souvent un voyage, un plan du quotidien une soirée
// — quand le groupe les a retenues. Sinon sa première catégorie.
const defCat = (scale, categories) => {
  const own = groupCategories(categories);
  const wish = scale === "big" ? "voyage" : "soiree";
  return own.includes(wish) ? wish : own[0];
};

function EventForm({ defScale, defCity, initial, onClose, onSave, places, savedPlaces = [] }) {
  const editing = Boolean(initial);
  const { categories } = useContext(GroupCtx);
  const cities = useCities();
  // Sans villes, le groupe ne demande pas où : le champ reste libre.
  const needCity = cities.list.length > 0;
  const [f, setF] = useState(() => initial ? formFromEvent(initial) : {
    title: "", category: defCat(defScale || "big", categories), scale: defScale || "big", city: defCity || "",
    date: "", endDate: "", time: "", endTime: "", place: "", placeId: "", description: "",
    usePoll: false, tricount: "", messenger: "", airbnb: "",
    mapsLabel: "", mapsUrl: "", otherLabel: "", otherUrl: "",
    modules: { ...(defScale === "big" ? MODULES_BIG : MODULES_DAILY) },
  });
  const [start] = useState(f);
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
  const isBig = f.scale === "big";

  // Le reste du formulaire se replie : titre, ville, date, lieu et détails suffisent
  // à lancer la plupart des plans. Le résumé dit ce qui est déjà rempli,
  // pour qu'un réglage replié ne passe pas inaperçu.
  const sectionCount = MODULE_LABELS.filter(([k]) => k === "datePoll" ? (f.usePoll || f.modules[k]) : f.modules[k]).length;
  const linkCount = [f.mapsUrl, f.tricount, f.messenger, f.airbnb, f.otherUrl].filter((v) => v.trim()).length;
  const extras = [
    sectionCount && `${sectionCount} section${sectionCount > 1 ? "s" : ""}`,
    linkCount && `${linkCount} lien${linkCount > 1 ? "s" : ""}`,
  ].filter(Boolean);
  // En modification, on ouvre d'office si quelque chose y est déjà rempli.
  const [more, setMore] = useState(() => editing && (Object.values(initial.modules || {}).some(Boolean) || (initial.links || []).length > 0));
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  /**
   * La date de début amorce celle de fin quand elle est vide ou devenue
   * antérieure. Sans ça, iOS ouvre le calendrier de fin sur le mois courant :
   * pour un ski en février 2027, il fallait faire défiler cinq mois.
   * `min` seul ne suffit pas, Safari ne s'en sert pas pour se positionner.
   */
  const setStart = (e) => {
    const v = e.target.value;
    setF((prev) => ({
      ...prev,
      date: v,
      endDate: v && (!prev.endDate || prev.endDate < v) ? v : prev.endDate,
    }));
  };
  const clear = (k) => () => setF({ ...f, [k]: "" });

  // Une fin antérieure au début est refusée explicitement, plutôt que
  // silencieusement ignorée comme avant.
  const dateError = isBig && f.date && f.endDate && f.endDate < f.date
    ? "La date de fin est avant la date de début."
    : "";
  // Une heure de fin inférieure n'est pas une faute : la soirée déborde sur
  // le lendemain. On le signale sans bloquer.
  const overnight = !isBig && f.time && f.endTime && f.endTime < f.time;
  const invalid = Boolean(dateError);

  // quand on change de type, on réaligne les sections par défaut de ce type
  // La catégorie suit le type tant qu'on ne l'a pas choisie soi-même.
  const switchScale = (s) => setF({ ...f, scale: s, category: f.category === defCat(f.scale, categories) ? defCat(s, categories) : f.category, modules: { ...(s === "big" ? MODULES_BIG : MODULES_DAILY), datePoll: f.usePoll || (s === "big" ? MODULES_BIG : MODULES_DAILY).datePoll } });

  const save = () => {
    const links = [];
    if (f.mapsUrl.trim()) links.push({ kind: "maps", label: f.mapsLabel.trim() || "Google Maps", url: f.mapsUrl.trim() });
    if (f.tricount.trim()) links.push({ kind: "tricount", label: "Tricount", url: f.tricount.trim() });
    if (f.messenger.trim()) links.push({ kind: "messenger", label: "Conv Messenger", url: f.messenger.trim() });
    if (f.airbnb.trim()) links.push({ kind: "airbnb", label: "Airbnb", url: f.airbnb.trim() });
    if (f.otherUrl.trim()) links.push({ kind: "other", label: f.otherLabel.trim() || "Lien", url: f.otherUrl.trim() });
    // Une fin égale au début, c'est un event d'un jour : on ne la stocke pas.
    const endDate = isBig && f.endDate && f.endDate !== f.date ? f.endDate : "";
    const modules = { ...f.modules, datePoll: f.usePoll ? true : f.modules.datePoll };
    onSave({
      title: f.title.trim(), category: f.category, scale: f.scale, city: f.city,
      date: f.usePoll ? "" : f.date, endDate: f.usePoll ? "" : endDate,
      time: isBig || f.usePoll ? "" : f.time, endTime: isBig || f.usePoll ? "" : f.endTime,
      place: f.place.trim(), placeId: f.placeId, description: f.description.trim(), links, modules,
    });
  };

  return (
    <Modal title={editing ? "Modifier l'event" : isBig ? "Nouveau big event" : "Nouvel event quotidien"} onClose={onClose} dirty={dirty}>
      <Field group label="Nature de l'event"><ScaleSeg value={f.scale} onChange={switchScale} /></Field>
      <Field label="Ça s'appelle comment ?"><input value={f.title} onChange={set("title")} autoFocus={!editing} placeholder={isBig ? "Ex. Nouvel An à Rome" : "Ex. Apéro du jeudi"} /></Field>
      <Field group label="Ville"><CityPicker value={f.city} onChange={(c) => setF({ ...f, city: c })} /></Field>
      <Field group label="Catégorie"><CatPicker value={f.category} keep={initial?.category} onChange={(c) => setF({ ...f, category: c })} /></Field>

      {!f.usePoll && (isBig ? (
        <>
          <div className="row2">
            <Field group label="Date de début"><Clearable value={f.date} onClear={clear("date")}><input type="date" value={f.date} onChange={setStart} aria-label="Date de début" /></Clearable></Field>
            <Field group label="Date de fin"><Clearable value={f.endDate} onClear={clear("endDate")}><input type="date" value={f.endDate} min={f.date} onChange={set("endDate")} aria-label="Date de fin" /></Clearable></Field>
          </div>
          {dateError && <p className="field-err" role="alert"><AlertTriangle size={14} /> {dateError}</p>}
        </>
      ) : (
        <>
          <Field group label="Date"><Clearable value={f.date} onClear={clear("date")}><input type="date" value={f.date} onChange={set("date")} aria-label="Date" /></Clearable></Field>
          <div className="row2">
            <Field group label="Heure de début"><Clearable value={f.time} onClear={clear("time")}><input type="time" step="900" value={f.time} onChange={set("time")} aria-label="Heure de début" /></Clearable></Field>
            <Field group label="Heure de fin"><Clearable value={f.endTime} onClear={clear("endTime")}><input type="time" step="900" value={f.endTime} onChange={set("endTime")} aria-label="Heure de fin" /></Clearable></Field>
          </div>
          {overnight && <p className="field-note"><CalendarClock size={14} /> Cet event se termine le lendemain.</p>}
        </>
      ))}

      <label className="toggle-row">
        <input type="checkbox" checked={f.usePoll} onChange={(e) => setF({
          ...f, usePoll: e.target.checked,
          // En modif, sortir du sondage le masque. Les créneaux et les votes
          // restent en base : recocher la section les fait revenir.
          modules: editing && !e.target.checked ? { ...f.modules, datePoll: false } : f.modules,
        })} />
        <span><b>Pas encore de date ?</b> Lancer un sondage de dates à la place<em>Parfait pour un plan lointain — vous voterez le créneau ensuite.</em></span>
      </label>

      {/* group : dans un <label>, un clic sur une suggestion serait renvoyé
          au champ et rouvrirait la liste. */}
      <Field group label="Où ?">
        {/* Retaper le nom détache le lieu du carnet : ce n'est plus lui. */}
        <PlaceInput value={f.place} onChange={(v) => setF({ ...f, place: v, placeId: "" })} places={places}
          saved={savedPlaces} onPick={(p) => setF({ ...f, place: p.name, placeId: p.id })}
          placeholder="Adresse, bar, chez quelqu'un…" />
        {f.placeId && <p className="field-note"><House size={14} /> Lieu du carnet : l&apos;adresse et le code s&apos;afficheront sur l&apos;event.</p>}
      </Field>
      <Field label="Détails (optionnel)"><textarea value={f.description} onChange={set("description")} rows={3} placeholder="Programme, ce qu'il faut ramener…" /></Field>

      <button type="button" className={"more-toggle" + (more ? " open" : "")} aria-expanded={more} onClick={() => setMore((m) => !m)}>
        <ChevronDown size={17} />
        <span><b>Plus d'options</b><em>{extras.length ? extras.join(" · ") : "Sections, liens Maps, Tricount, Airbnb…"}</em></span>
      </button>

      {more && (<>

      {/* Sections et liens prennent la même carte : trois habillages
          différents dans un même volet faisaient trois formulaires. */}
      <div className="opt-card">
        <div className="opt-card-head"><ListTodo size={14} /> Sections à activer</div>
        <p className="opt-card-hint">Rien par défaut : coche ce dont tu as besoin, l&apos;aperçu se remplit en dessous.</p>
        <div className="catpick">
          {MODULE_LABELS.map(([k, l]) => {
            const on = k === "datePoll" ? (f.usePoll || f.modules[k]) : f.modules[k];
            const locked = k === "datePoll" && f.usePoll;
            return <button key={k} type="button" disabled={locked} className={"catchip mod" + (on ? " on" : "") + (locked ? " locked" : "")}
              onClick={() => !locked && setF({ ...f, modules: { ...f.modules, [k]: !f.modules[k] } })}>{on ? <Check size={13} /> : <Plus size={13} />} {l}</button>;
          })}
        </div>
        <ModulePreview modules={f.modules} usePoll={f.usePoll} />
      </div>

      <div className="opt-card">
        <div className="opt-card-head"><MapIcon size={14} /> Lien Google Maps</div>
        <div className="row2">
          <Field label="Comment l'appeler"><input value={f.mapsLabel} onChange={set("mapsLabel")} placeholder="Ex. Point de RDV, Le resto…" /></Field>
          <Field label="Lien Maps"><input value={f.mapsUrl} onChange={set("mapsUrl")} placeholder="maps.app.goo.gl/…" /></Field>
        </div>
      </div>

      <div className="opt-card">
        <div className="opt-card-head"><Link2 size={14} /> Liens du plan</div>
        <Field label="Lien Tricount"><input value={f.tricount} onChange={set("tricount")} placeholder="tricount.com/…" /></Field>
        <Field label="Lien conv Messenger"><input value={f.messenger} onChange={set("messenger")} placeholder="m.me/… ou lien du groupe" /></Field>
        <Field label="Lien Airbnb"><input value={f.airbnb} onChange={set("airbnb")} placeholder="airbnb.fr/rooms/…" /></Field>
        <div className="row2">
          <Field label="Autre lien — nom"><input value={f.otherLabel} onChange={set("otherLabel")} placeholder="Ex. Playlist, billetterie…" /></Field>
          <Field label="Autre lien — URL"><input value={f.otherUrl} onChange={set("otherUrl")} placeholder="https://…" /></Field>
        </div>
      </div>

      </>)}

      <div className="form-foot">
      <button className="btn-primary big" disabled={!f.title.trim() || (needCity && !f.city) || (!f.usePoll && !f.date) || invalid}
        onClick={save}>{needCity && !f.city ? "Choisis une ville"
          : (!f.usePoll && !f.date) ? "Choisis une date (ou un sondage)"
          : dateError ? "Corrige les dates"
          : editing ? "Enregistrer" : "Créer l'event"}</button>
      </div>
    </Modal>
  );
}


// ---------- shared UI ----------
/**
 * `dirty` : un formulaire entamé ne se jette pas sur un toucher à côté. La
 * croix, elle, reste un geste voulu et ferme sans demander.
 */
function Modal({ title, children, onClose, dirty = false }) {
  const dismiss = () => {
    if (!dirty || window.confirm("Abandonner ce que tu as saisi ?")) onClose();
  };
  const dismissRef = useRef(dismiss);
  useEffect(() => { dismissRef.current = dismiss; });
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") dismissRef.current(); };
    window.addEventListener("keydown", onKey);
    // La page derrière ne défile plus sous le doigt pendant qu'on remplit.
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, []);
  return (
    <div className="overlay" onClick={dismiss}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head"><h2>{title}</h2><button className="x" aria-label="Fermer" onClick={onClose}><X size={20} /></button></div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}


// ---------- styles ----------
const CSS = `
.root{--bg:#F4F2ED;--card:#FFFFFF;--ink:#211D2B;--muted:#726C7E;--line:#E6E2D8;--accent:#B4451F;--accent-soft:#FBEBE4;
  font-family:'Inter',system-ui,sans-serif;color:var(--ink);background:var(--bg);min-height:100vh;min-height:100dvh;max-width:560px;margin:0 auto;position:relative;overflow-x:clip;-webkit-font-smoothing:antialiased;}
*{box-sizing:border-box;}
h1,h2,h3{font-family:'Bricolage Grotesque',sans-serif;margin:0;letter-spacing:-.02em;}
button{font-family:inherit;cursor:pointer;border:none;background:none;}
a{text-decoration:none;color:inherit;}
.wrap{padding:14px 18px 24px;}
.qa-err{position:fixed;top:calc(10px + env(safe-area-inset-top));left:14px;right:14px;z-index:70;}
.center{display:flex;justify-content:center;align-items:center;min-height:100vh;min-height:100dvh;}
.spinner{width:34px;height:34px;border:3px solid var(--accent-soft);border-top-color:var(--accent);border-radius:50%;animation:spin .8s linear infinite;}
@keyframes spin{to{transform:rotate(360deg);}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;}}

.onb{padding:52px 26px;display:flex;flex-direction:column;min-height:100vh;min-height:100dvh;justify-content:center;}
.onb-badge{width:64px;height:64px;border-radius:20px;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;margin-bottom:20px;box-shadow:0 8px 24px -6px var(--accent);}
.onb-kicker{font-family:'Bricolage Grotesque';font-weight:800;letter-spacing:.14em;color:var(--accent);font-size:13px;margin-bottom:4px;}
.onb-title{font-size:40px;font-weight:800;line-height:1;}
.onb-sub{color:var(--muted);font-size:16px;margin:12px 0 32px;line-height:1.5;max-width:36ch;}
.onb-label{font-weight:600;font-size:14px;margin-bottom:8px;}
.onb-input{width:100%;padding:15px 16px;border:2px solid var(--line);border-radius:14px;font-size:17px;background:var(--card);outline:none;transition:border-color .15s;}
.onb-input:focus{border-color:var(--accent);}
.onb-note{color:var(--muted);font-size:12.5px;margin-top:14px;}

.hd{position:sticky;top:0;z-index:30;display:flex;justify-content:space-between;align-items:center;
  padding:calc(14px + env(safe-area-inset-top)) 18px 12px;gap:12px;
  background:var(--bg);border-bottom:1px solid transparent;}
/* Un filet apparaît dès que du contenu passe dessous. */
.hd.stuck{border-bottom-color:var(--line);box-shadow:0 6px 18px -14px rgba(20,17,28,.5);}
.hd-kicker{display:inline-flex;align-items:center;gap:6px;color:var(--accent);font-weight:700;font-size:15px;letter-spacing:-.01em;background:var(--accent-soft);padding:7px 14px;border-radius:20px;cursor:pointer;font-family:inherit;border:none;}
.hd-title-wrap{margin:0;min-width:0;}
.hd-kicker:active{transform:scale(.97);}
.hd-badge{font-size:13px;line-height:1;}
.hd-caret{transition:transform .15s;opacity:.7;}
.hd-caret.open{transform:rotate(180deg);}
.hd-menu.left{left:0;right:auto;}
.hd-groups{display:flex;flex-direction:column;gap:4px;margin-top:6px;}
.hd-group{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:6px 10px;border:0;border-radius:12px;background:none;
  font-family:inherit;font-weight:600;font-size:14.5px;color:var(--ink);text-align:left;}
.hd-group:hover{background:var(--bg);}
.hd-group.on{background:var(--accent-soft);color:var(--accent);}
.hd-group.on svg{margin-left:auto;}
.hd-group-badge{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:10px;
  background:var(--bg);font-size:14px;font-weight:700;flex-shrink:0;}
.hd-title{font-size:26px;font-weight:800;margin-top:9px;line-height:1.08;max-width:16ch;}
.hd-menu-wrap{position:relative;flex-shrink:0;}
.hd-backdrop{position:fixed;inset:0;z-index:40;}
.hd-menu{position:absolute;top:calc(100% + 8px);right:0;z-index:41;width:min(290px,calc(100vw - 36px));
  background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px;
  box-shadow:0 18px 40px -12px rgba(20,17,28,.28);animation:up .16s cubic-bezier(.2,.8,.2,1);}
.hd-menu-sec{font-weight:700;font-size:13.5px;margin-bottom:3px;}
.hd-menu-link{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:14px;
  padding:12px;border-radius:12px;background:var(--accent);color:#fff;font-weight:700;font-size:14px;}
.hd-menu-link:hover{filter:brightness(1.08);}
.hd-menu-link + .hd-menu-link{margin-top:8px;}

.load-err{display:flex;align-items:center;gap:9px;margin:0 18px 10px;padding:11px 13px;border-radius:12px;
  background:#FDECEC;color:#B91C1C;font-size:13px;font-weight:600;line-height:1.4;}
.load-err span{flex:1;min-width:0;}
.load-err button{flex-shrink:0;padding:6px 11px;border-radius:9px;background:#B91C1C;color:#fff;
  font-family:inherit;font-weight:600;font-size:12.5px;}
.pill{background:var(--accent);color:#fff;font-size:11px;font-weight:700;padding:1px 7px;border-radius:10px;}

.seg{display:flex;background:#E9E5DC;border-radius:13px;padding:4px;gap:4px;margin-bottom:12px;}
.seg button{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:9px;border-radius:9px;font-weight:600;font-size:13.5px;color:var(--muted);transition:.15s;}
.seg button.on{background:var(--card);color:var(--accent);box-shadow:0 1px 3px rgba(0,0,0,.08);}
.seg.inline{margin-bottom:0;}

.cities{display:flex;gap:7px;overflow-x:auto;padding:0 18px 14px;margin:0 -18px;-webkit-overflow-scrolling:touch;scrollbar-width:none;}
.cities::-webkit-scrollbar{display:none;}
.citychip{position:relative;flex-shrink:0;padding:10px 14px;border-radius:20px;font-weight:600;font-size:13px;color:var(--ink);background:var(--card);border:1.5px solid var(--line);transition:.12s;white-space:nowrap;}
.citychip.on{background:var(--ink);color:#fff;border-color:var(--ink);}
.dot{position:absolute;top:-3px;right:-3px;width:11px;height:11px;background:#EF4444;border-radius:50%;border:2.5px solid var(--bg);}

.card{display:flex;width:100%;text-align:left;background:var(--card);border-radius:16px;margin-bottom:9px;overflow:hidden;border:1px solid var(--line);transition:transform .12s,box-shadow .12s;}
.card:hover{transform:translateY(-2px);box-shadow:0 10px 26px -14px rgba(33,29,43,.4);}
.card:active{transform:translateY(0);}
/* Pas d'opacité : elle faisait passer tout le texte sous le seuil de lecture. */
.card.past{filter:grayscale(.7);box-shadow:none;}
/* stretch : la colonne de droite occupe toute la hauteur de la carte,
   condition pour que le compteur puisse être poussé tout en bas. */
/* flex-shrink:0 : la colonne garde sa largeur, c'est le titre qui passe
   à la ligne — l'inverse tasserait « Toi : peut-être » en accordéon. */
/* space-between répartit les trois repères à intervalles égaux sur toute
   la hauteur : le compte à rebours en haut, le compteur en bas, ta
   réponse au milieu. Le gap ne sert plus que de distance minimale. */
/* wrap : sur un écran étroit, ta réponse passe au-dessus plutôt que de
   voler la largeur du titre. */
.tag{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;padding:4px 10px;border-radius:20px;white-space:nowrap;}
.tag.sm{font-size:11.5px;padding:3px 9px;}
.tag.ghost{background:var(--bg);color:var(--muted);}
.tag.light{background:rgba(0,0,0,.18);color:#fff;}
.cd{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:700;color:var(--accent);background:var(--accent-soft);padding:3px 9px;border-radius:8px;font-family:'Bricolage Grotesque';}
.cd.hot{color:#fff;background:#BE185D;}
.cd.live{color:#fff;background:#0F766E;}
.cd.poll{color:#B45309;background:#FEF3C7;}
/* Une ligne chacune, toujours : la date et la ville se retrouvaient côte
   à côte ou l'une sous l'autre selon la longueur de la date, si bien que
   deux cartes voisines ne se lisaient pas au même endroit. */
.mk{flex-shrink:0;width:19px;display:inline-flex;align-items:center;justify-content:center;font-style:normal;font-size:12px;line-height:1;}
.section-label{font-size:12px;font-weight:600;color:var(--muted);margin:20px 4px 12px;}


/* La fiche vit désormais sous le header : elle ne doit plus réclamer
   toute la hauteur de l'écran, sinon la page dépasse d'autant. */
.detail{min-height:auto;}
/* Une teinte de la catégorie, plus franche en haut, qui se fond dans la page :
   on reconnaît le plan d'un coup d'œil sans l'aplat d'autrefois. */
.note{margin:18px 0;padding:14px 16px 12px;background:var(--card);border:1px solid var(--line);border-radius:18px;box-shadow:0 2px 10px rgba(33,29,43,.04);}
/* Même titre que les autres sections de la fiche (.block-head). */
.note-head{display:flex;align-items:center;gap:9px;margin-bottom:10px;font-family:'Bricolage Grotesque';font-weight:700;font-size:16px;color:var(--muted);}
.note-head b{color:var(--ink);font-weight:700;}
.note-av{display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;background:var(--c);color:#fff;font-family:'Bricolage Grotesque';font-weight:700;font-size:11px;}
.note-body{position:relative;font-size:15px;line-height:1.55;color:var(--ink);overflow:hidden;}
.note-body.folded{max-height:150px;}
.note-body.folded::after{content:"";position:absolute;left:0;right:0;bottom:0;height:46px;background:linear-gradient(transparent, var(--card));}
.note-block+.note-block{margin-top:11px;}
.note-body p+p,.note-body p+ul,.note-body ul+p{margin-top:4px;}
.note-body ul{margin:4px 0 0;padding:0;list-style:none;}
.note-body li{position:relative;padding-left:18px;margin-top:3px;}
.note-body li::before{content:"";position:absolute;left:5px;top:.62em;width:6px;height:6px;border-radius:50%;background:var(--c);}
.note-body a{color:var(--c);font-weight:600;text-decoration:underline;text-underline-offset:2px;word-break:break-all;}
.note-more{display:flex;align-items:center;gap:4px;margin-top:8px;padding:0;border:0;background:none;color:var(--c);font-weight:700;font-size:13.5px;}
.dh{padding:10px 18px 18px;border-radius:0 0 24px 24px;
  background:linear-gradient(180deg, color-mix(in srgb, var(--c) 26%, var(--bg)) 0%, color-mix(in srgb, var(--c) 9%, var(--bg)) 100%);}
.dh-top{display:flex;align-items:center;justify-content:space-between;}
.dh-acts{display:flex;gap:6px;}
.dh-ic{display:flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--ink);}
.dh-ic.on{background:var(--ink);color:#fff;border-color:var(--ink);}
.dh-cal{display:flex;justify-content:flex-end;gap:8px;margin-top:8px;}
.dh-main{display:flex;align-items:center;gap:12px;margin-top:14px;}
.dh-emoji{flex-shrink:0;display:flex;align-items:center;justify-content:center;width:48px;height:48px;border-radius:15px;font-size:25px;
  background:var(--c);box-shadow:0 6px 16px color-mix(in srgb, var(--c) 35%, transparent);}
.dh-title{font-family:'Bricolage Grotesque';font-size:23px;font-weight:800;line-height:1.1;letter-spacing:-.4px;}
.dh-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-top:10px;font-size:13px;color:var(--muted);}
.dh-meta span{display:inline-flex;align-items:center;gap:4px;}
.dh-cd{padding:3px 9px;border-radius:9px;font-family:'Bricolage Grotesque';font-weight:700;font-size:13.5px;background:var(--c);color:#fff;}
.dh-ic{border-color:color-mix(in srgb, var(--c) 25%, var(--line));}
.ghost-btn{display:inline-flex;align-items:center;gap:4px;font-weight:600;font-size:14px;padding:7px 12px 7px 8px;border-radius:10px;color:var(--muted);}
/* sm : dans le bandeau, ces boutons sont des raccourcis, pas le sujet. */
.ghost-btn.sm{gap:5px;font-size:12.5px;padding:9px 12px;border-radius:10px;min-height:36px;}
.ghost-btn.light{background:rgba(255,255,255,.18);color:#fff;}
.ghost-btn.danger{color:#DC2626;}
.info-row{display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--line);color:var(--accent);}
.info-row div{color:var(--ink);font-size:15px;}
.info-row .soft{color:var(--muted);font-weight:400;}

/* Dans le bandeau coloré : aligné à droite, sous le bouton Partager. */
.cal-btn.light{border-color:rgba(255,255,255,.4);background:rgba(255,255,255,.14);color:#fff;flex:0 0 auto;}
.cal-btn.light:hover{background:rgba(255,255,255,.26);border-color:rgba(255,255,255,.7);color:#fff;}
.cal-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:8px 12px;border-radius:11px;border:1.5px solid var(--line);background:var(--card);font-weight:600;font-size:12.5px;color:var(--ink);transition:.12s;}
.cal-btn:hover{border-color:var(--accent);color:var(--accent);}

.links-box{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:14px;margin:18px 0;}
.links-title{font-family:'Bricolage Grotesque';font-weight:700;font-size:15px;margin-bottom:11px;}
.link-btn{display:flex;align-items:center;gap:11px;padding:12px;border-radius:13px;border:1.5px solid var(--line);margin-bottom:9px;transition:.12s;}
.link-btn:last-child{margin-bottom:0;}
.link-btn:hover{border-color:var(--lc);background:#fafafa;}
.link-ic{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;color:#fff;background:var(--lc);flex-shrink:0;}
.link-lbl{flex:1;font-weight:600;font-size:14.5px;}
.link-out{color:var(--muted);}

.rsvp-box{background:var(--card);border:2px solid var(--accent);border-radius:18px;padding:18px;margin:18px 0;box-shadow:0 8px 24px -14px var(--accent);}
.rsvp-q{font-weight:800;font-family:'Bricolage Grotesque';font-size:21px;letter-spacing:-.02em;margin-bottom:14px;color:var(--ink);}
.rsvp-btns{display:flex;gap:8px;}
.nudge{margin:-6px 0 18px;}
.nudge-btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:44px;padding:11px 14px;border-radius:13px;border:1.5px solid var(--accent);background:var(--accent-soft);color:var(--accent);font-weight:700;font-size:14px;}
.nudge-btn:disabled{border-color:var(--line);background:var(--card);color:var(--muted);cursor:default;}
.nudge-hint{color:var(--muted);font-size:12.5px;line-height:1.45;margin:8px 2px 0;}
.nudge-form{background:var(--card);border:1.5px solid var(--line);border-radius:16px;padding:12px 14px 14px;}
.nudge-form .nudge-hint{margin:0 0 10px;}
.nudge-form textarea{width:100%;padding:11px 13px;border:2px solid var(--line);border-radius:12px;font-size:16px;font-family:inherit;resize:none;outline:none;background:var(--card);}
.nudge-form textarea:focus{border-color:var(--accent);}
.nudge-form .field-err{margin:10px 0 0;}
.nudge-acts{display:flex;justify-content:flex-end;gap:8px;margin-top:10px;}
.rsvp-undo{color:var(--muted);font-size:12.5px;margin:11px 0 0;}
.rsvp{flex:1;display:flex;flex-direction:column;align-items:center;gap:5px;padding:12px 4px;border:2px solid var(--line);border-radius:13px;font-weight:600;font-size:12.5px;transition:.15s;background:var(--card);}
.people{margin:16px 0;}
.people-label{font-weight:700;font-size:13.5px;font-family:'Bricolage Grotesque';margin-bottom:9px;}
.avatars{display:flex;flex-wrap:wrap;gap:7px;}
.person{display:inline-flex;align-items:center;gap:7px;max-width:100%;padding:4px 12px 4px 4px;border-radius:22px;background:var(--card);border:2px solid;}
.person-ini{flex-shrink:0;width:27px;height:27px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;font-family:'Bricolage Grotesque';color:#fff;}
/* anywhere : un blaze d'un seul tenant se coupe plutôt que de déborder. */
.person-name{font-weight:600;font-size:13.5px;color:var(--ink);overflow-wrap:anywhere;}

.block{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:15px;margin:14px 0;}
.block-head{display:flex;align-items:center;gap:8px;font-family:'Bricolage Grotesque';font-weight:700;font-size:16px;color:var(--ink);margin-bottom:12px;}
.block-head .cnt{background:var(--accent-soft);color:var(--accent);font-size:12px;padding:1px 8px;border-radius:10px;font-family:'Inter';}
.block-hint{color:var(--muted);font-size:13.5px;line-height:1.45;margin-bottom:12px;}

.tp-summary{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;}
.tp-summary span{background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:5px 10px;font-size:12.5px;font-weight:600;}
.tprow{display:flex;align-items:flex-start;gap:11px;padding:9px 0;border-bottom:1px solid var(--line);}
.tp-ic{width:32px;height:32px;border-radius:9px;color:#fff;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.tp-info{font-size:14px;padding-top:4px;}
.tp-note{color:var(--muted);font-size:12.5px;margin-top:2px;}
.tp-edit{margin-top:12px;}
.tp-seats,.tp-noteinput{width:100%;padding:11px 13px;border:2px solid var(--line);border-radius:12px;font-size:16px;background:var(--bg);outline:none;font-family:inherit;margin-top:10px;}
.tp-seats:focus,.tp-noteinput:focus{border-color:var(--accent);}
.tp-actions{display:flex;align-items:center;gap:10px;margin-top:12px;}
.tp-cta{display:flex;align-items:center;gap:10px;margin-top:12px;}
.btn-soft{background:var(--accent-soft);color:var(--accent);font-weight:600;font-size:14px;padding:10px 16px;border-radius:12px;}

.poll-win{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:10px 12px;margin-bottom:10px;border-radius:12px;background:var(--accent-soft);}
.poll-win-txt{flex:1;min-width:0;font-size:14px;line-height:1.35;}
.poll-win-tie{display:flex;flex-wrap:wrap;gap:6px;width:100%;}
.poll-win-btn{display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border-radius:10px;background:var(--accent);color:#fff;font-weight:700;font-size:13px;}
.block.poll-focus{animation:pollfocus 2.4s ease-out;}
@keyframes pollfocus{0%,40%{box-shadow:0 0 0 3px var(--accent);}100%{box-shadow:0 0 0 3px transparent;}}
.pollrow{display:flex;align-items:flex-start;gap:10px;padding:8px 0;border-bottom:1px solid var(--line);}
.pollvote{display:flex;align-items:center;gap:5px;flex-shrink:0;padding:10px 12px;border:2px solid var(--line);border-radius:11px;font-weight:700;font-size:13px;color:var(--muted);transition:.12s;}
.pollvote.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);}
.pollinfo{flex:1;min-width:0;font-size:14px;text-transform:capitalize;padding-top:3px;}
.pollnames{color:var(--muted);font-size:12px;text-transform:none;margin-top:2px;}
.polllock{flex-shrink:0;width:40px;height:40px;margin-left:4px;border-radius:10px;background:var(--bg);color:var(--muted);display:flex;align-items:center;justify-content:center;border:1px solid var(--line);}
.polladd{display:flex;align-items:flex-end;gap:8px;margin-top:12px;}
.polladd-f{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px;}
.polladd-f span{font-size:12px;font-weight:600;color:var(--muted);}
/* Même neutralisation que dans le formulaire : le contrôle natif iOS
   impose sinon une largeur qui fait déborder la rangée. */
.polladd-f input{flex:none;width:100%;min-width:0;-webkit-appearance:none;appearance:none;}
.polladd-f input::-webkit-date-and-time-value{min-width:0;width:100%;text-align:left;margin:0;}
.tp-at{display:block;font-size:12.5px;color:var(--muted);margin-top:2px;}
/* Le shotgun : décompte, inscrits, file d'attente, bouton pour réserver. */
.st-info{flex:1;min-width:0;}
.st-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:6px;}
.st-dots{display:flex;flex-wrap:wrap;gap:4px;}
.st-dots i{width:14px;height:6px;border-radius:3px;background:var(--line);}
.st-dots i.on{background:#0F766E;}
.st-count{font-weight:700;font-size:13px;font-variant-numeric:tabular-nums;}
.st-count.full{color:#DC2626;}
.st-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;}
.st-tag{display:inline-flex;align-items:center;gap:3px;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:1px 7px;font-size:12.5px;color:var(--ink);}
.st-tag.mine{border-color:#0F766E66;background:#F0FDFA;font-weight:600;gap:4px;padding-right:4px;}
.st-tag.mine.wait{border-color:#FDBA74;background:#FFF7ED;}
.st-plus{font-size:11px;font-weight:700;padding:0 5px;border-radius:6px;border:1px dashed var(--muted);color:var(--muted);line-height:16px;}
.st-plus.on{border-style:solid;border-color:var(--ink);background:var(--ink);color:#fff;}
.st-x{display:inline-flex;color:var(--muted);padding:1px;border-radius:5px;}
.st-x:hover{background:#FEE2E2;color:#DC2626;}
.st-queue{margin-top:8px;border:1px solid #FED7AA;background:#FFF7ED;border-radius:12px;padding:8px 10px;font-size:13px;}
.st-queue-head{display:flex;align-items:center;gap:5px;font-weight:700;color:#92400E;margin-bottom:4px;}
.st-queue-row{display:flex;align-items:center;gap:6px;padding:2px 0;}
.st-queue-row > b{width:18px;height:18px;border-radius:50%;background:#FDBA74;color:#fff;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;}
.st-queue-hint{color:#92400E;opacity:.8;font-size:12px;margin-top:4px;line-height:1.35;}
.st-act{display:inline-flex;align-items:center;gap:6px;margin-top:10px;font-size:13px;font-weight:700;padding:6px 11px;border-radius:10px;border:1.5px solid #0F766E;color:#0F766E;background:var(--card);}
.st-act.wait{color:#B45309;border-color:#FDBA74;background:#FFF7ED;}
.st-act:disabled,.st-plus:disabled,.st-x:disabled{opacity:.5;cursor:default;}
.st-soft{color:var(--muted);font-size:12.5px;margin:8px 0 0;}
.st-err{color:#DC2626;font-size:12.5px;font-weight:600;margin:6px 0 0;}
.tp-time{display:flex;flex-direction:column;gap:6px;margin-top:8px;font-size:13.5px;font-weight:600;}
.tp-time em{font-style:normal;font-weight:400;color:var(--muted);}
.tp-when{display:grid;grid-template-columns:1.4fr 1fr;gap:8px;}
.tp-time input{min-width:0;width:100%;-webkit-appearance:none;appearance:none;padding:11px 13px;border:2px solid var(--line);border-radius:12px;font-size:16px;font-family:inherit;background:var(--card);color:var(--ink);}
/* Autocomplétion des lieux : la liste se superpose au reste du formulaire,
   d'où le position:relative sur le conteneur et le z-index sur la liste. */
.ac{position:relative;}
.ac-list{position:absolute;top:calc(100% + 4px);left:0;right:0;z-index:20;background:var(--card);border:1.5px solid var(--line);border-radius:12px;box-shadow:0 10px 26px rgba(0,0,0,.13);overflow:hidden;}
.ac-item{display:flex;align-items:center;gap:8px;width:100%;padding:11px 13px;font-size:13.5px;font-weight:600;color:var(--ink);text-align:left;background:none;border:0;border-bottom:1px solid var(--line);}
.ac-item:last-child{border-bottom:0;}
.ac-item.saved svg{color:var(--accent);}
.ac-item em{margin-left:auto;font-style:normal;font-weight:500;font-size:12px;color:var(--muted);}
.home-info{display:flex;flex-direction:column;gap:8px;padding:12px 0 12px 30px;border-bottom:1px solid var(--line);font-size:14px;}
.home-info a,.home-info span{display:flex;align-items:center;gap:8px;color:var(--ink);}
.home-info a{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px;}
.home-info svg{flex-shrink:0;color:var(--muted);}
.home-wifi>span{min-width:0;word-break:break-all;}
.copy-btn{flex-shrink:0;margin-left:auto;display:flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:10px;border:1.5px solid var(--line);background:var(--card);color:var(--ink);}
.copy-btn.done{border-color:#0F766E;color:#0F766E;}
.home-info .copy-btn svg{color:inherit;}
.poll-home{color:var(--accent);vertical-align:-2px;margin-right:5px;}
.news{list-style:none;margin:0 0 18px;padding:0;display:flex;flex-direction:column;gap:12px;}
.news li{display:flex;gap:11px;align-items:flex-start;font-size:14.5px;line-height:1.45;}
.news-ic{flex-shrink:0;width:34px;height:34px;border-radius:10px;background:var(--card);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;font-size:17px;}
.bday{position:relative;overflow:hidden;display:flex;align-items:center;gap:14px;margin-bottom:14px;padding:18px 18px;border-radius:20px;
  background:linear-gradient(135deg,#8F3416 0%,var(--accent) 55%,#D9673A 100%);color:#fff;box-shadow:0 8px 24px -10px rgba(180,69,31,.55);}
.bday::after{content:"";position:absolute;right:-30px;top:-40px;width:140px;height:140px;border-radius:50%;background:rgba(255,255,255,.12);pointer-events:none;}
.bday-cake{flex-shrink:0;display:flex;align-items:center;justify-content:center;width:56px;height:56px;border-radius:16px;background:rgba(255,255,255,.18);font-size:32px;line-height:1;}
.bday-text{position:relative;z-index:1;min-width:0;}
.bday h2{font-size:19px;font-weight:600;line-height:1.2;}
.bday h2 b{font-weight:800;}
.bday p{margin:4px 0 0;font-size:13.5px;line-height:1.35;opacity:.9;}
.bday-confetti{position:absolute;inset:0;pointer-events:none;z-index:2;}
.bday-confetti i{position:absolute;top:-12px;width:7px;height:11px;border-radius:2px;opacity:0;animation:bdayfall 2s cubic-bezier(.3,.6,.5,1) both;}
@keyframes bdayfall{0%{opacity:1;transform:translateY(0) rotate(var(--r));}85%{opacity:1;}100%{opacity:0;transform:translateY(130px) rotate(calc(var(--r) + 540deg));}}
.ac-item:hover{background:var(--bg);color:var(--accent);}
.placeadd{display:flex;flex-direction:column;gap:8px;margin-top:12px;}
.placeadd-row{display:flex;gap:8px;}
.placeadd input{flex:1;min-width:0;padding:11px 13px;border:2px solid var(--line);border-radius:12px;font-size:16px;font-family:inherit;background:var(--card);color:var(--ink);}
/* La date porte la ligne sans l'écraser : un gras plein sur chaque
   créneau rendait la liste illisible dès trois propositions. */
.polldate{display:block;font-weight:600;letter-spacing:-.1px;}
/* Le lien Maps est une cible tactile à part : il descend sous le nom du lieu
   et prend une pastille, pour ne pas se confondre avec lui. */
.poll-maps{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;font-weight:600;
  color:#1A73E8;background:#E8F0FE;padding:5px 10px;border-radius:9px;margin-top:9px;
  text-transform:none;}
.poll-maps:hover{background:#D6E4FC;}
.city-free{width:100%;margin-top:8px;padding:12px 14px;border:2px solid var(--accent);border-radius:12px;font-size:16px;font-family:inherit;background:var(--card);color:var(--ink);outline:none;}
.polladd input{flex:1;min-width:0;padding:10px;border:2px solid var(--line);border-radius:11px;font-size:16px;background:var(--bg);outline:none;font-family:inherit;}
.polladd input:focus{border-color:var(--accent);}
.polladd-btn{flex-shrink:0;width:42px;border-radius:11px;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;}
.polladd-btn:disabled{opacity:.4;}

.todorow{display:flex;align-items:center;gap:11px;padding:9px 0;border-bottom:1px solid var(--line);}
.todocheck{color:var(--muted);display:flex;flex-shrink:0;padding:10px;margin:-10px;}
.todorow.done .todocheck{color:#0F766E;}
.todotext{flex:1;min-width:0;}
.todotext span{font-size:14.5px;display:block;}
.todorow.done .todotext span{text-decoration:line-through;color:var(--muted);}
.todotext small{color:var(--muted);font-size:11.5px;}
.tododel{flex-shrink:0;color:var(--muted);width:40px;height:40px;margin-left:4px;display:flex;align-items:center;justify-content:center;border-radius:8px;}

.addrow{display:flex;gap:8px;margin-top:12px;}
.addrow input{flex:1;min-width:0;padding:11px 13px;border:2px solid var(--line);border-radius:12px;font-size:16px;background:var(--bg);outline:none;font-family:inherit;}
.addrow input:focus{border-color:var(--accent);}
.addbtn{flex-shrink:0;width:44px;border-radius:12px;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;}
.addbtn:disabled{opacity:.4;}


.modrow{margin:22px 0 6px;padding:14px;border:1.5px dashed var(--line);border-radius:16px;background:#FBFAF7;}
.modrow-lbl{font-size:12.5px;color:var(--muted);margin-bottom:10px;font-weight:600;}
.catchip.mod{color:var(--muted);border-color:var(--line);display:inline-flex;align-items:center;gap:5px;}
.catchip.mod.on{background:var(--accent);color:#fff;border-color:var(--accent);}
.catchip.mod.locked{opacity:.55;cursor:not-allowed;}

.field.mini>span{font-size:12px;margin-bottom:5px;}
.field.mini input{padding:10px 12px;font-size:16px;}

.detail-by{color:var(--muted);font-size:13px;margin:22px 0 10px;}
.edit-btn{gap:7px;padding:10px 14px;border-radius:11px;border:1px solid var(--line);background:var(--card);color:var(--ink);margin:0 8px 10px 0;}
.del-btn{display:inline-flex;align-items:center;gap:7px;color:#DC2626;font-weight:600;font-size:14px;padding:10px 14px;border-radius:11px;border:1px solid #FCA5A5;background:#FEF2F2;}
.del-confirm{background:#FDECEC;border:1.5px solid #F3C6C6;border-radius:16px;padding:15px;margin-top:14px;}
.del-confirm p{display:flex;align-items:center;gap:7px;margin:0;font-weight:700;font-size:14.5px;color:#B91C1C;}
.del-confirm-sub{display:block!important;margin-top:6px!important;font-weight:400!important;font-size:13px!important;color:#8A3B3B!important;line-height:1.45;}
.del-confirm-acts{display:flex;gap:10px;margin-top:14px;}
.del-confirm-acts .ghost-btn{flex:1;padding:11px;border-radius:12px;background:var(--card);font-weight:600;}
.del-btn.danger{flex:1;margin-top:0;justify-content:center;background:#B91C1C;color:#fff;}

.prop{display:flex;gap:12px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px;margin-bottom:11px;}
.vote{flex-shrink:0;display:flex;flex-direction:column;align-items:center;gap:2px;width:52px;padding:9px 0;border:2px solid var(--line);border-radius:13px;color:var(--muted);font-family:'Bricolage Grotesque';transition:.15s;}
.vote b{font-size:16px;}
.vote.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);}
.prop-body{flex:1;min-width:0;}
.prop-tags{display:flex;flex-wrap:wrap;gap:6px;}
.prop-title{font-size:17px;font-weight:700;margin:8px 0 6px;line-height:1.2;}
.prop-note{color:#443E52;font-size:14px;line-height:1.5;margin-bottom:10px;}
.prop-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;}
.soft{color:var(--muted);font-size:13px;}
.promote{display:inline-flex;align-items:center;gap:5px;color:var(--accent);font-weight:600;font-size:13px;background:var(--accent-soft);padding:6px 11px;border-radius:10px;}


.empty{text-align:center;padding:54px 30px;}
.empty h3{font-size:20px;font-weight:700;margin-bottom:8px;}
.empty p{color:var(--muted);line-height:1.5;max-width:32ch;margin:0 auto;font-size:14.5px;}

.overlay{position:fixed;inset:0;background:rgba(20,17,28,.5);display:flex;align-items:flex-end;justify-content:center;z-index:50;animation:fade .2s;}
.sheet{background:var(--bg);width:100%;max-width:560px;border-radius:24px 24px 0 0;max-height:92vh;max-height:92dvh;overflow-y:auto;overflow-x:hidden;animation:up .25s cubic-bezier(.2,.8,.2,1);}
@keyframes fade{from{opacity:0;}}
@keyframes up{from{transform:translateY(30px);}}
.sheet-head{display:flex;justify-content:space-between;align-items:center;padding:20px 20px 6px;position:sticky;top:0;background:var(--bg);z-index:2;}
.sheet-head h2{font-size:22px;font-weight:800;}
.x{width:44px;height:44px;border-radius:50%;background:var(--card);display:flex;align-items:center;justify-content:center;color:var(--muted);border:1px solid var(--line);}
.sheet-body{padding:12px 20px calc(30px + env(safe-area-inset-bottom));min-width:0;}
.field{display:block;margin-bottom:16px;}
.field>span{display:block;font-weight:600;font-size:13.5px;margin-bottom:7px;}
.field-hint{display:block;color:var(--muted);font-size:12px;font-style:normal;margin-top:6px;}
.field-err{display:flex;align-items:center;gap:6px;margin:-6px 0 16px;padding:9px 12px;
  border-radius:10px;background:#FDECEC;color:#B91C1C;font-size:13px;font-weight:600;line-height:1.4;}
.field-note{display:flex;align-items:center;gap:6px;margin:-6px 0 16px;padding:9px 12px;
  border-radius:10px;background:var(--accent-soft);color:var(--accent);font-size:13px;font-weight:600;line-height:1.4;}
.field input,.field textarea{width:100%;padding:13px 14px;border:2px solid var(--line);border-radius:12px;font-size:16px;background:var(--card);outline:none;font-family:inherit;transition:border-color .15s;}
.field input:focus,.field textarea:focus{border-color:var(--accent);}
.field textarea{resize:vertical;}
.row2{display:flex;gap:12px;}
.row2 .field{flex:1;min-width:0;}

/* Sur iOS, input[type=date|time] refuse de descendre sous une largeur
   imposée par son contrôle natif — min-width:0 sur l'input n'y suffit pas.
   Il faut retirer l'habillage système ET relâcher le pseudo-élément qui
   porte la valeur, qui a son propre plancher. */
.field input[type="date"],.field input[type="time"]{
  -webkit-appearance:none;appearance:none;min-width:0;width:100%;padding-left:11px;padding-right:11px;}
.field input[type="date"]::-webkit-date-and-time-value,
.field input[type="time"]::-webkit-date-and-time-value{
  min-width:0;width:100%;text-align:left;margin:0;}
.field input[type="date"]::-webkit-calendar-picker-indicator,
.field input[type="time"]::-webkit-calendar-picker-indicator{margin:0;padding:0;}
.field input,.field textarea{min-width:0;max-width:100%;}
.clearable{display:flex;flex-direction:column;align-items:flex-start;gap:6px;}
.clearable input{width:100%;}
.clearbtn{display:inline-flex;align-items:center;gap:4px;padding:9px 10px;border-radius:8px;
  background:var(--bg);color:var(--muted);font-family:inherit;font-size:12.5px;font-weight:600;}
.clearbtn:active,.clearbtn:hover{background:#EDEAE3;color:var(--ink);}
.preview{border:2px dashed var(--line);border-radius:16px;padding:14px;margin-bottom:16px;background:var(--bg);}
.preview-lbl{font-family:'Bricolage Grotesque';font-weight:700;font-size:12.5px;letter-spacing:.06em;
  text-transform:uppercase;color:var(--muted);margin-bottom:10px;}
.preview-empty{color:var(--muted);font-size:13px;line-height:1.5;margin:0;}
.preview-block{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:11px 13px;margin-bottom:8px;}
.preview-block:last-child{margin-bottom:0;}
.preview-head{display:flex;align-items:center;gap:7px;font-family:'Bricolage Grotesque';font-weight:700;font-size:14.5px;}
.preview-hint{color:var(--muted);font-size:12.5px;line-height:1.45;margin:4px 0 0;}
.toggle-row{display:flex;align-items:flex-start;gap:11px;padding:14px;background:var(--accent-soft);border-radius:14px;margin-bottom:16px;cursor:pointer;}
.toggle-row input{width:20px;height:20px;margin-top:1px;flex-shrink:0;accent-color:var(--accent);}
.toggle-row span{font-size:14px;line-height:1.4;}
.toggle-row em{display:block;color:var(--muted);font-size:12.5px;font-style:normal;margin-top:3px;}
.catpick{display:flex;flex-wrap:wrap;gap:7px;}
.catchip{padding:8px 13px;border:2px solid;border-radius:20px;font-weight:600;font-size:13px;background:var(--card);transition:.12s;}
.catchip.city{color:var(--ink);border-color:var(--line);}
.catchip.city.on{background:var(--ink);color:#fff;border-color:var(--ink);}
.more-toggle{display:flex;align-items:center;gap:11px;width:100%;text-align:left;padding:13px 14px;margin:2px 0 16px;background:var(--card);border:1.5px solid var(--line);border-radius:14px;color:var(--ink);}
.more-toggle svg{flex-shrink:0;color:var(--muted);transform:rotate(-90deg);transition:transform .2s;}
.more-toggle.open svg{transform:none;}
.more-toggle span{display:flex;flex-direction:column;gap:2px;font-size:14.5px;}
.more-toggle em{font-style:normal;font-size:12.5px;color:var(--muted);}
/* Le bouton reste à portée de pouce, même au milieu des options dépliées. */
.form-foot{position:sticky;bottom:0;z-index:2;margin:0 -20px;padding:10px 20px calc(10px + env(safe-area-inset-bottom));background:linear-gradient(transparent,var(--bg) 14px);}
.form-foot .btn-primary.big{margin-top:0;}
.opt-card{background:var(--card);border:1.5px solid var(--line);border-radius:16px;padding:14px 14px 2px;margin-bottom:14px;}
.opt-card-head{display:flex;align-items:center;gap:7px;font-family:'Bricolage Grotesque';font-weight:700;font-size:15px;color:var(--ink);margin-bottom:12px;}
.opt-card-head svg{color:var(--accent);}
.opt-card-hint{color:var(--muted);font-size:12.5px;line-height:1.45;margin:-6px 0 12px;}
.opt-card .catpick{margin-bottom:14px;}
.opt-card .preview{margin-bottom:12px;}
.opt-card-head span{font-family:'Inter';font-weight:500;font-size:12px;color:var(--muted);margin-left:auto;}
.btn-primary{display:inline-flex;align-items:center;justify-content:center;gap:8px;background:var(--accent);color:#fff;font-weight:700;border-radius:14px;font-family:'Bricolage Grotesque';transition:.15s;}
.btn-primary:disabled{opacity:.4;cursor:not-allowed;}
.btn-primary.big{width:100%;padding:15px;font-size:16px;margin-top:6px;}
.btn-primary.sm{padding:10px 18px;font-size:14px;}
.btn-primary:not(:disabled):active{transform:scale(.98);}
`;
