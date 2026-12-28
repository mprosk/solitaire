-- Leaderboard history: every win of the board's top players (and the viewer) in a
-- time window, each carrying that player's all-time win count as of that game, so the
-- leaderboard can plot how the standings moved. Only wins move the line, so losses and
-- forfeits are left out.
--
-- game_results is select-own under RLS, so this is security definer like
-- get_leaderboard, and returns the same public fields: screen names, never user ids.
-- Players are ranked exactly as get_leaderboard ranks them for the same sort.
--
-- A player with no wins in the window still gets one row, with null played_at, so
-- the chart can draw their flat line at start_wins.

create or replace function public.get_leaderboard_history(
  p_game_slug text,
  p_sort text default 'wins',
  p_days integer default 30,
  p_players integer default 8
)
returns table (
  rank bigint,
  screen_name text,
  is_viewer boolean,
  start_wins bigint,
  played_at timestamptz,
  running_wins bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select
      least(greatest(coalesce(p_players, 8), 1), 12) as player_limit,
      -- null days = all time; otherwise 1 day to 2 years
      case
        when p_days is null then null
        else now() - make_interval(days => least(greatest(p_days, 1), 730))
      end as since
  ),
  ranked as (
    select
      row_number() over (
        order by
          case p_sort
            when 'losses' then ps.losses_display::numeric
            when 'win_rate' then ps.win_rate
            when 'score_total' then ps.score_total::numeric
            when 'score_avg' then ps.score_avg
            when 'games_played' then ps.games_played::numeric
            else ps.wins::numeric
          end desc nulls last,
          ps.games_played desc,
          p.screen_name asc
      ) as rank,
      ps.user_id,
      p.screen_name,
      coalesce(ps.user_id = (select auth.uid()), false) as is_viewer
    from public.player_stats ps
    join public.profiles p on p.id = ps.user_id
    where ps.game_slug = p_game_slug
      and p.screen_name is not null
      and ps.games_played > 0
  ),
  chosen as (
    select r.*
    from ranked r, params
    where r.rank <= params.player_limit or r.is_viewer
  ),
  wins as (
    select
      gr.user_id,
      gr.played_at,
      row_number() over (partition by gr.user_id order by gr.played_at, gr.id) as running_wins
    from public.game_results gr
    where gr.game_slug = p_game_slug
      and gr.outcome = 'win'
      and gr.user_id in (select user_id from chosen)
  ),
  windowed as (
    select w.*
    from wins w, params
    where params.since is null or w.played_at >= params.since
  ),
  starts as (
    select
      c.user_id,
      coalesce((
        select count(*)
        from public.game_results gr, params
        where gr.game_slug = p_game_slug
          and gr.user_id = c.user_id
          and params.since is not null
          and gr.outcome = 'win'
          and gr.played_at < params.since
      ), 0)::bigint as start_wins
    from chosen c
  )
  select
    c.rank,
    c.screen_name,
    c.is_viewer,
    st.start_wins,
    w.played_at,
    w.running_wins
  from chosen c
  join starts st on st.user_id = c.user_id
  left join windowed w on w.user_id = c.user_id
  order by c.rank, w.played_at nulls first;
$$;

revoke all on function public.get_leaderboard_history(text, text, integer, integer) from public;
grant execute on function public.get_leaderboard_history(text, text, integer, integer)
  to anon, authenticated;
