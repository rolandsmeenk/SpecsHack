-- Atomic rate limit for the `meshy` edge function.
--
-- Before: the function counted recent rows, called Meshy (credits spent), then inserted. Parallel requests
-- could all pass the count. Now it reserves a row first: reserve_generation() takes a lock, counts and
-- inserts in one transaction, and only then does the function call Meshy.
--
-- New status shape_starting = reserved, Meshy shape task not created yet.

alter table public.generations drop constraint generations_status_check;
alter table public.generations add constraint generations_status_check
  check (status in ('shape_starting', 'shape_running', 'shape_copying', 'shape_ready',
                    'skin_starting', 'skin_running', 'skin_copying', 'done', 'failed'));

-- Returns the new generation id, or null when the hourly or daily cap is reached.
create function public.reserve_generation(max_per_hour int, max_per_day int) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  new_id uuid;
begin
  -- One reservation at a time, so two callers can't both see room for one more.
  perform pg_advisory_xact_lock(hashtext('public.reserve_generation'));
  if (select count(*) from public.generations where created_at > now() - interval '1 hour') >= max_per_hour
     or (select count(*) from public.generations where created_at > now() - interval '1 day') >= max_per_day then
    return null;
  end if;
  insert into public.generations (status, timings)
    values ('shape_starting', jsonb_build_object('created', (extract(epoch from now()) * 1000)::bigint))
    returning id into new_id;
  return new_id;
end $$;

-- Only the edge function (service role) may reserve. Without this, anyone with the public anon key could
-- call it through the REST API and use up the caps.
revoke execute on function public.reserve_generation(int, int) from public, anon, authenticated;
grant execute on function public.reserve_generation(int, int) to service_role;
