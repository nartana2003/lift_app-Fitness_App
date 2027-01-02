# Finish the Sentry setup

Sentry organisation: `natiyers-organisation`. Project: `lift`.

## 1. Turn on GitHub issues for new errors

The daily job (`.github/workflows/sentry-issues.yml`) does nothing until the token exists.

1. In Sentry, open your account's Personal Tokens page and create a token with only the "Issue & Event: Read" permission.
2. In GitHub, open the repo's Settings, then Secrets and variables, then Actions.
3. Add a new repository secret named `SENTRY_READ_TOKEN` with the token as its value.

The repo is public, so the issues this job opens are public. They show the error type, the page or route and code locations.

The first run also opens an issue for the test error `LIFT-1` unless you resolve it in Sentry first.

To have an error fixed, add the `auto-fix` label to its issue.

## 2. Make error locations readable

1. In Sentry, create an organisation auth token for source map uploads.
2. In Vercel, project `lift_app`, add these environment variables and redeploy:
   - `SENTRY_AUTH_TOKEN`: the token
   - `SENTRY_ORG`: `natiyers-organisation`
   - `SENTRY_PROJECT`: `lift`

## 3. Stop storing IP addresses

In Sentry, open the `lift` project's Security & Privacy settings and turn on "Prevent Storing of IP Addresses".

## 4. Check that alert emails arrive

Look for a Sentry email about `LIFT-1` at your account address, including in spam.

Never paste any token into a chat or commit it to the repo.
