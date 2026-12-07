# pay to reach

An email agent that guards your inbox. Strangers put down a $1 deposit to reach you and always get it back.

Built on [AgentMail](https://agentmail.to) for the AgentMail hackathon. Payments run through Stripe (test mode).

## how it works

1. A stranger emails the agent's address.
2. The agent replies in the same thread with a link to put down a $1 deposit.
3. Once it's paid, the agent forwards the email to the real recipient.
4. **The recipient replies** to the forward. The agent passes the reply back to the stranger and refunds the $1.
5. **No reply in 30 days:** the agent refunds the $1 automatically and tells the stranger.

The recipient never gets the money. The deposit is just friction that spammers won't bother with, and the recipient's real address stays hidden behind the agent.

The agent hears about new mail over AgentMail's WebSocket, so it needs no public webhook URL. Every state is also an AgentMail label on the original email (`pw-held`, `pw-delivered`, `pw-replied`, `pw-expired`).

### why not x402

AgentMail's x402 integration lets an agent pay for AgentMail's own API. It doesn't move money from a sender to anyone else, so the sender side uses a Stripe Checkout link.

## run it

```bash
npm install
cp .env.example .env
npm start
```

Open http://localhost:3040.

| key | what |
| --- | --- |
| `AGENTMAIL_API_KEY` | org key from console.agentmail.to |
| `STRIPE_SECRET_KEY` | a test key (`sk_test_...`); live keys are refused unless `ALLOW_LIVE_STRIPE=1` |
| `INBOX_USERNAME` | the agent's address is `<this>@agentmail.to` |
| `RECIPIENT_EMAIL` | where paid emails go; an `@agentmail.to` address is created and shown on the dashboard |
| `STRANGER_USERNAME` | optional demo inbox that plays the sender on the dashboard |
| `OWNER_NAME` | the name the agent uses in its emails |
| `PRICE_CENTS` | default 100 |
| `REPLY_WINDOW_SECONDS` | default 2592000 (30 days); use 90 to show the automatic refund live |
| `BASE_URL` | where pay links point; `http://localhost:3040` for a laptop demo |
| `DASHBOARD_KEY` | set this if `BASE_URL` is public; open the dashboard with `/?key=...` |

For people to pay from their own phones, `BASE_URL` has to be public, for example with `cloudflared tunnel --url http://localhost:3040`.

## demo

The dashboard has three columns: **the stranger**, **the agent**, and **the recipient's inbox**.

1. Write an email in the stranger column and send it to the agent.
2. The pay link shows up in the stranger's inbox. Click it and pay with Stripe's test card `4242 4242 4242 4242`.
3. The email appears in the recipient's inbox with a note about the deposit.
4. Reply from the recipient column. The stranger gets the reply plus "your $1 deposit was refunded".
5. Send a second one, pay, and don't reply. With `REPLY_WINDOW_SECONDS=90` it refunds itself after 90 seconds.
