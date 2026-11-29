import fs from 'fs';
import path from 'path';
import os from 'os';

// node:sqlite is a built-in Node.js module (stable since Node 22.5+/24). Electron
// 41 bundles Node 24, so this needs no native addon compilation — unlike
// better-sqlite3, which requires a C++ toolchain to rebuild against Electron's
// ABI and fails on machines without Visual Studio Build Tools installed.
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { FACE_DATA_VERSION } from './faceEngineVersion';
import type { Photo } from '../../types';

export const SCHEMA_VERSION = 2;

export function getGlobalUserDataDir(): string {
  if (process.env.GPHOTOS_TEST_DB_DIR) {
    return process.env.GPHOTOS_TEST_DB_DIR;
  }
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'));
    }
  } catch {}
  const base =
    process.env.APPDATA ||
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library/Application Support')
      : path.join(os.homedir(), '.config'));
  return path.join(base, 'gPhotos');
}

/**
 * Each library folder gets its own database file (mirroring the existing
 * `.gphotos_catalog` per-folder JSON catalog convention), so switching back to
 * a previously-opened library is an instant reconnect, not a rescan. When no
 * specific library folder is given (customDir), a single default database in
 * the app's userData directory is used.
 */
export function getDbPath(customDir?: string | null): string {
  if (customDir && fs.existsSync(customDir)) {
    return path.join(customDir, '.gphotos_catalog', 'gphotos.db');
  }
  return path.join(getGlobalUserDataDir(), 'gphotos.db');
}

// Cache of open connections keyed by resolved db file path, so flipping
// between a handful of recently-used libraries doesn't reopen/re-migrate a
// connection on every switch.
const openConnections = new Map<string, DatabaseSync>();
let activeDbPath: string | null = null;

/**
 * Points subsequent getDb() calls at the database for this library folder.
 *
 * Passing no directory (undefined/null) is a no-op once a library has
 * already been activated — it does NOT reset back to the global default.
 * This matters because several call sites (e.g. paginated catalog reads)
 * legitimately omit the directory to mean "whatever's currently active",
 * not "switch to no library" — treating an omitted directory as a reset
 * caused loading additional catalog pages to silently start reading from
 * the wrong (global, essentially photo-less) database after the first
 * page, since that call never re-specified the library folder. The global
 * default is only used the very first time this is called in the process
 * (before any library has been explicitly activated); callers that
 * genuinely need the global/cross-library database regardless of the
 * active library should use getGlobalDb() instead, which never touches
 * this pointer.
 */
export function setActiveLibrary(customDir?: string | null): void {
  if (!customDir) {
    if (activeDbPath === null) {
      activeDbPath = getDbPath(null);
    }
    return;
  }
  activeDbPath = getDbPath(customDir);
}

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS photos (
    id TEXT PRIMARY KEY,
    file_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    file_date TEXT,
    date_taken TEXT NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    day INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    is_virtual INTEGER NOT NULL DEFAULT 0,
    original_remote_path TEXT,
    storage_name TEXT,
    is_excluded INTEGER NOT NULL DEFAULT 0,
    face_scan_completed INTEGER NOT NULL DEFAULT 0,
    faces_locked INTEGER NOT NULL DEFAULT 0,
    sharpness_score REAL,
    rotation INTEGER,
    is_heic_rotated INTEGER NOT NULL DEFAULT 0,
    heic_rotation INTEGER,
    exif_json TEXT,
    location_json TEXT,
    thumbnail_cached_at TEXT,
    onedrive_released_at TEXT,
    original_mtime_ms INTEGER,
    is_video INTEGER NOT NULL DEFAULT 0,
    video_duration_sec REAL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_photos_date_taken ON photos(date_taken DESC)`,
  // Matches the (date_taken DESC, id DESC) ordering every whole-library reader uses, so keyset
  // pagination and the catalog summary window functions stream from the index without sorting.
  `CREATE INDEX IF NOT EXISTS idx_photos_date_taken_id ON photos(date_taken DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_photos_year_month ON photos(year, month)`,
  `CREATE INDEX IF NOT EXISTS idx_photos_storage_name ON photos(storage_name)`,
  `CREATE INDEX IF NOT EXISTS idx_photos_original_remote_path ON photos(original_remote_path)`,

  `CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cover_face_id TEXT,
    cover_photo_id TEXT,
    face_count INTEGER NOT NULL DEFAULT 0,
    photo_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS faces (
    id TEXT PRIMARY KEY,
    photo_id TEXT NOT NULL,
    person_id TEXT,
    box_x REAL,
    box_y REAL,
    box_width REAL,
    box_height REAL,
    image_width REAL,
    image_height REAL,
    descriptor_json TEXT,
    confidence REAL,
    is_confirmed INTEGER NOT NULL DEFAULT 0,
    is_manual INTEGER NOT NULL DEFAULT 0,
    age REAL,
    gender TEXT,
    gender_probability REAL,
    expressions_json TEXT,
    dominant_expression TEXT,
    detector_version TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_faces_photo_id ON faces(photo_id)`,
  `CREATE INDEX IF NOT EXISTS idx_faces_person_id ON faces(person_id)`,

  `CREATE TABLE IF NOT EXISTS albums (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    cover_photo_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    event_date TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS album_photos (
    album_id TEXT NOT NULL,
    photo_id TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (album_id, photo_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_album_photos_album ON album_photos(album_id, position)`,

  `CREATE TABLE IF NOT EXISTS virtual_storages (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    network_source_path TEXT,
    local_mirror_root TEXT,
    last_synced TEXT,
    total_items INTEGER,
    total_size_saved INTEGER,
    newly_added INTEGER,
    delay_between_photos_sec REAL,
    bandwidth_limit_mbps REAL,
    storage_type TEXT NOT NULL DEFAULT 'plain',
    inventory_status TEXT NOT NULL DEFAULT 'not_started',
    inventory_total_files INTEGER NOT NULL DEFAULT 0,
    inventory_completed_at TEXT,
    inventory_error TEXT,
    last_reachable_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  )`,

  // Smart Flows' shared per-photo "what does the AI think this photo is" cache/RAG index (see
  // photoContentCache.ts): a caption + tags + embedding, plus exact verdicts already given for
  // specific flow descriptions, kept once per photo — reused by every flow, not just the one that
  // first asked — so classifying against a NEW flow rarely needs another vision API call.
  `CREATE TABLE IF NOT EXISTS photo_content (
    photo_id TEXT PRIMARY KEY,
    caption TEXT,
    tags_json TEXT,
    embedding_json TEXT,
    verdicts_json TEXT,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
  )`,
];

/**
 * Adds a column to an already-existing table if it's missing. `CREATE TABLE
 * IF NOT EXISTS` only applies to brand-new databases — every database
 * created before a column was added to SCHEMA_STATEMENTS needs this to
 * actually gain that column, since SQLite has no "ADD COLUMN IF NOT EXISTS".
 */
function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!existing.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** Drops a column if the table has it. Safe no-op on older SQLite builds that don't support DROP COLUMN. */
function dropColumnIfExists(db: DatabaseSync, table: string, column: string): void {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (existing.some((c) => c.name === column)) {
    try {
      db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    } catch {
      // Older SQLite without DROP COLUMN support — leave the unused column in place.
    }
  }
}

function getMetaValue(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

function setMetaValue(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

/**
 * One-time reset of face/person data whenever the detection engine changes
 * in a way that makes previously-stored descriptors incomparable to newly
 * produced ones (see docs/PIPELINE_REDESIGN_DEV_DOC.md decision #3 — the
 * face-api.js -> ONNX/ArcFace engine switch is exactly such a change).
 * Gated per-database via a stored 'face_data_version' meta value, so each
 * library's database resets itself exactly once, whenever it's next opened
 * after an engine change — no need to enumerate every library folder on
 * disk up front. A no-op on an empty/new database (nothing to lose).
 */
// Bumped by every writer of the faces/people tables (see libraryRepository.ts).
// A long-lived in-memory copy of those tables (pipelineOrchestrator's shared
// face cluster cache) is only reusable while this hasn't moved since it was
// built — so it can never serve stale data after an unrelated edit/reset.
let facesPeopleRevision = 0;
export function bumpFacesPeopleRevision(): void {
  facesPeopleRevision++;
}
export function getFacesPeopleRevision(): number {
  return facesPeopleRevision;
}

function resetFaceDataIfEngineChanged(db: DatabaseSync): void {
  const storedVersion = getMetaValue(db, 'face_data_version');
  if (storedVersion === FACE_DATA_VERSION) return;

  bumpFacesPeopleRevision();
  db.exec('DELETE FROM faces');
  db.exec('DELETE FROM people');
  db.exec('UPDATE photos SET face_scan_completed = 0, faces_locked = 0');
  setMetaValue(db, 'face_data_version', FACE_DATA_VERSION);
}

function applySchema(db: DatabaseSync): void {
  // Wait (up to 5s) instead of failing immediately with SQLITE_BUSY if another
  // connection/process (backup reader, a second instance) briefly holds a lock.
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
  // Without a limit SQLite never shrinks the -wal file: after heavy writes
  // (face scans, full-library saves) the real databases carried 360-400MB of
  // dead WAL each. 64MB caps it once a checkpoint fully resets the log.
  db.exec('PRAGMA journal_size_limit = 67108864');
  db.exec('PRAGMA foreign_keys = ON');
  for (const stmt of SCHEMA_STATEMENTS) {
    db.exec(stmt);
  }
  // Columns added after a table's original CREATE TABLE IF NOT EXISTS need
  // an explicit ALTER for databases created before they existed.
  // Album chapters (a JSON array) and the chapter last added to — before these columns existed, chapters lived only in memory.
  ensureColumn(db, 'albums', 'chapters_json', 'TEXT');
  ensureColumn(db, 'albums', 'last_used_chapter_id', 'TEXT');
  ensureColumn(db, 'photos', 'faces_locked', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'photos', 'thumbnail_cached_at', 'TEXT');
  ensureColumn(db, 'photos', 'onedrive_released_at', 'TEXT');
  ensureColumn(db, 'faces', 'detector_version', 'TEXT');
  ensureColumn(db, 'people', 'is_hidden', 'INTEGER NOT NULL DEFAULT 0');
  // JSON array of person ids the user rejected for this face (see DetectedFace.rejectedPersonIds).
  ensureColumn(db, 'faces', 'rejected_person_ids', 'TEXT');
  ensureColumn(db, 'virtual_storages', 'storage_type', `TEXT NOT NULL DEFAULT 'plain'`);
  ensureColumn(db, 'virtual_storages', 'inventory_status', `TEXT NOT NULL DEFAULT 'not_started'`);
  ensureColumn(db, 'virtual_storages', 'inventory_total_files', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'virtual_storages', 'inventory_completed_at', 'TEXT');
  ensureColumn(db, 'virtual_storages', 'inventory_error', 'TEXT');
  ensureColumn(db, 'virtual_storages', 'last_reachable_at', 'TEXT');
  ensureColumn(db, 'photos', 'original_mtime_ms', 'INTEGER');
  ensureColumn(db, 'photos', 'is_video', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'photos', 'video_duration_sec', 'REAL');
  dropColumnIfExists(db, 'photos', 'faces_manually_verified');

  resetFaceDataIfEngineChanged(db);

  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version') as
    | { value: string }
    | undefined;
  if (!row) {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION));
  } else {
    setMetaValue(db, 'schema_version', String(SCHEMA_VERSION));
  }
}

// Caps how many library connections stay open at once — "a handful of recently-used libraries"
// (see openConnections' own comment), not every library ever opened this session. Each open
// connection also keeps that library's ~100MB+ shared face-cluster cache alive (keyed off the
// DatabaseSync object itself, see pipelineOrchestrator.ts's sharedFaceClusterCaches WeakMap), so
// never evicting here meant switching through N libraries in one session held N of those caches
// forever. Map iteration order is insertion order, and openConnection() below re-inserts an
// existing entry on access, so the Map's own key order already IS least-recently-used-first.
const MAX_OPEN_LIBRARY_CONNECTIONS = 3;

// A connection used within this window is never closed by eviction: long async work (a storage sync's
// per-photo face step awaiting a model load / OneDrive read) holds the handle across awaits, and closing
// it under them surfaces as "database is not open" on the next write. Eviction is retried on every open,
// so the cap is soft, not broken.
let EVICTION_GRACE_MS = 3 * 60_000;
/** Test-only: shrink/restore the in-use grace window. */
export function setEvictionGraceMsForTests(ms: number): void { EVICTION_GRACE_MS = ms; }
const lastUsedAt = new Map<string, number>();

function evictLeastRecentlyUsedConnections(): void {
  while (openConnections.size > MAX_OPEN_LIBRARY_CONNECTIONS) {
    const victim = [...openConnections.keys()].find((k) => k !== activeDbPath && Date.now() - (lastUsedAt.get(k) ?? 0) > EVICTION_GRACE_MS);
    if (!victim) break; // everything left is the active library — nothing safe to evict
    try {
      openConnections.get(victim)?.close();
    } catch {}
    openConnections.delete(victim);
  }
}

function openConnection(dbPath: string): DatabaseSync {
  lastUsedAt.set(dbPath, Date.now());
  const existing = openConnections.get(dbPath);
  if (existing) {
    // Re-insert to move this key to the end (most-recently-used) — see MAX_OPEN_LIBRARY_CONNECTIONS.
    openConnections.delete(dbPath);
    openConnections.set(dbPath, existing);
    return existing;
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  applySchema(db);
  openConnections.set(dbPath, db);
  evictLeastRecentlyUsedConnections();
  return db;
}

/**
 * Returns the connection for the currently active library (see
 * setActiveLibrary), opening and schema-migrating it on first access. Falls
 * back to the default (non-library-scoped) database if no library is active
 * yet, e.g. before the user has opened any folder. Holds photos/faces/albums
 * for whichever library folder is currently open.
 */
export function getDb(): DatabaseSync {
  const dbPath = activeDbPath || getDbPath(null);
  return openConnection(dbPath);
}

/**
 * Returns the single, library-independent database that holds People
 * identities (and other cross-library settings like recentLibraries) — people
 * a user has named must stay recognizable/reusable across every library
 * folder they open, not be scoped to just one of them.
 */
export function getGlobalDb(): DatabaseSync {
  return openConnection(getDbPath(null));
}

/**
 * Opens (or reuses) the connection for a specific library folder's own
 * catalog database, without touching which library is currently "active" —
 * for read-only cross-library queries like a storage card's stats, which
 * need one specific library's data regardless of what the user has open in
 * the main gallery right now.
 */
export function getDbForLibraryPath(libraryDir: string): DatabaseSync {
  return openConnection(getDbPath(libraryDir));
}

/**
 * Resolves the SAME database a virtual photo's own storage sync/browsing
 * reads from, without depending on the ambient "active library" pointer
 * (getDb()'s default) — that pointer is a single mutable value shared across
 * the whole main process, and can legitimately point somewhere else than
 * whatever library the renderer happens to be showing right now (browsing a
 * different storage earlier in the session, a concurrent background daemon
 * cycle, etc). Found causing a real, confusing bug: a per-photo action would
 * detect/persist correctly, but a later, unrelated write through this same
 * ambient default (e.g. the renderer's periodic debounced "save all current
 * photos" autosave, upsertPhotos in libraryRepository.ts) would silently
 * land in — or overwrite via — a different database than the one just
 * written to, making the correct write vanish from the storage it actually
 * belongs to.
 *
 * Derived directly from the photo's own local thumbnail path
 * (<mirrorRoot>\<storageName>\...\file) plus its storageName, so it's
 * correct regardless of which library happens to be "active" right now and
 * regardless of which subfolder within the storage the photo lives in — no
 * dependency on VirtualStorageConfig.localMirrorRoot being passed around.
 * Falls back to getDb() for a non-virtual (local library) photo.
 */
export function resolveDbForPhoto(photo: Photo): DatabaseSync {
  if (photo.isVirtual && photo.storageName && photo.filePath) {
    const segments = photo.filePath.split(/[\\/]+/);
    const idx = segments.findIndex((s) => s.toLowerCase() === photo.storageName!.toLowerCase());
    if (idx !== -1) {
      const mirrorFolder = segments.slice(0, idx + 1).join(path.sep);
      return getDbForLibraryPath(mirrorFolder);
    }
  }
  return getDb();
}

/** Test-only: closes all open connections and clears the active-library pointer. */
export function resetDbForTests(): void {
  for (const db of openConnections.values()) {
    try {
      db.close();
    } catch {}
  }
  openConnections.clear();
  activeDbPath = null;
}

/** Closes every open library connection (e.g. on app quit). */
export function closeDb(): void {
  resetDbForTests();
}

/** Test-only: how many library connections are currently cached open (see MAX_OPEN_LIBRARY_CONNECTIONS). */
export function getOpenConnectionCountForTests(): number {
  return openConnections.size;
}

/** Closes and forgets one library's connection without touching others, e.g. after deleting that library. */
export function closeLibraryConnection(customDir?: string | null): void {
  const dbPath = getDbPath(customDir);
  const db = openConnections.get(dbPath);
  if (db) {
    try {
      db.close();
    } catch {}
    openConnections.delete(dbPath);
  }
  if (activeDbPath === dbPath) {
    activeDbPath = null;
  }
}

const transactionDepthByDb = new WeakMap<DatabaseSync, number>();

/**
 * Runs fn atomically against the given database (the active per-library
 * database by default; pass getGlobalDb() to target the People database
 * instead). Safe to call from inside another runInTransaction() on the SAME
 * database — SQLite doesn't support nested BEGIN/COMMIT, so nested calls use
 * a SAVEPOINT instead, keeping the call chain composable and atomic as one
 * unit. Transactions on different databases (e.g. per-library vs global) are
 * independent of each other and may be nested/interleaved freely.
 */
export function runInTransaction<T>(fn: () => T, db: DatabaseSync = getDb()): T {
  const depth = transactionDepthByDb.get(db) ?? 0;
  transactionDepthByDb.set(db, depth + 1);
  const savepointName = `sp_${depth}`;
  try {
    if (depth === 0) {
      db.exec('BEGIN');
    } else {
      db.exec(`SAVEPOINT ${savepointName}`);
    }
    const result = fn();
    if (depth === 0) {
      db.exec('COMMIT');
    } else {
      db.exec(`RELEASE ${savepointName}`);
    }
    return result;
  } catch (err) {
    try {
      if (depth === 0) {
        db.exec('ROLLBACK');
      } else {
        db.exec(`ROLLBACK TO ${savepointName}`);
      }
    } catch {}
    throw err;
  } finally {
    transactionDepthByDb.set(db, depth);
  }
}

export type { DatabaseSync, StatementSync };
