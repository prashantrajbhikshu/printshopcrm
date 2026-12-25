/**
 * Waste & damage: one row per report, whether it was raised on a job or typed into the tab.
 *
 * Names are stored as text beside their ids. Jobs can be deleted, machines renamed and people
 * removed, and none of that may rewrite or erase what the shop lost. The unit costs and
 * loss_amount are empty until a manager approves the report: a pending report is not a loss yet.
 * `quantity` is the text that was typed; `pieces` is the count read from it, and does the sums.
 */
export function initWasteSchema(db) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS waste_entries(
  id INTEGER PRIMARY KEY,
  request_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  occurred_at TEXT NOT NULL,
  job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  job_number TEXT NOT NULL DEFAULT '',
  machine_id INTEGER,
  machine_name TEXT NOT NULL DEFAULT '',
  decoration TEXT NOT NULL DEFAULT '',
  decoration_subtype TEXT NOT NULL DEFAULT '',
  garment_id INTEGER,
  product_name TEXT NOT NULL DEFAULT '',
  quantity TEXT NOT NULL,
  pieces INTEGER NOT NULL,
  reason TEXT NOT NULL,
  member_id INTEGER,
  member_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  photo TEXT,
  photo_name TEXT,
  unit_product_cost REAL,
  unit_material_cost REAL,
  unit_machine_cost REAL,
  unit_labor_cost REAL,
  loss_amount REAL,
  stock_garment_id INTEGER,
  stock_quantity INTEGER NOT NULL DEFAULT 0,
  reported_by TEXT NOT NULL DEFAULT '',
  reported_by_id INTEGER,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_waste_entries_occurred ON waste_entries(occurred_at);
 CREATE INDEX IF NOT EXISTS idx_waste_entries_status ON waste_entries(status,id);
 CREATE INDEX IF NOT EXISTS idx_waste_entries_job ON waste_entries(job_id);
 CREATE INDEX IF NOT EXISTS idx_waste_entries_photo ON waste_entries(photo);
 CREATE TABLE IF NOT EXISTS waste_events(id INTEGER PRIMARY KEY,entry_id INTEGER NOT NULL REFERENCES waste_entries(id) ON DELETE CASCADE,actor TEXT NOT NULL,action TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_waste_events_entry ON waste_events(entry_id);
`)
}
