import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RawAppSettings } from '../config.js';
import {
  DEFAULT_REPORT_WHITELIST,
  isProjectAllowedForReport,
  normalizeWhitelistRules,
} from '../services/report-whitelist.js';
import {
  getIsoWeekKey,
  getMonthDateBounds,
  getMonthKey,
  getWeekDateBounds,
  parseLocalDate,
  type PeriodStatsSummary,
} from '../services/analytics.js';
import {
  WEEKLY_STEP_DEFS,
  getWeekBoundsFromWeekKey,
  resolveAutoStepStatus,
  type ReviewFinalOutputType,
  type ReviewStatus,
  type ReviewStepKey,
  type ReviewStepStatus,
  type ReviewTopicSource,
  type WeeklyReview,
  type WeeklyReviewStep,
} from '../services/weekly-review.js';
import type {
  TechDomainKey,
  TechProfileMeta,
  TechSkillNode,
  TechSkillPeriodStat,
} from '../services/tech-profile-rules.js';
import {
  createEmptyCategoryCounts,
  resolveLogDateAndWeek,
  type ActivityLogCategory,
  type ActivityLogRecord,
  type ActivityLogStatus,
  type ActivityLogTrigger,
  type ActivityLogWeekSummary,
  type AvailableLogWeek,
  type NewActivityLogInput,
} from '../services/activity-logs.js';

export type PeriodicReportType = 'week' | 'month';

export interface WorkHighlight {
  id: string;
  title: string;
  project: string;
  category: string;
  impactLevel: 'high' | 'medium';
  techValue: string;
  bizValue: string;
  durationMinutes: number;
  evidenceItemIds: number[];
}

export interface PeriodicReportRecord {
  id: number;
  periodType: PeriodicReportType;
  periodKey: string;
  startDate: string;
  endDate: string;
  reportMarkdown: string;
  highlights: WorkHighlight[];
  stats: PeriodStatsSummary | null;
  itemCount: number;
  usedLlm: boolean;
  pushed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AvailablePeriodInfo {
  periodKey: string;
  startDate: string;
  endDate: string;
  itemCount: number;
  activeDays: number;
}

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
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface TimelineVersionInfo {
  version: number;
  itemCount: number;
  updatedAt: number;
}

export type TokenUsageOperation =
  | 'timeline_analyze'
  | 'daily_report'
  | 'weekly_report'
  | 'monthly_report'
  | 'tech_profile'
  | 'review_suggest'
  | 'review_draft';

export interface NewTokenUsageRecord {
  operation: TokenUsageOperation;
  model: string;
  targetDate?: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs?: number;
  success?: boolean;
}

export interface TokenUsageRecord {
  id: number;
  operation: TokenUsageOperation;
  model: string;
  targetDate: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  success: boolean;
  createdAt: number;
}

export interface TokenUsageAggregate {
  callCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface TokenUsageStats {
  summary: TokenUsageAggregate & {
    todayTokens: number;
    last7dTokens: number;
    last30dTokens: number;
  };
  byOperation: Array<TokenUsageAggregate & { operation: string }>;
  byModel: Array<TokenUsageAggregate & { model: string }>;
  byDay: Array<TokenUsageAggregate & { date: string }>;
  recent: TokenUsageRecord[];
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
  version?: number;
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
  version?: number;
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
    version: Number(row.version ?? 1),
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

  close(): void {
    try {
      this.db.close();
    } catch {
      // Ignore close errors on shutdown
    }
  }

  private init(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);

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
        version INTEGER NOT NULL DEFAULT 1,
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

      CREATE TABLE IF NOT EXISTS weekly_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        week_key TEXT NOT NULL UNIQUE,
        week_start TEXT NOT NULL,
        week_end TEXT NOT NULL,
        topic_title TEXT NOT NULL DEFAULT '',
        topic_source TEXT NOT NULL DEFAULT 'custom',
        related_projects TEXT,
        related_item_ids TEXT,
        final_output_type TEXT NOT NULL DEFAULT 'note_300',
        final_output_markdown TEXT NOT NULL DEFAULT '',
        next_week_topic_seed TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        archived_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_weekly_reviews_week_start ON weekly_reviews(week_start DESC);

      CREATE TABLE IF NOT EXISTS weekly_review_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        review_id INTEGER NOT NULL,
        weekday INTEGER NOT NULL,
        step_key TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        ai_draft TEXT NOT NULL DEFAULT '',
        duration_seconds INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        completed_at INTEGER,
        updated_at INTEGER NOT NULL,
        UNIQUE(review_id, weekday),
        FOREIGN KEY (review_id) REFERENCES weekly_reviews(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS llm_token_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        operation TEXT NOT NULL,
        model TEXT NOT NULL,
        target_date TEXT,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        success INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_token_usage_created ON llm_token_usage(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_token_usage_date ON llm_token_usage(target_date);

      CREATE TABLE IF NOT EXISTS periodic_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        period_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        report_markdown TEXT NOT NULL DEFAULT '',
        highlights_json TEXT NOT NULL DEFAULT '[]',
        stats_json TEXT NOT NULL DEFAULT '{}',
        item_count INTEGER NOT NULL DEFAULT 0,
        used_llm INTEGER NOT NULL DEFAULT 0,
        pushed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(period_type, period_key)
      );

      CREATE INDEX IF NOT EXISTS idx_periodic_reports_lookup
        ON periodic_reports(period_type, start_date DESC);

      CREATE TABLE IF NOT EXISTS tech_skill_nodes (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        domain TEXT NOT NULL,
        level INTEGER NOT NULL DEFAULT 1,
        xp INTEGER NOT NULL DEFAULT 0,
        total_minutes INTEGER NOT NULL DEFAULT 0,
        evidence_count INTEGER NOT NULL DEFAULT 0,
        first_seen_date TEXT NOT NULL,
        last_seen_date TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        sample_item_ids_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tech_skill_period_stats (
        period_key TEXT NOT NULL,
        skill_slug TEXT NOT NULL,
        minutes INTEGER NOT NULL DEFAULT 0,
        item_count INTEGER NOT NULL DEFAULT 0,
        is_new INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (period_key, skill_slug)
      );

      CREATE INDEX IF NOT EXISTS idx_tech_skill_period_key
        ON tech_skill_period_stats(period_key DESC);

      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        trigger_source TEXT NOT NULL DEFAULT 'manual',
        status TEXT NOT NULL DEFAULT 'success',
        target_date TEXT,
        summary TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        local_date TEXT NOT NULL,
        week_key TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_activity_logs_week
        ON activity_logs(week_key DESC, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_activity_logs_cat_week
        ON activity_logs(category, week_key DESC, created_at DESC);
    `);

    // Safe migrations for existing databases
    for (const table of ['timeline_items', 'raw_activities']) {
      try {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN touched_projects TEXT`);
      } catch {
        // Column already exists
      }
    }
    try {
      this.db.exec('ALTER TABLE timeline_items ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    } catch {
      // Column already exists
    }
    try {
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_timeline_date_version ON timeline_items(date, version)');
    } catch {
      // Index creation error ignored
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

  private syncDraftSelections(
    reportWhitelist: string[] = this.getReportWhitelist(),
    excludeProjects: string[] = this.getExcludeProjects(),
  ): void {
    const rows = this.db
      .prepare("SELECT DISTINCT project FROM timeline_items WHERE status = 'draft'")
      .all() as Array<{ project: string }>;
    if (rows.length === 0) return;

    const allowed: string[] = [];
    const blocked: string[] = [];
    for (const r of rows) {
      if (isProjectAllowedForReport(r.project, reportWhitelist, excludeProjects)) {
        allowed.push(r.project);
      } else {
        blocked.push(r.project);
      }
    }

    if (allowed.length > 0) {
      const placeholders = allowed.map(() => '?').join(',');
      this.db
        .prepare(
          `UPDATE timeline_items SET selected = 1 WHERE status = 'draft' AND project IN (${placeholders})`,
        )
        .run(...allowed);
    }
    if (blocked.length > 0) {
      const placeholders = blocked.map(() => '?').join(',');
      this.db
        .prepare(
          `UPDATE timeline_items SET selected = 0 WHERE status = 'draft' AND project IN (${placeholders})`,
        )
        .run(...blocked);
    }
  }

  setExcludeProjects(projects: string[]): string[] {
    const cleaned = [...new Set(projects.map((p) => p.trim()).filter(Boolean))];
    const stmt = this.db.prepare(`
      INSERT INTO kv_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run('exclude_projects', JSON.stringify(cleaned));

    this.syncDraftSelections(this.getReportWhitelist(), cleaned);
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

  getReportWhitelist(): string[] {
    const stmt = this.db.prepare('SELECT value FROM kv_state WHERE key = ?');
    const row = stmt.get('report_whitelist') as { value: string } | undefined;
    if (!row) return [...DEFAULT_REPORT_WHITELIST];
    try {
      const parsed = JSON.parse(row.value);
      return Array.isArray(parsed)
        ? normalizeWhitelistRules(parsed.filter((x): x is string => typeof x === 'string'))
        : [...DEFAULT_REPORT_WHITELIST];
    } catch {
      return [...DEFAULT_REPORT_WHITELIST];
    }
  }

  setReportWhitelist(rules: string[]): string[] {
    const cleaned = normalizeWhitelistRules(rules);
    const stmt = this.db.prepare(`
      INSERT INTO kv_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run('report_whitelist', JSON.stringify(cleaned));

    this.syncDraftSelections(cleaned, this.getExcludeProjects());
    return cleaned;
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

  getLatestTimelineVersion(date: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM timeline_items WHERE date = ?')
      .get(date) as { max_ver: number } | undefined;
    return Number(row?.max_ver ?? 0);
  }

  listTimelineVersions(date: string): TimelineVersionInfo[] {
    const rows = this.db
      .prepare(
        `SELECT version, COUNT(*) AS item_count, MAX(updated_at) AS updated_at
         FROM timeline_items
         WHERE date = ?
         GROUP BY version
         ORDER BY version DESC`,
      )
      .all(date) as Array<{ version: number; item_count: number; updated_at: number }>;
    return rows.map((r) => ({
      version: Number(r.version ?? 1),
      itemCount: Number(r.item_count ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
    }));
  }

  insertTimelineItems(
    items: NewTimelineItem[],
    options: { version?: number } = {},
  ): TimelineItem[] {
    if (items.length === 0) return [];
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO timeline_items (
        date, start_time, end_time, project, touched_projects, title, summary, category,
        source, status, selected, raw_count, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)
    `);

    const checkStmt = this.db.prepare(`
      SELECT id FROM timeline_items
      WHERE date = ? AND version = ? AND start_time = ? AND end_time = ? AND project = ? AND title = ?
      LIMIT 1
    `);

    const dateVersionCache = new Map<string, number>();
    const resolveVersion = (item: NewTimelineItem): number => {
      if (typeof options.version === 'number' && options.version >= 1) {
        return Math.floor(options.version);
      }
      if (typeof item.version === 'number' && item.version >= 1) {
        return Math.floor(item.version);
      }
      let cached = dateVersionCache.get(item.date);
      if (cached === undefined) {
        cached = Math.max(1, this.getLatestTimelineVersion(item.date));
        dateVersionCache.set(item.date, cached);
      }
      return cached;
    };

    const insertedIds: number[] = [];
    for (const item of items) {
      const version = resolveVersion(item);
      const existing = checkStmt.get(
        item.date,
        version,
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
        version,
        now,
        now,
      );
      insertedIds.push(Number(res.lastInsertRowid));
    }

    return this.getItemsByIds(insertedIds);
  }

  listTimelineItems(date?: string, version?: number): TimelineItem[] {
    if (date && typeof version === 'number' && Number.isInteger(version) && version >= 1) {
      const stmt = this.db.prepare(
        'SELECT * FROM timeline_items WHERE date = ? AND version = ? ORDER BY date DESC, start_time DESC, id DESC',
      );
      const rows = stmt.all(date, version) as unknown as TimelineRow[];
      return rows.map(mapRow);
    }
    const sql = date
      ? `SELECT t.* FROM timeline_items t
         WHERE t.date = ?
           AND (
             t.version = (SELECT MAX(t2.version) FROM timeline_items t2 WHERE t2.date = t.date)
             OR t.status = 'reported'
           )
         ORDER BY t.date DESC, t.start_time DESC, t.id DESC`
      : `SELECT t.* FROM timeline_items t
         WHERE (
           t.version = (SELECT MAX(t2.version) FROM timeline_items t2 WHERE t2.date = t.date)
           OR t.status = 'reported'
         )
         ORDER BY t.date DESC, t.start_time DESC, t.id DESC LIMIT 1000`;
    const stmt = this.db.prepare(sql);
    const rows = (date ? stmt.all(date) : stmt.all()) as unknown as TimelineRow[];
    return rows.map(mapRow);
  }

  listTimelineItemsByDateRange(startDate: string, endDate: string): TimelineItem[] {
    const stmt = this.db.prepare(
      `SELECT t.* FROM timeline_items t
       WHERE t.date >= ? AND t.date <= ?
         AND (
           t.version = (SELECT MAX(t2.version) FROM timeline_items t2 WHERE t2.date = t.date)
           OR t.status = 'reported'
         )
       ORDER BY t.date ASC, t.start_time ASC, t.id ASC`,
    );
    const rows = stmt.all(startDate, endDate) as unknown as TimelineRow[];
    return rows.map(mapRow);
  }

  listSelectedDraftItems(): TimelineItem[] {
    const stmt = this.db.prepare(
      `SELECT t.* FROM timeline_items t
       WHERE t.selected = 1 AND t.status = 'draft'
         AND t.version = (SELECT MAX(t2.version) FROM timeline_items t2 WHERE t2.date = t.date)
       ORDER BY t.date ASC, t.start_time ASC`,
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
    options: { excludeDraft?: boolean } = {},
  ): boolean {
    const statusClause = options.excludeDraft ? "AND t.status != 'draft'" : '';
    const stmt = this.db.prepare(`
      SELECT t.project, t.touched_projects FROM timeline_items t
      WHERE t.date = ? AND t.start_time <= ? AND t.end_time >= ?
        ${statusClause}
        AND (
          t.version = (SELECT MAX(t2.version) FROM timeline_items t2 WHERE t2.date = t.date)
          OR t.status = 'reported'
        )
    `);
    const rows = stmt.all(date, startTime, endTime) as Array<{
      project: string;
      touched_projects: string | null;
    }>;
    return rows.some(
      (row) =>
        row.project === project ||
        parseTouchedProjects(row.touched_projects, row.project).includes(project),
    );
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

  recordTokenUsage(record: NewTokenUsageRecord): void {
    const promptTokens = Math.max(0, Math.round(record.promptTokens || 0));
    const completionTokens = Math.max(0, Math.round(record.completionTokens || 0));
    const totalTokens = Math.max(
      promptTokens + completionTokens,
      Math.round(record.totalTokens || 0),
    );
    const durationMs = Math.max(0, Math.round(record.durationMs ?? 0));
    this.db
      .prepare(
        `INSERT INTO llm_token_usage (
          operation, model, target_date, prompt_tokens, completion_tokens,
          total_tokens, duration_ms, success, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.operation,
        record.model || 'unknown',
        record.targetDate ?? null,
        promptTokens,
        completionTokens,
        totalTokens,
        durationMs,
        record.success === false ? 0 : 1,
        Date.now(),
      );
  }

  getTokenUsageStats(days = 30, recentLimit = 30): TokenUsageStats {
    const clampedDays = Math.min(365, Math.max(1, Math.round(days || 30)));
    const clampedLimit = Math.min(200, Math.max(1, Math.round(recentLimit || 30)));

    const now = new Date();
    const startOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      0,
      0,
      0,
      0,
    ).getTime();
    const startOf7d = startOfToday - 6 * 86400 * 1000;
    const startOf30d = startOfToday - 29 * 86400 * 1000;
    const startOfRange = startOfToday - (clampedDays - 1) * 86400 * 1000;

    const totalRow = this.db
      .prepare(
        `SELECT
           COUNT(*) AS call_count,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(total_tokens), 0) AS total_tokens
         FROM llm_token_usage`,
      )
      .get() as {
      call_count: number;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
    };

    const sumSince = (ts: number): number => {
      const r = this.db
        .prepare(
          'SELECT COALESCE(SUM(total_tokens), 0) AS total_tokens FROM llm_token_usage WHERE created_at >= ?',
        )
        .get(ts) as { total_tokens: number } | undefined;
      return Number(r?.total_tokens ?? 0);
    };

    const opRows = this.db
      .prepare(
        `SELECT
           operation,
           COUNT(*) AS call_count,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(total_tokens), 0) AS total_tokens
         FROM llm_token_usage
         WHERE created_at >= ?
         GROUP BY operation
         ORDER BY total_tokens DESC`,
      )
      .all(startOfRange) as Array<{
      operation: string;
      call_count: number;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
    }>;

    const modelRows = this.db
      .prepare(
        `SELECT
           model,
           COUNT(*) AS call_count,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(total_tokens), 0) AS total_tokens
         FROM llm_token_usage
         WHERE created_at >= ?
         GROUP BY model
         ORDER BY total_tokens DESC`,
      )
      .all(startOfRange) as Array<{
      model: string;
      call_count: number;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
    }>;

    const rangeRows = this.db
      .prepare(
        `SELECT prompt_tokens, completion_tokens, total_tokens, created_at
         FROM llm_token_usage
         WHERE created_at >= ?
         ORDER BY created_at DESC`,
      )
      .all(startOfRange) as Array<{
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      created_at: number;
    }>;

    const dayMap = new Map<
      string,
      { callCount: number; promptTokens: number; completionTokens: number; totalTokens: number }
    >();
    for (const r of rangeRows) {
      const dt = new Date(r.created_at);
      const dayKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const cur = dayMap.get(dayKey) ?? {
        callCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      };
      cur.callCount += 1;
      cur.promptTokens += Number(r.prompt_tokens ?? 0);
      cur.completionTokens += Number(r.completion_tokens ?? 0);
      cur.totalTokens += Number(r.total_tokens ?? 0);
      dayMap.set(dayKey, cur);
    }

    const byDay = [...dayMap.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, agg]) => ({ date, ...agg }));

    const recentRows = this.db
      .prepare(
        `SELECT id, operation, model, target_date, prompt_tokens, completion_tokens,
                total_tokens, duration_ms, success, created_at
         FROM llm_token_usage
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(clampedLimit) as Array<{
      id: number;
      operation: string;
      model: string;
      target_date: string | null;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      duration_ms: number;
      success: number;
      created_at: number;
    }>;

    return {
      summary: {
        callCount: Number(totalRow?.call_count ?? 0),
        promptTokens: Number(totalRow?.prompt_tokens ?? 0),
        completionTokens: Number(totalRow?.completion_tokens ?? 0),
        totalTokens: Number(totalRow?.total_tokens ?? 0),
        todayTokens: sumSince(startOfToday),
        last7dTokens: sumSince(startOf7d),
        last30dTokens: sumSince(startOf30d),
      },
      byOperation: opRows.map((r) => ({
        operation: r.operation,
        callCount: Number(r.call_count ?? 0),
        promptTokens: Number(r.prompt_tokens ?? 0),
        completionTokens: Number(r.completion_tokens ?? 0),
        totalTokens: Number(r.total_tokens ?? 0),
      })),
      byModel: modelRows.map((r) => ({
        model: r.model,
        callCount: Number(r.call_count ?? 0),
        promptTokens: Number(r.prompt_tokens ?? 0),
        completionTokens: Number(r.completion_tokens ?? 0),
        totalTokens: Number(r.total_tokens ?? 0),
      })),
      byDay,
      recent: recentRows.map((r) => ({
        id: r.id,
        operation: r.operation as TokenUsageOperation,
        model: r.model,
        targetDate: r.target_date,
        promptTokens: Number(r.prompt_tokens ?? 0),
        completionTokens: Number(r.completion_tokens ?? 0),
        totalTokens: Number(r.total_tokens ?? 0),
        durationMs: Number(r.duration_ms ?? 0),
        success: r.success === 1,
        createdAt: r.created_at,
      })),
    };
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

  listTimelineDates(excludeProjects: string[] = []): string[] {
    const cleaned = excludeProjects.map((p) => p.trim()).filter(Boolean);
    if (cleaned.length > 0) {
      const placeholders = cleaned.map(() => '?').join(',');
      const filteredRows = this.db
        .prepare(
          `SELECT DISTINCT date FROM timeline_items
           WHERE status != 'ignored'
             AND date IS NOT NULL AND date != ''
             AND project NOT IN (${placeholders})
           ORDER BY date ASC`,
        )
        .all(...cleaned) as Array<{ date: string }>;
      if (filteredRows.length > 0) {
        return filteredRows.map((r) => r.date);
      }
    }
    const rows = this.db
      .prepare(
        `SELECT DISTINCT date FROM timeline_items
         WHERE status != 'ignored'
           AND date IS NOT NULL AND date != ''
         ORDER BY date ASC`,
      )
      .all() as Array<{ date: string }>;
    return rows.map((r) => r.date);
  }

  private parseJsonStringArray(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr)
        ? arr.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
    } catch {
      return [];
    }
  }

  private parseJsonNumberArray(raw: string | null | undefined): number[] {
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr)
        ? arr.filter((x): x is number => typeof x === 'number' && Number.isInteger(x))
        : [];
    } catch {
      return [];
    }
  }

  private listWeeklyReviewSteps(reviewId: number): WeeklyReviewStep[] {
    const rows = this.db
      .prepare(
        `SELECT id, review_id, weekday, step_key, content, ai_draft, duration_seconds, status, completed_at, updated_at
         FROM weekly_review_steps
         WHERE review_id = ?
         ORDER BY weekday ASC`,
      )
      .all(reviewId) as Array<{
      id: number;
      review_id: number;
      weekday: number;
      step_key: string;
      content: string;
      ai_draft: string;
      duration_seconds: number;
      status: string;
      completed_at: number | null;
      updated_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      reviewId: r.review_id,
      weekday: r.weekday,
      stepKey: r.step_key as ReviewStepKey,
      content: r.content,
      aiDraft: r.ai_draft,
      durationSeconds: r.duration_seconds,
      status: r.status as ReviewStepStatus,
      completedAt: r.completed_at,
      updatedAt: r.updated_at,
    }));
  }

  private mapWeeklyReviewRow(row: {
    id: number;
    week_key: string;
    week_start: string;
    week_end: string;
    topic_title: string;
    topic_source: string;
    related_projects: string | null;
    related_item_ids: string | null;
    final_output_type: string;
    final_output_markdown: string;
    next_week_topic_seed: string;
    status: string;
    archived_at: number | null;
    created_at: number;
    updated_at: number;
  }): WeeklyReview {
    return {
      id: row.id,
      weekKey: row.week_key,
      weekStart: row.week_start,
      weekEnd: row.week_end,
      topicTitle: row.topic_title,
      topicSource: row.topic_source as ReviewTopicSource,
      relatedProjects: this.parseJsonStringArray(row.related_projects),
      relatedItemIds: this.parseJsonNumberArray(row.related_item_ids),
      finalOutputType: (row.final_output_type === 'pitch_1min'
        ? 'pitch_1min'
        : 'note_300') as ReviewFinalOutputType,
      finalOutputMarkdown: row.final_output_markdown,
      nextWeekTopicSeed: row.next_week_topic_seed,
      status: (row.status === 'archived' ? 'archived' : 'active') as ReviewStatus,
      archivedAt: row.archived_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      steps: this.listWeeklyReviewSteps(row.id),
    };
  }

  getWeeklyReview(weekKey: string): WeeklyReview | null {
    const row = this.db
      .prepare('SELECT * FROM weekly_reviews WHERE week_key = ?')
      .get(weekKey) as Parameters<WorklogDatabase['mapWeeklyReviewRow']>[0] | undefined;
    if (!row) return null;
    return this.mapWeeklyReviewRow(row);
  }

  listWeeklyReviews(opts?: { status?: ReviewStatus; q?: string }): WeeklyReview[] {
    const where: string[] = [];
    const params: Array<string> = [];
    if (opts?.status) {
      where.push('status = ?');
      params.push(opts.status);
    }
    if (opts?.q && opts.q.trim()) {
      const like = `%${opts.q.trim()}%`;
      where.push('(topic_title LIKE ? OR final_output_markdown LIKE ? OR next_week_topic_seed LIKE ?)');
      params.push(like, like, like);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM weekly_reviews ${whereSql} ORDER BY week_start DESC LIMIT 104`)
      .all(...params) as Array<Parameters<WorklogDatabase['mapWeeklyReviewRow']>[0]>;
    return rows.map((r) => this.mapWeeklyReviewRow(r));
  }

  createWeeklyReview(input: {
    weekKey: string;
    weekStart: string;
    weekEnd: string;
    topicTitle: string;
    topicSource?: ReviewTopicSource;
    relatedProjects?: string[];
    relatedItemIds?: number[];
    finalOutputType?: ReviewFinalOutputType;
  }): WeeklyReview {
    const existing = this.getWeeklyReview(input.weekKey);
    if (existing) {
      return this.updateWeeklyReview(input.weekKey, {
        topicTitle: input.topicTitle,
        topicSource: input.topicSource,
        relatedProjects: input.relatedProjects,
        relatedItemIds: input.relatedItemIds,
        finalOutputType: input.finalOutputType,
      })!;
    }

    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO weekly_reviews (
          week_key, week_start, week_end, topic_title, topic_source,
          related_projects, related_item_ids, final_output_type,
          final_output_markdown, next_week_topic_seed, status, archived_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', 'active', NULL, ?, ?)`,
      )
      .run(
        input.weekKey,
        input.weekStart,
        input.weekEnd,
        input.topicTitle.trim(),
        input.topicSource ?? 'custom',
        JSON.stringify(input.relatedProjects ?? []),
        JSON.stringify(input.relatedItemIds ?? []),
        input.finalOutputType ?? 'note_300',
        now,
        now,
      );

    const reviewId = Number(res.lastInsertRowid);
    const stepStmt = this.db.prepare(
      `INSERT OR IGNORE INTO weekly_review_steps (
        review_id, weekday, step_key, content, ai_draft, duration_seconds, status, completed_at, updated_at
      ) VALUES (?, ?, ?, '', '', 0, 'pending', NULL, ?)`,
    );
    for (const def of WEEKLY_STEP_DEFS) {
      stepStmt.run(reviewId, def.weekday, def.stepKey, now);
    }

    return this.getWeeklyReview(input.weekKey)!;
  }

  updateWeeklyReview(
    weekKey: string,
    patch: {
      topicTitle?: string;
      topicSource?: ReviewTopicSource;
      relatedProjects?: string[];
      relatedItemIds?: number[];
      finalOutputType?: ReviewFinalOutputType;
      finalOutputMarkdown?: string;
      nextWeekTopicSeed?: string;
      status?: ReviewStatus;
    },
  ): WeeklyReview | null {
    const existing = this.getWeeklyReview(weekKey);
    if (!existing) return null;

    const now = Date.now();
    const nextStatus = patch.status ?? existing.status;
    const archivedAt =
      nextStatus === 'archived' ? (existing.archivedAt ?? now) : null;

    this.db
      .prepare(
        `UPDATE weekly_reviews SET
          topic_title = ?,
          topic_source = ?,
          related_projects = ?,
          related_item_ids = ?,
          final_output_type = ?,
          final_output_markdown = ?,
          next_week_topic_seed = ?,
          status = ?,
          archived_at = ?,
          updated_at = ?
        WHERE week_key = ?`,
      )
      .run(
        patch.topicTitle !== undefined ? patch.topicTitle.trim() : existing.topicTitle,
        patch.topicSource ?? existing.topicSource,
        JSON.stringify(patch.relatedProjects ?? existing.relatedProjects),
        JSON.stringify(patch.relatedItemIds ?? existing.relatedItemIds),
        patch.finalOutputType ?? existing.finalOutputType,
        patch.finalOutputMarkdown ?? existing.finalOutputMarkdown,
        patch.nextWeekTopicSeed ?? existing.nextWeekTopicSeed,
        nextStatus,
        archivedAt,
        now,
        weekKey,
      );

    return this.getWeeklyReview(weekKey);
  }

  upsertWeeklyReviewStep(
    weekKey: string,
    weekday: number,
    patch: {
      content?: string;
      aiDraft?: string;
      durationSeconds?: number;
      status?: ReviewStepStatus;
    },
  ): WeeklyReview | null {
    const review = this.getWeeklyReview(weekKey);
    if (!review) return null;
    const def = WEEKLY_STEP_DEFS.find((d) => d.weekday === weekday);
    if (!def) return null;

    const existingStep = review.steps.find((s) => s.weekday === weekday);
    const now = Date.now();
    const nextContent = patch.content !== undefined ? patch.content : (existingStep?.content ?? '');
    const nextAiDraft = patch.aiDraft !== undefined ? patch.aiDraft : (existingStep?.aiDraft ?? '');
    const nextDuration =
      patch.durationSeconds !== undefined
        ? Math.max(0, Math.round(patch.durationSeconds))
        : (existingStep?.durationSeconds ?? 0);
    const nextStatus = resolveAutoStepStatus(
      existingStep?.status ?? 'pending',
      nextContent,
      nextDuration,
      patch.status,
    );
    const completedAt =
      nextStatus === 'completed' || nextStatus === 'min_done'
        ? (existingStep?.completedAt ?? now)
        : null;

    this.db
      .prepare(
        `INSERT INTO weekly_review_steps (
          review_id, weekday, step_key, content, ai_draft, duration_seconds, status, completed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(review_id, weekday) DO UPDATE SET
          content = excluded.content,
          ai_draft = excluded.ai_draft,
          duration_seconds = excluded.duration_seconds,
          status = excluded.status,
          completed_at = excluded.completed_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        review.id,
        weekday,
        def.stepKey,
        nextContent,
        nextAiDraft,
        nextDuration,
        nextStatus,
        completedAt,
        now,
      );

    // Sync Thursday step content into final_output_markdown when final output is still empty or synced
    if (weekday === 4 && patch.content !== undefined) {
      this.db
        .prepare('UPDATE weekly_reviews SET final_output_markdown = ?, updated_at = ? WHERE id = ?')
        .run(nextContent, now, review.id);
    } else {
      this.db
        .prepare('UPDATE weekly_reviews SET updated_at = ? WHERE id = ?')
        .run(now, review.id);
    }

    return this.getWeeklyReview(weekKey);
  }

  archiveWeeklyReview(
    weekKey: string,
    input: {
      finalOutputMarkdown?: string;
      nextWeekTopicSeed?: string;
      fridayNote?: string;
    },
  ): WeeklyReview | null {
    const review = this.getWeeklyReview(weekKey);
    if (!review) return null;

    const now = Date.now();
    const thuContent = review.steps.find((s) => s.weekday === 4)?.content ?? '';
    const finalMd =
      input.finalOutputMarkdown !== undefined
        ? input.finalOutputMarkdown
        : review.finalOutputMarkdown || thuContent;
    const nextSeed =
      input.nextWeekTopicSeed !== undefined
        ? input.nextWeekTopicSeed
        : review.nextWeekTopicSeed;

    this.db
      .prepare(
        `UPDATE weekly_reviews
         SET final_output_markdown = ?, next_week_topic_seed = ?, status = 'archived', archived_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(finalMd, nextSeed, now, now, review.id);

    const friStep = review.steps.find((s) => s.weekday === 5);
    const friContent = input.fridayNote !== undefined ? input.fridayNote : (friStep?.content ?? '');
    this.upsertWeeklyReviewStep(weekKey, 5, {
      content: friContent,
      status: 'completed',
    });

    return this.getWeeklyReview(weekKey);
  }

  getPreviousWeekSeed(currentWeekStart: string): string {
    const row = this.db
      .prepare(
        `SELECT next_week_topic_seed FROM weekly_reviews
         WHERE week_start < ? AND next_week_topic_seed != ''
         ORDER BY week_start DESC LIMIT 1`,
      )
      .get(currentWeekStart) as { next_week_topic_seed: string } | undefined;
    return row?.next_week_topic_seed?.trim() ?? '';
  }

  listWeeklyReviewsByDateRange(startDate: string, endDate: string): WeeklyReview[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM weekly_reviews
         WHERE week_end >= ? AND week_start <= ?
         ORDER BY week_start ASC`,
      )
      .all(startDate, endDate) as Array<Parameters<WorklogDatabase['mapWeeklyReviewRow']>[0]>;
    return rows.map((r) => this.mapWeeklyReviewRow(r));
  }

  private parseHighlightsJson(raw: string | null | undefined): WorkHighlight[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
        .map((h, idx) => ({
          id: typeof h.id === 'string' && h.id ? h.id : `hl-${idx + 1}`,
          title: typeof h.title === 'string' ? h.title : '',
          project: typeof h.project === 'string' ? h.project : '',
          category: typeof h.category === 'string' ? h.category : '其他',
          impactLevel: h.impactLevel === 'high' ? 'high' : 'medium',
          techValue: typeof h.techValue === 'string' ? h.techValue : '',
          bizValue: typeof h.bizValue === 'string' ? h.bizValue : '',
          durationMinutes: Number.isFinite(Number(h.durationMinutes))
            ? Math.max(0, Math.round(Number(h.durationMinutes)))
            : 0,
          evidenceItemIds: Array.isArray(h.evidenceItemIds)
            ? h.evidenceItemIds.filter((x): x is number => typeof x === 'number' && Number.isInteger(x))
            : [],
        }));
    } catch {
      return [];
    }
  }

  private parseStatsJson(raw: string | null | undefined): PeriodStatsSummary | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<PeriodStatsSummary>;
      if (!parsed || typeof parsed !== 'object' || !parsed.startDate) return null;
      return {
        startDate: String(parsed.startDate),
        endDate: String(parsed.endDate ?? ''),
        itemCount: Number(parsed.itemCount ?? 0),
        activeDays: Number(parsed.activeDays ?? 0),
        allocatedMinutes: Number(parsed.allocatedMinutes ?? 0),
        activeMinutes: Number(parsed.activeMinutes ?? 0),
        projectSlices: Array.isArray(parsed.projectSlices) ? parsed.projectSlices : [],
        categorySlices: Array.isArray(parsed.categorySlices) ? parsed.categorySlices : [],
        sourceSlices: Array.isArray(parsed.sourceSlices) ? parsed.sourceSlices : [],
        dailyBreakdown: Array.isArray(parsed.dailyBreakdown) ? parsed.dailyBreakdown : undefined,
        weeklyBreakdown: Array.isArray(parsed.weeklyBreakdown) ? parsed.weeklyBreakdown : undefined,
      };
    } catch {
      return null;
    }
  }

  private mapPeriodicReportRow(row: {
    id: number;
    period_type: string;
    period_key: string;
    start_date: string;
    end_date: string;
    report_markdown: string;
    highlights_json: string;
    stats_json: string;
    item_count: number;
    used_llm: number;
    pushed: number;
    created_at: number;
    updated_at: number;
  }): PeriodicReportRecord {
    return {
      id: row.id,
      periodType: row.period_type === 'month' ? 'month' : 'week',
      periodKey: row.period_key,
      startDate: row.start_date,
      endDate: row.end_date,
      reportMarkdown: row.report_markdown,
      highlights: this.parseHighlightsJson(row.highlights_json),
      stats: this.parseStatsJson(row.stats_json),
      itemCount: row.item_count,
      usedLlm: row.used_llm === 1,
      pushed: row.pushed === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getPeriodicReport(
    periodType: PeriodicReportType,
    periodKey: string,
  ): PeriodicReportRecord | null {
    const row = this.db
      .prepare('SELECT * FROM periodic_reports WHERE period_type = ? AND period_key = ?')
      .get(periodType, periodKey) as
      | Parameters<WorklogDatabase['mapPeriodicReportRow']>[0]
      | undefined;
    return row ? this.mapPeriodicReportRow(row) : null;
  }

  listPeriodicReports(periodType: PeriodicReportType): PeriodicReportRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM periodic_reports
         WHERE period_type = ?
         ORDER BY start_date DESC, period_key DESC
         LIMIT 104`,
      )
      .all(periodType) as Array<Parameters<WorklogDatabase['mapPeriodicReportRow']>[0]>;
    return rows.map((r) => this.mapPeriodicReportRow(r));
  }

  listPeriodicReportsByDateRange(
    periodType: PeriodicReportType,
    startDate: string,
    endDate: string,
  ): PeriodicReportRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM periodic_reports
         WHERE period_type = ? AND end_date >= ? AND start_date <= ?
         ORDER BY start_date ASC`,
      )
      .all(periodType, startDate, endDate) as Array<
      Parameters<WorklogDatabase['mapPeriodicReportRow']>[0]
    >;
    return rows.map((r) => this.mapPeriodicReportRow(r));
  }

  upsertPeriodicReport(input: {
    periodType: PeriodicReportType;
    periodKey: string;
    startDate: string;
    endDate: string;
    reportMarkdown: string;
    highlights: WorkHighlight[];
    stats: PeriodStatsSummary | null;
    itemCount: number;
    usedLlm: boolean;
    pushed: boolean;
  }): PeriodicReportRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO periodic_reports (
          period_type, period_key, start_date, end_date,
          report_markdown, highlights_json, stats_json,
          item_count, used_llm, pushed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(period_type, period_key) DO UPDATE SET
          start_date = excluded.start_date,
          end_date = excluded.end_date,
          report_markdown = excluded.report_markdown,
          highlights_json = excluded.highlights_json,
          stats_json = excluded.stats_json,
          item_count = excluded.item_count,
          used_llm = excluded.used_llm,
          pushed = excluded.pushed,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.periodType,
        input.periodKey,
        input.startDate,
        input.endDate,
        input.reportMarkdown,
        JSON.stringify(input.highlights ?? []),
        JSON.stringify(input.stats ?? {}),
        input.itemCount,
        input.usedLlm ? 1 : 0,
        input.pushed ? 1 : 0,
        now,
        now,
      );

    return this.getPeriodicReport(input.periodType, input.periodKey)!;
  }

  patchPeriodicReport(
    periodType: PeriodicReportType,
    periodKey: string,
    patch: {
      reportMarkdown?: string;
      highlights?: WorkHighlight[];
      pushed?: boolean;
    },
  ): PeriodicReportRecord | null {
    const existing = this.getPeriodicReport(periodType, periodKey);
    if (!existing) return null;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE periodic_reports SET
          report_markdown = ?,
          highlights_json = ?,
          pushed = ?,
          updated_at = ?
         WHERE period_type = ? AND period_key = ?`,
      )
      .run(
        patch.reportMarkdown !== undefined ? patch.reportMarkdown : existing.reportMarkdown,
        patch.highlights !== undefined
          ? JSON.stringify(patch.highlights)
          : JSON.stringify(existing.highlights),
        patch.pushed !== undefined ? (patch.pushed ? 1 : 0) : existing.pushed ? 1 : 0,
        now,
        periodType,
        periodKey,
      );

    return this.getPeriodicReport(periodType, periodKey);
  }

  listAvailablePeriods(
    periodType: PeriodicReportType,
    excludeProjects: string[] = [],
  ): AvailablePeriodInfo[] {
    const rows = this.db
      .prepare(
        `SELECT date, project FROM timeline_items
         WHERE status != 'ignored' AND date IS NOT NULL AND date != ''
         ORDER BY date ASC`,
      )
      .all() as Array<{ date: string; project: string }>;

    const excludeSet = new Set(excludeProjects);
    const grouped = new Map<
      string,
      { startDate: string; endDate: string; itemCount: number; dates: Set<string> }
    >();

    for (const row of rows) {
      if (excludeSet.has(row.project)) continue;
      let periodKey: string;
      let startDate: string;
      let endDate: string;
      try {
        if (periodType === 'week') {
          const bounds = getWeekDateBounds(row.date);
          periodKey = bounds.weekKey || getIsoWeekKey(parseLocalDate(row.date));
          startDate = bounds.startDate;
          endDate = bounds.endDate;
        } else {
          periodKey = getMonthKey(row.date);
          const bounds = getMonthDateBounds(periodKey);
          startDate = bounds.startDate;
          endDate = bounds.endDate;
        }
      } catch {
        continue;
      }

      let entry = grouped.get(periodKey);
      if (!entry) {
        entry = { startDate, endDate, itemCount: 0, dates: new Set<string>() };
        grouped.set(periodKey, entry);
      }
      entry.itemCount += 1;
      entry.dates.add(row.date);
    }

    return [...grouped.entries()]
      .map(([periodKey, val]) => ({
        periodKey,
        startDate: val.startDate,
        endDate: val.endDate,
        itemCount: val.itemCount,
        activeDays: val.dates.size,
      }))
      .sort((a, b) => b.startDate.localeCompare(a.startDate) || b.periodKey.localeCompare(a.periodKey));
  }

  private mapTechSkillNodeRow(row: {
    slug: string;
    name: string;
    domain: string;
    level: number;
    xp: number;
    total_minutes: number;
    evidence_count: number;
    first_seen_date: string;
    last_seen_date: string;
    summary: string;
    sample_item_ids_json: string;
    updated_at: number;
  }): TechSkillNode {
    return {
      slug: row.slug,
      name: row.name,
      domain: row.domain as TechDomainKey,
      level: row.level,
      xp: row.xp,
      totalMinutes: row.total_minutes,
      evidenceCount: row.evidence_count,
      firstSeenDate: row.first_seen_date,
      lastSeenDate: row.last_seen_date,
      summary: row.summary,
      sampleItemIds: this.parseJsonNumberArray(row.sample_item_ids_json),
      updatedAt: row.updated_at,
    };
  }

  replaceTechProfileData(
    nodes: TechSkillNode[],
    periodStats: TechSkillPeriodStat[],
    meta: TechProfileMeta,
  ): void {
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM tech_skill_nodes');
      this.db.exec('DELETE FROM tech_skill_period_stats');

      const nodeStmt = this.db.prepare(`
        INSERT INTO tech_skill_nodes (
          slug, name, domain, level, xp, total_minutes, evidence_count,
          first_seen_date, last_seen_date, summary, sample_item_ids_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const n of nodes) {
        nodeStmt.run(
          n.slug,
          n.name,
          n.domain,
          n.level,
          n.xp,
          n.totalMinutes,
          n.evidenceCount,
          n.firstSeenDate,
          n.lastSeenDate,
          n.summary,
          JSON.stringify(n.sampleItemIds ?? []),
          n.updatedAt,
        );
      }

      const statStmt = this.db.prepare(`
        INSERT INTO tech_skill_period_stats (
          period_key, skill_slug, minutes, item_count, is_new, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const s of periodStats) {
        statStmt.run(
          s.periodKey,
          s.skillSlug,
          s.minutes,
          s.itemCount,
          s.isNew ? 1 : 0,
          s.updatedAt,
        );
      }

      this.db
        .prepare(
          `INSERT INTO kv_state (key, value) VALUES ('tech_profile_meta', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(JSON.stringify(meta));

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listTechSkillNodes(): TechSkillNode[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM tech_skill_nodes
         ORDER BY xp DESC, total_minutes DESC, slug ASC`,
      )
      .all() as Array<Parameters<WorklogDatabase['mapTechSkillNodeRow']>[0]>;
    return rows.map((r) => this.mapTechSkillNodeRow(r));
  }

  getTechSkillNode(slug: string): TechSkillNode | null {
    const row = this.db
      .prepare('SELECT * FROM tech_skill_nodes WHERE slug = ?')
      .get(slug) as Parameters<WorklogDatabase['mapTechSkillNodeRow']>[0] | undefined;
    return row ? this.mapTechSkillNodeRow(row) : null;
  }

  listTechSkillPeriodStats(): TechSkillPeriodStat[] {
    const rows = this.db
      .prepare(
        `SELECT period_key, skill_slug, minutes, item_count, is_new, updated_at
         FROM tech_skill_period_stats
         ORDER BY period_key DESC, minutes DESC`,
      )
      .all() as Array<{
      period_key: string;
      skill_slug: string;
      minutes: number;
      item_count: number;
      is_new: number;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      periodKey: r.period_key,
      skillSlug: r.skill_slug,
      minutes: r.minutes,
      itemCount: r.item_count,
      isNew: r.is_new === 1,
      updatedAt: r.updated_at,
    }));
  }

  getTechProfileMeta(): TechProfileMeta | null {
    const row = this.db
      .prepare("SELECT value FROM kv_state WHERE key = 'tech_profile_meta'")
      .get() as { value: string } | undefined;
    if (!row?.value) return null;
    try {
      const parsed = JSON.parse(row.value) as Partial<TechProfileMeta>;
      if (!parsed || typeof parsed !== 'object' || !parsed.personaTitle) return null;
      return {
        personaTitle: String(parsed.personaTitle),
        coreStrengths: Array.isArray(parsed.coreStrengths)
          ? parsed.coreStrengths.filter((x): x is string => typeof x === 'string')
          : [],
        recentFocus: typeof parsed.recentFocus === 'string' ? parsed.recentFocus : '',
        growthSuggestions: Array.isArray(parsed.growthSuggestions)
          ? parsed.growthSuggestions.filter((x): x is string => typeof x === 'string')
          : [],
        rangeLabel: typeof parsed.rangeLabel === 'string' ? parsed.rangeLabel : '',
        analyzedProjects: Array.isArray(parsed.analyzedProjects)
          ? parsed.analyzedProjects.filter((x): x is string => typeof x === 'string')
          : [],
        monthlyActiveMinutes:
          parsed.monthlyActiveMinutes && typeof parsed.monthlyActiveMinutes === 'object'
            ? (parsed.monthlyActiveMinutes as Record<string, number>)
            : undefined,
        domainActiveMinutes:
          parsed.domainActiveMinutes && typeof parsed.domainActiveMinutes === 'object'
            ? (parsed.domainActiveMinutes as Record<TechDomainKey, number>)
            : undefined,
        totalItemsAnalyzed: Number(parsed.totalItemsAnalyzed ?? 0),
        totalMinutesAnalyzed: Number(parsed.totalMinutesAnalyzed ?? 0),
        usedLlm: Boolean(parsed.usedLlm),
        updatedAt: Number(parsed.updatedAt ?? 0),
      };
    } catch {
      return null;
    }
  }

  private mapActivityLogRow(row: {
    id: number;
    category: string;
    action: string;
    trigger_source: string;
    status: string;
    target_date: string | null;
    summary: string;
    details_json: string;
    duration_ms: number;
    local_date: string;
    week_key: string;
    created_at: number;
  }): ActivityLogRecord {
    let details: Record<string, unknown> = {};
    if (row.details_json) {
      try {
        const parsed = JSON.parse(row.details_json);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          details = parsed as Record<string, unknown>;
        }
      } catch {
        details = {};
      }
    }
    return {
      id: Number(row.id),
      category: row.category as ActivityLogCategory,
      action: row.action,
      triggerSource: row.trigger_source as ActivityLogTrigger,
      status: row.status as ActivityLogStatus,
      targetDate: row.target_date ?? null,
      summary: row.summary,
      details,
      durationMs: Number(row.duration_ms ?? 0),
      localDate: row.local_date,
      weekKey: row.week_key,
      createdAt: Number(row.created_at),
    };
  }

  recordActivityLog(input: NewActivityLogInput): ActivityLogRecord {
    const createdAt =
      typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
        ? Math.round(input.createdAt)
        : Date.now();
    const durationMs = Math.max(0, Math.round(input.durationMs ?? 0));
    const triggerSource: ActivityLogTrigger = input.triggerSource ?? 'manual';
    const { localDate, weekKey } = resolveLogDateAndWeek(createdAt);
    const detailsJson = JSON.stringify(input.details ?? {});

    const res = this.db
      .prepare(
        `INSERT INTO activity_logs (
          category, action, trigger_source, status, target_date,
          summary, details_json, duration_ms, local_date, week_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.category,
        input.action,
        triggerSource,
        input.status,
        input.targetDate ?? null,
        input.summary,
        detailsJson,
        durationMs,
        localDate,
        weekKey,
        createdAt,
      );

    return {
      id: Number(res.lastInsertRowid),
      category: input.category,
      action: input.action,
      triggerSource,
      status: input.status,
      targetDate: input.targetDate ?? null,
      summary: input.summary,
      details: input.details ?? {},
      durationMs,
      localDate,
      weekKey,
      createdAt,
    };
  }

  listActivityLogsByWeek(
    weekKey: string,
    options: {
      category?: ActivityLogCategory;
      status?: ActivityLogStatus;
      limit?: number;
    } = {},
  ): {
    items: ActivityLogRecord[];
    summary: ActivityLogWeekSummary;
    totalMatched: number;
  } {
    const clampedLimit = Math.min(2000, Math.max(1, Math.round(options.limit ?? 1000)));
    const summary: ActivityLogWeekSummary = {
      total: 0,
      success: 0,
      skipped: 0,
      failed: 0,
      byCategory: createEmptyCategoryCounts(),
    };

    const aggRows = this.db
      .prepare(
        `SELECT category, status, COUNT(*) AS cnt
         FROM activity_logs
         WHERE week_key = ?
         GROUP BY category, status`,
      )
      .all(weekKey) as Array<{ category: string; status: string; cnt: number }>;

    for (const r of aggRows) {
      const cnt = Number(r.cnt ?? 0);
      summary.total += cnt;
      if (r.status === 'success') summary.success += cnt;
      else if (r.status === 'skipped') summary.skipped += cnt;
      else if (r.status === 'failed') summary.failed += cnt;
      if (r.category in summary.byCategory) {
        summary.byCategory[r.category as ActivityLogCategory] += cnt;
      }
    }

    const clauses = ['week_key = ?'];
    const params: Array<string | number> = [weekKey];
    if (options.category) {
      clauses.push('category = ?');
      params.push(options.category);
    }
    if (options.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    const whereSql = clauses.join(' AND ');

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM activity_logs WHERE ${whereSql}`)
      .get(...params) as { cnt: number } | undefined;
    const totalMatched = Number(countRow?.cnt ?? 0);

    const rows = this.db
      .prepare(
        `SELECT id, category, action, trigger_source, status, target_date,
                summary, details_json, duration_ms, local_date, week_key, created_at
         FROM activity_logs
         WHERE ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, clampedLimit) as Array<
      Parameters<WorklogDatabase['mapActivityLogRow']>[0]
    >;

    return {
      items: rows.map((row) => this.mapActivityLogRow(row)),
      summary,
      totalMatched,
    };
  }

  listAvailableActivityLogWeeks(limit = 52): AvailableLogWeek[] {
    const clampedLimit = Math.min(200, Math.max(1, Math.round(limit)));
    const rows = this.db
      .prepare(
        `SELECT
           week_key,
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM activity_logs
         GROUP BY week_key
         ORDER BY week_key DESC
         LIMIT ?`,
      )
      .all(clampedLimit) as Array<{
      week_key: string;
      total: number;
      failed: number;
    }>;

    const weeks: AvailableLogWeek[] = [];
    for (const r of rows) {
      try {
        const bounds = getWeekBoundsFromWeekKey(r.week_key);
        weeks.push({
          weekKey: bounds.weekKey,
          weekStart: bounds.weekStart,
          weekEnd: bounds.weekEnd,
          total: Number(r.total ?? 0),
          failed: Number(r.failed ?? 0),
        });
      } catch {
        // Ignore malformed legacy week keys
      }
    }
    return weeks;
  }
}
