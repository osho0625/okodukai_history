-- temporary_expenses に支払方法（楽天カード・現金など）を追加する
-- 既存データは NULL（未入力）のまま。自由入力のため CHECK 制約は設けない。
ALTER TABLE temporary_expenses
  ADD COLUMN IF NOT EXISTS payment_method TEXT;
