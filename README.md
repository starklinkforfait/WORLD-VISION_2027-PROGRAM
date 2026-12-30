# CBY Church – 2026 Church Award

This project contains the nine-page website and a Node.js backend that sends the three participant verifications to a Telegram administrator. The administrator's APPROVE, REJECT, and INVALID MESSAGE actions edit the original Telegram message. The participant's waiting screen checks the saved decision and moves to the next page or returns to the correction page.

## Files

- `public/index.html` – all nine website pages and the waiting-for-approval screen.
- `server.js` – Express API, PostgreSQL storage, and Telegram bot polling/callback handling.
- `package.json` – dependencies and start command.
- `.env.example` – environment variable template. Never put real secrets in this file.
- `.gitignore` – prevents local secrets and installed packages from being uploaded.

## Required setup

You need:

1. A Telegram bot created with BotFather.
2. The Telegram bot token.
3. The numeric Telegram chat ID where the administrator receives the verification messages. Start a private conversation with the bot first, or add it to the admin group. Restrict the admin group to trusted administrators.
4. A PostgreSQL database. PostgreSQL stores pending verification records and decisions so that a server restart does not lose the approval status.

## Local run

1. Install Node.js 20 or later.
2. Copy `.env.example` to `.env`.
3. Fill in `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID`, and `DATABASE_URL` in `.env`.
4. Run `npm install`.
5. Run `npm start`.
6. Open `http://localhost:3000`.

Never share your bot token or database password. If a token is accidentally exposed, revoke it through BotFather and create a new one.

## Render deployment

1. Upload the complete project folder to a private or public GitHub repository. Do not upload `.env`.
2. In Render, create a **Web Service** connected to that repository.
3. Runtime: Node. Build command: `npm install`. Start command: `npm start`.
4. Create or connect a Render PostgreSQL database and copy its Internal Database URL (or the appropriate connection URL) into the web service's `DATABASE_URL` environment variable.
5. Add these environment variables in Render:
   - `TELEGRAM_BOT_TOKEN` = your BotFather token
   - `TELEGRAM_ADMIN_CHAT_ID` = your admin chat ID
   - `DATABASE_URL` = your PostgreSQL connection URL
   - `PGSSL` = `true` (if your database requires SSL)
   - `NODE_ENV` = `production`
6. Deploy. Open `/api/health` on the deployed website. It should return `ok: true`, `database: connected`, and `telegramConfigured: true`.
7. Open the website and test with a test participant record. Confirm that the correct Telegram message arrives and each button updates that same message.

Run only one live server instance for this bot polling configuration. If you run multiple instances, they can compete for Telegram updates.

## Verification flow

- Stage 1: Page 6 sends full name, email, phone number, and the message entered during the meeting.
- Stage 2: Page 7 sends full name, email, phone number, and the notes entered for the meeting.
- Stage 3: Page 8 sends full name, email, phone number, and the Day 2 meeting notes.
- APPROVE: edits the original Telegram message to APPROVED and moves the participant to the next page.
- REJECT: edits the original Telegram message to REJECTED and shows a rejection notice to the participant.
- INVALID MESSAGE: edits the original Telegram message and automatically returns the participant to the relevant page to correct the response.

The browser must remain open on the waiting page to receive the live status update. The server stores verification records in PostgreSQL. This implementation does not collect payment card details, mobile-money PINs, passwords, or OTPs. Do not ask participants to pay a fee to unlock or claim an award; independently verify any award and travel arrangements.

## Important

The files are ready for configuration and deployment, but they are not live until you enter your own Telegram token, admin chat ID, and PostgreSQL URL and deploy the service. Test the full flow before inviting participants.
