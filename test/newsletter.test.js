'use strict';
// The real handler and the real @zcatalyst packages, against a fake Catalyst API.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createFakeCatalyst, catalystHeaders } = require('../dev/fake-catalyst');
const { TABLES } = require('../dev/tables');
const { createHandler, ANSWER } = require('../functions/newsletter/lib/app');
const { readList, readSettings } = require('../functions/newsletter/lib/settings');

const STORE = require.resolve('../functions/newsletter/lib/store');
const SITE = 'https://www.example.com';
const ENV = {
  OWNER_KEY: 'test-owner-key-with-32-characters', LINK_SECRET: 'test-link-secret-with-40-characters-here',
  PUBLIC_URL: 'https://app.example.com/server/newsletter', MAIL_FROM: 'news@example.com', SEND_EMAIL: 'true',
};
const LIST = {
  listName: 'Example News', consentText: 'Yes, send me "Example News", monthly.', allowedOrigins: [SITE], linkHours: 48, emailsPerAddressPerDay: 3, signupsPerVisitorPerHour: 10,
};
const HOUR = 3600 * 1000;
const START = Date.parse('2027-02-01T09:00:00Z');
const OWNER = { 'x-owner-key': ENV.OWNER_KEY };
const HTML = { Accept: 'text/html,application/xhtml+xml' };

async function startApp(t, { env = {}, list = {}, tables = structuredClone(TABLES), mailTimeout } = {}) {
  const fake = createFakeCatalyst({ tables });
  await fake.start();
  delete require.cache[STORE]; // It remembers that the unique columns were checked.
  const app = { fake, clock: START, logged: [], ip: '203.0.113.7' };
  app.build = (changes) => createHandler({
    connect: require(STORE).connect, list: readList({ ...LIST, ...list }), settings: readSettings({ ...ENV, ...changes }),
    now: () => app.clock, log: { error: (line) => app.logged.push(line) }, mailTimeout,
  });
  app.handler = app.build(env);
  const server = http.createServer((req, res) => {
    Object.assign(req.headers, catalystHeaders, { 'x-forwarded-for': [req.headers['x-forwarded-for'], app.ip].filter(Boolean).join(', ') });
    app.handler(req, res);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
    await fake.stop();
  });

  app.call = async (method, route, body, headers = {}) => {
    const response = await fetch(base + route, { method, body, headers });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, json: /json/.test(response.headers.get('content-type')) ? JSON.parse(text) : undefined };
  };
  app.form = (route, fields, headers) => app.call('POST', route, new URLSearchParams(fields), headers);
  app.signup = (email = 'ann@example.com', fields = {}, headers = {}) => app.form('/signup', { email, agree: 'yes', website: '', ...fields }, { Origin: SITE, ...headers });
  app.csv = async (name = 'confirmed') => (await app.call('GET', `/owner/${name}.csv`, undefined, OWNER)).text.trim().split('\r\n').slice(1);
  app.record = async (email) => (await app.call('POST', '/owner/record', JSON.stringify({ email }), { ...OWNER, 'Content-Type': 'application/json' })).json.signups;
  app.join = async (email) => {
    await app.signup(email);
    const token = tokenIn(fake.mails.at(-1), 'confirm');
    assert.equal((await app.form('/confirm', { token })).status, 200);
    return token;
  };
  app.unsubscribeToken = async (email) => /unsubscribe\?token=([\w-]{43})/.exec((await app.csv()).find((line) => line.includes(email)))[1];
  return app;
}
const tokenIn = (mail, route) => new RegExp(`/server/newsletter/${route}\\?token=([\\w-]{43})(?![\\w-])`).exec(mail.content)[1];
const isInsert = (table) => ({ method, path: p }) => method === 'POST' && p === `/table/${table}/row`;
const isMail = ({ path: p }) => p === '/email/send';
function hold(matches, count) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let waiting = 0;
  return async (call) => { if (matches(call)) { if (++waiting >= count) release(); await gate; } };
}

test('sign up, confirm, export, unsubscribe', async (t) => {
  const app = await startApp(t);
  const answer = await app.signup(' Ann@Example.com ');
  assert.deepEqual([answer.status, answer.json], [200, { ok: true, message: ANSWER }]);
  const [mail] = app.fake.mails;
  assert.deepEqual([mail.from_email, mail.to_email, mail.html_mode], ['news@example.com', 'ann@example.com', 'false']);
  assert.match(mail.content, /Yes, send me "Example News", monthly\./);
  assert.deepEqual(await app.csv(), []);

  app.clock += HOUR;
  assert.equal((await app.form('/confirm', { token: tokenIn(mail, 'confirm') })).status, 200);
  const [line] = await app.csv();
  assert.match(line, /^"ann@example\.com","2027-02-01T10:00:00\.000Z","2027-02-01T09:00:00\.000Z","Yes, send me ""Example News"", monthly\.","https:\/\/www\.example\.com","https:\/\/app\.example\.com\/server\/newsletter\/unsubscribe\?token=/);

  assert.equal((await app.form('/unsubscribe', { token: await app.unsubscribeToken('ann@') })).status, 200);
  assert.deepEqual(await app.csv(), []);
  assert.deepEqual(await app.csv('unsubscribed'), ['"ann@example.com","2027-02-01T10:00:00.000Z"']);
});

test('opening a link changes nothing, whoever opens it', async (t) => {
  const app = await startApp(t);
  await app.signup();
  const token = tokenIn(app.fake.mails[0], 'confirm');
  app.fake.log.length = 0;
  for (const headers of [{}, HTML]) {
    const page = await app.call('GET', `/confirm?token=${token}`, undefined, headers);
    assert.equal(page.status, 200);
    assert.match(page.text, /<form method="post">/);
    assert.ok(page.text.includes(`value="${token}"`));
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.equal(app.fake.log.length, 0, 'not even a look into the tables');
  assert.deepEqual(await app.csv(), []);

  await app.form('/confirm', { token });
  const leave = await app.unsubscribeToken('ann@');
  assert.equal((await app.call('GET', `/unsubscribe?token=${leave}`)).status, 200);
  assert.equal((await app.csv()).length, 1);
});

test('the answer is the same for new, known, unsubscribed and limited addresses', async (t) => {
  const app = await startApp(t);
  const answers = [await app.signup('new@example.com')];
  await app.join('known@example.com');
  answers.push(await app.signup('known@example.com'));
  await app.join('left@example.com');
  await app.form('/unsubscribe', { token: await app.unsubscribeToken('left@') });
  answers.push(await app.signup('left@example.com'));
  for (let i = 0; i < 3; i++) answers.push(await app.signup('new@example.com'));
  app.ip = '203.0.113.8';
  app.fake.intercept = async (call) => (isMail(call) ? { status: 400, code: 'INVALID_INPUT' } : undefined);
  answers.push(await app.signup('fails@example.com'));
  answers.push(await app.signup('bot@example.com', { website: 'x' }));
  for (const a of answers) assert.deepEqual([a.status, a.text], [answers[0].status, answers[0].text]);
  assert.ok(!app.fake.rows.Signups.some((r) => r.email === 'bot@example.com'));
  assert.doesNotMatch(app.logged.join(), /@example/, 'no addresses in the log');
});

test('somebody who is on the list gets a different email, without a confirmation link', async (t) => {
  const app = await startApp(t);
  await app.join('ann@example.com');
  await app.signup();
  const mail = app.fake.mails.at(-1);
  assert.match(mail.subject, /already/);
  assert.doesNotMatch(mail.content, /confirm\?/);
  assert.equal(app.fake.rows.Signups.length, 1);
  assert.equal((await app.form('/unsubscribe', { token: tokenIn(mail, 'unsubscribe') })).status, 200);
  assert.deepEqual(await app.csv(), []);
});

test('race: 20 signups for one address at once send 3 emails', async (t) => {
  const app = await startApp(t, { list: { signupsPerVisitorPerHour: 50 } });
  app.fake.intercept = hold((call) => isInsert('SendSlots')(call) && call.body[0].slot_key.startsWith('a:'), 20);
  // Upper and lower case are one address.
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => app.signup(i % 2 ? 'ann@example.com' : 'ANN@example.com')));
  assert.ok(answers.every((a) => a.status === 200));
  assert.equal(app.fake.mails.length, 3);
  app.clock += 24 * HOUR;
  await app.signup();
  assert.equal(app.fake.mails.length, 4, 'the next day it works again');
});

test('the slot is taken before the email is sent, and a failed email does not give it back', async (t) => {
  const app = await startApp(t);
  let sent = 0;
  app.fake.intercept = async (call) => {
    if (!isMail(call)) return undefined;
    sent += 1;
    assert.equal(app.fake.rows.SendSlots.filter((r) => r.slot_key.startsWith('a:')).length, sent);
    return { status: 500, code: 'DOWN' };
  };
  for (let i = 0; i < 5; i++) await app.signup();
  assert.equal(sent, 3);
});

test('a slow mail service does not keep the visitor waiting', async (t) => {
  const app = await startApp(t, { mailTimeout: 50 });
  app.fake.intercept = async (call) => { if (isMail(call)) await new Promise((resolve) => { setTimeout(resolve, 1500); }); };
  const start = Date.now();
  assert.equal((await app.signup()).status, 200);
  assert.ok(Date.now() - start < 1000);
  assert.match(app.logged.join(), /timeout/);
});

test('the limit per visitor uses only the last entry of x-forwarded-for', async (t) => {
  const app = await startApp(t);
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await app.signup(`p${i}@example.com`, {}, { 'x-forwarded-for': `198.51.100.${i}` })).status);
  assert.deepEqual(statuses, [...Array(10).fill(200), 429]);
  app.ip = '203.0.113.99';
  assert.equal((await app.signup('other@example.com')).status, 200);
  assert.doesNotMatch(JSON.stringify(app.fake.rows), /203\.0\.113|198\.51/, 'no address is stored');
});

test('tokens are random and only their hashes are stored', async (t) => {
  const app = await startApp(t);
  const tokens = [];
  for (const name of ['a1', 'b1', 'c1']) tokens.push(await app.join(`${name}@example.com`), await app.unsubscribeToken(`${name}@`));
  assert.equal(new Set(tokens).size, 6);
  const stored = JSON.stringify(app.fake.rows);
  for (const token of tokens) {
    assert.ok(!stored.includes(token));
    assert.ok(stored.includes(crypto.createHash('sha256').update(token).digest('hex')));
  }
});

test('a link expires, but a confirmed one stays confirmed', async (t) => {
  const app = await startApp(t);
  await app.signup();
  const token = tokenIn(app.fake.mails[0], 'confirm');
  app.clock += 48 * HOUR;
  assert.equal((await app.form('/confirm', { token })).json.error, 'expired');
  assert.deepEqual(await app.csv(), []);
  app.clock -= 1;
  assert.equal((await app.form('/confirm', { token })).status, 200);
  app.clock += 48 * HOUR;
  assert.equal((await app.form('/confirm', { token })).status, 200, 'pressed again later');
  assert.equal(app.fake.rows.SignupEvents.length, 1);
});

test('unsubscribing wins over every older link, and a new signup starts again', async (t) => {
  const app = await startApp(t);
  await app.signup();
  await app.signup();
  const [first, second] = app.fake.mails.map((m) => tokenIn(m, 'confirm'));
  await app.form('/confirm', { token: first });
  const leave = await app.unsubscribeToken('ann@');
  for (let i = 0; i < 2; i++) assert.equal((await app.form('/unsubscribe', { token: leave })).status, 200, 'twice is fine');
  assert.equal((await app.form('/confirm', { token: first })).status, 404);
  assert.equal((await app.form('/confirm', { token: second })).status, 404);
  assert.deepEqual(await app.csv(), []);
  app.clock += HOUR;
  await app.join('ann@example.com');
  assert.equal((await app.csv()).length, 1);
  assert.deepEqual(await app.csv('unsubscribed'), []);
});

test('race: confirm and unsubscribe at the same moment end unsubscribed', async (t) => {
  for (let round = 0; round < 15; round++) {
    const app = await startApp(t);
    await app.signup();
    await app.signup();
    const [first, second] = app.fake.mails.map((m) => tokenIn(m, 'confirm'));
    await app.form('/confirm', { token: first });
    const leave = await app.unsubscribeToken('ann@');
    const [, left] = await Promise.all([app.form('/confirm', { token: second }), app.form('/unsubscribe', { token: leave })]);
    assert.equal(left.status, 200);
    assert.deepEqual(await app.csv(), []);
  }
});

test('two confirmed links of one address are one line in the export', async (t) => {
  const app = await startApp(t);
  await app.signup();
  await app.signup();
  await Promise.all(app.fake.mails.map((m) => app.form('/confirm', { token: tokenIn(m, 'confirm') })));
  assert.equal(app.fake.rows.SignupEvents.length, 2);
  assert.equal((await app.csv()).length, 1);
});

test('one-click unsubscribe from a mail program: a POST to the link itself', async (t) => {
  const app = await startApp(t);
  await app.join('ann@example.com');
  await app.join('ben@example.com');
  assert.equal((await app.form(`/unsubscribe?token=${await app.unsubscribeToken('ann@')}`, { 'List-Unsubscribe': 'One-Click' })).status, 200);
  const multipart = new FormData();
  multipart.set('List-Unsubscribe', 'One-Click');
  assert.equal((await app.call('POST', `/unsubscribe?token=${await app.unsubscribeToken('ben@')}`, multipart)).status, 200);
  assert.deepEqual(await app.csv(), []);
});

test('email is off unless SEND_EMAIL is exactly "true"', async (t) => {
  for (const SEND_EMAIL of [undefined, '', 'false', 'TRUE', '1', 'yes']) {
    const app = await startApp(t, { env: { SEND_EMAIL } });
    const answer = await app.signup();
    assert.deepEqual(answer.json, { ok: true, message: ANSWER });
    assert.equal(app.fake.mails.length, 0);
    assert.match(app.logged.join(), /nothing sent/);
  }
});

test('while email is off, the owner can try the links, and that is on record', async (t) => {
  const app = await startApp(t, { env: { SEND_EMAIL: 'false' } });
  assert.equal((await app.signup('me@example.com', {}, { 'x-owner-key': 'wrong' })).status, 401);
  const { json } = await app.signup('me@example.com', {}, OWNER);
  await app.form('/confirm', { token: tokenIn({ content: json.preview.text }, 'confirm') });
  assert.equal((await app.record('me@example.com'))[0].source, 'owner test');
  assert.equal(app.fake.mails.length, 0);
  app.handler = app.build({ SEND_EMAIL: 'true' });
  assert.equal((await app.signup('me@example.com', {}, { ...OWNER })).json.preview, undefined, 'never with email on');
});

for (const table of ['SendSlots', 'Signups', 'SignupEvents']) {
  test(`a lost answer from ${table} is not taken for a duplicate`, async (t) => {
    const app = await startApp(t);
    let sent = 0;
    app.fake.intercept = async (call) => (isInsert(table)(call) && ++sent === 1 ? 'drop' : undefined);
    await app.join('ann@example.com');
    assert.ok(sent > 1, 'the SDK sent it again');
    assert.equal(app.fake.rows[table].length, table === 'SendSlots' ? 2 : 1);
    assert.equal(app.fake.mails.length, 1);
  });
}

test('a record of when and how somebody agreed', async (t) => {
  const app = await startApp(t);
  await app.signup('ann@example.com');
  app.clock += HOUR;
  await app.form('/confirm', { token: tokenIn(app.fake.mails[0], 'confirm') });
  assert.deepEqual(await app.record('Ann@example.com'), [{
    requestedAt: '2027-02-01T09:00:00.000Z', source: SITE, consentText: LIST.consentText, confirmedAt: '2027-02-01T10:00:00.000Z', endedAt: null,
  }]);
  assert.deepEqual(await app.record('nobody@example.com'), []);
});

test('owner routes need the key, with every method', async (t) => {
  const app = await startApp(t);
  await app.join('ann@example.com');
  for (const [method, route] of [['GET', 'confirmed.csv'], ['GET', 'unsubscribed.csv'], ['POST', 'record'], ['POST', 'cleanup'], ['GET', 'x']]) {
    for (const headers of [{}, { 'x-owner-key': 'wrong' }]) {
      const answer = await app.call(method, `/owner/${route}`, undefined, headers);
      assert.equal(answer.status, 401);
      assert.doesNotMatch(answer.text, /ann/);
    }
  }
});

test('an export with links that would not work is refused', async (t) => {
  const app = await startApp(t);
  await app.join('ann@example.com');
  const old = await app.unsubscribeToken('ann@');
  app.handler = app.build({ LINK_SECRET: 'another-link-secret-with-40-characters-xx' });
  assert.equal((await app.call('GET', '/owner/confirmed.csv', undefined, OWNER)).json.error, 'secret_changed');
  assert.equal((await app.form('/unsubscribe', { token: old })).status, 200, 'links that are already out still work');
});

test('the export is complete beyond 300 rows', async (t) => {
  const app = await startApp(t);
  await app.join('ann@example.com');
  const [row] = app.fake.rows.Signups;
  const secret = (id) => crypto.createHash('sha256').update(crypto.createHmac('sha256', ENV.LINK_SECRET).update(`unsubscribe:${id}`).digest('base64url')).digest('hex');
  for (let i = 0; i < 700; i++) {
    const id = crypto.randomUUID();
    app.fake.rows.Signups.push({ ...row, ROWID: String(crypto.randomInt(1e13, 9e13)), signup_id: id, email: `p${i}@example.com`, email_hash: `h${i}`, unsubscribe_hash: secret(id) });
    app.fake.rows.SignupEvents.push({ ROWID: String(crypto.randomInt(1e13, 9e13)), event_kind: 'confirmed', signup_id: id, email_hash: `h${i}`, event_ms: '5' });
  }
  assert.equal(new Set(await app.csv()).size, 701);
});

test('cleanup removes old slots and requests that nobody confirmed', async (t) => {
  const app = await startApp(t);
  await app.join('ann@example.com');
  await app.signup('never@example.com');
  const cleanup = async () => (await app.call('POST', '/owner/cleanup', undefined, OWNER)).json;
  app.clock += 47 * HOUR;
  assert.deepEqual(await cleanup(), { signupsDeleted: 0, slotsDeleted: 0 });
  app.clock += 9 * 24 * HOUR;
  assert.deepEqual(await cleanup(), { signupsDeleted: 1, slotsDeleted: 4 });
  assert.deepEqual(app.fake.rows.Signups.map((r) => r.email), ['ann@example.com']);
  assert.equal((await app.csv()).length, 1);
});

test('one cleanup removes more than 300 old slots', async (t) => {
  const app = await startApp(t);
  for (let i = 0; i < 700; i++) app.fake.rows.SendSlots.push({ ROWID: String(1e13 + i), slot_key: `old:${i}`, owner_token: 'x', slot_ms: '5' });
  assert.deepEqual((await app.call('POST', '/owner/cleanup', undefined, OWNER)).json, { signupsDeleted: 0, slotsDeleted: 700 });
  assert.equal(app.fake.rows.SendSlots.length, 0);
});

test('bad input is refused before anything is saved or sent', async (t) => {
  const app = await startApp(t);
  for (const email of ['', 'ann', 'ann@localhost', 'a b@example.com', '=1+1@example.com', 'ann@example.com\nBcc: x@example.com', 'ann@example.com,ben@example.com', `${'x'.repeat(65)}@example.com`, `a@${'x.'.repeat(130)}com`]) {
    assert.equal((await app.signup(email)).json.error, 'invalid_email', JSON.stringify(email));
  }
  assert.equal((await app.signup('ann@example.com', { agree: '' })).json.error, 'no_consent');
  assert.equal((await app.signup('ann@example.com', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await app.form('/signup', { email: 'ann@example.com', agree: 'yes' })).status, 403, 'no origin at all');
  assert.equal((await app.call('POST', '/signup', '{', { Origin: SITE, 'Content-Type': 'application/json' })).status, 400);
  assert.equal((await app.call('POST', '/signup', 'x', { Origin: SITE, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await app.signup('x'.repeat(9000))).status, 413);
  for (const token of ['', 'short', "' OR 1=1", 'A'.repeat(43)]) {
    for (const route of ['/confirm', '/unsubscribe']) assert.equal((await app.form(route, { token })).status, 404);
  }
  assert.equal((await app.call('GET', '/confirm?token=%3Cscript%3E')).status, 404);
  assert.deepEqual(Object.values(app.fake.rows).map((rows) => rows.length), [0, 0, 0]);
  assert.equal(app.fake.mails.length, 0);
});

test('people get pages, programs get JSON', async (t) => {
  const app = await startApp(t);
  const page = await app.signup('ann@example.com', {}, HTML);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.text, /check your inbox/);
  assert.match((await app.signup('nothing', {}, HTML)).text, /<p>Please check the email address\.<\/p>/);
  assert.match((await app.call('GET', '/nothing', undefined, HTML)).text, /That did not work/);
});

test('a busy Data Store is 503, other failures are 500, without inside information', async (t) => {
  const app = await startApp(t);
  app.fake.intercept = async () => ({ status: 429, code: 'TOO_MANY_REQUESTS' });
  const busy = await app.signup();
  assert.deepEqual([busy.status, busy.headers.get('retry-after')], [503, '2']);
  app.fake.intercept = async () => ({ status: 500, code: 'INTERNAL_SERVER_ERROR' });
  const broken = await app.signup();
  assert.equal(broken.status, 500);
  assert.doesNotMatch(broken.text, /INTERNAL|Injected/);
  assert.match(app.logged.join(), /INTERNAL_SERVER_ERROR/);
});

test('nothing runs with bad settings or without the unique columns', async (t) => {
  for (const env of [{ OWNER_KEY: '' }, { OWNER_KEY: 'short' }, { LINK_SECRET: 'replace-me' }, { PUBLIC_URL: 'http://app.example.com' }, { PUBLIC_URL: 'https://YOUR_APP_DOMAIN/server/newsletter' }, { MAIL_FROM: 'x' }, { LINK_SECRET: ENV.OWNER_KEY }]) {
    const app = await startApp(t, { env });
    assert.equal((await app.signup()).status, 500);
    assert.equal((await app.call('GET', '/owner/confirmed.csv', undefined, { 'x-owner-key': env.OWNER_KEY ?? ENV.OWNER_KEY })).status, 500);
    assert.match(app.logged[0], /Settings: /);
  }
  const tables = structuredClone(TABLES);
  tables.SendSlots.slot_key.unique = false;
  const app = await startApp(t, { tables });
  assert.equal((await app.signup()).status, 500);
  assert.equal(app.fake.mails.length, 0);
});

test('newsletter.json: the one in the repo is fine, mistakes are named', () => {
  const real = require('../functions/newsletter/newsletter.json');
  readList(real);
  for (const change of [{ allowedOrigins: ['https://www.example.com/'] }, { allowedOrigins: [] }, { allowedOrigins: ['*'] }, { linkHours: 0 }, { emailsPerAddressPerDay: 100 }, { consentText: '' }, { listName: 'a\nb' }]) {
    assert.throws(() => readList({ ...real, ...change }), /newsletter\.json/);
  }
  const form = fs.readFileSync(path.join(__dirname, '../example/index.html'), 'utf8');
  assert.ok(form.includes(`<span>${real.consentText}</span>`), 'the example form shows the text that gets recorded');
});

test('the store always passes the app and the scope, and nothing uses a conditional update', () => {
  const lib = path.join(__dirname, '../functions/newsletter/lib');
  const code = fs.readdirSync(lib).map((name) => fs.readFileSync(path.join(lib, name), 'utf8')).join('\n');
  assert.deepEqual(code.match(/new (Datastore|Mail)\([^)]*\)/g), ['new Datastore(app)', 'new Mail(app)']);
  assert.deepEqual(code.match(/zcAuth\.init\([^)]*\)/g), ["zcAuth.init(req, { scope: 'admin' })"]);
  assert.doesNotMatch(code, /`UPDATE /);
});
