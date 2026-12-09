// 共通設定・ユーティリティ
const SUPABASE_URL = "https://ynecezxnltigplrfzzoh.supabase.co";
const SUPABASE_KEY = "sb_publishable_seKZakec1yB046vlgPDAKQ_zd4CKIg4";
const client = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const isAdmin = localStorage.getItem('deviceRole') === 'admin';

// Discord通知はEdge Function経由で送る（Webhook URLはサーバー側に隠蔽）
async function notifyDiscord(content) {
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/discord-notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_KEY },
      body: JSON.stringify({ content })
    });
  } catch (e) {}
}

// 秘密の照合（値はサーバー側にのみ存在。一致/不一致だけ返る）
// key: 'night_password' | 'admin_password' | 'broadcast_call_secret'
async function verifySecret(key, value) {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/verify-secret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_KEY },
      body: JSON.stringify({ key, value })
    });
    const data = await res.json();
    return !!data.match;
  } catch (e) { return false; }
}

// WebRTC用ICE(STUN/TURN)構成をEdge Function経由で取得（TURN認証を隠蔽）
async function getIceServers() {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/get-ice-servers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_KEY },
      body: JSON.stringify({})
    });
    const data = await res.json();
    return (data && Array.isArray(data.iceServers)) ? data.iceServers : [{ urls: 'stun:stun.l.google.com:19302' }];
  } catch (e) { return [{ urls: 'stun:stun.l.google.com:19302' }]; }
}

// AI呼び出しをEdge Function経由で行う（APIキーを一切クライアントに渡さない）
// 戻り値: 応答テキスト（失敗時は空文字）
async function callAiProxy(prompt, opts) {
  opts = opts || {};
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/ai-proxy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_KEY },
      body: JSON.stringify({ mode: opts.mode || 'grade', prompt, system: opts.system || '', model: opts.model || '', image: opts.image || null })
    });
    const data = await res.json();
    return (data && typeof data.text === 'string') ? data.text : '';
  } catch (e) { return ''; }
}

/**
 * Push通知をキューに追加（cron jobが配信）
 * @param {string} title - 通知タイトル
 * @param {string} body - 通知本文
 * @param {string} [targetRole='admin'] - 送信先ロール ('admin' | 'user' | 'all')
 * @param {string} [targetChildName] - 特定の子供端末に送る場合の名前
 */
async function queuePushNotification(title, body, targetRole, targetChildName) {
  try {
    await client.from('push_messages').insert({
      title: title.slice(0, 100),
      body: body.slice(0, 500),
      target_role: targetRole || 'admin',
      target_child_name: targetChildName || null
    });
  } catch (e) {}
}

// --- Web Push通知 ---
// VAPID公開鍵（GitHub Secretsに対応する秘密鍵を保存）
const VAPID_PUBLIC_KEY = 'BACPY31DgyoV3La_IdzxPvK4SrNT0NLj5KOi3PPekNv8dzU6_R4qO4tYkA4OHUptgQ_rSaPxw7S6Tu9I-j9uz08';

/**
 * Push通知の購読を登録/更新
 * @param {string} [childName] - 紐づける子供の名前（任意）
 * @returns {Promise<boolean>} 成功したら true
 */
async function subscribePush(childName) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return false;

    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();

    // VAPID鍵が変わった場合、古いsubscriptionを破棄して再購読
    if (sub) {
      const currentKey = sub.options && sub.options.applicationServerKey
        ? btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)))
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        : null;
      if (currentKey !== VAPID_PUBLIC_KEY) {
        await sub.unsubscribe();
        sub = null;
      }
    }

    if (!sub) {
      const applicationServerKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey
      });
    }

    // device_id を取得/生成
    let deviceId = localStorage.getItem('push_device_id');
    if (!deviceId) {
      deviceId = crypto.randomUUID ? crypto.randomUUID() : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
      localStorage.setItem('push_device_id', deviceId);
    }

    const role = localStorage.getItem('deviceRole') === 'admin' ? 'admin' : 'user';

    // Supabase に upsert
    await client.from('push_subscriptions').upsert({
      device_id: deviceId,
      subscription: sub.toJSON(),
      child_name: childName || null,
      role: role,
      updated_at: new Date().toISOString()
    }, { onConflict: 'device_id' });

    localStorage.setItem('push_subscribed', 'true');
    return true;
  } catch (e) {
    console.error('Push subscription failed:', e);
    return false;
  }
}

/**
 * Push通知の購読を解除
 */
async function unsubscribePush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();

    const deviceId = localStorage.getItem('push_device_id');
    if (deviceId) {
      await client.from('push_subscriptions').delete().eq('device_id', deviceId);
    }
    localStorage.removeItem('push_subscribed');
  } catch (e) {
    console.error('Push unsubscribe failed:', e);
  }
}

/**
 * Push通知が購読済みか確認
 * @returns {Promise<boolean>}
 */
async function isPushSubscribed() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return false;
    // VAPID鍵が一致するか確認
    const currentKey = sub.options && sub.options.applicationServerKey
      ? btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)))
          .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      : null;
    return currentKey === VAPID_PUBLIC_KEY;
  } catch (e) {
    return false;
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * JST日付文字列 "YYYY-MM-DD" を返す
 */
function getTodayJST() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }));
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function getAllowanceForMilestone(pts) {
  if (pts === 400) return 400;
  if (pts === 200) return 200;
  if (pts % 60 === 0) return 300;
  if (pts % 20 === 0) return 40;
  return 0;
}

async function savePendingDeposit(cid, oldBalance, newBalance, amount) {
  const { data: existing } = await client.from('pending_effects')
    .select('id, data').eq('child_id', cid).eq('type', 'deposit');
  if (existing && existing.length > 0) {
    const row = existing[0];
    const updated = { ...row.data, newBalance, totalAmount: row.data.totalAmount + amount };
    await client.from('pending_effects').update({ data: updated }).eq('id', row.id);
  } else {
    await client.from('pending_effects').insert({ child_id: cid, type: 'deposit', data: { oldBalance, newBalance, totalAmount: amount } });
  }
}

// 枚コンプリート時にあそびチケット60分×2枚を発行
async function issuePageCompleteTickets(ownerName, totalBefore, totalAfter) {
  const TICKET_OWNERS = ['かいせい', 'はるちか', 'いろは'];
  if (!TICKET_OWNERS.includes(ownerName)) return 0;
  const sheetsBefore = totalBefore > 0 ? Math.floor(totalBefore / 400) : 0;
  const sheetsAfter = totalAfter > 0 ? Math.floor(totalAfter / 400) : 0;
  const newSheets = sheetsAfter - sheetsBefore;
  if (newSheets <= 0) return 0;
  const rows = [];
  for (let i = 0; i < newSheets * 2; i++) {
    rows.push({ owner: ownerName, duration_minutes: 60 });
  }
  await client.from('tickets').insert(rows);
  notifyDiscord('🎫🎉 **' + ownerName + '** ポイント表 ' + sheetsAfter + '枚目コンプリート！\nあそびチケット60分×' + (newSheets * 2) + '枚 発行しました！');
  queuePushNotification('🎫 チケット発行', ownerName + ' ポイント表コンプリート！あそびチケット60分×' + (newSheets * 2) + '枚', 'all', ownerName);
  return newSheets * 2;
}

// --- 夜間ゲーム制限（共通） ---
function getNightStartHour() {
  const day = new Date().getDay();
  return (day === 5 || day === 6) ? 22 : 21; // 金土は22時、日〜木は21時
}

function isNightTime() {
  if (localStorage.getItem('deviceRole') === 'admin') return false;
  if (localStorage.getItem('nightLimitOff') === 'true') return false;
  if (localStorage.getItem('nightUnlocked') === 'true') return false;
  const h = new Date().getHours();
  return h >= getNightStartHour() || h < 4;
}

// --- ゲーム中断確認（共通） ---
// isPlayingFn: ゲーム進行中かを返す関数
// pauseFn: ポーズ処理（任意）
// dest: 遷移先の説明テキスト
// action: 確認後に実行する関数
function confirmLeaveGame(isPlayingFn, pauseFn, dest, action) {
  if (!isPlayingFn()) { action(); return; }
  if (pauseFn) pauseFn();
  if (confirm('現在のゲームを中断して' + dest + 'に移動しますか？')) {
    action();
  }
}

// --- ナースコールモード（デバイスロック制御） ---
// DOMContentLoaded後に実行（document.bodyがnullにならないよう）
// .single()→.maybeSingle()で406エラー回避（レコード0件時）
document.addEventListener('DOMContentLoaded', async function() {
  // admin端末はロック対象外
  if (isAdmin) return;
  // nurse-call.html自体はリダイレクト不要
  if (location.pathname.includes('nurse-call.html')) return;

  const deviceId = localStorage.getItem('push_device_id');
  if (!deviceId) return;

  const CACHE_KEY = 'device_lock_cache';
  const TTL = 5 * 60 * 1000; // 5分

  let nurseCallMode = false;

  try {
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    const now = Date.now();

    if (cache && cache.updated_at && (now - new Date(cache.updated_at).getTime()) < TTL) {
      nurseCallMode = cache.nurse_call_mode;
    } else {
      const { data } = await client.from('device_settings')
        .select('nurse_call_mode')
        .eq('device_id', deviceId)
        .maybeSingle();
      nurseCallMode = data?.nurse_call_mode || false;
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        nurse_call_mode: nurseCallMode,
        updated_at: new Date().toISOString()
      }));
    }
  } catch (e) {
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    nurseCallMode = cache?.nurse_call_mode || false;
  }

  if (nurseCallMode) {
    location.href = location.pathname.includes('/pages/')
      ? 'nurse-call.html'
      : 'pages/nurse-call.html';
  }
});

// ============================================================
// 自動ポイント付与の付与漏れ検出（確認専用・DBは変更しない）
// scripts/auto-chore-points.js と同じ判定（everyNDays / 日付ごとの付与済み判定）。
// 管理者ページの補填と、子供ページの付与漏れ確認で共用する。
// ============================================================
function acDayOfYear(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 86400000);
}
function acShiftDate(s, days) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function acJstDateOf(iso) {
  return new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}
function acCumulativeAllowance(totalPts) {
  let total = 0;
  for (let pt = 1; pt <= totalPts; pt++) {
    const sheetPt = ((pt - 1) % 400) + 1;
    if (sheetPt % 20 === 0) total += getAllowanceForMilestone(sheetPt);
  }
  return total;
}
// 1000行制限を避けてページングで全件取得
async function acFetchAll(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await buildQuery().range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

// 付与漏れ（未付与の日）を検出する。
// 開始日はルールごとに「自動付与(source='auto')が最初に付与された日」。
// 自動付与の記録がまだ無いルールは、同じ子供・同じお手伝い名の最初の記録の日で代用する。
// 終了日は実行日の前日。opts: { onlyChild, onlyChore, fromOverride }
async function findMissingAutoChorePoints(opts) {
  opts = opts || {};
  const to = acShiftDate(getTodayJST(), -1);
  const skippedRules = [];

  const { data: gs } = await client.from('game_settings').select('auto_chore_config').eq('id', 1).maybeSingle();
  const cfg = gs && gs.auto_chore_config;
  if (!cfg || !Array.isArray(cfg.rules) || !cfg.rules.length) throw new Error('保存済みの付与ルールがありません');
  const hour = typeof cfg.hour === 'number' ? cfg.hour : 7;

  const { data: children } = await client.from('children').select('id,name,balance');
  const items = [];
  const cache = new Map();
  for (const rule of cfg.rules) {
    if (opts.onlyChild && rule.childName !== opts.onlyChild) continue;
    if (opts.onlyChore && rule.choreName !== opts.onlyChore) continue;
    const child = (children || []).find(c => c.name === rule.childName);
    if (!child) continue;
    if (!cache.has(child.id)) {
      let rows;
      try {
        rows = await acFetchAll(() => client.from('chore_points').select('chore_name,created_at,source')
          .eq('child_id', child.id).order('created_at'));
      } catch (e) { // source列が無い環境
        rows = await acFetchAll(() => client.from('chore_points').select('chore_name,created_at')
          .eq('child_id', child.id).order('created_at'));
      }
      const set = new Set();
      const firstAuto = new Map(); // お手伝い名 -> 自動付与の最初の日
      const firstAny = new Map();  // お手伝い名 -> 最初の記録の日
      rows.forEach(r => {
        const d = acJstDateOf(r.created_at);
        set.add(r.chore_name + '|' + d);
        if (!firstAny.has(r.chore_name) || d < firstAny.get(r.chore_name)) firstAny.set(r.chore_name, d);
        if (r.source === 'auto' && (!firstAuto.has(r.chore_name) || d < firstAuto.get(r.chore_name))) firstAuto.set(r.chore_name, d);
      });
      cache.set(child.id, { set, firstAuto, firstAny });
    }
    const { set: existing, firstAuto, firstAny } = cache.get(child.id);
    let from = firstAuto.get(rule.choreName) || firstAny.get(rule.choreName);
    if (!from) { skippedRules.push(`${rule.childName} ${rule.choreName}（付与記録なし）`); continue; }
    if (opts.fromOverride && opts.fromOverride > from) from = opts.fromOverride;
    for (let d = from; d <= to; d = acShiftDate(d, 1)) {
      if (acDayOfYear(d) % (rule.everyNDays || 1) !== 0) continue;
      if (existing.has(rule.choreName + '|' + d)) continue;
      items.push({ date: d, child, choreName: rule.choreName, points: rule.points });
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  return { items, skippedRules, to, hour, children: children || [] };
}
