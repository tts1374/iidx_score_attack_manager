-- 1. 大会マスタ
CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY,                         -- UUID v4 (ローカルの tournament_uuid と一致させてもよい)
  title TEXT NOT NULL,                         -- 大会名 (最大50文字)
  hashtag TEXT NOT NULL,                       -- X投稿用ハッシュタグ (#なし正規化値、例: IIDX_SA_2026)
  organizer_name TEXT NOT NULL DEFAULT '',     -- 主催者名 (任意)
  rule_summary TEXT NOT NULL DEFAULT '',       -- ルール説明・参加要項 (任意・結果発表ヘッダー表示用)
  start_date TEXT NOT NULL,                    -- 開始日 (YYYY-MM-DD, JST)
  end_date TEXT NOT NULL,                      -- 終了日 (YYYY-MM-DD, JST)
  admin_token_hash TEXT NOT NULL,              -- admin_token の SHA-256 hex (64文字)
  is_accepting_submissions INTEGER NOT NULL DEFAULT 1 CHECK (is_accepting_submissions IN (0, 1)),
  is_result_public INTEGER NOT NULL DEFAULT 0 CHECK (is_result_public IN (0, 1)), -- 結果発表ページの公開フラグ
  created_at TEXT NOT NULL,                    -- ISO 8601 UTC
  updated_at TEXT NOT NULL                     -- ISO 8601 UTC
);

CREATE INDEX IF NOT EXISTS idx_sa_tournaments_dates
  ON tournaments (start_date, end_date);

-- 2. 大会課題曲マスタ（曲ごとの部門設定・ノーツ数）
CREATE TABLE IF NOT EXISTS tournament_songs (
  id TEXT PRIMARY KEY,                         -- UUID v4
  tournament_id TEXT NOT NULL,                 -- FK -> tournaments.id
  chart_id INTEGER,                            -- song_master の chart_id (NULL許容: 手動入力曲対応)
  song_order INTEGER NOT NULL DEFAULT 0,       -- 表示順 (0始まり)
  title TEXT NOT NULL,                         -- 曲名スナップショット
  play_style TEXT NOT NULL CHECK (play_style IN ('SP', 'DP')),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('BEGINNER', 'NORMAL', 'HYPER', 'ANOTHER', 'LEGGENDARIA')),
  level TEXT NOT NULL,                         -- レベル表記 ('1'..'12')
  rule_type TEXT NOT NULL DEFAULT 'ex_score' CHECK (rule_type IN ('ex_score', 'miss_count')),
  notes INTEGER CHECK (notes IS NULL OR (notes > 0 AND notes <= 5000)), -- iidx_all_songs_master (chart.notes) から自動取得 (未登録曲のみNULL許容)
  created_at TEXT NOT NULL,
  FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sa_tournament_songs_tid_order
  ON tournament_songs (tournament_id, song_order ASC);

-- 3. スコア提出テーブル（同一ブラウザの再提出は UPSERT）
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,                         -- UUID v4 (初回挿入時に採番)
  tournament_id TEXT NOT NULL,                 -- FK -> tournaments.id
  song_id TEXT NOT NULL,                       -- FK -> tournament_songs.id
  browser_id TEXT NOT NULL,                    -- クライアント生成 UUID v4
  dj_name TEXT NOT NULL,                       -- プレイヤー名 / DJ NAME (1〜12文字)
  play_env TEXT CHECK (play_env IS NULL OR play_env IN ('AC', 'INF')), -- 任意: プレイ環境
  play_option TEXT,                            -- 任意: プレイオプション (正規/MIRROR/RANDOM/R-RANDOM/S-RANDOM等)

  -- 提出確定値
  ex_score INTEGER NOT NULL CHECK (ex_score >= 0 AND ex_score <= 10000),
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

CREATE INDEX IF NOT EXISTS idx_sa_submissions_ranking
  ON submissions (tournament_id, song_id, status, ex_score DESC, miss_count ASC, updated_at ASC);

CREATE INDEX IF NOT EXISTS idx_sa_submissions_admin_review
  ON submissions (tournament_id, status, updated_at DESC);
