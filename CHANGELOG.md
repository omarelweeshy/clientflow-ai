# Changelog

## 2026-12-31

### Email
- The mail server's certificate is now checked. Before, the password could have gone to anyone answering in its place.
- A refused message, a wrong password or a server that cannot be reached is marked as failed and can be retried. Before, all of them were marked as uncertain, and nothing in the dashboard could clear that.
- An uncertain delivery now asks you on the lead page: **It was sent** or **It was not sent**.
- Port 465 works. Emails carry a date.
- Arabic replies no longer get the stop link twice after a retry.
- The opt-out page follows the language of the enquiry, works on phones, and explains a wrong or old link.

### Leads and follow-ups
- Taking back a pause, or a reply ticked by mistake, brings the follow-ups back. An opt-out never does.
- A follow-up approved late keeps its distance from the next one. Before, both could go out on the same day.
- A late delivery report no longer reopens a lead that was won or lost.
- The approval queue leaves out drafts that cannot be sent, such as those of booked or opted-out leads.
- Characters nobody types, such as NUL, no longer crash the enquiry form's endpoint.
- Phone numbers typed with Arabic digits are stored with normal ones, so duplicates are found.
- Urgent words are recognised in Arabic too.

### Scoring
- "Country not given" and "Country not on your list" were the wrong way round. The form now asks for the country.
- The points shown for each rule add up to the score, whatever the weights are.
- An empty booking link stays empty. Before, high scores were sent to Cal.com's own home page.

### Dashboard
- Settings: spaces and commas can be typed in the services and countries.
- The lead page shows the phone, website, country and preferred contact, and puts the reply above the timeline.
- A server that is down says so, instead of asking you to sign in again. Error messages read like sentences.
- Phones: automation runs are cards with the Retry button in view.
- Darker text, nothing under 12 px, page titles, and a check of 36 views for accessibility problems in CI.

### Browser demo
- Scores and replies exactly like the real app. Both are tested against `examples/scoring-cases.json`.
- The pasted-message reader understands more names, companies, dates and Egyptian Arabic, and no longer takes "Sorry" for a name or an invoice number for a phone.

### Setup
- The start scripts publish all six n8n workflows. Maintenance was missing.
- `configure.py` creates its secret files readable by you only, and the restore check waits for the real server.
- Updated FastAPI, Starlette, Uvicorn, SQLAlchemy, Psycopg, Pydantic, HTTPX, Alembic, React, Playwright and the lint tools.
