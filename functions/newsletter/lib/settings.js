'use strict';
// Checks newsletter.json and the environment variables when the function starts.

function readList(list) {
  const wrong = (what) => new Error(`newsletter.json: ${what}`);
  const text = (name, max) => {
    if (typeof list[name] !== 'string' || !list[name].trim() || list[name].length > max || /\p{Cc}/u.test(list[name])) {
      throw wrong(`${name} must be one line of 1 to ${max} characters`);
    }
  };
  const count = (name, max) => {
    if (!Number.isInteger(list[name]) || list[name] < 1 || list[name] > max) throw wrong(`${name} must be a whole number from 1 to ${max}`);
  };
  text('listName', 80);
  text('consentText', 250);
  count('linkHours', 168);
  count('emailsPerAddressPerDay', 5);
  count('signupsPerVisitorPerHour', 50);
  if (!Array.isArray(list.allowedOrigins) || !list.allowedOrigins.length) throw wrong('allowedOrigins must list your site');
  for (const origin of list.allowedOrigins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin || origin.length > 200) {
      throw wrong(`"${origin}" must look like https://www.example.com, without a path or a slash at the end`);
    }
  }
  return list;
}

function readSettings(env) {
  const settings = {
    ownerKey: env.OWNER_KEY || '',
    linkSecret: env.LINK_SECRET || '',
    publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
    mailFrom: env.MAIL_FROM || '',
    // Only the exact word "true" switches email on.
    sendEmail: env.SEND_EMAIL === 'true',
  };
  const missing = [];
  if (settings.ownerKey.length < 24) missing.push('OWNER_KEY needs at least 24 characters');
  if (settings.linkSecret.length < 32) missing.push('LINK_SECRET needs at least 32 characters');
  if (settings.ownerKey === settings.linkSecret) missing.push('OWNER_KEY and LINK_SECRET must differ');
  if (/YOUR_APP/.test(settings.publicUrl) || (!/^https:\/\/[^\s?#]+$/.test(settings.publicUrl) && !/^http:\/\/127\.0\.0\.1:\d+\//.test(settings.publicUrl))) {
    missing.push('PUBLIC_URL must be the https address of this function');
  }
  if (!/^[^\s@]+@[^\s@]+$/.test(settings.mailFrom)) missing.push('MAIL_FROM must be an email address');
  // Not thrown here: the handler answers 500 and names the problem in the log.
  return { ...settings, problem: missing.join('; ') };
}

module.exports = { readList, readSettings };
