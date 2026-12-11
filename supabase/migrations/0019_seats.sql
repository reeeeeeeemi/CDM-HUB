-- ============================================================
--  HUB Events — réserver une place chez un hôte, un siège
--  dans une voiture
--
--  Jusqu'ici on disait seulement « je peux héberger 4 » ou
--  « je conduis, 3 places ». Désormais on s'inscrit chez
--  quelqu'un, et c'est premier arrivé, premier servi :
--
--    · un seul hôte (une seule voiture) par personne et par event
--    · soi, plus un +1 éventuel : 2 places au plus
--    · complet : on rejoint la file d'attente, seul ou à deux
--    · une place se libère : le premier de la file qui rentre
--      est inscrit d'office, et prévenu
--    · l'hôte peut retirer quelqu'un, et ne peut pas descendre
--      sous le nombre de places déjà prises
--    · s'il retire son offre, tout le monde est libéré
--    · il faut avoir répondu « je viens »
--
--  On n'écrit dans event_seats que par les fonctions seat_* :
--  elles verrouillent l'offre avant de compter, deux personnes
--  ne peuvent donc pas prendre la même dernière place.
--
--  Chaque fonction rend les notifications à envoyer, une ligne
--  par appareil, avec son texte : le serveur n'a plus qu'à les
--  pousser.
-- ============================================================

begin;


-- ------------------------------------------------------------
--  1. Les inscriptions
--
--  kind : 'hosting' (chez un hôte, event_hosting) ou 'car'
--  (dans une voiture, event_transport en mode voiture).
--  queued_at fixe l'ordre de la file d'attente.
-- ------------------------------------------------------------

create table public.event_seats (
  kind      text not null check (kind in ('hosting', 'car')),
  event_id  uuid not null references public.events (id) on delete cascade,
  host_id   uuid not null references public.profiles (id) on delete cascade,
  guest_id  uuid not null references public.profiles (id) on delete cascade,
  plus_one  boolean not null default false,
  waiting   boolean not null default false,
  queued_at timestamptz not null default now(),
  primary key (kind, event_id, guest_id),
  check (host_id <> guest_id)
);

create index event_seats_event_idx on public.event_seats (event_id);
create index event_seats_host_idx  on public.event_seats (kind, event_id, host_id);

alter table public.event_seats enable row level security;

-- Lecture pour le groupe de l'event. Aucune écriture directe : tout passe
-- par les fonctions plus bas.
create policy "inscriptions visibles du groupe"
  on public.event_seats for select
  using (public.is_member_of(public.event_group(event_id)));

-- Être prévenu de ce qui bouge chez soi, ou de sa propre place.
alter table public.profiles add column notify_seats boolean not null default true;


-- ------------------------------------------------------------
--  2. Les briques
-- ------------------------------------------------------------

/* La capacité d'une offre, ou null s'il n'y a pas (plus) d'offre. */
create function public.seat_capacity(k text, ev uuid, host uuid)
returns integer language sql security definer set search_path = '' stable
as $$
  select case k
    when 'hosting' then (select h.spots::int from public.event_hosting h
                         where h.event_id = ev and h.user_id = host and not h.seeking)
    when 'car'     then (select t.seats::int from public.event_transport t
                         where t.event_id = ev and t.user_id = host and t.mode = 'voiture')
  end;
$$;

/* Les places prises chez un hôte : chaque inscrit, plus son +1. */
create function public.seat_used(k text, ev uuid, host uuid)
returns integer language sql security definer set search_path = '' stable
as $$
  select coalesce(sum(1 + s.plus_one::int), 0)::int
  from public.event_seats s
  where s.kind = k and s.event_id = ev and s.host_id = host and not s.waiting;
$$;

/* Verrouille l'offre : tant qu'on la tient, personne d'autre ne compte. */
create function public.seat_lock(k text, ev uuid, host uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if k = 'hosting' then
    perform 1 from public.event_hosting where event_id = ev and user_id = host for update;
  else
    perform 1 from public.event_transport where event_id = ev and user_id = host for update;
  end if;
end $$;

create function public.seat_pseudo(ev uuid, u uuid)
returns text language sql security definer set search_path = '' stable
as $$
  select coalesce(
    (select m.pseudo from public.members m where m.user_id = u and m.group_id = public.event_group(ev)),
    'Quelqu''un');
$$;

/*
 * La file avance : tant qu'il reste de la place, le premier de la file
 * qui rentre (seul ou avec son +1) passe inscrit. Rend qui est passé.
 */
create function public.seat_promote(k text, ev uuid, host uuid)
returns uuid[] language plpgsql security definer set search_path = ''
as $$
declare
  cap   integer := public.seat_capacity(k, ev, host);
  freed integer;
  nxt   uuid;
  moved uuid[] := '{}';
begin
  if cap is null then return moved; end if;
  loop
    freed := cap - public.seat_used(k, ev, host);
    select s.guest_id into nxt
    from public.event_seats s
    where s.kind = k and s.event_id = ev and s.host_id = host and s.waiting
      and 1 + s.plus_one::int <= freed
    order by s.queued_at
    limit 1;
    exit when nxt is null;
    update public.event_seats set waiting = false
    where kind = k and event_id = ev and guest_id = nxt;
    moved := moved || nxt;
  end loop;
  return moved;
end $$;

/*
 * Les appareils à prévenir, chacun avec son texte. Ni ceux qui ont
 * coupé ces notifications, ni ceux qui ont coupé le groupe.
 */
create function public.seat_targets(ev uuid, users uuid[], bodies text[])
returns table (endpoint text, p256dh text, auth text, prefix text, body text)
language sql security definer set search_path = '' stable
as $$
  select s.endpoint, s.p256dh, s.auth, public.group_prefix(public.event_group(ev), s.user_id), n.body
  from unnest(users, bodies) as n (user_id, body)
  join public.push_subscriptions s on s.user_id = n.user_id
  join public.profiles p on p.id = n.user_id
  join public.members m on m.user_id = n.user_id and m.group_id = public.event_group(ev)
  where p.notify_seats and not m.muted and n.user_id <> auth.uid();
$$;

/* Le texte d'une promotion, pour celui qui monte et pour l'hôte. */
create function public.seat_promoted_texts(k text, ev uuid, host uuid, moved uuid[],
                                           inout users uuid[], inout bodies text[])
language plpgsql security definer set search_path = ''
as $$
declare u uuid;
begin
  foreach u in array moved loop
    users  := users  || u;
    bodies := bodies || (case k
      when 'hosting' then 'Une place s''est libérée : tu dors chez ' || public.seat_pseudo(ev, host) || ' 🎉'
      else 'Un siège s''est libéré : tu montes avec ' || public.seat_pseudo(ev, host) || ' 🚗' end);
    users  := users  || host;
    bodies := bodies || (public.seat_pseudo(ev, u) || ' passe de la file d''attente à ta liste');
  end loop;
end $$;

/* L'appelant est-il du groupe de l'event ? Sinon, rien ne se passe. */
create function public.seat_guard(k text, ev uuid)
returns uuid language plpgsql security definer set search_path = '' stable
as $$
declare me uuid := auth.uid();
begin
  if k not in ('hosting', 'car') then raise exception 'Type inconnu.'; end if;
  if me is null or not public.is_member_of(public.event_group(ev)) then
    raise exception 'Tu n''es pas du groupe de ce plan.';
  end if;
  return me;
end $$;


-- ------------------------------------------------------------
--  3. Les gestes
-- ------------------------------------------------------------

/*
 * Réserver chez un hôte. Une place libre : elle est à toi. Complet : tu
 * rejoins la file. Déjà inscrit ailleurs : tu changes d'hôte.
 */
create function public.seat_join(k text, ev uuid, host uuid)
returns table (endpoint text, p256dh text, auth text, prefix text, body text)
language plpgsql security definer set search_path = ''
as $$
declare
  me     uuid := public.seat_guard(k, ev);
  prev   public.event_seats%rowtype;
  had    boolean;
  cap    integer;
  waits  boolean;
  users  uuid[] := '{}';
  bodies text[] := '{}';
begin
  if host = me then raise exception 'Tu ne peux pas t''inscrire chez toi.'; end if;
  if not exists (select 1 from public.event_rsvps r where r.event_id = ev and r.user_id = me and r.status = 'in') then
    raise exception 'Réponds « je viens » avant de réserver.';
  end if;
  if public.seat_capacity(k, ev, me) is not null then
    raise exception '%', case k when 'hosting' then 'Tu proposes déjà un hébergement : retire ton offre d''abord.'
                                else 'Tu conduis déjà : retire ton trajet d''abord.' end;
  end if;

  select * into prev from public.event_seats s where s.kind = k and s.event_id = ev and s.guest_id = me;
  had := found;
  if had and prev.host_id = host then return; end if;

  -- Toujours dans le même ordre, pour que deux changements croisés ne
  -- s'attendent pas l'un l'autre.
  if had and prev.host_id < host then perform public.seat_lock(k, ev, prev.host_id); end if;
  perform public.seat_lock(k, ev, host);
  if had and prev.host_id > host then perform public.seat_lock(k, ev, prev.host_id); end if;

  cap := public.seat_capacity(k, ev, host);
  if cap is null then raise exception 'Cette offre n''existe plus.'; end if;

  -- On quitte l'ancien hôte, et sa file avance.
  if had then
    delete from public.event_seats s where s.kind = k and s.event_id = ev and s.guest_id = me;
    users  := users  || prev.host_id;
    bodies := bodies || (public.seat_pseudo(ev, me) || case k when 'hosting' then ' a libéré sa place' else ' a libéré son siège' end);
    select t.users, t.bodies into users, bodies
    from public.seat_promoted_texts(k, ev, prev.host_id, public.seat_promote(k, ev, prev.host_id), users, bodies) t;
  end if;

  -- On s'inscrit seul : le +1 s'ajoute ensuite, s'il reste de la place.
  waits := cap - public.seat_used(k, ev, host) < 1;
  insert into public.event_seats (kind, event_id, host_id, guest_id, waiting)
  values (k, ev, host, me, waits);

  -- Chercher n'a plus lieu d'être : la ligne « cherche un lit », ou le
  -- trajet qu'on avait déclaré, laisse la place à l'inscription.
  if k = 'hosting' then
    delete from public.event_hosting h where h.event_id = ev and h.user_id = me and h.seeking;
  else
    delete from public.event_transport t where t.event_id = ev and t.user_id = me;
  end if;

  users  := users  || host;
  bodies := bodies || (public.seat_pseudo(ev, me) || case
    when waits and k = 'hosting' then ' est en file d''attente chez toi'
    when waits                   then ' est en file d''attente pour ta voiture'
    when k = 'hosting'          then ' a réservé une place chez toi'
    else                             ' a réservé un siège dans ta voiture' end);

  return query select * from public.seat_targets(ev, users, bodies);
end $$;

/* Libérer sa place, ou quitter la file. */
create function public.seat_leave(k text, ev uuid)
returns table (endpoint text, p256dh text, auth text, prefix text, body text)
language plpgsql security definer set search_path = ''
as $$
declare
  me     uuid := public.seat_guard(k, ev);
  host   uuid;
  users  uuid[] := '{}';
  bodies text[] := '{}';
begin
  select s.host_id into host from public.event_seats s where s.kind = k and s.event_id = ev and s.guest_id = me;
  if host is null then return; end if;
  perform public.seat_lock(k, ev, host);

  delete from public.event_seats s where s.kind = k and s.event_id = ev and s.guest_id = me;
  users  := users  || host;
  bodies := bodies || (public.seat_pseudo(ev, me) || case k when 'hosting' then ' a libéré sa place' else ' a libéré son siège' end);
  select t.users, t.bodies into users, bodies
  from public.seat_promoted_texts(k, ev, host, public.seat_promote(k, ev, host), users, bodies) t;

  return query select * from public.seat_targets(ev, users, bodies);
end $$;

/*
 * Ajouter ou retirer son +1. Inscrit, il faut une place libre de plus.
 * En file, on attend alors deux places au lieu d'une.
 */
create function public.seat_plus_one(k text, ev uuid, plus boolean)
returns table (endpoint text, p256dh text, auth text, prefix text, body text)
language plpgsql security definer set search_path = ''
as $$
declare
  me     uuid := public.seat_guard(k, ev);
  mine   public.event_seats%rowtype;
  users  uuid[] := '{}';
  bodies text[] := '{}';
begin
  select * into mine from public.event_seats s where s.kind = k and s.event_id = ev and s.guest_id = me;
  if not found or mine.plus_one = plus then return; end if;
  perform public.seat_lock(k, ev, mine.host_id);

  if plus and not mine.waiting
     and public.seat_capacity(k, ev, mine.host_id) - public.seat_used(k, ev, mine.host_id) < 1 then
    raise exception 'Plus de place pour ton +1.';
  end if;

  update public.event_seats s set plus_one = plus where s.kind = k and s.event_id = ev and s.guest_id = me;
  users  := users  || mine.host_id;
  bodies := bodies || (public.seat_pseudo(ev, me) || case when plus then ' vient avec un +1' else ' ne vient plus avec son +1' end);
  select t.users, t.bodies into users, bodies
  from public.seat_promoted_texts(k, ev, mine.host_id, public.seat_promote(k, ev, mine.host_id), users, bodies) t;

  return query select * from public.seat_targets(ev, users, bodies);
end $$;

/* L'hôte retire quelqu'un de sa liste ou de sa file. */
create function public.seat_kick(k text, ev uuid, guest uuid)
returns table (endpoint text, p256dh text, auth text, prefix text, body text)
language plpgsql security definer set search_path = ''
as $$
declare
  me     uuid := public.seat_guard(k, ev);
  users  uuid[] := '{}';
  bodies text[] := '{}';
begin
  perform public.seat_lock(k, ev, me);
  delete from public.event_seats s where s.kind = k and s.event_id = ev and s.host_id = me and s.guest_id = guest;
  if not found then return; end if;

  users  := users  || guest;
  bodies := bodies || (public.seat_pseudo(ev, me) || case k when 'hosting' then ' t''a retiré de son hébergement' else ' t''a retiré de sa voiture' end);
  select t.users, t.bodies into users, bodies
  from public.seat_promoted_texts(k, ev, me, public.seat_promote(k, ev, me), users, bodies) t;

  return query select * from public.seat_targets(ev, users, bodies);
end $$;

/*
 * L'hôte retire son offre : chacun est libéré et prévenu. À appeler
 * avant de supprimer ou de changer l'offre ; le déclencheur plus bas
 * fait le ménage quand même, mais sans prévenir.
 */
create function public.seat_release_all(k text, ev uuid)
returns table (endpoint text, p256dh text, auth text, prefix text, body text)
language plpgsql security definer set search_path = ''
as $$
declare
  me     uuid := public.seat_guard(k, ev);
  users  uuid[];
  bodies text[];
begin
  perform public.seat_lock(k, ev, me);
  with gone as (
    delete from public.event_seats s where s.kind = k and s.event_id = ev and s.host_id = me
    returning s.guest_id
  )
  select array_agg(g.guest_id),
         array_agg(public.seat_pseudo(ev, me) || case k
           when 'hosting' then ' ne propose plus d''hébergement : ta place est libérée'
           else ' ne conduit plus : ton siège est libéré' end)
  into users, bodies
  from gone g;
  if users is null then return; end if;

  return query select * from public.seat_targets(ev, users, bodies);
end $$;

/*
 * Après que l'hôte a ajouté des places : la file avance d'autant, et
 * ceux qui montent sont prévenus.
 */
create function public.seat_sync(k text, ev uuid)
returns table (endpoint text, p256dh text, auth text, prefix text, body text)
language plpgsql security definer set search_path = ''
as $$
declare
  me     uuid := public.seat_guard(k, ev);
  users  uuid[] := '{}';
  bodies text[] := '{}';
begin
  perform public.seat_lock(k, ev, me);
  select t.users, t.bodies into users, bodies
  from public.seat_promoted_texts(k, ev, me, public.seat_promote(k, ev, me), users, bodies) t;

  return query select * from public.seat_targets(ev, users, bodies);
end $$;


-- ------------------------------------------------------------
--  4. Les garde-fous
--
--  Ce que les fonctions ne voient pas passer : l'hôte qui change
--  son offre depuis l'écran, ou qui ne vient plus.
-- ------------------------------------------------------------

/* L'hôte ne descend pas sous le nombre de places déjà prises. */
create function public.seat_offer_floor()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  k    text := case tg_table_name when 'event_hosting' then 'hosting' else 'car' end;
  cap  integer;
  used integer;
begin
  -- Deux instructions séparées : chacune ne lit que les colonnes de sa
  -- table, une seule expression échouerait sur la colonne absente.
  if k = 'hosting' then
    cap := case when new.seeking then null else new.spots end;
  else
    cap := case when new.mode = 'voiture' then new.seats else null end;
  end if;
  -- Plus d'offre du tout : c'est un retrait, pas une baisse.
  if cap is null then return new; end if;
  used := public.seat_used(k, new.event_id, new.user_id);
  if cap < used then
    raise exception '% places sont déjà prises : retire quelqu''un d''abord.', used;
  end if;
  return new;
end $$;

create trigger event_hosting_seat_floor
  before update on public.event_hosting
  for each row execute function public.seat_offer_floor();
create trigger event_transport_seat_floor
  before update on public.event_transport
  for each row execute function public.seat_offer_floor();

/*
 * L'offre a changé : retirée, on libère ses inscrits ; proposée, on
 * quitte la place qu'on avait réservée ailleurs (on ne peut pas être
 * hôte et invité à la fois).
 */
create function public.seat_offer_follow()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  k  text := case tg_table_name when 'event_hosting' then 'hosting' else 'car' end;
  ev uuid := coalesce(new.event_id, old.event_id);
  u  uuid := coalesce(new.user_id, old.user_id);
  h  uuid;
begin
  if public.seat_capacity(k, ev, u) is null then
    delete from public.event_seats s where s.kind = k and s.event_id = ev and s.host_id = u;
  else
    select s.host_id into h from public.event_seats s where s.kind = k and s.event_id = ev and s.guest_id = u;
    if h is not null then
      delete from public.event_seats s where s.kind = k and s.event_id = ev and s.guest_id = u;
      perform public.seat_promote(k, ev, h);
    end if;
  end if;
  return null;
end $$;

create trigger event_hosting_seat_follow
  after insert or update or delete on public.event_hosting
  for each row execute function public.seat_offer_follow();
create trigger event_transport_seat_follow
  after insert or update or delete on public.event_transport
  for each row execute function public.seat_offer_follow();

/* Ne plus venir, c'est libérer sa place, et sa file avance. */
create function public.seat_rsvp_follow()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if tg_op = 'UPDATE' and new.status = 'in' then return null; end if;
  for r in
    delete from public.event_seats s
    where s.event_id = old.event_id and s.guest_id = old.user_id
    returning s.kind, s.host_id
  loop
    perform public.seat_promote(r.kind, old.event_id, r.host_id);
  end loop;
  return null;
end $$;

create trigger event_rsvps_seat_follow
  after update or delete on public.event_rsvps
  for each row execute function public.seat_rsvp_follow();


-- ------------------------------------------------------------
--  5. Les droits
-- ------------------------------------------------------------

-- Supabase accorde l'exécution à anon et authenticated directement :
-- la retirer à public seul ne suffit pas.
revoke execute on function public.seat_capacity(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.seat_used(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.seat_lock(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.seat_pseudo(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.seat_promote(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.seat_targets(uuid, uuid[], text[]) from public, anon, authenticated;
revoke execute on function public.seat_promoted_texts(text, uuid, uuid, uuid[], uuid[], text[]) from public, anon, authenticated;
revoke execute on function public.seat_guard(text, uuid) from public, anon, authenticated;
revoke execute on function public.seat_join(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.seat_leave(text, uuid) from public, anon, authenticated;
revoke execute on function public.seat_plus_one(text, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.seat_kick(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.seat_release_all(text, uuid) from public, anon, authenticated;
revoke execute on function public.seat_sync(text, uuid) from public, anon, authenticated;
-- Les déclencheurs ne s'appellent pas à la main non plus.
revoke execute on function public.seat_offer_floor()  from public, anon, authenticated;
revoke execute on function public.seat_offer_follow() from public, anon, authenticated;
revoke execute on function public.seat_rsvp_follow()  from public, anon, authenticated;

-- Seuls les gestes sont appelables ; les briques restent internes.
grant execute on function public.seat_join(text, uuid, uuid)        to authenticated;
grant execute on function public.seat_leave(text, uuid)             to authenticated;
grant execute on function public.seat_plus_one(text, uuid, boolean) to authenticated;
grant execute on function public.seat_kick(text, uuid, uuid)        to authenticated;
grant execute on function public.seat_release_all(text, uuid)       to authenticated;
grant execute on function public.seat_sync(text, uuid)              to authenticated;


-- ------------------------------------------------------------
--  6. Le temps réel
--
--  Le décompte bouge chez tout le monde pendant le shotgun :
--  les inscriptions, et les offres dont il dépend.
-- ------------------------------------------------------------

do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['event_seats', 'event_hosting', 'event_transport'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

commit;
