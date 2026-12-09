-- chore_points に付与元(source)列を追加
-- 'auto' = 自動付与(scripts/auto-chore-points.js / 管理者ページの補填)、NULL = 手動入力・過去データ
-- Supabase SQL Editor で実行すること（未実行でも自動付与は動作するが source は記録されない）
ALTER TABLE chore_points ADD COLUMN IF NOT EXISTS source text;
