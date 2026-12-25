'use strict';
// The use cases. `store` is what lib/store.js returns.
//
// One row in Signups is one request to join. What happens to it later is a row of its
// own in SignupEvents: "confirmed" or "ended". A request counts as a subscription if it
// is confirmed and not ended. "Ended" always wins, in whatever order the two arrive.
const crypto = require('crypto');
const { AppError } = require('./errors');
const { messages } = require('./messages');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const MAIL_TIMEOUT = 10 * 1000;
const KEEP_UNCONFIRMED = 7 * DAY;
const MAX_CLEANUP = 1000;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function parseEmail(value) {
  const email = typeof value === 'string' ? value.normalize('NFC').trim().toLowerCase() : '';
  // Narrower than the standard on purpose: no quotes, no spaces, nothing that a
  // spreadsheet could take for a formula, and nothing that could add a mail header.
  const isEmail = /^[a-z0-9][a-z0-9._%+'-]{0,63}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(email);
  if (!isEmail || email.length > 254) throw new AppError(400, 'invalid_email', 'Please check the email address.');
  return email;
}

function parseToken(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw badLink();
  return value;
}
const badLink = () => new AppError(404, 'invalid_link', 'This link is not valid. It may be incomplete, or it was replaced by a newer one.');

function createNewsletter({ store, list, settings, now = Date.now, log = console, mailTimeout = MAIL_TIMEOUT }) {
  const mail = messages(list, settings);

  // The unsubscribe token has to appear in every export, so it is calculated from the
  // random signup ID and LINK_SECRET. The table has only its hash, like that of the
  // random confirmation token.
  const unsubscribeToken = (signupId) => crypto.createHmac('sha256', settings.linkSecret).update(`unsubscribe:${signupId}`).digest('base64url');

  function statusOf(signup, events) {
    const of = (kind) => events.find((e) => e.signupId === signup.signupId && e.kind === kind);
    return { confirmed: of('confirmed'), ended: of('ended') };
  }
  const isActive = ({ confirmed, ended }) => Boolean(confirmed) && !ended;

  // Slot 1, 2, 3 ... of a period. Each is a row with a unique key, so requests that
  // arrive together cannot share one, and there is no counter to get wrong.
  async function claimSlot(prefix, max) {
    const owner = crypto.randomUUID();
    for (let n = 1; n <= max; n++) {
      if (await store.claimSlot({ key: `${prefix}:${n}`, owner, at: now() })) return true;
    }
    return false;
  }

  /** Never tells the caller whether the address is on the list. */
  async function signup(input, { visitor, source, preview }) {
    if (input.agree !== 'yes') throw new AppError(400, 'no_consent', 'Please tick the box to agree.');
    const email = parseEmail(input.email);
    const emailHash = sha256(email);
    await store.assertUniqueColumns();

    if (!preview) {
      // The key holds no readable network address, and old slots are deleted.
      const who = crypto.createHmac('sha256', settings.linkSecret).update(`visitor:${visitor}`).digest('hex');
      if (!await claimSlot(`v:${who}:${Math.floor(now() / HOUR)}`, list.signupsPerVisitorPerHour)) {
        throw new AppError(429, 'too_many', 'Too many signups from this connection. Please try again in an hour.');
      }
    }
    // Claimed before anything is sent. If sending fails, the slot stays used: too few
    // emails are better than too many.
    if (!await claimSlot(`a:${emailHash}:${new Date(now()).toISOString().slice(0, 10)}`, list.emailsPerAddressPerDay)) {
      log.error('signup: daily limit for one address reached, nothing sent');
      return undefined;
    }

    const { signups, events } = await store.findAddress(emailHash);
    const active = signups.find((s) => isActive(statusOf(s, events)));
    let message;
    if (active) {
      // The owner of the address gets told, the person at the form does not.
      const token = unsubscribeToken(active.signupId);
      message = mail.alreadyThere(sha256(token) === active.unsubscribeHash ? token : undefined);
    } else {
      const token = crypto.randomBytes(32).toString('base64url');
      const signupId = crypto.randomUUID();
      await store.insertSignup({
        signupId,
        confirmHash: sha256(token),
        unsubscribeHash: sha256(unsubscribeToken(signupId)),
        email,
        emailHash,
        consentText: list.consentText,
        source,
        requestedAt: now(),
        expiresAt: now() + list.linkHours * HOUR,
      });
      message = mail.confirm(token);
    }
    return send(email, message, preview);
  }

  async function send(email, message, preview) {
    if (preview) return message;
    if (!settings.sendEmail) {
      log.error('signup: SEND_EMAIL is not "true", nothing sent');
      return undefined;
    }
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), mailTimeout); });
    try {
      await Promise.race([store.sendMail({
        from_email: settings.mailFrom, to_email: [email], subject: message.subject, content: message.text, html_mode: false,
      }), timeout]);
    } catch (err) {
      // An error here would tell the caller that this address is new. The log has no address.
      log.error(`signup: email not confirmed as sent: ${(err && err.statusCode) || ''} ${(err && err.code) || (err && err.message) || ''}`);
    } finally {
      clearTimeout(timer);
    }
    return undefined;
  }

  async function confirm(token) {
    const signup = await store.findSignup('confirm_hash', sha256(parseToken(token)));
    if (!signup) throw badLink();
    const find = async () => statusOf(signup, (await store.findAddress(signup.emailHash)).events);
    const before = await find();
    if (before.ended) throw badLink();
    if (before.confirmed) return;
    if (signup.expiresAt <= now()) throw new AppError(410, 'expired', 'This link has expired. Please sign up again.');
    await store.assertUniqueColumns();
    await store.insertEvent({ kind: 'confirmed', signupId: signup.signupId, emailHash: signup.emailHash, at: now() });
    // Somebody may have unsubscribed this address in the same moment. That wins.
    if ((await find()).ended) throw badLink();
  }

  async function unsubscribe(token) {
    const signup = await store.findSignup('unsubscribe_hash', sha256(parseToken(token)));
    if (!signup) throw badLink();
    await store.assertUniqueColumns();
    const end = ({ signupId }) => store.insertEvent({ kind: 'ended', signupId, emailHash: signup.emailHash, at: now() });
    await end(signup);
    // Other requests of the same address end too, also open ones. So an older
    // confirmation email cannot bring the address back.
    const { signups, events } = await store.findAddress(signup.emailHash);
    for (const other of signups) if (!statusOf(other, events).ended) await end(other);
  }

  const iso = (ms) => new Date(ms).toISOString();

  /** One line per address. kind: "confirmed" or "unsubscribed". */
  async function exportCsv(kind) {
    const { signups, events } = await store.everything();
    const byId = new Map();
    for (const e of events) byId.set(e.signupId, { ...byId.get(e.signupId), [e.kind]: e });
    const active = new Map();
    const left = new Map();
    for (const s of signups) {
      const { confirmed, ended } = byId.get(s.signupId) || {};
      if (!confirmed) continue;
      const target = ended ? left : active;
      const row = { ...s, confirmedAt: confirmed.at, endedAt: ended && ended.at };
      const known = target.get(s.emailHash);
      // The first confirmation that still counts, or the last time somebody left.
      if (!known || (ended ? row.endedAt > known.endedAt : row.confirmedAt < known.confirmedAt)) target.set(s.emailHash, row);
    }
    if (kind === 'unsubscribed') {
      return csv(['email', 'unsubscribed_at'], [...left.values()].filter((r) => !active.has(r.emailHash)).map((r) => [r.email, iso(r.endedAt)]));
    }
    return csv(['email', 'confirmed_at', 'requested_at', 'consent_text', 'source', 'unsubscribe_url'], [...active.values()].map((r) => {
      const token = unsubscribeToken(r.signupId);
      if (sha256(token) !== r.unsubscribeHash) {
        throw new AppError(409, 'secret_changed', 'LINK_SECRET has changed, so the unsubscribe links in this export would not work. Put the old value back.');
      }
      return [r.email, iso(r.confirmedAt), iso(r.requestedAt), r.consentText, r.source, mail.unsubscribeUrl(token)];
    }));
  }

  /** When and how did this address agree? */
  async function record(value) {
    const { signups, events } = await store.findAddress(sha256(parseEmail(value)));
    return signups.map((s) => {
      const { confirmed, ended } = statusOf(s, events);
      return {
        requestedAt: iso(s.requestedAt), source: s.source, consentText: s.consentText,
        confirmedAt: confirmed ? iso(confirmed.at) : null, endedAt: ended ? iso(ended.at) : null,
      };
    });
  }

  // Requests that nobody confirmed are deleted a week after the link expired.
  async function cleanup() {
    const { signups, events } = await store.everything();
    const confirmed = new Set(events.filter((e) => e.kind === 'confirmed').map((e) => e.signupId));
    const old = signups.filter((s) => s.expiresAt < now() - KEEP_UNCONFIRMED && !confirmed.has(s.signupId)).slice(0, MAX_CLEANUP);
    const ids = new Set(old.map((s) => s.signupId));
    await store.deleteSignups(old.map((s) => s.rowId));
    await store.deleteEvents(events.filter((e) => ids.has(e.signupId)).map((e) => e.rowId));
    // One query finds only a page of them, and a busy form uses more than that in a day.
    let slotsDeleted = 0;
    while (slotsDeleted < MAX_CLEANUP * 5) {
      const slots = await store.findOldSlots(now() - 2 * DAY);
      if (!slots.length) break;
      await store.deleteSlots(slots);
      slotsDeleted += slots.length;
    }
    return { signupsDeleted: old.length, slotsDeleted };
  }

  return { signup, confirm, unsubscribe, exportCsv, record, cleanup };
}

const csv = (head, rows) => [head, ...rows].map((row) => row.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';

module.exports = { createNewsletter, parseToken };
