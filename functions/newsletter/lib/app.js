'use strict';
const crypto = require('crypto');
const { createNewsletter, parseToken } = require('./newsletter');
const { AppError, isBusy } = require('./errors');
const { sendPage } = require('./page');

const MAX_BODY_BYTES = 8 * 1024;
// The same words for every address, whatever happened behind them.
const ANSWER = 'Please check your inbox. If this address can join, an email with the next step is on its way.';

function createHandler({ connect, list, settings, now, log = console, mailTimeout }) {
  const open = async (req) => createNewsletter({ store: await connect(req), list, settings, now, log, mailTimeout });

  const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();
  const isOwner = (req) => crypto.timingSafeEqual(digest(req.headers['x-owner-key'] || ''), digest(settings.ownerKey));

  async function signup(req, res) {
    // To try the links without email: the owner gets the text of the email in the answer.
    // This is off as soon as email is on, so nobody can confirm for somebody else.
    const preview = !settings.sendEmail && req.headers['x-owner-key'] !== undefined;
    if (preview && !isOwner(req)) throw new AppError(401, 'wrong_key', 'Wrong owner key');
    const origin = req.headers.origin;
    if (!preview && !list.allowedOrigins.includes(origin)) throw new AppError(403, 'wrong_site', 'This form is not allowed on this site.');
    const input = await readBody(req);
    let email;
    // A bot that fills the hidden field gets the normal answer, so it does not learn that it was noticed.
    if (!input.website) {
      email = await (await open(req)).signup(input, { visitor: visitorIp(req), source: preview ? 'owner test' : origin, preview });
    }
    if (wantsPage(req)) return sendPage(res, 200, { title: 'Almost done', lines: [ANSWER] });
    return sendJson(res, 200, { ok: true, message: ANSWER, ...(preview && { preview: email || null }) });
  }

  // Opening a link changes nothing and looks nothing up. Mail programs and scanners open
  // links by themselves, so only the button, a POST, counts.
  const askFirst = (res, url, page) => {
    const token = parseToken(url.searchParams.get('token'));
    return sendPage(res, 200, { ...page, form: { token, button: page.button } });
  };

  async function route(req, res) {
    if (settings.problem) throw new Error(`Settings: ${settings.problem}`);
    const url = new URL(req.url, 'http://local');
    const path = url.pathname.replace(/\/+$/, '');
    if (/^\/owner(\/|$)/.test(path) && !isOwner(req)) throw new AppError(401, 'wrong_key', 'Wrong owner key');

    switch (`${req.method} ${path}`) {
      case 'POST /signup':
        return signup(req, res);
      case 'GET /confirm':
        return askFirst(res, url, { title: 'Confirm your subscription', lines: [`Press the button to get ${list.listName}.`, `"${list.consentText}"`], button: 'Yes, subscribe me' });
      case 'POST /confirm':
        await (await open(req)).confirm((await readBody(req)).token);
        return sendPage(res, 200, { title: 'You are subscribed', lines: [`This address is now on the list for ${list.listName}.`] });
      case 'GET /unsubscribe':
        return askFirst(res, url, { title: 'Unsubscribe', lines: [`Press the button to stop getting ${list.listName}.`], button: 'Unsubscribe' });
      case 'POST /unsubscribe': {
        // The token may also be in the address: that is how mail programs send a one-click
        // unsubscribe, if your mailing tool puts this link into a List-Unsubscribe header.
        const body = await readBody(req);
        await (await open(req)).unsubscribe(body.token ?? url.searchParams.get('token'));
        return sendPage(res, 200, { title: 'You are unsubscribed', lines: [`This address is off the list for ${list.listName}.`] });
      }
      case 'GET /owner/confirmed.csv':
        return sendCsv(res, await (await open(req)).exportCsv('confirmed'));
      case 'GET /owner/unsubscribed.csv':
        return sendCsv(res, await (await open(req)).exportCsv('unsubscribed'));
      case 'POST /owner/record':
        return sendJson(res, 200, { signups: await (await open(req)).record((await readBody(req)).email) });
      case 'POST /owner/cleanup':
        return sendJson(res, 200, await (await open(req)).cleanup());
      default:
        throw new AppError(404, 'not_found', 'There is nothing at this address.');
    }
  }

  return async (req, res) => {
    try {
      return await route(req, res);
    } catch (err) {
      let known = err instanceof AppError ? err : undefined;
      if (!known) {
        // The SDK rejects with plain objects that can hold request headers. Log chosen fields only.
        log.error(`newsletter failed: ${(err && err.statusCode) || ''} ${(err && err.code) || ''} ${err && err.message}`);
        known = isBusy(err)
          ? new AppError(503, 'busy', 'Too many requests at once. Please try again.')
          : new AppError(500, 'server_error', 'Something went wrong. Please try again.');
      }
      if (known.status === 503) res.setHeader('Retry-After', '2');
      if (wantsPage(req)) return sendPage(res, known.status, { title: 'That did not work', lines: [known.message] });
      return sendJson(res, known.status, { ok: false, error: known.code, message: known.message });
    }
  };
}

// Browsers ask for text/html when they send a plain form or open a link. fetch asks for anything.
const wantsPage = (req) => String(req.headers.accept || '').includes('text/html');

// Catalyst adds the address of the caller at the end of this header. Everything before
// it comes from the caller, who can write anything there. So use only the last entry.
const visitorIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim().slice(0, 100);

async function readBody(req) {
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new AppError(413, 'too_large', 'This is too long.');
  if (!size) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (type === 'application/x-www-form-urlencoded') return Object.fromEntries(new URLSearchParams(text));
  // Mail programs may send the one-click unsubscribe as multipart. Its body has nothing we need.
  if (type === 'multipart/form-data' && /^\/unsubscribe\/?\?/.test(req.url)) return {};
  if (type !== 'application/json') throw new AppError(415, 'wrong_type', 'Send a plain form or JSON.');
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* answered below */ }
  throw new AppError(400, 'invalid_json', 'The body must be a JSON object.');
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

function sendCsv(res, text) {
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

module.exports = { createHandler, ANSWER };
