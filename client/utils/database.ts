import * as SQLite from 'expo-sqlite';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { toLikePattern } from './search';
import { nowMinute } from './datetime';

/**
 * 设备台账数据模型
 */
export interface Equipment {
  id: number;
  /** 序号 */
  seq: number;
  /** 编码 */
  code: string;
  /** 名称 */
  name: string;
  /** 本体位置 */
  body_location: string;
  /** 操作机构位置 */
  operator_location: string;
  /** 供电位置 */
  power_location: string;
  /** 气源位置 */
  gas_location: string;
  /** 分级 */
  level: string;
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

export interface EquipmentInput {
  seq?: number;
  code: string;
  name: string;
  body_location?: string;
  operator_location?: string;
  power_location?: string;
  gas_location?: string;
  level?: string;
  remark?: string;
  images?: string[];
  videos?: string[];
}

let db: SQLite.SQLiteDatabase | null = null;

export function getDb(): SQLite.SQLiteDatabase {
  if (!db) {
    db = SQLite.openDatabaseSync('equipment.db');
    initTables();
  }
  return db;
}

function initTables(): void {
  const database = db!;
  database.execSync(`
    CREATE TABLE IF NOT EXISTS equipment (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seq INTEGER NOT NULL DEFAULT 0,
      code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      body_location TEXT NOT NULL DEFAULT '',
      operator_location TEXT NOT NULL DEFAULT '',
      power_location TEXT NOT NULL DEFAULT '',
      gas_location TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT '',
      remark TEXT NOT NULL DEFAULT '',
      images TEXT NOT NULL DEFAULT '[]',
      videos TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_equipment_code ON equipment(code);
    CREATE INDEX IF NOT EXISTS idx_equipment_seq ON equipment(seq);
  `);
  // 升版增量：按修改时间倒序索引。台账可能有 20 万条以上，
  // 没有索引时每次「按修改时间倒序取一页」都要全表排序，表现为列表长时间加载不出来。
  try {
    database.execSync(
      'CREATE INDEX IF NOT EXISTS idx_equipment_updated_at ON equipment(updated_at DESC, created_at DESC, id DESC)',
    );
  } catch {
    // 建索引失败不阻塞启动，查询仍可用（只是慢一些）
  }
  // 升版增量：编码作为唯一识别码，增加唯一索引（兼容旧数据存在重复编码的情况，不删数据、不重建表）
  try {
    database.execSync('CREATE UNIQUE INDEX IF NOT EXISTS idx_equipment_code_unique ON equipment(code)');
  } catch {
    // 旧数据存在重复编码时跳过唯一索引；应用层新增/修改仍会校验编码唯一
  }
  // 升版增量：视频附件字段（旧库无此列时补充）
  try {
    database.execSync("ALTER TABLE equipment ADD COLUMN videos TEXT NOT NULL DEFAULT '[]'");
  } catch {
    // 列已存在时忽略
  }
  // 升版增量：存量数据默认修改时间（一次性迁移，用户要求统一赋 2026-11-13 12:00）
  try {
    const row = database.getFirstSync<{ user_version: number }>('PRAGMA user_version');
    if ((row?.user_version ?? 0) < 2) {
      database.execSync("UPDATE equipment SET updated_at = '2026-11-13T12:00'");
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

function rowToEquipment(row: Record<string, unknown>): Equipment {
  return {
    id: Number(row.id),
    seq: Number(row.seq || 0),
    code: String(row.code || ''),
    name: String(row.name || ''),
    body_location: String(row.body_location || ''),
    operator_location: String(row.operator_location || ''),
    power_location: String(row.power_location || ''),
    gas_location: String(row.gas_location || ''),
    level: String(row.level || ''),
    remark: String(row.remark || ''),
    images: parseImages(String(row.images || '[]')),
    videos: parseVideos(String(row.videos || '[]')),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export interface QueryFilter {
  keyword?: string;
  level?: string;
  /** 关键词匹配范围：code=仅编码（默认 all），name=仅名称，all=编码/名称/位置等全字段 */
  field?: 'code' | 'name' | 'all';
  /** 轻量模式：只取列表需要的文本字段，不读 images/videos 大字段（避免一次性撑爆 JS/Java 堆） */
  lite?: boolean;
  /** 分页：本页最大条数（>0 时生效） */
  limit?: number;
  /** 分页：偏移量 */
  offset?: number;
  /** 只取修改时间不早于该值的记录（ISO 分钟串，与 updated_at 同格式） */
  updatedAfter?: string;
  /** 编码首字符筛选（EQL 首页 0/1/2/9 标签） */
  codeFirstChar?: string;
}

/**
 * 轻量字段投影：排除 images/videos。
 * 选择列表只需要编码/名称/位置等文本字段，读大字段是纯浪费，且在本机数据量大时会 OOM。
 */
const LITE_COLUMNS =
  'id, seq, code, name, body_location, operator_location, power_location, gas_location, level, remark, created_at, updated_at';

/** 组装 WHERE 与绑定参数（queryEquipment / countEquipment 共用，保证过滤条件一致） */
function buildEquipmentWhere(filter?: QueryFilter): {
  where: string;
  params: SQLite.SQLiteBindValue[];
} {
  const conditions: string[] = [];
  const params: SQLite.SQLiteBindValue[] = [];

  if (filter?.keyword?.trim()) {
    const kw = toLikePattern(filter.keyword.trim());
    const field = filter.field ?? 'all';
    if (field === 'code') {
      conditions.push('code LIKE ? ESCAPE \'\\\'');
      params.push(kw);
    } else if (field === 'name') {
      conditions.push('name LIKE ? ESCAPE \'\\\'');
      params.push(kw);
    } else {
      conditions.push(
        '(code LIKE ? ESCAPE \'\\\' OR name LIKE ? ESCAPE \'\\\' OR remark LIKE ? ESCAPE \'\\\' OR body_location LIKE ? ESCAPE \'\\\' OR operator_location LIKE ? ESCAPE \'\\\' OR power_location LIKE ? ESCAPE \'\\\' OR gas_location LIKE ? ESCAPE \'\\\')',
      );
      params.push(kw, kw, kw, kw, kw, kw, kw);
    }
  }
  if (filter?.level?.trim()) {
    conditions.push('level = ?');
    params.push(filter.level.trim());
  }
  if (filter?.updatedAfter?.trim()) {
    conditions.push('updated_at >= ?');
    params.push(filter.updatedAfter.trim());
  }
  if (filter?.codeFirstChar?.trim()) {
    conditions.push('substr(code, 1, 1) = ?');
    params.push(filter.codeFirstChar.trim());
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { where, params };
}

/**
 * 查询设备列表，支持关键词（编码/名称/备注，* 通配符）与分级筛选；
 * lite=true 时不读 images/videos；limit/offset 用于分页。
 */
export async function queryEquipment(filter?: QueryFilter): Promise<Equipment[]> {
  const database = getDb();
  const { where, params } = buildEquipmentWhere(filter);
  const columns = filter?.lite ? LITE_COLUMNS : '*';
  const limit =
    typeof filter?.limit === 'number' && Number.isFinite(filter.limit) && filter.limit > 0
      ? Math.floor(filter.limit)
      : 0;
  const offset =
    typeof filter?.offset === 'number' && Number.isFinite(filter.offset) && filter.offset > 0
      ? Math.floor(filter.offset)
      : 0;

  const page = limit > 0 ? ' LIMIT ? OFFSET ?' : '';
  // 默认按修改/新增时间由新到旧展示（updated_at 兜底 created_at/id）
  const sql = `SELECT ${columns} FROM equipment ${where} ORDER BY updated_at DESC, created_at DESC, id DESC${page}`;
  const bind: SQLite.SQLiteBindValue[] = limit > 0 ? [...params, limit, offset] : params;
  const rows = await database.getAllAsync<Record<string, unknown>>(sql, bind);
  return rows.map(rowToEquipment);
}

/**
 * 按 id 批量查询设备（分块 IN 查询，默认只取轻量文本字段）。
 *
 * ELA 只关心自己管理的设备（meta 里登记过的 id），用它替代全表扫描：
 * 台账可能有 20 万条以上，全表读取会长时间阻塞甚至把 JS/Java 堆打满。
 */
export async function queryEquipmentByIds(ids: number[], lite = true): Promise<Equipment[]> {
  const database = getDb();
  const clean = ids.filter((n) => Number.isFinite(n) && n > 0);
  if (clean.length === 0) return [];
  const columns = lite ? LITE_COLUMNS : '*';
  const CHUNK = 200;
  const out: Equipment[] = [];
  for (let i = 0; i < clean.length; i += CHUNK) {
    const chunk = clean.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = await database.getAllAsync<Record<string, unknown>>(
      `SELECT ${columns} FROM equipment WHERE id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) out.push(rowToEquipment(row));
  }
  return out;
}

/** 统计满足条件的设备条数（与 queryEquipment 过滤条件一致） */export async function countEquipment(filter?: QueryFilter): Promise<number> {
  const database = getDb();
  const { where, params } = buildEquipmentWhere(filter);
  const row = await database.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM equipment ${where}`,
    params,
  );
  return Number(row?.c ?? 0);
}

export async function getEquipmentById(id: number): Promise<Equipment | null> {
  const database = getDb();
  const row = await database.getFirstAsync<Record<string, unknown>>(
    'SELECT * FROM equipment WHERE id = ?',
    id,
  );
  return row ? rowToEquipment(row) : null;
}

/**
 * 按编码批量取记录 id（导入后建立「编码 → EQL id」映射，用于写 ELA 扩展属性）。
 * 分块 IN 查询，避免逐条查询在无唯一索引时退化成全表扫描。
 */
export async function getEquipmentIdsByCodes(codes: string[]): Promise<Map<string, number>> {
  const database = getDb();
  const clean = Array.from(new Set(codes.map((c) => c.trim()).filter(Boolean)));
  const map = new Map<string, number>();
  const CHUNK = 300;
  for (let i = 0; i < clean.length; i += CHUNK) {
    const chunk = clean.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = await database.getAllAsync<{ id: number; code: string }>(
      `SELECT id, code FROM equipment WHERE code IN (${placeholders})`,
      chunk,
    );
    for (const r of rows) {
      if (r?.code) map.set(String(r.code).trim(), Number(r.id));
    }
  }
  return map;
}

export async function getEquipmentByCode(code: string): Promise<Equipment | null> {  const database = getDb();
  const trimmed = code.trim();
  if (!trimmed) return null;
  const row = await database.getFirstAsync<Record<string, unknown>>(
    'SELECT * FROM equipment WHERE code = ? ORDER BY id DESC',
    trimmed,
  );
  return row ? rowToEquipment(row) : null;
}

async function nextSeq(database: SQLite.SQLiteDatabase): Promise<number> {
  const row = await database.getFirstAsync<{ m: number }>(
    'SELECT COALESCE(MAX(seq), 0) AS m FROM equipment',
  );
  return Number(row?.m ?? 0) + 1;
}

/**
 * 新增设备记录；序号自动生成，编码作为唯一识别码（重复编码拒绝）
 */
export async function createEquipment(input: EquipmentInput): Promise<Equipment> {
  const database = getDb();
  const now = nowMinute();
  // 序号自动生成，忽略外部传入的 seq
  const seq = await nextSeq(database);
  let code = input.code.trim();
  if (!code) {
    // 编码为空时自动生成唯一编码
    do {
      code = `EQ-${Date.now()}${Math.floor(Math.random() * 1000)}`;
    } while (await getEquipmentByCode(code));
  } else {
    const existing = await getEquipmentByCode(code);
    if (existing) {
      throw new Error(`编码已存在：${code}`);
    }
  }
  const images = JSON.stringify(input.images ?? []);
  const videos = JSON.stringify(input.videos ?? []);

  const result = await database.runAsync(
    `INSERT INTO equipment (seq, code, name, body_location, operator_location, power_location, gas_location, level, remark, images, videos, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    seq,
    code,
    input.name.trim(),
    input.body_location?.trim() ?? '',
    input.operator_location?.trim() ?? '',
    input.power_location?.trim() ?? '',
    input.gas_location?.trim() ?? '',
    input.level?.trim() ?? '',
    input.remark?.trim() ?? '',
    images,
    videos,
    now,
    now,
  );

  const created = await getEquipmentById(result.lastInsertRowId);
  if (!created) {
    throw new Error('创建设备记录失败');
  }
  return created;
}

/**
 * 更新设备记录
 */
export async function updateEquipment(id: number, input: Partial<EquipmentInput>): Promise<Equipment | null> {
  const database = getDb();
  const current = await getEquipmentById(id);
  if (!current) return null;

  const now = nowMinute();
  // 编码唯一识别：修改编码时校验是否被其他记录占用
  const newCode = input.code?.trim() || current.code;
  if (newCode !== current.code) {
    const dup = await getEquipmentByCode(newCode);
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
    `UPDATE equipment SET
       seq = ?, code = ?, name = ?, body_location = ?, operator_location = ?,
       power_location = ?, gas_location = ?, level = ?, remark = ?, images = ?, videos = ?, updated_at = ?
     WHERE id = ?`,
    // 序号保持原值（自动生成，不允许修改）
    current.seq,
    newCode,
    input.name?.trim() ?? current.name,
    input.body_location?.trim() ?? current.body_location,
    input.operator_location?.trim() ?? current.operator_location,
    input.power_location?.trim() ?? current.power_location,
    input.gas_location?.trim() ?? current.gas_location,
    input.level?.trim() ?? current.level,
    input.remark?.trim() ?? current.remark,
    images,
    videos,
    now,
    id,
  );

  return getEquipmentById(id);
}

export async function deleteEquipment(id: number): Promise<void> {
  const database = getDb();
  await database.runAsync('DELETE FROM equipment WHERE id = ?', id);
}

/**
 * 批量导入设备记录（用于清单导入）
 * - 相同编码已存在时更新，不存在时新增
 * - 返回导入结果统计
 */
export interface ImportProgress {
  processed: number;
  total: number;
}

/**
 * 批量导入设备清单（高性能版）：
 * - 事务分块提交（默认 2000 条/事务），避免逐条自动提交
 * - 预载已有编码集合到内存，替代逐条 SELECT 去重
 * - 序号基于 MAX(seq) 本地递增，替代逐条 MAX 查询
 * - onProgress 回调每块触发，供界面展示进度
 * 编码为空时自动生成唯一编码；编码已存在则更新该记录。
 * mode='overwrite'：清单中非空字段覆盖原值，空字段保留原值；
 * mode='append'：清单中非空字段追加到原值（原值有数据时换行合并，原值为空时直接写入），空字段保留原值。
 */
export type ImportUpdateMode = 'append' | 'overwrite';

export async function importEquipmentBatch(
  items: EquipmentInput[],
  onProgress?: (progress: ImportProgress) => void,
  mode: ImportUpdateMode = 'overwrite',
): Promise<{ added: number; updated: number; skipped: number }> {
  const database = getDb();
  let added = 0;
  let updated = 0;
  let skipped = 0;

  // 预载已有编码集合
  const existingCodes = new Set<string>();
  const codeRows = await database.getAllAsync<{ code: string }>('SELECT code FROM equipment');
  for (const r of codeRows) {
    if (r.code?.trim()) existingCodes.add(r.code.trim());
  }

  // 批次内已处理的新编码（防御性去重）：同一批 items 里重复的新编码只保留第一条，
  // 后续重复行跳过（避免 UNIQUE 索引冲突导致整批回滚）。重复数据的选择由导入页面 UI 完成。
  const batchSeen = new Set<string>();

  // 当前最大序号
  const maxRow = await database.getFirstAsync<{ m: number }>(
    'SELECT COALESCE(MAX(seq), 0) AS m FROM equipment',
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
            code = `EQ-${Date.now()}${Math.floor(Math.random() * 1000)}`;
          } while (existingCodes.has(code));
        }
        if (existingCodes.has(code)) {
          // 更新：overwrite 覆盖非空字段（空字段保留原值）；append 换行合并到原值
          const v = (s: string | undefined) => s?.trim() ?? '';
          if (mode === 'append') {
            await database.runAsync(
              `UPDATE equipment SET
                 name = CASE WHEN TRIM(?) = '' THEN name WHEN name IS NULL OR TRIM(name) = '' THEN ? ELSE name || char(10) || ? END,
                 body_location = CASE WHEN TRIM(?) = '' THEN body_location WHEN body_location IS NULL OR TRIM(body_location) = '' THEN ? ELSE body_location || char(10) || ? END,
                 operator_location = CASE WHEN TRIM(?) = '' THEN operator_location WHEN operator_location IS NULL OR TRIM(operator_location) = '' THEN ? ELSE operator_location || char(10) || ? END,
                 power_location = CASE WHEN TRIM(?) = '' THEN power_location WHEN power_location IS NULL OR TRIM(power_location) = '' THEN ? ELSE power_location || char(10) || ? END,
                 gas_location = CASE WHEN TRIM(?) = '' THEN gas_location WHEN gas_location IS NULL OR TRIM(gas_location) = '' THEN ? ELSE gas_location || char(10) || ? END,
                 level = CASE WHEN TRIM(?) = '' THEN level WHEN level IS NULL OR TRIM(level) = '' THEN ? ELSE level || char(10) || ? END,
                 remark = CASE WHEN TRIM(?) = '' THEN remark WHEN remark IS NULL OR TRIM(remark) = '' THEN ? ELSE remark || char(10) || ? END,
                 updated_at = ?
               WHERE code = ?`,
              v(item.name), v(item.name), v(item.name),
              v(item.body_location), v(item.body_location), v(item.body_location),
              v(item.operator_location), v(item.operator_location), v(item.operator_location),
              v(item.power_location), v(item.power_location), v(item.power_location),
              v(item.gas_location), v(item.gas_location), v(item.gas_location),
              v(item.level), v(item.level), v(item.level),
              v(item.remark), v(item.remark), v(item.remark),
              now,
              code,
            );
          } else {
            await database.runAsync(
              `UPDATE equipment SET
                 name = CASE WHEN TRIM(?) = '' THEN name ELSE ? END,
                 body_location = CASE WHEN TRIM(?) = '' THEN body_location ELSE ? END,
                 operator_location = CASE WHEN TRIM(?) = '' THEN operator_location ELSE ? END,
                 power_location = CASE WHEN TRIM(?) = '' THEN power_location ELSE ? END,
                 gas_location = CASE WHEN TRIM(?) = '' THEN gas_location ELSE ? END,
                 level = CASE WHEN TRIM(?) = '' THEN level ELSE ? END,
                 remark = CASE WHEN TRIM(?) = '' THEN remark ELSE ? END,
                 updated_at = ?
               WHERE code = ?`,
              v(item.name), v(item.name),
              v(item.body_location), v(item.body_location),
              v(item.operator_location), v(item.operator_location),
              v(item.power_location), v(item.power_location),
              v(item.gas_location), v(item.gas_location),
              v(item.level), v(item.level),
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
            `INSERT INTO equipment (seq, code, name, body_location, operator_location, power_location, gas_location, level, remark, images, videos, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            nextSeq,
            code,
            item.name?.trim() ?? '',
            item.body_location?.trim() ?? '',
            item.operator_location?.trim() ?? '',
            item.power_location?.trim() ?? '',
            item.gas_location?.trim() ?? '',
            item.level?.trim() ?? '',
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

export function getAllLevels(items: Equipment[]): string[] {
  const levels = items.map((i) => i.level.trim()).filter(Boolean);
  return Array.from(new Set(levels));
}

/**
 * 图片目录：确保应用文档目录下的 images 子目录存在
 */
export async function ensureImageDirectory(): Promise<string> {
  if (Platform.OS === 'web') {
    return '';
  }
  const dir = `${FileSystem.documentDirectory}equipment-images/`;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir;
}

/**
 * 将图片临时/缓存文件复制到应用图片目录，返回持久化路径
 */
export async function persistImage(uri: string): Promise<string> {
  if (Platform.OS === 'web') {
    return uri;
  }
  const dir = await ensureImageDirectory();
  const extMatch = uri.match(/\.(jpg|jpeg|png|webp|heic|gif)(\?|$)/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
  const filename = `${Date.now()}_${Math.floor(Math.random() * 100000)}.${ext}`;
  const target = `${dir}${filename}`;
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists) {
      await FileSystem.copyAsync({ from: uri, to: target });
      return target;
    }
    // content:// 等临时授权 URI：getInfoAsync 可能返回不存在，仍尝试复制到文档目录，避免重启后失效
    await FileSystem.copyAsync({ from: uri, to: target });
    return target;
  } catch {
    return uri;
  }
}

/**
 * 视频目录：确保应用文档目录下的 equipment-videos 子目录存在
 */
export async function ensureVideoDirectory(): Promise<string> {
  if (Platform.OS === 'web') {
    return '';
  }
  const dir = `${FileSystem.documentDirectory}equipment-videos/`;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir;
}

/**
 * 将视频临时/缓存文件复制到应用视频目录，返回持久化路径
 */
export async function persistVideo(uri: string): Promise<string> {
  if (Platform.OS === 'web') {
    return uri;
  }
  const dir = await ensureVideoDirectory();
  const extMatch = uri.match(/\.(mp4|mov|m4v|avi|mkv|webm|3gp)(\?|$)/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'mp4';
  const filename = `${Date.now()}_${Math.floor(Math.random() * 100000)}.${ext}`;
  const target = `${dir}${filename}`;
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists) {
      await FileSystem.copyAsync({ from: uri, to: target });
      return target;
    }
    // content:// 等临时授权 URI：仍尝试复制到文档目录，避免重启后失效
    await FileSystem.copyAsync({ from: uri, to: target });
    return target;
  } catch {
    return uri;
  }
}
