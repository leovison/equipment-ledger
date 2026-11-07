import * as SQLite from 'expo-sqlite';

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
}

let mprDb: SQLite.SQLiteDatabase | null = null;

export function getMprDb(): SQLite.SQLiteDatabase {
  if (!mprDb) {
    mprDb = SQLite.openDatabaseSync('equipment.db');
    initMprTables();
  }
  return mprDb;
}

function initMprTables(): void {
  const database = mprDb!;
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
}

function parseImages(raw: string): string[] {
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
    const kw = `%${filter.keyword.trim()}%`;
    conditions.push('(code LIKE ? OR name LIKE ? OR range LIKE ? OR set_value LIKE ? OR alarm LIKE ? OR remark LIKE ?)');
    params.push(kw, kw, kw, kw, kw, kw);
  }
  if (filter?.alarm === 'has') {
    conditions.push("TRIM(alarm) <> ''");
  }
  if (filter?.alarm === 'none') {
    conditions.push("TRIM(alarm) = ''");
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `SELECT * FROM mpr ${where} ORDER BY seq ASC, id ASC`;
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
  const now = new Date().toISOString();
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

  const result = await database.runAsync(
    `INSERT INTO mpr (seq, code, name, range, set_value, alarm, remark, images, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    seq,
    code,
    input.name.trim(),
    input.range?.trim() ?? '',
    input.set_value?.trim() ?? '',
    input.alarm?.trim() ?? '',
    input.remark?.trim() ?? '',
    images,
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

  const now = new Date().toISOString();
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

  await database.runAsync(
    `UPDATE mpr SET
       seq = ?, code = ?, name = ?, range = ?, set_value = ?,
       alarm = ?, remark = ?, images = ?, updated_at = ?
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
export async function importMprBatch(
  items: MprInput[],
): Promise<{ added: number; updated: number; skipped: number }> {
  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const item of items) {
    if (!item.code?.trim() && !item.name?.trim()) {
      skipped += 1;
      continue;
    }
    const existing = item.code?.trim() ? await getMprByCode(item.code) : null;
    if (existing) {
      await updateMpr(existing.id, {
        name: item.name || existing.name,
        range: item.range || existing.range,
        set_value: item.set_value || existing.set_value,
        alarm: item.alarm || existing.alarm,
        remark: item.remark || existing.remark,
      });
      updated += 1;
    } else {
      await createMpr(item);
      added += 1;
    }
  }

  return { added, updated, skipped };
}

/** 用于报警筛选的统计：是否有填写报警信息的记录 */
export function hasAlarmText(item: MprRecord): boolean {
  return Boolean(item.alarm?.trim());
}
