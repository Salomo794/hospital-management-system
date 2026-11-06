'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { claimsBatchPdf } = require('../utils/pdf');

test('claims batch PDF is valid and paginates long batches', async () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({
    claim_number: `CLM-${index + 1}`,
    bill_number: `BILL-${index + 1}`,
    bill_date: '2026-11-06',
    patient_name: `Patient ${index + 1} with a long name that wraps within the report column`,
    member_number: `MEM-${index + 1}`,
    amount_claimed: 100 + index,
  }));
  const pdf = await claimsBatchPdf({ insurerName: 'Example insurer', status: 'draft', date: '2026-11-06', rows });
  const contents = pdf.toString('latin1');

  assert.ok(pdf.subarray(0, 4).equals(Buffer.from('%PDF')));
  assert.ok((contents.match(/\/Type \/Page\b/g) || []).length > 1);
});
