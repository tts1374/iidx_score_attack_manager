PRAGMA defer_foreign_keys = ON;
CREATE TABLE submissions_next (
  id TEXT PRIMARY KEY,                         -- UUID v4 (初回挿入時に採番)
  tournament_id TEXT NOT NULL,                 -- FK -> tournaments.id
  song_id TEXT NOT NULL,                       -- FK -> tournament_songs.id
  browser_id TEXT NOT NULL,                    -- クライアント生成 UUID v4
  dj_name TEXT NOT NULL,                       -- プレイヤー名 / DJ NAME (1〜12文字)
  play_env TEXT CHECK (play_env IS NULL OR play_env IN ('AC', 'INF')), -- 任意: プレイ環境
  play_option TEXT,                            -- 任意: プレイオプション (正規/MIRROR/RANDOM/R-RANDOM/S-RANDOM等)

  -- 提出確定値
  ex_score INTEGER CHECK (ex_score IS NULL OR (ex_score >= 0 AND ex_score <= 10000)),
  miss_count INTEGER CHECK (miss_count IS NULL OR (miss_count >= 0 AND miss_count <= 5000)),
  pgreat INTEGER CHECK (pgreat IS NULL OR pgreat >= 0),
  great INTEGER CHECK (great IS NULL OR great >= 0),
  bad INTEGER CHECK (bad IS NULL OR bad >= 0),
  poor INTEGER CHECK (poor IS NULL OR poor >= 0),

  -- OCR元データ・自動検算証跡（主催者目検用）
  ocr_ex_score INTEGER,                        -- AI読取時のEXスコア (OCR失敗時はNULL)
  ocr_miss_count INTEGER,                      -- AI読取時のミスカウント (OCR失敗時はNULL)
  ocr_verified INTEGER NOT NULL DEFAULT 0 CHECK (ocr_verified IN (0, 1)), -- 1: 検算一致かつ未編集
  is_manual_edited INTEGER NOT NULL DEFAULT 0 CHECK (is_manual_edited IN (0, 1)), -- 1: ユーザー手修正あり
  ocr_status TEXT NOT NULL DEFAULT 'manual' CHECK (ocr_status IN ('verified', 'mismatch', 'failed', 'rate_limited', 'manual')),

  -- 3段ガード承認ステータス
  status TEXT NOT NULL CHECK (status IN ('approved', 'needs_review', 'rejected')),
  review_note TEXT,                            -- 主催者メモ（修正・除外理由など任意）
  reviewed_at TEXT,                            -- 主催者承認/除外日時 (ISO 8601 UTC)

  -- R2証拠画像メタデータ
  image_key TEXT,                              -- R2オブジェクトキー (ライフサイクル削除後もキーは保持し404で期限切れ判定)
  image_sha256 TEXT,                           -- 画像ハッシュ (重複提出・改ざん検知補助)

  submitted_at TEXT NOT NULL,                  -- 初回提出日時
  updated_at TEXT NOT NULL,                    -- 最終更新日時 (タイブレークに使用)

  UNIQUE (tournament_id, song_id, browser_id),
  FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
  FOREIGN KEY (song_id) REFERENCES tournament_songs(id) ON DELETE CASCADE
);

INSERT INTO submissions_next SELECT * FROM submissions;
DROP TABLE submissions;
ALTER TABLE submissions_next RENAME TO submissions;
CREATE INDEX IF NOT EXISTS idx_sa_submissions_ranking
  ON submissions (tournament_id, song_id, status, ex_score DESC, miss_count ASC, updated_at ASC);

CREATE INDEX IF NOT EXISTS idx_sa_submissions_admin_review
  ON submissions (tournament_id, status, updated_at DESC);
