from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from json import loads
from typing import Any
from uuid import UUID

from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool

FAQ_CACHE_LIMIT = 16
RECONCILIATION_STATUSES = frozenset({"pending", "completed", "reconciled", "rejected"})


def _vector_param(vector: list[float]) -> str:
    return "[" + ",".join(map(str, vector)) + "]"


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def _faq_row(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "faq_id": str(row[0]),
        "locale": row[1],
        "topic": row[2],
        "question": row[3],
        "answer": row[4],
        "embedding_model": row[5],
    }


def _handoff_row(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "event_id": row[0],
        "sender": row[1],
        "reason": row[2],
        "created_at": _iso(row[3]),
        "resolved_at": _iso(row[4]),
        "resolution_note": row[5],
        "status": "resolved" if row[4] is not None else "open",
    }


def _action_row(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "token": row[0],
        "kind": row[1],
        "order_id": row[2],
        "line_id": row[3],
        "provider_id": row[4],
        "created_at": _iso(row[5]),
        "completed_at": _iso(row[6]),
        "reconciliation_status": row[7],
    }


class Repository:
    def __init__(self, pool: AsyncConnectionPool):
        self.pool = pool

    @asynccontextmanager
    async def tenant(self, store_id: UUID) -> AsyncIterator[AsyncConnection]:
        async with self.pool.connection() as conn, conn.transaction():
            await conn.execute("select set_config('app.store_id', %s, true)", (str(store_id),))
            yield conn

    async def faq(
        self, store_id: UUID, locale: str, topic: str, vector: list[float], model: str
    ) -> tuple[str, float, float | None] | None:
        parameter = _vector_param(vector)
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                select answer, 1 - (embedding OPERATOR(extensions.<=>) %s::extensions.vector) as score
                from public.faqs
                where store_id = %s and locale = %s and topic = %s and embedding_model = %s
                    and (embedding OPERATOR(extensions.<#>) embedding) < 0
                order by embedding OPERATOR(extensions.<=>) %s::extensions.vector
                limit 2
            """, (parameter, store_id, locale, topic, model, parameter))
            rows = await cursor.fetchall()
        return (rows[0][0], rows[0][1], rows[1][1] if len(rows) > 1 else None) if rows else None

    async def faq_bucket(
        self, store_id: UUID, locale: str, topic: str, model: str
    ) -> list[tuple[str, list[float]]] | None:
        """Return the entire small policy bucket, or None if it exceeds the cache limit."""
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                select answer, embedding::text
                from public.faqs
                where store_id = %s and locale = %s and topic = %s and embedding_model = %s
                    and (embedding OPERATOR(extensions.<#>) embedding) < 0
                limit %s
            """, (store_id, locale, topic, model, FAQ_CACHE_LIMIT + 1))
            rows = await cursor.fetchall()
        if len(rows) > FAQ_CACHE_LIMIT:
            return None
        return [(answer, loads(vector)) for answer, vector in rows]

    async def handoff(self, store_id: UUID, event: str, sender: str, reason: str) -> None:
        async with self.tenant(store_id) as conn:
            await conn.execute("""
                insert into public.handoffs (store_id, event_id, sender, reason)
                values (%s, %s, %s, %s) on conflict (store_id, event_id) do nothing
            """, (store_id, event, sender, reason))

    async def claim_action(
        self, store_id: UUID, token: str, kind: str, order_id: str, line_id: str | None
    ) -> str:
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                insert into public.shopify_actions (store_id, token, kind, order_id, line_id)
                values (%s, %s, %s, %s, %s) on conflict do nothing returning token
            """, (store_id, token, kind, order_id, line_id))
            if await cursor.fetchone():
                return "claimed"
            cursor = await conn.execute("""
                select provider_id from public.shopify_actions
                where store_id = %s and kind = %s and order_id = %s
                    and line_id is not distinct from %s
            """, (store_id, kind, order_id, line_id))
            row = await cursor.fetchone()
            return "done" if row and row[0] else "review"

    async def finish_action(self, store_id: UUID, token: str, provider_id: str) -> None:
        async with self.tenant(store_id) as conn:
            await conn.execute("""
                update public.shopify_actions set provider_id = %s, completed_at = now()
                where store_id = %s and token = %s
            """, (provider_id, store_id, token))

    async def list_faqs(
        self, store_id: UUID, locale: str | None = None, topic: str | None = None
    ) -> list[dict[str, Any]]:
        clauses = ["store_id = %s"]
        params: list[Any] = [store_id]
        if locale is not None:
            clauses.append("locale = %s")
            params.append(locale)
        if topic is not None:
            clauses.append("topic = %s")
            params.append(topic)
        where = " and ".join(clauses)
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute(f"""
                select faq_id, locale, topic, question, answer, embedding_model
                from public.faqs
                where {where}
                order by locale, topic, faq_id
            """, tuple(params))
            rows = await cursor.fetchall()
        return [_faq_row(row) for row in rows]

    async def get_faq(self, store_id: UUID, faq_id: UUID | str) -> dict[str, Any] | None:
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                select faq_id, locale, topic, question, answer, embedding_model
                from public.faqs
                where store_id = %s and faq_id = %s
            """, (store_id, faq_id))
            row = await cursor.fetchone()
        return _faq_row(row) if row is not None else None

    async def create_faq(
        self,
        store_id: UUID,
        locale: str,
        topic: str,
        question: str,
        answer: str,
        embedding_model: str,
        vector: list[float],
    ) -> dict[str, Any]:
        parameter = _vector_param(vector)
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                insert into public.faqs
                    (store_id, locale, topic, question, answer, embedding_model, embedding)
                values (%s, %s, %s, %s, %s, %s, %s::extensions.vector)
                returning faq_id, locale, topic, question, answer, embedding_model
            """, (store_id, locale, topic, question, answer, embedding_model, parameter))
            row = await cursor.fetchone()
        if row is None:
            raise RuntimeError("FAQ insert returned no row")
        return _faq_row(row)

    async def update_faq(
        self,
        store_id: UUID,
        faq_id: UUID | str,
        locale: str,
        topic: str,
        question: str,
        answer: str,
        embedding_model: str,
        vector: list[float],
    ) -> dict[str, Any] | None:
        parameter = _vector_param(vector)
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                update public.faqs
                set locale = %s, topic = %s, question = %s, answer = %s,
                    embedding_model = %s, embedding = %s::extensions.vector
                where store_id = %s and faq_id = %s
                returning faq_id, locale, topic, question, answer, embedding_model
            """, (locale, topic, question, answer, embedding_model, parameter, store_id, faq_id))
            row = await cursor.fetchone()
        return _faq_row(row) if row is not None else None

    async def delete_faq(self, store_id: UUID, faq_id: UUID | str) -> bool:
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                delete from public.faqs
                where store_id = %s and faq_id = %s
                returning faq_id
            """, (store_id, faq_id))
            return await cursor.fetchone() is not None

    async def list_handoffs(
        self, store_id: UUID, status: str = "all"
    ) -> list[dict[str, Any]]:
        if status == "all":
            extra = ""
        elif status == "open":
            extra = " and resolved_at is null"
        elif status == "resolved":
            extra = " and resolved_at is not null"
        else:
            raise ValueError(f"invalid handoff status: {status}")
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute(f"""
                select event_id, sender, reason, created_at, resolved_at, resolution_note
                from public.handoffs
                where store_id = %s{extra}
                order by created_at desc
            """, (store_id,))
            rows = await cursor.fetchall()
        return [_handoff_row(row) for row in rows]

    async def resolve_handoff(
        self, store_id: UUID, event_id: str, resolution_note: str
    ) -> dict[str, Any] | None:
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                update public.handoffs
                set resolved_at = coalesce(resolved_at, now()), resolution_note = %s
                where store_id = %s and event_id = %s
                returning event_id, sender, reason, created_at, resolved_at, resolution_note
            """, (resolution_note, store_id, event_id))
            row = await cursor.fetchone()
        return _handoff_row(row) if row is not None else None

    async def list_actions(self, store_id: UUID) -> list[dict[str, Any]]:
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                select token, kind, order_id, line_id, provider_id,
                       created_at, completed_at, reconciliation_status
                from public.shopify_actions
                where store_id = %s
                order by created_at desc
            """, (store_id,))
            rows = await cursor.fetchall()
        return [_action_row(row) for row in rows]

    async def reconcile_action(
        self,
        store_id: UUID,
        token: str,
        provider_id: str | None,
        reconciliation_status: str,
    ) -> dict[str, Any] | None:
        if reconciliation_status not in RECONCILIATION_STATUSES:
            raise ValueError(f"invalid reconciliation status: {reconciliation_status}")
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                update public.shopify_actions
                set provider_id = coalesce(%s, provider_id),
                    completed_at = case
                        when %s in ('completed', 'reconciled') then coalesce(completed_at, now())
                        else completed_at
                    end,
                    reconciliation_status = %s
                where store_id = %s and token = %s
                returning token, kind, order_id, line_id, provider_id,
                          created_at, completed_at, reconciliation_status
            """, (provider_id, reconciliation_status, reconciliation_status, store_id, token))
            row = await cursor.fetchone()
        return _action_row(row) if row is not None else None

    async def record_conversation_event(
        self,
        store_id: UUID,
        event_id: str,
        channel: str,
        locale: str,
        intent_kind: str,
        outcome: str,
        latency_ms: float,
    ) -> None:
        async with self.tenant(store_id) as conn:
            await conn.execute("""
                insert into public.conversation_metrics
                    (store_id, event_id, channel, locale, intent_kind, outcome, latency_ms)
                values (%s, %s, %s, %s, %s, %s, %s)
                on conflict (store_id, event_id) do nothing
            """, (store_id, event_id, channel, locale, intent_kind, outcome, max(0.0, float(latency_ms))))

    async def list_recent_events(
        self, store_id: UUID, limit: int = 25
    ) -> list[dict[str, Any]]:
        bounded = max(1, min(limit, 200))
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                select event_id, channel, locale, intent_kind, outcome, latency_ms, created_at
                from public.conversation_metrics
                where store_id = %s
                order by created_at desc
                limit %s
            """, (store_id, bounded))
            rows = await cursor.fetchall()
        return [
            {
                "event_id": row[0],
                "channel": row[1],
                "locale": row[2],
                "intent_kind": row[3],
                "outcome": row[4],
                "latency_ms": float(row[5] or 0.0),
                "created_at": _iso(row[6]),
            }
            for row in rows
        ]

    async def record_campaign_item(
        self,
        store_id: UUID,
        campaign_id: str,
        order_name: str,
        recipient: str,
        opted_in: bool,
        status: str,
    ) -> None:
        async with self.tenant(store_id) as conn:
            await conn.execute("""
                insert into public.cod_campaigns (store_id, campaign_id)
                values (%s, %s)
                on conflict (store_id, campaign_id) do nothing
            """, (store_id, campaign_id))
            await conn.execute("""
                insert into public.cod_campaign_items
                    (store_id, campaign_id, order_name, recipient, opted_in, status)
                values (%s, %s, %s, %s, %s, %s)
                on conflict (store_id, campaign_id, order_name) do update
                    set status = excluded.status, updated_at = now()
            """, (store_id, campaign_id, order_name, recipient, opted_in, status))

    async def list_campaigns(self, store_id: UUID) -> list[dict[str, Any]]:
        async with self.tenant(store_id) as conn:
            cursor = await conn.execute("""
                select
                    c.campaign_id,
                    c.created_at,
                    count(i.order_name) as total_items,
                    count(*) filter (where i.status = 'queued') as queued,
                    count(*) filter (where i.status = 'sent') as sent,
                    count(*) filter (where i.status = 'confirmed') as confirmed,
                    count(*) filter (where i.status = 'skipped') as skipped
                from public.cod_campaigns c
                left join public.cod_campaign_items i
                    on c.store_id = i.store_id and c.campaign_id = i.campaign_id
                where c.store_id = %s
                group by c.campaign_id, c.created_at
                order by c.created_at desc
            """, (store_id,))
            rows = await cursor.fetchall()
        return [
            {
                "campaign_id": row[0],
                "created_at": _iso(row[1]),
                "total_items": row[2],
                "queued": row[3],
                "sent": row[4],
                "confirmed": row[5],
                "skipped": row[6],
            }
            for row in rows
        ]
