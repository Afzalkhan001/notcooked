-- Storage

insert into storage.buckets (id, name, public) values ('club-images', 'club-images', true);
insert into storage.buckets (id, name, public) values ('progress-photos', 'progress-photos', false);
insert into storage.buckets (id, name, public) values ('medical-forms', 'medical-forms', false);

create policy "Members add progress photos"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Members view progress photos"
  on storage.objects for select to authenticated
  using (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Members hand in medical forms"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'medical-forms' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Members view medical forms"
  on storage.objects for select to authenticated
  using (bucket_id = 'medical-forms');

-- Points for referrals and events
create function public.add_loyalty_points(p_member uuid, p_points integer)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles
  set loyalty_points = loyalty_points + p_points
  where id = p_member;
$$;

-- 500 points buy a free day pass
create function public.redeem_free_pass()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set loyalty_points = loyalty_points - 500
  where id = auth.uid() and loyalty_points >= 500;

  if not found then
    raise exception 'You need 500 points for a free pass';
  end if;

  insert into public.free_passes (member_id) values (auth.uid());
end;
$$;

-- Books a place, returns false when the class is full
create function public.book_class(p_member uuid, p_class uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_capacity integer;
  v_taken integer;
begin
  select capacity into v_capacity
  from public.classes
  where id = p_class and starts_at > now()
  for update;

  if v_capacity is null then
    return false;
  end if;

  select count(*) into v_taken from public.bookings where class_id = p_class;
  if v_taken >= v_capacity then
    return false;
  end if;

  insert into public.bookings (member_id, class_id)
  values (p_member, p_class)
  on conflict (member_id, class_id) do nothing;
  return true;
end;
$$;

-- Counts a request and says if it is still under the limit
create function public.hit_rate_limit(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hits integer;
begin
  insert into public.rate_limits as r (key, hits, resets_at)
  values (p_key, 1, now() + make_interval(secs => p_window_seconds))
  on conflict (key) do update
    set hits = case when r.resets_at < now() then 1 else r.hits + 1 end,
        resets_at = case when r.resets_at < now() then excluded.resets_at else r.resets_at end
  returning r.hits into v_hits;

  return v_hits <= p_max;
end;
$$;

revoke execute on function public.book_class(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.hit_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.book_class(uuid, uuid) to service_role;
grant execute on function public.hit_rate_limit(text, integer, integer) to service_role;
