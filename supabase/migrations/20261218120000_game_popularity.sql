-- Game popularity: how many results each game has had in the last few days, across
-- every player, so the home screen can list the games most played lately first.
--
-- game_results is select-own under RLS, so this is security definer, like
-- get_leaderboard. It returns only per-game counts: nothing about any player.

create or replace function public.get_game_popularity(p_days integer default 14)
returns table (
  game_slug text,
  plays bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select gr.game_slug, count(*)::bigint as plays
  from public.game_results gr
  -- 1 day to 1 year
  where gr.played_at >= now() - make_interval(days => least(greatest(coalesce(p_days, 14), 1), 365))
  group by gr.game_slug;
$$;

revoke all on function public.get_game_popularity(integer) from public;
grant execute on function public.get_game_popularity(integer) to anon, authenticated;
