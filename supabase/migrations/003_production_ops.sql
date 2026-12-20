begin;

-- Sub-millisecond pgvector cold-path FAQ similarity search.
create index if not exists faqs_embedding_hnsw_idx
    on public.faqs using hnsw (embedding extensions.vector_cosine_ops);

-- Tenant-scoped conversation transcript log for production inbox & agent replies.
create table if not exists public.conversation_messages (
    id bigserial primary key,
    store_id uuid not null references public.stores (store_id) on delete cascade,
    sender text not null,
    direction text not null check (direction in ('inbound', 'outbound', 'agent')),
    channel text not null default 'text',
    locale text not null default 'en-IN',
    body text not null,
    intent text,
    order_name text,
    created_at timestamptz not null default now()
);

create index if not exists conversation_messages_thread_idx
    on public.conversation_messages (store_id, sender, created_at desc);

alter table public.conversation_messages enable row level security;
alter table public.conversation_messages force row level security;
revoke all on public.conversation_messages from public, anon, authenticated, service_role;

drop policy if exists store_scope on public.conversation_messages;
create policy store_scope on public.conversation_messages
    for all to bhashacart_app, bhashacart_ops
    using (store_id = nullif(current_setting('app.store_id', true), '')::uuid)
    with check (store_id = nullif(current_setting('app.store_id', true), '')::uuid);

-- Ensure both runtime (bhashacart_app) and ops/admin (bhashacart_ops) roles have the
-- privileges required for Admin API CRUD, FAQ seeding, and worker metrics persistence.
grant usage, select on sequence public.conversation_messages_id_seq to bhashacart_app, bhashacart_ops;
grant select on public.stores to bhashacart_app, bhashacart_ops;
grant select, insert, update, delete on public.faqs to bhashacart_app, bhashacart_ops;
grant select, insert, update on public.handoffs to bhashacart_app, bhashacart_ops;
grant select, insert, update on public.shopify_actions to bhashacart_app, bhashacart_ops;
grant select, insert, update on public.conversation_messages to bhashacart_app, bhashacart_ops;
grant select, insert, update on public.cod_campaigns to bhashacart_app, bhashacart_ops;
grant select, insert, update on public.cod_campaign_items to bhashacart_app, bhashacart_ops;
grant select, insert, update on public.conversation_metrics to bhashacart_app, bhashacart_ops;

commit;
