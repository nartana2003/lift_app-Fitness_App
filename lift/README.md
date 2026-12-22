This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Gym-day reminders

A Supabase timer calls the app every 5 minutes. It sends the gym-day reminders, and the summary notifications on Sundays and on the last day of the month at 8 pm. To set it up:

1. Apply `supabase/migrations/0011_reminder_timer.sql` and deploy the app.
2. After the deploy, run this once in the Supabase SQL editor with your own values. `cron_secret` is the `CRON_SECRET` already set on Vercel.

```sql
select vault.create_secret('https://your-app.vercel.app', 'app_url');
select vault.create_secret('your-cron-secret', 'cron_secret');
```

If a value changes later: `select vault.update_secret((select id from vault.secrets where name = 'cron_secret'), 'new-value');`

To check it, wait 5 minutes and run this. `status_code` should be 200.

```sql
select created, status_code, content, error_msg from net._http_response order by created desc limit 5;
```

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
