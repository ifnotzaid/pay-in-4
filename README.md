# Fourlight

**Four payments. Never five.** A small buy-now-pay-later product with **fake money**. You can break the checkout on purpose (double-click, lose the connection, pay from two tabs, lose the bank's answer, crash the server) and see that it still charges once.

**Try it: https://pay-in-4.onrender.com** (free hosting: after a quiet period the first visit can take about a minute)

[![Watch the 35-second demo video](docs/demo.jpg)](docs/demo.mp4)

The screens in the video are recordings of this app.

![The "Break it" page after a server crash: 2 requests sent, 1 charge at the bank](docs/screenshot.jpg)

TypeScript, Node 22, PostgreSQL and React. The server's only runtime dependency is the PostgreSQL client (`pg`).

## Run it

You need Docker.

```
docker compose up --build      # http://localhost:3000
```

There is no login and no card form. Fourlight is not a real company. The shop, the shoppers and the bank are made up.

## What to try

- **Break it:** each button sends real requests. The page shows the server log, what the browser got back, and the ledger entries.
- **Shop:** buy a lamp as one of three made-up shoppers. Approval rules explain every decision.
- **My payments:** move the demo clock to see reminders, automatic payments and late fees. Set the demo card to "Gets declined" to miss a payment. Refund part or all of an order.
- **Shop owner:** sold, collected, owed, past due and refunded. Each total is added up from the orders and again from the ledger, and compared with the bank's statement.

## How it charges once

A payment is two short database transactions with the bank call in between, so no lock is held while waiting for the bank.

1. Save the idempotency key and a pending payment, with the plan row locked.
2. Ask the bank, using the payment's id as the reference.
3. Save the result, the ledger entries and the response for that key, all together.

| What goes wrong | What stops a second charge |
|---|---|
| Double click, or a retry after a lost connection | Same key: the second request gets the first response |
| Two tabs paying at once | Row lock, then 409. A unique index is the last line of defense |
| The bank charges but its answer is lost | A background job asks again with the same bank reference |
| The server crashes half way | The payment is still pending, so the same job finishes it |

More in [docs/DESIGN.md](docs/DESIGN.md).

## Rules

- Amounts are integers in minor units (cents / kuruş). Floats are rejected.
- An order is split into 4 payments, two weeks apart. The first one is paid at checkout.
- When the total doesn't divide by 4, the extra cents go to the first payments (100.01 = 25.01 + 25.00 + 25.00 + 25.00).
- Payments have to be made in order.
- Late fee: 10% of the payment, max 100.00, only after a 3-day grace period.
- Refunds first reduce the unpaid payments, starting from the last one. Only the rest is returned to the card. Late fees are not refunded.
- Approval looks at order size, late payments and a spending limit. It never looks at who the person is.

## API

```
POST /plans                          {orderId, amount, currency}   no approval rules
POST /checkout                       {customerId, productId}       with approval rules
GET  /plans/:id
POST /plans/:id/installments/:n/pay
POST /plans/:id/refunds              {amount}
```

Every POST above needs an `Idempotency-Key` header. Reusing a key with a different body returns 422. If the bank has not answered yet the API returns 202: send the same request again with the same key.

```
curl -X POST localhost:3000/plans -H "Idempotency-Key: order-A1-try1" -H "content-type: application/json" -d '{"orderId":"A1","amount":12999,"currency":"TRY"}'
```

## Tests

```
npm ci
docker compose up -d --wait db
npm test
```

44 tests with `node:test`. The API tests send real HTTP requests to a real PostgreSQL, in a new database for each test file. They cover 10 identical payments at once, 10 different payments at once, lost bank answers, a failure in the middle of saving, refunds racing payments, and a random mix of 60 actions after which orders, ledger and bank must agree.

To work on the page, run `npm start` and `npm run dev:web` next to each other.

## Hosting

The live demo runs on Render's free plan, set up by [render.yaml](render.yaml): one web service and one PostgreSQL database. A new version goes live only after the GitHub checks pass. POST requests are limited to 120 per minute for each address.

## Trade-offs and limits

- "Crash the server" stops one request right after the bank charged, so other visitors are not affected. To crash all of it, run `docker kill pay-in-4-app-1` during a payment and start it again.
- The bank is fake and runs inside the app. A real one would also send webhooks and settlement files.
- "Charged once" depends on the bank handling each reference once. Large payment providers offer this, but it is their promise, not ours.
- The background job checks the database every second. That is simple and survives restarts, but a busy system would want a queue.
- If the bank has not answered, other payments and refunds for that order wait.
- The late fee is worked out when a payment is made, so an unpaid fee is shown to the shopper but is not in the ledger yet.
- The database schema is one file applied at startup. Changing existing tables would need a migration tool.
- There is no login. A visitor is a random id in a cookie. Demo data is deleted after a week without a visit, and data from plain API calls every week.
- The approval rules are examples, not a real credit check.
