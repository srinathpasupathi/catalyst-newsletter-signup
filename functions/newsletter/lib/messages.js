'use strict';
// The text of the two emails. Change the words here, keep the links.

function messages(list, settings) {
  const link = (route, token) => `${settings.publicUrl}/${route}?token=${token}`;
  const unsubscribeUrl = (token) => link('unsubscribe', token);
  return {
    unsubscribeUrl,
    confirm: (token) => ({
      subject: `Please confirm: ${list.listName}`,
      text: [
        `Somebody entered this address to get ${list.listName}. If that was you, open this page and press the button:`,
        link('confirm', token),
        `The link works for ${list.linkHours} hours. You agreed to this:\n"${list.consentText}"`,
        'If it was not you, do nothing. You will not be added to the list.',
      ].join('\n\n'),
    }),
    alreadyThere: (token) => ({
      subject: `You already get ${list.listName}`,
      text: [
        `Somebody entered this address to get ${list.listName}. It is already on the list, so there is nothing to do.`,
        ...(token ? [`To unsubscribe, open this page and press the button:\n${unsubscribeUrl(token)}`] : []),
      ].join('\n\n'),
    }),
  };
}

module.exports = { messages };
