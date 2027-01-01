# StockSculpt — Server

REST API for **StockSculpt**, an inventory management system for small shops.

| | |
|---|---|
| 🌐 Live API | https://stock-sculpt-server.vercel.app/api/ |
| 🖥️ Client | https://stocksculpt.web.app/ ([client repo](https://github.com/MdTanzil/stockSculpt-client)) |
| 🧱 Stack | Node.js · Express 4 · MongoDB (Mongoose) · JWT · Vercel |

## Getting started

```bash
npm install
# create .env with the variables below
npm start          # port 3000 · GET / returns "server alive"
```

| Variable | Required | Purpose |
|---|---|---|
| `MONGODB_URI` | ✅ | MongoDB connection string |
| `JWT_SECRET` | ✅ | Signs access tokens |
| `JWT_REFRESH_SECRET` | ✅ | Signs refresh tokens |
| `STRIPE_SECRET_KEY` | For payments | Without it, payment endpoints answer 503 |

> ⚠️ Keep `jsonwebtoken` on **9.0.3+** — older versions crash on Node 26
> (Vercel runs Node 26.x here).

## How it works

- **Auth** — Firebase proves who the user is in the client; this server
  mints its own JWT (`POST /api/auth/login`). Protected routes need
  `Authorization: Bearer <token>`.
- **Shop roles** — viewer (read-only) < staff (add/edit, no delete) <
  manager (all but staff/settings) < owner. Platform admins bypass shop checks.
- **Stock follows orders** — creating an order or POS sale decrements stock
  atomically; cancelling/deleting restores it; edits adjust by the difference.
  Batch-tracked products deduct earliest-expiry first (FEFO).
- **Loyalty points** — completed order with a phone earns 1 point per full
  100 paid; redeem 100 points for 75 off at POS; expire after 1 year;
  cancel/delete reverses both sides. Phones normalize to `01XXXXXXXXX`.
- **Plans** — Free $0/3 products · Starter $10/200 · Company $20/450 ·
  Enterprise $50/1,500 (yearly = 10× monthly). POS, barcode, reports,
  suppliers, purchase orders and staff roles need a paid plan
  (403 `PREMIUM_REQUIRED`); over-limit shops keep products but can't add.
  Expired plans get 5 grace days, then drop to Free (checked lazily on reads).
- **Audit log** — every shop mutation is recorded (who, what, before → after);
  append-only, filterable at `GET /api/shop/:id/audit-logs`.

## API reference

Base: `/api` · 🔒 = login required · 👑 = admin only

### Auth & users
| Method & path | Auth | Purpose |
|---|---|---|
| `POST /auth/login` · `/auth/logout` · `/auth/refresh` | – | Session |
| `GET /auth/db-test` | – | DB connectivity check |
| `POST /users` | – | Register (role always `user`) |
| `GET /users` · `GET/PUT/DELETE /users/:id` | 👑 | Manage users |

### Shop
| Method & path | Auth | Purpose |
|---|---|---|
| `GET /shop/user` | 🔒 | Caller's shop + their role |
| `POST /shop` | 🔒 | Create shop |
| `GET /shop/:id` | Team | Get shop |
| `PUT /shop/:id` | Owner | Update shop |
| `PUT /shop/:id/plan` | 👑 | Set plan + period (`interval` or `endDate`) |
| `DELETE /shop/:id` | Owner | Delete shop |
| `GET /shop/:id/products` · `/orders` | Team | Shop's products / orders |
| `GET /shop/:id/audit-logs` | Team | Audit log (`?entityType=&action=&actor=&from=&to=&page=&limit=`) |
| `GET /shop/:id/customers` | Team | Customers + points balance |
| `POST /shop/:id/customer` | Staff+ | Register customer (name + valid BD mobile) |
| `DELETE /shop/:id/customer/:customerId` | Manager+ | Remove registration |
| `GET /shop/:id/loyalty/:phone` | Team | Points balance + recent entries |
| `GET/POST /shop/:id/members` | Owner | List / add staff by email |
| `PUT/DELETE /shop/:id/members/:memberId` | Owner | Change role / remove staff |

Plan fields (`subscriptionPlan`, `planName`, period dates) can only change
via the plan endpoint or a successful payment — create/update strip them.

### Products
| Method & path | Auth | Purpose |
|---|---|---|
| `POST /products` | Staff+ | Create (plan limit enforced) |
| `POST /products/import` | Staff+ | CSV bulk import, ≤500 rows, per-row errors |
| `GET /products` · `GET /products/:id` | 🔒 | List / get |
| `GET /products/barcode/:code` | 🔒 | Find by barcode in caller's shop |
| `PUT /products/:id` | Staff+ | Update |
| `DELETE /products/:id` | Manager+ | Delete |
| `POST /products/:id/write-off-expired` | Manager+ | Remove expired batches + their stock (audit-logged) |
| `POST /send-email` | Admin | Notice email via Resend (needs `RESEND_API_KEY`) |
| `POST /upload/image` | Signed-in | Image upload proxy (needs `IMGBB_API_KEY`) |
| `GET/POST /expenses`, `PUT/DELETE /expenses/:id` | Staff+ / manager+ delete | Shop expense tracking |
| `PATCH /purchase-orders/:id/payment` | Staff+ | Record supplier payment (due tracking) |

Optional fields: `barcode` (unique per shop), `discountPrice` (< price),
`lowStockThreshold` (default 5), `batches` (`[{quantity, expiryDate}]` —
quantities sum to `stock`; empty list turns batch tracking off).
Invalid values → 400; empty values clear the field.

### Orders
| Method & path | Auth | Purpose |
|---|---|---|
| `POST /order` | Staff+ | Create order (stock checked + decremented) |
| `POST /order/pos` | Staff+ 💳 | Counter sale → completed order; accepts `pointsToRedeem` |
| `GET /order` · `GET /order/:id` | 🔒 | List / get |
| `PUT /order/:id` | Staff+ | Update (status, items, customer) |
| `DELETE /order/:id` | Manager+ | Delete (stock + points reversed) |

💳 = paid plan required. Totals are computed server-side from effective
(discount) prices; `createdBy`, `customerName`, `customerPhone` are recorded
on every order.

### Suppliers & purchase orders
| Method & path | Auth | Purpose |
|---|---|---|
| `POST /suppliers` · `PUT /suppliers/:id` | Staff+ | Create / update supplier |
| `GET /suppliers` · `GET /suppliers/:id` | 🔒 / Team | List / get |
| `DELETE /suppliers/:id` | Manager+ | Delete (blocked if POs reference it) |
| `POST /purchase-orders` | Staff+ | Create (draft/ordered; total server-side) |
| `GET /purchase-orders` · `GET /purchase-orders/:id` | 🔒 / Team | List / get |
| `PUT /purchase-orders/:id` | Staff+ | Edit draft/ordered PO |
| `POST /purchase-orders/:id/receive` | Staff+ | Receive → adds stock (dated batch if line has `expiryDate`) |
| `DELETE /purchase-orders/:id` | Manager+ | Delete (received POs can't be deleted) |

### Reports (paid plan, read-only, caller's shop)
| Method & path | Purpose |
|---|---|
| `GET /reports/summary` | Revenue, orders, units, stock value |
| `GET /reports/sales-by-product` · `-by-category` · `-by-month` | Sales breakdowns (`?from=&to=`) |
| `GET /reports/inventory` | Inventory valuation + stock status |

Sales count **completed orders only**. Summary/monthly revenue uses stored
order totals (exact); per-product/category uses current prices (approximate
if prices changed).

### Plans, payments, admin
| Method & path | Auth | Purpose |
|---|---|---|
| `GET /plans` | – | Active plans (seeded on first run) |
| `GET /plans/all` · `POST /plans` · `PUT/DELETE /plans/:id` | 👑 | Manage plans |
| `POST /create-payment-intent` | 🔒 | Stripe intent; price from DB, never the client |
| `POST /payments` | 🔒 | Verify + record payment, activate plan (idempotent) |
| `GET /admin/state` | 👑 | Platform stats |
| `/subscriptions` CRUD | – | Payment-history records (see limitations) |

## Deployment

Pushes to `main` deploy to **Vercel** automatically. Set the env vars above
in the Vercel project and keep the Node version on 26.x.

## Known limitations

- `/auth/login` trusts the client-sent email (Firebase ID token not verified
  server-side) — fix needs `firebase-admin` + service-account key in Vercel.
- `/subscriptions` routes are unauthenticated.
- No email service yet — staff invites and admin notices send no email;
  staff must already have an account.
- A user who is staff in several shops works in the first membership found.
- Some old ownership middlewares are dead files (role middleware replaced them).

## Project structure

```
config/       # CORS (web + desktop app origins)
controllers/  # auth, user, shop, member, product, order, customer,
              # loyalty, supplier, purchase order, report, admin
db/           # MongoDB connection + index creation
middlewares/  # JWT auth, admin role, shop roles, premium gate
model/        # User, Shop, ShopMember, Product, Order, Customer,
              # LoyaltyEntry, Supplier, PurchaseOrder, Plan, AuditLog
routes/       # Express routers under /api
utils/        # loyalty, batches, order stock, audit log, plan limits
index.js      # App entry (also the Vercel function)
```
