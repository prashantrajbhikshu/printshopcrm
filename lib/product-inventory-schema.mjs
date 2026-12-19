/**
 * Additive schema for shop-owned product inventory and catalog mockup photos.
 *
 * This module deliberately has no imports from db.mjs: initSuppliers() runs for every tenant
 * after initDb(), and keeping the schema helper independent avoids a module cycle during boot.
 * Existing garment rows are retained; NULL stock means "not recorded yet" and is read as zero
 * by the inventory helpers until the shop enters or receives stock.
 */
export function initProductInventorySchema(db) {
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
  const add = (table, column, declaration) => {
    if (!columns(table).includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`)
  }

  add('garments', 'selling_price', 'REAL')
  add('garments', 'mockup_picture', 'TEXT')
  add('garments', 'mockup_picture_name', 'TEXT')

  // The media row outlives a catalog row. An old estimate/job keeps its picture filename in its
  // snapshot, so replacing or deleting a product must not break that historical mockup source.
  db.exec(`CREATE TABLE IF NOT EXISTS product_media (
    id INTEGER PRIMARY KEY,
    garment_id INTEGER REFERENCES garments(id) ON DELETE SET NULL,
    filename TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_product_media_garment ON product_media(garment_id,id);

  -- A product can be bought from several vendors at different prices. Exactly one preferred
  -- vendor supplies the effective cost for new orders; old order snapshots keep their own vendor.
  CREATE TABLE IF NOT EXISTS product_vendors (
    id INTEGER PRIMARY KEY,
    garment_id INTEGER NOT NULL REFERENCES garments(id) ON DELETE CASCADE,
    vendor_name TEXT NOT NULL,
    vendor_sku TEXT NOT NULL DEFAULT '',
    cost_price REAL NOT NULL,
    is_preferred INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_product_vendors_garment ON product_vendors(garment_id,id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_product_vendors_preferred ON product_vendors(garment_id) WHERE is_preferred=1;

  -- Every on-hand change is appended. The allocation table below is the idempotency latch for
  -- job completion; this ledger is the human/audit answer for where a stock number came from.
  CREATE TABLE IF NOT EXISTS product_stock_movements (
    id INTEGER PRIMARY KEY,
    garment_id INTEGER NOT NULL REFERENCES garments(id) ON DELETE RESTRICT,
    delta INTEGER NOT NULL,
    quantity_before INTEGER NOT NULL,
    quantity_after INTEGER NOT NULL,
    reason TEXT NOT NULL,
    reference TEXT,
    job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
    actor TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_stock_movements_garment ON product_stock_movements(garment_id,id);
  CREATE INDEX IF NOT EXISTS idx_stock_movements_job ON product_stock_movements(job_id,id);

  -- One current allocation per job/product. Re-saving a completed job compares the desired
  -- quantity with this row and writes only the difference, rather than deducting again.
  CREATE TABLE IF NOT EXISTS job_stock_allocations (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    garment_id INTEGER NOT NULL REFERENCES garments(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (job_id, garment_id)
  );
  CREATE INDEX IF NOT EXISTS idx_job_stock_allocations_garment ON job_stock_allocations(garment_id,job_id);`)
  // Deleted gallery images stay as owned upload records so old order snapshots keep working.
  add('product_media', 'deleted_at', 'TEXT')
}
