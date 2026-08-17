import { neon } from "@neondatabase/serverless";
import { VOTE_EVENT, VOTE_MENU_ITEMS } from "./vote-config.js";

export class VoteStoreError extends Error {
  constructor(message, code = "VOTE_STORE_ERROR", cause) {
    super(message, { cause });
    this.name = "VoteStoreError";
    this.code = code;
  }
}

function normalizeResults(rows = []) {
  return rows.map((row) => ({
    id: String(row.option_id),
    name: String(row.label),
    priceKrw: Number(row.price_krw),
    sortOrder: Number(row.sort_order),
    voteCount: Number(row.vote_count),
  }));
}

export function createMemoryVoteStore({ open = true } = {}) {
  const votes = new Map();

  return {
    kind: "memory",

    async getState(eventSlug, voterHash) {
      return {
        open: eventSlug === VOTE_EVENT.slug && open,
        selectedId: votes.get(`${eventSlug}:${voterHash}`)?.menuId ?? null,
      };
    },

    async saveVote({ eventSlug, voterHash, menuId }) {
      if (eventSlug !== VOTE_EVENT.slug || !open) return null;
      const key = `${eventSlug}:${voterHash}`;
      const previous = votes.get(key);
      const timestamp = new Date().toISOString();
      votes.set(key, {
        menuId,
        createdAt: previous?.createdAt ?? timestamp,
        updatedAt: timestamp,
      });
      return { menuId, updatedAt: timestamp };
    },

    async getResults(eventSlug) {
      const counts = new Map(VOTE_MENU_ITEMS.map((item) => [item.id, 0]));
      for (const [key, vote] of votes) {
        if (key.startsWith(`${eventSlug}:`) && counts.has(vote.menuId)) {
          counts.set(vote.menuId, counts.get(vote.menuId) + 1);
        }
      }
      return VOTE_MENU_ITEMS.map((item) => ({
        ...item,
        voteCount: counts.get(item.id) ?? 0,
      }));
    },

    async health() {
      return { ok: true, kind: "memory" };
    },
  };
}

export function createUnavailableVoteStore(reason = "DATABASE_URL이 설정되지 않았습니다.") {
  const unavailable = async () => {
    throw new VoteStoreError(reason, "DATABASE_NOT_CONFIGURED");
  };
  return {
    kind: "unavailable",
    getState: unavailable,
    saveVote: unavailable,
    getResults: unavailable,
    health: async () => ({ ok: false, kind: "unavailable" }),
  };
}

export function createNeonVoteStore({ connectionString }) {
  if (!connectionString) return createUnavailableVoteStore();

  const sql = neon(connectionString);
  const requiredMigration = "001_2026_breakfast_votes";
  let readyPromise;

  async function ensureReady() {
    if (!readyPromise) {
      readyPromise = (async () => {
        const rows = await sql`
          SELECT version
          FROM app_migrations
          WHERE version = ${requiredMigration}
          LIMIT 1
        `;
        if (!rows.length) {
          throw new VoteStoreError(
            `필수 마이그레이션 ${requiredMigration}이 적용되지 않았습니다.`,
            "MIGRATION_REQUIRED",
          );
        }
      })().catch((error) => {
        readyPromise = undefined;
        if (error instanceof VoteStoreError) throw error;
        if (error?.code === "42P01") {
          throw new VoteStoreError(
            `필수 마이그레이션 ${requiredMigration}이 적용되지 않았습니다.`,
            "MIGRATION_REQUIRED",
            error,
          );
        }
        throw new VoteStoreError("투표 데이터베이스를 확인하지 못했습니다.", "DATABASE_UNAVAILABLE", error);
      });
    }
    await readyPromise;
  }

  return {
    kind: "neon",

    async getState(eventSlug, voterHash) {
      await ensureReady();
      try {
        const rows = await sql`
          SELECT p.is_open, o.option_id
          FROM meal_polls p
          LEFT JOIN meal_votes v
            ON v.poll_slug = p.slug AND v.voter_hash = ${voterHash}
          LEFT JOIN meal_poll_options o
            ON o.poll_slug = v.poll_slug
            AND o.option_id = v.option_id
            AND o.active = true
          WHERE p.slug = ${eventSlug}
          LIMIT 1
        `;
        if (!rows.length) return { open: false, selectedId: null };
        return {
          open: Boolean(rows[0].is_open),
          selectedId: rows[0].option_id ? String(rows[0].option_id) : null,
        };
      } catch (error) {
        throw new VoteStoreError("투표 상태를 불러오지 못했습니다.", "DATABASE_UNAVAILABLE", error);
      }
    },

    async saveVote({ eventSlug, voterHash, menuId }) {
      await ensureReady();
      try {
        const rows = await sql`
          INSERT INTO meal_votes (poll_slug, voter_hash, option_id)
          SELECT p.slug, ${voterHash}, o.option_id
          FROM meal_polls p
          JOIN meal_poll_options o ON o.poll_slug = p.slug
          WHERE p.slug = ${eventSlug}
            AND p.is_open = true
            AND o.option_id = ${menuId}
            AND o.active = true
          ON CONFLICT (poll_slug, voter_hash) DO UPDATE SET
            option_id = EXCLUDED.option_id,
            updated_at = now()
          RETURNING option_id, updated_at
        `;
        if (!rows.length) return null;
        return {
          menuId: String(rows[0].option_id),
          updatedAt: new Date(rows[0].updated_at).toISOString(),
        };
      } catch (error) {
        throw new VoteStoreError("투표를 저장하지 못했습니다.", "DATABASE_UNAVAILABLE", error);
      }
    },

    async getResults(eventSlug) {
      await ensureReady();
      try {
        const rows = await sql`
          SELECT
            o.option_id,
            o.label,
            o.price_krw,
            o.sort_order,
            COUNT(v.voter_hash)::int AS vote_count
          FROM meal_poll_options o
          LEFT JOIN meal_votes v
            ON v.poll_slug = o.poll_slug AND v.option_id = o.option_id
          WHERE o.poll_slug = ${eventSlug} AND o.active = true
          GROUP BY o.option_id, o.label, o.price_krw, o.sort_order
          ORDER BY o.sort_order ASC
        `;
        return normalizeResults(rows);
      } catch (error) {
        throw new VoteStoreError("투표 결과를 불러오지 못했습니다.", "DATABASE_UNAVAILABLE", error);
      }
    },

    async health() {
      try {
        await ensureReady();
        const rows = await sql`SELECT 1 AS ok`;
        return { ok: Number(rows[0]?.ok) === 1, kind: "neon" };
      } catch {
        return { ok: false, kind: "neon" };
      }
    },
  };
}

export function createVoteStore({
  connectionString = process.env.DATABASE_URL,
  mode = process.env.VOTE_STORE,
} = {}) {
  if (String(mode).toLowerCase() === "memory") return createMemoryVoteStore();
  if (connectionString) return createNeonVoteStore({ connectionString });
  return createUnavailableVoteStore();
}
