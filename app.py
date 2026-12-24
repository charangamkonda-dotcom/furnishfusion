"""
FurnishFusion — Stylish Furniture Marketplace
Single-file Flask backend with Amazon DynamoDB & Amazon SNS integration (Boto3)
and a clearly separated persistent Local Demo Mode (instance/demo_data.json).

Security rules:
- Never hardcode AWS access keys or secret keys.
- Authenticate on EC2 using an attached IAM Role / Instance Profile via Boto3's
  default credential provider chain.
- Read only non-secret configuration (region, table names, SNS topic ARN) from
  environment variables.
"""

from __future__ import annotations

import datetime as dt
import decimal
import functools
import json
import logging
import os
import re
import tempfile
import threading
import uuid
from typing import Any

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import BotoCoreError, ClientError, NoCredentialsError
from flask import (
    Flask,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.security import check_password_hash, generate_password_hash

# ---------------------------------------------------------------------------
# Logging & Flask Initialization
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO"),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("furnishfusion")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if os.environ.get("VERCEL") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
    INSTANCE_DIR = os.path.join(tempfile.gettempdir(), "furnishfusion_instance")
else:
    INSTANCE_DIR = os.path.join(BASE_DIR, "instance")

try:
    os.makedirs(INSTANCE_DIR, exist_ok=True)
except OSError:
    INSTANCE_DIR = os.path.join(tempfile.gettempdir(), "furnishfusion_instance")
    try:
        os.makedirs(INSTANCE_DIR, exist_ok=True)
    except OSError as exc:
        logger.warning("No writable instance dir available (%s); demo store will use memory.", exc)

DEMO_DATA_PATH = os.path.join(INSTANCE_DIR, "demo_data.json")

app = Flask(
    __name__,
    template_folder=os.path.join(BASE_DIR, "templates"),
    static_folder=os.path.join(BASE_DIR, "static"),
)
app.config["SECRET_KEY"] = os.environ.get(
    "SECRET_KEY", "furnishfusion-local-dev-session-key-change-in-prod"
)
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = (
    os.environ.get("SESSION_COOKIE_SECURE", "false").lower() == "true"
)
app.config["PERMANENT_SESSION_LIFETIME"] = dt.timedelta(days=30)
app.config["JSON_SORT_KEYS"] = False

# ---------------------------------------------------------------------------
# Non-Secret AWS Configuration (Environment Variables Only)
# ---------------------------------------------------------------------------

FF_MODE_REQUESTED = os.environ.get("FF_MODE", "auto").strip().lower()
AWS_REGION = os.environ.get("AWS_REGION", os.environ.get("AWS_DEFAULT_REGION", "us-east-1"))
SNS_TOPIC_ARN = os.environ.get("SNS_TOPIC_ARN", "").strip()

TABLE_NAMES = {
    "products": os.environ.get("DYNAMODB_PRODUCTS_TABLE", "FurnishFusion_Products"),
    "users": os.environ.get("DYNAMODB_USERS_TABLE", "FurnishFusion_Users"),
    "carts": os.environ.get("DYNAMODB_CARTS_TABLE", "FurnishFusion_Carts"),
    "wishlists": os.environ.get("DYNAMODB_WISHLISTS_TABLE", "FurnishFusion_Wishlists"),
    "orders": os.environ.get("DYNAMODB_ORDERS_TABLE", "FurnishFusion_Orders"),
    "reviews": os.environ.get("DYNAMODB_REVIEWS_TABLE", "FurnishFusion_Reviews"),
    "inquiries": os.environ.get("DYNAMODB_INQUIRIES_TABLE", "FurnishFusion_Inquiries"),
    "notifications": os.environ.get(
        "DYNAMODB_NOTIFICATIONS_TABLE", "FurnishFusion_Notifications"
    ),
}

# ---------------------------------------------------------------------------
# Domain Constants
# ---------------------------------------------------------------------------

LOW_STOCK_THRESHOLD = 3

ORDER_STATUSES = [
    "Pending",
    "Confirmed",
    "Crafted & Packed",
    "Out for Delivery",
    "Delivered",
    "Cancelled",
]

CATEGORIES = [
    "Living Room",
    "Dining",
    "Bedroom",
    "Home Office",
    "Curated Sets",
]

STYLES = [
    "Scandinavian",
    "Mid-Century",
    "Architectural",
    "Organic Modern",
    "Minimalist",
]

MATERIALS = [
    "Solid Walnut",
    "White Oak",
    "Roman Travertine",
    "Belgian Linen",
    "Bouclé",
    "Cane & Ash",
]

DELIVERY_TIERS = {
    "standard": {
        "id": "standard",
        "label": "Standard Curbside Delivery",
        "eta": "7–10 business days",
        "cost": 0.0,
        "free_threshold": 0.0,
        "description": "Complimentary insured curbside delivery on all marketplace orders.",
    },
    "white_glove": {
        "id": "white_glove",
        "label": "White-Glove In-Room Setup",
        "eta": "5–7 business days",
        "cost": 149.0,
        "free_threshold": 3500.0,
        "description": "Scheduled two-person placement, assembly, and packaging removal.",
    },
    "express": {
        "id": "express",
        "label": "Priority Artisan Dispatch",
        "eta": "3–4 business days",
        "cost": 225.0,
        "free_threshold": None,
        "description": "Expedited crating and dedicated carrier routing for in-stock pieces.",
    },
}

PROMO_CODES = {
    "WELCOME10": {
        "code": "WELCOME10",
        "percent": 10,
        "min_subtotal": 500,
        "description": "10% off your first order over $500",
    },
    "FURNISH15": {
        "code": "FURNISH15",
        "percent": 15,
        "min_subtotal": 1800,
        "description": "15% off curated orders over $1,800",
    },
    "STUDIO20": {
        "code": "STUDIO20",
        "percent": 20,
        "min_subtotal": 4000,
        "description": "20% trade & whole-room discount over $4,000",
    },
}

TAX_RATE = 0.08  # 8% estimated sales tax

# ---------------------------------------------------------------------------
# Helpers & Serialization
# ---------------------------------------------------------------------------


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def to_dynamodb_value(obj: Any) -> Any:
    """Recursively convert floats to Decimal for DynamoDB storage."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return decimal.Decimal(str(round(obj, 2)))
    if isinstance(obj, dict):
        return {k: to_dynamodb_value(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [to_dynamodb_value(v) for v in obj]
    return obj


def from_dynamodb_value(obj: Any) -> Any:
    """Recursively convert Decimal values back to int/float for JSON responses."""
    if isinstance(obj, decimal.Decimal):
        if obj % 1 == 0:
            return int(obj)
        return float(obj)
    if isinstance(obj, dict):
        return {k: from_dynamodb_value(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [from_dynamodb_value(v) for v in obj]
    return obj


def is_valid_email(email: str) -> bool:
    return bool(re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email or ""))


def sanitize_user(user: dict[str, Any] | None) -> dict[str, Any] | None:
    if not user:
        return None
    return {
        "user_id": user["user_id"],
        "name": user["name"],
        "email": user["email"],
        "role": user.get("role", "customer"),
        "created_at": user.get("created_at", ""),
    }


def make_cart_key(product_id: str, finish: str) -> str:
    clean_finish = re.sub(r"[^a-zA-Z0-9_-]+", "_", (finish or "Default").strip()).strip("_")
    return f"{product_id}#{clean_finish or 'Default'}"


def get_actor_cart_id() -> str:
    """Return authenticated user_id or a persistent anonymous guest cart key."""
    if session.get("user_id"):
        return session["user_id"]
    if "guest_id" not in session:
        session["guest_id"] = f"guest_{uuid.uuid4().hex[:12]}"
    return session["guest_id"]


def calculate_order_pricing(
    items: list[dict[str, Any]],
    delivery_tier_id: str,
    promo_code: str | None = None,
) -> dict[str, Any]:
    subtotal = round(sum(float(i["price"]) * int(i["quantity"]) for i in items), 2)
    tier = DELIVERY_TIERS.get(delivery_tier_id, DELIVERY_TIERS["standard"])
    shipping = float(tier["cost"])
    if tier["free_threshold"] is not None and subtotal >= float(tier["free_threshold"]):
        shipping = 0.0

    applied_promo = None
    discount = 0.0
    if promo_code:
        code_upper = promo_code.strip().upper()
        promo = PROMO_CODES.get(code_upper)
        if promo and subtotal >= promo["min_subtotal"]:
            applied_promo = code_upper
            discount = round(subtotal * (promo["percent"] / 100.0), 2)

    taxable = max(0.0, subtotal - discount)
    tax = round(taxable * TAX_RATE, 2)
    total = round(taxable + shipping + tax, 2)
    return {
        "subtotal": subtotal,
        "discount": discount,
        "promo_code": applied_promo,
        "shipping": shipping,
        "delivery_tier": tier["id"],
        "delivery_label": tier["label"],
        "delivery_eta": tier["eta"],
        "tax": tax,
        "total": total,
    }


# ---------------------------------------------------------------------------
# Realistic Seed Data (FurnishFusion Domain-Specific)
# ---------------------------------------------------------------------------


def build_seed_data() -> dict[str, Any]:
    now = utc_now_iso()
    products = [
        {
            "product_id": "ff-sofa-soraia",
            "sku": "FF-LIV-001",
            "name": "Soraia Curved Bouclé Sofa",
            "subtitle": "Three-seater lounge sofa on tapered American walnut legs",
            "category": "Living Room",
            "style": "Organic Modern",
            "primary_material": "Bouclé",
            "price": 2480.0,
            "compare_at_price": 2850.0,
            "stock": 8,
            "featured": True,
            "bestseller": True,
            "badge": "Bestseller",
            "image": "/static/images/sofa_boucle.jpg",
            "maker": "Atelier Nord, Copenhagen",
            "lead_time": "In stock — ships in 3–5 days",
            "dimensions": {"width_in": 92, "depth_in": 38, "height_in": 31, "seat_height_in": 17},
            "weight_lbs": 148,
            "materials": [
                "Heavyweight Belgian wool-blend bouclé (80,000 Martindale rubs)",
                "Kiln-dried FSC-certified solid beechwood internal frame",
                "Sustainably harvested solid American walnut tapered legs",
                "CertiPUR-US high-resilience feather-wrapped foam cushions",
            ],
            "care": "Vacuum gently with a soft brush attachment weekly. Blot spills immediately with a clean dry linen cloth.",
            "finishes": [
                {"name": "Warm Ivory", "hex": "#F1ECE2"},
                {"name": "Oatmeal Stone", "hex": "#D8CEBE"},
                {"name": "Muted Terracotta", "hex": "#B56A4E"},
            ],
            "description": (
                "Sculpted to anchor calm living spaces, the Soraia sofa pairs a gently enveloping "
                "curved silhouette with plush architectural cushions. Hand-upholstered in tactile "
                "ivory bouclé and lifted on slender oiled walnut legs, it brings quiet warmth and "
                "enduring comfort to everyday lounging."
            ),
            "rating": 4.9,
            "review_count": 2,
            "created_at": "2026-10-12T09:00:00+00:00",
        },
        {
            "product_id": "ff-chair-kova",
            "sku": "FF-LIV-002",
            "name": "Kova Walnut Lounge Chair",
            "subtitle": "Sculpted solid walnut frame with aniline saddle leather cushions",
            "category": "Living Room",
            "style": "Mid-Century",
            "primary_material": "Solid Walnut",
            "price": 1290.0,
            "compare_at_price": 1450.0,
            "stock": 5,
            "featured": True,
            "bestseller": True,
            "badge": "Artisan Crafted",
            "image": "/static/images/chair_walnut.jpg",
            "maker": "Verve Woodworks, Portland",
            "lead_time": "In stock — ships in 2–4 days",
            "dimensions": {"width_in": 31, "depth_in": 33, "height_in": 31, "seat_height_in": 16},
            "weight_lbs": 46,
            "materials": [
                "Mortise-and-tenon solid American black walnut frame",
                "Full-grain vegetable-tanned cognac aniline leather",
                "Hand-rubbed matte plant-oil timber finish",
            ],
            "care": "Condition leather twice annually with neutral beeswax balm. Dust walnut frame with a dry microfiber cloth.",
            "finishes": [
                {"name": "Cognac Saddle", "hex": "#9A5B37"},
                {"name": "Espresso Leather", "hex": "#4E372B"},
                {"name": "Warm Sand Linen", "hex": "#D5C8B6"},
            ],
            "description": (
                "An heirloom accent chair defined by flowing hand-sanded armrests and deep, "
                "pitched seating geometry. Over years of daily use, the full-grain cognac leather "
                "develops a rich natural patina that deepens alongside the grain of the walnut."
            ),
            "rating": 5.0,
            "review_count": 1,
            "created_at": "2026-10-15T10:30:00+00:00",
        },
        {
            "product_id": "ff-table-verona",
            "sku": "FF-LIV-003",
            "name": "Verona Travertine Coffee Table",
            "subtitle": "Honed Roman travertine oval slab on fluted cylindrical plinths",
            "category": "Living Room",
            "style": "Architectural",
            "primary_material": "Roman Travertine",
            "price": 1640.0,
            "compare_at_price": 0.0,
            "stock": 2,
            "featured": True,
            "bestseller": False,
            "badge": "Limited Stock",
            "image": "/static/images/table_travertine.jpg",
            "maker": "Pietra Studio, Tivoli",
            "lead_time": "Only 2 left — crated freight shipping",
            "dimensions": {"width_in": 54, "depth_in": 28, "height_in": 14, "seat_height_in": 0},
            "weight_lbs": 182,
            "materials": [
                "Quarried Italian honed beige Roman travertine",
                "Matte breathable stone sealer for spill resistance",
                "Four CNC-fluted solid stone pedestal columns",
            ],
            "care": "Use coasters under acidic drinks. Wipe with warm water and pH-neutral stone cleanser only.",
            "finishes": [
                {"name": "Honed Cream Travertine", "hex": "#DED4C3"},
                {"name": "Warm Sand Travertine", "hex": "#C8B8A2"},
            ],
            "description": (
                "Quarried outside Rome, every Verona coffee table showcases unique natural veining "
                "and subtle mineral pores. The bullnose oval top floats effortlessly atop four "
                "fluted architectural columns, turning your living room centerpiece into living sculpture."
            ),
            "rating": 4.8,
            "review_count": 1,
            "created_at": "2026-10-18T14:00:00+00:00",
        },
        {
            "product_id": "ff-dining-nordic",
            "sku": "FF-DIN-001",
            "name": "Nordic White Oak Dining Table",
            "subtitle": "Six-to-eight seat dining table crafted from European white oak",
            "category": "Dining",
            "style": "Scandinavian",
            "primary_material": "White Oak",
            "price": 1890.0,
            "compare_at_price": 2150.0,
            "stock": 7,
            "featured": True,
            "bestseller": True,
            "badge": "Sustainable Oak",
            "image": "/static/images/dining_oak.jpg",
            "maker": "Krono Joinery, Aarhus",
            "lead_time": "In stock — ships in 4–6 days",
            "dimensions": {"width_in": 84, "depth_in": 39, "height_in": 30, "seat_height_in": 0},
            "weight_lbs": 132,
            "materials": [
                "100% FSC-certified solid European white oak planks",
                "Softly chamfered bullnose edge profile",
                "Zero-VOC matte hardwax oil finish",
            ],
            "care": "Wipe spills promptly with a damp cloth and dry immediately. Re-oil lightly every 18–24 months.",
            "finishes": [
                {"name": "Natural White Oak", "hex": "#D2B794"},
                {"name": "Smoked Oak", "hex": "#7D644B"},
                {"name": "Soaped Pale Oak", "hex": "#E3D6C3"},
            ],
            "description": (
                "Designed around unhurried dinners and honest carpentry, the Nordic dining table "
                "balances generous 84-inch seating space with a graceful splayed leg stance that "
                "keeps the silhouette visually light."
            ),
            "rating": 4.9,
            "review_count": 1,
            "created_at": "2026-10-20T08:15:00+00:00",
        },
        {
            "product_id": "ff-dining-atelier",
            "sku": "FF-DIN-002",
            "name": "Atelier Cane & Ash Dining Chair",
            "subtitle": "Blackened solid ash armchair with hand-woven natural rattan cane",
            "category": "Dining",
            "style": "Minimalist",
            "primary_material": "Cane & Ash",
            "price": 465.0,
            "compare_at_price": 0.0,
            "stock": 18,
            "featured": False,
            "bestseller": True,
            "badge": "New Arrival",
            "image": "/static/images/dining_rattan.jpg",
            "maker": "Sable & Reed, Kyoto",
            "lead_time": "In stock — ships in 2–3 days",
            "dimensions": {"width_in": 22, "depth_in": 21, "height_in": 31, "seat_height_in": 18},
            "weight_lbs": 14,
            "materials": [
                "Steam-bent solid ash frame in matte charcoal stain",
                "Breathable hand-woven octagonal natural cane webbing",
                "Ergonomic recessed armrest profile",
            ],
            "care": "Dust cane with a dry soft bristle brush. Avoid placing directly next to dry radiator heat.",
            "finishes": [
                {"name": "Ebonized Ash / Cane", "hex": "#2A2623"},
                {"name": "Natural Oak / Cane", "hex": "#C8AD8A"},
            ],
            "description": (
                "Graphic blackened ash framing meets airy natural cane webbing in a dining chair "
                "that feels as composed around a conference table as it does in a sunlit breakfast nook."
            ),
            "rating": 4.7,
            "review_count": 1,
            "created_at": "2026-10-24T11:20:00+00:00",
        },
        {
            "product_id": "ff-bed-calm",
            "sku": "FF-BED-001",
            "name": "Calm Belgian Linen Platform Bed",
            "subtitle": "Low-profile upholstered queen/king bed with soft chamfered headboard",
            "category": "Bedroom",
            "style": "Minimalist",
            "primary_material": "Belgian Linen",
            "price": 1750.0,
            "compare_at_price": 1980.0,
            "stock": 6,
            "featured": True,
            "bestseller": False,
            "badge": "Editor's Pick",
            "image": "/static/images/bed_linen.jpg",
            "maker": "Loom & Timber, Antwerp",
            "lead_time": "In stock — ships in 5–7 days",
            "dimensions": {"width_in": 68, "depth_in": 87, "height_in": 43, "seat_height_in": 13},
            "weight_lbs": 165,
            "materials": [
                "Stone-washed Belgian flax linen slipcover upholstery",
                "Solid birch bentwood euro-slat support system (no box spring needed)",
                "Corner-blocked kiln-dried hardwood platform frame",
            ],
            "care": "Spot clean with mild upholstery soap; removable perimeter panels can be professionally dry-cleaned.",
            "finishes": [
                {"name": "Oatmeal Flax", "hex": "#DCD3C5"},
                {"name": "Warm Alabaster", "hex": "#F0ECE4"},
                {"name": "Sage Olive", "hex": "#7D8576"},
            ],
            "description": (
                "Tailored with clean architectural proportions and softly cushioned edges, the Calm "
                "platform bed transforms bedrooms into serene sanctuaries. Deeply upholstered in "
                "tactile Belgian flax linen that breathes comfortably across every season."
            ),
            "rating": 4.9,
            "review_count": 0,
            "created_at": "2026-10-28T13:10:00+00:00",
        },
        {
            "product_id": "ff-nightstand-marlo",
            "sku": "FF-BED-002",
            "name": "Marlo Fluted Walnut Nightstand",
            "subtitle": "Architectural bedside table with fluted drawer front & brass accents",
            "category": "Bedroom",
            "style": "Mid-Century",
            "primary_material": "Solid Walnut",
            "price": 595.0,
            "compare_at_price": 0.0,
            "stock": 3,
            "featured": False,
            "bestseller": True,
            "badge": "Low Stock",
            "image": "/static/images/nightstand_walnut.jpg",
            "maker": "Verve Woodworks, Portland",
            "lead_time": "Low stock — ships in 2–4 days",
            "dimensions": {"width_in": 22, "depth_in": 16, "height_in": 23, "seat_height_in": 0},
            "weight_lbs": 34,
            "materials": [
                "Solid American walnut casework and carved fluted drawer front",
                "Soft-close concealed undermount steel drawer glides",
                "Unlacquered brushed brass pull and ferrule leg caps",
            ],
            "care": "Dust softly along fluted grooves. Use felt pads under ceramic lamps or stoneware vessels.",
            "finishes": [
                {"name": "Rich Walnut / Brass", "hex": "#6E4A34"},
                {"name": "Natural Oak / Brass", "hex": "#CBB08D"},
            ],
            "description": (
                "Tactile vertical fluting catches soft bedside lamplight while brushed brass ferrules "
                "ground its tapered legs. A generously sized soft-close drawer keeps books, glasses, "
                "and chargers quietly tucked out of sight."
            ),
            "rating": 4.8,
            "review_count": 0,
            "created_at": "2026-11-01T15:00:00+00:00",
        },
        {
            "product_id": "ff-desk-aalto",
            "sku": "FF-OFF-001",
            "name": "Aalto Solid Oak Writing Desk",
            "subtitle": "Streamlined studio desk with concealed drawer and beveled top",
            "category": "Home Office",
            "style": "Scandinavian",
            "primary_material": "White Oak",
            "price": 980.0,
            "compare_at_price": 1120.0,
            "stock": 9,
            "featured": True,
            "bestseller": False,
            "badge": "Studio Favorite",
            "image": "/static/images/desk_oak.jpg",
            "maker": "Krono Joinery, Aarhus",
            "lead_time": "In stock — ships in 3–5 days",
            "dimensions": {"width_in": 56, "depth_in": 26, "height_in": 30, "seat_height_in": 0},
            "weight_lbs": 72,
            "materials": [
                "Solid quarter-sawn European white oak tabletop and legs",
                "Integrated soft-close central stationery drawer with finger pull",
                "Rear underside cable pass-through groove",
            ],
            "care": "Clean with slightly damp lint-free cloth and dry thoroughly. Avoid harsh ammonia cleaners.",
            "finishes": [
                {"name": "Natural White Oak", "hex": "#D5BA96"},
                {"name": "Smoked Walnut", "hex": "#664836"},
            ],
            "description": (
                "Purpose-built for focused, clutter-free workdays. The Aalto desk offers a generous "
                "warm oak surface, recessed solid wood drawer pull, and whisper-quiet cable routing "
                "that keeps home studios calm and composed."
            ),
            "rating": 4.9,
            "review_count": 0,
            "created_at": "2026-11-04T09:45:00+00:00",
        },
        {
            "product_id": "ff-set-kyoto",
            "sku": "FF-SET-001",
            "name": "Kyoto Complete Living Room Set",
            "subtitle": "Curated 3-piece ensemble: Soraia Sofa, Kova Chair & Verona Table",
            "category": "Curated Sets",
            "style": "Organic Modern",
            "primary_material": "Bouclé",
            "price": 4790.0,
            "compare_at_price": 5410.0,
            "stock": 4,
            "featured": True,
            "bestseller": True,
            "badge": "Save $620",
            "image": "/static/images/hero_living_room.jpg",
            "maker": "FurnishFusion Curated Collection",
            "lead_time": "Ships together with complimentary white-glove delivery",
            "dimensions": {"width_in": 120, "depth_in": 96, "height_in": 31, "seat_height_in": 17},
            "weight_lbs": 376,
            "materials": [
                "1× Soraia Curved Bouclé Sofa (Warm Ivory)",
                "1× Kova Solid Walnut Lounge Chair",
                "1× Verona Honed Roman Travertine Coffee Table",
                "Complimentary fabric & stone care kit included",
            ],
            "care": "Individual care guides provided for wool bouclé upholstery, oiled walnut timber, and sealed travertine.",
            "finishes": [
                {"name": "Warm Alabaster Suite", "hex": "#EFE9DF"},
                {"name": "Earth & Cognac Suite", "hex": "#B78F72"},
            ],
            "description": (
                "Harmonized by our in-house interior architects for effortless balance, proportion, "
                "and tonal warmth. Includes our signature bouclé sofa, walnut lounge chair, and "
                "Roman travertine coffee table at a curated bundle savings of $620."
            ),
            "rating": 5.0,
            "review_count": 0,
            "created_at": "2026-11-08T12:00:00+00:00",
        },
    ]

    users = [
        {
            "user_id": "usr-admin-01",
            "name": "Elena Rostova",
            "email": "admin@furnishfusion.studio",
            "password_hash": generate_password_hash("Admin@2026"),
            "role": "admin",
            "created_at": "2026-09-01T08:00:00+00:00",
        },
        {
            "user_id": "usr-cust-01",
            "name": "Claire Bennett",
            "email": "claire.bennett@example.com",
            "password_hash": generate_password_hash("Furnish@2026"),
            "role": "customer",
            "created_at": "2026-10-05T10:15:00+00:00",
        },
    ]

    reviews = [
        {
            "product_id": "ff-sofa-soraia",
            "review_id": "rev-1001",
            "user_id": "usr-cust-01",
            "author": "Claire Bennett",
            "rating": 5,
            "title": "Even more sculptural in person",
            "comment": "The bouclé weave feels remarkably substantial and resists daily wear beautifully. Soft yet genuinely supportive for long evenings.",
            "verified": True,
            "created_at": "2026-11-12T16:20:00+00:00",
        },
        {
            "product_id": "ff-sofa-soraia",
            "review_id": "rev-1002",
            "author": "Marcus Lind",
            "user_id": "usr-guest-seed1",
            "rating": 5,
            "title": "Centerpiece of our loft",
            "comment": "Delivery team assembled it in ten minutes. The warm ivory reads serene without feeling stark under afternoon sun.",
            "verified": True,
            "created_at": "2026-11-19T14:05:00+00:00",
        },
        {
            "product_id": "ff-chair-kova",
            "review_id": "rev-1003",
            "user_id": "usr-guest-seed2",
            "author": "Priya Nair",
            "rating": 5,
            "title": "Heirloom-grade walnut joinery",
            "comment": "Every curve along the armrests is silky smooth. The cognac leather smells incredible and already looks timeless in my reading corner.",
            "verified": True,
            "created_at": "2026-11-22T09:40:00+00:00",
        },
        {
            "product_id": "ff-table-verona",
            "review_id": "rev-1004",
            "user_id": "usr-guest-seed3",
            "author": "Hannah Morales",
            "rating": 5,
            "title": "Real stone presence",
            "comment": "Heavy, honest Roman travertine with gorgeous subtle veining. The fluted legs elevate the entire living room.",
            "verified": True,
            "created_at": "2026-11-25T18:10:00+00:00",
        },
        {
            "product_id": "ff-dining-nordic",
            "review_id": "rev-1005",
            "user_id": "usr-guest-seed4",
            "author": "David Kim",
            "rating": 5,
            "title": "Warmth and craftsmanship",
            "comment": "Easily seats eight during family dinners. The matte hardwax finish hides small everyday scuffs gracefully.",
            "verified": True,
            "created_at": "2026-12-01T11:30:00+00:00",
        },
        {
            "product_id": "ff-dining-atelier",
            "review_id": "rev-1006",
            "user_id": "usr-cust-01",
            "author": "Claire Bennett",
            "rating": 5,
            "title": "Surprisingly light & comfortable",
            "comment": "We ordered six to pair with the Nordic Oak Table. The blackened ash and natural cane contrast looks straight out of a design journal.",
            "verified": True,
            "created_at": "2026-12-04T15:50:00+00:00",
        },
    ]

    orders = [
        {
            "order_id": "FF-2026-4801",
            "user_id": "usr-cust-01",
            "customer_name": "Claire Bennett",
            "customer_email": "claire.bennett@example.com",
            "status": "Delivered",
            "items": [
                {
                    "product_id": "ff-dining-nordic",
                    "name": "Nordic White Oak Dining Table",
                    "finish": "Natural White Oak",
                    "price": 1890.0,
                    "quantity": 1,
                    "image": "/static/images/dining_oak.jpg",
                },
                {
                    "product_id": "ff-dining-atelier",
                    "name": "Atelier Cane & Ash Dining Chair",
                    "finish": "Ebonized Ash / Cane",
                    "price": 465.0,
                    "quantity": 4,
                    "image": "/static/images/dining_rattan.jpg",
                },
            ],
            "subtotal": 3750.0,
            "discount": 562.5,
            "promo_code": "FURNISH15",
            "shipping": 0.0,
            "delivery_tier": "white_glove",
            "delivery_label": "White-Glove In-Room Setup",
            "delivery_eta": "5–7 business days",
            "tax": 255.0,
            "total": 3442.5,
            "shipping_address": {
                "full_name": "Claire Bennett",
                "phone": "+1 (415) 555-0194",
                "line1": "418 Pacific Heights Blvd",
                "city": "San Francisco",
                "state": "CA",
                "postal_code": "94115",
                "country": "United States",
            },
            "notes": "Service elevator available until 5 PM.",
            "status_history": [
                {"status": "Pending", "timestamp": "2026-11-10T10:00:00+00:00", "note": "Order received."},
                {"status": "Confirmed", "timestamp": "2026-11-10T12:30:00+00:00", "note": "Reserved at Aarhus dispatch."},
                {"status": "Crafted & Packed", "timestamp": "2026-11-12T09:15:00+00:00", "note": "Quality checked and crated."},
                {"status": "Out for Delivery", "timestamp": "2026-11-15T08:00:00+00:00", "note": "White-glove crew en route."},
                {"status": "Delivered", "timestamp": "2026-11-15T14:20:00+00:00", "note": "Installed in dining room."},
            ],
            "created_at": "2026-11-10T10:00:00+00:00",
            "updated_at": "2026-11-15T14:20:00+00:00",
        },
        {
            "order_id": "FF-2026-4812",
            "user_id": "usr-cust-01",
            "customer_name": "Claire Bennett",
            "customer_email": "claire.bennett@example.com",
            "status": "Out for Delivery",
            "items": [
                {
                    "product_id": "ff-chair-kova",
                    "name": "Kova Walnut Lounge Chair",
                    "finish": "Cognac Saddle",
                    "price": 1290.0,
                    "quantity": 1,
                    "image": "/static/images/chair_walnut.jpg",
                }
            ],
            "subtotal": 1290.0,
            "discount": 129.0,
            "promo_code": "WELCOME10",
            "shipping": 0.0,
            "delivery_tier": "standard",
            "delivery_label": "Standard Curbside Delivery",
            "delivery_eta": "7–10 business days",
            "tax": 92.88,
            "total": 1253.88,
            "shipping_address": {
                "full_name": "Claire Bennett",
                "phone": "+1 (415) 555-0194",
                "line1": "418 Pacific Heights Blvd",
                "city": "San Francisco",
                "state": "CA",
                "postal_code": "94115",
                "country": "United States",
            },
            "notes": "",
            "status_history": [
                {"status": "Pending", "timestamp": "2026-12-12T15:10:00+00:00", "note": "Order received."},
                {"status": "Confirmed", "timestamp": "2026-12-12T16:40:00+00:00", "note": "Verified inventory."},
                {"status": "Crafted & Packed", "timestamp": "2026-12-15T10:00:00+00:00", "note": "Dispatched from Portland workshop."},
                {"status": "Out for Delivery", "timestamp": "2026-12-20T09:15:00+00:00", "note": "Local carrier scheduled today."},
            ],
            "created_at": "2026-12-12T15:10:00+00:00",
            "updated_at": "2026-12-20T09:15:00+00:00",
        },
        {
            "order_id": "FF-2026-4819",
            "user_id": "usr-guest-seed3",
            "customer_name": "Julian Mercer",
            "customer_email": "julian.mercer@example.com",
            "status": "Confirmed",
            "items": [
                {
                    "product_id": "ff-table-verona",
                    "name": "Verona Travertine Coffee Table",
                    "finish": "Honed Cream Travertine",
                    "price": 1640.0,
                    "quantity": 1,
                    "image": "/static/images/table_travertine.jpg",
                }
            ],
            "subtotal": 1640.0,
            "discount": 0.0,
            "promo_code": None,
            "shipping": 149.0,
            "delivery_tier": "white_glove",
            "delivery_label": "White-Glove In-Room Setup",
            "delivery_eta": "5–7 business days",
            "tax": 131.2,
            "total": 1920.2,
            "shipping_address": {
                "full_name": "Julian Mercer",
                "phone": "+1 (212) 555-0148",
                "line1": "82 Crosby Street, Loft 4B",
                "city": "New York",
                "state": "NY",
                "postal_code": "10012",
                "country": "United States",
            },
            "notes": "Call 30 minutes prior to arrival.",
            "status_history": [
                {"status": "Pending", "timestamp": "2026-12-19T11:00:00+00:00", "note": "Order received."},
                {"status": "Confirmed", "timestamp": "2026-12-19T13:20:00+00:00", "note": "Crated for white-glove freight."},
            ],
            "created_at": "2026-12-19T11:00:00+00:00",
            "updated_at": "2026-12-19T13:20:00+00:00",
        },
    ]

    inquiries = [
        {
            "inquiry_id": "INQ-901",
            "name": "Maya Patel",
            "email": "maya.patel@example.com",
            "phone": "+1 (310) 555-0177",
            "room_type": "Living Room",
            "budget": "$5,000 – $10,000",
            "message": "Looking for custom fabric swatches of the Soraia sofa paired with the Verona travertine table for a sunlit coastal bungalow.",
            "status": "Reviewed",
            "curator_note": "Dispatched Warm Ivory & Oatmeal Stone swatch kit via priority post.",
            "created_at": "2026-12-16T09:30:00+00:00",
        },
        {
            "inquiry_id": "INQ-902",
            "name": "Daniel Cho",
            "email": "daniel.cho@example.com",
            "phone": "+1 (206) 555-0123",
            "room_type": "Home Office",
            "budget": "$2,000 – $5,000",
            "message": "Can the Aalto Solid Oak Writing Desk be commissioned in a custom 68-inch width for our architecture studio?",
            "status": "New",
            "curator_note": "",
            "created_at": "2026-12-20T17:15:00+00:00",
        },
    ]

    notifications = [
        {
            "notification_id": "sns-sim-1001",
            "event_type": "ORDER_PLACED",
            "subject": "FurnishFusion Order Confirmed — FF-2026-4819",
            "message": "Order FF-2026-4819 placed by Julian Mercer ($1,920.20, 1 item). Delivery: White-Glove In-Room Setup.",
            "channel": "SIMULATED_SNS",
            "topic_arn": SNS_TOPIC_ARN or "arn:aws:sns:local-demo:000000000000:FurnishFusion-Events",
            "aws_message_id": "sim-msg-4819a2f0",
            "status": "SIMULATED",
            "timestamp": "2026-12-19T11:00:05+00:00",
        },
        {
            "notification_id": "sns-sim-1002",
            "event_type": "LOW_STOCK_ALERT",
            "subject": "Low Inventory Alert — Verona Travertine Coffee Table",
            "message": "SKU FF-LIV-003 (Verona Travertine Coffee Table) now has 2 units remaining (threshold: 3).",
            "channel": "SIMULATED_SNS",
            "topic_arn": SNS_TOPIC_ARN or "arn:aws:sns:local-demo:000000000000:FurnishFusion-Events",
            "aws_message_id": "sim-msg-lowstock-03",
            "status": "SIMULATED",
            "timestamp": "2026-12-19T11:00:06+00:00",
        },
        {
            "notification_id": "sns-sim-1003",
            "event_type": "ORDER_STATUS_UPDATED",
            "subject": "Order FF-2026-4812 is Out for Delivery",
            "message": "Order FF-2026-4812 for Claire Bennett moved to 'Out for Delivery'. Local carrier scheduled today.",
            "channel": "SIMULATED_SNS",
            "topic_arn": SNS_TOPIC_ARN or "arn:aws:sns:local-demo:000000000000:FurnishFusion-Events",
            "aws_message_id": "sim-msg-4812ofd",
            "status": "SIMULATED",
            "timestamp": "2026-12-20T09:15:02+00:00",
        },
        {
            "notification_id": "sns-sim-1004",
            "event_type": "CUSTOM_INQUIRY_RECEIVED",
            "subject": "Bespoke Design Inquiry INQ-902 — Daniel Cho",
            "message": "New Home Office inquiry ($2,000 – $5,000) received from daniel.cho@example.com.",
            "channel": "SIMULATED_SNS",
            "topic_arn": SNS_TOPIC_ARN or "arn:aws:sns:local-demo:000000000000:FurnishFusion-Events",
            "aws_message_id": "sim-msg-inq902",
            "status": "SIMULATED",
            "timestamp": "2026-12-20T17:15:03+00:00",
        },
    ]

    return {
        "meta": {"seeded_at": now, "version": "1.0.0"},
        "products": products,
        "users": users,
        "carts": {},
        "wishlists": {"usr-cust-01": ["ff-sofa-soraia", "ff-table-verona"]},
        "orders": orders,
        "reviews": reviews,
        "inquiries": inquiries,
        "newsletter": ["claire.bennett@example.com"],
        "notifications": notifications,
    }


# ---------------------------------------------------------------------------
# Storage Layer: Local Demo Mode (JSON in instance/)
# ---------------------------------------------------------------------------


class LocalDemoRepository:
    """Thread-safe persistent JSON repository stored under instance/demo_data.json."""

    mode = "local"

    def __init__(self, path: str = DEMO_DATA_PATH) -> None:
        self.path = path
        self._lock = threading.RLock()
        self._memory: dict[str, Any] | None = None
        self._ensure_initialized()

    def _ensure_initialized(self) -> None:
        with self._lock:
            if not os.path.exists(self.path):
                self._write(build_seed_data())
                logger.info("Initialized local demo store at %s", self.path)
            else:
                try:
                    data = self._read()
                    if not data.get("products"):
                        self._write(build_seed_data())
                except (json.JSONDecodeError, OSError):
                    logger.warning("Re-initializing unreadable demo data file %s", self.path)
                    self._write(build_seed_data())

    def _read(self) -> dict[str, Any]:
        if self._memory is not None and not os.path.exists(self.path):
            return self._memory
        try:
            with open(self.path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
                self._memory = data
                return data
        except (json.JSONDecodeError, OSError):
            if self._memory is None:
                self._memory = build_seed_data()
            return self._memory

    def _write(self, data: dict[str, Any]) -> None:
        self._memory = data
        try:
            parent = os.path.dirname(self.path)
            if parent:
                os.makedirs(parent, exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(dir=parent or None, suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump(data, fh, indent=2, ensure_ascii=False)
                os.replace(tmp_path, self.path)
            finally:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
        except OSError as exc:
            logger.warning("Falling back to in-memory demo store (cannot write %s): %s", self.path, exc)

    # Products
    def list_products(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._read().get("products", []))

    def get_product(self, product_id: str) -> dict[str, Any] | None:
        with self._lock:
            for item in self._read().get("products", []):
                if item["product_id"] == product_id:
                    return dict(item)
            return None

    def put_product(self, product: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = self._read()
            products = data.setdefault("products", [])
            for idx, existing in enumerate(products):
                if existing["product_id"] == product["product_id"]:
                    products[idx] = product
                    self._write(data)
                    return product
            products.insert(0, product)
            self._write(data)
            return product

    def delete_product(self, product_id: str) -> bool:
        with self._lock:
            data = self._read()
            products = data.get("products", [])
            new_products = [p for p in products if p["product_id"] != product_id]
            if len(new_products) == len(products):
                return False
            data["products"] = new_products
            self._write(data)
            return True

    # Users
    def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        with self._lock:
            for u in self._read().get("users", []):
                if u["user_id"] == user_id:
                    return dict(u)
            return None

    def get_user_by_email(self, email: str) -> dict[str, Any] | None:
        target = (email or "").strip().lower()
        with self._lock:
            for u in self._read().get("users", []):
                if u.get("email", "").lower() == target:
                    return dict(u)
            return None

    def put_user(self, user: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = self._read()
            users = data.setdefault("users", [])
            for idx, existing in enumerate(users):
                if existing["user_id"] == user["user_id"]:
                    users[idx] = user
                    self._write(data)
                    return user
            users.append(user)
            self._write(data)
            return user

    # Carts
    def get_cart_items(self, owner_id: str) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._read().get("carts", {}).get(owner_id, []))

    def upsert_cart_item(self, owner_id: str, item: dict[str, Any]) -> None:
        with self._lock:
            data = self._read()
            carts = data.setdefault("carts", {})
            items = carts.setdefault(owner_id, [])
            for idx, existing in enumerate(items):
                if existing["item_key"] == item["item_key"]:
                    items[idx] = item
                    self._write(data)
                    return
            items.append(item)
            self._write(data)

    def remove_cart_item(self, owner_id: str, item_key: str) -> bool:
        with self._lock:
            data = self._read()
            carts = data.get("carts", {})
            items = carts.get(owner_id, [])
            filtered = [i for i in items if i["item_key"] != item_key]
            if len(filtered) == len(items):
                return False
            carts[owner_id] = filtered
            self._write(data)
            return True

    def clear_cart(self, owner_id: str) -> None:
        with self._lock:
            data = self._read()
            if owner_id in data.get("carts", {}):
                data["carts"][owner_id] = []
                self._write(data)

    # Wishlists
    def get_wishlist(self, owner_id: str) -> list[str]:
        with self._lock:
            return list(self._read().get("wishlists", {}).get(owner_id, []))

    def set_wishlist_item(self, owner_id: str, product_id: str, present: bool) -> list[str]:
        with self._lock:
            data = self._read()
            wishlists = data.setdefault("wishlists", {})
            items = set(wishlists.get(owner_id, []))
            if present:
                items.add(product_id)
            else:
                items.discard(product_id)
            wishlists[owner_id] = sorted(items)
            self._write(data)
            return wishlists[owner_id]

    # Orders
    def list_orders(self, user_id: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            orders = list(self._read().get("orders", []))
            if user_id:
                orders = [o for o in orders if o.get("user_id") == user_id]
            return sorted(orders, key=lambda o: o.get("created_at", ""), reverse=True)

    def get_order(self, order_id: str) -> dict[str, Any] | None:
        with self._lock:
            for o in self._read().get("orders", []):
                if o["order_id"] == order_id:
                    return dict(o)
            return None

    def put_order(self, order: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = self._read()
            orders = data.setdefault("orders", [])
            for idx, existing in enumerate(orders):
                if existing["order_id"] == order["order_id"]:
                    orders[idx] = order
                    self._write(data)
                    return order
            orders.insert(0, order)
            self._write(data)
            return order

    # Reviews
    def list_reviews(self, product_id: str) -> list[dict[str, Any]]:
        with self._lock:
            items = [
                r for r in self._read().get("reviews", []) if r["product_id"] == product_id
            ]
            return sorted(items, key=lambda r: r.get("created_at", ""), reverse=True)

    def put_review(self, review: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = self._read()
            data.setdefault("reviews", []).insert(0, review)
            self._write(data)
            return review

    # Inquiries & Newsletter
    def list_inquiries(self) -> list[dict[str, Any]]:
        with self._lock:
            items = list(self._read().get("inquiries", []))
            return sorted(items, key=lambda i: i.get("created_at", ""), reverse=True)

    def get_inquiry(self, inquiry_id: str) -> dict[str, Any] | None:
        with self._lock:
            for inq in self._read().get("inquiries", []):
                if inq["inquiry_id"] == inquiry_id:
                    return dict(inq)
            return None

    def put_inquiry(self, inquiry: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = self._read()
            inquiries = data.setdefault("inquiries", [])
            for idx, existing in enumerate(inquiries):
                if existing["inquiry_id"] == inquiry["inquiry_id"]:
                    inquiries[idx] = inquiry
                    self._write(data)
                    return inquiry
            inquiries.insert(0, inquiry)
            self._write(data)
            return inquiry

    def add_newsletter_subscriber(self, email: str) -> bool:
        clean = email.strip().lower()
        with self._lock:
            data = self._read()
            subs = data.setdefault("newsletter", [])
            if clean in subs:
                return False
            subs.append(clean)
            self._write(data)
            return True

    # Notifications Log
    def list_notifications(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            items = list(self._read().get("notifications", []))
            items.sort(key=lambda n: n.get("timestamp", ""), reverse=True)
            return items[:limit]

    def put_notification(self, notif: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = self._read()
            data.setdefault("notifications", []).insert(0, notif)
            self._write(data)
            return notif


# ---------------------------------------------------------------------------
# Storage Layer: AWS DynamoDB Mode (Boto3 + IAM Instance Profile)
# ---------------------------------------------------------------------------


class DynamoDBRepository:
    """
    Production AWS DynamoDB repository using Boto3's default credential chain.
    Authenticate via IAM Role / EC2 Instance Profile — never hardcoded keys.
    """

    mode = "aws"

    def __init__(self, region_name: str, table_names: dict[str, str]) -> None:
        self.region_name = region_name
        self.table_names = table_names
        # Uses default Boto3 credential provider chain (EC2 IAM instance profile)
        self.dynamodb = boto3.resource("dynamodb", region_name=region_name)
        self.tables = {k: self.dynamodb.Table(v) for k, v in table_names.items()}

    def verify_connectivity(self) -> None:
        """Verify IAM access and table availability without scanning all data."""
        self.tables["products"].load()

    def _scan_all(self, table_key: str, **kwargs: Any) -> list[dict[str, Any]]:
        table = self.tables[table_key]
        items: list[dict[str, Any]] = []
        response = table.scan(**kwargs)
        items.extend(response.get("Items", []))
        while "LastEvaluatedKey" in response:
            kwargs["ExclusiveStartKey"] = response["LastEvaluatedKey"]
            response = table.scan(**kwargs)
            items.extend(response.get("Items", []))
        return [from_dynamodb_value(item) for item in items]

    # Products
    def list_products(self) -> list[dict[str, Any]]:
        items = self._scan_all("products")
        return sorted(items, key=lambda p: p.get("created_at", ""), reverse=True)

    def get_product(self, product_id: str) -> dict[str, Any] | None:
        resp = self.tables["products"].get_item(Key={"product_id": product_id})
        item = resp.get("Item")
        return from_dynamodb_value(item) if item else None

    def put_product(self, product: dict[str, Any]) -> dict[str, Any]:
        self.tables["products"].put_item(Item=to_dynamodb_value(product))
        return product

    def delete_product(self, product_id: str) -> bool:
        existing = self.get_product(product_id)
        if not existing:
            return False
        self.tables["products"].delete_item(Key={"product_id": product_id})
        return True

    # Users
    def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        resp = self.tables["users"].get_item(Key={"user_id": user_id})
        item = resp.get("Item")
        return from_dynamodb_value(item) if item else None

    def get_user_by_email(self, email: str) -> dict[str, Any] | None:
        target = (email or "").strip().lower()
        items = self._scan_all(
            "users",
            FilterExpression="email = :email",
            ExpressionAttributeValues={":email": target},
        )
        return items[0] if items else None

    def put_user(self, user: dict[str, Any]) -> dict[str, Any]:
        self.tables["users"].put_item(Item=to_dynamodb_value(user))
        return user

    # Carts
    def get_cart_items(self, owner_id: str) -> list[dict[str, Any]]:
        resp = self.tables["carts"].query(
            KeyConditionExpression=Key("user_id").eq(owner_id)
        )
        return [from_dynamodb_value(i) for i in resp.get("Items", [])]

    def upsert_cart_item(self, owner_id: str, item: dict[str, Any]) -> None:
        record = dict(item)
        record["user_id"] = owner_id
        self.tables["carts"].put_item(Item=to_dynamodb_value(record))

    def remove_cart_item(self, owner_id: str, item_key: str) -> bool:
        resp = self.tables["carts"].delete_item(
            Key={"user_id": owner_id, "item_key": item_key},
            ReturnValues="ALL_OLD",
        )
        return bool(resp.get("Attributes"))

    def clear_cart(self, owner_id: str) -> None:
        items = self.get_cart_items(owner_id)
        if not items:
            return
        with self.tables["carts"].batch_writer() as batch:
            for item in items:
                batch.delete_item(
                    Key={"user_id": owner_id, "item_key": item["item_key"]}
                )

    # Wishlists
    def get_wishlist(self, owner_id: str) -> list[str]:
        resp = self.tables["wishlists"].query(
            KeyConditionExpression=Key("user_id").eq(owner_id)
        )
        return [i["product_id"] for i in resp.get("Items", [])]

    def set_wishlist_item(self, owner_id: str, product_id: str, present: bool) -> list[str]:
        if present:
            self.tables["wishlists"].put_item(
                Item={"user_id": owner_id, "product_id": product_id, "created_at": utc_now_iso()}
            )
        else:
            self.tables["wishlists"].delete_item(
                Key={"user_id": owner_id, "product_id": product_id}
            )
        return self.get_wishlist(owner_id)

    # Orders
    def list_orders(self, user_id: str | None = None) -> list[dict[str, Any]]:
        if user_id:
            items = self._scan_all(
                "orders",
                FilterExpression="user_id = :uid",
                ExpressionAttributeValues={":uid": user_id},
            )
        else:
            items = self._scan_all("orders")
        return sorted(items, key=lambda o: o.get("created_at", ""), reverse=True)

    def get_order(self, order_id: str) -> dict[str, Any] | None:
        resp = self.tables["orders"].get_item(Key={"order_id": order_id})
        item = resp.get("Item")
        return from_dynamodb_value(item) if item else None

    def put_order(self, order: dict[str, Any]) -> dict[str, Any]:
        self.tables["orders"].put_item(Item=to_dynamodb_value(order))
        return order

    # Reviews
    def list_reviews(self, product_id: str) -> list[dict[str, Any]]:
        resp = self.tables["reviews"].query(
            KeyConditionExpression=Key("product_id").eq(product_id)
        )
        items = [from_dynamodb_value(i) for i in resp.get("Items", [])]
        return sorted(items, key=lambda r: r.get("created_at", ""), reverse=True)

    def put_review(self, review: dict[str, Any]) -> dict[str, Any]:
        self.tables["reviews"].put_item(Item=to_dynamodb_value(review))
        return review

    # Inquiries & Newsletter
    def list_inquiries(self) -> list[dict[str, Any]]:
        items = self._scan_all("inquiries")
        return sorted(items, key=lambda i: i.get("created_at", ""), reverse=True)

    def get_inquiry(self, inquiry_id: str) -> dict[str, Any] | None:
        resp = self.tables["inquiries"].get_item(Key={"inquiry_id": inquiry_id})
        item = resp.get("Item")
        return from_dynamodb_value(item) if item else None

    def put_inquiry(self, inquiry: dict[str, Any]) -> dict[str, Any]:
        self.tables["inquiries"].put_item(Item=to_dynamodb_value(inquiry))
        return inquiry

    def add_newsletter_subscriber(self, email: str) -> bool:
        clean = email.strip().lower()
        existing = self.get_inquiry(f"NEWS-{clean}")
        if existing:
            return False
        self.put_inquiry(
            {
                "inquiry_id": f"NEWS-{clean}",
                "name": "Newsletter Subscriber",
                "email": clean,
                "room_type": "Newsletter",
                "budget": "",
                "message": "Subscribed to FurnishFusion journal updates.",
                "status": "Subscribed",
                "curator_note": "",
                "created_at": utc_now_iso(),
            }
        )
        return True

    # Notifications Log
    def list_notifications(self, limit: int = 50) -> list[dict[str, Any]]:
        items = self._scan_all("notifications")
        items.sort(key=lambda n: n.get("timestamp", ""), reverse=True)
        return items[:limit]

    def put_notification(self, notif: dict[str, Any]) -> dict[str, Any]:
        self.tables["notifications"].put_item(Item=to_dynamodb_value(notif))
        return notif


# ---------------------------------------------------------------------------
# Notification Service: Local Simulator vs Amazon SNS
# ---------------------------------------------------------------------------


class SNSNotificationService:
    """
    Publishes marketplace events to Amazon SNS when configured in AWS mode,
    or simulates and persists SNS events locally in Local Demo Mode.
    """

    def __init__(self, repo: Any, use_aws: bool, region_name: str, topic_arn: str) -> None:
        self.repo = repo
        self.use_aws = use_aws and bool(topic_arn)
        self.region_name = region_name
        self.topic_arn = topic_arn
        self._client = (
            boto3.client("sns", region_name=region_name) if self.use_aws else None
        )

    def publish(self, event_type: str, subject: str, message: str, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        safe_subject = (subject or f"FurnishFusion {event_type}")[:100]
        record: dict[str, Any] = {
            "notification_id": f"notif-{uuid.uuid4().hex[:10]}",
            "event_type": event_type,
            "subject": safe_subject,
            "message": message,
            "metadata": metadata or {},
            "topic_arn": self.topic_arn or "arn:aws:sns:local-demo:000000000000:FurnishFusion-Events",
            "timestamp": utc_now_iso(),
        }

        if self.use_aws and self._client is not None:
            try:
                response = self._client.publish(
                    TopicArn=self.topic_arn,
                    Subject=safe_subject,
                    Message=message,
                    MessageAttributes={
                        "event_type": {
                            "DataType": "String",
                            "StringValue": event_type,
                        }
                    },
                )
                record["channel"] = "AMAZON_SNS"
                record["status"] = "PUBLISHED"
                record["aws_message_id"] = response.get("MessageId", "")
                logger.info("Published SNS event %s (%s)", event_type, record["aws_message_id"])
            except (ClientError, BotoCoreError, NoCredentialsError) as exc:
                record["channel"] = "AMAZON_SNS"
                record["status"] = "FAILED"
                record["error"] = str(exc)
                logger.error("SNS publish failed for %s: %s", event_type, exc)
        else:
            record["channel"] = "SIMULATED_SNS"
            record["status"] = "SIMULATED"
            record["aws_message_id"] = f"sim-{uuid.uuid4().hex[:12]}"
            logger.info("[LOCAL SNS SIM] %s | %s — %s", event_type, safe_subject, message)

        try:
            self.repo.put_notification(record)
        except (ClientError, BotoCoreError, OSError) as exc:
            logger.warning("Failed to persist notification audit record: %s", exc)
        return record


# ---------------------------------------------------------------------------
# Backend Mode Bootstrap (Auto-detect AWS vs Local Demo Mode)
# ---------------------------------------------------------------------------


def initialize_backends() -> tuple[Any, SNSNotificationService, str]:
    mode_reason = ""
    if FF_MODE_REQUESTED == "local":
        repo = LocalDemoRepository()
        mode_reason = "Explicitly configured for Local Demo Mode (FF_MODE=local)."
        notifier = SNSNotificationService(repo, False, AWS_REGION, SNS_TOPIC_ARN)
        return repo, notifier, mode_reason

    if FF_MODE_REQUESTED == "aws":
        aws_repo = DynamoDBRepository(AWS_REGION, TABLE_NAMES)
        try:
            aws_repo.verify_connectivity()
            mode_reason = f"Connected to Amazon DynamoDB in {AWS_REGION} via IAM default chain."
        except (ClientError, BotoCoreError, NoCredentialsError) as exc:
            mode_reason = f"AWS mode configured but connectivity check failed: {exc}"
            logger.error(mode_reason)
        notifier = SNSNotificationService(aws_repo, bool(SNS_TOPIC_ARN), AWS_REGION, SNS_TOPIC_ARN)
        return aws_repo, notifier, mode_reason

    # Auto mode: attempt AWS DynamoDB only when IAM credentials exist
    try:
        botocore_session = boto3.Session()
        creds = botocore_session.get_credentials()
        if creds is None:
            raise NoCredentialsError()
        aws_repo = DynamoDBRepository(AWS_REGION, TABLE_NAMES)
        aws_repo.verify_connectivity()
        mode_reason = f"Auto-detected AWS IAM credentials; connected to DynamoDB ({AWS_REGION})."
        notifier = SNSNotificationService(aws_repo, bool(SNS_TOPIC_ARN), AWS_REGION, SNS_TOPIC_ARN)
        return aws_repo, notifier, mode_reason
    except (NoCredentialsError, ClientError, BotoCoreError) as exc:
        repo = LocalDemoRepository()
        mode_reason = (
            f"Local Demo Mode active (persistent JSON at {DEMO_DATA_PATH}). "
            f"AWS resources not detected ({type(exc).__name__})."
        )
        logger.info(mode_reason)
        notifier = SNSNotificationService(repo, False, AWS_REGION, SNS_TOPIC_ARN)
        return repo, notifier, mode_reason


repo, notifier, MODE_REASON = initialize_backends()


# ---------------------------------------------------------------------------
# Authentication Helpers & Decorators
# ---------------------------------------------------------------------------


def current_user() -> dict[str, Any] | None:
    uid = session.get("user_id")
    if not uid:
        return None
    return repo.get_user_by_id(uid)


def login_required(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if not user:
            return jsonify({"error": "Please sign in to continue."}), 401
        return fn(*args, **kwargs)

    return wrapper


def admin_required(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401
        if user.get("role") != "admin":
            return jsonify({"error": "Curator / admin privileges required."}), 403
        return fn(*args, **kwargs)

    return wrapper


def get_hydrated_cart(owner_id: str) -> dict[str, Any]:
    raw_items = repo.get_cart_items(owner_id)
    hydrated: list[dict[str, Any]] = []
    for entry in raw_items:
        product = repo.get_product(entry["product_id"])
        if not product:
            continue
        qty = max(1, int(entry.get("quantity", 1)))
        available = max(0, int(product.get("stock", 0)))
        line_total = round(float(product["price"]) * qty, 2)
        hydrated.append(
            {
                "item_key": entry["item_key"],
                "product_id": product["product_id"],
                "name": product["name"],
                "category": product["category"],
                "image": product["image"],
                "finish": entry.get("finish", "Default"),
                "price": float(product["price"]),
                "quantity": qty,
                "stock": available,
                "line_total": line_total,
            }
        )
    count = sum(i["quantity"] for i in hydrated)
    subtotal = round(sum(i["line_total"] for i in hydrated), 2)
    return {"items": hydrated, "item_count": count, "subtotal": subtotal}


def recalculate_product_rating(product_id: str) -> None:
    reviews = repo.list_reviews(product_id)
    product = repo.get_product(product_id)
    if not product:
        return
    if reviews:
        avg = round(sum(float(r.get("rating", 0)) for r in reviews) / len(reviews), 1)
        product["rating"] = avg
        product["review_count"] = len(reviews)
    else:
        product["rating"] = 5.0
        product["review_count"] = 0
    repo.put_product(product)


@app.context_processor
def inject_global_context() -> dict[str, Any]:
    user = current_user()
    owner_id = get_actor_cart_id()
    try:
        cart_count = sum(int(i.get("quantity", 1)) for i in repo.get_cart_items(owner_id))
        wish_count = len(repo.get_wishlist(owner_id))
    except Exception:
        cart_count = 0
        wish_count = 0
    return {
        "current_user": sanitize_user(user),
        "cart_count": cart_count,
        "wishlist_count": wish_count,
        "app_mode": repo.mode,
        "aws_region": AWS_REGION,
        "categories": CATEGORIES,
    }


@app.errorhandler(ClientError)
def handle_aws_client_error(exc: ClientError):
    logger.error("AWS ClientError: %s", exc)
    code = exc.response.get("Error", {}).get("Code", "AWSClientError")
    return jsonify({"error": f"AWS service error ({code}). Check IAM permissions and table configuration."}), 503


@app.errorhandler(NoCredentialsError)
def handle_no_credentials(_exc: NoCredentialsError):
    return jsonify({"error": "AWS credentials not found. Attach an IAM Instance Profile on EC2 or switch to Local Demo Mode."}), 503


@app.errorhandler(404)
def handle_not_found(exc):
    if request.path.startswith("/api/"):
        return jsonify({"error": "Resource not found."}), 404
    return render_template("about.html", not_found=True), 404


# ---------------------------------------------------------------------------
# Frontend Page Routes
# ---------------------------------------------------------------------------


@app.route("/favicon.ico")
def favicon():
    return "", 204


@app.route("/")
def index():
    products = repo.list_products()
    featured = [p for p in products if p.get("featured")][:6]
    bestsellers = [p for p in products if p.get("bestseller")][:4]
    return render_template(
        "index.html",
        featured=featured,
        bestsellers=bestsellers,
        total_products=len(products),
    )


@app.route("/catalog")
def catalog():
    return render_template(
        "catalog.html",
        styles=STYLES,
        materials=MATERIALS,
        initial_category=request.args.get("category", ""),
        initial_query=request.args.get("q", ""),
    )


@app.route("/product/<product_id>")
def product_detail(product_id: str):
    product = repo.get_product(product_id)
    if not product:
        return redirect(url_for("catalog"))
    reviews = repo.list_reviews(product_id)
    all_products = repo.list_products()
    related = [
        p
        for p in all_products
        if p["product_id"] != product_id
        and (p["category"] == product["category"] or p["style"] == product["style"])
    ][:3]
    if len(related) < 3:
        extras = [
            p
            for p in all_products
            if p["product_id"] != product_id and p not in related
        ]
        related.extend(extras[: 3 - len(related)])
    owner_id = get_actor_cart_id()
    in_wishlist = product_id in repo.get_wishlist(owner_id)
    return render_template(
        "product.html",
        product=product,
        reviews=reviews,
        related=related,
        in_wishlist=in_wishlist,
    )


@app.route("/cart")
def cart_page():
    return render_template(
        "cart.html",
        delivery_tiers=list(DELIVERY_TIERS.values()),
        promo_codes=list(PROMO_CODES.values()),
    )


@app.route("/orders")
def orders_page():
    return render_template("orders.html", order_statuses=ORDER_STATUSES)


@app.route("/about")
def about_page():
    return render_template("about.html", not_found=False)


@app.route("/auth")
def auth_page():
    if current_user():
        return redirect(url_for("index"))
    return render_template("auth.html")


@app.route("/admin")
def admin_page():
    return render_template(
        "admin.html",
        order_statuses=ORDER_STATUSES,
        styles=STYLES,
        materials=MATERIALS,
        table_names=TABLE_NAMES,
        sns_topic_arn=SNS_TOPIC_ARN or "Not configured (Local simulation active)",
        mode_reason=MODE_REASON,
    )


# ---------------------------------------------------------------------------
# REST API Endpoints — System & Meta
# ---------------------------------------------------------------------------


@app.route("/api/health", methods=["GET"])
def api_health():
    return jsonify(
        {
            "status": "ok",
            "app": "FurnishFusion",
            "mode": repo.mode,
            "mode_requested": FF_MODE_REQUESTED,
            "mode_reason": MODE_REASON,
            "aws_region": AWS_REGION,
            "sns_configured": bool(SNS_TOPIC_ARN),
            "sns_channel": "AMAZON_SNS" if notifier.use_aws else "SIMULATED_SNS",
            "tables": TABLE_NAMES,
            "timestamp": utc_now_iso(),
        }
    )


@app.route("/api/meta", methods=["GET"])
def api_meta():
    return jsonify(
        {
            "categories": CATEGORIES,
            "styles": STYLES,
            "materials": MATERIALS,
            "delivery_tiers": list(DELIVERY_TIERS.values()),
            "promo_codes": list(PROMO_CODES.values()),
            "order_statuses": ORDER_STATUSES,
            "tax_rate": TAX_RATE,
        }
    )


# ---------------------------------------------------------------------------
# REST API Endpoints — Authentication
# ---------------------------------------------------------------------------


@app.route("/api/auth/me", methods=["GET"])
def api_auth_me():
    return jsonify({"user": sanitize_user(current_user())})


@app.route("/api/auth/register", methods=["POST"])
def api_auth_register():
    payload = request.get_json(silent=True) or {}
    name = (payload.get("name") or "").strip()
    email = (payload.get("email") or "").strip().lower()
    password = payload.get("password") or ""

    if len(name) < 2:
        return jsonify({"error": "Please enter your full name."}), 400
    if not is_valid_email(email):
        return jsonify({"error": "Please enter a valid email address."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters long."}), 400
    if repo.get_user_by_email(email):
        return jsonify({"error": "An account with this email already exists."}), 409

    guest_id = session.get("guest_id")
    user = {
        "user_id": f"usr-{uuid.uuid4().hex[:10]}",
        "name": name,
        "email": email,
        "password_hash": generate_password_hash(password),
        "role": "customer",
        "created_at": utc_now_iso(),
    }
    repo.put_user(user)
    session.permanent = bool(payload.get("remember_me", True))
    session["user_id"] = user["user_id"]

    # Merge guest cart & wishlist into the new account
    if guest_id:
        for item in repo.get_cart_items(guest_id):
            repo.upsert_cart_item(user["user_id"], item)
        repo.clear_cart(guest_id)
        for pid in repo.get_wishlist(guest_id):
            repo.set_wishlist_item(user["user_id"], pid, True)

    return jsonify({"user": sanitize_user(user), "message": "Account created successfully."}), 201


@app.route("/api/auth/login", methods=["POST"])
def api_auth_login():
    payload = request.get_json(silent=True) or {}
    email = (payload.get("email") or "").strip().lower()
    password = payload.get("password") or ""

    if not email or not password:
        return jsonify({"error": "Email and password are required."}), 400

    user = repo.get_user_by_email(email)
    if not user or not check_password_hash(user.get("password_hash", ""), password):
        return jsonify({"error": "Invalid email or password."}), 401

    guest_id = session.get("guest_id")
    session.permanent = bool(payload.get("remember_me", False))
    session["user_id"] = user["user_id"]

    if guest_id and guest_id != user["user_id"]:
        for item in repo.get_cart_items(guest_id):
            repo.upsert_cart_item(user["user_id"], item)
        repo.clear_cart(guest_id)
        for pid in repo.get_wishlist(guest_id):
            repo.set_wishlist_item(user["user_id"], pid, True)

    return jsonify({"user": sanitize_user(user), "message": f"Welcome back, {user['name']}."})


@app.route("/api/auth/forgot", methods=["POST"])
def api_auth_forgot():
    payload = request.get_json(silent=True) or {}
    email = (payload.get("email") or "").strip().lower()
    if not is_valid_email(email):
        return jsonify({"error": "Please enter a valid email address."}), 400
    if repo.get_user_by_email(email):
        notifier.publish(
            event_type="PASSWORD_RESET_REQUESTED",
            subject="Password Reset Request — FurnishFusion",
            message=f"Password reset link requested for {email}. (Simulated in demo mode; no email sent.)",
            metadata={"email": email},
        )
    return jsonify({
        "message": "If an account exists for that email, a password reset link has been dispatched (simulated in demo mode)."
    })


@app.route("/api/auth/logout", methods=["POST"])
def api_auth_logout():
    session.pop("user_id", None)
    return jsonify({"message": "Signed out successfully."})


# ---------------------------------------------------------------------------
# REST API Endpoints — Products & Reviews (CRUD)
# ---------------------------------------------------------------------------


@app.route("/api/products", methods=["GET"])
def api_list_products():
    products = repo.list_products()
    q = (request.args.get("q") or "").strip().lower()
    category = (request.args.get("category") or "").strip()
    style = (request.args.get("style") or "").strip()
    material = (request.args.get("material") or "").strip()
    in_stock = request.args.get("in_stock", "").lower() == "true"
    featured = request.args.get("featured", "").lower() == "true"
    sort = (request.args.get("sort") or "featured").strip().lower()

    min_price = request.args.get("min_price", type=float)
    max_price = request.args.get("max_price", type=float)

    filtered = []
    for p in products:
        if q:
            haystack = " ".join(
                [
                    p.get("name", ""),
                    p.get("subtitle", ""),
                    p.get("category", ""),
                    p.get("style", ""),
                    p.get("primary_material", ""),
                    p.get("description", ""),
                    p.get("maker", ""),
                ]
            ).lower()
            if q not in haystack:
                continue
        if category and category != "All" and p.get("category") != category:
            continue
        if style and style != "All" and p.get("style") != style:
            continue
        if material and material != "All" and p.get("primary_material") != material:
            continue
        if in_stock and int(p.get("stock", 0)) <= 0:
            continue
        if featured and not p.get("featured"):
            continue
        if min_price is not None and float(p.get("price", 0)) < min_price:
            continue
        if max_price is not None and float(p.get("price", 0)) > max_price:
            continue
        filtered.append(p)

    if sort == "price_asc":
        filtered.sort(key=lambda x: float(x.get("price", 0)))
    elif sort == "price_desc":
        filtered.sort(key=lambda x: float(x.get("price", 0)), reverse=True)
    elif sort == "rating":
        filtered.sort(key=lambda x: float(x.get("rating", 0)), reverse=True)
    elif sort == "newest":
        filtered.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    else:
        filtered.sort(
            key=lambda x: (bool(x.get("featured")), bool(x.get("bestseller")), float(x.get("rating", 0))),
            reverse=True,
        )

    owner_id = get_actor_cart_id()
    wishlist_ids = set(repo.get_wishlist(owner_id))
    return jsonify(
        {
            "products": filtered,
            "count": len(filtered),
            "wishlist_ids": list(wishlist_ids),
        }
    )


@app.route("/api/products/<product_id>", methods=["GET"])
def api_get_product(product_id: str):
    product = repo.get_product(product_id)
    if not product:
        return jsonify({"error": "Furniture piece not found."}), 404
    return jsonify({"product": product, "reviews": repo.list_reviews(product_id)})


@app.route("/api/products", methods=["POST"])
@admin_required
def api_create_product():
    payload = request.get_json(silent=True) or {}
    name = (payload.get("name") or "").strip()
    category = (payload.get("category") or "Living Room").strip()
    if len(name) < 3:
        return jsonify({"error": "Product name must be at least 3 characters."}), 400
    try:
        price = round(float(payload.get("price", 0)), 2)
        stock = max(0, int(payload.get("stock", 0)))
    except (TypeError, ValueError):
        return jsonify({"error": "Price and stock must be valid numbers."}), 400
    if price <= 0:
        return jsonify({"error": "Price must be greater than zero."}), 400

    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:28]
    product_id = f"ff-{slug}-{uuid.uuid4().hex[:4]}"
    finishes = payload.get("finishes") or [
        {"name": "Natural Oak", "hex": "#D2B794"},
        {"name": "Smoked Walnut", "hex": "#6E4A34"},
    ]
    if isinstance(finishes, str):
        finishes = [
            {"name": part.strip(), "hex": "#C8B8A2"}
            for part in finishes.split(",")
            if part.strip()
        ]

    product = {
        "product_id": product_id,
        "sku": (payload.get("sku") or f"FF-{uuid.uuid4().hex[:5].upper()}").strip(),
        "name": name,
        "subtitle": (payload.get("subtitle") or "Curated modern furniture piece").strip(),
        "category": category if category in CATEGORIES else "Living Room",
        "style": (payload.get("style") or "Scandinavian").strip(),
        "primary_material": (payload.get("primary_material") or "White Oak").strip(),
        "price": price,
        "compare_at_price": round(float(payload.get("compare_at_price") or 0), 2),
        "stock": stock,
        "featured": bool(payload.get("featured", False)),
        "bestseller": bool(payload.get("bestseller", False)),
        "badge": (payload.get("badge") or "New Arrival").strip(),
        "image": (payload.get("image") or "/static/images/sofa_boucle.jpg").strip(),
        "maker": (payload.get("maker") or "FurnishFusion Partner Studio").strip(),
        "lead_time": (payload.get("lead_time") or "In stock — ships in 4–6 days").strip(),
        "dimensions": payload.get("dimensions")
        or {"width_in": 48, "depth_in": 24, "height_in": 30, "seat_height_in": 0},
        "weight_lbs": int(payload.get("weight_lbs") or 65),
        "materials": payload.get("materials")
        or ["FSC-certified sustainably harvested timber", "Zero-VOC matte protective finish"],
        "care": (payload.get("care") or "Dust gently with a dry soft cloth.").strip(),
        "finishes": finishes,
        "description": (
            payload.get("description")
            or "Thoughtfully crafted for calm, contemporary interiors."
        ).strip(),
        "rating": 5.0,
        "review_count": 0,
        "created_at": utc_now_iso(),
    }
    repo.put_product(product)

    notifier.publish(
        event_type="PRODUCT_LISTED",
        subject=f"New Listing — {product['name']}",
        message=f"Added {product['name']} (SKU {product['sku']}) in {product['category']} at ${product['price']:,.2f} with {stock} units in stock.",
        metadata={"product_id": product_id, "sku": product["sku"]},
    )
    if stock <= LOW_STOCK_THRESHOLD:
        notifier.publish(
            event_type="LOW_STOCK_ALERT",
            subject=f"Low Inventory Alert — {product['name']}",
            message=f"SKU {product['sku']} ({product['name']}) has only {stock} units remaining (threshold: {LOW_STOCK_THRESHOLD}).",
            metadata={"product_id": product_id, "stock": stock},
        )
    return jsonify({"product": product, "message": "Product listed successfully."}), 201


@app.route("/api/products/<product_id>", methods=["PUT"])
@admin_required
def api_update_product(product_id: str):
    existing = repo.get_product(product_id)
    if not existing:
        return jsonify({"error": "Furniture piece not found."}), 404

    payload = request.get_json(silent=True) or {}
    for field in [
        "name",
        "subtitle",
        "category",
        "style",
        "primary_material",
        "badge",
        "maker",
        "lead_time",
        "description",
        "care",
        "image",
    ]:
        if field in payload and payload[field] is not None:
            existing[field] = str(payload[field]).strip()

    if "featured" in payload:
        existing["featured"] = bool(payload["featured"])
    if "bestseller" in payload:
        existing["bestseller"] = bool(payload["bestseller"])

    previous_stock = int(existing.get("stock", 0))
    if "price" in payload:
        price = round(float(payload["price"]), 2)
        if price <= 0:
            return jsonify({"error": "Price must be positive."}), 400
        existing["price"] = price
    if "compare_at_price" in payload:
        existing["compare_at_price"] = max(0.0, round(float(payload["compare_at_price"] or 0), 2))
    if "stock" in payload:
        existing["stock"] = max(0, int(payload["stock"]))

    existing["updated_at"] = utc_now_iso()
    repo.put_product(existing)

    new_stock = int(existing.get("stock", 0))
    if new_stock <= LOW_STOCK_THRESHOLD and new_stock != previous_stock:
        notifier.publish(
            event_type="LOW_STOCK_ALERT",
            subject=f"Low Inventory Alert — {existing['name']}",
            message=f"SKU {existing['sku']} ({existing['name']}) was updated to {new_stock} units (threshold: {LOW_STOCK_THRESHOLD}).",
            metadata={"product_id": product_id, "stock": new_stock},
        )
    return jsonify({"product": existing, "message": "Product updated successfully."})


@app.route("/api/products/<product_id>", methods=["DELETE"])
@admin_required
def api_delete_product(product_id: str):
    if not repo.delete_product(product_id):
        return jsonify({"error": "Furniture piece not found."}), 404
    return jsonify({"message": "Product removed from marketplace."})


@app.route("/api/products/<product_id>/reviews", methods=["GET"])
def api_get_reviews(product_id: str):
    return jsonify({"reviews": repo.list_reviews(product_id)})


@app.route("/api/products/<product_id>/reviews", methods=["POST"])
def api_create_review(product_id: str):
    product = repo.get_product(product_id)
    if not product:
        return jsonify({"error": "Product not found."}), 404
    payload = request.get_json(silent=True) or {}
    user = current_user()
    author = (user["name"] if user else payload.get("author") or "").strip()
    title = (payload.get("title") or "").strip()
    comment = (payload.get("comment") or "").strip()
    try:
        rating = int(payload.get("rating", 5))
    except (TypeError, ValueError):
        return jsonify({"error": "Rating must be a number from 1 to 5."}), 400

    if not author or len(author) < 2:
        return jsonify({"error": "Please enter your name."}), 400
    if rating < 1 or rating > 5:
        return jsonify({"error": "Rating must be between 1 and 5."}), 400
    if len(comment) < 8:
        return jsonify({"error": "Please write at least a brief review comment."}), 400

    review = {
        "product_id": product_id,
        "review_id": f"rev-{uuid.uuid4().hex[:8]}",
        "user_id": user["user_id"] if user else "guest",
        "author": author,
        "rating": rating,
        "title": title or "Verified Owner Impression",
        "comment": comment,
        "verified": bool(user),
        "created_at": utc_now_iso(),
    }
    repo.put_review(review)
    recalculate_product_rating(product_id)
    updated_product = repo.get_product(product_id)
    return (
        jsonify(
            {
                "review": review,
                "rating": updated_product["rating"],
                "review_count": updated_product["review_count"],
                "message": "Thank you for sharing your review.",
            }
        ),
        201,
    )


# ---------------------------------------------------------------------------
# REST API Endpoints — Cart & Wishlist
# ---------------------------------------------------------------------------


@app.route("/api/cart", methods=["GET"])
def api_get_cart():
    owner_id = get_actor_cart_id()
    return jsonify(get_hydrated_cart(owner_id))


@app.route("/api/cart", methods=["POST"])
def api_add_to_cart():
    payload = request.get_json(silent=True) or {}
    product_id = (payload.get("product_id") or "").strip()
    finish = (payload.get("finish") or "").strip()
    try:
        quantity = int(payload.get("quantity", 1))
    except (TypeError, ValueError):
        return jsonify({"error": "Quantity must be an integer."}), 400

    if quantity < 1 or quantity > 20:
        return jsonify({"error": "Quantity must be between 1 and 20."}), 400

    product = repo.get_product(product_id)
    if not product:
        return jsonify({"error": "Furniture piece not found."}), 404
    available = int(product.get("stock", 0))
    if available <= 0:
        return jsonify({"error": "This piece is currently out of stock."}), 409

    if not finish:
        finishes = product.get("finishes") or []
        finish = finishes[0]["name"] if finishes else "Standard"

    owner_id = get_actor_cart_id()
    item_key = make_cart_key(product_id, finish)
    existing_items = repo.get_cart_items(owner_id)
    existing = next((i for i in existing_items if i["item_key"] == item_key), None)
    new_qty = (int(existing["quantity"]) + quantity) if existing else quantity
    if new_qty > available:
        return jsonify({"error": f"Only {available} unit(s) available in stock."}), 409

    repo.upsert_cart_item(
        owner_id,
        {
            "item_key": item_key,
            "product_id": product_id,
            "finish": finish,
            "quantity": new_qty,
            "updated_at": utc_now_iso(),
        },
    )
    cart = get_hydrated_cart(owner_id)
    cart["message"] = f"Added {product['name']} ({finish}) to your bag."
    return jsonify(cart)


@app.route("/api/cart/<path:item_key>", methods=["PUT"])
def api_update_cart_item(item_key: str):
    payload = request.get_json(silent=True) or {}
    owner_id = get_actor_cart_id()
    items = repo.get_cart_items(owner_id)
    target = next((i for i in items if i["item_key"] == item_key), None)
    if not target:
        return jsonify({"error": "Cart item not found."}), 404

    try:
        quantity = int(payload.get("quantity", 1))
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid quantity."}), 400

    if quantity <= 0:
        repo.remove_cart_item(owner_id, item_key)
        return jsonify(get_hydrated_cart(owner_id))

    product = repo.get_product(target["product_id"])
    if not product:
        repo.remove_cart_item(owner_id, item_key)
        return jsonify(get_hydrated_cart(owner_id))

    available = int(product.get("stock", 0))
    if quantity > available:
        return jsonify({"error": f"Only {available} unit(s) available in stock."}), 409

    target["quantity"] = quantity
    target["updated_at"] = utc_now_iso()
    repo.upsert_cart_item(owner_id, target)
    return jsonify(get_hydrated_cart(owner_id))


@app.route("/api/cart/<path:item_key>", methods=["DELETE"])
def api_remove_cart_item(item_key: str):
    owner_id = get_actor_cart_id()
    repo.remove_cart_item(owner_id, item_key)
    return jsonify(get_hydrated_cart(owner_id))


@app.route("/api/cart/promo", methods=["POST"])
def api_validate_promo():
    payload = request.get_json(silent=True) or {}
    code = (payload.get("code") or "").strip().upper()
    subtotal = float(payload.get("subtotal") or get_hydrated_cart(get_actor_cart_id())["subtotal"])
    promo = PROMO_CODES.get(code)
    if not promo:
        return jsonify({"error": "Promo code not recognized. Try WELCOME10, FURNISH15, or STUDIO20."}), 404
    if subtotal < promo["min_subtotal"]:
        return (
            jsonify(
                {
                    "error": f"{code} requires a minimum subtotal of ${promo['min_subtotal']:,.0f}."
                }
            ),
            400,
        )
    discount = round(subtotal * (promo["percent"] / 100.0), 2)
    return jsonify(
        {
            "promo": promo,
            "discount": discount,
            "message": f"Applied {code}: {promo['percent']}% off (-${discount:,.2f}).",
        }
    )


@app.route("/api/wishlist", methods=["GET"])
def api_get_wishlist():
    owner_id = get_actor_cart_id()
    ids = repo.get_wishlist(owner_id)
    products = [p for pid in ids if (p := repo.get_product(pid))]
    return jsonify({"wishlist_ids": ids, "products": products})


@app.route("/api/wishlist/toggle", methods=["POST"])
def api_toggle_wishlist():
    payload = request.get_json(silent=True) or {}
    product_id = (payload.get("product_id") or "").strip()
    if not repo.get_product(product_id):
        return jsonify({"error": "Product not found."}), 404
    owner_id = get_actor_cart_id()
    current = repo.get_wishlist(owner_id)
    now_saved = product_id not in current
    updated = repo.set_wishlist_item(owner_id, product_id, now_saved)
    return jsonify(
        {
            "saved": now_saved,
            "wishlist_ids": updated,
            "count": len(updated),
            "message": "Saved to your wishlist." if now_saved else "Removed from wishlist.",
        }
    )


# ---------------------------------------------------------------------------
# REST API Endpoints — Orders & Checkout (Triggers SNS)
# ---------------------------------------------------------------------------


@app.route("/api/orders", methods=["GET"])
def api_list_orders():
    user = current_user()
    scope = request.args.get("scope", "mine")
    if scope == "all":
        if not user or user.get("role") != "admin":
            return jsonify({"error": "Admin privileges required to view all orders."}), 403
        return jsonify({"orders": repo.list_orders()})

    if user:
        orders = repo.list_orders(user_id=user["user_id"])
    else:
        guest_id = session.get("guest_id")
        orders = repo.list_orders(user_id=guest_id) if guest_id else []
    return jsonify({"orders": orders})


@app.route("/api/orders/<order_id>", methods=["GET"])
def api_get_order(order_id: str):
    order = repo.get_order(order_id)
    if not order:
        return jsonify({"error": "Order not found."}), 404
    user = current_user()
    owner_id = user["user_id"] if user else session.get("guest_id")
    if order["user_id"] != owner_id and (not user or user.get("role") != "admin"):
        return jsonify({"error": "Not authorized to view this order."}), 403
    return jsonify({"order": order})


@app.route("/api/orders", methods=["POST"])
def api_create_order():
    payload = request.get_json(silent=True) or {}
    owner_id = get_actor_cart_id()
    cart = get_hydrated_cart(owner_id)
    if not cart["items"]:
        return jsonify({"error": "Your shopping bag is empty."}), 400

    address = payload.get("shipping_address") or {}
    full_name = (address.get("full_name") or "").strip()
    line1 = (address.get("line1") or "").strip()
    city = (address.get("city") or "").strip()
    state = (address.get("state") or "").strip()
    postal_code = (address.get("postal_code") or "").strip()
    phone = (address.get("phone") or "").strip()
    country = (address.get("country") or "United States").strip()

    user = current_user()
    customer_email = (
        payload.get("customer_email") or (user["email"] if user else "")
    ).strip().lower()

    if len(full_name) < 2 or len(line1) < 4 or not city or not state or not postal_code:
        return jsonify({"error": "Please complete all required shipping address fields."}), 400
    if not is_valid_email(customer_email):
        return jsonify({"error": "Please provide a valid email for order confirmation notifications."}), 400

    # Verify inventory availability before committing
    order_items = []
    products_to_decrement: list[tuple[dict[str, Any], int]] = []
    for item in cart["items"]:
        product = repo.get_product(item["product_id"])
        if not product:
            return jsonify({"error": f"{item['name']} is no longer available."}), 409
        available = int(product.get("stock", 0))
        if item["quantity"] > available:
            return (
                jsonify(
                    {
                        "error": f"Insufficient stock for {product['name']}. Only {available} left."
                    }
                ),
                409,
            )
        products_to_decrement.append((product, int(item["quantity"])))
        order_items.append(
            {
                "product_id": product["product_id"],
                "name": product["name"],
                "finish": item["finish"],
                "price": float(product["price"]),
                "quantity": int(item["quantity"]),
                "image": product["image"],
            }
        )

    pricing = calculate_order_pricing(
        order_items,
        payload.get("delivery_tier", "standard"),
        payload.get("promo_code"),
    )

    # Decrement inventory and emit low-stock SNS alerts if needed
    low_stock_alerts = []
    for product, qty in products_to_decrement:
        product["stock"] = max(0, int(product.get("stock", 0)) - qty)
        product["updated_at"] = utc_now_iso()
        repo.put_product(product)
        if product["stock"] <= LOW_STOCK_THRESHOLD:
            alert = notifier.publish(
                event_type="LOW_STOCK_ALERT",
                subject=f"Low Inventory Alert — {product['name']}",
                message=(
                    f"SKU {product['sku']} ({product['name']}) dropped to "
                    f"{product['stock']} unit(s) after checkout (threshold: {LOW_STOCK_THRESHOLD})."
                ),
                metadata={"product_id": product["product_id"], "stock": product["stock"]},
            )
            low_stock_alerts.append(alert)

    now = utc_now_iso()
    order_id = f"FF-2026-{uuid.uuid4().hex[:5].upper()}"
    order = {
        "order_id": order_id,
        "user_id": owner_id,
        "customer_name": full_name,
        "customer_email": customer_email,
        "status": "Confirmed",
        "items": order_items,
        **pricing,
        "shipping_address": {
            "full_name": full_name,
            "phone": phone,
            "line1": line1,
            "city": city,
            "state": state,
            "postal_code": postal_code,
            "country": country,
        },
        "notes": (payload.get("notes") or "").strip(),
        "status_history": [
            {"status": "Pending", "timestamp": now, "note": "Order submitted via FurnishFusion."},
            {"status": "Confirmed", "timestamp": now, "note": "Inventory reserved and ready for studio dispatch."},
        ],
        "created_at": now,
        "updated_at": now,
    }
    repo.put_order(order)
    repo.clear_cart(owner_id)

    item_count = sum(i["quantity"] for i in order_items)
    notif = notifier.publish(
        event_type="ORDER_PLACED",
        subject=f"FurnishFusion Order Confirmed — {order_id}",
        message=(
            f"Order {order_id} placed by {full_name} ({customer_email}): "
            f"{item_count} item(s), total ${pricing['total']:,.2f}. "
            f"Delivery: {pricing['delivery_label']} ({pricing['delivery_eta']})."
        ),
        metadata={"order_id": order_id, "total": pricing["total"], "customer_email": customer_email},
    )

    return (
        jsonify(
            {
                "order": order,
                "notification": notif,
                "low_stock_alerts": len(low_stock_alerts),
                "message": f"Order {order_id} confirmed! A confirmation notification has been dispatched.",
            }
        ),
        201,
    )


@app.route("/api/orders/<order_id>/cancel", methods=["POST"])
def api_cancel_order(order_id: str):
    order = repo.get_order(order_id)
    if not order:
        return jsonify({"error": "Order not found."}), 404
    user = current_user()
    owner_id = user["user_id"] if user else session.get("guest_id")
    if order["user_id"] != owner_id and (not user or user.get("role") != "admin"):
        return jsonify({"error": "Not authorized to cancel this order."}), 403
    if order["status"] not in ("Pending", "Confirmed"):
        return jsonify({"error": f"Orders in '{order['status']}' state can no longer be cancelled."}), 409

    # Restore inventory
    for item in order.get("items", []):
        product = repo.get_product(item["product_id"])
        if product:
            product["stock"] = int(product.get("stock", 0)) + int(item["quantity"])
            repo.put_product(product)

    now = utc_now_iso()
    order["status"] = "Cancelled"
    order["updated_at"] = now
    order.setdefault("status_history", []).append(
        {"status": "Cancelled", "timestamp": now, "note": "Cancelled by customer; inventory restored."}
    )
    repo.put_order(order)

    notif = notifier.publish(
        event_type="ORDER_CANCELLED",
        subject=f"Order Cancelled — {order_id}",
        message=f"Order {order_id} (${order['total']:,.2f}) was cancelled and inventory has been restored.",
        metadata={"order_id": order_id},
    )
    return jsonify({"order": order, "notification": notif, "message": f"Order {order_id} has been cancelled."})


@app.route("/api/orders/<order_id>/status", methods=["PUT"])
@admin_required
def api_update_order_status(order_id: str):
    order = repo.get_order(order_id)
    if not order:
        return jsonify({"error": "Order not found."}), 404
    payload = request.get_json(silent=True) or {}
    new_status = (payload.get("status") or "").strip()
    note = (payload.get("note") or "").strip()
    if new_status not in ORDER_STATUSES:
        return jsonify({"error": "Invalid order status."}), 400

    previous_status = order["status"]
    if new_status == "Cancelled" and previous_status != "Cancelled":
        for item in order.get("items", []):
            product = repo.get_product(item["product_id"])
            if product:
                product["stock"] = int(product.get("stock", 0)) + int(item["quantity"])
                repo.put_product(product)

    now = utc_now_iso()
    order["status"] = new_status
    order["updated_at"] = now
    order.setdefault("status_history", []).append(
        {
            "status": new_status,
            "timestamp": now,
            "note": note or f"Updated from {previous_status} to {new_status} by curator.",
        }
    )
    repo.put_order(order)

    event_type = "ORDER_CANCELLED" if new_status == "Cancelled" else "ORDER_STATUS_UPDATED"
    notif = notifier.publish(
        event_type=event_type,
        subject=f"Order {order_id} — {new_status}",
        message=f"Order {order_id} for {order['customer_name']} moved from '{previous_status}' to '{new_status}'. {note}".strip(),
        metadata={"order_id": order_id, "status": new_status},
    )
    return jsonify({"order": order, "notification": notif, "message": f"Order status updated to {new_status}."})


# ---------------------------------------------------------------------------
# REST API Endpoints — Bespoke Inquiries & Newsletter
# ---------------------------------------------------------------------------


@app.route("/api/inquiries", methods=["GET"])
@admin_required
def api_list_inquiries():
    return jsonify({"inquiries": repo.list_inquiries()})


@app.route("/api/inquiries", methods=["POST"])
def api_create_inquiry():
    payload = request.get_json(silent=True) or {}
    name = (payload.get("name") or "").strip()
    email = (payload.get("email") or "").strip().lower()
    phone = (payload.get("phone") or "").strip()
    room_type = (payload.get("room_type") or "Living Room").strip()
    budget = (payload.get("budget") or "$5,000 – $10,000").strip()
    message = (payload.get("message") or "").strip()

    if len(name) < 2 or not is_valid_email(email) or len(message) < 10:
        return jsonify({"error": "Please enter your name, a valid email, and a short project brief (10+ characters)."}), 400

    inquiry = {
        "inquiry_id": f"INQ-{uuid.uuid4().hex[:5].upper()}",
        "name": name,
        "email": email,
        "phone": phone,
        "room_type": room_type,
        "budget": budget,
        "message": message,
        "status": "New",
        "curator_note": "",
        "created_at": utc_now_iso(),
    }
    repo.put_inquiry(inquiry)

    notif = notifier.publish(
        event_type="CUSTOM_INQUIRY_RECEIVED",
        subject=f"Bespoke Design Inquiry {inquiry['inquiry_id']} — {name}",
        message=f"New {room_type} consultation ({budget}) from {name} ({email}). Brief: {message[:180]}",
        metadata={"inquiry_id": inquiry["inquiry_id"], "room_type": room_type},
    )
    return (
        jsonify(
            {
                "inquiry": inquiry,
                "notification": notif,
                "message": "Your consultation request has been received. A FurnishFusion curator will reply shortly.",
            }
        ),
        201,
    )


@app.route("/api/inquiries/<inquiry_id>", methods=["PUT"])
@admin_required
def api_update_inquiry(inquiry_id: str):
    inquiry = repo.get_inquiry(inquiry_id)
    if not inquiry:
        return jsonify({"error": "Inquiry not found."}), 404
    payload = request.get_json(silent=True) or {}
    if "status" in payload:
        inquiry["status"] = str(payload["status"]).strip()
    if "curator_note" in payload:
        inquiry["curator_note"] = str(payload["curator_note"]).strip()
    inquiry["updated_at"] = utc_now_iso()
    repo.put_inquiry(inquiry)
    return jsonify({"inquiry": inquiry, "message": "Inquiry updated."})


@app.route("/api/newsletter", methods=["POST"])
def api_newsletter():
    payload = request.get_json(silent=True) or {}
    email = (payload.get("email") or "").strip().lower()
    if not is_valid_email(email):
        return jsonify({"error": "Please enter a valid email address."}), 400
    is_new = repo.add_newsletter_subscriber(email)
    if is_new:
        notifier.publish(
            event_type="NEWSLETTER_SUBSCRIBED",
            subject="New Journal Subscriber — FurnishFusion",
            message=f"{email} subscribed to seasonal collection releases and WELCOME10 privileges.",
            metadata={"email": email},
        )
        return jsonify({"message": "Welcome to FurnishFusion. Use code WELCOME10 for 10% off your first order over $500."}), 201
    return jsonify({"message": "You're already subscribed to the FurnishFusion journal."})


# ---------------------------------------------------------------------------
# REST API Endpoints — Admin Overview & SNS Log
# ---------------------------------------------------------------------------


@app.route("/api/notifications", methods=["GET"])
@admin_required
def api_list_notifications():
    limit = request.args.get("limit", default=40, type=int)
    return jsonify({"notifications": repo.list_notifications(limit=max(1, min(limit, 100)))})


@app.route("/api/notifications/test", methods=["POST"])
@admin_required
def api_test_notification():
    payload = request.get_json(silent=True) or {}
    note = (payload.get("message") or "Manual test dispatch from FurnishFusion Operations Console.").strip()
    notif = notifier.publish(
        event_type="SYSTEM_TEST_NOTIFICATION",
        subject="FurnishFusion SNS Test Dispatch",
        message=note,
        metadata={"mode": repo.mode, "region": AWS_REGION},
    )
    return jsonify({"notification": notif, "message": f"Test notification processed ({notif['status']})."})


@app.route("/api/admin/overview", methods=["GET"])
@admin_required
def api_admin_overview():
    products = repo.list_products()
    orders = repo.list_orders()
    inquiries = repo.list_inquiries()
    notifications = repo.list_notifications(limit=50)

    active_orders = [o for o in orders if o.get("status") != "Cancelled"]
    total_revenue = round(sum(float(o.get("total", 0)) for o in active_orders), 2)
    low_stock = [p for p in products if int(p.get("stock", 0)) <= LOW_STOCK_THRESHOLD]
    pending_inquiries = [i for i in inquiries if i.get("status") in ("New", "Open")]

    category_counts: dict[str, int] = {}
    for p in products:
        cat = p.get("category", "Other")
        category_counts[cat] = category_counts.get(cat, 0) + 1

    return jsonify(
        {
            "metrics": {
                "total_revenue": total_revenue,
                "order_count": len(orders),
                "active_order_count": len(active_orders),
                "product_count": len(products),
                "low_stock_count": len(low_stock),
                "inquiry_count": len(inquiries),
                "pending_inquiries": len(pending_inquiries),
                "notification_count": len(notifications),
            },
            "low_stock_products": low_stock,
            "category_counts": category_counts,
            "system": {
                "mode": repo.mode,
                "mode_reason": MODE_REASON,
                "aws_region": AWS_REGION,
                "sns_channel": "AMAZON_SNS" if notifier.use_aws else "SIMULATED_SNS",
                "sns_topic_arn": SNS_TOPIC_ARN or "Not set (local simulation)",
                "tables": TABLE_NAMES,
            },
        }
    )


# ---------------------------------------------------------------------------
# Application Entry Point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    debug = os.environ.get("FLASK_DEBUG", "false").lower() == "true"
    logger.info("Starting FurnishFusion on http://127.0.0.1:%d [mode=%s]", port, repo.mode)
    app.run(host="0.0.0.0", port=port, debug=debug)
