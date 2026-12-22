# Design

A small buy-now-pay-later system with fake money. The goal is one promise that can be tested by hand:
**whatever goes wrong during a payment, the shopper is charged once.**

## Parts

```
React page  ->  Node API  ->  PostgreSQL        (plans, payment attempts, idempotency keys, ledger)
                   |
                   +------->  fake bank         (its own tables; our code never joins them)
```

`plan.ts` and `money.ts` hold the business rules and know nothing about HTTP or SQL.

## How a payment works

A bank call can take seconds, so we never hold a database lock while waiting for it. A payment is two short transactions with the bank call in between.

1. **Start** (transaction): save the idempotency key, lock the plan row, check the rules, save a `pending` attempt with its own id.
2. **Ask the bank** (no transaction): send the charge, using the attempt id as the bank reference.
3. **Finish** (transaction): lock the plan row, mark the installment paid, write the ledger, save the response under the idempotency key. All or nothing.

If the bank does not answer, we do not know if it charged. The attempt stays `pending` and the API returns 202. A background job sends the *same reference* again. If the bank already charged it, it returns the first result. If it never saw it, it charges now. A crash between any two steps leaves a `pending` attempt, so the same job fixes that too.

| What goes wrong | What stops a second charge |
|---|---|
| Double click, or a retry after a lost connection | Same idempotency key: the second request waits and gets the first response |
| Two tabs paying at once (different keys) | Plan row lock, then "already in progress" (409). A unique index allows one live attempt per installment |
| The bank charges but its answer is lost | Retry with the same bank reference |
| The server dies half way | The pending attempt is picked up by the background job |

## Ledger

Every money movement is one ledger transaction whose entries add up to zero. Debits are positive, credits are negative.

| Event | Entries |
|---|---|
| Purchase | shopper owes +total, owed to shop -total |
| Payment | cash +paid, shopper owes -installment, late fee income -fee |
| Refund decided | owed to shop +refund, shopper owes -(unpaid part), refunds to send -(paid part) |
| Refund sent by the bank | refunds to send +amount, cash -amount |

PostgreSQL enforces it: a trigger rejects a transaction that does not add up to zero, and another one rejects UPDATE and DELETE. The only exception is deleting a demo visitor who left, together with everything that belongs to them.

## Demo visitors and time

Each visitor gets a random id in a cookie. Every row belongs to one visitor and every query filters by it. A visitor's date is the real date plus their own number of extra days. Moving the clock runs the daily job once for each day: reminders, automatic payments on the due date, late-fee notices. Running a day twice changes nothing.

## Left out on purpose

Login, real cards, interest, credit checks, currency conversion, payouts to the shop, fees charged to the shop, a message queue and a migration tool.
