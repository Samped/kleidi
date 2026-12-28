# Turn on login for the website

Login uses Supabase. It stores each person's email and the vault addresses they linked. It never holds a key.

## 1. Make the project

1. Open an account at [supabase.com](https://supabase.com) and create a project.
2. In **SQL Editor**, paste all of [supabase.sql](supabase.sql) and click **Run**.

## 2. Connect an email service

Supabase's own email sender reaches only members of your team, so visitors would never get their code.

1. Open an account with an email-sending service and get its SMTP details: host, port, user name, and password.
2. In Supabase, open **Authentication**, then the email or SMTP settings. Turn on custom SMTP and enter those details there. Never put the password in this repository.

Codes sent from a domain you own are much less likely to land in spam.

## 3. Put the code in the emails

In **Authentication**, open the email templates. Change both **Confirm signup** (new people) and **Magic Link** (people coming back) to this:

```html
<h2>Your Kleidi code</h2>
<p>Enter this code to log in: <strong>{{ .Token }}</strong></p>
<p>If you did not ask for it, ignore this email.</p>
```

## 4. Tell the website where it is

Copy the project URL and the **publishable** key (older projects call it `anon`) into [app/config.js](app/config.js). Both are meant to be public. Never use the `secret` or `service_role` key there.

## Try it without Supabase

Run `npm run site` and open the link. While `config.js` is empty, the preview has a test login that shows the code on the page and sends no email.

To use a local dashboard with the preview, start it with the preview's address:

```bash
KLEIDI_SITE=http://127.0.0.1:4750/ npx kleidi ui
```
