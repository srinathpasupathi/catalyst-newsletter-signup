'use strict';
// A small in-memory stand-in for the Catalyst REST calls that lib/store.js makes, so the
// real @zcatalyst packages run in the tests and in `npm run dev`. It copies behaviour
// seen on the real service: unique columns that care about case, "=" that does not,
// numbers that come back as text, the default of at most 300 rows and five conditions in
// a query, and calls that overlap. It is not proof of how the real service behaves.
const http = require('node:http');
const crypto = require('node:crypto');

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function createFakeCatalyst({ tables }) {
  const fake = {
    rows: Object.fromEntries(Object.keys(tables).map((name) => [name, []])),
    mails: [],
    log: [],
    // Tests set this to break things: return 'drop' to do the work and lose the
    // answer, or { status, code } to refuse. May be async.
    intercept: async () => undefined,
  };
  // Row IDs on the real service do not follow the order of the inserts.
  const newId = () => String(crypto.randomInt(1e13, 9e13));

  function check(table, row, self) {
    for (const [column, value] of Object.entries(row)) {
      const spec = tables[table][column];
      if (!spec) throw fail(400, 'INVALID_COLUMN', `No column ${column} in ${table}`);
      // Strict on purpose: the function must check lengths itself.
      if (spec.max && String(value).length > spec.max) throw fail(400, 'INVALID_INPUT', `${column} is too long`);
      if (spec.number && !/^-?\d+$/.test(String(value))) throw fail(400, 'INVALID_INPUT', `${column} must be a number`);
      if (spec.unique && fake.rows[table].some((r) => r !== self && r[column] === String(value))) {
        throw fail(409, 'DUPLICATE_VALUE', 'The value you have entered already exists. Please provide a different value.');
      }
    }
  }
  const asText = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null || v === '' ? null : String(v)]));

  function matching(table, where) {
    const parts = where ? where.split(' AND ') : [];
    if (parts.length > 5) throw fail(400, 'ZCQL QUERY ERROR', 'More than five conditions');
    return parts.reduce((rows, part) => {
      const [, column, operator, text, number] = /^(\w+) (=|<|>) (?:'([^']*)'|(\d+))$/.exec(part) || [];
      if (!column || !(column === 'ROWID' || tables[table][column])) throw fail(400, 'ZCQL QUERY ERROR', `The fake cannot run: ${part}`);
      return rows.filter((r) => {
        if (r[column] === null || r[column] === undefined) return false;
        const [a, b] = number === undefined ? [r[column].toLowerCase(), text.toLowerCase()] : [Number(r[column]), Number(number)];
        return operator === '=' ? a === b : operator === '<' ? a < b : a > b;
      });
    }, [...fake.rows[table]]);
  }

  function query(zcql) {
    const [, columns, table, where, order, direction, limit = '300'] =
      /^SELECT (\*|\w+) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) (ASC|DESC))?(?: LIMIT (\d+))?$/.exec(zcql) || [];
    if (!tables[table]) throw fail(400, 'ZCQL QUERY ERROR', `The fake cannot run: ${zcql}`);
    if (Number(limit) > 300) throw fail(400, 'ZCQL QUERY ERROR', 'ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
    const rows = matching(table, where);
    if (order) rows.sort((a, b) => (Number(a[order]) - Number(b[order])) * (direction === 'DESC' ? -1 : 1));
    return rows.slice(0, Number(limit)).map((row) => ({ [table]: columns === '*' ? { ...row } : { [columns]: row[columns] } }));
  }

  function run(method, path, body, auth, ids) {
    // Table permissions are switched off for app users, as the README asks.
    if (auth !== 'Zoho-oauthtoken admin') throw fail(401, 'NO_ACCESS', 'No permission');
    if (path === '/query' && method === 'POST') return query(body.query);
    if (path === '/email/send' && method === 'POST') {
      fake.mails.push(readMail(body));
      return { to_email: [] };
    }
    const [, table, what] = /^\/table\/(\w+)\/(row|column)$/.exec(path) || [];
    const rows = fake.rows[table];
    if (!rows) throw fail(404, 'INVALID_ID', 'No such table');
    if (what === 'column' && method === 'GET') {
      return Object.entries(tables[table]).map(([column_name, s]) => ({ column_name, is_unique: Boolean(s.unique) }));
    }
    if (what === 'row' && method === 'POST') {
      return body.map((row) => {
        check(table, row);
        const saved = { ...asText(row), ROWID: newId() };
        rows.push(saved);
        return { ...saved };
      });
    }
    if (what === 'row' && method === 'DELETE') {
      const gone = rows.filter((r) => ids.includes(r.ROWID));
      if (!gone.length) throw fail(404, 'INVALID_ID', 'No such row');
      fake.rows[table] = rows.filter((r) => !gone.includes(r));
      return gone;
    }
    throw fail(400, 'BAD_REQUEST', `The fake does not know ${method} ${path}`);
  }

  fake.handle = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = /json/.test(req.headers['content-type'] || '') && raw ? JSON.parse(raw) : raw;
    const url = new URL(req.url, 'http://local');
    const path = url.pathname.replace(/^\/baas\/v1\/project\/\w+/, '');
    const call = { method: req.method, path, body, auth: req.headers.authorization };
    fake.log.push(call);
    let status = 200;
    let answer;
    const verdict = await fake.intercept(call);
    // Uneven delays, so that calls that start together overlap in a different order each time.
    await pause(Math.random() * 4);
    try {
      if (verdict && verdict.status) throw fail(verdict.status, verdict.code, 'Injected failure');
      answer = { status: 'success', data: run(req.method, path, body, call.auth, (url.searchParams.get('ids') || '').split(',')) };
    } catch (err) {
      status = err.status || 500;
      answer = { status: 'failure', data: { error_code: err.code, message: err.message } };
    }
    await pause(Math.random() * 4);
    if (verdict === 'drop') return req.socket.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(answer));
  };

  fake.start = async () => {
    fake.server = http.createServer(fake.handle);
    await new Promise((resolve) => { fake.server.listen(0, '127.0.0.1', resolve); });
    fake.url = `http://127.0.0.1:${fake.server.address().port}`;
    // The SDK reads its API address from this variable.
    process.env.X_ZOHO_CATALYST_CONSOLE_URL = fake.url;
  };
  fake.stop = () => new Promise((resolve) => {
    fake.server.closeAllConnections();
    fake.server.close(resolve);
  });
  return fake;
}

// The mail package sends multipart/form-data. Returns { field: text }.
function readMail(body) {
  const parts = body.matchAll(/name="(\w+)"\r\n[^\r\n]*\r\n\r\n([\s\S]*?)\r\n--/g);
  return Object.fromEntries([...parts].map(([, name, value]) => [name, value]));
}

// The headers that Catalyst adds to a request before the function sees it.
// The caller is not signed in, as with a public page.
const catalystHeaders = {
  'x-zc-projectid': '1',
  'x-zc-project-key': '1',
  'x-zc-environment': 'Development',
  'x-zc-project-domain': 'example.test',
  'x-zc-user-type': 'admin',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': 'admin',
};

module.exports = { createFakeCatalyst, catalystHeaders };
