-- ============================================================
--  HUB Events — la relance du créateur sur ses sondages
--
--  Le créateur d'un event reçoit une notification quand son
--  sondage de date ou de lieu mérite d'être tranché :
--
--    · « votes » : plus de la moitié des chauds ont voté au
--      sondage, et au moins trois personnes en tout ;
--    · « week »  : l'event a été créé il y a une semaine et
--      un sondage est encore ouvert.
--
--  Une relance par déclencheur et par sondage, jamais deux le
--  même jour pour un même event. C'est la base qui tient le
--  compte, dans poll_reminders : la tâche du matin peut être
--  rejouée sans rien renvoyer.
--
--  Un sondage est ouvert tant que son bloc est affiché, qu'il
--  a au moins une option, et que l'event n'a pas encore de
--  date (resp. de lieu).
-- ============================================================

create table public.poll_reminders (
  event_id uuid not null references public.events (id) on delete cascade,
  -- date_votes, place_votes, week
  kind     text not null check (kind in ('date_votes', 'place_votes', 'week')),
  sent_at  timestamptz not null default now(),
  primary key (event_id, kind)
);

-- Volontairement aucune politique : seule la fonction ci-dessous, security
-- definer, lit et écrit cette table.
alter table public.poll_reminders enable row level security;


/*
 * Les relances du jour, et une ligne par appareil du créateur.
 *
 * Marque chaque relance comme envoyée dans la même transaction : l'appli
 * n'a plus qu'à envoyer ce qui revient. `leaders` : les options en tête du
 * sondage concerné, une seule hors égalité — « 2027-03-13 » ou
 * « 2027-03-13/2027-03-15 » pour une date, le libellé pour un lieu.
 */
create function public.poll_reminders_pending(secret text)
returns table (
  endpoint text, p256dh text, auth text, prefix text,
  event_id uuid, title text, kind text, poll text, voters integer, leaders text[]
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'Europe/Paris')::date;
  c record;
begin
  if secret is null
     or secret <> (select value from public.app_config where key = 'digest_secret')
  then
    return;
  end if;

  for c in
    with ev as (
      select e.id, e.title, e.group_id, e.created_by, e.created_at,
        -- Un sondage ouvert : bloc affiché, au moins une option, rien de fixé.
        (e.starts_on is null
          and coalesce((e.modules ->> 'datePoll')::boolean, true)
          and exists (select 1 from public.date_options o where o.event_id = e.id)) as date_open,
        (coalesce(trim(e.place), '') = ''
          and coalesce((e.modules ->> 'placePoll')::boolean, true)
          and exists (select 1 from public.place_options o where o.event_id = e.id)) as place_open,
        (select count(*) from public.event_rsvps r
          where r.event_id = e.id and r.status = 'in') as hot
      from public.events e
      join public.members m  on m.group_id = e.group_id and m.user_id = e.created_by
      join public.profiles p on p.id = e.created_by
      where not m.muted
        and p.notify_mine
        and (coalesce(e.ends_on, e.starts_on) is null or coalesce(e.ends_on, e.starts_on) >= today)
        -- Jamais deux relances le même jour pour un même event.
        and not exists (
          select 1 from public.poll_reminders pr
          where pr.event_id = e.id and pr.sent_at > now() - interval '20 hours'
        )
    ),
    -- Qui a voté à chaque sondage, et combien de chauds parmi eux.
    tally as (
      select ev.*,
        dv.n as date_voters, dv.n_hot as date_hot,
        pv.n as place_voters, pv.n_hot as place_hot
      from ev
      cross join lateral (
        select count(*)::int as n,
               count(*) filter (where r.status = 'in')::int as n_hot
        from (select distinct v.user_id from public.date_votes v
              join public.date_options o on o.id = v.option_id
              where o.event_id = ev.id) u
        left join public.event_rsvps r on r.event_id = ev.id and r.user_id = u.user_id
      ) dv
      cross join lateral (
        select count(*)::int as n,
               count(*) filter (where r.status = 'in')::int as n_hot
        from (select distinct v.user_id from public.place_votes v
              join public.place_options o on o.id = v.option_id
              where o.event_id = ev.id) u
        left join public.event_rsvps r on r.event_id = ev.id and r.user_id = u.user_id
      ) pv
      where ev.date_open or ev.place_open
    ),
    -- Les relances possibles, la plus parlante d'abord : un sondage qui a
    -- ses votes passe avant celui qui traîne.
    due as (
      select t.*, 'date_votes'::text as k, 'date'::text as pl, t.date_voters as nv, 1 as rank
      from tally t
      where t.date_open and t.date_voters >= 3 and t.date_hot * 2 > t.hot
      union all
      select t.*, 'place_votes', 'place', t.place_voters, 2
      from tally t
      where t.place_open and t.place_voters >= 3 and t.place_hot * 2 > t.hot
      union all
      select t.*, 'week', case when t.date_open then 'date' else 'place' end,
             case when t.date_open then t.date_voters else t.place_voters end, 3
      from tally t
      where t.created_at <= now() - interval '7 days'
    )
    select distinct on (d.id) d.id, d.title, d.group_id, d.created_by, d.k, d.pl, d.nv
    from due d
    where not exists (
      select 1 from public.poll_reminders pr where pr.event_id = d.id and pr.kind = d.k
    )
    order by d.id, d.rank
  loop
    insert into public.poll_reminders (event_id, kind) values (c.id, c.k);

    return query
      with opts as (
        select o.on_date::text || coalesce('/' || nullif(o.end_date, o.on_date)::text, '') as label,
               (select count(*) from public.date_votes v where v.option_id = o.id) as n
        from public.date_options o
        where c.pl = 'date' and o.event_id = c.id
        union all
        select o.label,
               (select count(*) from public.place_votes v where v.option_id = o.id)
        from public.place_options o
        where c.pl = 'place' and o.event_id = c.id
      ),
      top as (
        select coalesce(array_agg(label order by label), '{}') as labels
        from opts
        where n > 0 and n = (select max(n) from opts)
      )
      select s.endpoint, s.p256dh, s.auth, public.group_prefix(c.group_id, c.created_by),
             c.id, c.title, c.k, c.pl, c.nv, top.labels
      from public.push_subscriptions s, top
      where s.user_id = c.created_by;
  end loop;
end $$;

revoke execute on function public.poll_reminders_pending(text) from public;
-- Comme digest_pending : la tâche du matin n'a pas de session, c'est le
-- secret qui garde la porte.
grant  execute on function public.poll_reminders_pending(text) to anon, authenticated;
