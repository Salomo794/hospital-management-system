const { ApiError } = require('./http');
const { SETTLED_PAYMENT_STATUSES } = require('../config/paymentMethods');

function money(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

// Only settled payments count. A mobile money charge the customer has not
// approved yet is sitting in the same table as a cash payment, and counting it
// would mark the bill paid before a single shilling has arrived. Filtering on
// the status here means every caller inherits that rule, so no code path can
// settle a bill from an unconfirmed charge.
const SETTLED_FILTER = SETTLED_PAYMENT_STATUSES.map(status => `'${status}'`).join(',');

// Recomputes a bill's paid total and status from the payment and refund ledger
// rather than by incrementing a running total. Deriving the figure means a
// bill can never drift out of step with the money actually recorded against
// it, and recording a payment and refunding one share the same code path.
async function recalculateBillPayment(connection, billId) {
  const [rows] = await connection.query(
    `SELECT b.id, b.net_amount, b.insurance_writeoff_amount,
            COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.id AND status IN (${SETTLED_FILTER})), 0)
            - COALESCE((SELECT SUM(amount) FROM payment_refunds WHERE bill_id = b.id), 0) AS ledger_paid
     FROM bills b WHERE b.id = ?`,
    [billId]
  );
  if (rows.length === 0) throw new ApiError(404, 'Bill not found');
  const bill = rows[0];
  // A ledger can never legitimately go negative, but clamping keeps a corrupted
  // row from turning into a negative bill total.
  const paidAmount = money(Math.max(Number(bill.ledger_paid), 0));
  const netAmount = Number(bill.net_amount);
  const payableAmount = money(Math.max(netAmount - Number(bill.insurance_writeoff_amount || 0), 0));
  const paymentStatus = paidAmount >= payableAmount ? 'paid' : paidAmount > 0 ? 'partial' : 'pending';
  await connection.query(
    'UPDATE bills SET paid_amount = ?, payment_status = ? WHERE id = ?',
    [paidAmount, paymentStatus, billId]
  );
  const [updated] = await connection.query('SELECT * FROM bills WHERE id = ?', [billId]);
  return updated[0];
}

// What the patient still has to pay on a bill.
//
// A bill with an insurer is split into the insurer's share and the patient's.
// Only the patient's share can be settled at the desk: the insurer's share is
// settled when its claim is paid, and that arrives as a payment with method
// 'insurance'. So for an insured bill the patient's balance is their share less
// what they have paid (net of refunds), counting everything except insurance
// payments. Without this, a mobile money prompt or a cash payment could swallow
// the insurer's share and the claim would later pay for something already paid.
//
// A bill with no insurer keeps the original rule: net amount less everything
// paid, including a manually recorded 'insurance' payment.
async function patientBalance(connection, bill) {
  const net = money(bill.net_amount);
  if (!bill.insurer_id) {
    const outstanding = money(net - Number(bill.paid_amount));
    return { insured: false, patientPayable: net, patientPaid: money(Number(bill.paid_amount)), outstanding, insurerShare: 0 };
  }
  const [rows] = await connection.query(
    `SELECT
       COALESCE((SELECT SUM(amount) FROM payments
                 WHERE bill_id = ? AND status IN (${SETTLED_FILTER}) AND payment_method <> 'insurance'), 0)
       - COALESCE((SELECT SUM(r.amount) FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
                 WHERE r.bill_id = ? AND p.payment_method <> 'insurance'), 0) AS patient_paid`,
    [bill.id, bill.id]
  );
  const patientPayable = money(bill.patient_payable_amount ?? net);
  const patientPaid = money(Math.max(Number(rows[0].patient_paid), 0));
  return {
    insured: true,
    patientPayable,
    patientPaid,
    outstanding: money(patientPayable - patientPaid),
    insurerShare: money(bill.insurance_claim_amount || 0),
  };
}

// Same as patientBalance, for callers that only have a bill id.
async function patientBalanceById(connection, billId) {
  const [rows] = await connection.query('SELECT * FROM bills WHERE id = ?', [billId]);
  if (rows.length === 0) throw new ApiError(404, 'Bill not found');
  return patientBalance(connection, rows[0]);
}

module.exports = { money, patientBalance, patientBalanceById, recalculateBillPayment };
