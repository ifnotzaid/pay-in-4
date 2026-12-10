# pay-in-4

A small buy-now-pay-later API. An order is split into 4 payments, two weeks apart. The first one is paid at checkout.

Written in TypeScript with Node 22, no external dependencies.

```
npm test
npm start      # http://localhost:3000
```

## Rules

- Amounts are integers in minor units (kuruş / cents). Floats are rejected.
- When the total doesn't divide by 4, the extra kuruş go to the first installments (100.01 = 25.01 + 25.00 + 25.00 + 25.00).
- Installments have to be paid in order.
- Late fee: 10% of the installment, max 100.00, only after a 3-day grace period.
- Refunds first reduce the unpaid installments (starting from the last one). Only the rest is returned to the customer.
- Every POST needs an `Idempotency-Key` header. Sending the same request again with the same key returns the first response, so a retry can't charge twice. Reusing a key with a different body returns 422.

## API

```
POST /plans                          {orderId, amount, currency}
GET  /plans/:id
POST /plans/:id/installments/:n/pay
POST /plans/:id/refunds              {amount}
```

Example:

```
curl -X POST localhost:3000/plans -H "Idempotency-Key: order-A1-try1" -H "content-type: application/json" -d '{"orderId":"A1","amount":12999,"currency":"TRY"}'
```

## Tests

16 tests with `node:test`. They cover:
- splitting and rounding;
- dates across month and year ends, and a leap year;
- payment order, late fees and refunds;
- idempotency;
- the HTTP status codes.

One test creates 200 random plans and checks that paid + still owed + refunded always equals the order total.

## TODO

- Store plans in MySQL or Postgres instead of memory. The idempotency key and the payment update should be saved in the same transaction.
- Lock rows when two payments for the same plan arrive at the same time.
- Connect a real payment provider. Right now `pay` assumes the charge succeeded.
