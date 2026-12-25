'use strict';
// The small pages behind the links in the emails. They work without JavaScript.
const crypto = require('crypto');

const STYLE = `
:root { color-scheme: light dark; --accent: #1a5fb4; --on-accent: #fff; font: 16px/1.5 system-ui, sans-serif; }
@media (prefers-color-scheme: dark) { :root { --accent: #8ab8ff; --on-accent: #0b1a2e; } }
body { margin: 0 auto; max-width: 34rem; padding: 1rem; overflow-wrap: anywhere; }
h1 { font-size: 1.5rem; }
button { font: inherit; padding: .7rem 1.2rem; border: 0; border-radius: .4rem; background: var(--accent); color: var(--on-accent); cursor: pointer; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
`;
const STYLE_HASH = crypto.createHash('sha256').update(STYLE).digest('base64');

const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sendPage(res, status, { title, lines, form }) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', // The address holds the token.
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex',
  });
  const button = form ? `
<form method="post">
<input type="hidden" name="token" value="${escapeHtml(form.token)}">
<button>${escapeHtml(form.button)}</button>
</form>` : '';
  res.end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')}${button}
</main>
</body>
</html>
`);
}

module.exports = { sendPage };
