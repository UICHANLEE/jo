import "dotenv/config";
import { neon } from "@neondatabase/serverless";

const migrationVersion = "001_2026_breakfast_votes";
const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("MIGRATION_DATABASE_URL에 Neon direct 연결 문자열을 설정해주세요.");
}

const hostname = new URL(connectionString).hostname;
if (hostname.includes("-pooler")) {
  throw new Error("마이그레이션에는 -pooler가 없는 Neon direct 연결 문자열을 사용해주세요.");
}

const sql = neon(connectionString);

await sql.transaction([
  sql`
    CREATE TABLE IF NOT EXISTS app_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `,
  sql`
    CREATE TABLE IF NOT EXISTS meal_polls (
      slug text PRIMARY KEY,
      title text NOT NULL,
      is_open boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `,
  sql`
    CREATE TABLE IF NOT EXISTS meal_poll_options (
      poll_slug text NOT NULL REFERENCES meal_polls(slug) ON DELETE CASCADE,
      option_id text NOT NULL,
      label text NOT NULL,
      price_krw integer NOT NULL CHECK (price_krw >= 0),
      sort_order smallint NOT NULL,
      active boolean NOT NULL DEFAULT true,
      PRIMARY KEY (poll_slug, option_id)
    )
  `,
  sql`
    CREATE TABLE IF NOT EXISTS meal_votes (
      poll_slug text NOT NULL,
      voter_hash text NOT NULL,
      option_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (poll_slug, voter_hash),
      FOREIGN KEY (poll_slug, option_id)
        REFERENCES meal_poll_options(poll_slug, option_id)
    )
  `,
  sql`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'meal_votes_voter_hash_format_check'
          AND conrelid = 'meal_votes'::regclass
      ) THEN
        ALTER TABLE meal_votes
          ADD CONSTRAINT meal_votes_voter_hash_format_check
          CHECK (voter_hash ~ '^[0-9a-f]{64}$');
      END IF;
    END
    $$
  `,
  sql`
    CREATE INDEX IF NOT EXISTS meal_votes_result_idx
      ON meal_votes (poll_slug, option_id)
  `,
  sql`
    INSERT INTO meal_polls (slug, title, is_open)
    VALUES ('2026', '조식', true)
    ON CONFLICT (slug) DO UPDATE SET
      title = EXCLUDED.title,
      updated_at = now()
  `,
  sql`
    UPDATE meal_poll_options
    SET active = false
    WHERE poll_slug = '2026'
      AND option_id NOT IN (
        'scallop_mallow_soup',
        'beef_bone_ugeoji_soup',
        'abalone_seaweed_soup'
      )
  `,
  sql`
    INSERT INTO meal_poll_options
      (poll_slug, option_id, label, price_krw, sort_order, active)
    VALUES
      ('2026', 'scallop_mallow_soup', '가리비 아욱국', 16000, 1, true),
      ('2026', 'beef_bone_ugeoji_soup', '사골 우거지 해장국', 16000, 2, true),
      ('2026', 'abalone_seaweed_soup', '전복 미역국', 16000, 3, true)
    ON CONFLICT (poll_slug, option_id) DO UPDATE SET
      label = EXCLUDED.label,
      price_krw = EXCLUDED.price_krw,
      sort_order = EXCLUDED.sort_order,
      active = true
  `,
  sql`
    INSERT INTO app_migrations (version)
    VALUES (${migrationVersion})
    ON CONFLICT (version) DO NOTHING
  `,
]);

console.log(`Neon 마이그레이션 완료: ${migrationVersion}`);
