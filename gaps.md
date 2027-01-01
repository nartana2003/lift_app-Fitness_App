# Known gaps

Found in the 22 December 2026 check. Items 1 to 3 were rechecked by reading the code on 30 December 2026, and all three are still there. Remove an item when it is fixed.

## Fix first

1. **Ticking an empty set counts it, then doesn't save it.** The Finish box counts every ticked set, but saving drops sets with no reps, time or distance. Code: `lift/app/workout/page.tsx` (`doneSets`) and `lift/lib/workout.ts` (the save filter).
2. **There is no way to delete your account.** Apple and Google both require this for apps on their stores that let people create an account.
3. **You can't change your password while signed in.** The only way is the reset email from the login page.

## Not finished or not tested

- **Coach is still in beta**, open only to invited accounts.
