import jwt from 'jsonwebtoken';
import DOTENV from '../constant/dotenv.constant.mjs';
import { ApiError } from './ApiError.mjs';

function getAccessSecret() {
  if (!DOTENV.JWT_SECRET) {
    throw new Error('JWT_SECRET must be configured in production.');
  }
  return DOTENV.JWT_SECRET;
}

function getRefreshSecret() {
  if (!DOTENV.JWT_REFRESH_SECRET) {
    throw new Error('JWT_REFRESH_SECRET must be configured in production.');
  }
  return DOTENV.JWT_REFRESH_SECRET;
}

/**
 * Sign a short-lived JWT access token.
 *
 * @param {Record<string, unknown>} payload
 * @param {import('jsonwebtoken').SignOptions} [options]
 * @returns {string}
 */
export function signAccessToken(payload, options = {}) {
  return jwt.sign({ ...payload, tokenType: 'access' }, getAccessSecret(), {
    expiresIn: DOTENV.JWT_ACCESS_TTL,
    issuer: DOTENV.APP_NAME,
    ...options,
  });
}

/**
 * Sign a longer-lived JWT refresh token.
 *
 * @param {Record<string, unknown>} payload
 * @param {import('jsonwebtoken').SignOptions} [options]
 * @returns {string}
 */
export function signRefreshToken(payload, options = {}) {
  return jwt.sign({ ...payload, tokenType: 'refresh' }, getRefreshSecret(), {
    expiresIn: DOTENV.JWT_REFRESH_TTL,
    issuer: DOTENV.APP_NAME,
    ...options,
  });
}

/**
 * Verify an access JWT and return its decoded payload.
 *
 * @param {string} token
 * @returns {import('jsonwebtoken').JwtPayload}
 */
export function verifyAccessToken(token) {
  try {
    const decoded = jwt.verify(token, getAccessSecret(), {
      issuer: DOTENV.APP_NAME,
    });
    if (typeof decoded === 'string' || decoded.tokenType !== 'access') {
      throw new ApiError(401, 'INVALID_TOKEN', 'Invalid access token.');
    }
    return decoded;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(401, 'INVALID_TOKEN', 'Access token is invalid or expired.');
  }
}

/**
 * Verify a refresh JWT and return its decoded payload.
 *
 * @param {string} token
 * @returns {import('jsonwebtoken').JwtPayload}
 */
export function verifyRefreshToken(token) {
  try {
    const decoded = jwt.verify(token, getRefreshSecret(), {
      issuer: DOTENV.APP_NAME,
    });
    if (typeof decoded === 'string' || decoded.tokenType !== 'refresh') {
      throw new ApiError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token.');
    }
    return decoded;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
  }
}

/**
 * Decode a JWT without verifying signature (for inspection/debugging only).
 *
 * @param {string} token
 * @returns {import('jsonwebtoken').JwtPayload | string | null}
 */
export function decodeToken(token) {
  return jwt.decode(token);
}
