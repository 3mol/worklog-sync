import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RawAppSettings } from '../config.js';

export type TimelineStatus = 'draft' | 'reported' | 'ignored';

export interface TimelineItem {
  id: number;
  date: string;
  startTime: string;
  endTime: string;
  project: string;
  touchedProjects: string[];
  title: string;
  summary: string;
  category: string;
  source: string;
  status: TimelineStatus;
  selected: boolean;
  feishuRecordId: string | null;
  rawCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface NewTimelineItem {
  date: string;
  startTime: string;
  endTime: string;
  project: string;
  touchedProjects: string[];
  title: string;
  summary: string;
  category: string;
  source: string;
  selected: boolean;
  rawCount: number;
}

export interface UpdateTimelinePatch {
  date?: string;
  startTime?: string;
  endTime?: string;
  project?: string;
  title?: string;
  summary?: string;
  category?: string;
  selected?: boolean;
  status?: TimelineStatus;
}

export interface RawActivityRecord {
  id: number;
  source: string;
  sessionId: string;
  project: string;
  touchedProjects: string[];
  timestamp: number;
  date: string;
  time: string;
  userPrompt: string;
}

export interface NewRawActivityRecord {
  source: string;
  sessionId: string;
  project: string;
  touchedProjects?: string[];
  timestamp: number;
  userPrompt: string;
}

interface TimelineRow {
  id: number;
  date: string;
  start_time: string;
  end_time: string;
  project: string;
  touched_projects: string | null;
  title: string;
  summary: string;
  category: string;
  source: string;
  status: string;
  selected: number;
  feishu_record_id: string | null;
  raw_count: number;
  created_at: number;
  updated_at: number;
}

function parseTouchedProjects(raw: string | null | undefined, fallbackProject: string): string[] {
  if (!raw) return [fallbackProject];
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr) && arr.length > 0) {
      return arr.filter((x): x is string => typeof x === 'string' && x.length > 0);
    }
  } catch {
    // Ignore malformed JSON
  }
  return [fallbackProject];
}

function mapRow(row: TimelineRow): TimelineItem {
  return {
    id: row.id,
    date: row.date,
    startTime: row.start_time,
    endTime: row.end_time,
    project: row.project,
    touchedProjects: parseTouchedProjects(row.touched_projects, row.project),
    title: row.title,
    summary: row.summary,
    category: row.category,
    source: row.source,
    status: row.status as TimelineStatus,
    selected: row.selected === 1,
    feishuRecordId: row.feishu_record_id,
    rawCount: row.raw_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class WorklogDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS timeline_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        project TEXT NOT NULL,
        touched_projects TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        category TEXT NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        selected INTEGER NOT NULL DEFAULT 1,
        feishu_record_id TEXT,
        raw_count INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_timeline_date ON timeline_items(date);
      CREATE INDEX IF NOT EXISTS idx_timeline_status ON timeline_items(status);

      CREATE TABLE IF NOT EXISTS raw_activities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        touched_projects TEXT,
        timestamp INTEGER NOT NULL,
        date TEXT NOT NULL,
        time TEXT NOT NULL,
        user_prompt TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(source, session_id, timestamp, user_prompt)
      );

      CREATE INDEX IF NOT EXISTS idx_raw_date ON raw_activities(date);
      CREATE INDEX IF NOT EXISTS idx_raw_ts ON raw_activities(timestamp);

      CREATE TABLE IF NOT EXISTS daily_reports (
        date TEXT PRIMARY KEY,
        markdown TEXT NOT NULL,
        item_count INTEGER NOT NULL,
        used_llm INTEGER NOT NULL DEFAULT 0,
        pushed INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
    `);

    // Safe migrations for existing databases
    for (const table of ['timeline_items', 'raw_activities']) {
      try {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN touched_projects TEXT`);
      } catch {
        // Column already exists
      }
    }
  }

  getCursor(key: string): number {
    const stmt = this.db.prepare('SELECT value FROM kv_state WHERE key = ?');
    const row = stmt.get(key) as { value: string } | undefined;
    if (!row) return 0;
    const parsed = Number(row.value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  setCursor(key: string, value: number): void {
    const stmt = this.db.prepare(`
      INSERT INTO kv_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run(key, String(value));
  }

  getExcludeProjects(): string[] {
    const stmt = this.db.prepare('SELECT value FROM kv_state WHERE key = ?');
    const row = stmt.get('exclude_projects') as { value: string } | undefined;
    if (!row) return [];
    try {
      const parsed = JSON.parse(row.value);
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
    } catch {
      return [];
    }
  }

  setExcludeProjects(projects: string[]): string[] {
    const cleaned = [...new Set(projects.map((p) => p.trim()).filter(Boolean))];
    const stmt = this.db.prepare(`
      INSERT INTO kv_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run('exclude_projects', JSON.stringify(cleaned));

    if (cleaned.length > 0) {
      const placeholders = cleaned.map(() => '?').join(',');
      this.db
        .prepare(
          `UPDATE timeline_items SET selected = 0 WHERE status = 'draft' AND project IN (${placeholders})`,
        )
        .run(...cleaned);
    }
    return cleaned;
  }

  getHideExcludedProjects(): boolean {
    const stmt = this.db.prepare('SELECT value FROM kv_state WHERE key = ?');
    const row = stmt.get('hide_excluded_projects') as { value: string } | undefined;
    return row?.value === 'true';
  }

  setHideExcludedProjects(hide: boolean): boolean {
    const stmt = this.db.prepare(`
      INSERT INTO kv_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run('hide_excluded_projects', hide ? 'true' : 'false');
    return hide;
  }

  getRawSettingsOverrides(): Partial<RawAppSettings> {
    const stmt = this.db.prepare('SELECT value FROM kv_state WHERE key = ?');
    const row = stmt.get('app_settings') as { value: string } | undefined;
    if (!row) return {};
    try {
      const parsed = JSON.parse(row.value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Partial<RawAppSettings>)
        : {};
    } catch {
      return {};
    }
  }

  setRawSettingsOverrides(overrides: Partial<RawAppSettings>): void {
    const stmt = this.db.prepare(`
      INSERT INTO kv_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run('app_settings', JSON.stringify(overrides));
  }

  listKnownProjects(): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT project FROM (
          SELECT project FROM timeline_items
          UNION
          SELECT project FROM raw_activities
        )
        WHERE project IS NOT NULL AND project != ''
        ORDER BY project ASC`,
      )
      .all() as Array<{ project: string }>;
    return rows.map((r) => r.project);
  }

  insertTimelineItems(items: NewTimelineItem[]): TimelineItem[] {
    if (items.length === 0) return [];
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO timeline_items (
        date, start_time, end_time, project, touched_projects, title, summary, category,
        source, status, selected, raw_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)
    `);

    const checkStmt = this.db.prepare(`
      SELECT id FROM timeline_items
      WHERE date = ? AND start_time = ? AND end_time = ? AND project = ? AND title = ?
      LIMIT 1
    `);

    const insertedIds: number[] = [];
    for (const item of items) {
      const existing = checkStmt.get(
        item.date,
        item.startTime,
        item.endTime,
        item.project,
        item.title,
      ) as { id: number } | undefined;
      if (existing) continue;

      const res = stmt.run(
        item.date,
        item.startTime,
        item.endTime,
        item.project,
        JSON.stringify(item.touchedProjects ?? [item.project]),
        item.title,
        item.summary,
        item.category,
        item.source,
        item.selected ? 1 : 0,
        item.rawCount,
        now,
        now,
      );
      insertedIds.push(Number(res.lastInsertRowid));
    }

    return this.getItemsByIds(insertedIds);
  }

  listTimelineItems(date?: string): TimelineItem[] {
    const sql = date
      ? 'SELECT * FROM timeline_items WHERE date = ? ORDER BY date DESC, start_time DESC, id DESC'
      : 'SELECT * FROM timeline_items ORDER BY date DESC, start_time DESC, id DESC LIMIT 1000';
    const stmt = this.db.prepare(sql);
    const rows = (date ? stmt.all(date) : stmt.all()) as unknown as TimelineRow[];
    return rows.map(mapRow);
  }

  listSelectedDraftItems(): TimelineItem[] {
    const stmt = this.db.prepare(
      "SELECT * FROM timeline_items WHERE selected = 1 AND status = 'draft' ORDER BY date ASC, start_time ASC",
    );
    const rows = stmt.all() as unknown as TimelineRow[];
    return rows.map(mapRow);
  }

  getItemsByIds(ids: number[]): TimelineItem[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const stmt = this.db.prepare(
      `SELECT * FROM timeline_items WHERE id IN (${placeholders}) ORDER BY date ASC, start_time ASC`,
    );
    const rows = stmt.all(...ids) as unknown as TimelineRow[];
    return rows.map(mapRow);
  }

  updateTimelineItem(id: number, patch: UpdateTimelinePatch): TimelineItem | null {
    const existing = this.getItemsByIds([id])[0];
    if (!existing) return null;

    const stmt = this.db.prepare(`
      UPDATE timeline_items SET
        date = ?,
        start_time = ?,
        end_time = ?,
        project = ?,
        title = ?,
        summary = ?,
        category = ?,
        selected = ?,
        status = ?,
        updated_at = ?
      WHERE id = ?
    `);

    stmt.run(
      patch.date ?? existing.date,
      patch.startTime ?? existing.startTime,
      patch.endTime ?? existing.endTime,
      patch.project ?? existing.project,
      patch.title ?? existing.title,
      patch.summary ?? existing.summary,
      patch.category ?? existing.category,
      (patch.selected ?? existing.selected) ? 1 : 0,
      patch.status ?? existing.status,
      Date.now(),
      id,
    );

    return this.getItemsByIds([id])[0] ?? null;
  }

  deleteTimelineItem(id: number): boolean {
    const stmt = this.db.prepare('DELETE FROM timeline_items WHERE id = ?');
    const res = stmt.run(id);
    return Number(res.changes) > 0;
  }

  deleteDraftItemsByDate(date: string): number {
    const stmt = this.db.prepare(
      "DELETE FROM timeline_items WHERE date = ? AND status = 'draft'",
    );
    const res = stmt.run(date);
    return Number(res.changes);
  }

  deleteDraftItemsByDateRange(startDate: string, endDate: string): number {
    const stmt = this.db.prepare(
      "DELETE FROM timeline_items WHERE date >= ? AND date <= ? AND status = 'draft'",
    );
    const res = stmt.run(startDate, endDate);
    return Number(res.changes);
  }

  hasTimelineCoverage(
    date: string,
    project: string,
    startTime: string,
    endTime: string,
  ): boolean {
    const stmt = this.db.prepare(`
      SELECT 1 FROM timeline_items
      WHERE date = ? AND project = ? AND start_time <= ? AND end_time >= ?
      LIMIT 1
    `);
    return Boolean(stmt.get(date, project, startTime, endTime));
  }

  markItemsReported(records: Array<{ id: number; feishuRecordId: string | null }>): void {
    const now = Date.now();
    const stmt = this.db.prepare(`
      UPDATE timeline_items
      SET status = 'reported', feishu_record_id = ?, selected = 0, updated_at = ?
      WHERE id = ?
    `);
    for (const rec of records) {
      stmt.run(rec.feishuRecordId, now, rec.id);
    }
  }

  insertRawActivities(items: NewRawActivityRecord[]): number {
    if (items.length === 0) return 0;
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO raw_activities (
        source, session_id, project, touched_projects, timestamp, date, time, user_prompt, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let inserted = 0;
    for (const item of items) {
      if (!Number.isFinite(item.timestamp) || item.timestamp <= 0) continue;
      const d = new Date(item.timestamp);
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      const res = stmt.run(
        item.source,
        item.sessionId,
        item.project,
        JSON.stringify(item.touchedProjects ?? [item.project]),
        item.timestamp,
        date,
        time,
        item.userPrompt,
        now,
      );
      inserted += Number(res.changes);
    }
    return inserted;
  }

  private mapRawActivityRows(
    rows: Array<{
      id: number;
      source: string;
      session_id: string;
      project: string;
      touched_projects: string | null;
      timestamp: number;
      date: string;
      time: string;
      user_prompt: string;
    }>,
  ): RawActivityRecord[] {
    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      sessionId: r.session_id,
      project: r.project,
      touchedProjects: parseTouchedProjects(r.touched_projects, r.project),
      timestamp: r.timestamp,
      date: r.date,
      time: r.time,
      userPrompt: r.user_prompt,
    }));
  }

  listRawActivities(date?: string): RawActivityRecord[] {
    const sql = date
      ? 'SELECT id, source, session_id, project, touched_projects, timestamp, date, time, user_prompt FROM raw_activities WHERE date = ? ORDER BY timestamp DESC'
      : 'SELECT id, source, session_id, project, touched_projects, timestamp, date, time, user_prompt FROM raw_activities ORDER BY timestamp DESC LIMIT 1000';
    const stmt = this.db.prepare(sql);
    const rows = (date ? stmt.all(date) : stmt.all()) as Parameters<
      WorklogDatabase['mapRawActivityRows']
    >[0];
    return this.mapRawActivityRows(rows);
  }

  listRawActivitiesSince(sinceTs: number): RawActivityRecord[] {
    const stmt = this.db.prepare(
      'SELECT id, source, session_id, project, touched_projects, timestamp, date, time, user_prompt FROM raw_activities WHERE timestamp >= ? ORDER BY timestamp ASC',
    );
    const rows = stmt.all(sinceTs) as Parameters<WorklogDatabase['mapRawActivityRows']>[0];
    return this.mapRawActivityRows(rows);
  }

  listRawActivitiesByDateRange(startDate: string, endDate: string): RawActivityRecord[] {
    const stmt = this.db.prepare(
      'SELECT id, source, session_id, project, touched_projects, timestamp, date, time, user_prompt FROM raw_activities WHERE date >= ? AND date <= ? ORDER BY timestamp ASC',
    );
    const rows = stmt.all(startDate, endDate) as Parameters<
      WorklogDatabase['mapRawActivityRows']
    >[0];
    return this.mapRawActivityRows(rows);
  }

  deleteRawActivitiesByDateRange(startDate: string, endDate: string): number {
    const stmt = this.db.prepare(
      'DELETE FROM raw_activities WHERE date >= ? AND date <= ?',
    );
    const res = stmt.run(startDate, endDate);
    return Number(res.changes);
  }

  countRawActivitiesByDate(date: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM raw_activities WHERE date = ?')
      .get(date) as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  saveDailyReport(report: {
    date: string;
    markdown: string;
    itemCount: number;
    usedLlm: boolean;
    pushed: boolean;
  }): void {
    const stmt = this.db.prepare(`
      INSERT INTO daily_reports (date, markdown, item_count, used_llm, pushed, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET
        markdown = excluded.markdown,
        item_count = excluded.item_count,
        used_llm = excluded.used_llm,
        pushed = excluded.pushed,
        updated_at = excluded.updated_at
    `);
    stmt.run(
      report.date,
      report.markdown,
      report.itemCount,
      report.usedLlm ? 1 : 0,
      report.pushed ? 1 : 0,
      Date.now(),
    );
  }

  getDailyReport(date: string): {
    date: string;
    markdown: string;
    itemCount: number;
    usedLlm: boolean;
    pushed: boolean;
    updatedAt: number;
  } | null {
    const stmt = this.db.prepare(
      'SELECT date, markdown, item_count, used_llm, pushed, updated_at FROM daily_reports WHERE date = ?',
    );
    const row = stmt.get(date) as
      | {
          date: string;
          markdown: string;
          item_count: number;
          used_llm: number;
          pushed: number;
          updated_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      date: row.date,
      markdown: row.markdown,
      itemCount: row.item_count,
      usedLlm: row.used_llm === 1,
      pushed: row.pushed === 1,
      updatedAt: row.updated_at,
    };
  }

  listDailyReports(date?: string): Array<{
    date: string;
    markdown: string;
    itemCount: number;
    usedLlm: boolean;
    pushed: boolean;
    updatedAt: number;
  }> {
    const sql = date
      ? 'SELECT date, markdown, item_count, used_llm, pushed, updated_at FROM daily_reports WHERE date = ? ORDER BY date DESC'
      : 'SELECT date, markdown, item_count, used_llm, pushed, updated_at FROM daily_reports ORDER BY date DESC LIMIT 365';
    const stmt = this.db.prepare(sql);
    const rows = (date ? stmt.all(date) : stmt.all()) as Array<{
      date: string;
      markdown: string;
      item_count: number;
      used_llm: number;
      pushed: number;
      updated_at: number;
    }>;

    return rows.map((row) => ({
      date: row.date,
      markdown: row.markdown,
      itemCount: row.item_count,
      usedLlm: row.used_llm === 1,
      pushed: row.pushed === 1,
      updatedAt: row.updated_at,
    }));
  }

  listAvailableDates(): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT date FROM (
          SELECT date FROM timeline_items
          UNION
          SELECT date FROM raw_activities
          UNION
          SELECT date FROM daily_reports
        )
        WHERE date IS NOT NULL AND date != ''
        ORDER BY date ASC`,
      )
      .all() as Array<{ date: string }>;
    return rows.map((r) => r.date);
  }
}
