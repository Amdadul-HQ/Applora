# Applora feasibility report

Research date: 23 October 2026. Each feature you asked for is rated, with the way Applora builds it.

| Feature | Possible? | How Applora does it |
|---|---|---|
| User enters wanted job roles | Yes | Roles with keywords, location, remote preference and minimum salary. |
| Find hiring posts on Google | Yes, through a paid data provider | Google has no official jobs API. Applora uses SerpApi's Google Jobs engine and JSearch, both of which read Google for Jobs. Google for Jobs already includes postings from LinkedIn, Indeed, Glassdoor and company career pages. |
| Salary package details | Partly | Shown when the employer posts it. Otherwise Adzuna's salary estimate is shown, clearly labelled "estimated". Many postings never state pay. |
| Connect LinkedIn | Sign-in only | LinkedIn gives third parties no job-search API. Only profile, email and posting to the user's own feed are open. Scraping breaks LinkedIn's terms and gets accounts banned. LinkedIn jobs still arrive through Google for Jobs. |
| Connect Facebook | No automatic reading | Meta removed the Groups API in April 2024. No official API can read group posts. Applora offers "Import a post": the user pastes a Facebook post or link and AI turns it into a job. |
| Connect Instagram | Very limited | Hashtag search needs a Business account linked to a Facebook Page, Meta App Review, and allows 30 hashtags per week. Not worth building for v1. The paste import covers Instagram posts too. |
| Connect X (Twitter) | Yes, costs money | Since February 2026 X charges per request, about $0.005 per post read, with 7-day search. Applora connects X with OAuth and searches posts like "hiring <role>". The SaaS owner pays the X bill. |
| AI company research (paid feature) | Yes | Claude with web search writes a report: overview, news, culture, pay, risks and a fit recommendation. It is limited to the Pro plan and cached for 30 days per company. |
| Upload multiple CVs per role | Yes | PDF or DOCX upload, text extracted for matching, each CV linked to one or more roles. |
| Apply from the user's own email | Yes | Gmail (OAuth, `gmail.send`), Outlook (Microsoft Graph `Mail.Send`) or any SMTP mailbox. `gmail.send` is a "sensitive" Google scope: it needs Google's app verification before public launch, but not the paid CASA security audit. |
| Automated applying | Yes, for email applications | A rule per role: minimum match score, daily limit, chosen CV and mailbox. Drafts wait for approval by default. Filling in Workday, Greenhouse or LinkedIn Easy Apply forms with bots breaks their terms and hits CAPTCHAs, so Applora only auto-applies where the posting gives an email address, and opens the apply link otherwise. |
| Paid plans | Yes | Stripe Checkout, customer portal and webhooks. Free and Pro plans with enforced limits. |

## Costs you will carry as the SaaS owner

| Service | Free tier | Paid |
|---|---|---|
| SerpApi (Google Jobs) | 250 searches a month | from $25/month |
| JSearch (OpenWeb Ninja) | 200 requests a month | from $25/month for 10,000 |
| Adzuna | about 250 calls a day; commercial use needs a licence after a 14-day trial | negotiated |
| X API | none | about $0.005 per post read |
| Claude API (`claude-opus-5-5`) | none | $4 per million input tokens, $20 per million output tokens, plus web search fees |

## Legal and deliverability notes

- Auto-sending must stay under mailbox limits. Gmail allows about 500 messages a day for personal accounts. Applora defaults to 20 a day per rule.
- Every application email comes from the user's own address and includes only data the user uploaded.
- Store OAuth tokens and SMTP passwords encrypted. Applora uses AES-256-GCM with a key from the environment.
- Show salary estimates as estimates. Adzuna marks predicted salaries with `salary_is_predicted`.

## Sources

- [SerpApi Google Jobs API](https://serpapi.com/google-jobs-results)
- [Best job APIs 2026, JobsPipe](https://jobspipe.dev/blog/best-jobs-api-2026)
- [JSearch, OpenWeb Ninja](https://www.openwebninja.com/api/jsearch)
- [Adzuna search docs](https://developer.adzuna.com/docs/search)
- [LinkedIn API in 2026, SocialCrawl](https://www.socialcrawl.dev/blog/linkedin-data-api-2026)
- [LinkedIn Jobs API guide, Linked API](https://linkedapi.io/guides/linkedin-jobs-scraper)
- [Meta cuts off Facebook Groups API, TechCrunch](https://techcrunch.com/2024/02/05/meta-cuts-off-third-party-access-to-facebook-groups-leaving-developers-and-customers-in-disarray/)
- [Instagram official APIs reference, April 2026](https://gist.github.com/jameschapman2c/65eff9f54a2d350b17a6ce5127b9fe42)
- [X API pricing 2026, Outstand](https://www.outstand.so/blog/x-api-pricing)
- [Gmail scopes and CASA, Nylas](https://developer.nylas.com/docs/provider-guides/google/google-verification-security-assessment-guide/)
