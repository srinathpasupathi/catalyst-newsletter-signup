'use strict';
const { createHandler } = require('./lib/app');
const { connect } = require('./lib/store');
const { readList, readSettings } = require('./lib/settings');

module.exports = createHandler({ connect, list: readList(require('./newsletter.json')), settings: readSettings(process.env) });
