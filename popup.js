const $ = id => document.getElementById(id);

let loadingBalance = false;
let balanceError = '';

const todayKey = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

function formatTime(ts) {
  return ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '';
}

function setPill(el, text, kind) {
  el.textContent = text;
  el.className = `pill pill-${kind}`;
}

async function render() {
  const { state = { enabled: true }, balance } = await chrome.storage.local.get(['state', 'balance']);
  const today = todayKey();
  const active = state.status === 'running' && state.nextTry > Date.now();
  const checkedToday = state.successDate === today;
  const failed = !active && state.status === 'failed';
  const needsLogin = Boolean((failed && state.needsLogin) || (!loadingBalance && balance?.needsLogin));

  // Account info
  const accountLabel = balance?.displayName || balance?.username || (balance?.userId ? `ID: ${balance.userId}` : '');
  if (accountLabel) {
    $('account').textContent = `当前账号：${accountLabel}`;
    $('account').classList.remove('hidden');
  } else {
    $('account').classList.add('hidden');
  }

  // Header status pill
  if (active) {
    setPill($('pill'), '检查中…', 'running');
  } else if (needsLogin) {
    setPill($('pill'), '需补登录', 'failed');
  } else if (failed) {
    setPill($('pill'), '签到失败', 'failed');
  } else if (checkedToday) {
    setPill($('pill'), '今日已签', 'success');
  } else {
    setPill($('pill'), '待签到', 'idle');
  }

  // Failure / Re-login alert box
  if (failed || (!loadingBalance && balance?.needsLogin)) {
    $('alert-box').classList.remove('hidden');
    $('alert-title').textContent = failed
      ? state.needsLogin
        ? '签到失败：登录已失效，请补登录'
        : '签到失败'
      : '登录已失效，请前往网站补登录';
    $('alert-msg').textContent = failed
      ? state.lastResult || '签到失败，请检查登录状态后重试。'
      : balance?.error || '登录已过期，请前往网站重新登录。';
    if (needsLogin) {
      $('relogin').classList.remove('hidden');
    } else {
      $('relogin').classList.add('hidden');
    }
  } else {
    $('alert-box').classList.add('hidden');
  }

  // Balance card
  const hasBalanceErr = Boolean(balanceError || balance?.error);
  $('balance').textContent = loadingBalance
    ? '正在刷新…'
    : hasBalanceErr
      ? '暂时无法获取'
      : balance?.text || '尚未获取';

  const metaParts = [];
  if (loadingBalance) {
    metaParts.push('正在从网站拉取最新余额…');
  } else if (hasBalanceErr) {
    metaParts.push(balanceError || balance?.error);
  } else {
    if (balance?.usedText) metaParts.push(`已消耗：${balance.usedText}`);
    if (balance?.updatedAt) metaParts.push(`更新于 ${formatTime(balance.updatedAt)}`);
  }
  $('balance-meta').textContent = metaParts.join(' · ');
  $('refresh').disabled = loadingBalance;

  // Check-in status card
  if (checkedToday && state.todayReward) {
    $('reward').textContent = `今日 +${state.todayReward}`;
    $('reward').classList.remove('hidden');
  } else {
    $('reward').classList.add('hidden');
  }

  $('status').textContent = active
    ? '正在后台执行签到检查…'
    : state.lastResult || '尚未检查，点击“立即签到”开始。';
  $('time').textContent = state.lastAttempt ? `最近检查：${formatTime(state.lastAttempt)}` : '';
  $('warning').textContent =
    state.notificationWarning ||
    (failed && state.nextTry > Date.now() ? `下次自动重试：${formatTime(state.nextTry)}` : '');

  $('check').disabled = active;
  $('check').textContent = active ? '签到中…' : checkedToday ? '重新检查' : '立即签到';
  $('enabled').checked = state.enabled !== false;
}

async function openProfile() {
  try {
    await chrome.runtime.sendMessage({ type: 'openProfile' });
  } catch {
    chrome.tabs.create({ url: 'https://llmapi.isrc.ac.cn/profile' });
  }
}

async function refresh() {
  if (loadingBalance) return;
  loadingBalance = true;
  balanceError = '';
  await render();
  try {
    await chrome.runtime.sendMessage({ type: 'balance' });
  } catch {
    balanceError = '扩展连接中断，请重新打开弹窗。';
  } finally {
    loadingBalance = false;
    await render();
  }
}

$('check').onclick = async () => {
  $('check').disabled = true;
  let balanceUpdated = false;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'check' });
    balanceUpdated = Boolean(res?.balanceUpdated);
  } finally {
    if (!balanceUpdated) {
      await refresh();
    } else {
      await render();
    }
  }
};

$('enabled').onchange = () => {
  void chrome.runtime.sendMessage({ type: 'enabled', value: $('enabled').checked });
};

$('open').onclick = openProfile;
$('relogin').onclick = openProfile;
$('refresh').onclick = refresh;

chrome.storage.onChanged.addListener(() => {
  void render();
});

void refresh();
