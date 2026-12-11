# Hope, Inc. ERP (`AmbatuPull`)

[![Tech Stack: Next.js + Supabase + Vercel](https://img.shields.io/badge/Stack-Next.js%20%7C%20Supabase%20%7C%20Vercel-blue.svg)](docs/SUPABASE_VERCEL_DEPLOYMENT.md)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18.0.0-green.svg)](package.json)

**Hope, Inc. ERP** is a full-stack, web-based Enterprise Resource Planning (ERP) platform built to manage core business operations from a single, secure, auditable workspace. It unifies user administration, customer and product management, chronological price history, human resources, sales transactions, payment tracking, and executive business intelligence reporting under strict role-based access control (RBAC).

---

## What the Project Is About

The platform is designed around six integrated ERP modules delivered across four structured sprints:

1. **User Management & Authentication (Sprint 1)**
   - Self-service registration with admin approval workflow, salted password hashing (`bcryptjs`), password reset tokens, account blocking, and a **last-superadmin safeguard**.
   - Three-tier role hierarchy (**Superadmin**, **Admin**, **User**) with **36 granular action-level rights** enforced on both the UI and server API routes.
2. **Customers & Products with Price History (Sprint 2)**
   - Full CRUD with live search, soft-delete (`status = 'Inactive'`), admin restore, and `stamp` audit metadata.
   - Parent-child **Price History** (`price_hist`) supporting chronological effective-date lookups.
3. **Human Resources (Sprint 3)**
   - Employee, Department, Job, and Job History management with **RA 10173 (Data Privacy Act)** salary masking and role-restricted access.
4. **Sales, Payments & Executive BI Reports (Sprint 4)**
   - Master-detail Sales orders with automatic historical price resolution (`effDate <= salesDate`).
   - Payment recording with atomic balance calculation (`Unpaid` → `Partial` → `Paid`).
   - **7 Executive BI Reports** with print/PDF and CSV export, plus a **Superadmin Audit Log Viewer**.

---

## Who Created the System

Hope, Inc. ERP was designed, engineered, and tested by a five-person cross-functional team:

| Role | Name | GitHub |
| :--- | :--- | :--- |
| **Scrum Master** | Heindrich Himmler Macalinao | [@HeindrichMacalinao](https://github.com/HeindrichMacalinao) |
| **DevSecOps / DBA** | Chrollofuru | [@Chrollofuru](https://github.com/Chrollofuru) |
| **Backend Developer** | Tysennn | [@Tysennn](https://github.com/Tysennn) |
| **UI/UX Developer** | Alex Gavarra | [@AlexGavarra](https://github.com/AlexGavarra) |
| **Test Engineer** | Ythan Orogo | [@YthanOrogo](https://github.com/YthanOrogo) |

---

## Technology Stack

- **Frontend:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS, `lucide-react`
- **Backend / API:** Next.js TypeScript Route Handlers (supported application runtime); `src/server.js` is a legacy Express API using a separate schema
- **Cloud Database & Auth:** Supabase PostgreSQL, Auth, and Row-Level Security (RLS)
- **Production Database:** Supabase PostgreSQL; production startup rejects SQLite
- **Local Database Tooling:** SQLite (`better-sqlite3`) for development and test fixtures only
- **Email / Recovery:** Nodemailer (SMTP) with development fallback link logging
- **Deployment:** Vercel (`vercel.json`)
- **Runtime:** Node.js 18+ and Python 3 (for verification & regression suites)

---

## Project Structure

```text
AmbatuPull/
├── .github/                  # Issue templates, PR template, and CI workflows
├── db/                       # Database seeds and verification scripts
├── docs/                     # Architecture, setup, sprint logs, UI wireframes, and QA reports
│   ├── database/             # Performance & tuning documentation
│   ├── sprints/              # Sprint planning, mid-checks, velocity, retros, release checklists
│   ├── testing/              # Permission matrices, SQL test scripts, and QA sign-offs
│   └── ui/                   # Wireframes and usability audits
├── migrations/               # Numbered SQL up/down migrations (001–007+)
├── public/                   # Static assets
├── scripts/                  # Migration runner (scripts/migrate/), SQLite audit & seed utilities
├── src/
│   ├── app/                  # Next.js App Router pages and API route handlers
│   ├── components/           # Reusable React UI components
│   ├── config/               # Application configuration
│   ├── controllers/          # Express route controllers
│   ├── db/                   # Database connection helpers
│   ├── lib/                  # Shared utilities, auth, and RBAC helpers
│   ├── middleware/           # Auth and permission enforcement middleware
│   ├── models/               # Data access models
│   ├── routes/               # Express API routes
│   ├── services/             # Business logic services
│   └── types/                # TypeScript type definitions
├── supabase/                 # Supabase migrations and verification scripts
├── tests/                    # Node.js (`node --test`) and Python verification/regression suites
├── .env.example              # Environment variable template
├── package.json              # Scripts and dependencies
└── vercel.json               # Vercel deployment configuration
```

---

## Installation & Local Setup

### Prerequisites
- **Node.js** `>= 18.0.0` (includes `npm`)
- **Python 3** (optional, for running the Python verification and regression suites)
- **Git**

### 1. Clone the Repository
```bash
git clone https://github.com/HeindrichMacalinao/AmbatuPull.git
cd AmbatuPull
```

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env.local` and fill in your Supabase and database credentials:

```bash
# macOS / Linux / Git Bash
cp .env.example .env.local

# Windows PowerShell
Copy-Item .env.example .env.local
```

Key variables:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `DATABASE_URL`
- *(Optional for email password resets)* `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`

`DATABASE_URL` is used by Executive Reports for direct PostgreSQL queries; the
other application data paths use Supabase's PostgreSQL API. Both must be
configured for a complete deployment. Never commit `.env.local` or production
credentials. When SMTP is omitted in development, password-reset links are
logged locally for testing.

### 4. Initialize the Local Database
The local SQLite migration runner is for development and test isolation only.
It does not provision or update Supabase:

```bash
npm run db:setup
```

Other useful database commands:
```bash
npm run db:status   # Check applied/pending migrations
npm run db:reset    # Reset and re-run all migrations
```

### 5. Run the Development Server
```bash
# Next.js full-stack app (default)
npm run dev

# Legacy Express backend (not the supported Supabase application runtime)
npm run dev:express
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Testing & Verification

Run the full test suite or targeted module suites:

```bash
# Full verification & Node test suite
npm test

# Targeted Node.js test suites
npm run test:auth
npm run test:user-management
npm run test:permission-matrix
npm run test:customer
npm run test:smoke

# Python regression suite
npm run test:regression
```

---

## Key Documentation

- [Roadmap](docs/ROADMAP.md)
- [Database Setup](docs/DATABASE_SETUP.md)
- [Email Auth Setup](docs/EMAIL_AUTH_SETUP.md)
- [Supabase & Vercel Deployment](docs/SUPABASE_VERCEL_DEPLOYMENT.md)
- [Git Workflow](docs/GIT_WORKFLOW.md) & [Definition of Done](docs/DEFINITION_OF_DONE.md)
