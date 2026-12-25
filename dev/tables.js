'use strict';
// The tables from the README.
const TABLES = {
  Signups: {
    signup_id: { max: 36 }, confirm_hash: { unique: true, max: 64 }, unsubscribe_hash: { unique: true, max: 64 }, email: { max: 254 }, email_hash: { max: 64 },
    consent_text: { max: 250 }, source_site: { max: 200 }, requested_ms: { number: true }, expires_ms: { number: true },
  },
  SignupEvents: {
    event_key: { unique: true, max: 60 }, event_kind: { max: 20 }, signup_id: { max: 36 }, email_hash: { max: 64 }, event_ms: { number: true },
  },
  SendSlots: { slot_key: { unique: true, max: 100 }, owner_token: { max: 36 }, slot_ms: { number: true } },
};
module.exports = { TABLES };
