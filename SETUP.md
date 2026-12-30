# Setting up the private dashboard

Do these in order: Google needs the dashboard's address, which comes from Cloudflare.
Run commands from this folder. Never paste a secret into a file that gets committed, or into a chat.

## 1. Tools

Install Node 24 from nodejs.org, open a new terminal, then:

    npm ci
    npx wrangler login

## 2. Database and first deploy

    npx wrangler d1 create life-dashboard

Say no if it offers to edit the config. Copy the `database_id` it prints over the zeros in
`wrangler.jsonc`. It isn't a secret.

    npm run db:migrate
    npm run deploy

Note the address it prints, like `https://life-dashboard.YOUR-NAME.workers.dev`. Opening it
should say "Not allowed": the dashboard stays locked until step 4 is done.

## 3. Login (Cloudflare Access)

1. In the Cloudflare dashboard: Workers & Pages > life-dashboard > Access tab >
   Protect this Worker behind Access > All traffic. Pick a policy, then Apply Access.
2. In Zero Trust > Access controls > Applications, edit the new application. Make its policy
   allow only your email address.
3. Copy two values: the Application Audience (AUD) tag, under Additional settings, and your
   team domain, like `your-team.cloudflareaccess.com`.

## 4. Settings

Each command asks for the value.

    npx wrangler secret put ACCESS_TEAM_DOMAIN --env=""
    npx wrangler secret put ACCESS_AUD --env=""
    npx wrangler secret put ALLOWED_EMAIL --env=""
    npx wrangler secret put GOOGLE_ACCOUNTS --env=""
    npx wrangler secret put CALENDAR_ACCOUNT --env=""

- `ACCESS_TEAM_DOMAIN`: without `https://`
- `ALLOWED_EMAIL`: the email you log in with
- `GOOGLE_ACCOUNTS`: every Google account to connect, separated by commas
- `CALENDAR_ACCOUNT`: the one whose calendar is shown

This one creates the encryption key and stores it without showing it:

    node -e "console.log('1:' + require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put TOKEN_KEYS --env=""

Open the address again. After logging in you should see an empty dashboard.

## 5. Google app

At console.cloud.google.com, signed in with your personal account:

1. Create a project, then enable the Gmail API and the Google Calendar API in it.
2. Go to Google Auth platform > Branding > Get Started. Enter a name and your email, and choose
   **External**. (Personal mode only works for the account that created the app.)
3. Under Data Access > Add or Remove Scopes, add `gmail.readonly` and `calendar.events.readonly`.
4. Google wants public links before an External app is published, and the dashboard is behind a
   login. Run `npm run deploy:demo` to put the demo online. Under Branding, enter the demo's address
   as the home page, the same address followed by `/privacy` and `/terms` for the other two links,
   and `YOUR-NAME.workers.dev` as the authorized domain. Read both pages first: they are promises
   about your data, so edit `src/legal.ts` if they aren't true for you.
   Then, under Audience, click **Publish app**. In Testing, sign-ins expire after 7 days. You don't need
   to submit the app for verification to use it yourself.
5. Go to Clients > Create Client > Web application. Under Authorized redirect URIs, add your
   address followed by `/connect/google/callback`. Leave the AI-powered agent option off.
6. Copy the client ID and secret right away, since the secret may not be shown again:

        npx wrangler secret put GOOGLE_CLIENT_ID --env=""
        npx wrangler secret put GOOGLE_CLIENT_SECRET --env=""

## 6. Connect

Open the dashboard > Accounts > Connect. Google warns that the app isn't verified. It's your own
app, so choose Advanced, then continue, and tick every box.

If a school account shows an error on Google's page, such as `admin_policy_enforced`, the school
blocks the app, and only its IT department can allow it.

Calendar events appear within 15 minutes.

## 7. Canvas

1. In Canvas, go to Account > Settings > Approved Integrations > New Access Token. Pick an expiry
   date and copy the token right away, since Canvas shows it only once. It works like a password.
2. Save your school's Canvas address and the token:

        npx wrangler secret put CANVAS_URL --env=""
        npx wrangler secret put CANVAS_TOKEN --env=""

Deadlines appear within 15 minutes. When the token expires, the Accounts page says so: make a new
one and run the second command again.

## 8. Slack

Do this once for each workspace, up to two. A workspace may ask an admin to approve the app.

1. Go to api.slack.com/apps > Create New App > From a manifest, pick the workspace, and paste:

        display_information:
          name: Personal Digest
          description: Read-only summary for one person
        oauth_config:
          scopes:
            user:
              - search:read
              - channels:read
        settings:
          token_rotation_enabled: false

2. Choose Install to Workspace and allow it. It can only read what you can already see.
3. Under OAuth & Permissions, copy the User OAuth Token, which starts with `xoxp-`, and save it:

        npx wrangler secret put SLACK_TOKEN_1 --env=""

   Use `SLACK_TOKEN_2` for the second workspace.
