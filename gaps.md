# Known gaps

Found in the 22 December 2026 check. Items 1 to 5 were rechecked by reading the code on 30 December 2026, and all five are still there. Remove an item when it is fixed.

## Fix first

1. **Ticking an empty set counts it, then doesn't save it.** The Finish box counts every ticked set, but saving drops sets with no reps, time or distance. Code: `lift/app/workout/page.tsx` (`doneSets`) and `lift/lib/workout.ts` (the save filter).
2. **There is no way to delete your account.** Apple and Google both require this for apps on their stores that let people create an account.
3. **You can't change your password while signed in.** The only way is the reset email from the login page.
4. **You can't add a missed set or exercise to a past workout.** Edit only changes the values of sets already logged. Code: `lift/app/(tabs)/history/[id]/page.tsx`.

## Smaller

5. **Two leftovers around backup.** The Photos tab still says "Cloud backup comes with the online setup", but photos already sync when signed in (`lift/components/progress/PhotosTab.tsx`). The backup file screen (`lift/components/DataBackup.tsx`) is built but not shown in Profile.

## Not finished or not tested

- **Coach is still in beta**, open only to invited accounts.
- **Fix it on food** still needs a try with the real AI.
