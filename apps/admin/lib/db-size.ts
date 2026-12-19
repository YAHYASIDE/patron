/**
 * مساحة قاعدة البيانات (`/admin/ops/db-size`): الحجم والسعة والنسبة وأكبر الجداول، وتعديل
 * السعة بعد زيادة القرص. التنبيه نفسه يرسله الخادم كل 6 ساعات إلى صندوق الإشعارات.
 */
import { api } from './api';

export type DbSizeLevel = 'ok' | 'warning' | 'urgent';

export type DbTable = { table: string; label: string | null; bytes: number; size: string; rows: number };

export type DbSize = {
  sizeBytes: number;
  size: string;
  capacityMb: number;
  capacityBytes: number;
  capacity: string;
  percent: number;
  level: DbSizeLevel;
  thresholds: { warn: number; urgent: number; resolve: number };
  tables: DbTable[];
  lastCheck: { at: string; percent: number; level: DbSizeLevel } | null;
};

export const DB_SIZE_PATH = '/admin/ops/db-size';
export const MIN_CAPACITY_MB = 256;
export const MAX_CAPACITY_MB = 1_048_576;

export const saveCapacity = (capacityMb: number) => api.put<DbSize>(`${DB_SIZE_PATH}/capacity`, { capacityMb });

/** لون الشريط والنص لكل مستوى: أخضر، كهرماني، أحمر. */
export const LEVEL: Record<DbSizeLevel, { label: string; bar: string; text: string }> = {
  ok: { label: 'المساحة كافية', bar: 'bg-ok', text: 'text-ok' },
  warning: { label: 'تقترب من الامتلاء', bar: 'bg-warn', text: 'text-warn' },
  urgent: { label: 'شبه ممتلئة', bar: 'bg-bad', text: 'text-bad' },
};

/** الحجم بالعربية: «2.9 غ.ب»، «350 م.ب». */
export function arBytes(n: number): string {
  const MB = 1024 * 1024;
  if (n >= 1024 * MB) return `${Math.round((n / 1024 / MB) * 10) / 10} غ.ب`;
  if (n >= MB) return `${Math.round(n / MB)} م.ب`;
  return `${Math.max(1, Math.round(n / 1024))} ك.ب`;
}

/** سعة صالحة؟ عدد صحيح بين 256 و1048576 م.ب (كما يتحقق الخادم). */
export const validCapacity = (n: number) => Number.isInteger(n) && n >= MIN_CAPACITY_MB && n <= MAX_CAPACITY_MB;
