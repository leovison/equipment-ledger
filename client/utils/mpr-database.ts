import * as SQLite from 'expo-sqlite';
import { toLikePattern } from './search';
import { nowMinute } from './datetime';
import { getDb } from './database';

/**
 * MPR 台账数据模型（范围 / 定值 / 报警参数记录）
 */
export interface MprRecord {
  id: number;
  /** 序号 */
  seq: number;
  /** 编码 */
  code: string;
  /** 名称 */
  name: string;
  /** 范围 */
  range: string;
  /** 定值 */
  set_value: string;
  /** 报警 */
  alarm: string;
  /** 备注 */
  remark: string;
  /** 图片本地路径数组（JSON 序列化存储） */
  images: string[];
  /** 视频本地路径数组（JSON 序列化存储） */
  videos: string[];
  /** 创建时间 ISO */
  created_at: string;
  /** 更新时间 ISO */
  updated_at: string;
}

export interface MprInput {
  seq?: number;
  code: string;
  name: string;
  range?: string;
  set_value?: string;
  alarm?: string;
  remark?: string;
  images?: string[];
  videos?: string[];
}

let mprInitialized = false;

/**
 * 获取 MPR 台账数据库连接。
 * 与 EQL 台账（database.ts）共用同一个 equipment.db 数据库实例，
 * 避免双连接各自持有 SQLiteDatabase 导致表初始化/迁移竞态或连接异常。
 */
export function getMprDb(): SQLite.SQLiteDatabase {
  const database = getDb();
  if (!mprInitialized) {
    mprInitialized = true;
    initMprTables(database);
  }
  return database;
}

function initMprTables(database: SQLite.SQLiteDatabase): void {
  database.execSync(`
    CREATE TABLE IF NOT EXISTS mpr (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seq INTEGER NOT NULL DEFAULT 0,
      code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      range TEXT NOT NULL DEFAULT '',
      set_value TEXT NOT NULL DEFAULT '',
      alarm TEXT NOT NULL DEFAULT '',
      remark TEXT NOT NULL DEFAULT '',
      images TEXT NOT NULL DEFAULT '[]',
      videos TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_mpr_code ON mpr(code);
    CREATE INDEX IF NOT EXISTS idx_mpr_seq ON mpr(seq);
  `);
  // 升版增量：编码作为唯一识别码，增加唯一索引（兼容旧数据存在重复编码的情况，不删数据、不重建表）
  try {
    database.execSync('CREATE UNIQUE INDEX IF NOT EXISTS idx_mpr_code_unique ON mpr(code)');
  } catch {
    // 旧数据存在重复编码时跳过唯一索引；应用层新增/修改仍会校验编码唯一
  }
  // 升版增量：视频附件字段（旧库无此列时补充）
  try {
    database.execSync("ALTER TABLE mpr ADD COLUMN videos TEXT NOT NULL DEFAULT '[]'");
  } catch {
    // 列已存在时忽略
  }
  // 升版增量：存量数据默认修改时间（一次性迁移，用户要求统一赋 2026-11-13 12:00）
  try {
    const row = database.getFirstSync<{ user_version: number }>('PRAGMA user_version');
    if ((row?.user_version ?? 0) < 2) {
      database.execSync("UPDATE mpr SET updated_at = '2026-11-13T12:00'");
      database.execSync('PRAGMA user_version = 2');
    }
  } catch {
    // 迁移失败不影响主流程
  }
}

function parseImages(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function parseVideos(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function rowToMpr(row: Record<string, unknown>): MprRecord {
  return {
    id: Number(row.id),
    seq: Number(row.seq || 0),
    code: String(row.code || ''),
    name: String(row.name || ''),
    range: String(row.range || ''),
    set_value: String(row.set_value || ''),
    alarm: String(row.alarm || ''),
    remark: String(row.remark || ''),
    images: parseImages(String(row.images || '[]')),
    videos: parseVideos(String(row.videos || '[]')),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export interface MprQueryFilter {
  keyword?: string;
  alarm?: 'has' | 'none';
}

/**
 * 查询 MPR 记录列表，支持关键词（编码/名称/范围/定值/报警/备注）与报警筛选
 */
export async function queryMpr(filter?: MprQueryFilter): Promise<MprRecord[]> {
  const database = getMprDb();
  const conditions: string[] = [];
  const params: SQLite.SQLiteBindParams = [];

  if (filter?.keyword?.trim()) {
    const kw = toLikePattern(filter.keyword.trim());
    conditions.push('(code LIKE ? ESCAPE \'\\\' OR name LIKE ? ESCAPE \'\\\' OR range LIKE ? ESCAPE \'\\\' OR set_value LIKE ? ESCAPE \'\\\' OR alarm LIKE ? ESCAPE \'\\\' OR remark LIKE ? ESCAPE \'\\\')');
    params.push(kw, kw, kw, kw, kw, kw);
  }
  if (filter?.alarm === 'has') {
    conditions.push("TRIM(alarm) <> ''");
  }
  if (filter?.alarm === 'none') {
    conditions.push("TRIM(alarm) = ''");
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  // 默认按修改/新增时间由新到旧展示（updated_at 兜底 created_at/id）
  const sql = `SELECT * FROM mpr ${where} ORDER BY updated_at DESC, created_at DESC, id DESC`;
  const rows = await database.getAllAsync<Record<string, unknown>>(sql, params);
  return rows.map(rowToMpr);
}

export async function getMprById(id: number): Promise<MprRecord | null> {
  const database = getMprDb();
  const row = await database.getFirstAsync<Record<string, unknown>>(
    'SELECT * FROM mpr WHERE id = ?',
    id,
  );
  return row ? rowToMpr(row) : null;
}

export async function getMprByCode(code: string): Promise<MprRecord | null> {
  const database = getMprDb();
  const trimmed = code.trim();
  if (!trimmed) return null;
  const row = await database.getFirstAsync<Record<string, unknown>>(
    'SELECT * FROM mpr WHERE code = ? ORDER BY id DESC',
    trimmed,
  );
  return row ? rowToMpr(row) : null;
}

async function nextSeq(database: SQLite.SQLiteDatabase): Promise<number> {
  const row = await database.getFirstAsync<{ m: number }>(
    'SELECT COALESCE(MAX(seq), 0) AS m FROM mpr',
  );
  return Number(row?.m ?? 0) + 1;
}

/**
 * 新增 MPR 记录；序号自动生成，编码作为唯一识别码（重复编码拒绝）
 */
export async function createMpr(input: MprInput): Promise<MprRecord> {
  const database = getMprDb();
  const now = nowMinute();
  // 序号自动生成，忽略外部传入的 seq
  const seq = await nextSeq(database);
  let code = input.code.trim();
  if (!code) {
    // 编码为空时自动生成唯一编码
    do {
      code = `MPR-${Date.now()}${Math.floor(Math.random() * 1000)}`;
    } while (await getMprByCode(code));
  } else {
    const existing = await getMprByCode(code);
    if (existing) {
      throw new Error(`编码已存在：${code}`);
    }
  }
  const images = JSON.stringify(input.images ?? []);
  const videos = JSON.stringify(input.videos ?? []);

  const result = await database.runAsync(
    `INSERT INTO mpr (seq, code, name, range, set_value, alarm, remark, images, videos, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    seq,
    code,
    input.name.trim(),
    input.range?.trim() ?? '',
    input.set_value?.trim() ?? '',
    input.alarm?.trim() ?? '',
    input.remark?.trim() ?? '',
    images,
    videos,
    now,
    now,
  );

  const created = await getMprById(result.lastInsertRowId);
  if (!created) {
    throw new Error('创建 MPR 记录失败');
  }
  return created;
}

/**
 * 更新 MPR 记录
 */
export async function updateMpr(id: number, input: Partial<MprInput>): Promise<MprRecord | null> {
  const database = getMprDb();
  const current = await getMprById(id);
  if (!current) return null;

  const now = nowMinute();
  // 编码唯一识别：修改编码时校验是否被其他记录占用
  const newCode = input.code?.trim() || current.code;
  if (newCode !== current.code) {
    const dup = await getMprByCode(newCode);
    if (dup && dup.id !== id) {
      throw new Error(`编码已存在：${newCode}`);
    }
  }
  const images = input.images !== undefined
    ? JSON.stringify(input.images)
    : current.images.length > 0
      ? JSON.stringify(current.images)
      : '[]';
  const videos = input.videos !== undefined
    ? JSON.stringify(input.videos)
    : current.videos.length > 0
      ? JSON.stringify(current.videos)
      : '[]';

  await database.runAsync(
    `UPDATE mpr SET
       seq = ?, code = ?, name = ?, range = ?, set_value = ?,
       alarm = ?, remark = ?, images = ?, videos = ?, updated_at = ?
     WHERE id = ?`,
    // 序号保持原值（自动生成，不允许修改）
    current.seq,
    newCode,
    input.name?.trim() ?? current.name,
    input.range?.trim() ?? current.range,
    input.set_value?.trim() ?? current.set_value,
    input.alarm?.trim() ?? current.alarm,
    input.remark?.trim() ?? current.remark,
    images,
    videos,
    now,
    id,
  );

  return getMprById(id);
}

export async function deleteMpr(id: number): Promise<void> {
  const database = getMprDb();
  await database.runAsync('DELETE FROM mpr WHERE id = ?', id);
}

/**
 * 批量导入 MPR 记录（清单导入）
 * - 相同编码已存在时更新，不存在时新增
 * - 返回导入结果统计
 */
export interface ImportProgress {
  processed: number;
  total: number;
}

/**
 * 批量导入 MPR 清单（高性能版）：
 * - 事务分块提交（默认 2000 条/事务），避免逐条自动提交
 * - 预载已有编码集合到内存，替代逐条 SELECT 去重
 * - 序号基于 MAX(seq) 本地递增，替代逐条 MAX 查询
 * - onProgress 回调每块触发，供界面展示进度
 * 编码为空时自动生成唯一编码；编码已存在则更新该记录。
 * mode='overwrite'：清单中非空字段覆盖原值，空字段保留原值；
 * mode='append'：清单中非空字段追加到原值（原值有数据时换行合并，原值为空时直接写入），空字段保留原值。
 */
export type ImportUpdateMode = 'append' | 'overwrite';

export async function importMprBatch(
  items: MprInput[],
  onProgress?: (progress: ImportProgress) => void,
  mode: ImportUpdateMode = 'overwrite',
): Promise<{ added: number; updated: number; skipped: number }> {
  const database = getMprDb();
  let added = 0;
  let updated = 0;
  let skipped = 0;

  // 预载已有编码集合
  const existingCodes = new Set<string>();
  const codeRows = await database.getAllAsync<{ code: string }>('SELECT code FROM mpr');
  for (const r of codeRows) {
    if (r.code?.trim()) existingCodes.add(r.code.trim());
  }

  // 批次内已处理的新编码（防御性去重）：同一批 items 里重复的新编码只保留第一条，
  // 后续重复行跳过（避免 UNIQUE 索引冲突导致整批回滚）。重复数据的选择由导入页面 UI 完成。
  const batchSeen = new Set<string>();

  // 当前最大序号
  const maxRow = await database.getFirstAsync<{ m: number }>(
    'SELECT COALESCE(MAX(seq), 0) AS m FROM mpr',
  );
  let nextSeq = Number(maxRow?.m ?? 0);

  const now = nowMinute();
  const CHUNK = 2000;
  const total = items.length;
  let processed = 0;

  for (let start = 0; start < total; start += CHUNK) {
    const slice = items.slice(start, start + CHUNK);
    const chunkStartLine = start + 2;
    const chunkEndLine = Math.min(start + CHUNK, total) + 1;
    try {
      await database.withTransactionAsync(async () => {
      for (const item of slice) {
        processed += 1;
        if (!item.code?.trim() && !item.name?.trim()) {
          skipped += 1;
          continue;
        }
        let code = item.code?.trim() ?? '';
        if (!code) {
          do {
            code = `MPR-${Date.now()}${Math.floor(Math.random() * 1000)}`;
          } while (existingCodes.has(code));
        }
        if (existingCodes.has(code)) {
          // 更新：overwrite 覆盖非空字段（空字段保留原值）；append 换行合并到原值
          const v = (s: string | undefined) => s?.trim() ?? '';
          if (mode === 'append') {
            await database.runAsync(
              `UPDATE mpr SET
                 name = CASE WHEN TRIM(?) = '' THEN name WHEN name IS NULL OR TRIM(name) = '' THEN ? ELSE name || char(10) || ? END,
                 range = CASE WHEN TRIM(?) = '' THEN range WHEN range IS NULL OR TRIM(range) = '' THEN ? ELSE range || char(10) || ? END,
                 set_value = CASE WHEN TRIM(?) = '' THEN set_value WHEN set_value IS NULL OR TRIM(set_value) = '' THEN ? ELSE set_value || char(10) || ? END,
                 alarm = CASE WHEN TRIM(?) = '' THEN alarm WHEN alarm IS NULL OR TRIM(alarm) = '' THEN ? ELSE alarm || char(10) || ? END,
                 remark = CASE WHEN TRIM(?) = '' THEN remark WHEN remark IS NULL OR TRIM(remark) = '' THEN ? ELSE remark || char(10) || ? END,
                 updated_at = ?
               WHERE code = ?`,
              v(item.name), v(item.name), v(item.name),
              v(item.range), v(item.range), v(item.range),
              v(item.set_value), v(item.set_value), v(item.set_value),
              v(item.alarm), v(item.alarm), v(item.alarm),
              v(item.remark), v(item.remark), v(item.remark),
              now,
              code,
            );
          } else {
            await database.runAsync(
              `UPDATE mpr SET
                 name = CASE WHEN TRIM(?) = '' THEN name ELSE ? END,
                 range = CASE WHEN TRIM(?) = '' THEN range ELSE ? END,
                 set_value = CASE WHEN TRIM(?) = '' THEN set_value ELSE ? END,
                 alarm = CASE WHEN TRIM(?) = '' THEN alarm ELSE ? END,
                 remark = CASE WHEN TRIM(?) = '' THEN remark ELSE ? END,
                 updated_at = ?
               WHERE code = ?`,
              v(item.name), v(item.name),
              v(item.range), v(item.range),
              v(item.set_value), v(item.set_value),
              v(item.alarm), v(item.alarm),
              v(item.remark), v(item.remark),
              now,
              code,
            );
          }
          updated += 1;
        } else {
          // 本批内重复的新编码：跳过后续行（首条已由页面 UI 选择保留）
          if (batchSeen.has(code)) {
            skipped += 1;
            continue;
          }
          batchSeen.add(code);
          nextSeq += 1;
          await database.runAsync(
            `INSERT INTO mpr (seq, code, name, range, set_value, alarm, remark, images, videos, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            nextSeq,
            code,
            item.name?.trim() ?? '',
            item.range?.trim() ?? '',
            item.set_value?.trim() ?? '',
            item.alarm?.trim() ?? '',
            item.remark?.trim() ?? '',
            JSON.stringify(item.images ?? []),
            JSON.stringify(item.videos ?? []),
            now,
            now,
          );
          existingCodes.add(code);
          added += 1;
        }
      }
      });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      throw new Error(
        `导入中断：Excel 第 ${chunkStartLine}-${chunkEndLine} 行的批次写入失败，该批次已回滚（不会写入部分数据）。原因：${reason}。请检查该区间数据的编码重复、字段长度或格式后重试（本次已处理 ${processed} 条）`,
      );
    }
    onProgress?.({ processed, total });
    // 让出事件循环，刷新进度 UI
    if (start + CHUNK < total) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  return { added, updated, skipped };
}

/** 用于报警筛选的统计：是否有填写报警信息的记录 */
export function hasAlarmText(item: MprRecord): boolean {
  return Boolean(item.alarm?.trim());
}
