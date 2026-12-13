export const BASE = 'https://llmapi.isrc.ac.cn';
export const PROFILE_URL = `${BASE}/profile`;

export const dayKey = (now = Date.now()) =>
  new Date(now + 8 * 3600000).toISOString().slice(0, 10);

export class CheckError extends Error {
  constructor(message, { retry = false, needsLogin = false, code = 'API_ERROR' } = {}) {
    super(message);
    this.name = 'CheckError';
    this.retry = retry;
    this.needsLogin = needsLogin;
    this.code = code;
  }
}

function isAuthMessage(text, code) {
  if (code === 'AUTH_UNAUTHORIZED' || code === 'UNAUTHORIZED') return true;
  return /(session|token|login|auth).*expired|expired.*(session|token|login|auth)|unauthorized|not logged in|invalid.*token|未登录|登录已过期|请先登录/i.test(
    text || ''
  );
}

export async function request(path, { token, method = 'GET', fetcher = fetch } = {}) {
  let response;
  try {
    response = await fetcher(BASE + path, {
      method,
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new CheckError('网络连接失败或请求超时，请检查网络，扩展将稍后自动重试。', {
      retry: true,
      code: 'NETWORK_ERROR'
    });
  }

  if (response.status === 401) {
    throw new CheckError('登录已过期或未登录，请前往网站补登录后再重试。', {
      retry: false,
      needsLogin: true,
      code: 'AUTH_REQUIRED'
    });
  }

  if (response.status === 403) {
    throw new CheckError('网站拒绝访问（HTTP 403），请前往网站重新登录或完成安全验证。', {
      retry: false,
      needsLogin: true,
      code: 'AUTH_REQUIRED'
    });
  }

  if (response.status === 429 || response.status >= 500) {
    throw new CheckError(`服务器暂时不可用（HTTP ${response.status}），将稍后自动重试。`, {
      retry: true,
      code: 'SERVER_ERROR'
    });
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new CheckError('网站返回了非 JSON 内容，可能已退出登录或触发安全验证，请前往网站补登录。', {
      retry: false,
      needsLogin: true,
      code: 'AUTH_REQUIRED'
    });
  }

  if (!response.ok || body?.success !== true) {
    const raw = typeof body?.message === 'string' ? body.message : '';
    const apiCode = typeof body?.code === 'string' ? body.code : '';
    if (response.status === 409) {
      throw new CheckError('登录会话正在刷新，请稍后重试。', {
        retry: true,
        code: 'SESSION_CONFLICT'
      });
    }
    if (/turnstile|captcha|验证/i.test(raw)) {
      throw new CheckError('网站要求安全验证，请前往个人中心手动完成本次签到。', {
        retry: false,
        needsLogin: true,
        code: 'CAPTCHA_REQUIRED'
      });
    }
    if (isAuthMessage(raw, apiCode)) {
      throw new CheckError('登录状态已失效，请前往网站补登录后再点击立即签到。', {
        retry: false,
        needsLogin: true,
        code: 'AUTH_REQUIRED'
      });
    }
    throw new CheckError('签到/接口请求失败' + (raw ? `：${raw.slice(0, 160)}` : `（HTTP ${response.status}）`), {
      retry: false,
      code: 'API_ERROR'
    });
  }

  return body.data;
}

export async function refreshAuth(fetcher = fetch) {
  const auth = await request('/api/user/auth/refresh', { method: 'POST', fetcher });
  if (!auth?.access_token || !Number.isInteger(auth?.user?.id)) {
    throw new CheckError('登录态刷新异常，请前往网站重新登录。', {
      retry: false,
      needsLogin: true,
      code: 'AUTH_REQUIRED'
    });
  }
  return auth;
}

export async function fetchStatusConfig(fetcher = fetch) {
  try {
    return await request('/api/status', { fetcher });
  } catch {
    return null;
  }
}

// quota is the remaining account balance (or award amount), not lifetime earned quota.
export function formatBalance(quota, config) {
  const raw = `${quota.toLocaleString('zh-CN')}（原始额度单位）`;
  if (!config) return raw;
  if (config.quota_display_type === 'TOKENS') return `${quota.toLocaleString('zh-CN')} Tokens`;
  if (!(Number.isFinite(config.quota_per_unit) && config.quota_per_unit > 0)) return raw;
  const type = config.quota_display_type;
  const rate =
    type === 'USD'
      ? 1
      : type === 'CNY'
        ? config.usd_exchange_rate
        : type === 'CUSTOM'
          ? config.custom_currency_exchange_rate
          : null;
  if (!(Number.isFinite(rate) && rate > 0)) return raw;
  const amount = (quota / config.quota_per_unit) * rate;
  if (!Number.isFinite(amount)) return raw;
  const value = amount.toLocaleString('zh-CN', { maximumFractionDigits: 4 });
  if (type === 'CUSTOM') {
    return config.custom_currency_symbol ? `${config.custom_currency_symbol} ${value}` : raw;
  }
  return `${type === 'CNY' ? '¥' : '$'}${value} ${type}`;
}

export async function getBalance(fetcher = fetch, existingAuth = null, existingConfig = undefined) {
  const auth = existingAuth || (await refreshAuth(fetcher));
  const user = await request('/api/user/self', { token: auth.access_token, fetcher });
  if (!Number.isFinite(user?.quota) || user.id !== auth.user.id) {
    throw new CheckError('余额接口返回异常或账号不匹配，请重新登录后再试。', {
      retry: false,
      needsLogin: true,
      code: 'API_ERROR'
    });
  }
  const config = existingConfig === undefined ? await fetchStatusConfig(fetcher) : existingConfig;
  const usedQuota = Number.isFinite(user.used_quota) ? user.used_quota : null;
  return {
    userId: user.id,
    username: typeof user.username === 'string' ? user.username : '',
    displayName: typeof user.display_name === 'string' ? user.display_name : '',
    quota: user.quota,
    usedQuota,
    text: formatBalance(user.quota, config),
    usedText: usedQuota !== null ? formatBalance(usedQuota, config) : null,
    updatedAt: Date.now()
  };
}

export async function checkIn(fetcher = fetch, now = Date.now()) {
  const call = (path, options) => request(path, { ...options, fetcher });
  const auth = await refreshAuth(fetcher);
  const token = auth.access_token;
  const date = dayKey(now);
  const statusPath = `/api/user/checkin?month=${date.slice(0, 7)}`;
  const status = await call(statusPath, { token });

  if (typeof status?.stats?.checked_in_today !== 'boolean') {
    throw new CheckError('签到状态接口格式发生变化，已停止提交，请手动检查网站。', {
      retry: false,
      code: 'API_ERROR'
    });
  }

  let already = status.stats.checked_in_today;
  let record = already ? status.stats.records?.find(r => r.checkin_date === date) : null;

  if (!already) {
    try {
      record = await call('/api/user/checkin', { method: 'POST', token });
    } catch (error) {
      // A timed-out or interrupted submission may have succeeded. Verify before reporting failure.
      try {
        const confirmed = await call(statusPath, { token });
        if (confirmed?.stats?.checked_in_today === true) {
          already = true;
          record = confirmed.stats.records?.find(r => r.checkin_date === date) || {};
        } else {
          throw error;
        }
      } catch (verifyError) {
        if (verifyError === error) throw error;
        throw error;
      }
    }
    if (!record || typeof record !== 'object') {
      throw new CheckError('签到响应缺少结果，请前往个人中心确认是否已签到。', {
        retry: false,
        code: 'API_ERROR'
      });
    }
  }

  const quota = Number.isFinite(record?.quota_awarded) ? record.quota_awarded : null;
  const config = await fetchStatusConfig(fetcher);
  const rewardText = quota !== null ? formatBalance(quota, config) : null;

  // Refresh balance with the same access_token so popup immediately shows the latest balance.
  let balance = null;
  try {
    balance = await getBalance(fetcher, auth, config);
  } catch {
    // Non-fatal: check-in itself already succeeded.
  }

  return {
    date,
    userId: auth.user.id,
    already,
    quota,
    rewardText,
    balance
  };
}
