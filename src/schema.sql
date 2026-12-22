-- Run at every start. Everything is "if not exists" or "or replace", so running it again is safe.

create table if not exists visitors (
  id          uuid primary key,
  days_ahead  int  not null default 0,          -- the demo clock: real date + this many days
  card        text not null default 'ok',       -- which fake bank card the shopper uses
  last_job_day date not null,                   -- the daily job has run up to this day
  created_at  timestamptz not null default now()
);

alter table visitors add column if not exists last_seen timestamptz not null default now();

create table if not exists plans (
  id             uuid primary key,
  visitor_id     uuid not null references visitors(id),
  order_id       text not null,
  customer_id    text,
  product_id     text,
  currency       text not null,
  total          bigint not null check (total > 0),
  refunded_total bigint not null default 0 check (refunded_total between 0 and total),
  state          text not null check (state in ('pending', 'active', 'declined')),
  created_at     timestamptz not null default now()
);
create index if not exists plans_by_visitor on plans (visitor_id, created_at);

create table if not exists installments (
  plan_id     uuid not null references plans(id),
  index       int  not null check (index between 0 and 3),
  due_date    date not null,
  amount      bigint not null check (amount >= 0),
  late_fee    bigint not null default 0,
  paid_amount bigint not null default 0,
  paid_on     date,
  status      text not null check (status in ('due', 'paid', 'refunded')),
  primary key (plan_id, index)
);

-- One row per request we send to the bank. The id is also the bank reference.
create table if not exists attempts (
  id          uuid primary key,
  visitor_id  uuid not null references visitors(id),
  plan_id     uuid not null references plans(id),
  kind        text not null check (kind in ('charge', 'refund')),
  installment int,
  amount      bigint not null check (amount > 0),
  day         date not null,
  card        text not null,
  run         text,                             -- which "Break it" run this belongs to, if any
  status      text not null default 'pending' check (status in ('pending', 'succeeded', 'declined')),
  tries       int not null default 1,
  next_try_at timestamptz not null,
  created_at  timestamptz not null default now()
);
-- Last line of defense: the database itself refuses a second live charge for an installment.
create unique index if not exists one_live_charge on attempts (plan_id, installment)
  where kind = 'charge' and status in ('pending', 'succeeded');
create index if not exists attempts_to_retry on attempts (next_try_at) where status = 'pending';

create table if not exists idempotency_keys (
  visitor_id  uuid not null references visitors(id),
  key         text not null,
  fingerprint text not null,                    -- hash of method + path + body
  attempt_id  uuid references attempts(id),
  status      int,                              -- null until there is a final answer
  body        json,
  primary key (visitor_id, key)
);
create index if not exists keys_by_attempt on idempotency_keys (attempt_id);

-- Ledger ---------------------------------------------------------------------
create table if not exists ledger_transactions (
  id         bigserial primary key,
  visitor_id uuid not null references visitors(id),
  plan_id    uuid not null references plans(id),
  attempt_id uuid references attempts(id),
  kind       text not null check (kind in ('purchase', 'payment', 'refund', 'refund_sent')),
  currency   text not null,
  day        date not null,
  created_at timestamptz not null default now(),
  unique (attempt_id, kind)                     -- one attempt can only be booked once
);
create index if not exists ledger_by_visitor on ledger_transactions (visitor_id);

create table if not exists ledger_entries (
  transaction_id bigint not null references ledger_transactions(id),
  account        text not null check (account in ('cash', 'shopper_owes', 'owed_to_shop', 'late_fee_income', 'refunds_to_send')),
  amount         bigint not null check (amount <> 0),   -- debit is positive, credit is negative
  primary key (transaction_id, account)
);

create or replace function ledger_must_balance() returns trigger language plpgsql as $$
begin
  if (select sum(amount) from ledger_entries where transaction_id = new.transaction_id) <> 0 then
    raise exception 'ledger transaction % does not add up to zero', new.transaction_id;
  end if;
  return null;
end $$;

create or replace function ledger_is_append_only() returns trigger language plpgsql as $$
begin
  -- One exception: cleanup.ts removes a demo visitor who left, with all of their data.
  if tg_op = 'DELETE' and current_setting('demo.removing_visitors', true) = 'on' then return null; end if;
  raise exception 'the ledger is append-only';
end $$;

-- Checked at commit, when all entries of the transaction are there.
drop trigger if exists balance on ledger_entries;
create constraint trigger balance after insert on ledger_entries
  deferrable initially deferred for each row execute function ledger_must_balance();
drop trigger if exists append_only on ledger_entries;
create trigger append_only before update or delete or truncate on ledger_entries
  for each statement execute function ledger_is_append_only();
drop trigger if exists append_only on ledger_transactions;
create trigger append_only before update or delete or truncate on ledger_transactions
  for each statement execute function ledger_is_append_only();

-- Demo extras ----------------------------------------------------------------
create table if not exists decisions (
  id          bigserial primary key,
  visitor_id  uuid not null references visitors(id),
  customer_id text not null,
  amount      bigint not null,
  approved    boolean not null,
  reason      text not null,
  day         date not null
);

create table if not exists notices (
  id          bigserial primary key,
  visitor_id  uuid not null references visitors(id),
  plan_id     uuid not null references plans(id),
  installment int not null,
  kind        text not null check (kind in ('reminder', 'autopay', 'late_fee')),
  day         date not null,
  message     text not null,
  unique (plan_id, installment, kind)           -- running the daily job twice sends nothing twice
);

-- What the server did, step by step, shown on the "Break it" page.
create table if not exists trace (
  id         bigserial primary key,
  visitor_id uuid not null references visitors(id),
  run        text not null,
  request    text not null,
  actor      text not null,
  message    text not null,
  at         timestamptz not null default clock_timestamp()
);
create index if not exists trace_by_run on trace (visitor_id, run, id);

-- The fake bank. In real life this is another company's database.
create schema if not exists bank;
create table if not exists bank.transfers (
  reference  uuid primary key,
  account    uuid not null,
  kind       text not null check (kind in ('charge', 'refund')),
  amount     bigint not null check (amount > 0),
  currency   text not null,
  result     text not null check (result in ('done', 'declined')),
  created_at timestamptz not null default now()
);
create index if not exists transfers_by_account on bank.transfers (account);
