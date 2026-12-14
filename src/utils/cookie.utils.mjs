import DOTENV from '../constant/dotenv.constant.mjs';

const ACCESS_COOKIE_MAX_AGE_MS = 15 * 60 * 1000;
const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Parse a raw `Cookie` header string into a key-value map.
 * @param {string | undefined} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return {};
  }

  const result = {};
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

/**
 * Set HttpOnly `accessToken` and `refreshToken` cookies and `Authorization` header.
 *
 * @param {import('express').Response} res
 * @param {{ accessToken: string, refreshToken?: string }} tokens
 */
export function setAuthCookiesAndHeader(res, { accessToken, refreshToken, patient = false }) {
  const baseCookieOptions = {
    httpOnly: true,
    secure: DOTENV.IS_PRODUCTION,
    sameSite: DOTENV.IS_PRODUCTION ? 'none' : 'lax',
    path: '/',
  };

  if (!patient) res.setHeader('Authorization', `Bearer ${accessToken}`);
  res.cookie(patient ? 'patientAccessToken' : 'accessToken', accessToken, {
    ...baseCookieOptions,
    maxAge: ACCESS_COOKIE_MAX_AGE_MS,
  });

  if (refreshToken) {
    res.cookie(patient ? 'patientRefreshToken' : 'refreshToken', refreshToken, {
      ...baseCookieOptions,
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
    });
  }
}

/**
 * Clear `accessToken` and `refreshToken` cookies on logout.
 * @param {import('express').Response} res
 */
export function clearAuthCookies(res, patient = false) {
  const baseCookieOptions = {
    httpOnly: true,
    secure: DOTENV.IS_PRODUCTION,
    sameSite: DOTENV.IS_PRODUCTION ? 'none' : 'lax',
    path: '/',
  };

  res.clearCookie(patient ? 'patientAccessToken' : 'accessToken', baseCookieOptions);
  res.clearCookie(patient ? 'patientRefreshToken' : 'refreshToken', baseCookieOptions);
}
