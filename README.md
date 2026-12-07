# Tinder-For-Pets
# PawMatch — Tinder for Pets (Pet Matching & Adoption System)

A complete **Database Management System (DBMS)** project and interactive full-stack web application built with **Node.js (v22 built-in `node:sqlite`)** and standard **SQLite / MySQL / PostgreSQL** scripts.

## Project Structure

```text
DBMS/
├── docs/
│   └── DBMS_REPORT.md              # ER diagram (Mermaid), 1NF->BCNF proof, triggers & views
├── sql/
│   ├── sqlite/
│   │   ├── 01_schema.sql           # 11 normalized tables, indexes, triggers & views
│   │   ├── 02_seed.sql             # Sample users, shelters, breeds, 16 pets, medical & adoption data
│   │   └── 03_queries.sql          # 10 analytical & operational SQL queries (CTEs, window fns, joins)
│   ├── mysql/
│   │   └── schema_and_seed.sql     # MySQL 8.x DDL, trigger, stored procedure & views
│   └── postgres/
│       └── schema_and_seed.sql     # PostgreSQL DDL, trigger function & views
├── src/
│   ├── db.js                       # SQLite initializer, compatibility scorer & query helpers
│   └── server.js                   # Zero-dependency Node.js REST API + static file server
├── public/
│   ├── index.html                  # Tinder-style Pet Matching & Adoption UI + DBMS Explorer
│   ├── styles.css                  # Responsive UI styling
│   ├── app.js                      # Frontend logic (Swipe Deck, Chat, Applications, Shelter Portal, SQL Runner)
│   └── assets/pets/                # Custom SVG pet portraits (zero external dependency)
├── data/
│   └── pawmatch.db                 # Auto-created & seeded SQLite database on first start
└── package.json
```

## Quick Start (Zero External Dependencies)

Requires **Node.js v22+** (already includes `node:sqlite`).

```powershell
node src/server.js
```

Then open **http://localhost:3000** in your browser.

## Key Features

- **Tinder-Style Discover Deck**: Swipe left (Pass), right (Like), or star (Super-Like with an expression-of-interest note). Compatibility scores (0–100%) are computed dynamically from user preferences and pet breed attributes.
- **Instant & Shelter-Approved Matching**: Verified auto-match shelters create an instant match on like/super-like; manual-review owners/shelters can approve incoming likes from the Shelter Portal.
- **Persistent Match Chat**: Communicate directly with shelters or individual owners inside each match thread (`messages` table).
- **Adoption Workflow & Automatic Triggers**: Submit adoption applications, move them through `pending -> under_review -> approved -> completed`, and let database triggers automatically mark the pet `adopted` and close competing matches.
- **Medical Records & Post-Adoption Reviews**: Inspect full veterinary checkup records for every pet and submit 1–5 star reviews on completed adoptions.
- **Built-in DBMS SQL Explorer**: Browse all 11 SQLite tables live and run read-only `SELECT` queries (or preset analytical queries from `03_queries.sql`) directly from the UI.
