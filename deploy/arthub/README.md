# ArtHub: standalone deployment

ArtHub runs as its own app on the school's Render account and domain. It shares nothing with the Prooloog instance: not the server, the database, the bot, the secrets or the data.

## Set up

1. Create the school's bot in @BotFather and keep its token private.
2. In the school's Render account: **New > Blueprint**, this repository, Blueprint path `deploy/arthub/render.yaml`. Enter `BOT_TOKEN` and `OWNER_USERNAME` when asked.
3. Add the school's domain to the service (`domains` in the Blueprint or Settings > Custom Domains) and create the DNS record Render shows.
4. The owner opens the bot and sends `/start`: they become the owner.

## Security checklist before real clients

- [ ] The database has no outside access: `ipAllowList: []` (Render > database > Networking shows "no external access").
- [ ] Database on a paid plan, so it has daily backups and point-in-time recovery; the bot's daily `/backup` also reaches the owner.
- [ ] Two-step verification on: the owner's Telegram account, the Render account, the GitHub account with access to the repository.
- [ ] `BOT_TOKEN` is known only to Render. If it was ever shared in a chat or a file, revoke it in @BotFather (`/revoke`) and put the new one in Render.
- [ ] `ANTHROPIC_API_KEY` and `STT_API_KEY` are not set, unless the school agrees that its data may be sent to those services.
- [ ] Only the data the school needs: name, Telegram, phone, attendance. No passport or card numbers; payments go through a payment provider.
- [ ] Content of other Prooloog clients (`public/kit/*`, `forms/*`, `public/works*`) is removed from the school's copy of the code.
- [ ] Before launch: test that a student or teacher sees only their own data (roles and project scopes).
