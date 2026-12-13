import { BASE, PROFILE_URL, checkIn, dayKey, getBalance } from './core.mjs';

const ALARM_NAME = 'isrc-daily';
const NOTIFICATION_ID = 'isrc-checkin';
const RETRIES = [60000, 300000, 1800000];

let running = null;
let balanceRunning = null;

async function settings() {
  const { state } = await chrome.storage.local.get('state');
  return state || { enabled: true };
}

async function save(patch) {
  const state = { ...(await settings()), ...patch };
  await chrome.storage.local.set({ state });
  return state;
}

async function setBadge(text, color) {
  try {
    await chrome.action.setBadgeText({ text });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
  } catch {
    // Ignore badge update failures in restricted contexts.
  }
}

async function notify(message, { failed = false, needsLogin = false } = {}) {
  const title = failed
    ? needsLogin
      ? 'ISRC 签到失败（请补登录）'
      : 'ISRC 签到失败'
    : 'ISRC 每日签到';
  try {
    await chrome.notifications.create(NOTIFICATION_ID, {
      type: 'basic',
      iconUrl: 'icon.png',
      title,
      message,
      priority: failed ? 2 : 0,
      requireInteraction: Boolean(failed && needsLogin)
    });
    await save({ notificationWarning: null });
  } catch {
    await save({ notificationWarning: '系统通知未能发出，请检查 Chrome 与操作系统的通知权限。' });
  }
}

export async function openProfilePage() {
  try {
    if (chrome.tabs?.query) {
      const tabs = await chrome.tabs.query({ url: `${BASE}/*` });
      const reusable = tabs?.find(
        tab => typeof tab.url === 'string' && (tab.url.startsWith(`${BASE}/profile`) || tab.url.startsWith(`${BASE}/login`))
      );
      if (reusable) {
        await chrome.tabs.update(reusable.id, { active: true });
        if (chrome.windows?.update && reusable.windowId != null) {
          await chrome.windows.update(reusable.windowId, { focused: true });
        }
        return;
      }
    }
  } catch {
    // Fall through to creating a new tab.
  }
  await chrome.tabs.create({ url: PROFILE_URL });
}

async function perform(manual = false) {
  const state = await settings();
  const today = dayKey();

  if (
    !manual &&
    (state.enabled === false ||
      state.successDate === today ||
      (state.attemptDate === today && (state.stopped || state.nextTry > Date.now())))
  ) {
    if (state.successDate === today) {
      await setBadge('✓', '#17834b');
    } else if (state.attemptDate !== today) {
      await setBadge('');
    }
    return { balanceUpdated: false };
  }

  const attempts = state.attemptDate === today ? (state.attempts || 0) + 1 : 1;
  // Short lease prevents a terminated worker from leaving an infinite busy state.
  await save({
    attemptDate: today,
    attempts,
    lastAttempt: Date.now(),
    status: 'running',
    needsLogin: false,
    errorCode: null,
    nextTry: Date.now() + 120000,
    stopped: false
  });

  try {
    const result = await checkIn();
    const rewardPart = result.rewardText ? `获得额度：${result.rewardText}。` : '';
    const balancePart = result.balance?.text ? `当前余额：${result.balance.text}。` : '';
    const message = `${result.already ? '今日已完成签到。' : '签到成功！'}${rewardPart}${balancePart}`;

    await save({
      status: 'success',
      successDate: result.date,
      userId: result.userId,
      todayReward: result.rewardText,
      needsLogin: false,
      errorCode: null,
      lastResult: message,
      lastFinished: Date.now(),
      attempts: 0,
      nextTry: 0,
      stopped: false
    });

    if (result.balance) {
      await chrome.storage.local.set({ balance: result.balance });
    }

    await setBadge('✓', '#17834b');
    await notify(message, { failed: false });
    return { balanceUpdated: Boolean(result.balance) };
  } catch (error) {
    const retryDelay = error?.retry && attempts <= RETRIES.length ? RETRIES[attempts - 1] : null;
    const needsLogin = Boolean(error?.needsLogin);
    const errorCode = error?.code || 'API_ERROR';
    const message = error?.message || '签到失败，原因未知。';

    await save({
      status: 'failed',
      needsLogin,
      errorCode,
      lastResult: message,
      lastFinished: Date.now(),
      nextTry: retryDelay ? Date.now() + retryDelay : 0,
      stopped: !retryDelay
    });

    if (needsLogin) {
      await chrome.storage.local.set({
        balance: {
          error: message,
          needsLogin: true,
          checkedAt: Date.now()
        }
      });
    }

    await setBadge('!', '#c93b2b');

    if (manual || attempts === 1 || !retryDelay) {
      const suffix = needsLogin
        ? ' 点击此通知前往网站补登录。'
        : retryDelay
          ? ' 将在稍后自动重试。'
          : ' 今日自动重试已停止，可打开扩展手动重试。';
      await notify(message + suffix, { failed: true, needsLogin });
    }
    return { balanceUpdated: needsLogin };
  }
}

export function run(manual = false) {
  if (running) return running;
  running = Promise.resolve(balanceRunning)
    .then(() => perform(manual))
    .finally(() => {
      running = null;
    });
  return running;
}

export function refreshBalance() {
  if (running) return running.then(() => refreshBalance());
  if (balanceRunning) return balanceRunning;
  balanceRunning = (async () => {
    try {
      const value = await getBalance();
      await chrome.storage.local.set({ balance: value });
    } catch (error) {
      // Do not keep displaying a previous account's balance after an error.
      await chrome.storage.local.set({
        balance: {
          error: error?.message || '余额读取失败',
          needsLogin: Boolean(error?.needsLogin),
          checkedAt: Date.now()
        }
      });
    }
  })().finally(() => {
    balanceRunning = null;
  });
  return balanceRunning;
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM_NAME))) {
    await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  }
}

chrome.runtime.onStartup.addListener(() => {
  void ensureAlarm().then(() => run());
});

chrome.runtime.onInstalled.addListener(() => {
  void ensureAlarm().then(() => run());
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM_NAME) void run();
});

if (chrome.notifications?.onClicked) {
  chrome.notifications.onClicked.addListener(notificationId => {
    if (notificationId !== NOTIFICATION_ID) return;
    void chrome.notifications.clear?.(NOTIFICATION_ID);
    void openProfilePage();
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'balance') {
    refreshBalance().then(
      () => reply({ ok: true }),
      () => reply({ ok: false })
    );
    return true;
  }
  if (message.type === 'check') {
    run(true).then(
      outcome => reply({ ok: true, balanceUpdated: Boolean(outcome?.balanceUpdated) }),
      () => reply({ ok: false, balanceUpdated: false })
    );
    return true;
  }
  if (message.type === 'enabled') {
    save({ enabled: !!message.value }).then(async () => {
      if (message.value) await run();
      reply({ ok: true });
    });
    return true;
  }
  if (message.type === 'openProfile') {
    openProfilePage().then(
      () => reply({ ok: true }),
      () => reply({ ok: false })
    );
    return true;
  }
});

void ensureAlarm();
