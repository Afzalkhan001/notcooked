-- Files ----------------------------------------------------------------

-- Small profile pictures shown next to names on the site.
insert into storage.buckets (id, name, public, file_size_limit)
values ('avatars', 'avatars', true, 1048576);

-- Before and after pictures members keep for themselves and their coach.
insert into storage.buckets (id, name, public, file_size_limit)
values ('progress-photos', 'progress-photos', true, 10485760);

-- Health questionnaires and doctor's notes.
insert into storage.buckets (id, name, public, file_size_limit)
values ('medical-forms', 'medical-forms', false, 10485760);

-- Video calls with a coach.
insert into storage.buckets (id, name, public)
values ('session-recordings', 'session-recordings', false);

create policy "Members upload to their own folder"
  on storage.objects for insert to authenticated
  with check (
    bucket_id in ('avatars', 'progress-photos', 'medical-forms')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Medical forms can be opened"
  on storage.objects for select to authenticated
  using (bucket_id = 'medical-forms');

create policy "Members replay their own sessions"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'session-recordings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- New accounts ---------------------------------------------------------

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Credits and usage ----------------------------------------------------

-- Tops up a member after a purchase. The reference keeps a payment from counting twice.
create function public.add_credits(p_member uuid, p_amount integer, p_reference text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into credit_ledger (reference, member_id, amount)
  values (p_reference, p_member, p_amount)
  on conflict (reference) do nothing;

  if found then
    update profiles set credits = credits + p_amount where id = p_member;
  end if;
end;
$$;

-- Uses a free turn for today, or a credit once the free ones are gone.
create function public.consume_ai_turn(p_member uuid, p_daily_free integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_used integer;
begin
  insert into ai_usage (member_id, day, used)
  values (p_member, current_date, 1)
  on conflict (member_id, day) do update set used = ai_usage.used + 1
  returning used into v_used;

  if v_used <= p_daily_free then
    return true;
  end if;

  update profiles set credits = credits - 1 where id = p_member and credits > 0;
  return found;
end;
$$;

revoke execute on function public.consume_ai_turn(uuid, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_turn(uuid, integer) to service_role;

-- Joining a club with the code on the flyer.
create function public.join_club(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_club uuid;
  v_member uuid := auth.uid();
begin
  if v_member is null then
    raise exception 'Sign in to join a club';
  end if;

  select id into v_club from clubs where invite_code = p_code;
  if v_club is null then
    raise exception 'That code does not match a club';
  end if;

  insert into club_members (club_id, member_id)
  values (v_club, v_member)
  on conflict do nothing;

  return v_club;
end;
$$;

-- Views ----------------------------------------------------------------

-- What a coach reads before a call.
create view public.member_progress as
  select p.id as member_id, p.full_name, p.goal, c.week_of, c.distance_km, c.mood, c.notes
  from public.profiles p
  join public.check_ins c on c.member_id = p.id;

-- The weeks behind the charts on the dashboard.
create view public.my_training_weeks
  with (security_invoker = true) as
  select member_id, week_of, distance_km, mood
  from public.check_ins;
