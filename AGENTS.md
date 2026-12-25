# For coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Double opt-in newsletter signup on Catalyst by Zoho. One Advanced I/O function that also serves the pages behind the links, three Data Store tables, Catalyst Mail. It does not send newsletters.

## Layout

- `functions/newsletter/newsletter.json`: name, consent text, allowed sites, limits
- `functions/newsletter/lib/newsletter.js`: sign up, confirm, unsubscribe, export, cleanup. Start with the comment at the top
- `functions/newsletter/lib/store.js`: the only file with Catalyst SDK calls
- `functions/newsletter/lib/app.js`: routes, owner key, body parsing, error answers
- `functions/newsletter/lib/messages.js`: the words of the emails. `lib/page.js`: the pages. `lib/settings.js`: checks at the start
- `example/index.html`: the form for the user's own site
- `dev/`: fake Catalyst API, table list and local server, never deployed

## Commands

- `npm run setup`: install the function
- `npm test`: 31 tests
- `npm run dev`: local form on `http://127.0.0.1:3000`, emails appear in the terminal
- `catalyst deploy --only functions:newsletter`: ask the user first

## Catalyst facts this code relies on

- Use `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0 and `@zcatalyst/mail` 1.0.0, exact versions, Node 22 or later, stack `node24`. On Node 20 an unpinned install silently gives 0.0.x.
- Do not add `zcatalyst-sdk-node`. It has been [deprecated since 1 October 2026](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Pass `scope` to every `zcAuth.init`, and `app` to every component. Always pass the app to the service class, so calls run with the scope you chose.
- The mail package exports `Mail`. `sendMail` takes `from_email`, `to_email`, `subject`, `content`, `html_mode`, `cc`, `bcc`, `reply_to`, `display_name` and `attachments`. There is no field for headers, so no `List-Unsubscribe` header.
- `executeZCQLQuery` returns rows wrapped as `{ TableName: { ... } }`. Numbers come back as text. By default, a query returns at most 300 rows and takes at most five conditions.
- By default a table takes two unique VarChar columns, and `Signups` uses both. A third was refused with `INVALID_OPERATION`.
- `=` in ZCQL ignores upper and lower case, a unique column does not. Keys here are lower case only, and addresses are looked up by hash.
- Row IDs do not follow the order of the inserts.
- Failed calls reject with a plain object `{ statusCode, code, message }`, not an `Error`. A duplicate is `code: 'DUPLICATE_VALUE'`. `INVALID_ID` can also mean a missing table.
- The SDK repeats a request after a connection error, writes and mail included. So an insert can report a duplicate of itself: compare the random owner token.
- When too many calls run at once, Data Store can answer 429. The store waits and tries again, then the function answers 503.
- `x-forwarded-for`: only the last entry comes from Catalyst.
- `API_KEY` cannot be the name of an environment variable, and `result` cannot be the name of a column.

## Do not change

- `GET /confirm` and `GET /unsubscribe` must change nothing. Mail scanners open links.
- `POST /signup` must give the same answer for new, known, unsubscribed and limited addresses, and when sending fails. Do not add "you are already subscribed".
- Claim the slot before sending, with an insert into the unique column. A conditional UPDATE is not a lock; use an insert into a unique column.
- "Ended" wins over "confirmed", and unsubscribing ends all requests of the address.
- Store only hashes of tokens. Do not log tokens or addresses.
- `SEND_EMAIL` stays `false` in the example file. Do not switch it on without asking the user.
- The four unique columns that `store.js` checks.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
