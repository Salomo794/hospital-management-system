const PDFDocument = require('pdfkit');

// Render a claims batch as a PDF. Returns a Buffer.
function claimsBatchPdf({ insurerName, status, date, rows }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).text(`Claims batch — ${insurerName}`, { align: 'left' });
    doc.fontSize(10).text(`Status: ${status}    Date: ${date}`);
    doc.moveDown(0.5);

    const cols = [
      { label: 'Claim #', w: 70 },
      { label: 'Bill #', w: 60 },
      { label: 'Date', w: 60 },
      { label: 'Patient', w: 90 },
      { label: 'Member #', w: 70 },
      { label: 'Claimed', w: 60, align: 'right' },
    ];
    let x = 40;
    const headerY = doc.y;
    cols.forEach(c => { doc.text(c.label, x, headerY, { width: c.w, align: c.align || 'left' }); x += c.w; });
    doc.moveTo(40, doc.y + 2).lineTo(555, doc.y + 2).stroke();
    doc.moveDown(0.3);

    let total = 0;
    for (const r of rows) {
      x = 40;
      const y = doc.y;
      const vals = [r.claim_number, r.bill_number, r.bill_date, r.patient_name, r.member_number || '', Number(r.amount_claimed).toFixed(2)];
      cols.forEach((c, i) => { doc.text(String(vals[i] ?? ''), x, y, { width: c.w, align: c.align || 'left' }); x += c.w; });
      total += Number(r.amount_claimed);
      doc.moveDown(0.2);
    }
    doc.moveDown(0.3);
    doc.moveTo(40, doc.y).lineTo(555, doc.y).stroke();
    doc.moveDown(0.3);
    doc.fontSize(11).text(`Total: ${total.toFixed(2)}`, { align: 'right' });
    doc.end();
  });
}

module.exports = { claimsBatchPdf };
