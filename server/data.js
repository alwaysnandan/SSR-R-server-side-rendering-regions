'use strict';

// Mock bank data. Uppercase descriptions to fit the 5x7 bitmap font subset.
// A real deployment would pull from a transaction service.

const ACCOUNT = {
  holder: 'NANDAN JAIN',
  accountNumber: 'XXXX-4821',
  balanceCents: 1823456, // $18,234.56
  transactions: [
    { id: 't1', date: '2026-12-22', description: 'PAYROLL DEPOSIT',       amountCents:  450000 },
    { id: 't2', date: '2026-12-21', description: 'GROCERY STORE',         amountCents:  -8734 },
    { id: 't3', date: '2026-12-20', description: 'ELECTRIC UTILITY',      amountCents: -14250 },
    { id: 't4', date: '2026-12-19', description: 'COFFEE SHOP',           amountCents:   -612 },
    { id: 't5', date: '2026-12-18', description: 'ONLINE RETAILER',       amountCents:  -4999 },
    { id: 't6', date: '2026-12-17', description: 'REFUND: ONLINE RETAIL', amountCents:   2500 },
    { id: 't7', date: '2026-12-16', description: 'GAS STATION',           amountCents:  -5523 },
    { id: 't8', date: '2026-12-15', description: 'RESTAURANT',            amountCents:  -4215 },
  ],
};

// Simple user table for the login page.
const USERS = {
  demo: { password: 'demo', displayName: 'NANDAN JAIN' },
};

module.exports = { ACCOUNT, USERS };
