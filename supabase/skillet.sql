-- Skillet als Untermieter in der Nest-Datenbank (seit 26.12.2026).
-- Alles mit Vorsilbe sk_. Jede Zeile gehört einer Person (user_id); nur sie
-- sieht und ändert sie. Angemeldet wird mit dem Nest-Konto.
-- Nests eigenes schema.sql enthält diese Tabellen bewusst nicht.
-- Das Skript kann mehrfach laufen.

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

create table if not exists public.sk_recipes (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null default auth.uid() references auth.users(id) on delete cascade,
  titel                text not null,
  zutaten              text,
  anleitung            text,
  erstellt_am          timestamptz not null default now(),
  kopie_von            uuid references public.sk_recipes(id) on delete set null,
  quelle_url           text,
  basis_portionen      integer,
  zutaten_strukturiert jsonb,
  anleitung_schritte   jsonb,
  naehrwerte           jsonb
);
create index if not exists sk_recipes_user_idx on public.sk_recipes (user_id, erstellt_am desc);
create index if not exists sk_recipes_kopie_idx on public.sk_recipes (kopie_von);

create table if not exists public.sk_kochtagebuch (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  recipe_id   uuid references public.sk_recipes(id) on delete set null,
  titel       text not null,                    -- Stand beim Kochen; bleibt, auch wenn das Rezept weg ist
  frei        boolean not null default false,
  gekocht_am  timestamptz not null default now(),
  bewertung   text check (bewertung in ('gern', 'geht_so', 'nein')),
  notiz       text
);
create index if not exists sk_kochtagebuch_user_idx on public.sk_kochtagebuch (user_id, gekocht_am desc);
create index if not exists sk_kochtagebuch_rezept_idx on public.sk_kochtagebuch (recipe_id);

-- Bundeslebensmittelschlüssel 4.0 (Max Rubner-Institut), Nährwerte je 100 g. Nur lesen.
create table if not exists public.sk_bls (
  code     text primary key,
  name     text not null,
  name_en  text,
  kcal     numeric not null,
  eiweiss  numeric not null,
  fett     numeric not null,
  kh       numeric not null,
  ballast  numeric,
  zucker   numeric,
  ges_fett numeric,
  salz     numeric,
  gericht  boolean generated always as (left(code, 1) in ('X', 'Y')) stored
);
create index if not exists sk_bls_name_trgm on public.sk_bls using gin (lower(name) extensions.gin_trgm_ops);

-- Was Skillet über eine Zutat gelernt hat. Je Person, damit niemand die Werte anderer verändert.
create table if not exists public.sk_zutat_wissen (
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name_norm          text not null,
  einheit_norm       text not null default '',
  bls_code           text references public.sk_bls(code),
  gramm_pro_einheit  numeric,
  annahme            text,
  unsicher           boolean not null default false,
  quelle             text not null default 'ki' check (quelle in ('ki', 'hand')),
  aktualisiert_am    timestamptz not null default now(),
  aehnlich           boolean not null default false,
  ki_je100           jsonb,
  primary key (user_id, name_norm, einheit_norm)
);
create index if not exists sk_zutat_wissen_bls_idx on public.sk_zutat_wissen (bls_code);

alter table public.sk_recipes      enable row level security;
alter table public.sk_kochtagebuch enable row level security;
alter table public.sk_bls          enable row level security;
alter table public.sk_zutat_wissen enable row level security;

revoke all on public.sk_recipes, public.sk_kochtagebuch, public.sk_bls, public.sk_zutat_wissen from anon, authenticated;
grant select, insert, update, delete on public.sk_recipes, public.sk_kochtagebuch, public.sk_zutat_wissen to authenticated;
grant select on public.sk_bls to authenticated;
grant all on public.sk_recipes, public.sk_kochtagebuch, public.sk_bls, public.sk_zutat_wissen to service_role;

drop policy if exists "Eigene Rezepte" on public.sk_recipes;
create policy "Eigene Rezepte" on public.sk_recipes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "Eigenes Kochtagebuch" on public.sk_kochtagebuch;
create policy "Eigenes Kochtagebuch" on public.sk_kochtagebuch for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "Eigenes Zutatenwissen" on public.sk_zutat_wissen;
create policy "Eigenes Zutatenwissen" on public.sk_zutat_wissen for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "Angemeldete lesen den BLS" on public.sk_bls;
create policy "Angemeldete lesen den BLS" on public.sk_bls for select to authenticated using (true);

-- Kandidaten für eine Zutat: unscharfe Suche, rohe Lebensmittel vor Gerichten
create or replace function public.sk_bls_kandidaten(suche text, anzahl int default 12)
returns table (code text, name text, kcal numeric, score real)
language sql stable
set search_path = public, extensions
as $$
  select b.code, b.name, b.kcal,
         (greatest(word_similarity(lower(suche), lower(b.name)), similarity(lower(suche), lower(b.name)))
          + case when b.name ilike '%roh%' then 0.03 else 0 end
          - case when b.gericht then 0.15 else 0 end)::real as score
  from public.sk_bls b
  where lower(suche) <% lower(b.name) or similarity(lower(suche), lower(b.name)) > 0.2
  order by score desc, length(b.name)
  limit anzahl;
$$;
revoke execute on function public.sk_bls_kandidaten(text, int) from public, anon;
grant execute on function public.sk_bls_kandidaten(text, int) to authenticated, service_role;


-- ============ Rezepte im Nest-Essensplan (seit 27.12.2026) ============
-- Wer im selben Haushalt wohnt, darf Rezepte lesen, aber nur über diese beiden
-- Funktionen und nur in Nest. Die Tabelle selbst bleibt privat: Skillet zeigt
-- weiter nur die eigenen Rezepte. Kochtagebuch, Zutatenwissen und Nährwerte
-- gehören bewusst nicht dazu.
create or replace function public.sk_haushalt_rezepte()
returns table (id uuid, user_id uuid, titel text)
language sql stable security definer
set search_path = public
as $$
  select r.id, r.user_id, r.titel
  from sk_recipes r
  where r.user_id = (select auth.uid())
     or r.user_id in (
       select andere.user_id
       from household_members ich
       join household_members andere on andere.household_id = ich.household_id
       where ich.user_id = (select auth.uid()))
  order by r.erstellt_am desc;
$$;

create or replace function public.sk_haushalt_rezept(rezept uuid)
returns table (id uuid, user_id uuid, titel text, basis_portionen integer, zutaten text,
               zutaten_strukturiert jsonb, anleitung text, anleitung_schritte jsonb)
language sql stable security definer
set search_path = public
as $$
  select r.id, r.user_id, r.titel, r.basis_portionen, r.zutaten,
         r.zutaten_strukturiert, r.anleitung, r.anleitung_schritte
  from sk_recipes r
  where r.id = rezept and r.id in (select h.id from sk_haushalt_rezepte() h);
$$;
revoke execute on function public.sk_haushalt_rezepte(), public.sk_haushalt_rezept(uuid) from public, anon;
grant execute on function public.sk_haushalt_rezepte(), public.sk_haushalt_rezept(uuid) to authenticated, service_role;
