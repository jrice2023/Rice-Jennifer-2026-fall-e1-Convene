# Convene

Convene is a website for discovering family-friendly community events on Cape Cod. Anyone can browse events by town and date. Signed-in users can save events, get notified when a saved event changes or is cancelled, and submit new events, either by typing them in or by uploading a flyer and letting AI fill in the form. Administrators review submissions before they go live.

**Live site:** https://important-store-285276.framer.app

## How it's built

Convene has two parts that work together:

| Part | What it does |
|---|---|
| **Framer** (design and CMS) | The website itself: pages, components and the CMS that holds every published event, organizer and tag. Event lists, filters, the Featured section and event pages all read from the CMS. |
| **Convex** (backend) | Everything tied to a person or a workflow: accounts and admin roles, saved events, event submissions and their review, edit and cancellation requests, AI flyer reading, and change notifications. |

The two connect in both directions:

- **Convex → Framer:** when an admin approves a submission (or an edit or cancellation), a Convex action writes the event into the Framer CMS through the Framer Server API and republishes the site.
- **Framer → Convex:** every 15 minutes Convex compares the published CMS with its last snapshot. Changes to saved events become notifications.

The Framer design can't be stored in Git, so this repository holds the Convex backend and a copy of the site's code files (the components and overrides that connect Framer to Convex).

## Features

- **Accounts:** sign up, sign in, password reset by emailed code (Convex Auth with Resend).
- **Saved events:** save and unsave from any event, with Upcoming and Past tabs.
- **Multi-day events:** one event can run on several dates. Lists show the next date that's still on.
- **Event status:** events can be Scheduled, Changed or Cancelled. Cancelled events move to the Past section.
- **Notifications:** people who saved an event are told when its date, time, place or status changes.
- **Submit an event:** manual entry or **Add with AI**, which reads an uploaded flyer with Anthropic's Claude and prefills the form for the user to review.
- **Admin review:** approve or decline submissions, and organizers' edit and cancellation requests.

## Repository structure

```
convex/            Convex backend (database schema, queries, mutations, actions)
  schema.ts          Database tables
  auth.ts            Sign-up, sign-in and password reset
  savedEvents.ts     Save / unsave events
  submissions.ts     Event submissions, edit and cancel requests, admin review
  framerPublish.ts   Writes approved events into the Framer CMS and publishes
  occurrences.ts     Dates of multi-day events
  eventSync.ts       Detects changes to published events
  notifications.ts   Notifications for saved events
  aiFlyer.ts         Flyer uploads and AI reading progress
  aiExtract.ts       Calls Claude to read a flyer
  aiPrompt.ts        The extraction prompt and response format
  aiFixtures.ts      Recorded AI responses for demos (admins only)
  crons.ts           Scheduled jobs
framer/            Copies of the Framer site's code files
  Convex/            Components that talk to Convex (account, submissions,
                     flyer assistant, notifications, multi-day dates)
  Overrides/         Overrides for saving and related/past events
  Filters/           Date range filter
  Utilities/         Keeps "today" current for date filters
```

The files in `framer/` are copies. The live versions are edited in the Framer project, so copy them again after changing them in Framer.

## Running the backend

Requirements: Node.js 22 and a Convex account.

```bash
npm install
npx convex dev          # sign in, link a deployment, and watch for changes
```

Set these environment variables in the Convex dashboard (never in this repository):

| Variable | Used for |
|---|---|
| `FRAMER_API_KEY` | Framer Server API key, to add events to the CMS and publish |
| `FRAMER_PROJECT_URL` | The Framer project's URL |
| `ANTHROPIC_API_KEY` | Claude, for reading flyers |
| `AUTH_RESEND_KEY` | Resend, for password-reset emails |
| `AUTH_EMAIL_FROM` | The sender address for those emails |
| `JWT_PRIVATE_KEY`, `JWKS`, `SITE_URL` | Convex Auth (set up with `npx @convex-dev/auth`) |

To make an account an administrator:

```bash
npx convex run admin:setAdmin '{"email":"someone@example.com","isAdmin":true}'
```

## Built with

[Framer](https://www.framer.com) · [Convex](https://www.convex.dev) · [Convex Auth](https://labs.convex.dev/auth) · [Anthropic Claude](https://www.anthropic.com) · [Resend](https://resend.com)
