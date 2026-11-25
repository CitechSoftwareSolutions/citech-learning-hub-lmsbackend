const PDFDocument = require("pdfkit");

const MAX_TEXT_LENGTH = 100000;

/**
 * Split raw admin-typed text into renderable blocks.
 *
 * A line that starts with "-", "*", "•" or "1." is treated as a bullet, a line
 * that ends with ":" (and carries no bullet marker) as a section heading, and
 * anything else as a paragraph. Blank lines become spacing.
 *
 * @param {string} text
 * @returns {Array<{ kind: "heading"|"bullet"|"paragraph"|"space", text: string }>}
 */
function parseSummaryBlocks(text) {
  const lines = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const blocks = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (line.length === 0) {
      if (blocks.length > 0 && blocks[blocks.length - 1].kind !== "space") {
        blocks.push({ kind: "space", text: "" });
      }
      continue;
    }

    const bulletMatch = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bulletMatch) {
      blocks.push({ kind: "bullet", text: bulletMatch[1].trim() });
      continue;
    }

    if (line.endsWith(":") && line.length <= 120) {
      blocks.push({ kind: "heading", text: line.replace(/:$/, "").trim() });
      continue;
    }

    blocks.push({ kind: "paragraph", text: line });
  }

  return blocks;
}

/**
 * Render an admin-typed point-wise summary into a downloadable PDF buffer.
 *
 * @param {object} params
 * @param {string} params.title      Material title, printed as the document heading
 * @param {string} params.content    Raw text typed by the administrator
 * @param {string} [params.subtitle] Optional context line (e.g. "Summary")
 * @returns {Promise<Buffer>}
 */
async function generateSummaryPdf({ title, content, subtitle }) {
  if (!content || typeof content !== "string" || content.trim().length === 0) {
    const error = new Error("Summary text is required to generate a PDF");
    error.statusCode = 400;
    throw error;
  }

  if (content.length > MAX_TEXT_LENGTH) {
    const error = new Error(
      `Summary text is too long. Maximum allowed length is ${MAX_TEXT_LENGTH} characters`
    );
    error.statusCode = 400;
    throw error;
  }

  const safeTitle = title && String(title).trim().length > 0 ? String(title).trim() : "Summary";
  const blocks = parseSummaryBlocks(content);

  return await new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "A4",
        margins: { top: 64, bottom: 64, left: 56, right: 56 },
        info: {
          Title: safeTitle,
          Creator: "CITECH LMS",
          Producer: "CITECH LMS",
        },
      });

      const chunks = [];
      doc.on("data", (chunk) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      // Title block
      doc.font("Helvetica-Bold").fontSize(18).fillColor("#0f172a").text(safeTitle, {
        align: "left",
      });

      if (subtitle && String(subtitle).trim().length > 0) {
        doc
          .moveDown(0.3)
          .font("Helvetica")
          .fontSize(10)
          .fillColor("#64748b")
          .text(String(subtitle).trim());
      }

      doc.moveDown(0.6);
      const ruleY = doc.y;
      doc
        .moveTo(doc.page.margins.left, ruleY)
        .lineTo(doc.page.width - doc.page.margins.right, ruleY)
        .strokeColor("#e2e8f0")
        .lineWidth(1)
        .stroke();
      doc.moveDown(1);

      const contentWidth =
        doc.page.width - doc.page.margins.left - doc.page.margins.right;

      for (const block of blocks) {
        switch (block.kind) {
          case "heading":
            doc.moveDown(0.5);
            doc
              .font("Helvetica-Bold")
              .fontSize(12.5)
              .fillColor("#0f172a")
              .text(block.text, { width: contentWidth });
            doc.moveDown(0.25);
            break;

          case "bullet": {
            doc.font("Helvetica").fontSize(11).fillColor("#1e293b");

            const bulletX = doc.page.margins.left + 4;
            const textX = doc.page.margins.left + 16;
            const startY = doc.y;

            // Draw the text first: it may break across pages, and pdfkit only
            // reports the final position afterwards.
            doc.text(block.text, textX, startY, {
              width: contentWidth - 16,
              lineGap: 2,
              align: "left",
            });

            doc
              .circle(bulletX + 2, startY + 5.5, 1.8)
              .fillColor("#2563eb")
              .fill();

            doc.fillColor("#1e293b");
            doc.x = doc.page.margins.left;
            doc.moveDown(0.35);
            break;
          }

          case "paragraph":
            doc
              .font("Helvetica")
              .fontSize(11)
              .fillColor("#1e293b")
              .text(block.text, { width: contentWidth, lineGap: 2, align: "left" });
            doc.moveDown(0.3);
            break;

          case "space":
          default:
            doc.moveDown(0.4);
            break;
        }
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = {
  generateSummaryPdf,
  parseSummaryBlocks,
  MAX_TEXT_LENGTH,
};
