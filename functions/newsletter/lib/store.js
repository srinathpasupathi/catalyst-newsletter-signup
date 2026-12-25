'use strict';
// The only file that talks to Catalyst.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { Mail } = require('@zcatalyst/mail');
const { isBusy, isDuplicate } = require('./errors');

const SIGNUPS = 'Signups';
const EVENTS = 'SignupEvents';
const SLOTS = 'SendSlots';
// Every one of these needs "Is Unique". The email limit rests on slot_key.
const UNIQUE_COLUMNS = [[SIGNUPS, 'confirm_hash'], [SIGNUPS, 'unsubscribe_hash'], [EVENTS, 'event_key'], [SLOTS, 'slot_key']];
const PAGE = 300; // The most rows that one ZCQL query returns by default.
let uniqueColumnsChecked = false;

// Data Store refuses calls with 429 when many run at once. Nothing was done then, so
// wait a moment and ask again.
async function patiently(work) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (!isBusy(err) || attempt === 5) throw err;
      await new Promise((resolve) => { setTimeout(resolve, attempt * (50 + Math.random() * 150)); });
    }
  }
}

async function connect(req) {
  // Admin scope: visitors of a public form have no Catalyst account, the tables are
  // closed to everyone else, and sending mail needs it.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);
  const mail = new Mail(app);

  const query = async (table, zcql) => (await patiently(() => datastore.executeZCQLQuery(zcql))).map((row) => row[table]);
  const insert = (table, row) => patiently(() => datastore.table(table).insertRow(row));

  // All rows of a table. Row IDs do not follow the time of the insert, so a row that is
  // added meanwhile can be missing. The next export has it.
  async function all(table, convert) {
    const found = [];
    for (let after = '0'; ;) {
      const rows = await query(table, `SELECT * FROM ${table} WHERE ROWID > ${rowNumber(after)} ORDER BY ROWID ASC LIMIT ${PAGE}`);
      found.push(...rows.map(convert));
      if (rows.length < PAGE) return found;
      after = String(rows.at(-1).ROWID);
    }
  }

  return {
    async assertUniqueColumns() {
      if (uniqueColumnsChecked) return;
      for (const table of new Set(UNIQUE_COLUMNS.map(([name]) => name))) {
        const columns = await patiently(() => datastore.table(table).getAllColumns());
        for (const [, name] of UNIQUE_COLUMNS.filter(([t]) => t === table)) {
          const column = columns.find((c) => c.column_name === name);
          if (!column || String(column.is_unique) !== 'true') throw new Error(`${table}.${name} must exist and have "Is Unique" ticked`);
        }
      }
      uniqueColumnsChecked = true;
    },

    /** True if this caller now owns the slot, false if somebody else has it. */
    async claimSlot({ key, owner, at }) {
      try {
        await insert(SLOTS, { slot_key: key, owner_token: owner, slot_ms: at });
        return true;
      } catch (err) {
        if (!isDuplicate(err)) throw err;
        // The SDK sends an insert again after a connection error, so the duplicate can be our own row.
        const [row] = await query(SLOTS, `SELECT owner_token FROM ${SLOTS} WHERE slot_key = ${literal(key)} LIMIT 1`);
        if (!row) throw err;
        return row.owner_token === owner;
      }
    },

    async insertSignup(s) {
      try {
        await insert(SIGNUPS, {
          signup_id: s.signupId, confirm_hash: s.confirmHash, unsubscribe_hash: s.unsubscribeHash, email: s.email, email_hash: s.emailHash,
          consent_text: s.consentText, source_site: s.source, requested_ms: s.requestedAt, expires_ms: s.expiresAt,
        });
      } catch (err) {
        if (!isDuplicate(err)) throw err;
        const [row] = await query(SIGNUPS, `SELECT signup_id FROM ${SIGNUPS} WHERE confirm_hash = ${literal(s.confirmHash)} LIMIT 1`);
        if (!row || row.signup_id !== s.signupId) throw err;
      }
    },
    async findSignup(column, hash) {
      if (!['confirm_hash', 'unsubscribe_hash'].includes(column)) throw new Error('Unknown column');
      const [row] = await query(SIGNUPS, `SELECT * FROM ${SIGNUPS} WHERE ${column} = ${literal(hash)} LIMIT 1`);
      return row && toSignup(row);
    },

    // The same event twice is fine, it only says once more what is already known. So a
    // duplicate needs no look at who was first.
    insertEvent: (e) => insert(EVENTS, {
      event_key: `${e.kind}:${e.signupId}`, event_kind: e.kind, signup_id: e.signupId, email_hash: e.emailHash, event_ms: e.at,
    }).catch((err) => { if (!isDuplicate(err)) throw err; }),

    // Everything about one address, newest first.
    async findAddress(emailHash) {
      const where = `WHERE email_hash = ${literal(emailHash)}`;
      return {
        signups: (await query(SIGNUPS, `SELECT * FROM ${SIGNUPS} ${where} ORDER BY requested_ms DESC LIMIT ${PAGE}`)).map(toSignup),
        events: (await query(EVENTS, `SELECT * FROM ${EVENTS} ${where} ORDER BY event_ms DESC LIMIT ${PAGE}`)).map(toEvent),
      };
    },
    // Events last, so that somebody who unsubscribes meanwhile is more likely to be seen.
    async everything() {
      const signups = await all(SIGNUPS, toSignup);
      return { signups, events: await all(EVENTS, toEvent) };
    },

    findOldSlots: async (before) => (await query(SLOTS, `SELECT ROWID FROM ${SLOTS} WHERE slot_ms < ${int(before)} LIMIT ${PAGE}`)).map((r) => String(r.ROWID)),
    deleteSlots: (rowIds) => remove(SLOTS, rowIds),
    deleteSignups: (rowIds) => remove(SIGNUPS, rowIds),
    deleteEvents: (rowIds) => remove(EVENTS, rowIds),

    sendMail: (message) => mail.sendMail(message),
  };

  async function remove(table, rowIds) {
    for (let i = 0; i < rowIds.length; i += 100) {
      const some = rowIds.slice(i, i + 100);
      // 404 means that all of them are gone already, for example after a repeated call.
      await patiently(() => datastore.table(table).deleteRows(some)).catch((err) => { if (err.statusCode !== 404) throw err; });
    }
  }
}

// ZCQL has no bind parameters. Only hashes, slot keys and numbers go into a query, never
// an email address, so refuse everything else instead of trying to escape it.
function literal(value) {
  if (typeof value !== 'string' || !/^[a-z0-9:-]{1,120}$/.test(value)) throw new Error('Unsafe text for a ZCQL query');
  return `'${value}'`;
}
function int(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Unsafe number for a ZCQL query');
  return String(value);
}
// Row IDs are too long for a JavaScript number, so they stay text.
function rowNumber(value) {
  if (!/^\d{1,19}$/.test(value)) throw new Error('Unsafe row ID for a ZCQL query');
  return value;
}

// Data Store returns numbers as text, so convert them here.
const toSignup = (r) => ({
  rowId: String(r.ROWID), signupId: r.signup_id, unsubscribeHash: r.unsubscribe_hash, email: r.email, emailHash: r.email_hash,
  consentText: r.consent_text, source: r.source_site, requestedAt: Number(r.requested_ms), expiresAt: Number(r.expires_ms),
});
const toEvent = (r) => ({ rowId: String(r.ROWID), kind: r.event_kind, signupId: r.signup_id, at: Number(r.event_ms) });

module.exports = { connect };
