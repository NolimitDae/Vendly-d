import { PrismaService } from 'src/prisma/prisma.service';

/**
 * What customers see to trust a vendor before booking: whether Vendly checked their ID, and how fast
 * they usually answer a new message (the median time to the vendor's first reply in 1:1 chats over the
 * last 90 days). Reply time is shown only from MIN_SAMPLES chats, so one quick or slow reply doesn't
 * speak for the vendor.
 */

export const MIN_SAMPLES = 3;
const CACHE_MS = 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: ReplyStats }>();

export interface ReplyStats {
  reply_minutes: number | null;
  // share of new chats the vendor answered (0..1)
  reply_rate: number | null;
}

export interface VendorTrust extends ReplyStats {
  id_verified: boolean;
  reply_time_label: string | null;
}

/** "within an hour", "within a few hours", "within a day", "within a few days". */
export function replyTimeLabel(minutes: number | null): string | null {
  if (minutes == null || !Number.isFinite(minutes)) return null;
  if (minutes <= 60) return 'within an hour';
  if (minutes <= 6 * 60) return 'within a few hours';
  if (minutes <= 24 * 60) return 'within a day';
  return 'within a few days';
}

export async function replyStats(prisma: PrismaService, vendorId: string, now = Date.now()): Promise<ReplyStats> {
  const hit = cache.get(vendorId);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  // for each 1:1 chat: when someone else first wrote in the last 90 days, and the vendor's first answer after it
  const rows = await prisma.$queryRaw<{ asked: number; answered: number; median: number | null }[]>`
    WITH chats AS (
      SELECT p."conversationId" AS id FROM "Participant" p
      JOIN "Conversation" c ON c.id = p."conversationId"
      WHERE p."userId" = ${vendorId} AND c.is_group = false
    ), firsts AS (
      SELECT m."conversationId" AS id, MIN(m."createdAt") AS asked_at FROM "Message" m
      WHERE m."conversationId" IN (SELECT id FROM chats) AND m."senderId" <> ${vendorId}
        AND m.kind = 'text' AND m."createdAt" > now() - interval '90 days'
      GROUP BY m."conversationId"
    ), replies AS (
      SELECT f.id, EXTRACT(EPOCH FROM (MIN(m."createdAt") - f.asked_at)) / 60 AS mins FROM firsts f
      JOIN "Message" m ON m."conversationId" = f.id AND m."senderId" = ${vendorId} AND m.kind <> 'system' AND m."createdAt" > f.asked_at
      GROUP BY f.id, f.asked_at
    )
    SELECT (SELECT COUNT(*) FROM firsts)::int AS asked, (SELECT COUNT(*) FROM replies)::int AS answered,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY mins) FROM replies)::float AS median`;
  const r = rows[0];
  const value: ReplyStats =
    r && r.answered >= MIN_SAMPLES
      ? { reply_minutes: Math.round(Number(r.median)), reply_rate: r.asked ? Math.round((r.answered / r.asked) * 100) / 100 : null }
      : { reply_minutes: null, reply_rate: null };
  if (cache.size > 5000) cache.clear();
  cache.set(vendorId, { at: now, value });
  return value;
}

export async function vendorTrust(prisma: PrismaService, vendorId: string, idVerifiedAt: Date | null | undefined): Promise<VendorTrust> {
  const stats = await replyStats(prisma, vendorId).catch(() => ({ reply_minutes: null, reply_rate: null }));
  return { id_verified: !!idVerifiedAt, ...stats, reply_time_label: replyTimeLabel(stats.reply_minutes) };
}

export const __clearTrustCache = () => cache.clear();
