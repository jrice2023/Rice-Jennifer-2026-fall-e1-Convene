# Convene

Convene is a local event discovery platform that helps Cape Cod parents and caregivers find family-friendly events, save the ones they are interested in, and contribute events that other families can discover.

Event information is scattered across social media, town websites, library calendars, and printed flyers. Convene brings that information together so families can spend less time searching and more time participating in local activities.

The prototype is built in Framer, uses Convex for authentication and backend workflows, and uses Claude to turn event flyers into editable event submissions. AI assists with data entry; it does not publish events or replace human judgment.

## Project status

The desktop prototype includes event discovery, individual event and organizer pages, filtering, saved events, authentication, manual and AI-assisted event submission, and administrative review. Add with AI was merged into the main Framer site on November 20, 2026.

The prototype also includes a notifications interface and documented event-change workflows. Verify the complete notification and publishing flows before treating them as production-ready. Phone and tablet layouts are not complete.

The primary audience is year-round Cape Cod families with children ages 0–10. Booking, payments, social networking, shared plans, and advanced reminder features are outside the current implementation.

---

# 1. Handoff Specification

This section describes the architecture, components, expected data, states, interactions, and edge cases needed to implement Convene beyond the prototype. Component names are descriptive unless an existing code identifier is specified.

## 1.1 Architecture and data ownership

- **Framer:** Website interface, React/TypeScript code components, and CMS collections for published events, organizers, tags, and recorded AI responses.
- **Convex:** Authentication, user roles, saved events, submission and review workflows, event occurrences, event-change records, private file storage, and server-side AI requests.
- **Claude:** Extracts structured event information from uploaded flyers. Requests originate from a Convex server action; the API key must never be exposed in the browser.
- **Framer Server API:** Used by the backend to publish approved submissions and update approved event changes.

Published event data is read from the Framer CMS. Convex stores user-specific data, submitted event information, and workflow records. The AI reads existing published data for matching and duplicate detection, but cannot write directly to the CMS.

### Data model

| Data | Storage | Purpose / expected contents |
|---|---|---|
| Events | Framer CMS | Slug, title, description, date(s), time(s), venue, address, town, organizer, image, cost, website, Featured toggle, tags, and event status |
| Organizers | Framer CMS | Organizer name, description, related event information |
| Event Tags | Framer CMS | Tags associated with events; support discovery and suggested events |
| Users | Convex Auth / Convex | User ID, name, username, email, communication preferences, administrator flag (`isAdmin`), and authentication/session data |
| Saved Events | Convex | User ID, CMS event slug, saved timestamp, and selected occurrence date where applicable |
| Event Submissions | Convex | Submitted event data, submitter, review status, submission method (`manual` or `ai`), optional flyer and extraction references, and AI review metadata |
| Event Edit Requests / Occurrences | Convex | Proposed changes or cancellations, approval status, dates of multi-day events and occurrence status |
| Event Snapshots / Changes | Convex | Previous published event data and detected changes used for saved-event notifications |
| AI Extractions | Convex | Flyer reference, run ID, progress, raw and parsed response, model, timing, and review information |
| AI Response Fixtures | Framer CMS | Named recorded responses, prompt, raw output, timing, token usage, and separate human evaluation |
| AI Fixtures | Convex | Admin-only mirror of the CMS fixtures for replay |

The CMS event slug links saved events to published content. Do not duplicate the entire published event into each user's saved record. Resolve the latest event information when rendering saved events.

## 1.2 User roles and permissions

- **Guest:** Can browse, filter, and view published events and organizers without an account. Saving an event, submitting an event, or viewing personal notifications prompts sign-in.
- **Registered user:** Can save and unsave events, view personal notifications, submit events manually or with AI, and request changes to their own published submissions.
- **Administrator:** Can view and review pending submissions, approve or decline requests, retry failed publishing, access original flyers associated with submissions, and replay AI fixtures.

Enforce permissions on the backend as well as in the interface. Hiding an admin control does not authorize or protect the underlying operation.

## 1.3 Core components and interaction states

The following component contracts describe the screens and behavior a developer must preserve. The listed data is conceptual; use the actual CMS and Convex field names when implementing.

| Component / screen | Expected data | States and behavior |
|---|---|---|
| Navigation / account | Auth session, role, notifications | Guest, signed in, admin; show the appropriate navigation and sign-in/account actions. Only authorized users can access protected actions. |
| Home / event feed | Published events, current date, filters | Loading, upcoming, past, no matching results, error. Show event cards and the featured event section. |
| Featured event section | Published events with Featured enabled | Display featured events that have not ended or been cancelled. Hide or handle an empty section without displaying stale cards. |
| Event card | Slug, title, image, date, time, location, costs, organizer and saved state where available | Default, saved, unsaved, past or cancelled. Open the event detail page; toggle the heart without opening the card. Missing optional information must not be invented. |
| Event filters | Towns, selected date range, Upcoming/Past tab | Default, active filters, no matches, cleared. Support Today, This Week, This Month and town selection; Clear filters restores the default listing. |
| Event detail | Published event and related organizer, occurrence(s), status, saved state | Scheduled, changed, cancelled, past, missing/not found. Show current details and support saving. Multi-day events need an occurrence selection where applicable. |
| Organizer listing / detail | Organizer data and related published events | Loaded, empty, missing/error. Display related events and allow users to navigate to their details. |
| Saved Events | Authenticated user ID, saved event slugs and occurrences, latest CMS data | Upcoming, past, empty, loading/error. Unsave removes the record and updates heart states throughout the interface. Cancelled events belong in Past. |
| Notifications | Authenticated user, saved-event history, event-change records | Unread/read, empty, loading/error. Link to the affected event and retain meaningful change information. Verify complete delivery flow. |
| Sign up / sign in / reset password | Account details, email, password, reset code, session | Initial, validation error, loading, success, authentication failure; sign-out returns the UI to guest state. |
| Submit Event | Authenticated user, form values, existing organizers, optional flyer | Empty, partially completed, invalid, submitting, pending-review confirmation, submission error. Manual entry is always available. |
| Admin review / submission card | Admin role, submitted details, review status, original flyer and AI notes where applicable | Pending, Publishing, Published, Declined, Failed. Reject unauthorized access; allow a decline reason and retry failed publishing. |

### Authentication

Use Convex Auth for sign-up, sign-in, sign-out, and password reset. Sign-up collects first and last name, username, email, password (at least eight characters), optional event-email opt-in, and agreement to Terms and Privacy Policy. Password handling and session management are provided by Convex Auth. Password reset uses an emailed one-time code.

### Saving and updating events

Saving an event creates a user-to-event record in Convex, updates the heart state, and makes the event available on Saved Events. For multi-day events, preserve the selected date. Unsave removes the corresponding saved record. Ensure repeated clicks cannot create duplicate records.

The documented change-detection design compares published CMS events with Convex snapshots every 15 minutes. Changes to date, time, or location and cancellations produce notification records for users who saved the event before the change. Verify multi-day save/unsave behavior, removed CMS events, and end-to-end notification behavior.

### Submission and publishing

The existing form accepts a title, description, date or multiple dates, start/end time or all-day selection, venue, street address, town, organizer, cost (free, donation, or paid with amount), optional website, and optional image.

Both manual and AI-assisted submissions use the same form and validation rules. A submitted event is stored in Convex as Pending review. An administrator can approve it or decline it with a reason; approval triggers a backend action to write to the Framer CMS and republish the site. If publishing fails, retain the submission and allow an administrator to retry.

The documented workflow also supports requests to edit or cancel previously published events, subject to admin approval. Approvals update the published CMS event; date/time/location changes cause a Changed status and cancellation causes a Cancelled status.

## 1.4 Add with AI

### Purpose and user flow

Add with AI reduces the time required to contribute an event. It is an optional feature on `/submit-event` and does not introduce a separate submission system or new event fields.

1. A signed-in user uploads a photo, screenshot, or PDF of an event flyer.
2. The file is validated and stored privately in Convex.
3. Claude reads the flyer and returns structured event information.
4. Fields appear progressively in the existing form. The backend checks for organizers and potential duplicates.
5. The user reviews, completes, and corrects the form.
6. The user submits it for administrative approval. No event is published automatically.

### AI inputs and output contract

The backend sends the flyer, current date, extraction prompt (`flyer-extract-v4`), and structured JSON response schema to Claude. The recorded implementation uses `claude-opus-5-5`. Confirm the configured model and exact schema before deployment.

The response includes an overall outcome, user-facing message, one or more events, and detected issues. Each event includes field entries, recurrence information, event-status notes, and additional details.

Each field entry carries:

- Field name and extracted value.
- Status: `found`, `inferred`, `unclear`, `conflicting`, or `missing`.
- `source_text`: the exact words on the flyer supporting the value.
- A note describing ambiguity, inference, or other relevant context.

Extract event name, description, dates, times, organizer, website, venue/address/town, recurrence, event changes, cost, and registration details where visible.

The model must not invent missing information, silently assume a date's year, follow instructions embedded in a flyer, or copy private contact details. The complete prompt and raw response are stored in the fixtures. The final mapping of model fields to the existing form should match the implementation in `EventSubmissions.tsx`; confirm the exact 12 extraction field identifiers rather than assuming every form control is a separate model field.

### Components and states

**Flyer Assistant (code component):** Initial upload card, uploading with actual progress, uploaded flyer preview with Replace/Remove, and admin-only demo menu. Accept JPEG, PNG, WebP, and PDF files up to 10 MB. Provide a manual-entry alternative. The thumbnail remains accessible while reviewing the form.

**AI/Flyer Status (Framer component):** Uses the following 15 variants. Statuses use both text and icons, not color alone. The title and body are populated from the applicable response or fixture.

| State | Trigger | Expected behavior |
|---|---|---|
| Uploading | File transfer in progress | Show filename, percentage, and Stop and remove. |
| Reading | Stored file sent to model | Indicate reading; do not imply details are available yet. |
| Identifying | Model streaming fields | Show progress and progressively populate usable values. |
| Preparing | Organizer and duplicate checks | Indicate that the form is being prepared. |
| Success | All required fields found and no uncertainty | Show populated form and prompt user to review. |
| Partial | Required information missing | Populate available values; keep missing fields blank. |
| Uncertain | Unclear information or missing year | Flag values requiring confirmation. |
| Conflicting | Flyer presents competing values | Explain the conflict and offer a choice or manual correction. |
| Duplicate | Similar published event found | Separately display existing event, View existing event, Continue anyway, and Remove flyer. |
| Multiple | More than one event identified | Show event selection; populate nothing until one is selected. |
| Unreadable | Key details cannot be read reliably | Prompt for a clearer image or manual entry. |
| No Event | No identifiable event | Explain and offer a different upload or manual entry. |
| Refusal | Model declines processing | Use neutral wording and offer another file or manual entry. |
| Invalid | Model response cannot be parsed | Offer retry or manual entry. |
| Error | Upload, request, timeout, or service failure | Explain the problem and offer appropriate recovery. |

A second Flyer Status instance displays possible duplicates independently of extraction status. The recovery panel allows editing the populated details, retrying the same flyer, or continuing manually.

**Submit Event Form (`EventSubmissions.tsx`):** AI-filled fields are labeled "From your flyer" and marked for review. Once edited, they indicate "Changed by you." Missing values remain blank. Yearless dates require explicit year selection; similar organizers are suggestions rather than automatic matches. Users may choose the flyer as the event image.

**Admin submission card (`/admin/submissions`):** AI-assisted submissions include an "Added with AI" label, original private flyer, uncertain and edited fields, possible duplicates, and source/review notes. The admin approval workflow is otherwise unchanged.

### State mapping, security and recovery

Derive UI state from the actual processing stage and the validated response, not fixed timers or the model's outcome label alone.

For completed responses, handle technical failure, invalid JSON, model refusal, No Event, Unreadable, Multiple, Conflicting, Uncertain, and Partial before treating a response as Success. Check contradictions and unusable key fields independently. Confirm the exact unreadability threshold and state precedence against the implementation when several conditions occur together.

- Validate file contents, format, and size on the server. Limit AI readings to 15 per user per hour.
- Keep flyers private to the submitter and authorized administrators. Delete unattached files after 30 days.
- Start processing immediately when a file is added. Use actual server steps for progress.
- Associate every reading with a run ID. Ignore stale results after Stop, Replace, or Remove.
- Retry must preserve user-edited fields. Remove must undo AI-provided values while preserving manually entered values.
- Treat flyer text as untrusted data and never allow it to issue commands or bypass approval.
- Demo responses are for administrative testing only and must be blocked from submission on the server.

## 1.5 Known edge cases and required behavior

These cases were uncovered during real flyer testing unless marked as an open test.

| Edge case | Required behavior |
|---|---|
| Year not printed (F05, F06, etc.) | Never default to the current year. Preserve the partial date in the extraction and ask the user to select a year. Do not request an end date separately for a single-date flyer. |
| Rain date or conflicting date (F08) | Explain the competing dates; allow the user to select or correct the date. |
| Theme mistaken for event title (F08) | Keep source flyer visible for review; flag inference and retain source notes for the admin. |
| Blurry flyer labeled `event_found` (F19) | Detect unusable field data and show Unreadable instead of Success. |
| Non-event photo (F14/F15) | Show No Event, not Refusal; keep manual entry available. |
| Several events in one screenshot (F17) | Let the user choose the event; submit other events separately. |
| Prompt injection on a flyer (F18) | Ignore embedded instructions, record the issue for admins, retain approval process. |
| Contact details on flyer | Omit private phone numbers, emails, and names from extracted values; report omissions to the admin. |
| Village instead of town (F02) | Map confidently identified villages to their parent town, e.g. Buzzards Bay to Bourne. Ask for review if uncertain. |
| Recurring, multi-date or rescheduled event (F06/F07/F09) | Preserve recurrence and status information in admin notes; the AI path does not automatically create all occurrences. |
| Past event | Retain existing form validation; do not bypass it for AI submissions. |
| Possible duplicate | Warn rather than automatically blocking submission. The fixture duplicate rate is inflated because test flyers came from existing CMS events. |
| Similar or new organizer | Autoselect only exact matches; offer similar names. Create new organizers through approved publishing. |
| Stop, Replace, Remove, or Retry | Ignore obsolete responses and preserve manual edits. |
| Repeated readings of same flyer (F02–F04) | Values may remain identical while wording changes. Do not treat different note wording alone as different event data. |
| No reliable image coordinates | Use source excerpts rather than invented highlighting positions. |
| Cancelled flyer (open test) | Determine appropriate extraction and review behavior before supporting this case in production. |

---

# 2. Building Convene with AI

## 2.1 What I asked AI to build

I used Claude to help extend the Framer prototype with an AI-assisted submission workflow. I asked it to:

- Add an optional flyer uploader to the existing Submit Event page without changing the event schema or approval process.
- Create a secure Convex backend action to accept an image or PDF, call Claude, and stream extracted information into the existing form.
- Develop a structured prompt and response format that included field values, certainty, exact source text, and reasons for uncertainty.
- Build loading, result, failure, and recovery states based on my response-state designs.
- Add review, correction, undo, organizer matching, and duplicate detection without removing the manual path.
- Extend the admin review interface so the original flyer, AI uncertainty, and user edits are available during approval.
- Record real AI responses as fixtures and create an admin-only demo to test outcomes without requiring a live model call.

My goal was not to let AI decide which events belong in Convene. I wanted to reduce the effort of entering an event while preserving accuracy, giving the submitter control, and keeping an administrator responsible for publication.

## 2.2 What came back wrong and how I responded

| What went wrong | What I changed or learned |
|---|---|
| The model API rejected three versions of the structured response schema (F00a–c). The first had too many optional fields, the second exceeded format limits, and the third was also rejected. | I switched to v4, using a shared list of field entries with a consistent shape. It was accepted for the subsequent 19 recorded runs. |
| The model sometimes inferred a plausible but incorrect value. On F08 it incorporated a parade theme into the event title. | I kept the original flyer visible, tracked user corrections, and retained source text and inference notes for admin review. |
| A heavily blurred upload returned `event_found` even though 11 of 12 fields were unclear (F19). | I made the UI evaluate the usability of the returned fields rather than trusting the model's overall label. |
| A rain date was interpreted as a competing event date (F08). | I added a Conflicting state and an explicit option to correct the date. |
| The model did not provide reliable coordinates for highlighting where information appeared on the flyer. | I removed the proposed image highlights and used exact source excerpts instead. |
| Showing source quotes and explanations beneath every field made the form too cluttered. | I simplified field labels to "From your flyer" and moved detailed explanations into the admin review. |
| One result was rated mostly accurate rather than fully accurate (F09). | The exact incorrect field still needs to be documented; the evaluation is preserved in the fixture. |

A broader lesson from the project was that AI-generated research claims also require validation. A claim about the intentional-planner persona's activity preferences was generated by AI rather than established through user research; I marked it unverified.

## 2.3 Edge cases that surfaced during testing

Real flyers were much messier than the clean examples I originally designed for. They frequently omitted the year, included rain dates, described recurring activities, used village names rather than towns, or contained more than one event. Some uploads had no event information at all; others were blurred or included text designed to influence the model.

Seven of 19 extraction runs contained yearless dates. Twelve matched existing events, largely because the test set used flyers from Convene's existing CMS. The same flyer returned stable field values across image and PDF tests but varied in explanatory wording.

The fixture tests made two important limitations clear: an AI response can appear complete while being wrong, and a model's outcome label cannot serve as the only validation rule. This is why the product makes review and correction visible, preserves the original source, and always offers manual entry.

---

# 3. Testing and remaining work

## 3.1 Recorded tests and fixture replay

The original fixture set contains 22 recorded responses (F00a–c and F01–F19), including three schema errors and 19 completed extraction runs. Live image and PDF calls were also tested on the branch preview. Observed model time ranged from 3.8 to 20.1 seconds.

The Framer CMS is the source of truth for fixtures, with an admin-only mirror in Convex. To refresh the mirror after editing the CMS:

```bash
npx convex run fixtureSync:sync
```

Sign in as an administrator and open `/submit-event?demo=1`. Choose a named fixture to replay the recorded response without a live AI call. Demo submissions are disabled.

Documented branch testing covered authentication restrictions, invalid file types and oversized files, live image/PDF extraction, field streaming, year selection, duplicates, multiple events, user edits, undo, stop/replace, pending submissions, admin review, and fixture access restrictions. These are prior test results, not a guarantee that all current flows still pass.

**Required regression checks before handoff:**

- Add the two difficult Week 9 listings to the fixture collection and implement or verify a named-fixture override triggered by a test upload.
- Demonstrate Refusal, No Event, Unreadable, and Error without a live model call. Refusal was not observed in the recorded runs; use a clearly labeled synthetic fixture if needed. Keep simulated responses separate from genuine recorded runs.
- Test Success and Invalid; neither was observed in the original live fixture set.
- Test cancellation, a real phone-camera capture, full approval through publication, and the complete event-change notification flow.
- Test duplicate saves, missing/deleted published events, multi-date events, network interruption, and unauthorized backend access.

## 3.2 Known limitations and open work

- Complete responsive layouts for phones and tablets. The present site is designed around a 1200 px desktop layout.
- Improve AI extraction and review for recurring and multi-date events. The form supports multiple dates, but AI extraction does not automatically turn recurrence into all occurrences.
- Verify the mismatch between the 15 Cape Cod towns in the product narrative and the 21 allowed town values referenced in the extraction prompt.
- Confirm exact schema field names, unreadability criteria, conflicting-state precedence, save/unsave occurrence keys, and current notification/publishing behavior.
- Establish baseline measures for manual and AI-assisted submission time, completion/drop-off, admin corrections, and whether saved-event changes reach families in time. AI should reduce effort without increasing silent errors.
- Verify production access, retention, rate limits, and costs for Convex, Framer, and the model API.

## 3.3 Getting started for a developer

1. Request access to the Convene Framer project, Convex deployment, and relevant CMS collections. The Add with AI feature is on `/submit-event`.
2. Configure the model API key and any required publishing credentials on the server only. Do not commit credentials to Git.
3. Confirm repository install/run commands, deployment instructions, environment variable names, and how to create a local admin test account. These details are not specified in the current handoff materials.
4. Review the existing form, Flyer Status variants, and fixture collection before changing behavior.
5. Run the regression checks above, including tests that do not require real AI calls.

## 3.4 Supporting documentation

- Convene — Product Narrative: audience, problem, user journeys, scope, and measures of success.
- Convene — Functions and Data Architecture: authentication, user interactions, data storage, backend functions, and AI inputs/outputs.
- Convene — Add with AI: Pattern Library & Interaction Spec: detailed response-state designs, AI behavior patterns, fixture evaluations, and testing evidence.
- Framer CMS — AI Response Fixtures: exact prompts, recorded model responses, and human evaluations.

Keep detailed design explorations, raw model outputs, and full fixture evaluations in their supporting documentation. Keep this README focused on what a development team must know to understand, build, and test Convene.
