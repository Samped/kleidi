# Turn on login for the website

Login uses Supabase. It stores each person's email, the vault addresses they linked, and their online wallets. The wallets are encrypted in the browser, so Supabase cannot read the keys.

## 1. Make the project

1. Open an account at [supabase.com](https://supabase.com) and create a project.
2. In **SQL Editor**, paste all of [supabase.sql](supabase.sql) and click **Run**. Do this again whenever that file changes. It keeps what is stored.

## 2. Connect an email service

Supabase's own email sender reaches only members of your team, so visitors would never get their code.

1. Open an account with an email-sending service and get its SMTP details: host, port, user name, and password.
2. In Supabase, open **Authentication**, then the email or SMTP settings. Turn on custom SMTP and enter those details there. Never put the password in this repository.

Codes sent from a domain you own are much less likely to land in spam.

## 3. Put the code in the emails

In **Authentication**, open the email templates. For both **Confirm sign up** (new people) and **Magic link or OTP** (people coming back):

1. Set the subject to `Your Kleidi code`.
2. Replace the whole body with [email.html](email.html). Keep `{{ .Token }}`: Supabase puts the code there.

The login page expects 8 digits. If you change the **Email OTP length** in Supabase, change `CODE_LENGTH` in [app/web.js](app/web.js) too.

The logo in the email loads from the website, so publish the website first.

## 4. Tell the website where it is

Copy the project URL and the **publishable** key (older projects call it `anon`) into [app/config.js](app/config.js). Both are meant to be public. Never use the `secret` or `service_role` key there.

## Try it without Supabase

Run `npm run site -- --test-login` and open the link. This preview shows the code on the page and sends no email.

To use a local dashboard with the preview, start it with the preview's address:

```bash
KLEIDI_SITE=http://127.0.0.1:4750/ npx kleidi ui
```
