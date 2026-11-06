'use strict';

const PDFDocument = require('pdfkit');

function claimsBatchPdf({ insurerName, status, date, rows }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const columns = [
      { label: 'Claim #', width: 70 },
      { label: 'Bill #', width: 60 },
      { label: 'Date', width: 60 },
      { label: 'Patient', width: 90 },
      { label: 'Member #', width: 70 },
      { label: 'Claimed', width: 60, align: 'right' },
    ];
    const left = 40;
    const tableWidth = columns.reduce((total, column) => total + column.width, 0);

    const drawHeader = () => {
      if (doc.y === doc.page.margins.top) {
        doc.fontSize(16).text(`Claims batch - ${insurerName}`);
        doc.fontSize(10).text(`Status: ${status}    Date: ${date}`);
        doc.moveDown(0.5);
      }
      const y = doc.y;
      let x = left;
      columns.forEach(column => {
        doc.fontSize(9).text(column.label, x, y, { width: column.width, align: column.align || 'left' });
        x += column.width;
      });
      doc.moveTo(left, y + 13).lineTo(left + tableWidth, y + 13).stroke();
      doc.y = y + 17;
    };

    drawHeader();
    let total = 0;
    for (const row of rows) {
      const values = [
        row.claim_number,
        row.bill_number,
        row.bill_date,
        row.patient_name,
        row.member_number || '',
        Number(row.amount_claimed).toFixed(2),
      ].map(value => String(value ?? ''));
      const heights = values.map((value, index) => doc.heightOfString(value, {
        width: columns[index].width,
        align: columns[index].align || 'left',
        fontSize: 9,
      }));
      const rowHeight = Math.max(...heights, 11) + 4;
      if (doc.y + rowHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        drawHeader();
      }

      const y = doc.y;
      let x = left;
      values.forEach((value, index) => {
        const column = columns[index];
        doc.fontSize(9).text(value, x, y, {
          width: column.width,
          height: rowHeight - 4,
          align: column.align || 'left',
        });
        x += column.width;
      });
      doc.y = y + rowHeight;
      total += Number(row.amount_claimed);
    }

    if (doc.y + 35 > doc.page.height - doc.page.margins.bottom) doc.addPage();
    doc.moveDown(0.3);
    doc.moveTo(left, doc.y).lineTo(left + tableWidth, doc.y).stroke();
    doc.moveDown(0.3);
    doc.fontSize(11).text(`Total: ${total.toFixed(2)}`, { align: 'right' });
    doc.end();
  });
}

module.exports = { claimsBatchPdf };
