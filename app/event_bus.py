from __future__ import annotations

import asyncio
import json
from collections import deque
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from threading import Lock
from typing import Any


def _enqueue_drop_oldest(queue: asyncio.Queue[dict[str, Any]], event: dict[str, Any]) -> None:
    try:
        queue.put_nowait(event)
    except asyncio.QueueFull:
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            pass


class EventBus:
    """Thread-safe and async-safe in-process pub/sub event bus for FastAPI SSE streams."""

    def __init__(self, *, history_size: int = 100, subscriber_queue_size: int = 64) -> None:
        self._lock = Lock()
        self._seq = 0
        self._next_sub_id = 0
        self._history: deque[dict[str, Any]] = deque(maxlen=max(1, history_size))
        self._subscriber_queue_size = max(1, subscriber_queue_size)
        self._subscribers: dict[
            int, tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]], str | None]
        ] = {}

    def publish(
        self,
        event_type: str,
        payload: dict[str, Any],
        *,
        store_id: str | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            self._seq += 1
            event: dict[str, Any] = {
                "id": str(self._seq),
                "type": str(event_type),
                "store_id": store_id,
                "ts": datetime.now(UTC).isoformat(),
                "data": dict(payload) if isinstance(payload, dict) else {"value": payload},
            }
            self._history.append(event)
            targets = [
                (loop, queue)
                for loop, queue, sub_store_id in self._subscribers.values()
                if sub_store_id is None or store_id is None or sub_store_id == store_id
            ]

        try:
            running_loop: asyncio.AbstractEventLoop | None = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None

        for loop, queue in targets:
            if loop.is_closed():
                continue
            if running_loop is loop:
                _enqueue_drop_oldest(queue, event)
            else:
                try:
                    loop.call_soon_threadsafe(_enqueue_drop_oldest, queue, event)
                except RuntimeError:
                    # Event loop closed between check and dispatch.
                    continue

        return event

    async def subscribe(self, store_id: str | None = None) -> AsyncIterator[dict[str, Any]]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=self._subscriber_queue_size)
        with self._lock:
            self._next_sub_id += 1
            sub_id = self._next_sub_id
            self._subscribers[sub_id] = (loop, queue, store_id)
        try:
            while True:
                yield await queue.get()
        finally:
            with self._lock:
                self._subscribers.pop(sub_id, None)

    def recent(self, limit: int = 20, store_id: str | None = None) -> list[dict[str, Any]]:
        if limit <= 0:
            return []
        with self._lock:
            snapshot = list(self._history)
        if store_id is not None:
            snapshot = [ev for ev in snapshot if ev.get("store_id") in (None, store_id)]
        return snapshot[-limit:]

    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subscribers)

    def clear(self) -> None:
        with self._lock:
            self._history.clear()

    @staticmethod
    def format_sse(event: dict[str, Any]) -> str:
        event_id = str(event.get("id", "")).replace("\r", "").replace("\n", "")
        event_type = str(event.get("type", "message")).replace("\r", "").replace("\n", "")
        data = json.dumps(event, ensure_ascii=False, separators=(",", ":"), default=str)
        return f"id: {event_id}\nevent: {event_type}\ndata: {data}\n\n"


EVENT_BUS = EventBus()


def publish_event(
    event_type: str,
    payload: dict[str, Any],
    *,
    store_id: str | None = None,
) -> dict[str, Any]:
    return EVENT_BUS.publish(event_type, payload, store_id=store_id)


format_sse = EventBus.format_sse
