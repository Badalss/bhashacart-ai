begin;

alter table public.handoffs
    add column if not exists resolution_note text;

alter table public.shopify_actions
    add column if not exists reconciliation_status text not null default 'pending'
        check (reconciliation_status in ('pending', 'completed', 'reconciled', 'rejected'));

create table if not exists public.cod_campaigns (
    store_id uuid not null references public.stores,
    campaign_id text not null,
    created_at timestamptz not null default now(),
    primary key (store_id, campaign_id)
);

create table if not exists public.cod_campaign_items (
    store_id uuid not null,
    campaign_id text not null,
    order_name text not null,
    recipient text not null,
    opted_in boolean not null check (opted_in = true),
    status text not null check (status in ('queued', 'sent', 'confirmed', 'skipped')),
    updated_at timestamptz not null default now(),
    primary key (store_id, campaign_id, order_name),
    foreign key (store_id, campaign_id) references public.cod_campaigns (store_id, campaign_id) on delete cascade
);

create table if not exists public.conversation_metrics (
    store_id uuid not null references public.stores,
    event_id text not null,
    channel text not null check (channel in ('text', 'voice', 'button')),
    locale text not null check (locale in ('hi-IN', 'ta-IN', 'bn-IN', 'en-IN')),
    intent_kind text not null,
    outcome text not null,
    latency_ms double precision not null check (latency_ms >= 0),
    created_at timestamptz not null default now(),
    primary key (store_id, event_id)
);

create index if not exists conversation_metrics_recent_idx
    on public.conversation_metrics (store_id, created_at desc);
create index if not exists cod_campaign_items_status_idx
    on public.cod_campaign_items (store_id, campaign_id, status);
create index if not exists handoffs_recent_idx
    on public.handoffs (store_id, created_at desc);

do $role$
begin
    if not exists (select 1 from pg_roles where rolname = 'bhashacart_ops') then
        create role bhashacart_ops nologin nosuperuser nobypassrls in role bhashacart_app;
    end if;
end
$role$;

grant usage on schema public, extensions to bhashacart_ops;

do $policies$
declare relation text;
begin
    foreach relation in array array['cod_campaigns', 'cod_campaign_items', 'conversation_metrics'] loop
        execute format('alter table public.%I enable row level security', relation);
        execute format('alter table public.%I force row level security', relation);
        execute format('revoke all on public.%I from public, anon, authenticated, service_role', relation);
    end loop;

    foreach relation in array array[
        'stores', 'faqs', 'handoffs', 'shopify_actions',
        'cod_campaigns', 'cod_campaign_items', 'conversation_metrics'
    ] loop
        execute format('drop policy if exists store_scope on public.%I', relation);
        execute format(
            'create policy store_scope on public.%I for all to bhashacart_app, bhashacart_ops
             using (store_id = nullif(current_setting(''app.store_id'', true), '''')::uuid)
             with check (store_id = nullif(current_setting(''app.store_id'', true), '''')::uuid)',
            relation
        );
    end loop;
end
$policies$;

grant select, insert on public.conversation_metrics to bhashacart_app;
grant select, insert on public.cod_campaigns to bhashacart_app;
grant select, insert on public.cod_campaign_items to bhashacart_app;
grant update (status, updated_at) on public.cod_campaign_items to bhashacart_app;

grant select on public.stores to bhashacart_ops;
grant select, insert, update, delete on public.faqs to bhashacart_ops;
grant select on public.handoffs to bhashacart_ops;
grant update (resolved_at, resolution_note) on public.handoffs to bhashacart_ops;
grant select on public.shopify_actions to bhashacart_ops;
grant update (provider_id, completed_at, reconciliation_status) on public.shopify_actions to bhashacart_ops;
grant select, insert, update on public.cod_campaigns to bhashacart_ops;
grant select, insert, update on public.cod_campaign_items to bhashacart_ops;
grant select, insert, update on public.conversation_metrics to bhashacart_ops;

commit;
