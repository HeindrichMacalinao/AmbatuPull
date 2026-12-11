'use strict';

/**
 * @param {'Admin' | 'Superadmin' | 'User'} role
 * @param {string} reportRight
 * @param {string[]} rights
 * @param {boolean} [sensitiveHistory]
 * @returns {boolean}
 */
function canViewReport(role, reportRight, rights, sensitiveHistory = false) {
  if (role === 'Superadmin') return true;

  if (sensitiveHistory) {
    return rights.includes(reportRight) && rights.includes('jobhistory.view');
  }

  if (role === 'Admin') return true;
  return rights.includes(reportRight) || rights.includes('*');
}

module.exports = { canViewReport };
