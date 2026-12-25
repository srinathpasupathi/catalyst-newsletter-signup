# Prompt

Paste this into your coding agent, in an empty folder.

```text
Set up this newsletter signup in my Catalyst by Zoho project:
https://github.com/srinathpasupathi/catalyst-newsletter-signup

1. Clone the repo. Read AGENTS.md and README.md before you change anything.
2. Check that Node is version 22 or later, then run "npm run setup" and "npm test". Stop if a test fails.
3. Check that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run. Do not ask me for passwords.
4. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
5. Ask me for the name of my newsletter, the exact words people agree to, and the address of my website. Put them in functions/newsletter/newsletter.json, put the same words into example/index.html, and run "npm test" again.
6. Walk me through README step 1 in the console: three tables with every column, Is Unique on the four columns marked there, and no table permissions for App User. Create these for me only if you have a tool for it, and show me the list first.
7. Copy catalyst-config.example.json to catalyst-config.json. Put random values in OWNER_KEY and LINK_SECRET, ask me for MAIL_FROM, and leave SEND_EMAIL on "false". Do not print the secrets and do not commit the file. Tell me to keep a copy of LINK_SECRET.
8. Run "catalyst init" for the project I chose. Keep the catalyst.json from the repo.
9. Show me what you are about to deploy and wait for my yes. Then run "catalyst deploy --only functions:newsletter". Put the real address into PUBLIC_URL and deploy again.
10. Do README step 5 with a made-up address at example.com: sign up, confirm, export, unsubscribe. Tell me what you saw.
11. Give me the form for my website with the right address in it.
12. Remind me to verify the sender address and its domain in Catalyst Mail. Only when I say so, set SEND_EMAIL to "true" and deploy, and let me sign up with my own address.
13. Tell me that this app does not send newsletters, how to use the two CSV files with my mailing tool, and that the consent record is not legal advice.

Keep the unique columns, the same answer for every address and the pinned @zcatalyst versions as they are.

Changes I want: (none)
```
