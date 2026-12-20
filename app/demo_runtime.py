from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import math
import os
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from time import monotonic, perf_counter, time
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import httpx
from pydantic import SecretStr

from . import telemetry
from .ai_orchestrator import (
    ORDER_TOKEN,
    PRIVATE_INPUT,
    Orchestrator,
    normalize_digits,
    rank_faqs,
)
from .config import BULK_QUEUE, HIGH_QUEUE, Locale, Store, settings
from .repository import FAQ_CACHE_LIMIT, RECONCILIATION_STATUSES
from .schemas import WhatsAppMessage

DEMO_PHONE_ID = "919876500001"
DEMO_STORE_ID = UUID("a2a719aa-e76b-4f92-9070-6ce53a33beb9")
DEMO_DISPLAY_NAME = "Kaveri Looms & Botanics"
DEMO_CUSTOMER_PHONE = "919876543210"
DEMO_OTHER_PHONE = "919811122233"

EMBEDDING_DIM = 768
CONCEPT_BLOCK = 16
LEXICAL_OFFSET = 384

# Tiny valid MPEG-1 Layer 3 frame header + zeroed frame payload for mock MP3 TTS output.
_DEMO_MP3_BYTES = b"\xff\xfb\x90\x00" + (b"\x00" * 413) * 4
_DEMO_OGG_BYTES = b"OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00demo-voice-note-audio"

LOCALE_LABELS: dict[str, str] = {
    "hi-IN": "Hindi / Hinglish",
    "ta-IN": "Tamil / Tanglish",
    "bn-IN": "Bengali / Banglish",
    "en-IN": "Indian English",
}

# Cross-script semantic concept dictionary mapped to disjoint 16-dim subspaces in [0, 384).
_SEMANTIC_CONCEPTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "return_policy",
        (
            "return", "returns", "wapas", "vapas", "वापसी", "वापस", "ரிட்டர்ன்",
            "திருப்பி", "রিটার্ন", "ফেরত", "ferot", "thiruppi", "returnable",
            "send back", "tag", "tags", "unused", "बिना उपयोग", "பயன்படுத்தாத", "অব্যবহৃত",
        ),
    ),
    (
        "refund_timeline",
        (
            "refund", "refunds", "रिफंड", "ரீஃபண்ட்", "রিফান্ড", "money back",
            "paisa", "paise", "पैसे", "பணம் திரும்ப", "টাকা ফেরত", "bank", "credited",
        ),
    ),
    (
        "exchange_size",
        (
            "exchange", "एक्सचेंज", "बदल", "बदलना", "size", "साइज", "மாற்று", "மாற்ற",
            "அளவு", "বদল", "সাইজ", "swap", "replace", "replacement", "fit",
        ),
    ),
    (
        "shipping_time",
        (
            "shipping", "delivery", "dispatch", "डिलीवरी", "शिपिंग", "डिस्पैच",
            "டெலிவரி", "ஷிப்பிங்", "ডেলিভারি", "শিপিং", "metro", "courier",
            "delhivery", "bluedart", "kab tak", "how long",
        ),
    ),
    (
        "shipping_cost",
        (
            "free", "free shipping", "shipping charge", "shipping charges", "delivery charge",
            "delivery fee", "फ्री", "शुल्क", "चार्ज", "charge", "charges", "cost",
            "இலவச", "கட்டணம்", "ফ্রি", "চার্জ", "free delivery", "kitna charge",
        ),
    ),
    (
        "cod_policy",
        (
            "cod", "cash on delivery", "कैश ऑन डिलीवरी", "नकद", "கேஷ் ஆன் டெலிவரி",
            "பணம் கொடுத்து", "ক্যাশ অন ডেলিভারি", "ক্যাশ", "cash", "limit",
            "eligibility", "eligible", "पुष्टि", "உறுதி", "নিশ্চিত", "confirm", "confirmation",
        ),
    ),
    (
        "payment_methods",
        (
            "payment", "payments", "pay", "upi", "gpay", "phonepe", "paytm", "card",
            "credit", "debit", "netbanking", "razorpay", "भुगतान", "पेमेंट",
            "யுபிஐ", "கட்டண", "கார்டு", "পেমেন্ট", "ইউপিআই", "কার্ড", "wallet",
            "prepaid", "online", "modes", "options", "methods", "विकल्प",
        ),
    ),
    (
        "general_store",
        (
            "authentic", "handloom", "organic", "cotton", "silk", "botanical", "weaver",
            "artisan", "paraben", "fabric", "care", "wash", "शुद्ध", "हैंडलूम", "ऑर्गेनिक",
            "कपड़े", "कावेरी", "kaveri", "கைத்தறி", "இயற்கை", "তাঁত", "জৈব", "quality",
            "natural", "saree", "kurta", "serum", "gift", "store", "brand",
        ),
    ),
)

_BASELINE_TELEMETRY_SAMPLES: dict[str, tuple[float, ...]] = {
    "webhook_queue": (11.4, 14.2, 16.8, 19.5, 22.1, 24.0),
    "live_queue_age": (14.0, 18.5, 21.2, 24.8, 29.3, 33.1),
    "whatsapp_media_download": (46.0, 52.3, 58.9, 64.2, 71.5),
    "asr": (142.0, 158.4, 171.2, 186.5, 198.0, 209.4),
    "llm_ttft": (94.0, 112.5, 128.0, 144.3, 162.8, 179.0),
    "llm_total": (132.0, 154.0, 171.5, 194.2, 212.0, 236.5),
    "faq_cache": (2.8, 3.4, 4.1, 5.2, 6.0, 7.1),
    "faq_embedding": (54.0, 62.5, 71.0, 79.4, 88.2),
    "faq_cache_rank": (0.9, 1.2, 1.5, 1.8, 2.3),
    "faq_pgvector": (17.5, 21.0, 25.4, 29.8, 34.1),
    "shopify_api": (82.0, 94.5, 102.0, 108.4, 114.2, 118.6),
    "tts_first_chunk": (78.0, 88.5, 96.4, 104.0, 112.5, 117.2),
    "tts_total": (172.0, 195.0, 218.4, 244.0, 268.5),
    "whatsapp_send": (52.0, 61.5, 68.0, 74.2, 83.0),
    "live_ingress_to_response_ready": (298.0, 345.0, 412.0, 468.5, 534.0, 618.0, 672.0),
    "live_worker_total": (342.0, 396.0, 458.0, 524.0, 598.0, 685.0),
}


def is_demo_mode() -> bool:
    env_flag = os.getenv("DEMO_MODE", "").strip().lower() in {"1", "true", "yes", "on"}
    if env_flag:
        return True
    try:
        return bool(getattr(settings(), "demo_mode", False))
    except (RuntimeError, ValueError):
        return False


def demo_store() -> Store:
    return Store(
        store_id=DEMO_STORE_ID,
        shop_domain="kaveri-looms.myshopify.com",
        shopify_token=SecretStr("demo-shopify-token"),
        whatsapp_token=SecretStr("demo-whatsapp-token"),
        bulk_api_token=SecretStr("demo-bulk-api-token"),
        locale="hi-IN",
        cod_template="cod_confirmation_v2",
        cod_template_language="hi",
        cod_gateways=("Cash on Delivery (COD)", "Manual COD"),
    )


def _iso_ago(*, minutes: int = 0, hours: int = 0, days: int = 0) -> str:
    dt = datetime.now(UTC) - timedelta(days=days, hours=hours, minutes=minutes)
    return dt.isoformat()


def _tokenize_for_embed(text: str) -> list[str]:
    lowered = normalize_digits(text).casefold()
    return re.findall(r"[\w\u0900-\u097f\u0980-\u09ff\u0b80-\u0bff]+", lowered)


def _hash_bucket(token: str, salt: str, width: int) -> tuple[int, float]:
    digest = hashlib.blake2b(f"{salt}:{token}".encode(), digest_size=8).digest()
    val = int.from_bytes(digest[:4], "big")
    sign = 1.0 if (digest[4] & 1) else -1.0
    return val % width, sign


def demo_embed(text: str) -> list[float]:
    """Deterministic 768-dim local semantic embedding with cross-script D2C concept clusters."""
    vec = [0.0] * EMBEDDING_DIM
    normalized = normalize_digits(text or "").casefold().strip()
    tokens = _tokenize_for_embed(normalized)
    token_set = set(tokens)

    # 1. Cross-script semantic concept activations in dims [0, 384)
    concept_hits: dict[str, int] = {}
    for name, keywords in _SEMANTIC_CONCEPTS:
        hits = 0
        for kw in keywords:
            if " " in kw:
                if kw in normalized:
                    hits += 2
            elif kw in token_set or (len(kw) >= 4 and kw in normalized):
                hits += 1
        if hits > 0:
            concept_hits[name] = hits

    # Sharpen specialized sub-intents so sibling FAQs in the same bucket separate cleanly.
    if "shipping_cost" in concept_hits:
        concept_hits.pop("shipping_time", None)
    if "exchange_size" in concept_hits:
        concept_hits.pop("return_policy", None)

    matched_concepts = len(concept_hits)
    for idx, (name, _keywords) in enumerate(_SEMANTIC_CONCEPTS):
        hits = concept_hits.get(name, 0)
        if hits > 0:
            strength = 4.5 + min(hits, 4) * 0.35
            base = idx * CONCEPT_BLOCK
            for offset in range(CONCEPT_BLOCK):
                vec[base + offset] += strength

    # 2. Lexical + character n-gram hash features in dims [384, 768)
    lex_width = EMBEDDING_DIM - LEXICAL_OFFSET
    lex = [0.0] * lex_width
    for tok in tokens:
        slot, sign = _hash_bucket(tok, "tok", lex_width)
        lex[slot] += sign * 1.4
        padded = f"^{tok}$"
        for n in (3, 4):
            if len(padded) >= n:
                for i in range(len(padded) - n + 1):
                    gram = padded[i : i + n]
                    g_slot, g_sign = _hash_bucket(gram, f"ng{n}", lex_width)
                    lex[g_slot] += g_sign * 0.45

    lex_norm = math.hypot(*lex)
    lex_weight = 1.2 if matched_concepts > 0 else 1.0
    if lex_norm > 0:
        scale = lex_weight / lex_norm
        for i, val in enumerate(lex):
            vec[LEXICAL_OFFSET + i] = val * scale

    norm = math.hypot(*vec)
    if norm == 0.0:
        vec[LEXICAL_OFFSET] = 1.0
        return vec
    return [round(v / norm, 6) for v in vec]


def _seed_orders() -> dict[str, dict[str, Any]]:
    orders = [
        {
            "id": "gid://shopify/Order/5001042",
            "name": "#1042",
            "created_at": _iso_ago(days=2, hours=5),
            "phone": f"+{DEMO_CUSTOMER_PHONE}",
            "shippingAddress": {
                "phone": f"+{DEMO_CUSTOMER_PHONE}",
                "city": "Bengaluru",
                "province": "Karnataka",
            },
            "cancelledAt": None,
            "displayFinancialStatus": "PENDING",
            "displayFulfillmentStatus": "IN_TRANSIT",
            "paymentGatewayNames": ["Cash on Delivery (COD)"],
            "tags": ["bhashacart-cod-confirmed"],
            "fulfillments": [
                {"trackingInfo": [{"company": "Delhivery", "number": "DLV847291042"}]}
            ],
            "total_inr": 2499,
            "items": [
                {
                    "name": "Kanchipuram Cotton Kurta - Indigo (M)",
                    "quantity": 1,
                    "fulfillment_line_id": "gid://shopify/FulfillmentLineItem/90010421",
                }
            ],
            "returnable_fulfillments": [],
        },
        {
            "id": "gid://shopify/Order/5001043",
            "name": "#1043",
            "created_at": _iso_ago(hours=9),
            "phone": f"+{DEMO_CUSTOMER_PHONE}",
            "shippingAddress": {
                "phone": f"+{DEMO_CUSTOMER_PHONE}",
                "city": "Jaipur",
                "province": "Rajasthan",
            },
            "cancelledAt": None,
            "displayFinancialStatus": "PENDING",
            "displayFulfillmentStatus": "UNFULFILLED",
            "paymentGatewayNames": ["Cash on Delivery (COD)"],
            "tags": [],
            "fulfillments": [],
            "total_inr": 1850,
            "items": [
                {
                    "name": "Chanderi Botanical Dupatta - Saffron",
                    "quantity": 1,
                    "fulfillment_line_id": "gid://shopify/FulfillmentLineItem/90010431",
                }
            ],
            "returnable_fulfillments": [],
        },
        {
            "id": "gid://shopify/Order/5001044",
            "name": "#1044",
            "created_at": _iso_ago(days=4, hours=2),
            "phone": f"+{DEMO_CUSTOMER_PHONE}",
            "shippingAddress": {
                "phone": f"+{DEMO_CUSTOMER_PHONE}",
                "city": "Chennai",
                "province": "Tamil Nadu",
            },
            "cancelledAt": None,
            "displayFinancialStatus": "PAID",
            "displayFulfillmentStatus": "DELIVERED",
            "paymentGatewayNames": ["Razorpay UPI"],
            "tags": ["delivered"],
            "fulfillments": [
                {"trackingInfo": [{"company": "BlueDart", "number": "BD773190044"}]}
            ],
            "total_inr": 1690,
            "items": [
                {
                    "name": "Kumkumadi Glow Botanical Serum 30ml",
                    "quantity": 1,
                    "fulfillment_line_id": "gid://shopify/FulfillmentLineItem/90010441",
                }
            ],
            "returnable_fulfillments": [
                {
                    "items": [
                        {
                            "id": "gid://shopify/FulfillmentLineItem/90010441",
                            "name": "Kumkumadi Glow Botanical Serum 30ml",
                            "quantity": 1,
                        }
                    ]
                }
            ],
        },
        {
            "id": "gid://shopify/Order/5001045",
            "name": "#1045",
            "created_at": _iso_ago(days=5, hours=1),
            "phone": f"+{DEMO_CUSTOMER_PHONE}",
            "shippingAddress": {
                "phone": f"+{DEMO_CUSTOMER_PHONE}",
                "city": "Kolkata",
                "province": "West Bengal",
            },
            "cancelledAt": None,
            "displayFinancialStatus": "PAID",
            "displayFulfillmentStatus": "DELIVERED",
            "paymentGatewayNames": ["Razorpay UPI"],
            "tags": ["delivered"],
            "fulfillments": [
                {"trackingInfo": [{"company": "Delhivery", "number": "DLV847291045"}]}
            ],
            "total_inr": 3480,
            "items": [
                {
                    "name": "Jamdani Handloom Stole - Ivory",
                    "quantity": 1,
                    "fulfillment_line_id": "gid://shopify/FulfillmentLineItem/90010451",
                },
                {
                    "name": "Vetiver Mist Toner 100ml",
                    "quantity": 1,
                    "fulfillment_line_id": "gid://shopify/FulfillmentLineItem/90010452",
                },
            ],
            "returnable_fulfillments": [
                {
                    "items": [
                        {
                            "id": "gid://shopify/FulfillmentLineItem/90010451",
                            "name": "Jamdani Handloom Stole - Ivory",
                            "quantity": 1,
                        },
                        {
                            "id": "gid://shopify/FulfillmentLineItem/90010452",
                            "name": "Vetiver Mist Toner 100ml",
                            "quantity": 1,
                        },
                    ]
                }
            ],
        },
        {
            "id": "gid://shopify/Order/5001046",
            "name": "#1046",
            "created_at": _iso_ago(hours=14),
            "phone": f"+{DEMO_CUSTOMER_PHONE}",
            "shippingAddress": {
                "phone": f"+{DEMO_CUSTOMER_PHONE}",
                "city": "Mumbai",
                "province": "Maharashtra",
            },
            "cancelledAt": None,
            "displayFinancialStatus": "PAID",
            "displayFulfillmentStatus": "UNFULFILLED",
            "paymentGatewayNames": ["Razorpay UPI"],
            "tags": ["prepaid"],
            "fulfillments": [],
            "total_inr": 2190,
            "items": [
                {
                    "name": "Mangalgiri Handloom Shirt - Olive (L)",
                    "quantity": 1,
                    "fulfillment_line_id": "gid://shopify/FulfillmentLineItem/90010461",
                }
            ],
            "returnable_fulfillments": [],
        },
        {
            "id": "gid://shopify/Order/5001047",
            "name": "#1047",
            "created_at": _iso_ago(hours=6),
            "phone": f"+{DEMO_OTHER_PHONE}",
            "shippingAddress": {
                "phone": f"+{DEMO_OTHER_PHONE}",
                "city": "Pune",
                "province": "Maharashtra",
            },
            "cancelledAt": None,
            "displayFinancialStatus": "PENDING",
            "displayFulfillmentStatus": "UNFULFILLED",
            "paymentGatewayNames": ["Cash on Delivery (COD)"],
            "tags": [],
            "fulfillments": [],
            "total_inr": 2799,
            "items": [
                {
                    "name": "Tussar Silk Festive Saree - Marigold",
                    "quantity": 1,
                    "fulfillment_line_id": "gid://shopify/FulfillmentLineItem/90010471",
                }
            ],
            "returnable_fulfillments": [],
        },
    ]
    return {order["id"]: order for order in orders}


def _seed_faqs(model: str) -> list[dict[str, Any]]:
    raw_faqs: list[tuple[Locale, str, str, str]] = [
        # Hindi / Hinglish (hi-IN)
        (
            "hi-IN",
            "shipping",
            "ऑर्डर डिलीवरी और शिपिंग में कितने दिन लगते हैं?",
            "हमारे सभी ऑर्डर 24 घंटे में डिस्पैच होते हैं और मेट्रो शहरों में 2-4 कार्यदिवसों तथा अन्य पिनकोड पर 4-6 कार्यदिवसों में Delhivery या BlueDart से डिलीवर होते हैं।",
        ),
        (
            "hi-IN",
            "shipping",
            "क्या फ्री शिपिंग उपलब्ध है या डिलीवरी चार्ज लगता है?",
            "₹999 से अधिक के सभी प्रीपेड ऑर्डर पर शिपिंग बिल्कुल फ्री है। ₹999 से कम के ऑर्डर पर ₹69 डिलीवरी शुल्क लगता है।",
        ),
        (
            "hi-IN",
            "returns",
            "वापसी (return) नीति क्या है?",
            "डिलीवरी के 7 दिनों के भीतर बिना उपयोग किए गए और मूल टैग सहित उत्पादों पर आसान वापसी उपलब्ध है। पिकअप के बाद रिफंड प्रोसेस किया जाता है।",
        ),
        (
            "hi-IN",
            "returns",
            "रिफंड के पैसे कितने दिन में मिलते हैं?",
            "क्वालिटी चेक पूरा होने के 3-5 कार्यदिवसों के भीतर UPI या मूल भुगतान माध्यम में पूरा रिफंड जमा कर दिया जाता है।",
        ),
        (
            "hi-IN",
            "returns",
            "क्या मैं साइज या उत्पाद एक्सचेंज कर सकता हूँ?",
            "हाँ, डिलीवरी के 7 दिनों के भीतर एक बार मुफ्त साइज एक्सचेंज उपलब्ध है। एक्सचेंज पिकअप 48 घंटे के अंदर शेड्यूल होता है।",
        ),
        (
            "hi-IN",
            "cod",
            "क्या कैश ऑन डिलीवरी (COD) उपलब्ध है?",
            "हाँ, ₹499 से ₹5,000 तक के ऑर्डर पर कैश ऑन डिलीवरी (COD) उपलब्ध है। डिस्पैच से पहले WhatsApp पर COD पुष्टि आवश्यक है।",
        ),
        (
            "hi-IN",
            "payments",
            "कौन से भुगतान (UPI, कार्ड) विकल्प स्वीकार किए जाते हैं?",
            "हम UPI (GPay, PhonePe, Paytm), डेबिट/क्रेडिट कार्ड, नेटबैंकिंग और ₹5,000 तक कैश ऑन डिलीवरी स्वीकार करते हैं।",
        ),
        (
            "hi-IN",
            "general",
            "क्या आपके कपड़े शुद्ध हैंडलूम और ऑर्गेनिक हैं?",
            "कावेरी लूम्स एंड बॉटैनिक्स के सभी कपड़े प्रमाणित भारतीय बुनकरों द्वारा निर्मित शुद्ध हैंडलूम कॉटन/सिल्क हैं और बॉटैनिकल उत्पाद 100% पैराबेन-फ्री हैं।",
        ),
        # Tamil / Tanglish (ta-IN)
        (
            "ta-IN",
            "shipping",
            "ஆர்டர் டெலிவரி மற்றும் ஷிப்பிங் ஆக எத்தனை நாட்கள் ஆகும்?",
            "எங்கள் ஆர்டர்கள் 24 மணி நேரத்தில் அனுப்பப்பட்டு, மெட்ரோ நகரங்களில் 2-4 வேலை நாட்களிலும் மற்ற பகுதிகளில் 4-6 வேலை நாட்களிலும் டெலிவரி செய்யப்படும். ₹999-க்கு மேல் இலவச டெலிவரி.",
        ),
        (
            "ta-IN",
            "returns",
            "பொருளை திருப்பி அனுப்பும் (return) விதிமுறை என்ன?",
            "டெலிவரி ஆன 7 நாட்களுக்குள் பயன்படுத்தாத பொருட்களை அசல் டேக்குடன் திருப்பி அனுப்பலாம். சரிபார்ப்பு முடிந்த 3-5 வேலை நாட்களில் UPI அல்லது அசல் கணக்கில் பணம் திரும்ப வழங்கப்படும்.",
        ),
        (
            "ta-IN",
            "cod",
            "கேஷ் ஆன் டெலிவரி (COD) வசதி உள்ளதா?",
            "ஆம், ₹499 முதல் ₹5,000 வரையிலான ஆர்டர்களுக்கு கேஷ் ஆன் டெலிவரி (COD) வசதி உள்ளது. ஆர்டர் அனுப்பும் முன் WhatsApp-ல் உறுதிப்படுத்தல் அவசியம்.",
        ),
        (
            "ta-IN",
            "payments",
            "என்னென்ன கட்டண முறைகள் (UPI, கார்டு) ஏற்கப்படும்?",
            "UPI (GPay, PhonePe, Paytm), டெபிட்/கிரெடிட் கார்டுகள், நெட்பேங்கிங் மற்றும் ₹5,000 வரை கேஷ் ஆன் டெலிவரி ஏற்கப்படும்.",
        ),
        # Bengali / Banglish (bn-IN)
        (
            "bn-IN",
            "shipping",
            "অর্ডার ডেলিভারি ও শিপিং হতে কত দিন সময় লাগে?",
            "আমাদের সমস্ত অর্ডার ২৪ ঘণ্টার মধ্যে ডিসপ্যাচ হয় এবং মেট্রো শহরে ২-৪ কর্মদিবস ও অন্যান্য এলাকায় ৪-৬ কর্মদিবসে ডেলিভারি হয়। ₹৯৯৯-এর বেশি অর্ডারে ফ্রি ডেলিভারি।",
        ),
        (
            "bn-IN",
            "returns",
            "পণ্য ফেরত (return) ও রিফান্ড নীতি কী?",
            "ডেলিভারির ৭ দিনের মধ্যে অব্যবহৃত ও ট্যাগসহ পণ্য সহজেই ফেরত দেওয়া যায়। যাচাইয়ের ৩-৫ কর্মদিবসের মধ্যে UPI বা মূল পেমেন্ট মাধ্যমে রিফান্ড দেওয়া হয়।",
        ),
        (
            "bn-IN",
            "cod",
            "ক্যাশ অন ডেলিভারি (COD) কি পাওয়া যায়?",
            "হ্যাঁ, ₹৪৯৯ থেকে ₹৫,০০০ পর্যন্ত অর্ডারে ক্যাশ অন ডেলিভারি (COD) উপলব্ধ। ডিসপ্যাচের আগে WhatsApp-এ নিশ্চিতকরণ প্রয়োজন।",
        ),
        # Indian English (en-IN)
        (
            "en-IN",
            "shipping",
            "How long does shipping and delivery take?",
            "All orders dispatch within 24 hours via Delhivery or BlueDart. Delivery takes 2-4 business days in metro cities and 4-6 business days pan-India. Free shipping on prepaid orders above ₹999.",
        ),
        (
            "en-IN",
            "returns",
            "What is your return and refund policy?",
            "Unused items with original tags are eligible for a 7-day easy return from delivery. Refunds are credited to your UPI or original payment method within 3-5 business days after pickup QC.",
        ),
        (
            "en-IN",
            "cod",
            "Is Cash on Delivery (COD) available on orders?",
            "Yes, Cash on Delivery (COD) is available on orders from ₹499 to ₹5,000 across serviceable pincodes. A quick WhatsApp confirmation is required prior to dispatch.",
        ),
        (
            "en-IN",
            "payments",
            "Which payment methods and UPI options do you accept?",
            "We accept UPI (GPay, PhonePe, Paytm), major Credit & Debit cards, NetBanking, and Cash on Delivery up to ₹5,000.",
        ),
        (
            "en-IN",
            "general",
            "Are Kaveri Looms fabrics authentic handloom and botanical?",
            "Every garment at Kaveri Looms & Botanics is woven by certified Indian artisan clusters using breathable handloom cotton and silk, paired with paraben-free botanical formulations.",
        ),
    ]

    seeded: list[dict[str, Any]] = []
    for idx, (locale, topic, question, answer) in enumerate(raw_faqs, start=1):
        faq_uuid = UUID(int=int(DEMO_STORE_ID) + idx)
        seeded.append(
            {
                "faq_id": str(faq_uuid),
                "store_id": str(DEMO_STORE_ID),
                "locale": locale,
                "topic": topic,
                "question": question,
                "answer": answer,
                "embedding_model": model,
                "embedding": demo_embed(question),
                "created_at": _iso_ago(days=14, hours=idx),
            }
        )
    return seeded


def _seed_conversations() -> dict[str, dict[str, Any]]:
    return {
        DEMO_CUSTOMER_PHONE: {
            "sender": DEMO_CUSTOMER_PHONE,
            "customer_name": "Priya Sharma",
            "locale": "hi-IN",
            "status": "ai_handled",
            "last_intent": "check_order",
            "order_names": ["#1042", "#1043", "#1044"],
            "unread_count": 0,
            "updated_at": _iso_ago(minutes=4),
            "messages": [
                {
                    "id": "wamid.demo.conv.001",
                    "direction": "inbound",
                    "channel": "text",
                    "locale": "hi-IN",
                    "body": "Bhaiya mera order #1042 kahan tak pahuncha hai?",
                    "transcript": None,
                    "intent": "check_order",
                    "latency_ms": None,
                    "created_at": _iso_ago(minutes=110),
                },
                {
                    "id": "wamid.demo.conv.002",
                    "direction": "outbound",
                    "channel": "text",
                    "locale": "hi-IN",
                    "body": (
                        "नमस्ते Priya! आपका ऑर्डर #1042 (Kanchipuram Cotton Kurta) "
                        "Delhivery (AWB: DLV847291042) के साथ Bengaluru हब में IN_TRANSIT है।"
                    ),
                    "transcript": None,
                    "intent": "check_order",
                    "latency_ms": 342.4,
                    "created_at": _iso_ago(minutes=109),
                },
                {
                    "id": "wamid.demo.conv.003",
                    "direction": "outbound",
                    "channel": "button",
                    "locale": "ta-IN",
                    "body": (
                        "வணக்கம்! உங்கள் COD ஆர்டர் #1043 (₹1,850 - Chanderi Botanical Dupatta) "
                        "அனுப்ப தயாராக உள்ளது. Dispatch-க்கு முன் Confirm COD பொத்தானை அழுத்தவும்."
                    ),
                    "transcript": None,
                    "intent": "confirm_cod",
                    "latency_ms": 286.0,
                    "created_at": _iso_ago(minutes=65),
                },
                {
                    "id": "wamid.demo.conv.004",
                    "direction": "inbound",
                    "channel": "voice",
                    "locale": "hi-IN",
                    "body": "मेरा ऑर्डर #1042 कल सुबह तक मिल जाएगा क्या?",
                    "transcript": "मेरा ऑर्डर #1042 कल सुबह तक मिल जाएगा क्या?",
                    "intent": "check_order",
                    "latency_ms": None,
                    "created_at": _iso_ago(minutes=5),
                },
                {
                    "id": "wamid.demo.conv.005",
                    "direction": "outbound",
                    "channel": "voice",
                    "locale": "hi-IN",
                    "body": (
                        "हाँ, Delhivery ट्रैकिंग DLV847291042 के अनुसार "
                        "कल दोपहर तक डिलीवरी संभावित है।"
                    ),
                    "transcript": (
                        "हाँ, Delhivery ट्रैकिंग DLV847291042 के अनुसार "
                        "कल दोपहर तक डिलीवरी संभावित है।"
                    ),
                    "intent": "check_order",
                    "latency_ms": 492.0,
                    "created_at": _iso_ago(minutes=4),
                },
            ],
        },
        DEMO_OTHER_PHONE: {
            "sender": DEMO_OTHER_PHONE,
            "customer_name": "Vikram Rao",
            "locale": "en-IN",
            "status": "needs_human",
            "last_intent": "escalate_to_human",
            "order_names": ["#1047"],
            "unread_count": 1,
            "updated_at": _iso_ago(minutes=18),
            "messages": [
                {
                    "id": "wamid.demo.conv.006",
                    "direction": "inbound",
                    "channel": "text",
                    "locale": "en-IN",
                    "body": (
                        "Hi, regarding my festive order #1047 and a high-value Jaipur Silk "
                        "Sherwani inquiry for a wedding in Pune — can a manager confirm "
                        "express dispatch and custom tailoring timelines?"
                    ),
                    "transcript": None,
                    "intent": "escalate_to_human",
                    "latency_ms": None,
                    "created_at": _iso_ago(minutes=19),
                },
                {
                    "id": "wamid.demo.conv.007",
                    "direction": "outbound",
                    "channel": "text",
                    "locale": "en-IN",
                    "body": (
                        "Thank you Vikram! I have escalated your high-value Jaipur Silk "
                        "Sherwani and order #1047 express dispatch request to our senior "
                        "Kaveri Looms concierge team. A specialist will reply shortly."
                    ),
                    "transcript": None,
                    "intent": "escalate_to_human",
                    "latency_ms": 265.0,
                    "created_at": _iso_ago(minutes=18),
                },
            ],
        },
        "919830445566": {
            "sender": "919830445566",
            "customer_name": "Ananya Banerjee",
            "locale": "bn-IN",
            "status": "needs_human",
            "last_intent": "initiate_return",
            "order_names": ["#1044"],
            "unread_count": 2,
            "updated_at": _iso_ago(minutes=27),
            "messages": [
                {
                    "id": "wamid.demo.conv.008",
                    "direction": "inbound",
                    "channel": "voice",
                    "locale": "bn-IN",
                    "body": (
                        "আমার অর্ডার #1044 এর Kumkumadi সিরামটার রিটার্ন রিকোয়েস্ট "
                        "করতে চাই, বোতলের ক্যাপটা একটু লিক করেছে।"
                    ),
                    "transcript": (
                        "আমার অর্ডার #1044 এর Kumkumadi সিরামটার রিটার্ন রিকোয়েস্ট "
                        "করতে চাই, বোতলের ক্যাপটা একটু লিক করেছে।"
                    ),
                    "intent": "initiate_return",
                    "latency_ms": None,
                    "created_at": _iso_ago(minutes=28),
                },
                {
                    "id": "wamid.demo.conv.009",
                    "direction": "outbound",
                    "channel": "text",
                    "locale": "bn-IN",
                    "body": (
                        "দুঃখিত অনন্যা! অর্ডার #1044-এর রিটার্ন ও দ্রুত রিপ্লেসমেন্টের জন্য "
                        "আপনার রিকোয়েস্ট আমাদের সাপোর্ট টিমের কাছে পাঠানো হয়েছে।"
                    ),
                    "transcript": None,
                    "intent": "initiate_return",
                    "latency_ms": 374.6,
                    "created_at": _iso_ago(minutes=27),
                },
            ],
        },
        "919840112233": {
            "sender": "919840112233",
            "customer_name": "Karthik Sundaram",
            "locale": "ta-IN",
            "status": "resolved",
            "last_intent": "check_order",
            "order_names": ["#1043"],
            "unread_count": 0,
            "updated_at": _iso_ago(minutes=44),
            "messages": [
                {
                    "id": "wamid.demo.conv.010",
                    "direction": "inbound",
                    "channel": "text",
                    "locale": "ta-IN",
                    "body": "Anna, order #1043 delivery eppo varum? Jaipur pincode-ku fast dispatch irukka?",
                    "transcript": None,
                    "intent": "check_order",
                    "latency_ms": None,
                    "created_at": _iso_ago(minutes=48),
                },
                {
                    "id": "wamid.demo.conv.011",
                    "direction": "outbound",
                    "channel": "text",
                    "locale": "ta-IN",
                    "body": (
                        "வணக்கம் கார்த்திக்! ஆர்டர் #1043 (₹1,850 COD) தற்போது அனுப்ப "
                        "தயாராக உள்ளது. உறுதிப்படுத்திய 24 மணி நேரத்தில் அனுப்பப்பட்டு "
                        "2-4 நாட்களில் டெலிவரி ஆகும்."
                    ),
                    "transcript": None,
                    "intent": "check_order",
                    "latency_ms": 318.7,
                    "created_at": _iso_ago(minutes=47),
                },
                {
                    "id": "wamid.demo.conv.012",
                    "direction": "agent",
                    "channel": "text",
                    "locale": "ta-IN",
                    "body": (
                        "Hi Karthik, we flagged priority dispatch for #1043 once COD is "
                        "confirmed. BlueDart tracking will arrive via WhatsApp tonight."
                    ),
                    "transcript": None,
                    "intent": "agent_reply",
                    "latency_ms": None,
                    "created_at": _iso_ago(minutes=44),
                },
            ],
        },
    }


def _seed_extra_stores() -> dict[str, dict[str, Any]]:
    base = demo_store()
    created = _iso_ago(days=30)
    return {
        DEMO_PHONE_ID: {
            "store_id": str(base.store_id),
            "id": str(base.store_id),
            "phone_number_id": DEMO_PHONE_ID,
            "phone_id": DEMO_PHONE_ID,
            "name": DEMO_DISPLAY_NAME,
            "display_name": DEMO_DISPLAY_NAME,
            "domain": base.shop_domain,
            "shop_domain": base.shop_domain,
            "whatsapp_number": f"+{DEMO_PHONE_ID}",
            "locale": base.locale,
            "locale_default": base.locale,
            "cod_template": base.cod_template,
            "cod_template_language": base.cod_template_language,
            "cod_gateways": list(base.cod_gateways),
            "is_default": True,
            "created_at": created,
            "updated_at": created,
        }
    }


def _compute_rto_risk(
    order: dict[str, Any], cod_gateways: tuple[str, ...]
) -> tuple[int, str, list[str], str]:
    """Deterministic Indian D2C RTO risk scoring for an order."""
    if order.get("cancelledAt"):
        return 0, "low", ["Order cancelled"], "none"

    gateways = set(order.get("paymentGatewayNames") or [])
    financial = str(order.get("displayFinancialStatus") or "")
    fulfillment = str(order.get("displayFulfillmentStatus") or "")
    tags = set(order.get("tags") or [])
    total_inr = int(order.get("total_inr") or 0)

    is_cod = bool(gateways & set(cod_gateways)) or financial in {"PENDING", "AUTHORIZED"}
    is_confirmed = "bhashacart-cod-confirmed" in tags
    factors: list[str] = []

    if is_cod and not is_confirmed:
        score = 68
        factors.append("Unconfirmed COD order")
    elif is_cod and is_confirmed:
        score = 24
        factors.append("COD verified via WhatsApp confirmation")
    else:
        score = 12
        factors.append("Prepaid order (UPI/card settled)")

    if total_inr >= 3000:
        score += 18 if is_cod else 8
        factors.append(f"High-value basket (₹{total_inr:,})")
    elif total_inr >= 2500 and is_cod and not is_confirmed:
        score += 10
        factors.append(f"Elevated COD ticket size (₹{total_inr:,})")

    if fulfillment == "UNFULFILLED" and is_cod and not is_confirmed:
        score += 8
        factors.append("Awaiting dispatch without COD verification")
    elif fulfillment == "DELIVERED":
        score = max(5, score - 10)
        factors.append("Already delivered")
    elif fulfillment == "IN_TRANSIT":
        score = max(10, score - 4)

    if "return-requested" in tags:
        score += 15
        factors.append("Return requested on order")

    score = max(0, min(100, score))
    if score >= 65:
        level = "high"
    elif score >= 35:
        level = "medium"
    else:
        level = "low"

    if is_cod and not is_confirmed and score >= 65:
        recommended_action = "send_cod_confirmation"
    elif level == "medium":
        recommended_action = "monitor_delivery"
    elif fulfillment == "DELIVERED":
        recommended_action = "none"
    else:
        recommended_action = "safe_to_dispatch"

    return score, level, factors, recommended_action


@dataclass
class DemoState:
    store: Store
    phone_id: str = DEMO_PHONE_ID
    display_name: str = DEMO_DISPLAY_NAME
    orders: dict[str, dict[str, Any]] = field(default_factory=_seed_orders)
    conversations: dict[str, dict[str, Any]] = field(default_factory=_seed_conversations)
    actions: dict[tuple[str, str], dict[str, Any]] = field(default_factory=dict)
    extra_stores: dict[str, dict[str, Any]] = field(default_factory=_seed_extra_stores)
    last_outbound: list[dict[str, Any]] = field(default_factory=list)
    all_outbound: list[dict[str, Any]] = field(default_factory=list)
    media_store: dict[str, bytes] = field(default_factory=dict)
    pending_asr: dict[str, Any] | None = None
    last_asr: dict[str, Any] | None = None
    last_intent: dict[str, Any] | None = None
    last_tts_text: str | None = None
    last_tts_locale: str | None = None
    turn_guardrails: list[dict[str, Any]] = field(default_factory=list)
    return_seq: int = 7701044
    message_seq: int = 1
    media_seq: int = 1

    def reset_orders(self) -> None:
        self.orders = _seed_orders()
        self.conversations = _seed_conversations()
        self.extra_stores = _seed_extra_stores()
        self.last_outbound.clear()
        self.pending_asr = None
        self.last_asr = None
        self.last_intent = None
        self.last_tts_text = None
        self.last_tts_locale = None
        self.turn_guardrails.clear()

    def reset(self) -> None:
        self.reset_orders()

    def note_guardrail(self, name: str, passed: bool = True, detail: str = "") -> None:
        for existing in self.turn_guardrails:
            if existing["name"] == name:
                existing["passed"] = passed
                if detail:
                    existing["detail"] = detail
                return
        self.turn_guardrails.append(
            {"name": name, "passed": passed, "detail": detail or name}
        )


@dataclass
class _DemoJob:
    job_id: str
    queue: str
    function: str


class DemoRedis:
    """Async in-memory Valkey/ARQ shim for zero-dependency local Demo Mode."""

    def __init__(self) -> None:
        self._store: dict[str, tuple[bytes, float | None]] = {}
        self._queues: dict[str, list[str]] = {
            HIGH_QUEUE: [],
            BULK_QUEUE: [],
        }
        self._job_ids: set[str] = set()

    def _purge_if_expired(self, key: str) -> None:
        entry = self._store.get(key)
        if entry is not None and entry[1] is not None and monotonic() >= entry[1]:
            self._store.pop(key, None)

    async def get(self, key: str) -> bytes | None:
        self._purge_if_expired(key)
        entry = self._store.get(key)
        return entry[0] if entry is not None else None

    async def set(
        self,
        key: str,
        value: str | bytes,
        *,
        ex: int | None = None,
        nx: bool = False,
    ) -> bool:
        self._purge_if_expired(key)
        if nx and key in self._store:
            return False
        raw = value.encode("utf-8") if isinstance(value, str) else bytes(value)
        expires_at = monotonic() + ex if ex is not None else None
        self._store[key] = (raw, expires_at)
        return True

    async def delete(self, *keys: str) -> int:
        removed = 0
        for key in keys:
            if key in self._store:
                self._store.pop(key, None)
                removed += 1
        return removed

    async def exists(self, *keys: str) -> int:
        count = 0
        for key in keys:
            self._purge_if_expired(key)
            if key in self._store:
                count += 1
        return count

    async def ping(self) -> bool:
        return True

    async def aclose(self) -> None:
        return None

    async def enqueue_job(
        self,
        function: str,
        *args: Any,
        _job_id: str | None = None,
        _queue_name: str = HIGH_QUEUE,
        _expires: int | None = None,
        **kwargs: Any,
    ) -> _DemoJob | None:
        job_id = _job_id or uuid4().hex
        if job_id in self._job_ids:
            return None
        self._job_ids.add(job_id)
        self._queues.setdefault(_queue_name, []).append(job_id)
        return _DemoJob(job_id=job_id, queue=_queue_name, function=function)

    def queue_stats(self) -> dict[str, dict[str, Any]]:
        high_depth = len(self._queues.get(HIGH_QUEUE, []))
        bulk_depth = len(self._queues.get(BULK_QUEUE, []))
        return {
            HIGH_QUEUE: {
                "depth": high_depth,
                "workers": 32,
                "status": "healthy",
                "oldest_age_ms": 18 if high_depth else 0,
            },
            BULK_QUEUE: {
                "depth": bulk_depth,
                "workers": 2,
                "status": "healthy",
                "oldest_age_ms": 120 if bulk_depth else 0,
            },
        }

    def clear_actions_and_cache(self) -> None:
        for key in list(self._store):
            if key.startswith(("action:", "wa:dedup:", "cod:dedup:")):
                self._store.pop(key, None)
        self._queues[HIGH_QUEUE].clear()
        self._queues[BULK_QUEUE].clear()
        self._job_ids.clear()


class DemoRepository:
    """In-memory Repository implementing the full Repository & Merchant Ops interface."""

    def __init__(self, state: DemoState) -> None:
        self._state = state
        self._faqs: list[dict[str, Any]] = []
        self._handoffs: dict[tuple[str, str], dict[str, Any]] = {}
        self._actions: dict[tuple[str, str], dict[str, Any]] = state.actions
        self._events: list[dict[str, Any]] = []
        self._campaigns: dict[str, dict[str, Any]] = {}
        self.reset()

    def reset(self) -> None:
        model = settings().gemini_embedding_model
        store_key = str(DEMO_STORE_ID)
        self._faqs = _seed_faqs(model)

        self._handoffs = {
            (store_key, "wamid.demo.handoff.001"): {
                "store_id": store_key,
                "event_id": "wamid.demo.handoff.001",
                "sender": DEMO_CUSTOMER_PHONE,
                "reason": "return_requires_item_selection",
                "created_at": _iso_ago(hours=3, minutes=20),
                "resolved_at": None,
                "resolution_note": "",
            },
            (store_key, "wamid.demo.handoff.002"): {
                "store_id": store_key,
                "event_id": "wamid.demo.handoff.002",
                "sender": "919822334455",
                "reason": "no_grounded_faq",
                "created_at": _iso_ago(hours=1, minutes=12),
                "resolved_at": None,
                "resolution_note": "",
            },
            (store_key, "wamid.demo.handoff.003"): {
                "store_id": store_key,
                "event_id": "wamid.demo.handoff.003",
                "sender": "919833445566",
                "reason": "customer_requested",
                "created_at": _iso_ago(hours=8, minutes=45),
                "resolved_at": _iso_ago(hours=7, minutes=50),
                "resolution_note": "Callback completed; courier reattempt confirmed for tomorrow.",
            },
        }

        self._actions.clear()
        self._actions.update(
            {
                (store_key, "demo_act_cod_1042_done_000000001"): {
                    "store_id": store_key,
                    "token": "demo_act_cod_1042_done_000000001",
                    "kind": "confirm_cod",
                    "order_id": "gid://shopify/Order/5001042",
                    "line_id": None,
                    "provider_id": "gid://shopify/Order/5001042",
                    "reconciliation_status": "completed",
                    "created_at": _iso_ago(hours=6, minutes=10),
                    "completed_at": _iso_ago(hours=6, minutes=9),
                },
                (store_key, "demo_act_ret_1039_done_000000002"): {
                    "store_id": store_key,
                    "token": "demo_act_ret_1039_done_000000002",
                    "kind": "initiate_return",
                    "order_id": "gid://shopify/Order/5001039",
                    "line_id": "gid://shopify/FulfillmentLineItem/90010391",
                    "provider_id": "gid://shopify/Return/7701039",
                    "reconciliation_status": "completed",
                    "created_at": _iso_ago(hours=4, minutes=30),
                    "completed_at": _iso_ago(hours=4, minutes=29),
                },
                (store_key, "demo_act_cod_1041_pend_000000003"): {
                    "store_id": store_key,
                    "token": "demo_act_cod_1041_pend_000000003",
                    "kind": "confirm_cod",
                    "order_id": "gid://shopify/Order/5001041",
                    "line_id": None,
                    "provider_id": None,
                    "reconciliation_status": "pending",
                    "created_at": _iso_ago(minutes=42),
                    "completed_at": None,
                },
            }
        )

        self._campaigns = {
            "diwali-2026": {
                "store_id": store_key,
                "campaign_id": "diwali-2026",
                "created_at": _iso_ago(hours=5),
                "items": [
                    {
                        "order_name": "#1038",
                        "recipient": "919844556677",
                        "status": "confirmed",
                        "opted_in": True,
                        "updated_at": _iso_ago(hours=4, minutes=48),
                    },
                    {
                        "order_name": "#1040",
                        "recipient": "919855667788",
                        "status": "confirmed",
                        "opted_in": True,
                        "updated_at": _iso_ago(hours=4, minutes=35),
                    },
                    {
                        "order_name": "#1042",
                        "recipient": DEMO_CUSTOMER_PHONE,
                        "status": "confirmed",
                        "opted_in": True,
                        "updated_at": _iso_ago(hours=4, minutes=12),
                    },
                    {
                        "order_name": "#1043",
                        "recipient": DEMO_CUSTOMER_PHONE,
                        "status": "sent",
                        "opted_in": True,
                        "updated_at": _iso_ago(hours=2),
                    },
                    {
                        "order_name": "#1046",
                        "recipient": DEMO_CUSTOMER_PHONE,
                        "status": "skipped",
                        "opted_in": True,
                        "updated_at": _iso_ago(hours=2),
                    },
                ],
            }
        }

        self._events = [
            {
                "event_id": "wamid.demo.evt.001",
                "store_id": store_key,
                "sender": DEMO_CUSTOMER_PHONE,
                "channel": "text",
                "locale": "hi-IN",
                "intent_kind": "check_order",
                "outcome": "replied",
                "latency_ms": 342.4,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=110),
            },
            {
                "event_id": "wamid.demo.evt.002",
                "store_id": store_key,
                "sender": "919820011223",
                "channel": "voice",
                "locale": "hi-IN",
                "intent_kind": "faq",
                "outcome": "replied",
                "latency_ms": 584.1,
                "cache_hit": True,
                "created_at": _iso_ago(minutes=98),
            },
            {
                "event_id": "wamid.demo.evt.003",
                "store_id": store_key,
                "sender": "919840123456",
                "channel": "voice",
                "locale": "ta-IN",
                "intent_kind": "check_order",
                "outcome": "replied",
                "latency_ms": 612.8,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=86),
            },
            {
                "event_id": "wamid.demo.evt.004",
                "store_id": store_key,
                "sender": "919831998877",
                "channel": "text",
                "locale": "bn-IN",
                "intent_kind": "faq",
                "outcome": "replied",
                "latency_ms": 224.5,
                "cache_hit": True,
                "created_at": _iso_ago(minutes=74),
            },
            {
                "event_id": "wamid.demo.evt.005",
                "store_id": store_key,
                "sender": DEMO_CUSTOMER_PHONE,
                "channel": "interactive",
                "locale": "hi-IN",
                "intent_kind": "confirm_cod",
                "outcome": "confirmed",
                "latency_ms": 286.0,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=65),
            },
            {
                "event_id": "wamid.demo.evt.006",
                "store_id": store_key,
                "sender": "919811002233",
                "channel": "text",
                "locale": "en-IN",
                "intent_kind": "faq",
                "outcome": "replied",
                "latency_ms": 198.2,
                "cache_hit": True,
                "created_at": _iso_ago(minutes=53),
            },
            {
                "event_id": "wamid.demo.evt.007",
                "store_id": store_key,
                "sender": "919840778899",
                "channel": "text",
                "locale": "ta-IN",
                "intent_kind": "faq",
                "outcome": "replied",
                "latency_ms": 241.9,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=44),
            },
            {
                "event_id": "wamid.demo.evt.008",
                "store_id": store_key,
                "sender": DEMO_CUSTOMER_PHONE,
                "channel": "text",
                "locale": "hi-IN",
                "intent_kind": "initiate_return",
                "outcome": "handoff",
                "latency_ms": 374.6,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=36),
            },
            {
                "event_id": "wamid.demo.evt.009",
                "store_id": store_key,
                "sender": "919831445566",
                "channel": "voice",
                "locale": "bn-IN",
                "intent_kind": "check_order",
                "outcome": "replied",
                "latency_ms": 546.3,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=27),
            },
            {
                "event_id": "wamid.demo.evt.010",
                "store_id": store_key,
                "sender": "919822334455",
                "channel": "text",
                "locale": "en-IN",
                "intent_kind": "faq",
                "outcome": "handoff",
                "latency_ms": 265.0,
                "cache_hit": True,
                "created_at": _iso_ago(minutes=19),
            },
            {
                "event_id": "wamid.demo.evt.011",
                "store_id": store_key,
                "sender": "919840990011",
                "channel": "text",
                "locale": "ta-IN",
                "intent_kind": "confirm_cod",
                "outcome": "prompted",
                "latency_ms": 318.7,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=11),
            },
            {
                "event_id": "wamid.demo.evt.012",
                "store_id": store_key,
                "sender": DEMO_CUSTOMER_PHONE,
                "channel": "voice",
                "locale": "hi-IN",
                "intent_kind": "check_order",
                "outcome": "replied",
                "latency_ms": 492.0,
                "cache_hit": False,
                "created_at": _iso_ago(minutes=4),
            },
        ]

    # --- Core Repository protocol used by Orchestrator ---

    async def faq(
        self, store_id: UUID, locale: str, topic: str, vector: list[float], model: str
    ) -> tuple[str, float, float | None] | None:
        sid = str(store_id)
        bucket = [
            (row["answer"], row["embedding"])
            for row in self._faqs
            if row["store_id"] == sid
            and row["locale"] == locale
            and row["topic"] == topic
            and row["embedding_model"] == model
        ]
        return rank_faqs(bucket, vector)

    async def faq_bucket(
        self, store_id: UUID, locale: str, topic: str, model: str
    ) -> list[tuple[str, list[float]]] | None:
        sid = str(store_id)
        rows = [
            (row["answer"], row["embedding"])
            for row in self._faqs
            if row["store_id"] == sid
            and row["locale"] == locale
            and row["topic"] == topic
            and row["embedding_model"] == model
        ]
        if len(rows) > FAQ_CACHE_LIMIT:
            return None
        return rows

    async def handoff(self, store_id: UUID, event: str, sender: str, reason: str) -> None:
        self._state.note_guardrail("human_handoff", False, f"Escalated to support: {reason}")
        key = (str(store_id), event)
        if key not in self._handoffs:
            self._handoffs[key] = {
                "store_id": str(store_id),
                "event_id": event,
                "sender": sender,
                "reason": reason,
                "created_at": datetime.now(UTC).isoformat(),
                "resolved_at": None,
                "resolution_note": "",
            }

    async def claim_action(
        self, store_id: UUID, token: str, kind: str, order_id: str, line_id: str | None
    ) -> str:
        sid = str(store_id)
        for existing in self._actions.values():
            if (
                existing["store_id"] == sid
                and existing["kind"] == kind
                and existing["order_id"] == order_id
                and existing["line_id"] == line_id
            ):
                outcome = "done" if existing["provider_id"] else "review"
                self._state.note_guardrail("idempotency_ledger", outcome == "done", f"Action state: {outcome}")
                return outcome

        key = (sid, token)
        if key in self._actions:
            existing = self._actions[key]
            outcome = "done" if existing["provider_id"] else "review"
            self._state.note_guardrail("idempotency_ledger", outcome == "done", f"Action state: {outcome}")
            return outcome

        self._actions[key] = {
            "store_id": sid,
            "token": token,
            "kind": kind,
            "order_id": order_id,
            "line_id": line_id,
            "provider_id": None,
            "reconciliation_status": "pending",
            "created_at": datetime.now(UTC).isoformat(),
            "completed_at": None,
        }
        self._state.note_guardrail("idempotency_ledger", True, "Unique action claimed before Shopify mutation")
        return "claimed"

    async def finish_action(self, store_id: UUID, token: str, provider_id: str) -> None:
        key = (str(store_id), token)
        if key in self._actions:
            self._actions[key]["provider_id"] = provider_id
            self._actions[key]["completed_at"] = datetime.now(UTC).isoformat()
            self._actions[key]["reconciliation_status"] = "completed"
            self._state.note_guardrail("shopify_mutation", True, "Provider ID persisted to shopify_actions")

    # --- Merchant Ops Admin API methods ---

    @staticmethod
    def _public_faq(row: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in row.items() if k != "embedding"}

    async def list_faqs(
        self, store_id: UUID, locale: str | None = None, topic: str | None = None
    ) -> list[dict[str, Any]]:
        sid = str(store_id)
        return [
            self._public_faq(row)
            for row in self._faqs
            if row["store_id"] == sid
            and (locale is None or row["locale"] == locale)
            and (topic is None or row["topic"] == topic)
        ]

    async def create_faq(
        self,
        store_id: UUID,
        locale: str,
        topic: str,
        question: str,
        answer: str,
        embedding_model: str,
        embedding: list[float],
    ) -> dict[str, Any]:
        row = {
            "faq_id": str(uuid4()),
            "store_id": str(store_id),
            "locale": locale,
            "topic": topic,
            "question": question,
            "answer": answer,
            "embedding_model": embedding_model,
            "embedding": list(embedding),
            "created_at": datetime.now(UTC).isoformat(),
        }
        self._faqs.append(row)
        return self._public_faq(row)

    async def get_faq(self, store_id: UUID, faq_id: UUID | str) -> dict[str, Any] | None:
        sid, fid = str(store_id), str(faq_id)
        for row in self._faqs:
            if row["store_id"] == sid and row["faq_id"] == fid:
                return self._public_faq(row)
        return None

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
        sid, fid = str(store_id), str(faq_id)
        for row in self._faqs:
            if row["store_id"] == sid and row["faq_id"] == fid:
                row["locale"] = locale
                row["topic"] = topic
                row["question"] = question
                row["answer"] = answer
                row["embedding_model"] = embedding_model
                row["embedding"] = list(vector)
                return self._public_faq(row)
        return None

    async def delete_faq(self, store_id: UUID, faq_id: UUID | str) -> bool:
        sid, fid = str(store_id), str(faq_id)
        for idx, row in enumerate(self._faqs):
            if row["store_id"] == sid and row["faq_id"] == fid:
                self._faqs.pop(idx)
                return True
        return False

    async def list_handoffs(self, store_id: UUID, status: str = "all") -> list[dict[str, Any]]:
        sid = str(store_id)
        items = [dict(h) for h in self._handoffs.values() if h["store_id"] == sid]
        if status == "open":
            items = [h for h in items if h["resolved_at"] is None]
        elif status == "resolved":
            items = [h for h in items if h["resolved_at"] is not None]
        items.sort(key=lambda item: item["created_at"], reverse=True)
        return items

    async def resolve_handoff(
        self, store_id: UUID, event_id: str, resolution_note: str = ""
    ) -> dict[str, Any] | None:
        key = (str(store_id), event_id)
        item = self._handoffs.get(key)
        if item is None:
            return None
        item["resolved_at"] = datetime.now(UTC).isoformat()
        item["resolution_note"] = resolution_note
        return dict(item)

    async def list_actions(self, store_id: UUID) -> list[dict[str, Any]]:
        sid = str(store_id)
        items = [dict(a) for a in self._actions.values() if a["store_id"] == sid]
        items.sort(key=lambda item: item["created_at"], reverse=True)
        return items

    async def reconcile_action(
        self,
        store_id: UUID,
        token: str,
        provider_id: str | None = None,
        reconciliation_status: str = "reconciled",
    ) -> dict[str, Any] | None:
        if reconciliation_status not in RECONCILIATION_STATUSES:
            raise ValueError(f"invalid reconciliation status: {reconciliation_status}")
        key = (str(store_id), token)
        item = self._actions.get(key)
        if item is None:
            return None
        if provider_id:
            item["provider_id"] = provider_id
        item["reconciliation_status"] = reconciliation_status
        if reconciliation_status in {"completed", "reconciled"} and item["completed_at"] is None:
            item["completed_at"] = datetime.now(UTC).isoformat()
        return dict(item)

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
        record = {
            "event_id": event_id,
            "store_id": str(store_id),
            "channel": channel,
            "locale": locale,
            "intent_kind": intent_kind,
            "outcome": outcome,
            "latency_ms": round(max(0.0, float(latency_ms)), 2),
            "created_at": datetime.now(UTC).isoformat(),
        }
        self._events.append(record)
        if len(self._events) > 250:
            self._events = self._events[-250:]

    async def list_recent_events(self, store_id: UUID, limit: int = 25) -> list[dict[str, Any]]:
        sid = str(store_id)
        filtered = [
            {
                "event_id": e["event_id"],
                "channel": e["channel"],
                "locale": e["locale"],
                "intent_kind": e.get("intent_kind", "unknown"),
                "outcome": e["outcome"],
                "latency_ms": float(e["latency_ms"]),
                "created_at": e["created_at"],
            }
            for e in self._events
            if e["store_id"] == sid
        ]
        filtered.sort(key=lambda item: item["created_at"], reverse=True)
        return filtered[:limit]

    async def record_campaign_item(
        self,
        store_id: UUID,
        campaign_id: str,
        order_name: str,
        recipient: str,
        opted_in: bool,
        status: str,
    ) -> None:
        sid = str(store_id)
        campaign = self._campaigns.get(campaign_id)
        now = datetime.now(UTC).isoformat()
        if campaign is None:
            campaign = {
                "store_id": sid,
                "campaign_id": campaign_id,
                "created_at": now,
                "items": [],
            }
            self._campaigns[campaign_id] = campaign
        for existing in campaign["items"]:
            if existing["order_name"].lstrip("#").casefold() == order_name.lstrip("#").casefold():
                existing["status"] = status
                existing["updated_at"] = now
                return
        campaign["items"].append(
            {
                "order_name": order_name,
                "recipient": recipient,
                "status": status,
                "opted_in": opted_in,
                "updated_at": now,
            }
        )

    async def list_campaigns(self, store_id: UUID) -> list[dict[str, Any]]:
        sid = str(store_id)
        summaries: list[dict[str, Any]] = []
        for camp in self._campaigns.values():
            if camp["store_id"] != sid:
                continue
            items = camp["items"]
            sent = sum(1 for i in items if i["status"] in {"sent", "confirmed", "queued"})
            confirmed = sum(1 for i in items if i["status"] == "confirmed")
            skipped = sum(
                1
                for i in items
                if i["status"].startswith("skipped") or i["status"] == "duplicate"
            )
            summaries.append(
                {
                    "campaign_id": camp["campaign_id"],
                    "store_id": sid,
                    "created_at": camp["created_at"],
                    "total": len(items),
                    "total_items": len(items),
                    "sent": sent,
                    "confirmed": confirmed,
                    "skipped": skipped,
                    "items": list(items),
                }
            )
        summaries.sort(key=lambda c: c["created_at"], reverse=True)
        return summaries

    async def language_breakdown(self, store_id: UUID) -> list[dict[str, Any]]:
        sid = str(store_id)
        counts: dict[str, int] = {loc: 0 for loc in LOCALE_LABELS}
        total = 0
        for ev in self._events:
            if ev["store_id"] == sid:
                loc = ev.get("locale", "en-IN")
                counts[loc] = counts.get(loc, 0) + 1
                total += 1
        return [
            {
                "locale": loc,
                "label": LOCALE_LABELS.get(loc, loc),
                "count": counts[loc],
                "share": round(counts[loc] / total, 4) if total else 0.0,
            }
            for loc in ("hi-IN", "ta-IN", "bn-IN", "en-IN")
        ]


# --- Mock HTTP Transport for Shopify GraphQL, WhatsApp Cloud API & Sarvam Speech ---


def _order_graphql_view(order: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": order["id"],
        "name": order["name"],
        "phone": order["phone"],
        "shippingAddress": {"phone": (order.get("shippingAddress") or {}).get("phone")},
        "cancelledAt": order["cancelledAt"],
        "displayFinancialStatus": order["displayFinancialStatus"],
        "displayFulfillmentStatus": order["displayFulfillmentStatus"],
        "paymentGatewayNames": list(order["paymentGatewayNames"]),
        "tags": list(order["tags"]),
        "fulfillments": copy.deepcopy(order["fulfillments"]),
    }


def _handle_shopify_graphql(state: DemoState, payload: dict[str, Any]) -> httpx.Response:
    query = str(payload.get("query", ""))
    variables = payload.get("variables") or {}

    if "orders(" in query:
        search = str(variables.get("query", ""))
        candidates = {m.casefold() for m in re.findall(r'name:"([^"]+)"', search)}
        matches = [
            _order_graphql_view(order)
            for order in state.orders.values()
            if order["name"].casefold() in candidates
        ]
        state.note_guardrail("order_ownership_check", True, "Order lookup scoped to sender phone")
        return httpx.Response(
            200,
            json={"data": {"orders": {"pageInfo": {"hasNextPage": False}, "nodes": matches}}},
        )

    if "returnableFulfillments(" in query:
        order_id = str(variables.get("id", ""))
        order = state.orders.get(order_id)
        nodes = []
        if order:
            for fulfillment in order.get("returnable_fulfillments", []):
                line_nodes = [
                    {
                        "quantity": item["quantity"],
                        "fulfillmentLineItem": {
                            "id": item["id"],
                            "lineItem": {"name": item["name"]},
                        },
                    }
                    for item in fulfillment.get("items", [])
                ]
                if line_nodes:
                    nodes.append(
                        {
                            "returnableFulfillmentLineItems": {
                                "pageInfo": {"hasNextPage": False},
                                "nodes": line_nodes,
                            }
                        }
                    )
        state.note_guardrail("sole_return_line_check", True, "Verified returnable fulfillments count")
        return httpx.Response(
            200,
            json={
                "data": {
                    "returnableFulfillments": {
                        "pageInfo": {"hasNextPage": False},
                        "nodes": nodes,
                    }
                }
            },
        )

    if "order(" in query:
        order_id = str(variables.get("id", ""))
        order = state.orders.get(order_id)
        state.note_guardrail("order_reverification", True, "Re-fetched live Shopify order before mutation")
        return httpx.Response(
            200,
            json={"data": {"order": _order_graphql_view(order) if order else None}},
        )

    if "tagsAdd(" in query:
        order_id = str(variables.get("id", ""))
        order = state.orders.get(order_id)
        if not order:
            return httpx.Response(
                200,
                json={"data": {"tagsAdd": {"node": None, "userErrors": [{"message": "Order not found"}]}}},
            )
        if "bhashacart-cod-confirmed" not in order["tags"]:
            order["tags"].append("bhashacart-cod-confirmed")
        state.note_guardrail("cod_tag_mutation", True, "Added bhashacart-cod-confirmed tag in Shopify")
        return httpx.Response(
            200,
            json={"data": {"tagsAdd": {"node": {"id": order_id}, "userErrors": []}}},
        )

    if "returnRequest(" in query:
        inp = variables.get("input") or {}
        order_id = str(inp.get("orderId", ""))
        line_items = inp.get("returnLineItems") or []
        order = state.orders.get(order_id)
        if not order or not line_items:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "returnRequest": {
                            "return": None,
                            "userErrors": [{"message": "Return request invalid"}],
                        }
                    }
                },
            )
        requested_ids = {li.get("fulfillmentLineItemId") for li in line_items}
        for fulfillment in order.get("returnable_fulfillments", []):
            fulfillment["items"] = [
                item for item in fulfillment.get("items", []) if item["id"] not in requested_ids
            ]
        order["returnable_fulfillments"] = [
            f for f in order.get("returnable_fulfillments", []) if f.get("items")
        ]
        if "return-requested" not in order["tags"]:
            order["tags"].append("return-requested")
        state.return_seq += 1
        return_id = f"gid://shopify/Return/{state.return_seq}"
        state.note_guardrail("return_request_mutation", True, "Submitted Shopify returnRequest mutation")
        return httpx.Response(
            200,
            json={"data": {"returnRequest": {"return": {"id": return_id}, "userErrors": []}}},
        )

    return httpx.Response(400, json={"errors": [{"message": "Unsupported demo GraphQL query"}]})


def create_demo_http_client(state: DemoState) -> httpx.AsyncClient:
    """Create an httpx.AsyncClient backed by MockTransport for Shopify, WhatsApp, and Sarvam."""

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        host = request.url.host or ""
        path = request.url.path

        # 1. Shopify Admin GraphQL
        if host.endswith(".myshopify.com") and path.endswith("/graphql.json"):
            body = json.loads(request.content.decode("utf-8") or "{}")
            return _handle_shopify_graphql(state, body)

        # 2. WhatsApp Cloud API - send message
        if host == "graph.facebook.com" and path.endswith("/messages"):
            body = json.loads(request.content.decode("utf-8") or "{}")
            state.message_seq += 1
            msg_id = f"wamid.demo.out.{state.message_seq:04d}"
            kind = body.get("type", "text")
            captured: dict[str, Any] = {
                "id": msg_id,
                "to": body.get("to"),
                "type": kind,
                "payload": body.get(kind, {}),
                "timestamp": datetime.now(UTC).isoformat(),
            }
            if kind == "audio":
                media_id = (body.get("audio") or {}).get("id", "")
                audio_bytes = state.media_store.get(media_id, b"")
                captured["audio_meta"] = {
                    "media_id": media_id,
                    "mime_type": "audio/mpeg",
                    "bytes": len(audio_bytes),
                    "text_preview": state.last_tts_text,
                    "locale": state.last_tts_locale,
                }
            state.last_outbound.append(captured)
            state.all_outbound.append(captured)
            return httpx.Response(
                200,
                json={"messaging_product": "whatsapp", "messages": [{"id": msg_id}]},
            )

        # 3. WhatsApp Cloud API - upload media
        if host == "graph.facebook.com" and path.endswith("/media"):
            state.media_seq += 1
            media_id = f"9900{state.media_seq:06d}"
            state.media_store[media_id] = bytes(request.content)
            return httpx.Response(200, json={"id": media_id})

        # 4. WhatsApp Cloud API - media metadata lookup
        if host == "graph.facebook.com" and request.method == "GET":
            media_id = path.rsplit("/", 1)[-1]
            return httpx.Response(
                200,
                json={"url": f"https://lookaside.fbsbx.com/whatsapp_media/{media_id}"},
            )

        # 5. WhatsApp lookaside audio download
        if host in {"lookaside.fbsbx.com", "lookaside.facebook.com"}:
            return httpx.Response(
                200,
                content=_DEMO_OGG_BYTES,
                headers={"Content-Type": "audio/ogg"},
            )

        # 6. Sarvam ASR
        if host == "api.sarvam.ai" and path == "/speech-to-text":
            asr = state.pending_asr or {
                "transcript": "मेरा ऑर्डर #1042 कहाँ है?",
                "language_code": "hi-IN",
                "confidence": 0.94,
            }
            state.pending_asr = None
            state.last_asr = dict(asr)
            state.note_guardrail("sarvam_asr", True, "Transcribed WhatsApp voice note")
            return httpx.Response(200, json=asr)

        # 7. Sarvam streaming TTS
        if host == "api.sarvam.ai" and path == "/text-to-speech/stream":
            body = json.loads(request.content.decode("utf-8") or "{}")
            state.last_tts_text = body.get("text")
            state.last_tts_locale = body.get("language_code")
            state.note_guardrail("sarvam_tts_stream", True, "Streamed vernacular MP3 voice reply")
            return httpx.Response(
                200,
                content=_DEMO_MP3_BYTES,
                headers={"Content-Type": "audio/mpeg"},
            )

        return httpx.Response(404, json={"error": f"Unhandled demo URL: {url}"})

    return httpx.AsyncClient(
        transport=httpx.MockTransport(handler),
        timeout=httpx.Timeout(5, connect=2),
        follow_redirects=False,
    )


# --- Local Gemini Async Client Shim ---


_TANGLISH_MARKERS = {
    "enga", "enge", "eppo", "pannunga", "varum", "iruku", "irukka", "sollunga",
    "order-ku", "thiruppi", "vanthuchu", "panam", "enakku", "venum", "mudiyuma",
    "anuppunga", "kodunga", "panna", "irukku", "vachiruken", "aagum",
}
_BANGLISH_MARKERS = {
    "amar", "kothay", "kobe", "ferot", "korbo", "ashbe", "taka", "lagbe", "hobe",
    "dite", "koto", "kothae", "pabo", "ache", "parbo", "pathaben", "korun",
}
_HINGLISH_MARKERS = {
    "mera", "meri", "mere", "kahan", "kaha", "hai", "hain", "kab", "aayega",
    "aayi", "bhai", "kya", "wapas", "vapas", "karna", "karo", "kardo", "kitna",
    "kitne", "chahiye", "milega", "paisa", "paise", "bhejo", "batao", "nahi",
    "hota", "hoti", "lagta", "lagte", "bataiye", "pakka", "diya", "kar",
    "aaya", "bhej", "mein", "milti", "milta", "aata", "sakte", "sakta",
}
_ENGLISH_MARKERS = {
    "where", "my", "order", "return", "shipping", "delivery", "confirm", "payment",
    "policy", "refund", "track", "status", "agent", "human", "support", "exchange",
    "cash", "hello", "hi", "how", "what", "when", "can", "do", "you", "is", "please",
    "help", "want", "need", "available", "accept", "long", "take", "days",
}

_ESCALATE_TERMS = (
    "agent", "human", "manager", "complaint", "damaged", "broken", "wrong item",
    "missing item", "talk to", "speak to", "support", "customer care", "representative",
    "escalate", "fraud", "scam", "defective", "stain", "torn",
    "बात करनी", "शिकायत", "खराब", "टूटा", "गलत", "मैनेजर", "इंसान", "एजेंट",
    "உதவி", "புகார்", "சேதம்", "தவறான", "மனிதர்", "ஏஜென்ட்",
    "মানুষ", "অভিযোগ", "ক্ষতিগ্রস্ত", "ভুল", "এজেন্ট", "সাপোর্ট",
)
_RETURN_TERMS = (
    "return", "returns", "wapas", "vapas", "send back", "refund", "exchange",
    "वापसी", "वापस", "रिफंड", "एक्सचेंज", "बदल",
    "ரிட்டர்ன்", "திருப்பி", "ரீஃபண்ட்", "மாற்ற", "thiruppi",
    "রিটার্ন", "ফেরত", "রিফান্ড", "বদল", "ferot",
)
_COD_TERMS = (
    "cod", "cash on delivery", "cash", "कैश", "नकद",
    "கேஷ்", "பணம்", "ক্যাশ",
)
_CONFIRM_TERMS = (
    "confirm", "confirmation", "verify", "pakka", "approve", "yes cod",
    "पक्का", "पुष्टि", "कन्फर्म",
    "உறுதி", "கன்ஃபர்ம்",
    "নিশ্চিত", "কনফার্ম",
)
_TRACK_TERMS = (
    "track", "tracking", "status", "where", "when", "kahan", "kaha", "kab",
    "aayega", "aayi", "enga", "enge", "eppo", "varum", "kothay", "kobe", "ashbe",
    "कहाँ", "कहां", "कब", "स्थिति", "स्टेटस", "ट्रैक",
    "எங்கே", "எப்போது", "நிலை", "டிராக்",
    "কোথায়", "কবে", "স্ট্যাটাস", "ট্র্যাক",
)
_POLICY_CUES = (
    "policy", "charge", "charges", "fee", "free", "available", "limit", "days",
    "how long", "how many", "kitne", "kitna", "which", "options", "methods", "accept",
    "नीति", "नियम", "उपलब्ध", "फ्री", "शुल्क", "चार्ज", "कितने", "विकल्प",
    "விதி", "விதிமுறை", "உள்ளதா", "இலவச", "எத்தனை", "என்னென்ன",
    "নীতি", "পাওয়া", "কত", "ফ্রি", "চার্জ",
)
_GREETINGS = {
    "hi", "hii", "hiii", "hey", "hello", "hola", "namaste", "namaskar",
    "vanakkam", "nomoshkar", "ok", "okay", "thanks", "thank you", "test",
    "नमस्ते", "வணக்கம்", "নমস্কার",
}


def detect_demo_locale(text: str, fallback: Locale = "hi-IN") -> Locale:
    if re.search(r"[\u0900-\u097f]", text):
        return "hi-IN"
    if re.search(r"[\u0b80-\u0bff]", text):
        return "ta-IN"
    if re.search(r"[\u0980-\u09ff]", text):
        return "bn-IN"

    lowered = text.casefold()
    words = set(re.findall(r"[a-z-]+", lowered))
    scores: dict[Locale, int] = {
        "ta-IN": len(words & _TANGLISH_MARKERS) * 2,
        "bn-IN": len(words & _BANGLISH_MARKERS) * 2,
        "hi-IN": len(words & _HINGLISH_MARKERS) * 2 + (2 if "order ka" in lowered else 0),
        "en-IN": len(words & _ENGLISH_MARKERS),
    }
    best_locale = max(scores, key=lambda loc: scores[loc])
    if scores[best_locale] > 0:
        return best_locale
    return fallback


def _contains_any(text: str, words: set[str], terms: tuple[str, ...]) -> bool:
    for term in terms:
        if " " in term or not term.isascii():
            if term in text:
                return True
        elif term in words:
            return True
    return False


def classify_demo_intent(text: str, fallback_locale: Locale) -> dict[str, Any]:
    cleaned = normalize_digits(text).strip()
    lowered = cleaned.casefold()
    locale = detect_demo_locale(cleaned, fallback_locale)
    words = set(re.findall(r"[a-z0-9-]+", lowered))

    # Extract order candidates using the exact token rule as ai_orchestrator.order_evidence
    all_tokens = ORDER_TOKEN.findall(cleaned)
    hash_tokens = [tok for tok in all_tokens if tok.startswith("#")]
    if hash_tokens:
        raw_candidates = hash_tokens
    else:
        raw_candidates = [
            tok for tok in all_tokens
            if any(ch.isdigit() for ch in tok) and (len(tok) >= 3 or any(ch.isalpha() for ch in tok))
        ]
    unique_order_keys = {tok.lstrip("#").casefold() for tok in raw_candidates}
    single_order = raw_candidates[0] if len(unique_order_keys) == 1 else None

    # Multiple distinct order IDs in one turn -> ambiguous
    if len(unique_order_keys) > 1:
        return {"kind": "faq", "topic": "general", "locale": locale, "ambiguous": True}

    # 1. Explicit human escalation / complaint / damaged goods
    if _contains_any(lowered, words, _ESCALATE_TERMS):
        return {"kind": "escalate_to_human", "locale": locale, "ambiguous": False}

    has_return = _contains_any(lowered, words, _RETURN_TERMS)
    has_cod = _contains_any(lowered, words, _COD_TERMS)
    has_confirm = _contains_any(lowered, words, _CONFIRM_TERMS)
    has_track = _contains_any(lowered, words, _TRACK_TERMS)
    has_policy = _contains_any(lowered, words, _POLICY_CUES)

    # Conflicting mutating intents on an order -> ambiguous
    if single_order and has_return and (has_cod or has_confirm):
        return {"kind": "faq", "topic": "general", "locale": locale, "ambiguous": True}

    # 2. Order-scoped actions when an order ID is present
    if single_order:
        if has_return:
            return {
                "kind": "initiate_return",
                "order_name": single_order,
                "locale": locale,
                "ambiguous": False,
            }
        if has_cod or has_confirm:
            return {
                "kind": "confirm_cod",
                "order_name": single_order,
                "locale": locale,
                "ambiguous": False,
            }
        # Default for an order ID (tracking / status / bare "#1042")
        return {
            "kind": "check_order",
            "order_name": single_order,
            "locale": locale,
            "ambiguous": False,
        }

    # 3. Very short greetings / gibberish -> ambiguous clarification
    stripped_alpha = re.sub(r"[^\w\u0900-\u097f\u0980-\u09ff\u0b80-\u0bff]+", " ", lowered).strip()
    if not stripped_alpha or stripped_alpha in _GREETINGS or len(stripped_alpha) <= 3:
        return {"kind": "faq", "topic": "general", "locale": locale, "ambiguous": True}

    # 4. General policy FAQ vs missing-order clarification
    if _contains_any(
        lowered,
        words,
        (
            "upi", "gpay", "phonepe", "paytm", "card", "credit", "debit", "netbanking", "payment",
            "payments", "भुगतान", "पेमेंट", "கட்டண", "யுபிஐ", "পেমেন্ট", "ইউপিআই",
        ),
    ):
        return {"kind": "faq", "topic": "payments", "locale": locale, "ambiguous": False}

    if has_return:
        if has_policy or any(
            k in lowered
            for k in (
                "refund", "रिफंड", "ரீஃபண்ட்", "রিফান্ড", "exchange", "एक्सचेंज",
                "बदल", "?", "क्या", "kya", "what", "how",
            )
        ):
            return {"kind": "faq", "topic": "returns", "locale": locale, "ambiguous": False}
        if any(k in lowered for k in ("my order", "mera order", "मेरा ऑर्डर", "என் ஆர்டர்", "আমার অর্ডার")):
            return {"kind": "faq", "topic": "returns", "locale": locale, "ambiguous": True}
        return {"kind": "faq", "topic": "returns", "locale": locale, "ambiguous": False}

    if has_cod:
        if has_confirm and not has_policy and any(k in lowered for k in ("order", "ऑर्डर", "ஆர்டர்", "অর্ডার")):
            return {"kind": "faq", "topic": "cod", "locale": locale, "ambiguous": True}
        return {"kind": "faq", "topic": "cod", "locale": locale, "ambiguous": False}

    if has_track and not any(
        k in lowered
        for k in (
            "shipping", "शिपिंग", "charge", "free", "फ्री", "இலவச", "ফ্রি",
            "days", "दिन", "நாட்கள்", "দিন", "policy",
        )
    ):
        return {"kind": "faq", "topic": "shipping", "locale": locale, "ambiguous": True}

    if _contains_any(
        lowered,
        words,
        (
            "shipping", "delivery", "dispatch", "courier", "delhivery", "bluedart", "pincode",
            "शिपिंग", "डिलीवरी", "டெலிவரி", "ডেলিভারি",
        ),
    ):
        return {"kind": "faq", "topic": "shipping", "locale": locale, "ambiguous": False}

    return {"kind": "faq", "topic": "general", "locale": locale, "ambiguous": False}


@dataclass(frozen=True)
class _Chunk:
    text: str


@dataclass(frozen=True)
class _EmbeddingItem:
    values: list[float]


@dataclass(frozen=True)
class _EmbedResponse:
    embeddings: list[_EmbeddingItem]


class _DemoGeminiModels:
    def __init__(self, state: DemoState) -> None:
        self._state = state

    async def generate_content_stream(
        self,
        *,
        model: str,
        contents: str,
        config: Any = None,
    ) -> AsyncIterator[_Chunk]:
        payload = json.loads(contents)
        message = str(payload.get("message", ""))
        fallback = payload.get("fallback_locale", "hi-IN")
        if fallback not in LOCALE_LABELS:
            fallback = "hi-IN"
        intent = classify_demo_intent(message, fallback)
        self._state.last_intent = dict(intent)

        async def _stream() -> AsyncIterator[_Chunk]:
            yield _Chunk(text=json.dumps({"intent": intent}, ensure_ascii=False))

        return _stream()

    async def embed_content(
        self,
        *,
        model: str,
        contents: str,
        config: Any = None,
    ) -> _EmbedResponse:
        vector = demo_embed(str(contents))
        return _EmbedResponse(embeddings=[_EmbeddingItem(values=vector)])


class DemoGeminiClient:
    """Async Gemini client shim matching genai.Client().aio."""

    def __init__(self, state: DemoState) -> None:
        self.models = _DemoGeminiModels(state)

    async def aclose(self) -> None:
        return None


# --- DemoRuntime Container ---


_TELEMETRY_SEEDED = False


def seed_baseline_telemetry_once() -> None:
    """Seed realistic warm-path observations once if telemetry store is empty."""
    global _TELEMETRY_SEEDED
    if _TELEMETRY_SEEDED:
        return
    snapshot_fn = getattr(telemetry, "metrics_snapshot", None)
    if callable(snapshot_fn):
        snap = snapshot_fn()
        if snap.get("hops"):
            _TELEMETRY_SEEDED = True
            return
    for hop_name, samples in _BASELINE_TELEMETRY_SAMPLES.items():
        for value in samples:
            telemetry.observe(hop_name, value)
    _TELEMETRY_SEEDED = True


class DemoRuntime:
    """Self-contained zero-dependency local Demo Mode runtime executing the real Orchestrator."""

    def __init__(self) -> None:
        self.phone_id = DEMO_PHONE_ID
        self.store = demo_store()
        self.display_name = DEMO_DISPLAY_NAME
        self.state = DemoState(
            store=self.store,
            phone_id=self.phone_id,
            display_name=self.display_name,
        )
        self.redis = DemoRedis()
        self.repo = DemoRepository(self.state)
        self.ai = DemoGeminiClient(self.state)
        self.http = create_demo_http_client(self.state)
        self.orchestrator = Orchestrator(
            self.http,
            self.redis,  # type: ignore[arg-type]
            self.repo,  # type: ignore[arg-type]
            self.ai,  # type: ignore[arg-type]
        )
        self._sandbox_lock = asyncio.Lock()
        seed_baseline_telemetry_once()

    async def aclose(self) -> None:
        await self.http.aclose()
        await self.redis.aclose()
        await self.ai.aclose()

    @staticmethod
    def _format_outbound(raw_messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        formatted: list[dict[str, Any]] = []
        for msg in raw_messages:
            kind = msg.get("type", "text")
            payload = msg.get("payload") or {}
            if kind == "text":
                formatted.append(
                    {
                        "kind": "text",
                        "body": str(payload.get("body", "")),
                    }
                )
            elif kind == "interactive":
                body_text = str((payload.get("body") or {}).get("text", ""))
                raw_buttons = (payload.get("action") or {}).get("buttons") or []
                buttons = [
                    {
                        "id": str((b.get("reply") or {}).get("id", "")),
                        "title": str((b.get("reply") or {}).get("title", "")),
                    }
                    for b in raw_buttons
                ]
                formatted.append(
                    {
                        "kind": "buttons",
                        "body": body_text,
                        "buttons": buttons,
                    }
                )
            elif kind == "audio":
                meta = msg.get("audio_meta") or {}
                transcript = meta.get("text_preview") or ""
                duration_ms = max(1800, min(9000, len(transcript) * 45)) if transcript else 2400
                formatted.append(
                    {
                        "kind": "audio",
                        "body": transcript or "Voice reply",
                        "audio_duration_ms": duration_ms,
                        "audio_transcript": transcript or None,
                    }
                )
            elif kind == "template":
                tpl_name = str(payload.get("name", "template"))
                components = payload.get("components") or []
                params = [
                    str(p.get("text", ""))
                    for comp in components
                    if comp.get("type") == "body"
                    for p in comp.get("parameters") or []
                ]
                buttons = [
                    {
                        "id": str(p.get("payload", "")),
                        "title": "Confirm COD",
                    }
                    for comp in components
                    if comp.get("type") == "button"
                    for p in comp.get("parameters") or []
                    if p.get("payload")
                ]
                formatted.append(
                    {
                        "kind": "template",
                        "body": (
                            f"Template {tpl_name}: {', '.join(params)}"
                            if params
                            else f"Template {tpl_name}"
                        ),
                        "buttons": buttons,
                    }
                )
            else:
                formatted.append({"kind": kind, "body": str(payload)})
        return formatted

    def _find_order_by_name(self, order_name: str) -> dict[str, Any]:
        needle = (order_name or "").strip()
        needle_norm = needle.lstrip("#").casefold()
        for order in self.state.orders.values():
            if (
                order["id"] == needle
                or order["name"].casefold() == needle.casefold()
                or order["name"].lstrip("#").casefold() == needle_norm
            ):
                return order
        raise KeyError(f"Order not found: {order_name}")

    def _serialize_order(self, order: dict[str, Any]) -> dict[str, Any]:
        cod_eligible = (
            not order["cancelledAt"]
            and order["displayFinancialStatus"] in {"PENDING", "AUTHORIZED"}
            and bool(set(order["paymentGatewayNames"]) & set(self.store.cod_gateways))
            and "bhashacart-cod-confirmed" not in order["tags"]
        )
        returnable_lines = sum(
            len(f.get("items", [])) for f in order.get("returnable_fulfillments", [])
        )
        tracking_list = [
            {
                "company": t.get("company", ""),
                "carrier": t.get("company", ""),
                "number": t.get("number", ""),
                "tracking_number": t.get("number", ""),
                "status": order["displayFulfillmentStatus"],
            }
            for f in order.get("fulfillments", [])
            for t in f.get("trackingInfo", [])
            if t.get("number")
        ]
        addr = order.get("shippingAddress") or {}
        city = addr.get("city", "")
        canonical_phone = re.sub(r"[^0-9]", "", order.get("phone") or "")
        items = [
            {
                "id": item.get("fulfillment_line_id"),
                "line_id": item.get("fulfillment_line_id"),
                "title": item.get("name"),
                "name": item.get("name"),
                "quantity": item.get("quantity", 1),
            }
            for item in order.get("items", [])
        ]
        item_count = sum(int(item.get("quantity", 1)) for item in order.get("items", []))
        rto_score, rto_level, rto_factors, recommended_action = _compute_rto_risk(
            order, self.store.cod_gateways
        )
        return {
            "id": order["id"],
            "name": order["name"],
            "phone": order["phone"],
            "owned_by_demo_customer": canonical_phone == DEMO_CUSTOMER_PHONE,
            "city": city,
            "shipping_city": city,
            "province": addr.get("province", ""),
            "created_at": order.get("created_at") or _iso_ago(hours=12),
            "displayFinancialStatus": order["displayFinancialStatus"],
            "displayFulfillmentStatus": order["displayFulfillmentStatus"],
            "paymentGatewayNames": list(order["paymentGatewayNames"]),
            "tags": list(order["tags"]),
            "tracking": tracking_list[0] if tracking_list else None,
            "total_inr": order.get("total_inr", 0),
            "items": items,
            "item_count": item_count,
            "cod_eligible": cod_eligible,
            "returnable_count": returnable_lines,
            "rto_risk_score": rto_score,
            "rto_risk_level": rto_level,
            "rto_risk_factors": rto_factors,
            "recommended_action": recommended_action,
        }

    def serialize_orders(self) -> list[dict[str, Any]]:
        result = [self._serialize_order(order) for order in self.state.orders.values()]
        result.sort(key=lambda o: o["name"])
        return result

    def manual_confirm_cod(self, order_name: str) -> dict[str, Any]:
        order = self._find_order_by_name(order_name)
        if "bhashacart-cod-confirmed" not in order["tags"]:
            order["tags"].append("bhashacart-cod-confirmed")
        store_key = str(self.store.store_id)
        token = f"manual_cod_{order['name'].lstrip('#').lower()}"
        now = datetime.now(UTC).isoformat()
        key = (store_key, token)
        if key not in self.state.actions:
            self.state.actions[key] = {
                "store_id": store_key,
                "token": token,
                "kind": "confirm_cod",
                "order_id": order["id"],
                "line_id": None,
                "provider_id": order["id"],
                "reconciliation_status": "reconciled",
                "created_at": now,
                "completed_at": now,
            }
        else:
            existing = self.state.actions[key]
            existing["provider_id"] = existing.get("provider_id") or order["id"]
            existing["reconciliation_status"] = "reconciled"
            existing["completed_at"] = existing.get("completed_at") or now
        return self._serialize_order(order)

    def update_order_tags(
        self,
        order_name: str,
        add_tags: list[str] | None = None,
        remove_tags: list[str] | None = None,
    ) -> dict[str, Any]:
        order = self._find_order_by_name(order_name)
        tags: list[str] = order["tags"]
        for raw_tag in add_tags or []:
            tag = str(raw_tag).strip()
            if tag and tag not in tags:
                tags.append(tag)
        if remove_tags:
            to_remove = {str(t).strip() for t in remove_tags if str(t).strip()}
            order["tags"] = [t for t in tags if t not in to_remove]
        return self._serialize_order(order)

    # --- Live Customer Conversations Inbox ---

    def list_conversations(
        self,
        search: str | None = None,
        locale: str | None = None,
        status: str | None = None,
    ) -> list[dict[str, Any]]:
        needle = (search or "").strip().casefold()
        locale_filter = (locale or "").strip()
        status_filter = (status or "").strip()
        threads: list[dict[str, Any]] = []
        for thread in self.state.conversations.values():
            if locale_filter and locale_filter != "all" and thread.get("locale") != locale_filter:
                continue
            if status_filter and status_filter != "all" and thread.get("status") != status_filter:
                continue
            if needle:
                haystack_parts = [
                    str(thread.get("sender", "")),
                    str(thread.get("customer_name", "")),
                    str(thread.get("last_intent", "")),
                    " ".join(str(o) for o in thread.get("order_names", [])),
                ]
                for msg in thread.get("messages", []):
                    haystack_parts.append(str(msg.get("body", "")))
                    if msg.get("transcript"):
                        haystack_parts.append(str(msg["transcript"]))
                if needle not in " ".join(haystack_parts).casefold():
                    continue
            threads.append(copy.deepcopy(thread))
        threads.sort(key=lambda item: str(item.get("updated_at", "")), reverse=True)
        return threads

    def send_agent_reply(
        self, sender: str, body: str, locale: str = "en-IN"
    ) -> dict[str, Any]:
        text = (body or "").strip()
        if not text:
            raise ValueError("Reply body cannot be empty")
        sender_digits = re.sub(r"[^0-9]", "", sender or "") or (sender or "").strip()
        if not sender_digits:
            raise ValueError("Sender is required")
        now = datetime.now(UTC).isoformat()
        thread = self.state.conversations.get(sender_digits)
        resolved_locale = locale if locale in LOCALE_LABELS else "en-IN"
        if thread is None:
            suffix = sender_digits[-4:] if len(sender_digits) >= 4 else sender_digits
            thread = {
                "sender": sender_digits,
                "customer_name": f"Customer +{suffix}",
                "locale": resolved_locale,
                "status": "resolved",
                "last_intent": "agent_reply",
                "order_names": [],
                "unread_count": 0,
                "updated_at": now,
                "messages": [],
            }
            self.state.conversations[sender_digits] = thread

        self.state.message_seq += 1
        new_msg: dict[str, Any] = {
            "id": f"wamid.demo.agent.{self.state.message_seq:04d}",
            "direction": "agent",
            "channel": "text",
            "locale": resolved_locale,
            "body": text,
            "transcript": None,
            "intent": "agent_reply",
            "latency_ms": None,
            "created_at": now,
        }
        thread["messages"].append(new_msg)
        thread["unread_count"] = 0
        thread["updated_at"] = now
        if thread.get("status") == "needs_human":
            thread["status"] = "resolved"
        return {
            "thread": copy.deepcopy(thread),
            "message": dict(new_msg),
        }

    def _record_sandbox_conversation(
        self,
        message: WhatsAppMessage,
        *,
        detected_locale: str,
        intent_kind: str,
        outcome: str,
        outbound: list[dict[str, Any]],
        raw_outbound: list[dict[str, Any]],
        total_ms: float,
    ) -> None:
        sender = re.sub(r"[^0-9]", "", message.sender or "") or DEMO_CUSTOMER_PHONE
        now = datetime.now(UTC).isoformat()
        thread = self.state.conversations.get(sender)
        if thread is None:
            suffix = sender[-4:] if len(sender) >= 4 else sender
            thread = {
                "sender": sender,
                "customer_name": f"Customer +{suffix}",
                "locale": detected_locale,
                "status": "ai_handled",
                "last_intent": intent_kind,
                "order_names": [],
                "unread_count": 0,
                "updated_at": now,
                "messages": [],
            }
            self.state.conversations[sender] = thread

        inbound_transcript: str | None = None
        if message.type == "audio":
            inbound_channel = "voice"
            inbound_transcript = str(
                (self.state.last_asr or {}).get("transcript") or "Voice note"
            )
            inbound_body = inbound_transcript
        elif message.type == "interactive":
            inbound_channel = "button"
            btn = message.interactive.button_reply if message.interactive else None
            inbound_body = btn.id if btn else "[button]"
        elif message.type == "button":
            inbound_channel = "button"
            inbound_body = message.button.payload if message.button else "[button]"
        else:
            inbound_channel = "text"
            inbound_body = message.text.body if message.text else f"[{message.type}]"

        thread["messages"].append(
            {
                "id": message.id or f"wamid.demo.in.{uuid4().hex[:10]}",
                "direction": "inbound",
                "channel": inbound_channel,
                "locale": detected_locale,
                "body": inbound_body,
                "transcript": inbound_transcript,
                "intent": intent_kind,
                "latency_ms": None,
                "created_at": now,
            }
        )

        mentioned_orders: list[str] = []
        if self.state.last_intent and self.state.last_intent.get("order_name"):
            mentioned_orders.append(str(self.state.last_intent["order_name"]))
        for tok in ORDER_TOKEN.findall(normalize_digits(inbound_body)):
            if tok.startswith("#"):
                mentioned_orders.append(tok)
        for raw_order in mentioned_orders:
            canonical = raw_order if raw_order.startswith("#") else f"#{raw_order}"
            if canonical not in thread["order_names"]:
                thread["order_names"].append(canonical)

        reply_ts = datetime.now(UTC).isoformat()
        for idx, out in enumerate(outbound):
            kind = out.get("kind", "text")
            if kind == "audio":
                out_channel = "voice"
            elif kind in {"buttons", "template"} and out.get("buttons"):
                out_channel = "button"
            else:
                out_channel = "text"
            out_id = (
                str(raw_outbound[idx].get("id"))
                if idx < len(raw_outbound) and raw_outbound[idx].get("id")
                else f"wamid.demo.out.{uuid4().hex[:10]}"
            )
            thread["messages"].append(
                {
                    "id": out_id,
                    "direction": "outbound",
                    "channel": out_channel,
                    "locale": detected_locale,
                    "body": str(out.get("body", "")),
                    "transcript": out.get("audio_transcript"),
                    "intent": intent_kind,
                    "latency_ms": total_ms,
                    "created_at": reply_ts,
                }
            )

        thread["locale"] = detected_locale
        thread["last_intent"] = intent_kind
        thread["updated_at"] = reply_ts
        if outcome == "handoff":
            thread["status"] = "needs_human"
            thread["unread_count"] = int(thread.get("unread_count", 0)) + 1
        else:
            thread["status"] = "ai_handled"

    # --- Multi-Store Onboarding CRUD ---

    def list_demo_stores(self) -> list[dict[str, Any]]:
        return [copy.deepcopy(store) for store in self.state.extra_stores.values()]

    def upsert_demo_store(self, payload: dict[str, Any]) -> dict[str, Any]:
        raw_phone = str(
            payload.get("phone_number_id") or payload.get("phone_id") or ""
        ).strip()
        phone_number_id = re.sub(r"[^0-9]", "", raw_phone)
        if not phone_number_id:
            raise ValueError("phone_number_id is required")

        now = datetime.now(UTC).isoformat()
        existing = self.state.extra_stores.get(phone_number_id)
        if existing is not None:
            store_id = str(existing["store_id"])
            created_at = str(existing.get("created_at") or now)
            is_default = bool(existing.get("is_default", False))
        else:
            raw_id = payload.get("store_id")
            store_id = (
                str(raw_id)
                if raw_id
                else str(uuid5(NAMESPACE_URL, f"bhashacart:demo-store:{phone_number_id}"))
            )
            created_at = now
            is_default = False

        shop_domain = str(
            payload.get("shop_domain")
            or payload.get("domain")
            or (existing.get("shop_domain") if existing else "")
            or f"store-{phone_number_id[-4:]}.myshopify.com"
        ).strip()
        default_name = shop_domain.split(".")[0].replace("-", " ").title()
        display_name = str(
            payload.get("display_name")
            or payload.get("name")
            or (existing.get("display_name") if existing else "")
            or default_name
        ).strip()
        raw_locale = str(
            payload.get("locale")
            or payload.get("locale_default")
            or (existing.get("locale") if existing else "hi-IN")
        ).strip()
        locale = raw_locale if raw_locale in LOCALE_LABELS else "hi-IN"
        cod_template = (
            payload["cod_template"]
            if "cod_template" in payload
            else (existing.get("cod_template") if existing else "cod_confirmation_v2")
        )
        cod_template_language = str(
            payload.get("cod_template_language")
            or (existing.get("cod_template_language") if existing else locale.split("-")[0])
        ).strip()
        raw_gateways = (
            payload.get("cod_gateways")
            if "cod_gateways" in payload
            else (
                existing.get("cod_gateways")
                if existing
                else ["Cash on Delivery (COD)", "Manual COD"]
            )
        )
        cod_gateways = [str(g).strip() for g in (raw_gateways or []) if str(g).strip()]
        if not cod_gateways:
            cod_gateways = ["Cash on Delivery (COD)"]
        whatsapp_number = str(
            payload.get("whatsapp_number")
            or (existing.get("whatsapp_number") if existing else f"+{phone_number_id}")
        ).strip()

        record: dict[str, Any] = {
            "store_id": store_id,
            "id": store_id,
            "phone_number_id": phone_number_id,
            "phone_id": phone_number_id,
            "name": display_name,
            "display_name": display_name,
            "domain": shop_domain,
            "shop_domain": shop_domain,
            "whatsapp_number": whatsapp_number,
            "locale": locale,
            "locale_default": locale,
            "cod_template": cod_template,
            "cod_template_language": cod_template_language,
            "cod_gateways": cod_gateways,
            "is_default": is_default,
            "created_at": created_at,
            "updated_at": now,
        }
        self.state.extra_stores[phone_number_id] = record
        return copy.deepcopy(record)

    def delete_demo_store(self, phone_number_id: str) -> bool:
        key = re.sub(r"[^0-9]", "", phone_number_id or "") or (phone_number_id or "").strip()
        if key not in self.state.extra_stores:
            return False
        if len(self.state.extra_stores) <= 1:
            raise ValueError("Cannot delete the last active store")
        self.state.extra_stores.pop(key)
        return True

    def reset_sandbox(self) -> list[dict[str, Any]]:
        self.state.reset()
        self.redis.clear_actions_and_cache()
        self.repo.reset()
        return self.serialize_orders()

    def reset(self) -> list[dict[str, Any]]:
        return self.reset_sandbox()

    async def run_sandbox_turn(
        self,
        message: WhatsAppMessage,
        *,
        asr_override: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        async with self._sandbox_lock:
            self.state.last_outbound.clear()
            self.state.pending_asr = None
            self.state.last_asr = None
            self.state.last_intent = None
            self.state.last_tts_text = None
            self.state.last_tts_locale = None
            self.state.turn_guardrails.clear()
            if asr_override is not None:
                self.state.pending_asr = dict(asr_override)

            try:
                if message.type == "text" and message.text and PRIVATE_INPUT.search(message.text.body):
                    self.state.note_guardrail(
                        "private_input_filter",
                        True,
                        "Message contains digits/identifier; excluded from embedding cache",
                    )
                if message.type == "interactive":
                    self.state.note_guardrail(
                        "two_step_confirmation",
                        True,
                        "Customer tapped WhatsApp confirmation button",
                    )

                from .ai_orchestrator import capture_guardrails

                capture_fn = getattr(telemetry, "capture_trace", None)
                started = perf_counter()
                hops: list[dict[str, Any]] = []
                orchestrator_guardrails: list[dict[str, Any]] = []
                if callable(capture_fn):
                    with capture_fn() as captured_hops, capture_guardrails() as captured_gr, telemetry.response_clock(time()):
                        await self.orchestrator.live(self.phone_id, self.store, message)
                    hops = list(captured_hops)
                    orchestrator_guardrails = list(captured_gr)
                else:
                    with capture_guardrails() as captured_gr, telemetry.response_clock(time()):
                        await self.orchestrator.live(self.phone_id, self.store, message)
                    orchestrator_guardrails = list(captured_gr)
                for item in orchestrator_guardrails:
                    self.state.note_guardrail(item["name"], bool(item["passed"]), str(item.get("detail", "")))
                total_ms = round((perf_counter() - started) * 1000.0, 2)

                asr_conf: float | None = None
                detected_locale: str = self.store.locale
                if self.state.last_asr:
                    detected_locale = str(self.state.last_asr.get("language_code") or detected_locale)
                    raw_conf = self.state.last_asr.get("confidence")
                    if isinstance(raw_conf, (int, float)):
                        asr_conf = float(raw_conf)
                        threshold = settings().asr_min_confidence
                        passed = asr_conf >= threshold
                        self.state.note_guardrail(
                            "asr_confidence_gate",
                            passed,
                            f"ASR confidence {asr_conf:.2f} vs threshold {threshold:.2f}",
                        )
                    else:
                        self.state.note_guardrail(
                            "asr_confidence_gate",
                            False,
                            "ASR confidence missing; mutating intents blocked",
                        )
                if self.state.last_intent:
                    detected_locale = str(self.state.last_intent.get("locale") or detected_locale)
                    if self.state.last_intent.get("ambiguous"):
                        self.state.note_guardrail(
                            "ambiguity_guard",
                            False,
                            "Ambiguous intent routed to safe clarification",
                        )

                hop_names = {h["hop"] for h in hops}
                cache_hit = "faq_cache_rank" in hop_names
                if cache_hit:
                    self.state.note_guardrail(
                        "faq_valkey_cache",
                        True,
                        "Served grounded FAQ bucket from Valkey warm cache",
                    )
                elif "faq_pgvector" in hop_names:
                    self.state.note_guardrail(
                        "faq_pgvector_grounding",
                        True,
                        "Queried pgvector policy bucket and populated cache",
                    )

                raw_outbound = list(self.state.last_outbound)
                outbound = self._format_outbound(raw_outbound)
                if outbound and outbound[0]["kind"] == "buttons":
                    self.state.note_guardrail(
                        "two_step_confirmation",
                        True,
                        "Sent interactive WhatsApp confirmation prompt before mutation",
                    )

                guardrail_names = {g["name"] for g in self.state.turn_guardrails}
                intent_kind = (
                    str(self.state.last_intent.get("kind"))
                    if self.state.last_intent
                    else ("confirm_button" if message.type == "interactive" else "unknown")
                )
                outcome = "replied"
                if "human_handoff" in guardrail_names:
                    outcome = "handoff"
                elif "cod_tag_mutation" in guardrail_names or "return_request_mutation" in guardrail_names:
                    outcome = "confirmed"
                elif outbound and outbound[0]["kind"] == "buttons":
                    outcome = "prompted"

                await self.repo.record_conversation_event(
                    self.store.store_id,
                    message.id,
                    "voice" if message.type == "audio" else message.type,
                    detected_locale,
                    intent_kind,
                    outcome,
                    total_ms,
                )

                self._record_sandbox_conversation(
                    message,
                    detected_locale=detected_locale,
                    intent_kind=intent_kind,
                    outcome=outcome,
                    outbound=outbound,
                    raw_outbound=raw_outbound,
                    total_ms=total_ms,
                )

                return {
                    "event_id": message.id,
                    "outbound": outbound,
                    "trace": {
                        "detected_locale": detected_locale,
                        "asr_confidence": asr_conf,
                        "intent": self.state.last_intent,
                        "guardrails": list(self.state.turn_guardrails),
                        "hops": hops,
                        "total_ms": total_ms,
                        "within_budget": total_ms <= 800.0,
                    },
                    "orders": self.serialize_orders(),
                }
            finally:
                self.state.pending_asr = None


def create_demo_runtime() -> DemoRuntime:
    return DemoRuntime()
