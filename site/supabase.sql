-- The Kleidi website's database. Paste this into the Supabase SQL editor and run it once.
-- It keeps only which vaults each person linked. It never holds a key.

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

-- Lets people delete their own account, and their linked vaults with it.
create or replace function public.delete_me() returns void language sql security definer set search_path = '' as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.delete_me() from public, anon;
grant execute on function public.delete_me() to authenticated;
