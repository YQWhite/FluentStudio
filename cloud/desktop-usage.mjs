// Compatibility responses for released clients. This module never records or charges usage.
import crypto from 'node:crypto';
import { accountState } from './entitlements.mjs';
export function initDesktopUsage() {}
function state(db, userId, sessionHash, input) {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input?.deviceId || '')) throw Object.assign(new Error('无效的设备标识'), { status: 400 });
  return { ...accountState(db, userId, sessionHash), desktopGrant: { id: crypto.randomUUID(), budgetMs: null } };
}
export const authorizeDesktop = state, authorizeReplayDevice = state;
export const releaseReplayDevice = (db, userId, input) => accountState(db, userId);
export const settleDesktop = (db, userId, sessionHash) => accountState(db, userId, sessionHash);
