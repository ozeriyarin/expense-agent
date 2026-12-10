/** Same schema for the local SQLite file and Turso (decision 2026-11-10). Applied with CREATE IF NOT EXISTS. */
export const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS imports (
    id INTEGER PRIMARY KEY,
    file_hash TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    source TEXT NOT NULL,
    account TEXT NOT NULL,
    rows INTEGER NOT NULL,
    imported_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY,
    txn_hash TEXT NOT NULL UNIQUE,
    import_id INTEGER REFERENCES imports(id),
    source TEXT NOT NULL,
    account TEXT NOT NULL,
    date TEXT NOT NULL,
    billing_date TEXT,
    merchant TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    original_amount REAL,
    original_currency TEXT,
    kind TEXT NOT NULL,
    reference TEXT,
    notes TEXT,
    provisional INTEGER NOT NULL DEFAULT 0,
    excluded INTEGER NOT NULL DEFAULT 0,
    excluded_reason TEXT,
    duplicate_group TEXT,
    category TEXT,
    subcategory TEXT,
    confidence REAL,
    categorized_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON transactions(merchant)`,
  `CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY,
    txn_id INTEGER NOT NULL REFERENCES transactions(id),
    type TEXT NOT NULL,
    text TEXT NOT NULL,
    options TEXT NOT NULL,
    answer TEXT,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    answered_at TEXT,
    UNIQUE (txn_id, type)
  )`,
  `CREATE TABLE IF NOT EXISTS call_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    step TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cost_usd REAL NOT NULL,
    latency_ms INTEGER NOT NULL
  )`,
  // Merchant rules (decision 2026-12-03): seeded once from the private CSV, then written by chat corrections.
  // Rules are never deleted; undo sets active = 0.
  `CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY,
    pattern TEXT NOT NULL DEFAULT '',
    amount REAL,
    txn_hash TEXT,
    category TEXT NOT NULL,
    subcategory TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    active INTEGER NOT NULL DEFAULT 1
  )`,
  // A chat action waiting for a button tap (confirm a row, pick a scope). The model never writes; a tap does.
  `CREATE TABLE IF NOT EXISTS chat_pending (
    id INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    done_at TEXT
  )`,
  // Where the monthly flow stopped for each month (spec v5-month): it resumes from here.
  `CREATE TABLE IF NOT EXISTS month_runs (
    month TEXT PRIMARY KEY,
    stage TEXT NOT NULL,
    review_path TEXT,
    summary TEXT,
    explained TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // A full block's question (decision 2026-12-06): which row the owner gives up, or which row takes the amounts.
  `CREATE TABLE IF NOT EXISTS month_slots (
    id INTEGER PRIMARY KEY,
    month TEXT NOT NULL,
    category TEXT NOT NULL,
    subcategory TEXT NOT NULL,
    total REAL NOT NULL,
    options TEXT NOT NULL,
    choice TEXT,
    answered_at TEXT,
    UNIQUE (month, category, subcategory)
  )`,
  // Short-lived chat memory per chat: the last spending question (for follow-ups) and an awaited typed amount.
  `CREATE TABLE IF NOT EXISTS chat_state (
    chat_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (chat_id, key)
  )`,
  // Owner-approved rows (spec v6-deploy D2): the eval set, the past-months lookup and the model's examples. One JSON
  // row each; the latest 12 months are live, older months stay with archived = 1, never deleted.
  `CREATE TABLE IF NOT EXISTS eval_rows (
    id INTEGER PRIMARY KEY,
    month TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    row TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS eval_rows_month ON eval_rows (month)",
  // Old row label -> the owner's current name, per category (seeded once from label-aliases.csv).
  `CREATE TABLE IF NOT EXISTS label_aliases (
    category TEXT NOT NULL,
    from_label TEXT NOT NULL,
    to_label TEXT NOT NULL,
    PRIMARY KEY (category, from_label)
  )`,
  // Labels made with ➕ before the month closes, so a restart keeps them in the menus (D10).
  `CREATE TABLE IF NOT EXISTS extra_labels (
    category TEXT NOT NULL,
    label TEXT NOT NULL,
    month TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (category, label, month)
  )`,
  // Monthly budgets per block ('' subcategory) or label; a change is a new row from a month on (spec v7 B1).
  `CREATE TABLE IF NOT EXISTS budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    subcategory TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL,
    from_month TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // One vector per owner-confirmed merchant and direction (spec v10 E2); `labels` > 1 means the merchant took several
  // labels (by amount), so a close match only hints and never files.
  `CREATE TABLE IF NOT EXISTS merchant_vectors (
    id INTEGER PRIMARY KEY,
    merchant TEXT NOT NULL,
    direction TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    subcategory TEXT NOT NULL,
    labels INTEGER NOT NULL,
    rows INTEGER NOT NULL,
    model TEXT NOT NULL,
    vec F32_BLOB(1024) NOT NULL,
    UNIQUE (merchant, direction)
  )`,
  "CREATE INDEX IF NOT EXISTS merchant_vectors_idx ON merchant_vectors (libsql_vector_idx(vec))",
  // Telegram update ids already handled; a re-sent update is dropped (D3).
  `CREATE TABLE IF NOT EXISTS tg_updates (
    update_id INTEGER PRIMARY KEY,
    received_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
];

/** Columns added to existing tables; openDb adds each once per database. */
export const ADDED_COLUMNS = [
  // The month sheet's cell edits, kept at review so ✓ applies them to the workbook as it is then (decision 2026-12-06).
  "ALTER TABLE month_runs ADD COLUMN edits TEXT",
  // The rows a settlement or same-payment answer changed, as they were, for ↩ ביטול (spec v11 S2).
  "ALTER TABLE questions ADD COLUMN before TEXT",
];
