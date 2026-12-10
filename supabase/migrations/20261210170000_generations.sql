-- One row per hybrid: the Meshy tasks, where the photos and models are stored, sizes and timings.
-- Written only by the `meshy` edge function (service role). No client policies: the Lens talks to the
-- function, never to this table, so RLS with no policies denies anon/authenticated access entirely.
--
-- status moves forward only:
--   shape_running → shape_copying → shape_ready → skin_starting → skin_running → skin_copying → done
--   (any) → failed
-- The *_copying / *_starting steps are claimed with a conditional UPDATE, so two overlapping status
-- polls can never copy the same GLB twice or start (and pay for) two retextures.

create table public.generations (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  status           text not null default 'shape_running'
                   check (status in ('shape_running', 'shape_copying', 'shape_ready',
                                     'skin_starting', 'skin_running', 'skin_copying', 'done', 'failed')),
  progress         int not null default 0,
  shape_task_id    text,
  skin_task_id     text,
  -- captures/<id>/skin.jpg once the skin photo has arrived (it may arrive before the shape is done)
  skin_image_path  text,
  shape_glb_path   text,
  skin_glb_path    text,
  shape_glb_bytes  bigint,
  skin_glb_bytes   bigint,
  error            text,
  -- epoch ms per milestone, e.g. {"created":…, "shape_ready":…, "done":…}
  timings          jsonb not null default '{}'::jsonb
);

create index generations_created_at_idx on public.generations (created_at desc);

alter table public.generations enable row level security;

create function public.generations_touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger generations_touch_updated_at
  before update on public.generations
  for each row execute function public.generations_touch_updated_at();
