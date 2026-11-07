import * as SQLite from 'expo-sqlite';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';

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
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_equipment_code ON equipment(code);
    CREATE INDEX IF NOT EXISTS idx_equipment_seq ON equipment(seq);
  `);
  // 升版增量：编码作为唯一识别码，增加唯一索引（兼容旧数据存在重复编码的情况，不删数据、不重建表）
  try {
    database.execSync('CREATE UNIQUE INDEX IF NOT EXISTS idx_equipment_code_unique ON equipment(code)');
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
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export interface QueryFilter {
  keyword?: string;
  level?: string;
}

/**
 * 查询设备列表，支持关键词（编码/名称/备注）与分级筛选
 */
export async function queryEquipment(filter?: QueryFilter): Promise<Equipment[]> {
  const database = getDb();
  const conditions: string[] = [];
  const params: SQLite.SQLiteBindParams = [];

  if (filter?.keyword?.trim()) {
    const kw = `%${filter.keyword.trim()}%`;
    conditions.push('(code LIKE ? OR name LIKE ? OR remark LIKE ? OR body_location LIKE ? OR operator_location LIKE ? OR power_location LIKE ? OR gas_location LIKE ?)');
    params.push(kw, kw, kw, kw, kw, kw, kw);
  }
  if (filter?.level?.trim()) {
    conditions.push('level = ?');
    params.push(filter.level.trim());
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `SELECT * FROM equipment ${where} ORDER BY seq ASC, id ASC`;
  const rows = await database.getAllAsync<Record<string, unknown>>(sql, params);
  return rows.map(rowToEquipment);
}

export async function getEquipmentById(id: number): Promise<Equipment | null> {
  const database = getDb();
  const row = await database.getFirstAsync<Record<string, unknown>>(
    'SELECT * FROM equipment WHERE id = ?',
    id,
  );
  return row ? rowToEquipment(row) : null;
}

export async function getEquipmentByCode(code: string): Promise<Equipment | null> {
  const database = getDb();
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
  const now = new Date().toISOString();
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

  const result = await database.runAsync(
    `INSERT INTO equipment (seq, code, name, body_location, operator_location, power_location, gas_location, level, remark, images, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

  const now = new Date().toISOString();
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

  await database.runAsync(
    `UPDATE equipment SET
       seq = ?, code = ?, name = ?, body_location = ?, operator_location = ?,
       power_location = ?, gas_location = ?, level = ?, remark = ?, images = ?, updated_at = ?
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
export async function importEquipmentBatch(
  items: EquipmentInput[],
): Promise<{ added: number; updated: number; skipped: number }> {
  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const item of items) {
    if (!item.code?.trim() && !item.name?.trim()) {
      skipped += 1;
      continue;
    }
    const existing = item.code?.trim() ? await getEquipmentByCode(item.code) : null;
    if (existing) {
      await updateEquipment(existing.id, {
        name: item.name || existing.name,
        body_location: item.body_location || existing.body_location,
        operator_location: item.operator_location || existing.operator_location,
        power_location: item.power_location || existing.power_location,
        gas_location: item.gas_location || existing.gas_location,
        level: item.level || existing.level,
        remark: item.remark || existing.remark,
      });
      updated += 1;
    } else {
      await createEquipment(item);
      added += 1;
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
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) {
    return uri;
  }
  await FileSystem.copyAsync({ from: uri, to: target });
  return target;
}
