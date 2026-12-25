# Double opt-in newsletter signup on Catalyst by Zoho

Newsletter signup for a static website on Catalyst by Zoho: a form endpoint, a confirmation email, an unsubscribe link and a CSV export of the confirmed addresses for your own mailing tool.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

**It does not send newsletters.** It collects addresses whose owners said yes twice, and lets them leave again.

- An address is confirmed only when somebody opens the link and presses the button. Mail scanners and link previews that open the link confirm nothing.
- The form gives the same answer for every address, so nobody can find out who is on your list.
- By default this app sends at most 3 emails per address and day, also when many requests arrive at once.
- The table shows when, on which site and to which words somebody agreed.
- Works with a plain HTML form. Your site needs no JavaScript.
- Email is off until you switch it on.

```
your site                      Catalyst
  form  -- POST /signup ---->  newsletter      Advanced I/O function, Node 24
                                 SendSlots       Data Store: email limits
                                 Signups         Data Store: requests, token hashes
inbox  <-- link --------------   Mail
  GET /confirm                 page with a button, changes nothing
  POST /confirm ------------>    SignupEvents    Data Store: confirmed, ended
you  -- GET confirmed.csv -->  needs your owner key
```

## Status

**It has not sent a real email.** Email was off in all tests, and the text of the email was read through the owner key.

- **Run live on Catalyst** on 25 December 2026, in the Development environment, with made-up addresses. The numbers are in [RESULTS.md](RESULTS.md):
  - Opening a confirm or unsubscribe link changed nothing. The button did, also in a real browser.
  - 20 signups for one address at once made 3 requests, which is the limit of this app.
  - Confirm and unsubscribe at the same moment, 30 times: the address was never on the list afterwards.
  - An export of 2,000 addresses was complete.
- **Tested locally** with 31 automated tests. They run the real function and the real `@zcatalyst` packages against a small fake of the Catalyst API (`dev/fake-catalyst.js`).
- **Not tested:** sending through Catalyst Mail, the links as they arrive in a real inbox, the cron for the cleanup, and one-click unsubscribe from a real mail program.

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

It prints the address of the example form. Emails appear in the terminal. Data is in memory and is gone when you stop it.

## Set it up yourself

### 1. Tables

Create three tables in Data Store. Tick Is Unique when you create the column: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

`Signups`: one row for each confirmation email

| Column | Type | Settings |
|---|---|---|
| `signup_id` | VarChar, 36 | |
| `confirm_hash` | VarChar, 64 | **Is Unique**, mandatory |
| `unsubscribe_hash` | VarChar, 64 | **Is Unique**, mandatory |
| `email` | VarChar, 254 | |
| `email_hash` | VarChar, 64 | |
| `consent_text` | VarChar, 250 | |
| `source_site` | VarChar, 200 | |
| `requested_ms` | BigInt | UTC, in milliseconds |
| `expires_ms` | BigInt | |

`Signups` uses both unique VarChar columns that a table can have by default. In the test project a third one was refused.

`SignupEvents`: what happened to it

| Column | Type | Settings |
|---|---|---|
| `event_key` | VarChar, 60 | **Is Unique**, mandatory |
| `event_kind` | VarChar, 20 | `confirmed` or `ended` |
| `signup_id` | VarChar, 36 | |
| `email_hash` | VarChar, 64 | |
| `event_ms` | BigInt | |

`SendSlots`: the email limits

| Column | Type | Settings |
|---|---|---|
| `slot_key` | VarChar, 100 | **Is Unique**, mandatory |
| `owner_token` | VarChar, 36 | |
| `slot_ms` | BigInt | |

For all three, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User`. A new table can have Select switched on for that role, and the addresses are in there.

### 2. Your list

Edit `functions/newsletter/newsletter.json`.

- `consentText` is what gets recorded. Show exactly the same words beside the checkbox on your site.
- `allowedOrigins` are your sites, such as `https://www.example.com`, without a path.
- `linkHours`, `emailsPerAddressPerDay` and `signupsPerVisitorPerHour` are limits of this app. Change them as you like.

The function checks the file when it starts, and `npm test` reads it too.

### 3. Settings

```bash
cp functions/newsletter/catalyst-config.example.json functions/newsletter/catalyst-config.json
node -p 'crypto.randomBytes(24).toString("base64url")'   # for OWNER_KEY
node -p 'crypto.randomBytes(32).toString("base64url")'   # for LINK_SECRET
```

| Variable | Value |
|---|---|
| `OWNER_KEY` | A random value of at least 24 characters. Whoever has it can read all addresses |
| `LINK_SECRET` | Another random value of at least 32 characters. Keep a copy: the unsubscribe links in the export come from it |
| `PUBLIC_URL` | `https://YOUR_APP_DOMAIN/server/newsletter`. You see the domain after the first deploy; put it in and deploy again |
| `MAIL_FROM` | The address that sends the emails. [Catalyst needs both the address and its domain to be verified](https://docs.catalyst.zoho.com/en/cloud-scale/help/mail/send-emails/) |
| `SEND_EMAIL` | `false` for now. Only the exact word `true` switches email on |

Git ignores the file. While something is missing, every request answers 500, and the function log names the problem.

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy --only functions:newsletter
```

`init` may reformat `catalyst.json`. The content must stay the same.

### 5. Try it without email

While `SEND_EMAIL` is `false`, the owner key gets you the text of the email in the answer:

```bash
API=https://YOUR_APP_DOMAIN/server/newsletter
curl -H "x-owner-key: YOUR_OWNER_KEY" $API/signup -d 'email=you@example.com' -d 'agree=yes'
```

Open the link from `preview`, press the button and download the export (below). The record of such a signup says `owner test`. `"preview": null` means that the limit for this address is reached for today.

### 6. Your form

Copy the form from [example/index.html](example/index.html) to your site and put your address in `action`. Keep the names of the fields.

### 7. Switch email on

Set `SEND_EMAIL` to `true`, deploy, and sign up with an address of your own. The email must arrive. If it does not, look in the function log. The visitor always gets the normal answer, so the log is the only place that tells you.

### 8. Clean up once a day

`POST /owner/cleanup` deletes used email slots after two days, and requests that nobody confirmed a week after the link expired. Call it from a cron in [Job Scheduling](https://docs.catalyst.zoho.com/en/job-scheduling/help/jobpool/introduction/) with the header `x-owner-key`.

## API

```bash
API=https://YOUR_APP_DOMAIN/server/newsletter
KEY=YOUR_OWNER_KEY

# What the form sends. JSON works too.
curl -H 'Origin: https://www.example.com' $API/signup -d 'email=ann@example.com' -d 'agree=yes'

curl -H "x-owner-key: $KEY" $API/owner/confirmed.csv -o confirmed.csv
curl -H "x-owner-key: $KEY" $API/owner/unsubscribed.csv -o unsubscribed.csv
curl -H "x-owner-key: $KEY" -H 'Content-Type: application/json' $API/owner/record -d '{"email":"ann@example.com"}'
curl -H "x-owner-key: $KEY" -X POST $API/owner/cleanup
```

| Route | Result |
|---|---|
| `POST /signup` | 200 with the same words for every address. 400 for a wrong address or no `agree=yes`, 403 for another site, 429 after too many signups from one connection |
| `GET /confirm?token=...` | a page with a button. It reads and changes nothing |
| `POST /confirm` | confirms. 410 if the link has expired, 404 if it is not valid |
| `GET /unsubscribe?token=...` | a page with a button |
| `POST /unsubscribe` | unsubscribes at once, also when the token is in the address |
| `GET /owner/confirmed.csv` | `email`, `confirmed_at`, `requested_at`, `consent_text`, `source`, `unsubscribe_url` |
| `GET /owner/unsubscribed.csv` | `email`, `unsubscribed_at` |
| `POST /owner/record` | when and how one address agreed |
| `POST /owner/cleanup` | what was deleted |

A browser gets a small page, everything else gets JSON.

## Use it with your mailing tool

1. Download `confirmed.csv` right before you send, and import it. Then import `unsubscribed.csv` as addresses to leave out, or your tool keeps people who left here.
2. Put `unsubscribe_url` into your newsletter as a personal field. The reader opens it without signing in and presses one button.
3. If your tool lets you set the headers `List-Unsubscribe` and `List-Unsubscribe-Post`, use the same link. A mail program then sends the POST itself, and one click is enough ([RFC 8058](https://www.rfc-editor.org/rfc/rfc8058)).

The confirmation email of this app does not carry these headers. `sendMail` in `@zcatalyst/mail` 1.0.0 has no field for headers of your own.

If your tool has its own unsubscribe link, choose one of the two. This app does not learn about people who leave in your tool.

## How it stays right

- **No counter for the emails.** Email 1, 2 and 3 of a day are rows with a unique key. A request must insert one before it sends anything, so requests that arrive together cannot share one. The slot stays used if sending fails.
- **Events, not a status field.** "Confirmed" and "ended" are separate rows. If both arrive at the same moment, "ended" wins. Unsubscribing also ends every older link of that address.
- **Tokens.** The confirmation token is 32 random bytes. The unsubscribe token must be in every export, so it is calculated from a random ID and `LINK_SECRET`. The table holds only hashes of both, so reading it gives nobody a working link.
- **An address that is already on the list** gets an email that says so. The person at the form sees no difference.

Measured on 25 December 2026 in the Development environment, with another example: of 20 overlapping inserts with the same unique value, one succeeded in each of 3 runs. That is an observation, not a guarantee.

## Consent and privacy

This is not legal advice. What counts as consent, what you must be able to show, and how long you may keep it depends on where you and your readers are. Ask somebody who knows.

What the app gives you is a record: the time of the request, the site it came from, the words from `consentText`, the time of the confirmation and the time of leaving. It proves that somebody with access to the inbox pressed the button, not who it was.

- The network address of the visitor is not stored readable. A keyed hash of it counts signups per hour and is deleted by the cleanup.
- It is not anonymous either. Catalyst keeps an access log with network addresses, paths and times (the tokens in the links were not in it), and sets a technical cookie of its own. Say so in your privacy notice.
- Somebody who unsubscribes stays in the tables, as a record and for `unsubscribed.csv`. To erase a person, delete the rows with that `email_hash` from `Signups` and `SignupEvents`. The hash is SHA-256 of the address in lower case.

## Things that can catch you out

- **Changing `LINK_SECRET`.** Links that are already out keep working, because their hashes are stored. The export stops with `secret_changed`, because the links in it would not work. Put the old value back.
- **The words must match.** The app records `consentText`, not what your page really showed. If you change one, change the other, and look at your site after each change.
- **An email can arrive more than once.** The SDK repeats a request after a broken connection, also for mail.
- **The time of the answer can differ a little.** The words are the same for every address, but a new address needs one more database call. Somebody who measures many answers might learn something from that.
- **A page with `Referrer-Policy: no-referrer` is refused.** Browsers then send `Origin: null`.
- **The origin check stops other websites, not scripts.** A script can send any origin. The limits per visitor and per address are what protects strangers from unwanted email. For more, look at throttling in the [API Gateway](https://docs.catalyst.zoho.com/en/cloud-scale/help/api-gateway/key-concepts/) or add a CAPTCHA.
- **Many people behind one connection.** An office or a school shares one network address, so `signupsPerVisitorPerHour` counts them together. The address is the last entry of `x-forwarded-for`, because the caller can write the ones before it.
- **`fetch` instead of a plain form.** The browser hides the answer when your site is not in Authorized Domains with CORS on. Do not add `Access-Control-Allow-Origin` in the code as well.
- **Unusual addresses are refused:** quotes, spaces, letters outside a-z, or a first character that is not a letter or a digit.
- **Large lists.** The export reads all rows in pages of 300. The time that a function may take, [30 seconds by default](https://docs.catalyst.zoho.com/en/serverless/help/functions/advanced-io/), sets the end. An export of 2,000 addresses took less than a second. For a much larger list, read the tables with a job.
- **A deploy replaces the environment variables** with the ones in `catalyst-config.json` (observed on 25 December 2026). Check `SEND_EMAIL` there before each deploy.
- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **`new Datastore(app)` and `new Mail(app)`, always with the app.** Always pass the app to the service class, so calls run with the scope you chose. A test checks it.

## When not to use this

If your mailing tool has a signup form with double opt-in, use that: then one system knows everything. [Zoho Campaigns](https://www.zoho.com/campaigns/) is one such tool. Use this if you want the form, the pages and the data in your own project, or a pattern for confirming an email address.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run
- [catalyst-feed-digest](https://github.com/srinathpasupathi/catalyst-feed-digest): read RSS and Atom feeds and make one digest a day
- [catalyst-form-backend](https://github.com/srinathpasupathi/catalyst-form-backend): receive forms from a static site
- [catalyst-scheduled-reports](https://github.com/srinathpasupathi/catalyst-scheduled-reports): email a daily or weekly report from a table, once per period

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
