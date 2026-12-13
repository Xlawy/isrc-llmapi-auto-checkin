const $ = id => document.getElementById(id);

let loadingBalance = false;
let balanceError = '';

const todayKey = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

function formatClock(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function setPill(text, kind) {
  $('pill-text').textContent = text;
  $('pill').className = `pill pill-${kind}`;
}

async function render() {
  const { state = { enabled: true }, balance } = await chrome.storage.local.get(['state', 'balance']);
  const today = todayKey();
  const active = state.status === 'running' && state.nextTry > Date.now();
  const checkedToday = state.successDate === today;
  const failed = !active && state.status === 'failed';
  const needsLogin = Boolean((failed && state.needsLogin) || (!loadingBalance && balance?.needsLogin));

  // Account name
  const accountLabel = balance?.displayName || balance?.username || (balance?.userId ? `#${balance.userId}` : '');
  if (accountLabel) {
    $('account').textContent = accountLabel;
    $('account').classList.remove('hidden');
  } else {
    $('account').classList.add('hidden');
  }

  // Status pill
  if (active) {
    setPill('签到中', 'running');
  } else if (needsLogin) {
    setPill('需补登录', 'failed');
  } else if (failed) {
    setPill('签到失败', 'failed');
  } else if (checkedToday) {
    setPill('今日已签', 'success');
  } else {
    setPill('待签到', 'idle');
  }

  // Alert box (only on failure or expired login)
  if (failed || (!loadingBalance && balance?.needsLogin)) {
    $('alert-box').classList.remove('hidden');
    $('alert-title').textContent = failed
      ? state.needsLogin
        ? '签到失败 · 登录已失效'
        : '签到失败'
      : '登录已失效';
    $('alert-msg').textContent = failed
      ? state.lastResult || '签到失败，请检查登录状态后重试。'
      : balance?.error || '登录已过期，请前往网站补登录。';
    $('relogin').classList.toggle('hidden', !needsLogin);
  } else {
    $('alert-box').classList.add('hidden');
  }

  // Balance value
  const hasBalanceErr = Boolean(balanceError || balance?.error);
  $('balance').textContent = loadingBalance && !balance?.text
    ? '读取中…'
    : hasBalanceErr
      ? '--'
      : balance?.text || '--';

  // Refresh icon state
  $('refresh').disabled = loadingBalance;
  $('refresh').classList.toggle('spinning', loadingBalance);

  // Hero stats row (used quota + today's check-in reward)
  const hasUsed = Boolean(!hasBalanceErr && balance?.usedText);
  const hasReward = Boolean(checkedToday && state.todayReward);
  $('used-stat').textContent = hasUsed ? `已用 ${balance.usedText}` : '';
  $('used-stat').classList.toggle('hidden', !hasUsed);
  $('reward-stat').textContent = hasReward ? `今日 +${state.todayReward}` : '';
  $('reward-stat').classList.toggle('hidden', !hasReward);
  document.querySelector('.hero-stats').classList.toggle('hidden', !hasUsed && !hasReward);

  // Subtle timestamp or balance error
  if (hasBalanceErr && !needsLogin) {
    $('balance-meta').textContent = balanceError || balance?.error;
  } else if (balance?.updatedAt) {
    $('balance-meta').textContent = `更新于 ${formatClock(balance.updatedAt)}`;
  } else {
    $('balance-meta').textContent = '';
  }

  // Optional single-line notice (retry schedule / notification warning)
  const notice =
    state.notificationWarning ||
    (failed && state.nextTry > Date.now() ? `下次自动重试：${formatClock(state.nextTry)}` : '');
  $('notice-line').textContent = notice;
  $('notice-line').classList.toggle('hidden', !notice);

  // Controls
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
    balanceError = '连接中断，请重开弹窗';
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
