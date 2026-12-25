'use strict';
// npm run dev: the example form and the function on this computer, with a fake Catalyst
// behind them. Emails appear here in the terminal. Data is in memory. It only listens
// on 127.0.0.1.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createFakeCatalyst, catalystHeaders } = require('./fake-catalyst');
const { TABLES } = require('./tables');

const PORT = Number(process.env.PORT || 3000);
const OWNER_KEY = 'only-for-npm-run-dev-1234';

async function main() {
  const base = `http://127.0.0.1:${PORT}`;
  const fake = createFakeCatalyst({ tables: TABLES });
  await fake.start();
  const lib = '../functions/newsletter/lib';
  const { createHandler } = require(`${lib}/app`);
  const { readList, readSettings } = require(`${lib}/settings`);
  const { connect } = require(`${lib}/store`);
  const api = createHandler({
    connect,
    list: readList({ ...require('../functions/newsletter/newsletter.json'), allowedOrigins: [base] }),
    settings: readSettings({
      OWNER_KEY, LINK_SECRET: 'only-for-npm-run-dev-0123456789-abcdef', PUBLIC_URL: `${base}/server/newsletter`, MAIL_FROM: 'news@example.com', SEND_EMAIL: 'true',
    }),
  });

  http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, base);
    if (pathname.startsWith('/server/newsletter')) {
      req.url = req.url.slice('/server/newsletter'.length) || '/';
      Object.assign(req.headers, catalystHeaders, { 'x-forwarded-for': '127.0.0.1' });
      await api(req, res);
      for (const mail of fake.mails.splice(0)) console.log(`\n--- email to ${mail.to_email}: ${mail.subject}\n${mail.content}\n---`);
      return;
    }
    if (pathname !== '/') { res.writeHead(404).end('Not found'); return; }
    const page = await fs.readFile(path.join(__dirname, '../example/index.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(page.replace('https://YOUR_APP_DOMAIN', base));
  }).listen(PORT, '127.0.0.1', () => console.log(`Form:       ${base}/\nOwner key:  ${OWNER_KEY}\nEmails appear here.`));
}

main();
