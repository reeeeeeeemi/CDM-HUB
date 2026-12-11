"use client";

import { useState } from "react";
import Link from "next/link";
import { Bell, Users, UserPen, Link2, LogOut } from "lucide-react";

import { usePush, PREFS } from "@/lib/use-push";
import type { City } from "@/lib/group";

type Member = { id: string; pseudo: string; city: string };
type Prefs = Record<string, boolean>;

type Props = {
  viewer: { id: string; email: string; pseudo: string; city: string };
  group: { name: string; cities: City[] };
  isAdmin: boolean;
  muted: boolean;
  onSetMuted: (muted: boolean) => Promise<{ error?: string }>;
  members: Member[];
  cities: string[];
  prefs: Prefs;
  birthday: string;
  onSetCities: (cities: string[]) => Promise<{ error?: string }>;
  onSetPrefs: (prefs: Prefs) => Promise<{ error?: string }>;
  onSetPseudo: (pseudo: string) => Promise<{ error?: string }>;
  onSetBirthday: (date: string) => Promise<{ error?: string }>;
  onInvite: () => Promise<{ url?: string; error?: string }>;
  onSetCity: (city: string) => Promise<{ error?: string } | void>;
  onSignOut: () => Promise<void>;
};

export default function Settings({
  viewer, group, isAdmin, muted, onSetMuted, members, cities, prefs, birthday,
  onSetCities, onSetPrefs, onSetPseudo, onSetBirthday, onInvite, onSetCity, onSignOut,
}: Props) {
  const push = usePush();

  // Optimiste partout : la case bascule tout de suite, l'écriture suit. Une
  // page de réglages qui attend le réseau à chaque clic est insupportable.
  const [picked, setPicked] = useState<string[]>(cities);
  const [flags, setFlags] = useState<Prefs>(prefs);
  const [name, setName] = useState(viewer.pseudo);
  const [bday, setBday] = useState(birthday);
  const [saved, setSaved] = useState("");
  const [err, setErr] = useState("");
  const [invite, setInvite] = useState("");
  const [quiet, setQuiet] = useState(muted);
  const [home, setHome] = useState(viewer.city);

  const flash = (msg: string) => {
    setSaved(msg);
    setTimeout(() => setSaved(""), 2000);
  };

  const toggleCity = (c: string) => {
    const next = picked.includes(c) ? picked.filter((x) => x !== c) : [...picked, c];
    setPicked(next);
    onSetCities(next).then((r) => (r?.error ? setErr(r.error) : flash("Villes enregistrées")));
  };

  const flip = (k: string) => {
    const next = { ...flags, [k]: !flags[k] };
    setFlags(next);
    // Un seul interrupteur part : deux onglets ouverts ne s'écrasent pas.
    onSetPrefs({ [k]: next[k] }).then((r) => (r?.error ? setErr(r.error) : flash("Enregistré")));
  };

  const flipQuiet = () => {
    const next = !quiet;
    setQuiet(next);
    onSetMuted(next).then((r) => (r?.error ? setErr(r.error) : flash(next ? `${group.name} coupé` : `${group.name} réactivé`)));
  };

  // Ma ville : celle qui figure toujours parmi les filtres de l'accueil. Ce
  // n'est pas celle des notifications, qui se cochent plus bas.
  const pickHome = (c: string) => {
    const next = home === c ? "" : c;
    setHome(next);
    onSetCity(next).then((r) => (r?.error ? setErr(r.error) : flash(next ? `Ville : ${next}` : "Ville retirée")));
  };

  const saveName = async () => {
    const r = await onSetPseudo(name);
    if (r?.error) setErr(r.error);
    else flash("Blaze enregistré");
  };

  // La date s'enregistre dès qu'on la choisit : un second bouton
  // « Enregistrer » sous le premier faisait deux formulaires pour un compte.
  const pickBirthday = async (date: string) => {
    setBday(date);
    const r = await onSetBirthday(date);
    if (r?.error) setErr(r.error);
    else flash(date ? "Anniv enregistré" : "Anniv retiré");
  };

  const makeInvite = async () => {
    const r = await onInvite();
    if (r?.url) setInvite(r.url);
    else setErr(r?.error || "Impossible de créer le lien.");
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite);
      flash("Lien copié");
    } catch {
      // Le presse-papier est refusé hors HTTPS : on montre le lien à copier.
      setErr(invite);
    }
  };

  return (
    <div className="rg">
      {/* Un onglet de la barre du bas : pas de flèche retour, la barre en tient lieu. */}
      <header className="rg-head">
        <h1>Moi</h1>
      </header>

      {/* En bas de l'écran : la confirmation se voit où que l'on ait défilé. */}
      {saved && <p className="rg-flash" role="status">{saved}</p>}
      {err && <p className="rg-err">{err}</p>}

      <section className="rg-sec">
        <h2><UserPen size={16} /> Mon compte</h2>
        {/* Pas un <label> : il renverrait le clic du bouton OK vers le champ. */}
        <div className="rg-field">
          <span>Ton blaze dans {group.name}</span>
          <div className="rg-inline">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} aria-label="Ton blaze" />
            <button className="rg-btn sm" onClick={saveName} disabled={!name.trim() || name === viewer.pseudo}>
              OK
            </button>
          </div>
        </div>
        <label className="rg-field">
          <span>Ton anniv <em>· le groupe sera prévenu le jour J</em></span>
          <input type="date" value={bday} onChange={(e) => pickBirthday(e.target.value)} />
        </label>
        {group.cities.length > 0 && (
          <div className="rg-field">
            <span>Ma ville <em>· toujours parmi les filtres de l&apos;accueil</em></span>
            <div className="rg-chips">
              {group.cities.map((c) => (
                <button key={c.name} type="button" aria-pressed={home === c.name}
                  className={"rg-chip" + (home === c.name ? " on" : "")} onClick={() => pickHome(c.name)}>
                  {c.emoji} {c.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <p className="rg-hint">
          Connecté avec {viewer.email}. Pour changer ton mot de passe, déconnecte-toi et utilise
          « Mot de passe oublié ».
        </p>
      </section>

      <section className="rg-sec">
        <div className="rg-sec-head">
          <h2><Users size={16} /> {group.name} · {members.length}</h2>
          <Link className="rg-link" href="/groupe">{isAdmin ? "Gérer" : "Voir"} →</Link>
        </div>
        <div className="rg-people">
          {members.map((m) => (
            <span className="rg-person" key={m.id}>
              {m.pseudo}
              {m.city && <em> · {m.city}</em>}
            </span>
          ))}
        </div>

        <h3><Link2 size={14} /> Inviter un ami</h3>
        {invite ? (
          <>
            <p className="rg-hint">Valable 7 jours. Qui l&apos;ouvre rejoint {group.name}.</p>
            <button className="rg-btn" onClick={copy}>Copier le lien</button>
          </>
        ) : (
          <button className="rg-btn" onClick={makeInvite}>Créer un lien d&apos;invitation</button>
        )}
      </section>

      <section className="rg-sec">
        <div className="rg-sec-head">
          <h2><Bell size={16} /> Notifications</h2>
          {push.state !== "unsupported" && push.state !== "denied" && (
            <button type="button" role="switch" aria-checked={push.state === "on"}
              aria-label="Notifications sur cet appareil"
              className={"rg-switch" + (push.state === "on" ? " on" : "")}
              disabled={push.busy || push.state === "checking"}
              onClick={push.state === "on" ? push.disable : push.enable} />
          )}
        </div>

        {push.state === "unsupported" ? (
          <p className="rg-hint">
            Ajoute d&apos;abord l&apos;app à ton écran d&apos;accueil : sur iPhone, les
            notifications n&apos;existent que là.
          </p>
        ) : push.state === "denied" ? (
          <p className="rg-hint">
            Tu les as refusées. Ça se rouvre dans les réglages de ton téléphone, à la ligne de
            cette app.
          </p>
        ) : push.state !== "on" ? (
          <p className="rg-hint">Coupées sur cet appareil.</p>
        ) : null}
        {push.err && <p className="rg-err">{push.err}</p>}

        {push.state === "on" && (
          <>
            {/* Au-dessus des autres : couper le groupe les rend sans objet. */}
            <div className="rg-list">
              <button type="button" role="switch" aria-checked={!quiet}
                className={"rg-row" + (!quiet ? " on" : "")} onClick={flipQuiet}>
                <span>Tout ce qui vient de {group.name}</span>
                <span className={"rg-switch" + (!quiet ? " on" : "")} aria-hidden />
              </button>
            </div>

            {!quiet && <>
            <div className="rg-list">
              {PREFS.map(([k, label]: string[]) => (
                <button key={k} type="button" role="switch" aria-checked={Boolean(flags[k])}
                  className={"rg-row" + (flags[k] ? " on" : "")} onClick={() => flip(k)}>
                  <span>{label}</span>
                  <span className={"rg-switch" + (flags[k] ? " on" : "")} aria-hidden />
                </button>
              ))}
            </div>

            {group.cities.length > 0 && (
              <>
                <h3>Plans du quotidien dans</h3>
                <div className="rg-chips">
                  {group.cities.map((c) => (
                    <button key={c.name} type="button" aria-pressed={picked.includes(c.name)}
                      className={"rg-chip" + (picked.includes(c.name) ? " on" : "")}
                      onClick={() => toggleCity(c.name)}>
                      {c.emoji} {c.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            </>}
          </>
        )}
      </section>

      <form action={onSignOut}>
        <button type="submit" className="rg-out"><LogOut size={16} /> Se déconnecter</button>
      </form>
    </div>
  );
}
