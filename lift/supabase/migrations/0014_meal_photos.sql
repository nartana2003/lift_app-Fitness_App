-- Photos of logged meals (lib/offline/mealPhotoSync.ts): a private bucket with
-- the same own-folder rules as progress-photos (0001 and 0002). The path is
-- <user id>/<meal id>.jpg and is kept in meals.photo_path (0013).
--
-- Additive: until this is applied the app keeps the photos on the device and
-- syncs the meals without them.

insert into storage.buckets (id, name, public)
values ('meal-photos', 'meal-photos', false)
on conflict (id) do nothing;

create policy "own meal photos read" on storage.objects for select
  using (bucket_id = 'meal-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own meal photos write" on storage.objects for insert
  with check (bucket_id = 'meal-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own meal photos update" on storage.objects for update
  using (bucket_id = 'meal-photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'meal-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own meal photos delete" on storage.objects for delete
  using (bucket_id = 'meal-photos' and (storage.foldername(name))[1] = auth.uid()::text);
