# Test results

Measured on 25 December 2026 in the Development environment of a Catalyst project, with a Node.js 24 function. All addresses were made up, at example.com. `SEND_EMAIL` was `false`, so no email was sent. In the test copy, `signupsPerVisitorPerHour` was 50.

## Links and buttons

| Request | Result |
|---|---|
| `GET /confirm`, 5 times | A page with a button. No row changed, and the address was not in the export |
| `POST /confirm` with `Origin: null` | Confirmed |
| `POST /confirm` again | The same page, still one confirmation |
| `GET /unsubscribe` | No row changed |
| `POST /unsubscribe` with the token in the address and `List-Unsubscribe=One-Click` as the body | Unsubscribed |
| Unsubscribe again | The same page |
| Confirm after unsubscribing | 404 |
| Second, older link of the same address after unsubscribing | 404 |
| New signup after unsubscribing | Works |
| Expired link | 410, not confirmed |
| Unknown, short or missing token, or an unsubscribe token used to confirm | 404 |

In a real browser, opening the confirm link recorded nothing, and pressing the button confirmed the address. The unsubscribe button worked too. The form in `example/index.html` was sent from another origin and showed the answer page. The pages were looked at in light and dark mode at 375 or 1280 pixels, and nothing was wider than the screen at 375.

## At the same moment

- **20 signups for one address**, twice: 3 requests were stored each time. Of the first 20 calls, 3 got a confirmation text, 13 got none, and 4 got 429 from Catalyst before the code ran. Of the second 20, all 15 that reached the code got the same words, and 5 got that 429.
- **Two confirms against one unsubscribe**, 30 rounds: the address was in the list of confirmed addresses in none of them afterwards. In 16 rounds both events were stored, and "ended" won.

## Does the form tell who is on the list?

New addresses, addresses on the list, an address at its daily limit, and a filled hidden field got the same status, the same words and the same header names. The times differed:

| Kind | Requests | Median |
|---|---|---|
| New | 10 | 479 ms |
| On the list | 10 | 518 ms |
| At its daily limit, or below it | 4 | 929 ms |
| Hidden field filled in | 10 | 60 ms |

Most of the time goes into finding a free slot, so it grows with each signup from the same connection, from about 160 to 930 ms here. The last 4 requests were at the end of the row.

## What is stored and logged

- The tables held 64-character hashes. None of three tokens that were looked for was in a table.
- 100 lines of the function log had no address and no token.
- 100 lines of the access log had the path of each request, without the query, so no token.

## Lists, sorting and cleanup

- `ORDER BY` on a BigInt column sorted by number: 1798000000000, 999999999999, 100, 10, 9. The values come back as text.
- 2,000 confirmed addresses: the export had all 2,000, each once, in 830 ms.
- 700 old requests and 700 old slots among 2,000 confirmed ones: the cleanup deleted the old requests and kept everything current.
- **A bug that this found:** one cleanup deleted only 300 old slots, because a query returns at most 300 rows by default. It now repeats until none is left: 700 in one call.

## Addresses that look like formulas

`=1+1@example.com`, `+1@example.com`, `-1@example.com`, `@x@example.com`, an address with quotes, and one with a line break were refused with 400. `o'neil+tag@example.com` was accepted and exported in quotes.

## Refused

No origin, another origin and `Origin: null` on the form: 403. No `agree`: 400. Wrong owner key, or none for an export: 401. A body of 9,000 bytes: 413.
