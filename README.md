# FurnishFusion — Stylish Furniture Marketplace

> Curated Scandinavian-modern & artisanal furniture marketplace built with **Python (Flask)**, **Boto3**, **Amazon DynamoDB**, **Amazon SNS**, **Amazon EC2**, and **AWS IAM Instance Profiles**.

**Live Public Demo:** [https://charangamkonda-dotcom.github.io/furnishfusion/](https://charangamkonda-dotcom.github.io/furnishfusion/)

*(Project supplied as "Furnishfunsion stylish furniture marketplace" — branded cleanly as **FurnishFusion**.)*

---

## Screenshots

### Homepage Hero
![FurnishFusion Homepage Hero](screenshots/01-hero-homepage.png)

### Featured Pieces
![FurnishFusion Featured Pieces](screenshots/02-featured-pieces.png)

### Marketplace Collection & Filters
![FurnishFusion Collection](screenshots/03-marketplace-collection.png)

### Shopping Bag & Checkout
![FurnishFusion Shopping Bag](screenshots/04-shopping-bag.png)

### Studio Operations Console & AWS Architecture
![FurnishFusion Studio Console AWS](screenshots/05-studio-console-aws.png)

---

## 1. Project Overview

FurnishFusion connects homeowners and interior designers with curated, heirloom-grade furniture from independent workshops—spanning **Living Room**, **Dining**, **Bedroom**, **Home Office**, and **Curated Sets**.

It features:
- A complete **Customer Storefront**: browse, filter by room/style/material/price, search, sort, inspect finish swatches & technical dimensions, wishlist pieces, manage shopping bag with promo codes & delivery tiers, checkout, track fulfillment milestones, cancel pending orders, submit verified reviews, and request bespoke design consultations.
- A **Studio Operations Console (`/admin`)**: real-time KPIs, full product inventory CRUD, order fulfillment status updates (automatically triggering Amazon SNS notifications), bespoke inquiry management, SNS event dispatch logs, and live AWS architecture inspection.
- **Dual-Mode Storage & Notifications**: Seamless **Local Demo Mode** (`instance/demo_data.json` + simulated SNS log) out of the box when AWS credentials are unavailable, and production **AWS Mode** (Amazon DynamoDB + Amazon SNS via EC2 IAM Instance Profile) with zero hardcoded keys.

---

## 2. Problem Statement

Conventional furniture shopping splits discovery, finish customization, real-time inventory visibility, order fulfillment alerts, and bespoke design inquiries across disconnected tools. FurnishFusion solves this with a single, cohesive, cloud-native marketplace where every catalog change, checkout, inventory drop, and consultation request is durably stored in **Amazon DynamoDB** and broadcast in real time through **Amazon SNS**.

---

## 3. Key Features

### Shopper Experience
- Editorial landing page with architectural photography generated specifically for FurnishFusion.
- Live catalog filtering by Room Category, Design Style, Primary Material, Max Price slider, In-Stock toggle, keyword search, and Sort order.
- Rich Product Detail pages with finish/upholstery swatch selector, overall dimensions & weight specs, materials breakdown, care guide, complementary pieces, and live review submission (recomputes average rating server-side).
- Persistent Shopping Bag & Wishlist (works for both guests and signed-in accounts, automatically merging guest items upon sign-in).
- Server-side validated Checkout with delivery tiers (`Standard Curbside`, `White-Glove In-Room Setup`, `Priority Artisan Dispatch`), promo codes (`WELCOME10`, `FURNISH15`, `STUDIO20`), 8% estimated tax, atomic stock decrement, and instant order confirmation notification.
- Customer Order History with visual 5-step fulfillment timeline and self-service cancellation (restores stock + emits SNS cancellation event).
- Bespoke Design Consultation form (`/about#consultation`) and Journal Newsletter signup.

### Curator / Admin Operations Console (`/admin`)
- KPI overview cards (Active Revenue, Catalog Pieces, Low-Stock Alerts `<= 3`, Pending Inquiries, SNS Events Logged).
- Full **CRUD** management for furniture inventory (create, edit, adjust stock, delete).
- Order fulfillment workflow (`Pending` → `Confirmed` → `Crafted & Packed` → `Out for Delivery` → `Delivered` → `Cancelled`), automatically publishing SNS updates.
- Bespoke inquiry review & curator response notes.
- Real-time **SNS Event Log** with one-click test dispatch and AWS configuration panel.

---

## 4. Technology Stack

| Layer | Technology |
|---|---|
| **Backend** | Python 3.12, Flask 3.1, Werkzeug (password hashing & sessions), Gunicorn |
| **AWS SDK** | Boto3 1.37 / Botocore (default credential provider chain) |
| **Database** | Amazon DynamoDB (AWS Mode) / Persistent JSON (`instance/demo_data.json`, Local Demo Mode) |
| **Notifications** | Amazon SNS (AWS Mode) / Persisted Local SNS Simulator (Local Demo Mode) |
| **Hosting** | Amazon EC2 (Ubuntu 24.04 LTS / Amazon Linux 2023) |
| **Security & IAM** | AWS IAM Role + EC2 Instance Profile (least-privilege `iam_policy.json`) |
| **Frontend** | HTML5, Vanilla CSS3 (editorial design tokens), Vanilla JavaScript |

---

## 5. Project Folder Structure

```text
furnishfusion/
├── app.py                     # Complete single-file Flask backend + Boto3 DynamoDB & SNS
├── requirements.txt           # Python dependencies
├── .env.example               # Non-secret environment variable template
├── .gitignore                 # Excludes .venv, bytecode, .env, runtime demo_data.json
├── iam_policy.json            # Least-privilege IAM policy for EC2 Instance Profile
├── README.md                  # Full architecture & AWS EC2 deployment documentation
│
├── templates/
│   ├── base.html              # Shared editorial header, mode pill, newsletter, footer
│   ├── index.html             # Architectural hero, rooms grid, featured edit, testimonials
│   ├── catalog.html           # Live-filtered furniture collection
│   ├── product.html           # Swatch selector, specs, reviews & related pieces
│   ├── cart.html              # Shopping bag, promo validation & checkout
│   ├── orders.html            # Order timeline tracker & saved wishlist tabs
│   ├── about.html             # Craftsmanship story & bespoke consultation form
│   ├── auth.html              # Sign in / Register with demo quick-fill hints
│   └── admin.html             # Studio Operations Console (CRUD, Orders, SNS, AWS)
│
├── static/
│   ├── css/style.css          # Warm Scandinavian-modern editorial design system
│   ├── js/script.js           # Interactive API wiring for all pages
│   └── images/                # 9 cohesive studio-grade furniture photographs
│
└── instance/
    └── demo_data.json         # Auto-seeded persistent local demo database
```

---

## 6. Application Architecture

```text
  [ Customer / Admin Browser ]
               │
               ▼ HTTPS / HTTP (Nginx reverse proxy on EC2)
  [ Amazon EC2 Instance + IAM Instance Profile ]
     └── Gunicorn → Flask (app.py) + Boto3
               │
               ├──► Amazon DynamoDB (8 project-specific tables)
               │      • FurnishFusion_Products      • FurnishFusion_Orders
               │      • FurnishFusion_Users         • FurnishFusion_Reviews
               │      • FurnishFusion_Carts         • FurnishFusion_Inquiries
               │      • FurnishFusion_Wishlists     • FurnishFusion_Notifications
               │
               └──► Amazon SNS Topic (FurnishFusion-Events)
                      • ORDER_PLACED         • LOW_STOCK_ALERT
                      • ORDER_STATUS_UPDATED • CUSTOM_INQUIRY_RECEIVED
                      • ORDER_CANCELLED      • NEWSLETTER_SUBSCRIBED
                      • PRODUCT_LISTED       • SYSTEM_TEST_NOTIFICATION
```

> **Local Demo Fallback:** When `FF_MODE=auto` (default) and no AWS IAM credentials/tables are detected, `app.py` cleanly activates `LocalDemoRepository` (`instance/demo_data.json`) and simulates SNS dispatches into the persistent notification audit log.

---

## 7. DynamoDB Table Design & Creation Commands

| Table Name | Partition Key (PK) | Sort Key (SK) | Secondary Index (GSI) |
|---|---|---|---|
| `FurnishFusion_Products` | `product_id` (S) | — | — |
| `FurnishFusion_Users` | `user_id` (S) | — | `EmailIndex` on `email` (S) |
| `FurnishFusion_Carts` | `user_id` (S) | `item_key` (S) | — |
| `FurnishFusion_Wishlists` | `user_id` (S) | `product_id` (S) | — |
| `FurnishFusion_Orders` | `order_id` (S) | — | `UserOrdersIndex` on `user_id` (S), `created_at` (S) |
| `FurnishFusion_Reviews` | `product_id` (S) | `review_id` (S) | — |
| `FurnishFusion_Inquiries` | `inquiry_id` (S) | — | — |
| `FurnishFusion_Notifications` | `notification_id` (S) | — | — |

### Create Tables via AWS CLI (On-Demand Billing)

```bash
export AWS_REGION=us-east-1

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Products \
  --attribute-definitions AttributeName=product_id,AttributeType=S \
  --key-schema AttributeName=product_id,KeyType=HASH --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Users \
  --attribute-definitions AttributeName=user_id,AttributeType=S AttributeName=email,AttributeType=S \
  --key-schema AttributeName=user_id,KeyType=HASH \
  --global-secondary-indexes '[{"IndexName":"EmailIndex","KeySchema":[{"AttributeName":"email","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}]' \
  --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Carts \
  --attribute-definitions AttributeName=user_id,AttributeType=S AttributeName=item_key,AttributeType=S \
  --key-schema AttributeName=user_id,KeyType=HASH AttributeName=item_key,KeyType=RANGE --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Wishlists \
  --attribute-definitions AttributeName=user_id,AttributeType=S AttributeName=product_id,AttributeType=S \
  --key-schema AttributeName=user_id,KeyType=HASH AttributeName=product_id,KeyType=RANGE --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Orders \
  --attribute-definitions AttributeName=order_id,AttributeType=S AttributeName=user_id,AttributeType=S AttributeName=created_at,AttributeType=S \
  --key-schema AttributeName=order_id,KeyType=HASH \
  --global-secondary-indexes '[{"IndexName":"UserOrdersIndex","KeySchema":[{"AttributeName":"user_id","KeyType":"HASH"},{"AttributeName":"created_at","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]' \
  --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Reviews \
  --attribute-definitions AttributeName=product_id,AttributeType=S AttributeName=review_id,AttributeType=S \
  --key-schema AttributeName=product_id,KeyType=HASH AttributeName=review_id,KeyType=RANGE --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Inquiries \
  --attribute-definitions AttributeName=inquiry_id,AttributeType=S \
  --key-schema AttributeName=inquiry_id,KeyType=HASH --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --region $AWS_REGION --table-name FurnishFusion_Notifications \
  --attribute-definitions AttributeName=notification_id,AttributeType=S \
  --key-schema AttributeName=notification_id,KeyType=HASH --billing-mode PAY_PER_REQUEST
```

> **Optional — Seed AWS Tables from Demo Data:** Once tables are active and your EC2 IAM role is attached, run a one-time Boto3 seed using `build_seed_data()` from `app.py` to populate the initial catalog and accounts.

---

## 8. IAM Role & Permission Requirements

**Never hardcode AWS access keys or secret keys.** Attach an IAM Role to your EC2 instance via an **Instance Profile**:

1. Replace `<ACCOUNT_ID>` (and region if needed) inside `iam_policy.json`.
2. Create an IAM Policy named `FurnishFusionLeastPrivilegePolicy` from `iam_policy.json`.
3. Create an IAM Role named `FurnishFusionEC2Role` with trusted entity **EC2**.
4. Attach `FurnishFusionLeastPrivilegePolicy` to `FurnishFusionEC2Role`.
5. Attach `FurnishFusionEC2Role` to your EC2 instance via **Actions → Security → Modify IAM role**.

---

## 9. Amazon SNS Topic Configuration

```bash
# 1. Create the SNS topic
aws sns create-topic --region us-east-1 --name FurnishFusion-Events

# 2. Subscribe an operations email address (confirm via email link)
aws sns subscribe \
  --region us-east-1 \
  --topic-arn arn:aws:sns:us-east-1:<ACCOUNT_ID>:FurnishFusion-Events \
  --protocol email \
  --notification-endpoint ops@yourdomain.com
```

Copy the resulting `TopicArn` into the non-secret `SNS_TOPIC_ARN` environment variable on EC2.

---

## 10. Local Installation & Execution

```bash
cd furnishfusion
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

Open **http://127.0.0.1:5000** in your browser.

### Demo Accounts (Seeded in `instance/demo_data.json`)
| Role | Email | Password |
|---|---|---|
| **Customer** | `claire.bennett@example.com` | `Furnish@2026` |
| **Curator Admin** | `admin@furnishfusion.studio` | `Admin@2026` |

### Promo Codes
- `WELCOME10` — 10% off orders over `$500`
- `FURNISH15` — 15% off orders over `$1,800`
- `STUDIO20` — 20% off orders over `$4,000`

---

## 11. Environment Variable Configuration (Non-Secret)

| Variable | Default | Purpose |
|---|---|---|
| `FF_MODE` | `auto` | `auto`, `local`, or `aws` |
| `AWS_REGION` | `us-east-1` | Region for DynamoDB & SNS |
| `SNS_TOPIC_ARN` | *(empty)* | Target Amazon SNS Topic ARN |
| `DYNAMODB_*_TABLE` | `FurnishFusion_*` | Override any of the 8 DynamoDB table names |
| `SECRET_KEY` | dev default | Strong random Flask session signing key |
| `SESSION_COOKIE_SECURE` | `false` | Set `true` behind HTTPS/TLS on EC2 |
| `PORT` | `5000` | Server port |

See `.env.example` for the complete template.

---

## 12. AWS EC2 Deployment Steps

1. Launch an **Ubuntu 24.04 LTS** EC2 instance (`t3.small` or `t3.micro`).
2. Security Group inbound rules: allow **SSH (22)** from your IP, **HTTP (80)** / **HTTPS (443)** from `0.0.0.0/0` (and keep port `5000` internal behind Nginx).
3. Attach the **`FurnishFusionEC2Role`** IAM Instance Profile.
4. Connect via SSH and install dependencies:
   ```bash
   sudo apt-get update && sudo apt-get install -y python3-venv nginx git
   git clone <your-repo-url> /srv/furnishfusion
   cd /srv/furnishfusion
   python3 -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   ```
5. Create a systemd unit `/etc/systemd/system/furnishfusion.service`:
   ```ini
   [Unit]
   Description=FurnishFusion Flask Marketplace
   After=network.target

   [Service]
   User=ubuntu
   WorkingDirectory=/srv/furnishfusion
   EnvironmentFile=/srv/furnishfusion/.env
   ExecStart=/srv/furnishfusion/.venv/bin/gunicorn --workers 3 --bind 127.0.0.1:5000 app:app
   Restart=always

   [Install]
   WantedBy=multi-user.target
   ```
6. Start and enable the service:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now furnishfusion
   ```
7. Configure Nginx to proxy port `80` → `http://127.0.0.1:5000` (and enable TLS via Certbot).

---

## 13. Testing Instructions

Check health, catalog, cart, order placement, cancellation, admin CRUD, and SNS event logging:

```bash
curl http://127.0.0.1:5000/api/health
curl http://127.0.0.1:5000/api/products
```

Full end-to-end tests are verified locally in **Local Demo Mode** (`instance/demo_data.json`). **Note:** Real AWS DynamoDB/SNS calls require provisioning the tables, topic, and EC2 IAM Instance Profile in your own AWS account.
