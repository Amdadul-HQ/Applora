# Applora

Applora is a SaaS app for job seekers. A user adds the roles they want. Applora finds matching hiring posts, shows the salary, scores each job against the user's CV, researches the company with AI, and applies by email from the user's own mailbox, by hand or automatically.

See [docs/FEASIBILITY.md](docs/FEASIBILITY.md) for what each social network allows and what the data sources cost.

## Features

| Area | What it does |
|---|---|
| Roles | Title, keywords, city or remote, country, minimum salary in any currency |
| Job search | SerpApi Google Jobs, JSearch, Adzuna and X, run on a schedule and on demand, de-duplicated |
| Salary | Posted pay, or Adzuna's estimate marked "EST.", compared with the user's minimum across currencies |
| Matching | A 0–100 score from title, keywords, CV overlap, location and pay, with reasons |
| Social posts | Paste a Facebook, Instagram, LinkedIn or WhatsApp post and AI turns it into a job |
| CVs | Several PDF, DOCX or TXT CVs per user, each linked to roles, text extracted for matching |
| Applying | Draft, edit and send from Gmail, Outlook or SMTP with the right CV attached |
| Replies | SMTP mailboxes can check their inbox over IMAP every 15 minutes. Replies to sent applications show on the application and the dashboard, and move it to "Replied". Only matching emails are stored, and nothing is marked as read |
| Auto-apply (Pro) | Per-role rules with minimum score, daily limit, approval step and AI-written emails |
| AI research (Pro) | Claude with web search writes a company report with a fit verdict and sources |
| Billing | Free and Pro plans, Stripe Checkout, customer portal and webhooks, enforced limits |
| Your own API keys | Users can add AI keys from 12 providers plus SerpApi, JSearch and Adzuna. Each key is tested live before it's saved |

## Architecture

```
frontend/  Next.js 16 (React 19, Tailwind 4). Proxies /api to the backend, so cookies stay first-party.
backend/   Fastify 5 API + BullMQ worker, Drizzle ORM on PostgreSQL, Redis for queues and rate limits.
```

- **API** (`backend/src/server.ts`): sessions in httpOnly cookies, CSRF header check, rate limits, Zod validation.
- **Worker** (`backend/src/worker.ts`): searches due roles every 15 minutes, sends mail, runs research and auto-apply.
- **Security**: OAuth tokens and SMTP passwords are encrypted with AES-256-GCM. Passwords use bcrypt, with emailed one-time reset links. CV uploads are checked by file signature. In production, user-entered SMTP servers can't point at private network addresses.
- **Storage**: CVs go to local disk in development, or to S3 or any S3-compatible store with `STORAGE_DRIVER=s3`.

## Run it locally

You need Node.js 22 or newer (see `.nvmrc`), plus either Docker Desktop (running) or Homebrew.

```bash
./scripts/setup.sh
```

```bash
./scripts/start.sh
```

If another project already uses port 3000 or 4000, pick free ones:

```bash
WEB_PORT=3100 API_PORT=4100 ./scripts/start.sh
```

Then open:

- http://localhost:3000 (or your `WEB_PORT`) and log in as `demo@applora.local` with password `Demo12345`. It is a Pro account with sample jobs, a CV, a demo mailbox, an auto-apply rule and a sample research report.
- http://localhost:8025 to see every email the app sends. Demo mailboxes deliver here, so nothing leaves your computer.

`./scripts/reset-demo.sh` puts the demo account back to its starting state. `npm test` runs the backend tests (they need Postgres, Redis and Mailpit running).

### Checks

| Command | What it does |
|---|---|
| `npm run check` | Everything CI runs: lint, formatting, types and backend tests |
| `npm run lint` / `npm run lint:fix` | ESLint for both apps |
| `npm run format` / `npm run format:check` | Prettier |
| `npm run typecheck` | TypeScript for both apps |
| `npm test` | Backend tests. They reset the `applora_test` database and Redis database 1, so don't run two at once. |

`.github/workflows/ci.yml` runs the same checks, a production dependency audit and a build of both apps on every push to `main` and every pull request.

### Admin page

`/admin` shows users and plans, queue health with retry and remove for failed jobs, grouped server and browser errors, and daily calls on Applora's paid keys. Only admins see it; to everyone else it doesn't exist.

```bash
npm run admin:grant -w backend -- you@example.com
```

Add `--revoke` to take it away, or list admins in `ADMIN_EMAILS`. Every change made there is recorded under Activity.

## Users' own API keys

Each user can add keys on the **API keys** page. A user's own key always takes priority over the platform's key, so that user's usage is billed to them by the provider.

Supported AI providers: Anthropic (Claude), OpenAI (ChatGPT), Google Gemini, GLM (Z.ai or Zhipu), DeepSeek, Mistral, Groq, xAI (Grok), OpenRouter, Qwen, Kimi (Moonshot), and any other OpenAI-compatible API by address. Every key is tested with the provider before it's saved. Most tests only list the key's models and cost nothing; GLM's sends a one-word reply on its free model. The test also finds which models the key can use, and the user can switch model later. A user with several AI keys picks one with "Use for AI".

Company research searches the web live on Claude, OpenAI and Gemini. Other providers write the report from the model's own knowledge, and the report says so.

| Feature | With the user's own key | Without it |
|---|---|---|
| AI research, AI emails, AI post reading | Any plan, up to 300 reports a month | Pro only, using the platform's `ANTHROPIC_API_KEY`, 40 reports a month |
| Job search | That user's key, 50 manual searches a day, searched every few hours | Platform search keys within plan limits |
| Auto-apply | Pro only | Pro only |

Search keys are checked with the provider when saved. SerpApi checks are free; JSearch and Adzuna checks use one request. Keys are stored encrypted with `ENCRYPTION_KEY`, and only the last 4 characters are ever shown. If a provider later rejects a saved key, it's marked "Needs replacing" on that page.

## Facebook job posts

Meta removed app access to groups in April 2024 and keyword search of posts in 2015, so no app can log in as a user and search their groups. Doing that with a bot breaks Meta's terms and gets accounts banned, so Applora doesn't. It offers two ways that stay within Meta's rules:

| Source | How it works | What you need |
|---|---|---|
| Public Pages | Users follow job-board, recruiter and company Pages. The worker reads their new posts every 2 hours on Pro, or 12 on Free. | A Facebook app with Page Public Content Access approved by Meta. Set `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET`. Until approval, Pages are saved and marked "Waiting for Meta". |
| Groups, by email | Users turn on email notifications for group posts and forward them to their personal Applora address. | An inbound mail service posting to `/api/inbound/email` with `x-inbound-secret`. Set `INBOUND_EMAIL_DOMAIN` and `INBOUND_WEBHOOK_SECRET`. |

Every post goes through the same checker. With an AI key it decides whether the post is a real job opening, whether it matches one of the user's roles, and whether it looks like a scam. It also reads the title, company, pay, contact and deadline. Without AI, rules do the same more simply. Posts past their deadline are skipped. Every verdict is shown under "Recently checked posts" on the Connections page.

Jobs from every source now carry a deadline when the post states one. Closed jobs are hidden by default, and auto-apply never applies after a deadline.

## Turning on real data

Add keys to `backend/.env`, then restart `./scripts/start.sh`.

| Feature | Keys | Where to get them |
|---|---|---|
| Google Jobs search | `SERPAPI_KEY` | serpapi.com |
| JSearch | `JSEARCH_API_KEY` | RapidAPI, JSearch by OpenWeb Ninja |
| Adzuna with salary estimates | `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | developer.adzuna.com |
| X hiring posts | `X_BEARER_TOKEN`, or `X_CLIENT_ID` and `X_CLIENT_SECRET` for user login | developer.x.com |
| AI research, emails and post import | `ANTHROPIC_API_KEY` | console.anthropic.com |
| Gmail sending | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud console, Gmail API, scope `gmail.send` |
| Outlook sending | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Microsoft Entra app, scope `Mail.Send` |
| LinkedIn login | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | LinkedIn developer portal |
| Payments | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID` | Stripe dashboard |
| Password reset emails | `SYSTEM_SMTP_URL`, `SYSTEM_MAIL_FROM` | Any transactional mail service with SMTP, such as Postmark, Amazon SES or Resend |

Each OAuth app needs the redirect URI `{APP_URL}/api/oauth/{provider}/callback`, where provider is `google`, `microsoft`, `linkedin` or `x`. The Stripe webhook URL is `{APP_URL}/api/billing/webhook`.

Without Stripe keys, a development server upgrades accounts instantly so you can try Pro features.

## Deploying

- Build images with `backend/Dockerfile` and `frontend/Dockerfile` from the repository root, for example `docker build -f backend/Dockerfile .`.
- Run the backend image twice: once as the API (default command) and once as the worker with `node dist/worker.js`.
- Set `NODE_ENV=production`, `APP_URL` to your public URL, `SYSTEM_SMTP_URL` for password reset emails, a managed Postgres `DATABASE_URL`, a `REDIS_URL`, a new `ENCRYPTION_KEY`, and `STORAGE_DRIVER=s3` with a bucket.
- Point the frontend's `BACKEND_URL` at the API's internal address. Only the frontend needs to be public.
- Before launch, submit the Google OAuth app for verification of the `gmail.send` scope.
- Set `ADMIN_EMAILS` to your own address, and `TRUSTED_PROXY_HOPS` to the number of proxies in front of the API.
- Each user gets `PLATFORM_AI_CALLS_PER_DAY` (120) AI calls and `PLATFORM_SEARCH_CALLS_PER_DAY` (80) search calls a day on your keys; calls on their own keys don't count. Lower these if your bill matters more than heavy users.
- The worker deletes old data once a day: expired sessions, used or expired links after 7 days, checked posts after 90 days, jobs nobody has after 30 days, failed research after 30 days, usage records after 400 days and resolved errors after 90 days.
