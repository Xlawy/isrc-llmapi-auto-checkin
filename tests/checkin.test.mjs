import test from 'node:test';
import assert from 'node:assert/strict';
import { PROFILE_URL, checkIn, dayKey, formatBalance, getBalance } from '../core.mjs';

const ok = data => ({ status: 200, ok: true, json: async () => ({ success: true, data }) });
const auth = { access_token: 'temporary-test-token', user: { id: 1 } };
const usdConfig = { quota_per_unit: 500000, quota_display_type: 'USD', usd_exchange_rate: 7.3 };
const selfUser = { id: 1, username: 'alice', display_name: 'Alice', quota: 2500000, used_quota: 500000 };

function sequence(items) {
  const calls = [];
  return {
    calls,
    fetcher: async (url, options) => {
      calls.push({ url, options });
      const item = items.shift();
      if (item instanceof Error) throw item;
      assert.ok(item, `unexpected request to ${url}`);
      return item;
    }
  };
}

test('Beijing midnight rolls over correctly', () => {
  assert.equal(dayKey(Date.parse('2026-10-17T15:59:59Z')), '2026-10-17');
  assert.equal(dayKey(Date.parse('2026-10-17T16:00:00Z')), '2026-10-18');
});

test('refresh cookie, submit checkin, format reward, and refresh balance in one session', async () => {
  const s = sequence([
    ok(auth),
    ok({ stats: { checked_in_today: false } }),
    ok({ quota_awarded: 250000 }),
    ok(usdConfig),
    ok(selfUser)
  ]);
  const result = await checkIn(s.fetcher);
  assert.equal(result.already, false);
  assert.equal(result.quota, 250000);
  assert.equal(result.rewardText, '$0.5 USD');
  assert.equal(result.balance.text, '$5 USD');
  assert.equal(result.balance.usedText, '$1 USD');
  assert.equal(result.balance.displayName, 'Alice');
  assert.equal(s.calls[0].options.credentials, 'include');
  assert.equal(s.calls[0].options.method, 'POST');
  assert.equal(s.calls[2].options.headers.Authorization, 'Bearer temporary-test-token');
  assert.equal(s.calls.filter(c => c.url.endsWith('/api/user/auth/refresh')).length, 1);
});

test('already checked in does not POST again', async () => {
  const today = dayKey();
  const s = sequence([
    ok(auth),
    ok({ stats: { checked_in_today: true, records: [{ checkin_date: today, quota_awarded: 500000 }] } }),
    ok(usdConfig),
    ok(selfUser)
  ]);
  const result = await checkIn(s.fetcher);
  assert.equal(result.already, true);
  assert.equal(result.rewardText, '$1 USD');
  assert.equal(s.calls.filter(c => c.options.method === 'POST' && c.url.endsWith('/api/user/checkin')).length, 0);
});

test('expired login (401) sets needsLogin and stops without checkin submission', async () => {
  const s = sequence([{ status: 401 }]);
  await assert.rejects(
    checkIn(s.fetcher),
    e => !e.retry && e.needsLogin === true && e.code === 'AUTH_REQUIRED' && /补登录/.test(e.message)
  );
  assert.equal(s.calls.length, 1);
});

test('AUTH_UNAUTHORIZED JSON body sets needsLogin', async () => {
  const s = sequence([
    { status: 200, ok: true, json: async () => ({ success: false, code: 'AUTH_UNAUTHORIZED', message: 'Unauthorized' }) }
  ]);
  await assert.rejects(
    checkIn(s.fetcher),
    e => !e.retry && e.needsLogin === true && e.code === 'AUTH_REQUIRED'
  );
});

test('ambiguous timeout is verified before failing', async () => {
  const today = dayKey();
  const s = sequence([
    ok(auth),
    ok({ stats: { checked_in_today: false } }),
    new Error('timeout'),
    ok({ stats: { checked_in_today: true, records: [{ checkin_date: today, quota_awarded: 100000 }] } }),
    ok(usdConfig),
    ok(selfUser)
  ]);
  const result = await checkIn(s.fetcher);
  assert.equal(result.already, true);
  assert.equal(result.quota, 100000);
});

test('captcha is actionable, marked needsLogin, and not retried', async () => {
  const s = sequence([
    ok(auth),
    ok({ stats: { checked_in_today: false } }),
    { status: 200, ok: true, json: async () => ({ success: false, message: 'Turnstile required' }) },
    ok({ stats: { checked_in_today: false } })
  ]);
  await assert.rejects(
    checkIn(s.fetcher),
    e => !e.retry && e.needsLogin === true && e.code === 'CAPTCHA_REQUIRED' && /安全验证/.test(e.message)
  );
});

test('HTTP 409 session conflict is retried even if message contains expired', async () => {
  const s = sequence([
    { status: 409, ok: false, json: async () => ({ success: false, message: 'session expired during refresh' }) }
  ]);
  await assert.rejects(
    checkIn(s.fetcher),
    e => e.retry === true && e.needsLogin === false && e.code === 'SESSION_CONFLICT'
  );
});

test('non-auth expired message (e.g. quota expired) is not misclassified as needsLogin', async () => {
  const s = sequence([
    ok(auth),
    ok({ stats: { checked_in_today: false } }),
    { status: 400, ok: false, json: async () => ({ success: false, message: 'quota expired' }) },
    ok({ stats: { checked_in_today: false } })
  ]);
  await assert.rejects(
    checkIn(s.fetcher),
    e => e.retry === false && e.needsLogin === false && e.code === 'API_ERROR'
  );
});

test('server error allows bounded worker retry', async () => {
  await assert.rejects(
    checkIn(async () => ({ status: 503 })),
    e => e.retry === true && e.needsLogin === false
  );
});

test('unknown status schema never submits', async () => {
  const s = sequence([ok(auth), ok({})]);
  await assert.rejects(checkIn(s.fetcher), /格式发生变化/);
  assert.equal(s.calls.length, 2);
});

test('balance formats configured units and preserves zero', () => {
  assert.equal(formatBalance(1250000, { quota_per_unit: 500000, quota_display_type: 'USD' }), '$2.5 USD');
  assert.equal(formatBalance(0, { quota_per_unit: 500000, quota_display_type: 'USD' }), '$0 USD');
  assert.equal(
    formatBalance(500000, { quota_per_unit: 500000, quota_display_type: 'CNY', usd_exchange_rate: 7.3 }),
    '¥7.3 CNY'
  );
  assert.equal(
    formatBalance(500000, {
      quota_per_unit: 500000,
      quota_display_type: 'CUSTOM',
      custom_currency_exchange_rate: 2,
      custom_currency_symbol: '¤'
    }),
    '¤ 2'
  );
  assert.match(formatBalance(50, {}), /原始额度单位/);
  assert.equal(formatBalance(50, { quota_display_type: 'TOKENS' }), '50 Tokens');
});

test('balance uses remaining quota and never submits checkin', async () => {
  const s = sequence([ok(auth), ok(selfUser), ok(usdConfig)]);
  const result = await getBalance(s.fetcher);
  assert.equal(result.text, '$5 USD');
  assert.equal(result.usedText, '$1 USD');
  assert.equal(result.userId, 1);
  assert.ok(s.calls[1].url.endsWith('/api/user/self'));
  assert.equal(s.calls.filter(c => c.url.includes('/checkin')).length, 0);
});

test('balance rejects account mismatch and falls back when unit config fails', async () => {
  const wrong = sequence([ok(auth), ok({ id: 2, quota: 100 })]);
  await assert.rejects(getBalance(wrong.fetcher), /账号不匹配/);
  const fallback = sequence([ok(auth), ok({ id: 1, quota: 100 }), { status: 503 }]);
  assert.match((await getBalance(fallback.fetcher)).text, /原始额度单位/);
});

test('worker deduplicates, updates balance, handles auth failure notification & click-to-login', async () => {
  const store = { state: { enabled: true }, balance: null };
  let fetchCount = 0;
  let lastNotification = null;
  let clickHandler = null;
  const openedUrls = [];
  const listener = { addListener() {} };

  globalThis.chrome = {
    storage: {
      local: {
        get: async keys => {
          if (typeof keys === 'string') return { [keys]: structuredClone(store[keys]) };
          const out = {};
          for (const k of keys) out[k] = structuredClone(store[k]);
          return out;
        },
        set: async value => {
          Object.assign(store, structuredClone(value));
        }
      }
    },
    alarms: { get: async () => ({}), create: async () => {}, onAlarm: listener },
    runtime: { id: 'test', onStartup: listener, onInstalled: listener, onMessage: listener },
    notifications: {
      create: async (id, opts) => {
        lastNotification = { id, opts };
      },
      clear: async () => {},
      onClicked: {
        addListener(fn) {
          clickHandler = fn;
        }
      }
    },
    tabs: {
      query: async () => [],
      create: async ({ url }) => {
        openedUrls.push(url);
      }
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} }
  };

  const s = sequence([
    ok(auth),
    ok({ stats: { checked_in_today: false } }),
    ok({ quota_awarded: 500000 }),
    ok(usdConfig),
    ok(selfUser)
  ]);
  globalThis.fetch = async (...args) => {
    fetchCount++;
    return s.fetcher(...args);
  };

  const { run } = await import('../worker.js');
  await Promise.all([run(), run()]);
  assert.equal(fetchCount, 5);
  assert.equal(store.state.status, 'success');
  assert.equal(store.balance.text, '$5 USD');
  await run();
  assert.equal(fetchCount, 5);

  // Auth failure notifies with requireInteraction, clears stale balance, and clicking notification opens profile page
  store.state = { enabled: true };
  globalThis.fetch = async () => ({ status: 401 });
  const failOutcome = await run(true);
  assert.equal(failOutcome.balanceUpdated, true);
  assert.equal(store.state.status, 'failed');
  assert.equal(store.state.needsLogin, true);
  assert.equal(store.state.stopped, true);
  assert.equal(store.balance.needsLogin, true);
  assert.equal(lastNotification.opts.requireInteraction, true);
  assert.match(lastNotification.opts.title, /补登录/);

  clickHandler('isrc-checkin');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(openedUrls[0], PROFILE_URL);

  // openProfilePage does not hijack unrelated site tabs, only focuses existing /profile or /login tabs
  const { openProfilePage } = await import('../worker.js');
  const updatedTabs = [];
  globalThis.chrome.tabs.query = async () => [{ id: 7, url: 'https://llmapi.isrc.ac.cn/console/token', windowId: 1 }];
  globalThis.chrome.tabs.update = async (id, opts) => {
    updatedTabs.push({ id, opts });
  };
  await openProfilePage();
  assert.equal(updatedTabs.length, 0);
  assert.equal(openedUrls.length, 2);

  globalThis.chrome.tabs.query = async () => [{ id: 9, url: 'https://llmapi.isrc.ac.cn/profile?tab=1', windowId: 2 }];
  await openProfilePage();
  assert.equal(updatedTabs.length, 1);
  assert.equal(updatedTabs[0].id, 9);
  assert.equal(updatedTabs[0].opts.active, true);
  assert.equal(updatedTabs[0].opts.url, undefined);

  // Bounded retries on 503
  store.state = { enabled: true };
  globalThis.fetch = async () => ({ status: 503 });
  for (let i = 0; i < 4; i++) {
    store.state.nextTry = 0;
    await run();
  }
  assert.equal(store.state.attempts, 4);
  assert.equal(store.state.stopped, true);
  const before = store.state.lastAttempt;
  await run();
  assert.equal(store.state.lastAttempt, before);
});
