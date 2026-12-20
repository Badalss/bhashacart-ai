from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest

from app.config import Store
from app.schemas import ReturnParameters
from app.shopify_client import Shopify, ShopifyError
from tests.conftest import TEST_SENDER


def _make_order(
    *,
    order_id: str = "gid://shopify/Order/1042",
    name: str = "#1042",
    phone: str | None = "+91 98765-43210",
    shipping_phone: str | None = None,
    cancelled_at: str | None = None,
    financial_status: str = "PENDING",
    fulfillment_status: str = "UNFULFILLED",
    gateways: list[str] | None = None,
    tags: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "id": order_id,
        "name": name,
        "phone": phone,
        "shippingAddress": {"phone": shipping_phone} if shipping_phone is not None else None,
        "cancelledAt": cancelled_at,
        "displayFinancialStatus": financial_status,
        "displayFulfillmentStatus": fulfillment_status,
        "paymentGatewayNames": gateways if gateways is not None else ["Cash on Delivery (COD)"],
        "tags": tags if tags is not None else [],
        "fulfillments": [],
    }


def _shopify_with_responses(store: Store, responses: list[httpx.Response]) -> tuple[Shopify, list[httpx.Request]]:
    recorded: list[httpx.Request] = []
    queue = list(responses)

    def handler(request: httpx.Request) -> httpx.Response:
        recorded.append(request)
        return queue.pop(0)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return Shopify(client, store), recorded


class TestOwns:
    @pytest.mark.parametrize(
        ("phone", "shipping_phone"),
        [
            ("919876543210", None),
            ("+91 98765-43210", None),
            ("9876543210", None),
            (None, "+91 9876543210"),
            ("+91 11111-11111", "9876543210"),
        ],
    )
    def test_owns_accepts_matching_phone_variants(
        self, phone: str | None, shipping_phone: str | None
    ) -> None:
        order = _make_order(phone=phone, shipping_phone=shipping_phone)
        assert Shopify.owns(order, TEST_SENDER) is True

    @pytest.mark.parametrize(
        ("phone", "shipping_phone"),
        [
            ("919999999999", None),
            (None, None),
            ("", ""),
            ("91987654321", None),  # 11 digits != 12-digit sender
        ],
    )
    def test_owns_rejects_mismatched_or_missing_phone(
        self, phone: str | None, shipping_phone: str | None
    ) -> None:
        order = _make_order(phone=phone, shipping_phone=shipping_phone)
        assert Shopify.owns(order, TEST_SENDER) is False


class TestFindOrder:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("query_name", ["#1042", "1042"])
    async def test_find_order_matches_with_and_without_hash(
        self, test_store: Store, query_name: str
    ) -> None:
        order = _make_order(name="#1042")
        shop, recorded = _shopify_with_responses(
            test_store,
            [
                httpx.Response(
                    200,
                    json={"data": {"orders": {"pageInfo": {"hasNextPage": False}, "nodes": [order]}}},
                )
            ],
        )
        try:
            found = await shop.find_order(query_name, TEST_SENDER)
            assert found is not None
            assert found["id"] == order["id"]
            assert len(recorded) == 1
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    async def test_find_order_rejects_when_has_next_page_true(self, test_store: Store) -> None:
        order = _make_order(name="#1042")
        shop, _ = _shopify_with_responses(
            test_store,
            [
                httpx.Response(
                    200,
                    json={"data": {"orders": {"pageInfo": {"hasNextPage": True}, "nodes": [order]}}},
                )
            ],
        )
        try:
            assert await shop.find_order("#1042", TEST_SENDER) is None
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    async def test_find_order_rejects_multiple_exact_matches(self, test_store: Store) -> None:
        nodes = [
            _make_order(order_id="gid://shopify/Order/1", name="#1042"),
            _make_order(order_id="gid://shopify/Order/2", name="1042"),
        ]
        shop, _ = _shopify_with_responses(
            test_store,
            [
                httpx.Response(
                    200,
                    json={"data": {"orders": {"pageInfo": {"hasNextPage": False}, "nodes": nodes}}},
                )
            ],
        )
        try:
            assert await shop.find_order("1042", TEST_SENDER) is None
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    async def test_find_order_rejects_unowned_order(self, test_store: Store) -> None:
        order = _make_order(name="#1042", phone="+91 90000-00000")
        shop, _ = _shopify_with_responses(
            test_store,
            [
                httpx.Response(
                    200,
                    json={"data": {"orders": {"pageInfo": {"hasNextPage": False}, "nodes": [order]}}},
                )
            ],
        )
        try:
            assert await shop.find_order("#1042", TEST_SENDER) is None
        finally:
            await shop.http.aclose()


class TestEligibleCOD:
    @pytest.mark.parametrize("status", ["PENDING", "AUTHORIZED"])
    def test_eligible_cod_passes_for_valid_order(self, test_store: Store, status: str) -> None:
        shop, _ = _shopify_with_responses(test_store, [])
        order = _make_order(financial_status=status, gateways=["Cash on Delivery (COD)"], tags=["new"])
        assert shop.eligible_cod(order) is True

    @pytest.mark.parametrize(
        "overrides",
        [
            {"cancelled_at": "2026-01-01T00:00:00Z"},
            {"financial_status": "PAID"},
            {"gateways": ["Razorpay"]},
            {"tags": ["bhashacart-cod-confirmed"]},
        ],
    )
    def test_eligible_cod_rejects_ineligible_orders(
        self, test_store: Store, overrides: dict[str, Any]
    ) -> None:
        shop, _ = _shopify_with_responses(test_store, [])
        order = _make_order(**overrides)
        assert shop.eligible_cod(order) is False


class TestSoleReturnLine:
    @pytest.mark.asyncio
    async def test_returns_line_id_and_name_for_single_qty_1_item(self, test_store: Store) -> None:
        payload = {
            "data": {
                "returnableFulfillments": {
                    "pageInfo": {"hasNextPage": False},
                    "nodes": [
                        {
                            "returnableFulfillmentLineItems": {
                                "pageInfo": {"hasNextPage": False},
                                "nodes": [
                                    {
                                        "quantity": 1,
                                        "fulfillmentLineItem": {
                                            "id": "gid://shopify/FulfillmentLineItem/555",
                                            "lineItem": {"name": "Cotton Kurta - M"},
                                        },
                                    }
                                ],
                            }
                        }
                    ],
                }
            }
        }
        shop, _ = _shopify_with_responses(test_store, [httpx.Response(200, json=payload)])
        try:
            result = await shop.sole_return_line("gid://shopify/Order/1042")
            assert result == ("gid://shopify/FulfillmentLineItem/555", "Cotton Kurta - M")
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "rf_payload",
        [
            # qty > 1
            {
                "pageInfo": {"hasNextPage": False},
                "nodes": [
                    {
                        "returnableFulfillmentLineItems": {
                            "pageInfo": {"hasNextPage": False},
                            "nodes": [
                                {
                                    "quantity": 2,
                                    "fulfillmentLineItem": {
                                        "id": "gid://shopify/FulfillmentLineItem/1",
                                        "lineItem": {"name": "Kurta"},
                                    },
                                }
                            ],
                        }
                    }
                ],
            },
            # multiple line items
            {
                "pageInfo": {"hasNextPage": False},
                "nodes": [
                    {
                        "returnableFulfillmentLineItems": {
                            "pageInfo": {"hasNextPage": False},
                            "nodes": [
                                {
                                    "quantity": 1,
                                    "fulfillmentLineItem": {
                                        "id": "gid://shopify/FulfillmentLineItem/1",
                                        "lineItem": {"name": "A"},
                                    },
                                },
                                {
                                    "quantity": 1,
                                    "fulfillmentLineItem": {
                                        "id": "gid://shopify/FulfillmentLineItem/2",
                                        "lineItem": {"name": "B"},
                                    },
                                },
                            ],
                        }
                    }
                ],
            },
            # outer hasNextPage=True
            {
                "pageInfo": {"hasNextPage": True},
                "nodes": [
                    {
                        "returnableFulfillmentLineItems": {
                            "pageInfo": {"hasNextPage": False},
                            "nodes": [
                                {
                                    "quantity": 1,
                                    "fulfillmentLineItem": {
                                        "id": "gid://shopify/FulfillmentLineItem/1",
                                        "lineItem": {"name": "A"},
                                    },
                                }
                            ],
                        }
                    }
                ],
            },
            # inner hasNextPage=True
            {
                "pageInfo": {"hasNextPage": False},
                "nodes": [
                    {
                        "returnableFulfillmentLineItems": {
                            "pageInfo": {"hasNextPage": True},
                            "nodes": [
                                {
                                    "quantity": 1,
                                    "fulfillmentLineItem": {
                                        "id": "gid://shopify/FulfillmentLineItem/1",
                                        "lineItem": {"name": "A"},
                                    },
                                }
                            ],
                        }
                    }
                ],
            },
        ],
    )
    async def test_returns_none_for_ambiguous_or_paginated_returns(
        self, test_store: Store, rf_payload: dict[str, Any]
    ) -> None:
        shop, _ = _shopify_with_responses(
            test_store,
            [httpx.Response(200, json={"data": {"returnableFulfillments": rf_payload}})],
        )
        try:
            assert await shop.sole_return_line("gid://shopify/Order/1042") is None
        finally:
            await shop.http.aclose()


class TestMutationsAndThrottling:
    @pytest.mark.asyncio
    async def test_confirm_cod_success_and_user_errors(self, test_store: Store) -> None:
        shop, _ = _shopify_with_responses(
            test_store,
            [
                httpx.Response(
                    200,
                    json={
                        "data": {
                            "tagsAdd": {
                                "node": {"id": "gid://shopify/Order/1042"},
                                "userErrors": [],
                            }
                        }
                    },
                ),
                httpx.Response(
                    200,
                    json={
                        "data": {
                            "tagsAdd": {
                                "node": None,
                                "userErrors": [{"message": "Order not found"}],
                            }
                        }
                    },
                ),
            ],
        )
        try:
            gid = await shop.confirm_cod("gid://shopify/Order/1042")
            assert gid == "gid://shopify/Order/1042"
            with pytest.raises(ShopifyError, match="COD tag change rejected"):
                await shop.confirm_cod("gid://shopify/Order/1042")
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    async def test_request_return_success_and_user_errors(self, test_store: Store) -> None:
        params = ReturnParameters(
            order_id="gid://shopify/Order/1042",
            line_id="gid://shopify/FulfillmentLineItem/555",
        )
        shop, _ = _shopify_with_responses(
            test_store,
            [
                httpx.Response(
                    200,
                    json={
                        "data": {
                            "returnRequest": {
                                "return": {"id": "gid://shopify/Return/777"},
                                "userErrors": [],
                            }
                        }
                    },
                ),
                httpx.Response(
                    200,
                    json={
                        "data": {
                            "returnRequest": {
                                "return": None,
                                "userErrors": [{"message": "Window expired"}],
                            }
                        }
                    },
                ),
            ],
        )
        try:
            gid = await shop.request_return(params)
            assert gid == "gid://shopify/Return/777"
            with pytest.raises(ShopifyError, match="return request rejected"):
                await shop.request_return(params)
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    async def test_retries_on_429_and_graphql_throttled_then_succeeds(
        self, test_store: Store, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        slept: list[float] = []

        async def fast_sleep(delay: float) -> None:
            slept.append(delay)

        monkeypatch.setattr(asyncio, "sleep", fast_sleep)

        shop, recorded = _shopify_with_responses(
            test_store,
            [
                httpx.Response(429, headers={"Retry-After": "0.2"}),
                httpx.Response(
                    200,
                    json={
                        "errors": [{"extensions": {"code": "THROTTLED"}}],
                        "extensions": {
                            "cost": {
                                "requestedQueryCost": 100,
                                "throttleStatus": {"currentlyAvailable": 50, "restoreRate": 100},
                            }
                        },
                    },
                ),
                httpx.Response(200, json={"data": {"order": None}}),
            ],
        )
        try:
            data = await shop.graphql("query { order(id: \"1\") { id } }", {})
            assert data == {"order": None}
            assert len(recorded) == 3
            assert len(slept) == 2
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    async def test_throttle_exceeding_retry_budget_raises_shopify_error(
        self, test_store: Store
    ) -> None:
        shop, _ = _shopify_with_responses(
            test_store,
            [httpx.Response(429, headers={"Retry-After": "5"})],
        )
        try:
            with pytest.raises(ShopifyError, match="retry delay exceeds request budget"):
                await shop.graphql("query { shop { name } }", {})
        finally:
            await shop.http.aclose()

    @pytest.mark.asyncio
    async def test_throttle_exceeding_max_attempts_raises_shopify_error(
        self, test_store: Store, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        async def fast_sleep(_delay: float) -> None:
            return None

        monkeypatch.setattr(asyncio, "sleep", fast_sleep)

        shop, recorded = _shopify_with_responses(
            test_store,
            [
                httpx.Response(429, headers={"Retry-After": "0.1"}),
                httpx.Response(429, headers={"Retry-After": "0.1"}),
                httpx.Response(429, headers={"Retry-After": "0.1"}),
            ],
        )
        try:
            with pytest.raises(ShopifyError, match="throttle budget exhausted"):
                await shop.graphql("query { shop { name } }", {})
            assert len(recorded) == 3
        finally:
            await shop.http.aclose()
