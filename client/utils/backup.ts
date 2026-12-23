/**
 * LIB 数据备份与恢复
 *
 * 备份范围（用户可多选）：
 * - eql：EQL 设备台账（equipment 表全部记录，含 images / videos 字段）
 * - mpr：MPR 仪表台账（mpr 表全部记录，含 images / videos 字段）
 * - ela：电气图数据（AsyncStorage 里的 ela_elec_meta_v1，含设备坐标 x/y、手动布局标记、
 *        连线走线微调 edgeShifts 等图形位置信息）
 *
 * 媒体实体文件（equipment-images/、equipment-videos/）单独复制到备份目录的 media/ 下。
 * 恢复时用备份内容覆盖当前数据，并把媒体路径重写为当前设备目录，保证换机后图片视频仍可打开。
 *
 * 注意：备份目录由用户通过系统目录选择器指定，Android 上通常是 SAF 的 content:// 目录，
 * 这类目录不能使用 File.create / File.copy，必须用 Directory.createDirectory / createFile 创建，
 * 再用 File.write 写入字节。以下实现统一走 SAF 兼容路径。
 */
import { Directory, File, Paths } from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getDb, ensureImageDirectory, ensureVideoDirectory } from './database';
import { getMprDb } from './mpr-database';

export type BackupScope = 'eql' | 'mpr' | 'ela';

export const SCOPE_LABELS: Record<BackupScope, string> = {
  eql: 'EQL 设备台账',
  mpr: 'MPR 仪表台账',
  ela: 'ELA 电气图（含图形位置）',
};

export const ALL_SCOPES: BackupScope[] = ['eql', 'mpr', 'ela'];

/** ELA 电气扩展属性在 AsyncStorage 中的键（与 lib/electrical/storage.ts 保持一致） */
const ELA_META_KEY = 'ela_elec_meta_v1';
/** 闪退自愈计数键：恢复数据后清零，避免被上一次异常计数误判为崩溃循环 */
const ELA_GUARD_KEY = 'ela_render_guard_v1';

const MANIFEST_NAME = 'manifest.json';
const BACKUP_PREFIX = 'LIB_Backup_';
const IMAGE_DIR = 'equipment-images';
const VIDEO_DIR = 'equipment-videos';

/** 备份清单结构 */
export interface BackupManifest {
  app: 'LIB';
  kind: 'lib-backup';
  format: 1;
  createdAt: string;
  scopes: BackupScope[];
  counts: {
    equipment: number;
    mpr: number;
    ela: number;
    images: number;
    videos: number;
  };
  equipment?: Record<string, unknown>[];
  mpr?: Record<string, unknown>[];
  ela?: Record<string, unknown>;
  media: { images: string[]; videos: string[] };
}

export interface BackupResult {
  dirUri: string;
  dirName: string;
  createdAt: string;
  scopes: BackupScope[];
  counts: BackupManifest['counts'];
}

export interface RestoreResult {
  scopes: BackupScope[];
  equipment: number;
  mpr: number;
  ela: number;
  images: number;
  videos: number;
  /** 因唯一编码冲突等原因未写入的记录数 */
  skipped: number;
}

/** 时间戳：20261223_1035 */
function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

/** 取文件 / 目录名，兼容 SAF 的 content:// 编码路径 */
function nameOf(node: File | Directory): string {
  let s = node.uri ?? '';
  const q = s.indexOf('?');
  if (q >= 0) s = s.slice(0, q);
  try {
    s = decodeURIComponent(s);
  } catch {
    // 保持原样
  }
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  const idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf(':'));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function parseUriList(raw: unknown): string[] {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** 列出目录下的文件（目录不存在或读取失败时返回空） */
function listFiles(dir: Directory): File[] {
  try {
    if (!dir.exists) return [];
    return dir.list().filter((it): it is File => it instanceof File);
  } catch {
    return [];
  }
}

/** 列出目录下的子目录 */
function listDirs(dir: Directory): Directory[] {
  try {
    if (!dir.exists) return [];
    return dir.list().filter((it): it is Directory => it instanceof Directory);
  } catch {
    return [];
  }
}

/** 在目录下创建子目录（已存在则直接返回），兼容 SAF */
function ensureDir(parent: Directory, name: string): Directory {
  const existing = listDirs(parent).find((d) => nameOf(d) === name);
  if (existing) return existing;
  return parent.createDirectory(name);
}

/** 在目录下创建文件并写入文本，兼容 SAF */
function writeTextFile(dir: Directory, name: string, text: string): void {
  const existing = listFiles(dir).find((f) => nameOf(f) === name);
  const file = existing ?? dir.createFile(name, 'application/json');
  file.write(text);
}

/** 读取目录下的文本文件 */
async function readTextFile(dir: Directory, name: string): Promise<string | null> {
  try {
    const existing = listFiles(dir).find((f) => nameOf(f) === name);
    if (!existing) return null;
    return await existing.text();
  } catch {
    return null;
  }
}

/** 把源文件写入目标目录：本地目录用原生 copy，SAF 目录用 createFile + write(bytes) */
async function copyInto(src: File, destDir: Directory, name: string): Promise<boolean> {
  const isSaf = destDir.uri.startsWith('content://');
  if (!isSaf) {
    try {
      const target = new File(destDir, name);
      if (target.exists) target.delete();
      src.copy(target);
      return true;
    } catch {
      // 走字节兜底
    }
  }
  try {
    const data = await src.bytes();
    const existing = listFiles(destDir).find((f) => nameOf(f) === name);
    const target = existing ?? destDir.createFile(name, 'application/octet-stream');
    target.write(data);
    return true;
  } catch (e) {
    console.warn('[backup] copy failed', name, e);
    return false;
  }
}

/** 让用户选择一个目录（备份存放位置 / 恢复来源目录） */
export async function pickDirectory(): Promise<Directory | null> {
  try {
    const picked = await Directory.pickDirectoryAsync();
    // pickDirectoryAsync 返回原生实例，这里重新包装成 JS 层 Directory（带 name / list 等方法）
    return picked ? new Directory(picked.uri) : null;
  } catch (e) {
    // 用户取消时部分平台会抛错，统一返回 null 由调用方提示
    console.warn('[backup] pickDirectory failed', e);
    return null;
  }
}

/**
 * 在指定目录下创建备份。
 * @param target 用户选定的存放目录
 * @param scopes 备份范围
 */
export async function createBackup(target: Directory, scopes: BackupScope[]): Promise<BackupResult> {
  const useEql = scopes.includes('eql');
  const useMpr = scopes.includes('mpr');
  const useEla = scopes.includes('ela');

  const createdAt = new Date().toISOString();
  const dirName = `${BACKUP_PREFIX}${stamp()}`;
  const dir = ensureDir(target, dirName);

  const db = getDb();

  // 1) 数据清单
  const equipment = useEql
    ? db.getAllSync<Record<string, unknown>>('SELECT * FROM equipment ORDER BY id')
    : [];
  let mpr: Record<string, unknown>[] = [];
  if (useMpr) {
    const mdb = getMprDb();
    mpr = mdb.getAllSync<Record<string, unknown>>('SELECT * FROM mpr ORDER BY id');
  }
  let ela: Record<string, unknown> | undefined;
  if (useEla) {
    const raw = await AsyncStorage.getItem(ELA_META_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') ela = parsed as Record<string, unknown>;
      } catch {
        ela = undefined;
      }
    }
    ela = ela ?? {};
  }

  // 2) 媒体实体文件
  const mediaDir = ensureDir(dir, 'media');
  const imageOut = ensureDir(mediaDir, 'images');
  const videoOut = ensureDir(mediaDir, 'videos');

  const imageNames: string[] = [];
  const videoNames: string[] = [];
  if (useEql || useMpr) {
    for (const f of listFiles(new Directory(Paths.document, IMAGE_DIR))) {
      const name = nameOf(f);
      if (!name) continue;
      if (await copyInto(f, imageOut, name)) imageNames.push(name);
    }
    for (const f of listFiles(new Directory(Paths.document, VIDEO_DIR))) {
      const name = nameOf(f);
      if (!name) continue;
      if (await copyInto(f, videoOut, name)) videoNames.push(name);
    }
  }

  // 3) 清单文件
  const manifest: BackupManifest = {
    app: 'LIB',
    kind: 'lib-backup',
    format: 1,
    createdAt,
    scopes,
    counts: {
      equipment: equipment.length,
      mpr: mpr.length,
      ela: ela ? Object.keys(ela).length : 0,
      images: imageNames.length,
      videos: videoNames.length,
    },
    equipment: useEql ? equipment : undefined,
    mpr: useMpr ? mpr : undefined,
    ela: useEla ? ela : undefined,
    media: { images: imageNames, videos: videoNames },
  };
  writeTextFile(dir, MANIFEST_NAME, JSON.stringify(manifest));

  return {
    dirUri: dir.uri,
    dirName,
    createdAt,
    scopes,
    counts: manifest.counts,
  };
}

/** 判断目录是否是一个备份目录（含 manifest.json） */
export function isBackupDir(dir: Directory): boolean {
  return listFiles(dir).some((f) => nameOf(f) === MANIFEST_NAME);
}

/**
 * 打开备份目录并读取清单。
 * 若用户选的是备份的上级目录，则自动向下找唯一的备份子目录。
 */
export async function openBackup(dir: Directory): Promise<{ dir: Directory; manifest: BackupManifest }> {
  let target = dir;
  if (!isBackupDir(target)) {
    const candidates = listDirs(target).filter((s) => isBackupDir(s));
    const preferred = candidates.filter((s) => nameOf(s).startsWith(BACKUP_PREFIX));
    const pool = preferred.length > 0 ? preferred : candidates;
    if (pool.length === 0) {
      throw new Error('所选文件夹里没有找到 LIB 备份（缺少 manifest.json）');
    }
    if (pool.length > 1) {
      throw new Error(`所选文件夹里有 ${pool.length} 个备份，请直接选择其中一个备份文件夹`);
    }
    target = pool[0];
  }
  const raw = await readTextFile(target, MANIFEST_NAME);
  if (!raw) throw new Error('备份清单 manifest.json 读取失败');
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(raw) as BackupManifest;
  } catch {
    throw new Error('备份清单 manifest.json 格式损坏，无法解析');
  }
  if (manifest?.kind !== 'lib-backup') {
    throw new Error('所选文件夹不是 LIB 备份目录');
  }
  return { dir: target, manifest };
}

/**
 * 用备份内容覆盖当前数据。
 * @param dir 备份目录（openBackup 返回）
 * @param manifest 备份清单
 * @param scopes 要恢复的范围（只能小于等于备份时的范围）
 */
export async function restoreBackup(
  dir: Directory,
  manifest: BackupManifest,
  scopes: BackupScope[],
): Promise<RestoreResult> {
  const result: RestoreResult = {
    scopes,
    equipment: 0,
    mpr: 0,
    ela: 0,
    images: 0,
    videos: 0,
    skipped: 0,
  };

  // 1) 先把媒体文件复制回来（数据库里的路径要按复制结果重写）
  const imageDirPath = await ensureImageDirectory();
  const videoDirPath = await ensureVideoDirectory();
  const restoredImages = new Set<string>();
  const restoredVideos = new Set<string>();

  if (scopes.includes('eql') || scopes.includes('mpr')) {
    const mediaDir = listDirs(dir).find((d) => nameOf(d) === 'media');
    if (mediaDir) {
      const srcImages = listDirs(mediaDir).find((d) => nameOf(d) === 'images');
      if (srcImages) {
        const destDir = new Directory(Paths.document, IMAGE_DIR);
        for (const f of listFiles(srcImages)) {
          const name = nameOf(f);
          if (!name) continue;
          if (await copyInto(f, destDir, name)) {
            restoredImages.add(name);
            result.images += 1;
          }
        }
      }
      const srcVideos = listDirs(mediaDir).find((d) => nameOf(d) === 'videos');
      if (srcVideos) {
        const destDir = new Directory(Paths.document, VIDEO_DIR);
        for (const f of listFiles(srcVideos)) {
          const name = nameOf(f);
          if (!name) continue;
          if (await copyInto(f, destDir, name)) {
            restoredVideos.add(name);
            result.videos += 1;
          }
        }
      }
    }
  }

  /** 重写媒体路径：备份里存在的文件换成当前设备目录，其余保持原样 */
  const rewrite = (list: string[], kind: 'image' | 'video'): string[] =>
    list.map((p) => {
      const name = p.split('?')[0].split('/').pop() ?? '';
      if (!name) return p;
      if (kind === 'image' && restoredImages.has(name)) return `${imageDirPath}${name}`;
      if (kind === 'video' && restoredVideos.has(name)) return `${videoDirPath}${name}`;
      return p;
    });

  // 2) 覆盖 EQL
  if (scopes.includes('eql') && Array.isArray(manifest.equipment)) {
    const db = getDb();
    db.withTransactionSync(() => {
      db.execSync('DELETE FROM equipment');
    });
    for (const row of manifest.equipment) {
      const r = row as Record<string, unknown>;
      const images = JSON.stringify(rewrite(parseUriList(r.images), 'image'));
      const videos = JSON.stringify(rewrite(parseUriList(r.videos), 'video'));
      try {
        db.runSync(
          `INSERT INTO equipment
            (id, seq, code, name, body_location, operator_location, power_location, gas_location, level, remark, images, videos, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            Number(r.id) || null,
            Number(r.seq) || 0,
            String(r.code ?? ''),
            String(r.name ?? ''),
            String(r.body_location ?? ''),
            String(r.operator_location ?? ''),
            String(r.power_location ?? ''),
            String(r.gas_location ?? ''),
            String(r.level ?? ''),
            String(r.remark ?? ''),
            images,
            videos,
            String(r.created_at ?? ''),
            String(r.updated_at ?? ''),
          ],
        );
        result.equipment += 1;
      } catch {
        result.skipped += 1;
      }
    }
  }

  // 3) 覆盖 MPR
  if (scopes.includes('mpr') && Array.isArray(manifest.mpr)) {
    const db = getMprDb();
    db.withTransactionSync(() => {
      db.execSync('DELETE FROM mpr');
    });
    for (const row of manifest.mpr) {
      const r = row as Record<string, unknown>;
      const images = JSON.stringify(rewrite(parseUriList(r.images), 'image'));
      const videos = JSON.stringify(rewrite(parseUriList(r.videos), 'video'));
      try {
        db.runSync(
          `INSERT INTO mpr
            (id, seq, code, name, range, set_value, alarm, remark, images, videos, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            Number(r.id) || null,
            Number(r.seq) || 0,
            String(r.code ?? ''),
            String(r.name ?? ''),
            String(r.range ?? ''),
            String(r.set_value ?? ''),
            String(r.alarm ?? ''),
            String(r.remark ?? ''),
            images,
            videos,
            String(r.created_at ?? ''),
            String(r.updated_at ?? ''),
          ],
        );
        result.mpr += 1;
      } catch {
        result.skipped += 1;
      }
    }
  }

  // 4) 覆盖 ELA（含图形位置）
  if (scopes.includes('ela') && manifest.ela && typeof manifest.ela === 'object') {
    await AsyncStorage.setItem(ELA_META_KEY, JSON.stringify(manifest.ela));
    await AsyncStorage.setItem(ELA_GUARD_KEY, '0');
    result.ela = Object.keys(manifest.ela).length;
  }

  return result;
}

/** 备份目录里实际可恢复的范围（备份时没选的范围不能恢复） */
export function scopesOf(manifest: BackupManifest): BackupScope[] {
  const list: BackupScope[] = [];
  if (Array.isArray(manifest.equipment)) list.push('eql');
  if (Array.isArray(manifest.mpr)) list.push('mpr');
  if (manifest.ela && typeof manifest.ela === 'object') list.push('ela');
  return list;
}
