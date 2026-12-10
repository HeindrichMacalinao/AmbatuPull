# Hope, Inc. ERP — Modern Tech Stack & Deployment Guide

> **Mentor Feedback Refactor**:
> - **Backend**: Supabase & TypeScript / JavaScript
> - **Frontend**: Next.js (App Router + TypeScript + Tailwind CSS)
> - **Deployment**: Vercel

---

## 1. System Architecture

```
┌────────────────────────────────────────────────────────┐
│                   Vercel Deployment                    │
│                                                        │
│  ┌──────────────────────────────────────────────────┐  │
│  │             Next.js 16 (App Router)              │  │
│  │  - React 19 + TypeScript + Tailwind CSS          │  │
│  │  - Server Components & Server-Side Rendering     │  │
│  │  - Dynamic API Routes (/api/auth, /api/users)    │  │
│  └──────────────────────────┬───────────────────────┘  │
└─────────────────────────────┼──────────────────────────┘
                              │ HTTPS / REST / WebSockets
                              ▼
┌────────────────────────────────────────────────────────┐
│                    Supabase Cloud                      │
│                                                        │
│  - PostgreSQL 15 Relational Database                   │
│  - Lowercase ERP tables (customer, product, sales, etc.)│
│  - RBAC & User Management (app_user, role, rights)    │
│  - 36 Granular Seeded Rights Catalogue                 │
│  - Row-Level Security (RLS) & Audit Logging            │
└────────────────────────────────────────────────────────┘
```

---

## 2. Setting Up Supabase (Database & Backend)

### Step 1: Create a Free Project
1. Log in to [supabase.com](https://supabase.com) and click **New project**.
2. Set your **Project Name** (e.g., `hope-erp-staging`) and generate a secure **Database Password**.
3. Choose your region (e.g., `Singapore` or closest to your users).

### Step 2: Verify the Supabase schema
The application expects the deployed lowercase ERP relations and `is_deleted`
flags (for example, `customer(custno, custname, is_deleted)` and
`sales(transno, salesdate, is_deleted)`). The older foundational migration files
in this repository create quoted-uppercase tables with a different column
contract. Do not run those legacy migrations against an existing project or
assume they provision a compatible new project. Apply only migrations that have
been reviewed against the target project's schema and data.

For the sale soft-delete flow, apply the reviewed migrations
`20261210_019_crud_lifecycle_and_sale_numbers.sql` followed by
`20261210_020_allow_payment_deactivation_for_inactive_sale.sql`, then
`20261210_021_normalize_payment_receipt_number_case.sql`, and finally
`20261210_022_align_payment_lifecycle_with_lowercase_schema.sql`. Migration 021
renames the legacy `PAYMENT."orNo"` field to `PAYMENT."ORNo"` in place when
needed. Migration 022 moves any non-conflicting receipts from the quoted legacy
table to the lowercase `payment` table and updates the lowercase `salesdetail`
and `payment` rows together when soft-deleting a sale, preserving both the
receipt and sales-detail history. Migration 020
allows an existing payment to be deactivated even if its parent sale is already
inactive; inserting or reactivating a payment still requires an active sale and
continues to enforce the balance rules. Verify the table/column contract before
applying these migrations. Do not apply every file in `supabase/migrations/` to
an existing project as a batch.

### Step 3: Copy API Credentials
Go to **Project Settings** -> **API** and copy:
- **Project URL** (`NEXT_PUBLIC_SUPABASE_URL`)
- **anon / public key** (`NEXT_PUBLIC_SUPABASE_ANON_KEY`)
- **service_role key** (`SUPABASE_SERVICE_ROLE_KEY`)

From **Project Settings** -> **Database**, copy a direct or session-pooler
PostgreSQL connection URI into `DATABASE_URL`. Executive Reports uses this
connection for parameterized PostgreSQL queries; the other application data
paths use Supabase's PostgreSQL API. Configure both connection methods.

---

## 3. Running Locally

### Step 1: Setup Environment File
Copy `.env.example` to `.env.local`:
```bash
# Windows PowerShell
Copy-Item .env.example .env.local

# Linux / macOS / Bash
cp .env.example .env.local
```
Fill in the Supabase API keys and `DATABASE_URL` described above. Production
requires Supabase; SQLite is available only in local development and tests.

For offline development without Supabase, use the local SQLite fixtures. Do not
use that mode to validate production data or reports.

### Step 2: Start Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 4. Deploying to Vercel

### Option A: Via GitHub Integration (Recommended)
1. Commit and push the branch to your GitHub repository (`AmbatuPull`).
2. Go to [vercel.com](https://vercel.com) and click **Add New...** -> **Project**.
3. Import your GitHub repository (`AmbatuPull`).
4. In the **Environment Variables** section, add the required variables:

#### Required Production Environment Variables
| Variable | Value / Description | Example |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_APP_URL` | Deployed domain (NOT `localhost`) | `https://ambatupull-erp.vercel.app` |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase Project URL | `https://your-project.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase Anon Public Key | `eyJhbGciOi...` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Service Role Secret Key | `eyJhbGciOi...` |
| `SMTP_HOST` | Outgoing SMTP mail server | `smtp.gmail.com` |
| `SMTP_PORT` | SMTP port | `587` |
| `SMTP_SECURE` | TLS security flag (`false` for 587 STARTTLS, `true` for 465) | `false` |
| `SMTP_USER` | SMTP username / email | `your-email@gmail.com` |
| `SMTP_PASSWORD` | SMTP password / App Password | `abcd efgh ijkl mnop` |
| `SMTP_FROM` | Sender display header | `"Hope, Inc. ERP" <your-email@gmail.com>` |

#### Working Example: Gmail SMTP with Google App Password
1. In your Google Account: Navigate to **Security** -> **2-Step Verification** -> **App passwords**.
2. Create an App password (name it e.g. "Hope ERP Vercel"). Copy the generated 16-character code (e.g. `abcd efgh ijkl mnop`).
3. Set the following environment variables in Vercel:
   - `SMTP_HOST`: `smtp.gmail.com`
   - `SMTP_PORT`: `587`
   - `SMTP_SECURE`: `false`
   - `SMTP_USER`: `your-account@gmail.com`
   - `SMTP_PASSWORD`: `abcdefghijklmnop` (your 16-character App Password, without spaces)
   - `SMTP_FROM`: `"Hope, Inc. ERP" <your-account@gmail.com>`
   - `NEXT_PUBLIC_APP_URL`: `https://your-deployment-name.vercel.app` (your actual Vercel domain, without trailing slash)

> **Important**: Vercel loads environment variables at build/startup time. Whenever you add or update environment variables in the Vercel Dashboard (Settings -> Environment Variables), **you must trigger a manual redeploy** (Deployments -> click "..." on latest deployment -> Redeploy) or push a new commit for the changes to take effect.

5. Click **Deploy**. Vercel will automatically build and assign a production URL (e.g. `https://ambatupull-erp.vercel.app`).

### Option B: Via Vercel CLI
```bash
npm i -g vercel
vercel
```

---

## 5. Seed Accounts & Credentials

| Role | Email | Password | Granted Privileges |
| :--- | :--- | :--- | :--- |
| **Superadmin** | `superadmin@hope-erp.local` | `Admin@123456` | Full governance, all 36 granular rights, user blocking |
| **Admin** | `admin@hope-erp.local` | `Admin@123456` | Department administration & operations |
| **User** | `user@hope-erp.local` | `Admin@123456` | Standard end-user view |

---

## 6. Sprint 1 Safeguards Maintained
- **Last-Superadmin Lockout Protection**: The API blocks any attempt to block or deactivate the last active Superadmin in `/api/users/[id]/block`.
- **Granular 36-Rights Matrix**: Modal dialog allows dynamic granting/revoking of rights grouped by the 5 modules.
- **Salted Bcrypt Password Hashing**: Passwords stored as standard `$2a$12$...` hashes.

---

## 7. Email Delivery & OTP Authentication on Vercel

Hope, Inc. ERP enforces 6-digit One-Time Password (OTP) verification for both **Registration** and **Password Reset** requests.

### Why Were Emails Not Sending Previously on Vercel?
1. **Missing Email Transport**: Earlier commits had console-logging placeholders (`console.log('[auth] Password reset link...')`) without an active mail sender.
2. **Serverless Ephemerality**: Vercel serverless functions spin up and down across isolated lambda instances. Tokens stored only in local `/tmp/HopeERP.db` were lost between cold starts.

### The Solution:
- **PostgreSQL Persistence & Stateless HMAC Signatures**: OTP reset-token records are stored in Supabase PostgreSQL and validated with signed HMAC tokens (`SESSION_SECRET`), so they are not dependent on a serverless instance's local filesystem.
- **Universal Mailer Engine**: Built-in support for **Resend** (recommended for Vercel) and **Nodemailer SMTP** (Gmail, Brevo, SendGrid, Amazon SES, Outlook).

### How to Configure Email on Vercel (Choose Option A or Option B):

#### Option A: Resend (Recommended & Fastest for Vercel)
1. Sign up for free at [resend.com](https://resend.com) (includes 3,000 free emails/month).
2. Go to **API Keys** -> **Create API Key**.
3. In your Vercel Project -> **Settings** -> **Environment Variables**, add:
   - `RESEND_API_KEY`: `re_your_api_key_here`
   - `EMAIL_FROM`: `Hope ERP <onboarding@resend.dev>` (or your custom domain)
4. Redeploy or trigger a new build.

#### Option B: Standard SMTP (e.g. Gmail App Password or Brevo)
In your Vercel Project -> **Settings** -> **Environment Variables**, add:
- `SMTP_HOST`: `smtp.gmail.com` (or `smtp-relay.brevo.com`)
- `SMTP_PORT`: `587`
- `SMTP_USER`: `your-email@gmail.com`
- `SMTP_PASS`: `your-16-char-app-password`
- `SMTP_FROM`: `Hope ERP <your-email@gmail.com>`

*(Note: In development or if email credentials are not yet added in Vercel, the UI and API automatically provide a helper notice containing the verification code so evaluation and testing are never blocked).*

