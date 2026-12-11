import { createClient } from "@/lib/supabase/server";
import { sendPush, type PushTarget } from "@/lib/push-send";

// Envoi de notifications : jamais mis en cache, et exécuté à chaque appel.
export const dynamic = "force-dynamic";

type Row = PushTarget & { event_id: string; title: string; joined: number };
type Birthday = PushTarget & { pseudo: string; age: number };
type PollReminder = PushTarget & {
  event_id: string;
  title: string;
  kind: "date_votes" | "place_votes" | "week";
  poll: "date" | "place";
  voters: number;
  leaders: string[];
};

/**
 * Le récapitulatif du matin : qui s'est ajouté depuis hier sur les plans où
 * tu t'es dit chaud.
 *
 * Remplace une notification par personne qui rejoint — dans un groupe de
 * quinze, un seul event pouvait en produire quatorze.
 *
 * Appelée par la tâche planifiée de Vercel (voir vercel.json). Deux secrets
 * distincts, pour deux questions distinctes : CRON_SECRET atteste que
 * l'appel vient bien de Vercel, DIGEST_SECRET autorise la fonction SQL à
 * lire des données qu'aucune session n'accompagne.
 */
export async function GET(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (expected && request.headers.get("authorization") !== `Bearer ${expected}`) {
    return new Response("Non autorisé", { status: 401 });
  }

  const secret = process.env.DIGEST_SECRET;
  if (!secret) return Response.json({ error: "DIGEST_SECRET manquant" }, { status: 500 });

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("digest_pending", { secret });
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const rows = (data ?? []) as Row[];

  // Une notification par appareil, pas une par event : c'est tout l'objet du
  // récapitulatif. Les events sont listés dans le corps du message.
  const byDevice = new Map<string, Row[]>();
  for (const r of rows) {
    const list = byDevice.get(r.endpoint);
    if (list) list.push(r);
    else byDevice.set(r.endpoint, [r]);
  }

  let sent = 0;
  for (const list of byDevice.values()) {
    const total = list.reduce((n, r) => n + r.joined, 0);
    const first = list[0];
    // Les events peuvent venir de plusieurs groupes : chacun porte le sien.
    const label = (r: Row) => (r.prefix ? `${r.prefix} · ${r.title}` : r.title);
    const body =
      list.length === 1
        ? label(first)
        : list.map((r) => `${label(r)} (+${r.joined})`).join(" · ");

    // Le préfixe est déjà dans le corps : sendPush ne le remet pas.
    const res = await sendPush([{ ...first, prefix: "" }], {
      title: `${total} ${total > 1 ? "personnes se sont ajoutées" : "personne s'est ajoutée"}`,
      body,
      // Un seul event : on ouvre dessus. Plusieurs : on ouvre la liste.
      url: list.length === 1 ? `/event/${first.event_id}` : "/",
      tag: "digest",
    });
    sent += res.sent;
  }

  const birthdays = await sendBirthdays(supabase, secret);
  const polls = await sendPollReminders(supabase, secret);

  return Response.json({ devices: byDevice.size, sent, birthdays, polls });
}

/**
 * Les anniversaires du jour. Ils voyagent avec le récap parce que l'offre
 * Vercel ne permet qu'une tâche planifiée par jour ; un échec ici ne doit
 * pas faire échouer le récap, déjà parti.
 */
async function sendBirthdays(supabase: Awaited<ReturnType<typeof createClient>>, secret: string) {
  const { data, error } = await supabase.rpc("birthdays_pending", { secret });
  if (error) return { error: error.message };

  let sent = 0;
  for (const b of (data ?? []) as Birthday[]) {
    const res = await sendPush([b], {
      title: `🎂 ${b.pseudo} a ${b.age} ans aujourd'hui`,
      body: "Pense à lui souhaiter !",
      url: "/",
      // Une par personne fêtée : deux annivs le même jour, deux notifications.
      tag: `birthday:${b.pseudo}`,
    });
    sent += res.sent;
  }
  return { sent };
}

/** « 2027-03-13 » → « sam. 13 mars » ; « 2027-03-13/2027-03-15 » → « sam. 13 – lun. 15 mars ». */
function dayLabel(iso: string) {
  return new Date(iso + "T12:00:00Z").toLocaleDateString("fr-FR", {
    weekday: "short", day: "numeric", month: "long", timeZone: "Europe/Paris",
  });
}
function optionLabel(poll: PollReminder["poll"], raw: string) {
  if (poll === "place") return raw;
  const [start, end] = raw.split("/");
  return end ? `${dayLabel(start)} – ${dayLabel(end)}` : dayLabel(start);
}

/** Le texte de la relance, sur le ton du groupe. */
function pollReminderText(r: Pick<PollReminder, "kind" | "poll" | "leaders">) {
  const leaders = r.leaders.map((l) => optionLabel(r.poll, l));
  const verdict =
    leaders.length === 1
      ? `${leaders[0]} l'emporte, à toi de valider !`
      : leaders.length > 1
        ? `${leaders.join(" et ")} à égalité, à toi de trancher !`
        : "à toi de faire voter la bande !";
  return r.kind === "week"
    ? `Ton sondage prend la poussière depuis une semaine 🕸️ ${verdict}`
    : `Les votes sont tombés 🗳️ ${verdict}`;
}

/**
 * Les relances de sondage, pour le créateur de l'event. La base choisit qui
 * relancer et note l'envoi dans la même transaction (poll_reminders_pending) :
 * jamais deux fois la même relance, jamais deux le même jour pour un event.
 * Toucher la notification ouvre la fiche sur le sondage.
 */
async function sendPollReminders(supabase: Awaited<ReturnType<typeof createClient>>, secret: string) {
  const { data, error } = await supabase.rpc("poll_reminders_pending", { secret });
  if (error) return { error: error.message };

  let sent = 0;
  for (const r of (data ?? []) as PollReminder[]) {
    const res = await sendPush([r], {
      title: r.title,
      body: pollReminderText(r),
      url: `/event/${r.event_id}?poll=${r.poll}`,
      tag: `poll:${r.event_id}`,
    });
    sent += res.sent;
  }
  return { sent };
}
