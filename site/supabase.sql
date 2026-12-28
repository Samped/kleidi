-- The Kleidi website's database. Paste all of this into the Supabase SQL editor and run it.
-- It is safe to run again after an update: nothing that is stored gets lost.
-- It keeps which vaults each person linked, and their online wallets. Those are encrypted in the
-- browser with a password that is never sent, so nobody can read the keys here.

create table if not exists public.vaults (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  address text not null check (address ~ '^C[A-Z2-7]{55}$'),
  name text not null default '' check (char_length(name) <= 40),
  created_at timestamptz not null default now(),
  primary key (user_id, address)
);

-- People can see and change only their own rows.
alter table public.vaults enable row level security;
drop policy if exists "own vaults" on public.vaults;
create policy "own vaults" on public.vaults for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.vaults from anon, authenticated;
grant select, delete on public.vaults to authenticated;
grant insert (address, name), update (name) on public.vaults to authenticated;

-- Up to 20 vaults for one account.
create or replace function public.limit_vaults() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select count(*) from public.vaults where user_id = new.user_id) >= 20 then
    raise exception 'An account can hold up to 20 vaults.';
  end if;
  return new;
end $$;
drop trigger if exists limit_vaults on public.vaults;
create trigger limit_vaults before insert on public.vaults for each row execute function public.limit_vaults();

-- Wallets that were made on the website. `data` is encrypted, and so are the keys in `locks`.
create table if not exists public.wallets (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  address text check (address ~ '^C[A-Z2-7]{55}$'),
  data text not null check (char_length(data) <= 4000000),
  locks jsonb not null check (pg_column_size(locks) <= 4000),
  version integer not null default 1,
  created_at timestamptz not null default now()
);
create index if not exists wallets_user on public.wallets (user_id);
alter table public.wallets enable row level security;
drop policy if exists "own wallets" on public.wallets;
create policy "own wallets" on public.wallets for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.wallets from anon, authenticated;
grant select, delete on public.wallets to authenticated;
grant insert (id, data, locks), update (address, data, locks, version) on public.wallets to authenticated;

-- Up to 5 online wallets, and each save must follow the one before it. Two devices can then never
-- write over each other's payments.
create or replace function public.check_wallet() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if (select count(*) from public.wallets where user_id = new.user_id) >= 5 then
      raise exception 'An account can hold up to 5 online wallets.';
    end if;
  elsif new.version <> old.version + 1 then
    raise exception 'This wallet was changed somewhere else.';
  elsif old.address is not null and new.address is distinct from old.address then
    raise exception 'A wallet keeps its vault.';
  end if;
  return new;
end $$;
drop trigger if exists check_wallet on public.wallets;
create trigger check_wallet before insert or update on public.wallets for each row execute function public.check_wallet();

-- Lets people delete their own account, and their linked vaults and online wallets with it.
create or replace function public.delete_me() returns void language sql security definer set search_path = '' as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.delete_me() from public, anon;
grant execute on function public.delete_me() to authenticated;
