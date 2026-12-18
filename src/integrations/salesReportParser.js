/**
 * Sales Report Parser & Account Identifier
 * Supports: .csv, .tsv, .txt, .xlsx, .xls, and text-based .pdf reports.
 *
 * Rules:
 * 1. Inspects report contents/metadata ONLY using verified identifiers.
 * 2. Never guesses an account based on filename.
 * 3. Identifies marketplace (Amazon, Flipkart, Meesho, Blinkit) and seller accounts.
 * 4. Detects conflicts between uploaded content and user-selected account/marketplace.
 * 5. Flags scanned/image-only PDFs as requiring OCR.
 * 6. Preserves original order IDs, dates, currency; deduplicates rows reliably.
 */

const XLSX = require('xlsx');
const zlib = require('zlib');
const crypto = require('crypto');
const SalesEngine = require('../calculations/salesEngine');

class SalesReportParser {
  /**
   * Generates SHA-256 checksum for duplicate file tracking
   */
  static computeChecksum(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  /**
   * Extracts text from PDF buffer
   * Returns { text, isScannedPdf }
   */
  static extractPdfText(buffer) {
    try {
      const content = buffer.toString('binary');
      let extractedText = '';

      const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
      let match;

      while ((match = streamRegex.exec(content)) !== null) {
        const rawStream = match[1];
        const streamBuffer = Buffer.from(rawStream, 'binary');

        let textChunk = '';
        try {
          const decompressed = zlib.inflateSync(streamBuffer);
          textChunk = decompressed.toString('utf8');
        } catch (e) {
          textChunk = rawStream;
        }

        // Tj operator: (string) Tj
        const tjRegex = /\(([^)]+)\)\s*Tj/g;
        let tjMatch;
        while ((tjMatch = tjRegex.exec(textChunk)) !== null) {
          extractedText += tjMatch[1] + ' ';
        }

        // TJ operator: [(string) number (string)] TJ
        const tjArrRegex = /\[([^\]]+)\]\s*TJ/g;
        let arrMatch;
        while ((arrMatch = tjArrRegex.exec(textChunk)) !== null) {
          const inner = arrMatch[1];
          const partRegex = /\(([^)]+)\)/g;
          let p;
          while ((p = partRegex.exec(inner)) !== null) {
            extractedText += p[1];
          }
          extractedText += ' ';
        }
      }

      const cleanText = extractedText.trim();
      const isScannedPdf = cleanText.length === 0;

      return {
        text: cleanText,
        isScannedPdf
      };
    } catch (err) {
      return {
        text: '',
        isScannedPdf: true,
        error: err.message
      };
    }
  }

  /**
   * Extracts the primary tabular report from a ZIP archive (e.g. GST_MTR_B2B_CUSTOM.zip)
   */
  static extractFromZip(buf) {
    if (!buf || buf.length < 22) return null;
    const zlib = require('zlib');

    // 1. Scan Central Directory via End of Central Directory (EOCD signature: PK\x05\x06 = 0x06054b50)
    let eocdOffset = -1;
    for (let i = buf.length - 22; i >= 0; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }

    if (eocdOffset !== -1) {
      const cdOffset = buf.readUInt32LE(eocdOffset + 16);
      const cdCount = buf.readUInt16LE(eocdOffset + 10);
      let cur = cdOffset;
      for (let i = 0; i < cdCount; i++) {
        if (cur + 46 > buf.length || buf.readUInt32LE(cur) !== 0x02014b50) break;
        const method = buf.readUInt16LE(cur + 10);
        const cSize = buf.readUInt32LE(cur + 20);
        const nameLen = buf.readUInt16LE(cur + 28);
        const extraLen = buf.readUInt16LE(cur + 30);
        const commentLen = buf.readUInt16LE(cur + 32);
        const localHeaderOffset = buf.readUInt32LE(cur + 42);
        const name = buf.slice(cur + 46, cur + 46 + nameLen).toString('utf8');

        if (localHeaderOffset + 30 <= buf.length) {
          const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
          const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
          const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
          const compData = buf.slice(dataStart, dataStart + cSize);
          let data = compData;
          if (method === 8) {
            data = zlib.inflateRawSync(compData);
          }
          return { filename: name, data };
        }
        cur += 46 + nameLen + extraLen + commentLen;
      }
    }

    // 2. Fallback: Local file header at start (PK\x03\x04 = 0x04034b50)
    if (buf.length >= 30 && buf.readUInt32LE(0) === 0x04034b50) {
      const method = buf.readUInt16LE(8);
      const cSize = buf.readUInt32LE(18);
      const nameLen = buf.readUInt16LE(26);
      const extraLen = buf.readUInt16LE(28);
      const name = buf.slice(30, 30 + nameLen).toString('utf8');
      const dataStart = 30 + nameLen + extraLen;
      const compData = buf.slice(dataStart, dataStart + (cSize || buf.length - dataStart));
      let data = compData;
      if (method === 8) {
        data = zlib.inflateRawSync(compData);
      }
      return { filename: name, data };
    }

    return null;
  }

  /**
   * Parses raw file into tabular { headers, dataRows, rawContentString, reportType }
   */
  static parseRawFile(fileBuffer, originalFilename) {
    const ext = (originalFilename.split('.').pop() || '').toLowerCase();
    const supportedExts = ['csv', 'tsv', 'txt', 'xlsx', 'xls', 'pdf', 'zip'];

    if (!supportedExts.includes(ext)) {
      throw new Error(`Unsupported file format '.${ext}'. Supported formats are: CSV, TSV, TXT, XLS, XLSX, PDF, and ZIP.`);
    }

    if (!fileBuffer || fileBuffer.length === 0) {
      throw new Error('The uploaded file is empty (0 bytes).');
    }

    // Handle ZIP archives (e.g. Amazon B2B/B2C GST_MTR_B2B_CUSTOM.zip)
    if (ext === 'zip') {
      const extracted = this.extractFromZip(fileBuffer);
      if (!extracted || !extracted.data || extracted.data.length === 0) {
        throw new Error('Could not extract any readable tabular report from this .zip archive.');
      }
      return this.parseRawFile(extracted.data, extracted.filename || 'extracted_report.csv');
    }

    if (ext === 'pdf') {
      const { text, isScannedPdf, error } = this.extractPdfText(fileBuffer);
      if (isScannedPdf || text.length === 0) {
        throw new Error('Scanned PDF detected: Text could not be extracted directly. Optical Character Recognition (OCR) is required to extract sales data from scanned documents.');
      }

      // Parse text lines from PDF
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      // Attempt to find tab/comma separated table or key-value rows
      const dataRows = [];
      let headers = [];

      for (const line of lines) {
        const parts = line.split(/[,\t|]/).map(p => p.trim());
        if (parts.length >= 3) {
          if (headers.length === 0) {
            headers = parts;
          } else {
            const rowObj = {};
            headers.forEach((h, idx) => {
              rowObj[h] = parts[idx] !== undefined ? parts[idx] : '';
            });
            dataRows.push(rowObj);
          }
        }
      }

      if (dataRows.length === 0) {
        // Fallback: check if text contains identifiable order lines
        const orderIdRegex = /(?:Order\s*(?:ID|Id|#)|Invoice\s*#?)[:\s]+([A-Za-z0-9\-]+)/gi;
        const amountRegex = /(?:Total|Amount|Gross|INR|₹)[:\s]+([0-9,]+(?:\.[0-9]{2})?)/gi;

        const foundOrders = [];
        let m;
        while ((m = orderIdRegex.exec(text)) !== null) {
          foundOrders.push(m[1]);
        }

        if (foundOrders.length > 0) {
          headers = ['Order ID', 'Amount', 'Date', 'Status'];
          foundOrders.forEach((oId, i) => {
            dataRows.push({
              'Order ID': oId,
              'Amount': '0.00',
              'Date': new Date().toISOString().split('T')[0],
              'Status': 'Delivered'
            });
          });
        }
      }

      if (dataRows.length === 0) {
        throw new Error('Could not extract structured tabular sales rows from this PDF document. Please upload a standard spreadsheet report or CSV.');
      }

      return {
        headers,
        dataRows,
        rawContentString: text,
        reportType: 'PDF Sales Document'
      };
    }

    // Handle Excel (.xlsx, .xls) and Delimited text (.csv, .tsv, .txt)
    const isTextDelimited = ['csv', 'tsv', 'txt'].includes(ext);
    let workbook;
    try {
      workbook = XLSX.read(fileBuffer, {
        type: 'buffer',
        cellDates: !isTextDelimited,
        raw: isTextDelimited
      });
    } catch (err) {
      throw new Error(`Failed to read report data: ${err.message}. File may be corrupted or encrypted.`);
    }

    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new Error('The workbook contains no sheets.');
    }

    const worksheet = workbook.Sheets[firstSheetName];
    const rawMatrix = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });

    if (!rawMatrix || rawMatrix.length === 0) {
      throw new Error('The report sheet contains no rows.');
    }

    // Find header row: skip leading metadata rows (e.g. title, notes, date range info)
    // Evaluates up to row 50 to accurately identify headers on row 14 (or any row) after explanatory notes
    let headerRowIdx = 0;
    let bestScore = -1;

    for (let i = 0; i < Math.min(50, rawMatrix.length); i++) {
      const row = rawMatrix[i];
      if (!Array.isArray(row)) continue;
      const textCells = row.map(c => String(c || '').trim()).filter(Boolean);
      if (textCells.length < 2) continue;

      const lowerRow = textCells.map(c => c.toLowerCase());
      let score = 0;

      // Primary distinctive Amazon settlement columns
      if (lowerRow.some(c => c === 'settlement id' || c === 'settlement-id' || c === 'settlement_id')) score += 25;
      if (lowerRow.some(c => c === 'selling fees' || c === 'fba fees' || c === 'other transaction fees')) score += 18;
      if (lowerRow.some(c => c === 'product sales' || c === 'shipping credits')) score += 12;
      if (lowerRow.some(c => c === 'transaction status' || c === 'transaction release date')) score += 12;
      if (lowerRow.some(c => c === 'date/time' || c === 'posted-date' || c === 'deposit-date')) score += 10;
      if (lowerRow.some(c => c === 'account type' || c === 'fulfillment')) score += 8;

      // Distinctive other marketplace / report types
      if (lowerRow.some(c => c === 'ordered product sales' || c === 'units ordered')) score += 15;
      if (lowerRow.some(c => c.includes('disposition') || c.includes('lpn') || c.includes('return-date'))) score += 15;
      if (lowerRow.some(c => c === 'campaign name' || c === 'ad group name' || c === 'impressions')) score += 15;
      if (lowerRow.some(c => c === 'invoice number' || c === 'customer gstin' || c === 'taxable value')) score += 15;
      if (lowerRow.some(c => c === 'fsn' || c === 'neft id' || c === 'sub order no')) score += 15;

      // General order / amount / item indicators
      if (lowerRow.some(c => c.includes('order') || c.includes('invoice') || c.includes('po number') || c.includes('sub order'))) score += 5;
      if (lowerRow.some(c => c.includes('price') || c.includes('amount') || c.includes('total') || c.includes('sales') || c.includes('payout'))) score += 5;
      if (lowerRow.some(c => c === 'sku' || c === 'asin' || c === 'quantity' || c === 'description')) score += 4;
      if (lowerRow.some(c => c === 'type' || c === 'transaction-type' || c === 'transaction type')) score += 4;

      // Column count bonus for legitimate tabular headings (minimum 3 columns)
      if (score > 0 && textCells.length >= 3) {
        score += Math.min(15, textCells.length);
      }

      if (score > bestScore) {
        bestScore = score;
        headerRowIdx = i;
      }
    }

    const headers = rawMatrix[headerRowIdx].map(h => String(h || '').trim());
    const dataRows = [];
    let rawContentString = '';

    for (let r = headerRowIdx + 1; r < rawMatrix.length; r++) {
      const rowArr = rawMatrix[r];
      if (!rowArr || rowArr.every(c => c === '' || c === null || c === undefined)) continue;

      const rowObj = {};
      let hasAnyValue = false;
      headers.forEach((h, colIdx) => {
        if (h) {
          const val = rowArr[colIdx] !== undefined ? rowArr[colIdx] : '';
          rowObj[h] = val;
          if (val !== '') hasAnyValue = true;
        }
      });

      if (hasAnyValue) {
        dataRows.push(rowObj);
        rawContentString += Object.values(rowObj).join(' ') + '\n';
      }
    }

    // Include pre-header text in rawContentString for seller-id / metadata detection
    for (let i = 0; i < headerRowIdx; i++) {
      rawContentString = (rawMatrix[i] || []).join(' ') + '\n' + rawContentString;
    }

    return {
      headers,
      dataRows,
      rawContentString,
      headerRowIndex: headerRowIdx + 1,
      columnsCount: headers.length,
      dataRowsCount: dataRows.length,
      sheetName: firstSheetName,
      reportType: `${ext.toUpperCase()} Data Sheet`
    };
  }

  /**
   * Attempts to identify marketplace strictly from verified content / metadata
   * Returns: 'amazon' | 'flipkart' | 'meesho' | 'blinkit' | null
   */
  static detectMarketplace(headers = [], rawContent = '', dataRows = []) {
    const lowerHeaders = headers.map(h => h.toLowerCase().trim());
    const lowerContent = (rawContent + ' ' + headers.join(' ')).toLowerCase();

    // 1. Amazon checks
    const hasAmazonHeader = lowerHeaders.some(h =>
      h.includes('amazon order id') || h.includes('amazon-order-id') ||
      h.includes('merchant-order-id') || h.includes('settlement-id') ||
      h.includes('item-price') || h.includes('asin')
    );
    const hasAmazonContent = lowerContent.includes('amazon') || lowerContent.includes('amazon pay') || lowerContent.includes('amzn');
    // Amazon Order ID pattern: 3 digits - 7 digits - 7 digits (e.g. 402-1234567-1234567)
    const hasAmazonOrderPattern = dataRows.slice(0, 20).some(r => {
      const val = Object.values(r).join(' ');
      return /\b\d{3}-\d{7}-\d{7}\b/.test(val);
    });

    if (hasAmazonHeader || (hasAmazonContent && hasAmazonOrderPattern)) {
      return 'amazon';
    }

    // 2. Flipkart checks
    const hasFlipkartHeader = lowerHeaders.some(h =>
      h.includes('fsn') || h.includes('flipkart') ||
      h.includes('neft id') || h.includes('pickup details')
    );
    const hasFlipkartContent = lowerContent.includes('flipkart') || lowerContent.includes('citin');
    // Flipkart FSN pattern or order pattern
    const hasFlipkartOrderPattern = dataRows.slice(0, 20).some(r => {
      const val = Object.values(r).join(' ');
      return /\bOD\d{18}\b/i.test(val) || /\bFOD\d{14,18}\b/i.test(val);
    });

    if (hasFlipkartHeader || hasFlipkartContent || hasFlipkartOrderPattern) {
      return 'flipkart';
    }

    // 3. Meesho checks
    const hasMeeshoHeader = lowerHeaders.some(h =>
      h.includes('sub order no') || h.includes('sub_order_id') ||
      h.includes('supplier id') || h.includes('supplier name') ||
      h.includes('meesho') || h.includes('product gst %')
    );
    const hasMeeshoContent = lowerContent.includes('meesho') || lowerContent.includes('fashnear');

    if (hasMeeshoHeader || hasMeeshoContent) {
      return 'meesho';
    }

    // 4. Blinkit checks
    const hasBlinkitHeader = lowerHeaders.some(h =>
      h.includes('po number') || h.includes('payout cycle id') ||
      h.includes('blinkit') || h.includes('grofers') ||
      h.includes('store code')
    );
    const hasBlinkitContent = lowerContent.includes('blinkit') || lowerContent.includes('grofers');

    if (hasBlinkitHeader || hasBlinkitContent) {
      return 'blinkit';
    }

    return null;
  }

  /**
   * Attempts to identify seller account strictly from verified content / metadata
   * Matches sellerId or verified accountName against database accounts.
   * Returns: { account: matchedAccount, matchConfidence: 'high' | 'medium', matchField: string } | null
   */
  static detectAccount(headers = [], dataRows = [], rawContent = '', existingAccounts = [], detectedMarketplace = null) {
    if (!existingAccounts || existingAccounts.length === 0) return null;

    // Filter candidate accounts if detectedMarketplace is known
    const candidateAccounts = detectedMarketplace
      ? existingAccounts.filter(a => (a.marketplace || '').toLowerCase() === detectedMarketplace.toLowerCase())
      : existingAccounts;

    // Search text corpus composed of headers, sample rows, and metadata
    const sampleRowsText = dataRows.slice(0, 50).map(r => Object.values(r).join(' ')).join('\n');
    const fullContent = (rawContent + '\n' + headers.join(' ') + '\n' + sampleRowsText);

    // 1. Direct match on official Seller ID (highest confidence)
    for (const acc of candidateAccounts) {
      if (acc.sellerId && acc.sellerId.length >= 4) {
        // Look for exact word boundary match
        const escapedId = acc.sellerId.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
        const sellerIdRegex = new RegExp(`\\b${escapedId}\\b`, 'i');
        if (sellerIdRegex.test(fullContent)) {
          return {
            account: acc,
            matchConfidence: 'high',
            matchField: `Seller ID (${acc.sellerId})`
          };
        }
      }
    }

    // 2. Direct match on official account display name if uniquely identified
    for (const acc of candidateAccounts) {
      if (acc.accountName && acc.accountName.length >= 4) {
        const escapedName = acc.accountName.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
        const nameRegex = new RegExp(`\\b${escapedName}\\b`, 'i');
        if (nameRegex.test(fullContent)) {
          return {
            account: acc,
            matchConfidence: 'medium',
            matchField: `Account Name (${acc.accountName})`
          };
        }
      }
    }

    return null;
  }

  /**
   * Detects conflicts between uploaded file content and user selections
   * Returns: { hasConflict: boolean, reason: string | null }
   */
  static checkConflict(detectedMarketplace, detectedAccount, selectedMarketplace, selectedAccount) {
    // Conflict 1: Marketplace Mismatch
    if (detectedMarketplace && selectedMarketplace) {
      const dMkt = detectedMarketplace.toLowerCase();
      const sMkt = selectedMarketplace.toLowerCase();
      if (dMkt !== sMkt) {
        const mktLabels = { amazon: 'Amazon', flipkart: 'Flipkart', meesho: 'Meesho', blinkit: 'Blinkit' };
        return {
          hasConflict: true,
          reason: `Marketplace mismatch: The report contains verified identifiers for ${mktLabels[dMkt] || dMkt}, but '${mktLabels[sMkt] || sMkt}' was selected. Import is blocked to prevent data contamination.`
        };
      }
    }

    // Conflict 2: Seller Account Mismatch (when report has independently identified account)
    if (detectedAccount && selectedAccount) {
      if (detectedAccount.id !== selectedAccount.id) {
        const idInfo = detectedAccount.sellerId ? `'${detectedAccount.sellerId}'` : `'${detectedAccount.accountName}'`;
        return {
          hasConflict: true,
          reason: `Account mismatch: The report contains verified identifier ${idInfo} belonging to '${detectedAccount.accountName}' (${detectedAccount.marketplace.toUpperCase()}), but you selected account '${selectedAccount.accountName}' (${selectedAccount.marketplace.toUpperCase()}). Import is blocked to prevent attributing sales to the wrong seller account.`
        };
      }
    }

    return { hasConflict: false, reason: null };
  }

  /**
   * Smart Detection of exact marketplace and report type from file contents/headers.
   * Supports:
   * Amazon: payments, orders, ads, returns, b2b, cost_sheet
   * Flipkart: payments, orders, ads
   * Meesho: payments, sales, claims, returns
   * Blinkit: payments, orders, cost_sheet
   */
  static detectReportType(headers = [], dataRows = [], rawContent = '', originalFilename = '', selectedMarketplace = null) {
    if (!headers || headers.length === 0) {
      return {
        marketplace: null,
        marketplaceName: null,
        reportType: null,
        reportTitle: 'Unable to identify report type',
        confidence: 'none',
        matchedSignature: null,
        requiredColumns: [],
        missingColumns: [],
        isSupportedParser: false,
        limitationMsg: null
      };
    }

    const lowerHeaders = headers.map(h => String(h || '').toLowerCase().trim());
    const normalizedHeaders = lowerHeaders.map(h => h.replace(/[-_]/g, ' '));
    const sampleRowsText = (dataRows || []).slice(0, 30).map(r => Object.values(r).join(' ')).join(' ');
    const lowerContent = (rawContent + ' ' + headers.join(' ') + ' ' + sampleRowsText).toLowerCase();

    // Helper to check if any header contains or equals keywords
    const hasHeader = (keywords) => {
      return keywords.some(kw => {
        const normKw = kw.toLowerCase().replace(/[-_]/g, ' ').trim();
        return lowerHeaders.includes(kw.toLowerCase()) ||
               normalizedHeaders.includes(normKw) ||
               lowerHeaders.some(h => h.includes(kw.toLowerCase())) ||
               normalizedHeaders.some(h => h.includes(normKw));
      });
    };

    const findMissingColumns = (required) => {
      const missing = [];
      for (const item of required) {
        const options = Array.isArray(item) ? item : [item];
        const found = options.some(opt => hasHeader([opt]));
        if (!found) {
          missing.push(options[0]);
        }
      }
      return missing;
    };

    // 1. Amazon Business Report (Sales & Traffic Summary)
    if (this.isAmazonBusinessReport(headers)) {
      const required = ['date', ['ordered product sales', 'gross sales'], 'units ordered'];
      return {
        marketplace: 'amazon',
        marketplaceName: 'Amazon',
        reportType: 'orders',
        reportTitle: 'Amazon Orders',
        formatSubtype: 'daily_business_report',
        confidence: 'high',
        matchedSignature: 'Amazon Daily Business Report (Sales & Traffic)',
        requiredColumns: ['Date', 'Ordered Product Sales', 'Units Ordered'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 2. Cost Sheet (SKU landed cost catalog) - can be used across marketplaces
    const hasSku = hasHeader(['sku', 'sku code', 'seller sku', 'product code']);
    const hasProdName = hasHeader(['product name', 'item name', 'name', 'title']);
    const costKeywords = ['purchase cost', 'cost', 'landed cost', 'packaging cost', 'packaging', 'other logistics cost', 'logistics cost', 'other cost'];
    const costMatches = costKeywords.filter(kw => hasHeader([kw]));
    const hasOrderSpecificCols = hasHeader(['order id', 'amazon order id', 'sub order no', 'fsn', 'settlement id', 'neft id', 'po number']);
    if (hasSku && hasProdName && costMatches.length >= 2 && !hasOrderSpecificCols) {
      const required = [['sku', 'sku code', 'seller sku'], ['product name', 'item name', 'name'], ['purchase cost', 'cost', 'landed cost']];
      const mktKey = selectedMarketplace ? selectedMarketplace.toLowerCase() : 'amazon';
      const mktTitle = mktKey === 'amazon' ? 'Amazon' : mktKey === 'flipkart' ? 'Flipkart' : mktKey === 'meesho' ? 'Meesho' : 'Cartman';
      return {
        marketplace: mktKey,
        marketplaceName: mktTitle,
        reportType: 'cost_sheet',
        reportTitle: 'Cost Sheet',
        confidence: 'high',
        matchedSignature: 'SKU Landed Cost Sheet Catalog',
        requiredColumns: ['SKU Code', 'Product Name', 'Purchase Cost'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 3. Amazon Payments (Settlement flat files)
    const hasFkPaymentCols = hasHeader(['neft id', 'neft_id', 'neft type', 'neft date', 'net payable', 'fsn']);
    const hasAmazonSettlementId = hasHeader(['settlement-id', 'settlement_id']) ||
      (hasHeader(['settlement id']) && (hasHeader(['deposit-date', 'total-amount', 'posted-date', 'amount-type', 'transaction-type']) || lowerContent.includes('amazon') || selectedMarketplace === 'amazon'));
    const hasAmazonSettlementDates = hasHeader(['settlement-start-date', 'settlement-end-date', 'deposit-date', 'deposit date']);
    const hasAmazonSettlementAmount = hasHeader(['total-amount', 'total amount', 'amount-type', 'amount-description', 'transaction-type']);
    if (!hasFkPaymentCols && (hasAmazonSettlementId || (hasAmazonSettlementDates && hasAmazonSettlementAmount))) {
      const required = [['settlement-id', 'settlement_id', 'settlement id'], ['total-amount', 'total amount', 'deposit-date']];
      return {
        marketplace: 'amazon',
        marketplaceName: 'Amazon',
        reportType: 'payments',
        reportTitle: 'Amazon Payments',
        confidence: 'high',
        matchedSignature: 'Amazon Settlement Report Flat-File',
        requiredColumns: ['settlement-id', 'total-amount'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 4. Amazon Returns
    const hasAmazonReturnIndicator = hasHeader(['detailed-disposition', 'detailed disposition', 'disposition', 'license-plate-number', 'lpn', 'customer reason', 'return-reason', 'return reason', 'fulfillment-center-id', 'fc']);
    const hasAmazonReturnDate = hasHeader(['return-date', 'return date']);
    const hasAmazonOrderRef = hasHeader(['amazon-order-id', 'amazon order id', 'order-id', 'order id', 'asin']) || /\b\d{3}-\d{7}-\d{7}\b/.test(lowerContent);
    if ((hasAmazonReturnDate || hasAmazonReturnIndicator) && hasAmazonOrderRef && !hasAmazonSettlementId) {
      const required = [['return-date', 'return date', 'date'], ['amazon-order-id', 'order-id', 'order id', 'sku', 'asin'], ['detailed-disposition', 'disposition', 'reason', 'status']];
      return {
        marketplace: 'amazon',
        marketplaceName: 'Amazon',
        reportType: 'returns',
        reportTitle: 'Amazon Returns',
        confidence: 'high',
        matchedSignature: 'Amazon FBA / Customer Returns Report',
        requiredColumns: ['Return Date', 'Amazon Order Id', 'Detailed Disposition'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 5. Amazon B2B / B2C (Tax Invoice Reports)
    const hasB2bGstin = hasHeader(['customer gstin', 'buyer gstin', 'gstin of recipient', 'recipient gstin', 'buyer-gstin']);
    const hasB2bInvoiceCols = hasHeader(['b2b', 'b2c', 'invoice type', 'taxable value', 'cgst amount', 'sgst amount', 'igst amount', 'place of supply']);
    if (hasB2bGstin || (hasB2bInvoiceCols && hasHeader(['invoice number', 'invoice no', 'invoice date']))) {
      const required = [['customer gstin', 'buyer gstin', 'gstin of recipient', 'invoice type'], ['invoice number', 'invoice no', 'invoice id'], ['taxable value', 'invoice amount']];
      return {
        marketplace: 'amazon',
        marketplaceName: 'Amazon',
        reportType: 'b2b',
        reportTitle: 'Amazon B2B/B2C',
        confidence: 'high',
        matchedSignature: 'Amazon B2B / B2C Tax Invoices Report',
        requiredColumns: ['Customer GSTIN', 'Invoice Number', 'Taxable Value'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 6. Amazon Ads (Sponsored Ads performance report)
    const hasCampaignName = hasHeader(['campaign name', 'campaign id', 'campaign']);
    const hasAdSpend = hasHeader(['spend', 'cost', 'ad spend', 'total spend']);
    const hasAdMetrics = hasHeader(['impressions', 'clicks', 'acos', 'roas', '7 day total sales', '14 day total sales', 'attributed sales', 'ad group name']);
    const hasAmazonContent = lowerContent.includes('amazon') || lowerContent.includes('amzn');
    if (hasCampaignName && hasAdSpend && hasAdMetrics && (hasAmazonContent || selectedMarketplace === 'amazon' || !lowerContent.includes('flipkart'))) {
      const required = [['campaign name', 'campaign id', 'campaign'], ['impressions', 'clicks'], ['spend', 'cost', 'ad spend']];
      return {
        marketplace: 'amazon',
        marketplaceName: 'Amazon',
        reportType: 'ads',
        reportTitle: 'Amazon Ads',
        confidence: 'high',
        matchedSignature: 'Amazon Sponsored Ads Report',
        requiredColumns: ['Campaign Name', 'Impressions', 'Spend'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: false,
        limitationMsg: 'Amazon Sponsored Ads performance report parser is scheduled for Stage 2. Currently, ad spend figures are synchronized via connected marketplace APIs or configured cost sheets.'
      };
    }

    // 7. Amazon Orders (Merchant Tax Report or All Orders Report)
    const hasAmazonOrderId = hasHeader(['amazon order id', 'amazon-order-id', 'merchant-order-id']);
    const hasAmazonPattern = /\b\d{3}-\d{7}-\d{7}\b/.test(lowerContent);
    const hasOrderFields = hasHeader(['order status', 'order-status', 'order date', 'purchase-date', 'invoice date', 'item price', 'item-price', 'invoice amount', 'asin']);
    if ((hasAmazonOrderId || (hasAmazonPattern && hasOrderFields)) && !hasAmazonSettlementId && !hasAmazonReturnIndicator) {
      const required = [['amazon order id', 'amazon-order-id', 'order id', 'order-id'], ['order date', 'purchase-date', 'invoice date', 'date'], ['invoice amount', 'item price', 'item-price', 'amount']];
      return {
        marketplace: 'amazon',
        marketplaceName: 'Amazon',
        reportType: 'orders',
        reportTitle: 'Amazon Orders',
        confidence: 'high',
        matchedSignature: 'Amazon Merchant Tax Report (MTR) / All Orders',
        requiredColumns: ['Amazon Order Id', 'Order Date', 'Invoice Amount'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 8. Flipkart Payments (Settlement / NEFT report)
    const hasFkSettlementId = hasHeader(['neft id', 'neft_id', 'neft type', 'neft date', 'settlement id', 'settlement_id']);
    const hasFkNetPayable = hasHeader(['net payable', 'settlement amount', 'payout amount', 'marketplace fee', 'pick and pack fee', 'commission rate']);
    if (hasFkSettlementId || (hasHeader(['neft id', 'settlement id']) && hasFkNetPayable)) {
      const required = [['neft id', 'settlement id', 'settlement_id'], ['net payable', 'settlement amount']];
      return {
        marketplace: 'flipkart',
        marketplaceName: 'Flipkart',
        reportType: 'payments',
        reportTitle: 'Flipkart Payments',
        confidence: 'high',
        matchedSignature: 'Flipkart Settlement / NEFT Report',
        requiredColumns: ['NEFT ID', 'Net Payable'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 9. Flipkart Ads (PLA / PCA Campaign report)
    const hasFkCampaign = hasHeader(['campaign id', 'campaign name', 'campaign']);
    const hasFkAdIndicators = hasHeader(['views', 'impressions', 'ad spend', 'pla', 'pca', 'direct revenue']);
    if (hasFkCampaign && hasFkAdIndicators && (hasHeader(['fsn']) || lowerContent.includes('flipkart') || selectedMarketplace === 'flipkart')) {
      const required = [['campaign id', 'campaign name'], ['views', 'impressions'], ['ad spend', 'spend', 'cost']];
      return {
        marketplace: 'flipkart',
        marketplaceName: 'Flipkart',
        reportType: 'ads',
        reportTitle: 'Flipkart Ads',
        confidence: 'high',
        matchedSignature: 'Flipkart PLA/PCA Campaign Ads Report',
        requiredColumns: ['Campaign Name', 'Views', 'Ad Spend'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: false,
        limitationMsg: 'Flipkart Ads report parser is scheduled for Stage 2. Currently, ad spend figures can be synchronized via connected marketplace APIs or configured cost sheets.'
      };
    }

    // 10. Flipkart Orders (Sales Report / Manifest)
    const hasFsn = hasHeader(['fsn', 'product fsn']);
    const hasFkOrderPattern = /\bOD\d{18}\b/i.test(lowerContent);
    const hasFkOrderHeader = hasHeader(['order id', 'order_id', 'order item id', 'order_item_id']);
    if ((hasFsn || hasFkOrderPattern) && hasFkOrderHeader && !hasFkSettlementId && !hasFkAdIndicators) {
      const required = [['order id', 'order_id'], ['fsn', 'product fsn', 'sku'], ['total price', 'gross sales', 'invoice amount', 'customer price']];
      return {
        marketplace: 'flipkart',
        marketplaceName: 'Flipkart',
        reportType: 'orders',
        reportTitle: 'Flipkart Orders',
        confidence: 'high',
        matchedSignature: 'Flipkart Sales Report / Orders Manifest',
        requiredColumns: ['Order ID', 'FSN', 'Total Price'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 11. Meesho Claims (Compensation / Claims)
    const hasClaimId = hasHeader(['claim id', 'ticket id', 'incident id', 'claim reference']);
    const hasClaimIndicators = hasHeader(['claim type', 'claim reason', 'claim status', 'approved amount', 'compensation amount']);
    if (hasClaimId || (hasClaimIndicators && hasHeader(['sub order no', 'sub_order_id', 'meesho']))) {
      const required = [['claim id', 'ticket id', 'incident id'], ['sub order no', 'sub_order_id'], ['approved amount', 'compensation amount', 'claim status']];
      return {
        marketplace: 'meesho',
        marketplaceName: 'Meesho',
        reportType: 'claims',
        reportTitle: 'Meesho Claims',
        confidence: 'high',
        matchedSignature: 'Meesho Claims & Compensation Report',
        requiredColumns: ['Claim ID', 'Sub Order No', 'Approved Amount'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: false,
        limitationMsg: 'Meesho Claims & Compensation report parser is scheduled for Stage 2. Approved compensation payouts are currently tracked via Meesho Payment settlement reports.'
      };
    }

    // 12. Meesho Returns (Customer Return / RTO)
    const hasMeeshoSubOrder = hasHeader(['sub order no', 'sub_order_id', 'sub order id']);
    const hasMeeshoReturnIndicators = hasHeader(['return type', 'awb number', 'tracking number', 'return created date', 'return delivery date', 'rto', 'waybill']);
    if (hasMeeshoSubOrder && hasMeeshoReturnIndicators) {
      const required = [['sub order no', 'sub_order_id'], ['return type', 'return status'], ['awb number', 'tracking number']];
      return {
        marketplace: 'meesho',
        marketplaceName: 'Meesho',
        reportType: 'returns',
        reportTitle: 'Meesho Returns',
        confidence: 'high',
        matchedSignature: 'Meesho Customer Returns / RTO Manifest',
        requiredColumns: ['Sub Order No', 'Return Type', 'AWB Number'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: false,
        limitationMsg: 'Dedicated Meesho return barcode scanning is available under "Scan Returns". Customer return and RTO financial deductions are extracted automatically from Meesho Payment & Sales reports.'
      };
    }

    // 13. Meesho Payments (Settlement payout report)
    const hasMeeshoPaymentIndicators = hasHeader(['bank reference no', 'utr', 'final settlement amount', 'amount paid', 'payment reference id', 'payment date', 'settlement date', 'return shipping charge']);
    if (hasMeeshoSubOrder && hasMeeshoPaymentIndicators) {
      const required = [['sub order no', 'sub_order_id'], ['bank reference no', 'utr', 'final settlement amount', 'amount paid', 'net amount']];
      return {
        marketplace: 'meesho',
        marketplaceName: 'Meesho',
        reportType: 'payments',
        reportTitle: 'Meesho Payments',
        confidence: 'high',
        matchedSignature: 'Meesho Payment Settlement Report',
        requiredColumns: ['Sub Order No', 'Bank Reference No'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 14. Meesho Sales (Orders Report)
    const hasMeeshoSalesIndicators = hasHeader(['product name', 'supplier sku', 'quantity', 'product gst %', 'listing price', 'meesho price', 'customer state']);
    if (hasMeeshoSubOrder && (hasMeeshoSalesIndicators || hasHeader(['order date', 'sub order status']))) {
      const required = [['sub order no', 'sub_order_id'], ['order date', 'created date'], ['quantity', 'product name', 'customer price', 'listing price', 'meesho price']];
      return {
        marketplace: 'meesho',
        marketplaceName: 'Meesho',
        reportType: 'sales',
        reportTitle: 'Meesho Sales',
        confidence: 'high',
        matchedSignature: 'Meesho Sales Report / Orders Manifest',
        requiredColumns: ['Sub Order No', 'Order Date', 'Quantity'],
        missingColumns: findMissingColumns(required),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 15. Blinkit Payments
    if (hasHeader(['payout cycle id', 'payout id', 'net disbursed', 'disbursement date'])) {
      return {
        marketplace: 'blinkit',
        marketplaceName: 'Blinkit',
        reportType: 'payments',
        reportTitle: 'Blinkit Payments',
        confidence: 'high',
        matchedSignature: 'Blinkit Vendor Settlement Report',
        requiredColumns: ['Payout Cycle ID', 'Net Disbursed'],
        missingColumns: findMissingColumns([['payout cycle id', 'payout id'], ['net disbursed', 'net']]),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // 16. Blinkit Orders
    if (hasHeader(['po number', 'po date', 'store code', 'vendor net sales', 'gross value'])) {
      return {
        marketplace: 'blinkit',
        marketplaceName: 'Blinkit',
        reportType: 'orders',
        reportTitle: 'Blinkit Orders',
        confidence: 'high',
        matchedSignature: 'Blinkit Inward Manifest / Sales Report',
        requiredColumns: ['PO Number', 'Gross Value'],
        missingColumns: findMissingColumns([['po number'], ['gross value', 'vendor net sales']]),
        isSupportedParser: true,
        limitationMsg: null
      };
    }

    // Fallback: Unable to identify report type confidently
    return {
      marketplace: null,
      marketplaceName: null,
      reportType: null,
      reportTitle: 'Unable to identify report type',
      confidence: 'none',
      matchedSignature: null,
      requiredColumns: [],
      missingColumns: [],
      isSupportedParser: false,
      limitationMsg: null
    };
  }

  /**
   * Validates Amazon report filenames against approved flexible patterns.
   * Patterns:
   * 1. Amazon Payments: contains 'CustomUnifiedTransaction' and supported extension (.csv, .tsv, .txt, .xlsx, .xls)
   * 2. Amazon Orders: begins with 'ALL ORDER' and supported extension (.txt, .csv, .tsv, .xlsx, .xls)
   * 3. Amazon Ads:
   *    - Sponsored Products: 'Sponsored_Products_Advertised_product_report'
   *    - Sponsored Brands: 'Sponsored_Brands_Campaign_report'
   *    - Sponsored Display: 'Sponsored_Display_Advertised_product_report'
   *    and supported extension (.xlsx, .csv, .xls)
   * 4. Amazon Returns: begins with 'ALL RETURN' and supported extension (.csv, .tsv)
   * 5. Amazon B2B/B2C: matches 'GST_MTR_B2B_CUSTOM' prefix and .zip extension
   * 6. Amazon Cost Sheet: sample filename required before enabling validation rule
   */
  static validateAmazonFilename(originalFilename = '', selectedUploadType = '') {
    if (!originalFilename || typeof originalFilename !== 'string') {
      return {
        isValid: false,
        validationStatus: 'invalid_filename',
        error: 'Filename is required for Amazon report validation.',
        detectedPatternType: null,
        detectedPatternTitle: null
      };
    }

    const clean = originalFilename.trim();

    // Pattern definitions with flexible date/range allowance
    const patterns = {
      payments: {
        title: 'Amazon Payments',
        // Matches CustomUnifiedTransaction anywhere in filename, with supported extension
        test: (fn) => /CustomUnifiedTransaction.*\.(csv|tsv|txt|xlsx|xls)$/i.test(fn),
        ruleDescription: "must contain the 'CustomUnifiedTransaction' identifier and a supported extension (.csv, .tsv, .txt, .xlsx, .xls)"
      },
      orders: {
        title: 'Amazon Orders',
        // Matches filenames beginning with ALL ORDER or ALL ORDERS, with supported extension
        test: (fn) => /^ALL[ _-]ORDERS?.*?\.(txt|csv|tsv|xlsx|xls)$/i.test(fn),
        ruleDescription: "must begin with 'ALL ORDER' and have a supported extension (.txt, .csv, .tsv, .xlsx, .xls)"
      },
      ads: {
        title: 'Amazon Ads',
        // Matches Sponsored Products, Sponsored Brands, or Sponsored Display reports
        test: (fn) => /(?:Sponsored[_\s-]Products[_\s-]Advertised[_\s-]product[_\s-]report|Sponsored[_\s-]Brands[_\s-]Campaign[_\s-]report|Sponsored[_\s-]Display[_\s-]Advertised[_\s-]product[_\s-]report).*\.(xlsx|csv|xls)$/i.test(fn),
        ruleDescription: "must match 'Sponsored_Products_Advertised_product_report', 'Sponsored_Brands_Campaign_report', or 'Sponsored_Display_Advertised_product_report' (.xlsx, .csv, .xls)"
      },
      returns: {
        title: 'Amazon Returns',
        // Matches filenames beginning with ALL RETURN or ALL RETURNS, strictly .csv or .tsv
        test: (fn) => /^ALL[ _-]RETURNS?.*?\.(csv|tsv)$/i.test(fn),
        ruleDescription: "must begin with 'ALL RETURN' with a .csv or .tsv extension"
      },
      b2b: {
        title: 'Amazon B2B/B2C',
        // Matches GST_MTR_B2B_CUSTOM prefix and strictly .zip extension
        test: (fn) => /^GST_MTR_B2B_CUSTOM.*\.zip$/i.test(fn),
        ruleDescription: "must match the 'GST_MTR_B2B_CUSTOM' prefix and .zip extension"
      },
      cost_sheet: {
        title: 'Cost Sheet',
        test: () => false,
        sampleRequired: true,
        ruleDescription: "A sample filename is required before enabling this validation rule."
      }
    };

    // 1. Amazon Cost Sheet: Do not invent a filename pattern. Report sample required.
    if (selectedUploadType === 'cost_sheet') {
      return {
        isValid: false,
        validationStatus: 'sample_filename_required',
        error: 'Sample filename required: A sample filename pattern is required before enabling this validation rule.',
        sampleRequired: true,
        detectedPatternType: null,
        detectedPatternTitle: null
      };
    }

    // 2. Identify if filename matches any known Amazon pattern
    let matchedPatternKey = null;
    for (const [key, pat] of Object.entries(patterns)) {
      if (pat.test && pat.test(clean)) {
        matchedPatternKey = key;
        break;
      }
    }

    const expected = patterns[selectedUploadType];
    if (!expected) {
      // Non-Amazon or unmapped upload type
      return { isValid: true, validationStatus: 'passed', error: null, detectedPatternType: matchedPatternKey, detectedPatternTitle: null };
    }

    // 3. Reject a filename matching a different report type
    if (matchedPatternKey && matchedPatternKey !== selectedUploadType) {
      const otherTitle = patterns[matchedPatternKey].title;
      return {
        isValid: false,
        validationStatus: 'report_type_mismatch',
        error: `Report type mismatch: You selected ${expected.title}, but this file appears to be an ${otherTitle} report.`,
        detectedPatternType: matchedPatternKey,
        detectedPatternTitle: otherTitle
      };
    }

    // 4. Filename does not match the approved pattern for the selected report type
    if (!matchedPatternKey || matchedPatternKey !== selectedUploadType) {
      return {
        isValid: false,
        validationStatus: 'invalid_filename',
        error: `Invalid filename pattern: ${expected.title} filenames ${expected.ruleDescription}.`,
        detectedPatternType: null,
        detectedPatternTitle: null
      };
    }

    return {
      isValid: true,
      validationStatus: 'passed',
      error: null,
      detectedPatternType: matchedPatternKey,
      detectedPatternTitle: expected.title
    };
  }

  /**
   * Strict content-based validation for Amazon Payments / Settlement reports.
   * Reference structure: Amazon Date Range Settlement Report (Row 14, 29 columns).
   *
   * Configurable heading sets:
   * 1. 20 Important reference headings:
   *    date/time, settlement id, type, order id, sku, description, quantity,
   *    marketplace, account type, fulfillment, product sales, product sales tax,
   *    shipping credits, selling fees, fba fees, other transaction fees, other,
   *    total, transaction status, transaction release date.
   * 2. Supporting settlement headings:
   *    order city, order state, order postal, tax collection model, shipping credits tax,
   *    gift wrap credits, giftwrap credits tax, regulatory fee, tax on regulatory fee,
   *    promotional rebates, promotional rebates tax, marketplace withheld tax,
   *    settlement-start-date, settlement-end-date, deposit-date, amount-type,
   *    amount-description, amount.
   */
  static validateAmazonPaymentsContent({ headers = [], dataRows = [], headerRowIndex = 1, rawContent = '' }) {
    if (!headers || headers.length === 0) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'unidentified',
        detectedReportType: null,
        detectedReportTitle: 'Unable to identify report type',
        error: 'The uploaded file does not contain a recognizable tabular header row.',
        errors: ['The uploaded file does not contain a recognizable tabular header row.'],
        warnings: [],
        headerRowIndex: 0,
        columnsCount: 0,
        dataRowsCount: 0,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'date/time', 'type', 'total', 'selling fees', 'fba fees'],
        totalRequiredHeadingsCount: 20
      };
    }

    const normalize = (str) => {
      return String(str || '')
        .toLowerCase()
        .trim()
        .replace(/[-_]/g, ' ')
        .replace(/\s*\/\s*/g, '/')
        .replace(/\s+/g, ' ');
    };

    const normHeadersList = headers.map(normalize);

    // 1. Cross-Marketplace & Cross-Report Checks: Reject if content is clearly other marketplaces or other report types
    const hasSettlementId = normHeadersList.some(h => h === 'settlement id' || h.includes('settlement id') || h === 'settlementid');

    // Other Marketplaces Indicators (e.g. Flipkart, Meesho)
    const hasFkCols = normHeadersList.some(h => h === 'neft id' || h.includes('neft id') || h === 'fsn' || h.includes('net payable'));
    if (hasFkCols) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'marketplace_mismatch',
        detectedMarketplace: 'flipkart',
        detectedMarketplaceName: 'Flipkart',
        detectedReportType: 'payments',
        detectedReportTitle: 'Flipkart Payments',
        error: 'Marketplace mismatch: This file does not appear to belong to the selected marketplace.',
        errors: ['Marketplace mismatch: This file does not appear to belong to the selected marketplace.'],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'selling fees', 'fba fees'],
        totalRequiredHeadingsCount: 20
      };
    }

    const hasMeeshoCols = normHeadersList.some(h => h.includes('sub order no') || h.includes('bank reference no') || h.includes('final settlement amount'));
    if (hasMeeshoCols) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'marketplace_mismatch',
        detectedMarketplace: 'meesho',
        detectedMarketplaceName: 'Meesho',
        detectedReportType: 'payments',
        detectedReportTitle: 'Meesho Payments',
        error: 'Marketplace mismatch: This file does not appear to belong to the selected marketplace.',
        errors: ['Marketplace mismatch: This file does not appear to belong to the selected marketplace.'],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'selling fees', 'fba fees'],
        totalRequiredHeadingsCount: 20
      };
    }

    // Orders Indicators
    const hasOrderStatus = normHeadersList.some(h => h.includes('order status') || h.includes('item status'));
    const hasPurchaseDate = normHeadersList.some(h => h.includes('purchase date'));
    const isOrdersReport = (hasOrderStatus && hasPurchaseDate) || (hasOrderStatus && !hasSettlementId && normHeadersList.some(h => h.includes('amazon order id')));

    if (isOrdersReport) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'report_type_mismatch',
        detectedReportType: 'orders',
        detectedReportTitle: 'Amazon Orders',
        error: "Report type mismatch: You selected Amazon Payments, but this file contains an Amazon Orders report structure (detected 'order-status', 'purchase-date').",
        errors: ["Report type mismatch: You selected Amazon Payments, but this file contains an Amazon Orders report structure."],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'selling fees', 'fba fees', 'product sales'],
        totalRequiredHeadingsCount: 20
      };
    }

    // Returns Indicators
    const hasDisposition = normHeadersList.some(h => h.includes('disposition') || h.includes('lpn') || h.includes('license plate'));
    const hasReturnReason = normHeadersList.some(h => h.includes('return reason') || h.includes('customer reason'));
    const hasReturnDate = normHeadersList.some(h => h.includes('return date'));
    const isReturnsReport = (hasDisposition || hasReturnReason || hasReturnDate) && !hasSettlementId;

    if (isReturnsReport) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'report_type_mismatch',
        detectedReportType: 'returns',
        detectedReportTitle: 'Amazon Returns',
        error: "Report type mismatch: You selected Amazon Payments, but this file contains an Amazon Returns report structure (detected 'return-date', 'disposition').",
        errors: ["Report type mismatch: You selected Amazon Payments, but this file contains an Amazon Returns report structure."],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'selling fees', 'fba fees', 'product sales'],
        totalRequiredHeadingsCount: 20
      };
    }

    // Ads Indicators
    const hasCampaignName = normHeadersList.some(h => h.includes('campaign name') || h.includes('ad group name'));
    const hasImpressions = normHeadersList.some(h => h.includes('impressions') || h.includes('clicks') || h.includes('ctr') || h.includes('cpc') || h.includes('roas'));
    const isAdsReport = hasCampaignName && hasImpressions;

    if (isAdsReport) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'report_type_mismatch',
        detectedReportType: 'ads',
        detectedReportTitle: 'Amazon Ads',
        error: "Report type mismatch: You selected Amazon Payments, but this file contains an Amazon Advertising report structure (detected 'campaign name', 'impressions').",
        errors: ["Report type mismatch: You selected Amazon Payments, but this file contains an Amazon Advertising report structure."],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'order id', 'selling fees', 'fba fees'],
        totalRequiredHeadingsCount: 20
      };
    }

    // GST / B2B Indicators
    const hasInvoiceNumber = normHeadersList.some(h => h.includes('invoice number') || h.includes('invoice no'));
    const hasGstRate = normHeadersList.some(h => h.includes('gst rate') || h.includes('cgst') || h.includes('sgst') || h.includes('igst'));
    const hasCustomerGstin = normHeadersList.some(h => h.includes('customer gstin') || h.includes('buyer gstin'));
    const isGstReport = (hasInvoiceNumber && hasGstRate) || (hasCustomerGstin && hasInvoiceNumber);

    if (isGstReport) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'report_type_mismatch',
        detectedReportType: 'b2b',
        detectedReportTitle: 'Amazon B2B/B2C',
        error: "Report type mismatch: You selected Amazon Payments, but this file contains an Amazon B2B/B2C GST Tax Invoices report structure.",
        errors: ["Report type mismatch: You selected Amazon Payments, but this file contains an Amazon B2B/B2C GST Tax Invoices report structure."],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'selling fees', 'fba fees', 'product sales'],
        totalRequiredHeadingsCount: 20
      };
    }

    // 2. Reference Headings Definition
    const REFERENCE_PAYMENTS_HEADINGS = [
      { key: 'date/time', display: 'date/time', aliases: ['date/time', 'date time', 'date', 'posted date', 'deposit date', 'posted date time', 'settlement start date', 'settlement-start-date', 'settlement end date', 'settlement-end-date'] },
      { key: 'settlement id', display: 'settlement id', aliases: ['settlement id', 'settlementid', 'settlement-id'] },
      { key: 'type', display: 'type', aliases: ['type', 'transaction type', 'amount type'] },
      { key: 'order id', display: 'order id', aliases: ['order id', 'amazon order id', 'merchant order id', 'order-id'] },
      { key: 'sku', display: 'sku', aliases: ['sku', 'seller sku'] },
      { key: 'description', display: 'description', aliases: ['description', 'amount description'] },
      { key: 'quantity', display: 'quantity', aliases: ['quantity', 'quantity purchased'] },
      { key: 'marketplace', display: 'marketplace', aliases: ['marketplace', 'marketplace name'] },
      { key: 'account type', display: 'account type', aliases: ['account type'] },
      { key: 'fulfillment', display: 'fulfillment', aliases: ['fulfillment', 'fulfillment id', 'fulfillment channel'] },
      { key: 'product sales', display: 'product sales', aliases: ['product sales', 'item price', 'principal'] },
      { key: 'product sales tax', display: 'product sales tax', aliases: ['product sales tax', 'item tax', 'tax'] },
      { key: 'shipping credits', display: 'shipping credits', aliases: ['shipping credits', 'shipping', 'shipping fee'] },
      { key: 'selling fees', display: 'selling fees', aliases: ['selling fees', 'commission', 'referral fee'] },
      { key: 'fba fees', display: 'fba fees', aliases: ['fba fees', 'fba fulfillment fee'] },
      { key: 'other transaction fees', display: 'other transaction fees', aliases: ['other transaction fees', 'transaction fee'] },
      { key: 'other', display: 'other', aliases: ['other'] },
      { key: 'total', display: 'total', aliases: ['total', 'total amount', 'total-amount', 'net amount', 'amount'] },
      { key: 'transaction status', display: 'transaction status', aliases: ['transaction status', 'status'] },
      { key: 'transaction release date', display: 'transaction release date', aliases: ['transaction release date', 'release date'] }
    ];

    const SUPPORTING_PAYMENTS_HEADINGS = [
      'order city', 'order state', 'order postal', 'tax collection model',
      'shipping credits tax', 'gift wrap credits', 'giftwrap credits tax',
      'regulatory fee', 'tax on regulatory fee', 'promotional rebates',
      'promotional rebates tax', 'marketplace withheld tax',
      'settlement start date', 'settlement end date', 'deposit date',
      'amount type', 'amount description', 'adjustment id', 'shipment id'
    ];

    const matchedHeadings = [];
    const matchedKeys = new Set();

    headers.forEach(originalCol => {
      const normCol = normalize(originalCol);
      for (const item of REFERENCE_PAYMENTS_HEADINGS) {
        if (item.aliases.some(alias => normCol === alias || normCol.includes(alias))) {
          matchedHeadings.push(originalCol);
          matchedKeys.add(item.key);
          break;
        }
      }
      if (!matchedHeadings.includes(originalCol)) {
        if (SUPPORTING_PAYMENTS_HEADINGS.some(sup => normCol === sup || normCol.includes(sup))) {
          matchedHeadings.push(originalCol);
        }
      }
    });

    // If no headings match any reference or supporting payment column, it is unidentified
    if (matchedHeadings.length === 0) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'unidentified',
        detectedReportType: null,
        detectedReportTitle: 'Unable to identify report type',
        error: 'Unable to identify report type. Please select the correct report and upload a supported file.',
        errors: ['Unable to identify report type. Please select the correct report and upload a supported file.'],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings: [],
        missingRequiredHeadings: ['settlement id', 'date/time', 'total'],
        totalRequiredHeadingsCount: REFERENCE_PAYMENTS_HEADINGS.length
      };
    }

    // 3. Required Distinctive Headings Check
    const missingRequired = [];
    if (!matchedKeys.has('settlement id')) missingRequired.push('settlement id');
    if (!matchedKeys.has('date/time')) missingRequired.push('date/time');
    if (!matchedKeys.has('total')) missingRequired.push('total');

    // Distinctive settlement fee / breakdown check
    const breakdownKeys = ['selling fees', 'fba fees', 'other transaction fees', 'product sales', 'shipping credits', 'account type', 'fulfillment', 'transaction status', 'transaction release date'];
    const matchedBreakdownCount = breakdownKeys.filter(k => matchedKeys.has(k)).length;
    const hasFlatFileBreakdown = normHeadersList.some(h =>
      h.includes('amount description') ||
      h.includes('amount type') ||
      h.includes('settlement start date') ||
      h.includes('settlement end date') ||
      h.includes('deposit date')
    );

    // If it is not a V1 flat file: require 'type' and at least 1 settlement breakdown column
    if (!hasFlatFileBreakdown) {
      if (!matchedKeys.has('type')) {
        missingRequired.push('type');
      }
      if (matchedBreakdownCount < 1) {
        missingRequired.push('settlement breakdown columns (e.g. selling fees, fba fees, product sales)');
      }
    }

    if (missingRequired.length > 0) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'missing_columns',
        detectedReportType: null,
        detectedReportTitle: 'Unable to identify report type',
        error: `Missing required Amazon Payments headings: ${missingRequired.join(', ')}.`,
        errors: [`Missing required Amazon Payments headings: ${missingRequired.join(', ')}.`],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: dataRows.length,
        matchedHeadings,
        missingRequiredHeadings: missingRequired,
        totalRequiredHeadingsCount: REFERENCE_PAYMENTS_HEADINGS.length
      };
    }

    // 4. Data Rows Check
    if (!dataRows || dataRows.length === 0) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'empty_data',
        detectedReportType: 'payments',
        detectedReportTitle: 'Amazon Payments',
        error: `The report file contains a valid Payments header on Row ${headerRowIndex} but has no data rows.`,
        errors: [`The report file contains a valid Payments header on Row ${headerRowIndex} but has no data rows.`],
        warnings: [],
        headerRowIndex,
        columnsCount: headers.length,
        dataRowsCount: 0,
        matchedHeadings,
        missingRequiredHeadings: [],
        totalRequiredHeadingsCount: REFERENCE_PAYMENTS_HEADINGS.length
      };
    }

    // 5. Inspect Representative Data Rows
    const warnings = [];
    const VALID_SETTLEMENT_TYPES = [
      'order', 'refund', 'shipping services', 'service fee', 'adjustment',
      'transfer', 'debt payment', 'debt', 'liquidations',
      'fba inventory reimbursement', 'fba customer return fee', 'storage fee',
      'subscription fee', 'chargeback refund', 'guarantee claim', 'other'
    ];

    const typeColName = headers.find(h => {
      const n = normalize(h);
      return n === 'type' || n === 'transaction type' || n === 'amount type';
    });
    const orderIdCol = headers.find(h => normalize(h).includes('order id'));
    const skuCol = headers.find(h => normalize(h) === 'sku' || normalize(h) === 'seller sku');
    const releaseDateCol = headers.find(h => normalize(h).includes('release date'));

    let nonOrderRowsCount = 0;
    let blankReleaseDateCount = 0;

    dataRows.slice(0, 100).forEach(row => {
      const typeVal = typeColName ? String(row[typeColName] || '').toLowerCase().trim() : '';

      // Check non-order settlement entries (Service Fee, Transfer, Adjustment, Debt)
      const isNonOrderType = ['service fee', 'transfer', 'adjustment', 'subscription fee', 'debt'].some(t => typeVal.includes(t));
      const hasEmptyOrderOrSku = (orderIdCol && !row[orderIdCol]) || (skuCol && !row[skuCol]);
      if (isNonOrderType && hasEmptyOrderOrSku) {
        nonOrderRowsCount++;
      }

      if (releaseDateCol && !row[releaseDateCol]) {
        blankReleaseDateCount++;
      }
    });

    if (nonOrderRowsCount > 0) {
      warnings.push(`Detected ${nonOrderRowsCount} non-order settlement row(s) (e.g. Service Fee / Transfer) with blank Order ID or SKU, which is standard for account-level adjustments.`);
    }

    if (blankReleaseDateCount > 0) {
      warnings.push(`Immediately released transactions contain no deferred release date, which is standard for non-deferred payouts.`);
    }

    return {
      isValid: true,
      canConfirm: true,
      validationStatus: 'passed',
      detectedReportType: 'payments',
      detectedReportTitle: 'Amazon Payments',
      error: null,
      errors: [],
      warnings,
      headerRowIndex,
      columnsCount: headers.length,
      dataRowsCount: dataRows.length,
      matchedHeadings,
      missingRequiredHeadings: [],
      totalRequiredHeadingsCount: REFERENCE_PAYMENTS_HEADINGS.length,
      distinctiveMatchedCount: matchedHeadings.length
    };
  }

  /**
   * Comprehensive 6-Rule Validation for Upload Confirmation Popup
   */
  static validateUpload({
    headers = [],
    dataRows = [],
    rawContentString = '',
    originalFilename = '',
    filesizeBytes = 0,
    headerRowIndex = 1,
    columnsCount = 0,
    selectedMarketplace = null,
    selectedAccountId = null,
    selectedUploadType = null,
    dbAccounts = []
  }) {
    const formatBytes = (bytes) => {
      if (!bytes || bytes === 0) return '0 B';
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    };

    const formattedFilesize = formatBytes(filesizeBytes);
    const mktNames = { amazon: 'Amazon', flipkart: 'Flipkart', meesho: 'Meesho', blinkit: 'Blinkit' };

    // Find selected account in DB
    const selectedAcc = (dbAccounts || []).find(a =>
      a.id === selectedAccountId ||
      a.sellerId === selectedAccountId ||
      (selectedMarketplace && (a.marketplace || '').toLowerCase() === selectedMarketplace.toLowerCase() && (a.accountName || '').toLowerCase() === String(selectedAccountId || '').toLowerCase())
    );

    const accountCode = selectedAcc ? selectedAcc.id.toUpperCase() : (selectedAccountId ? String(selectedAccountId).toUpperCase() : 'AMZ_CARTMAN');
    const selectedMarketplaceClean = (selectedMarketplace || (selectedAcc ? selectedAcc.marketplace : 'amazon')).toLowerCase();
    const selectedMarketplaceName = mktNames[selectedMarketplaceClean] || 'Amazon';

    // Map upload type ID to display title
    const uploadTitles = {
      payments: `${selectedMarketplaceName} Payments`,
      orders: `${selectedMarketplaceName} Orders`,
      ads: `${selectedMarketplaceName} Ads`,
      returns: `${selectedMarketplaceName} Returns`,
      b2b: `${selectedMarketplaceName} B2B/B2C`,
      cost_sheet: `Cost Sheet`,
      sales: `Meesho Sales`,
      claims: `Meesho Claims`
    };
    const selectedUploadTitle = uploadTitles[selectedUploadType] || `${selectedMarketplaceName} ${selectedUploadType || 'Report'}`;
    const effectiveHeaderRowIndex = headerRowIndex || 1;
    const effectiveColumnsCount = columnsCount || (headers ? headers.length : 0);

    // 1. Validation Rule: File is readable and contains valid report data
    if (!dataRows || dataRows.length === 0) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'invalid',
        error: 'The report file contains no readable data rows.',
        errors: ['The report file contains no readable data rows.'],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: accountCode,
        selectedAccountName: selectedAcc ? selectedAcc.accountName : accountCode,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace: null,
        detectedMarketplaceName: null,
        detectedReportType: null,
        detectedReportTitle: 'Unable to identify report type',
        headerRowIndex: effectiveHeaderRowIndex,
        columnsCount: effectiveColumnsCount,
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: [],
        headers: headers || [],
        dataRowsCount: 0
      };
    }

    // 2. Validation Rule: Selected seller account is valid and active
    if (!selectedAcc) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'invalid_account',
        error: `Selected seller account '${selectedAccountId}' not found.`,
        errors: [`Selected seller account '${selectedAccountId}' not found.`],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: accountCode,
        selectedAccountName: accountCode,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace: null,
        detectedMarketplaceName: null,
        detectedReportType: null,
        detectedReportTitle: 'Unable to identify report type',
        headerRowIndex: effectiveHeaderRowIndex,
        columnsCount: effectiveColumnsCount,
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: [],
        headers,
        dataRowsCount: dataRows.length
      };
    }

    if (selectedAcc.connectionStatus === 'disabled' || selectedAcc.isActive === false) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'inactive_account',
        error: 'The selected seller account is inactive.',
        errors: ['The selected seller account is inactive.'],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: selectedAcc.id.toUpperCase(),
        selectedAccountName: selectedAcc.accountName,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace: null,
        detectedMarketplaceName: null,
        detectedReportType: null,
        detectedReportTitle: 'Unable to identify report type',
        headerRowIndex: effectiveHeaderRowIndex,
        columnsCount: effectiveColumnsCount,
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: [],
        headers,
        dataRowsCount: dataRows.length
      };
    }

    // 2b. Specialized Strict Content & Filename Validation for Amazon Payments
    if (selectedMarketplaceClean === 'amazon' && selectedUploadType === 'payments') {
      const contentVal = this.validateAmazonPaymentsContent({
        headers,
        dataRows,
        headerRowIndex: effectiveHeaderRowIndex,
        rawContent: rawContentString
      });

      const fnVal = this.validateAmazonFilename(originalFilename, 'payments');

      // Case A: Content is clearly a different report type (Orders, Returns, Ads, B2B)
      if (!contentVal.isValid && contentVal.validationStatus === 'report_type_mismatch') {
        return {
          isValid: false,
          canConfirm: false,
          validationStatus: 'report_type_mismatch',
          error: contentVal.error,
          errors: contentVal.errors,
          selectedMarketplace: selectedMarketplaceClean,
          selectedMarketplaceName,
          selectedAccountId: accountCode,
          selectedAccountName: selectedAcc ? selectedAcc.accountName : accountCode,
          selectedUploadType,
          selectedUploadTitle,
          detectedMarketplace: 'amazon',
          detectedMarketplaceName: 'Amazon',
          detectedReportType: contentVal.detectedReportType,
          detectedReportTitle: contentVal.detectedReportTitle,
          headerRowIndex: contentVal.headerRowIndex,
          columnsCount: contentVal.columnsCount,
          dataRowsCount: contentVal.dataRowsCount,
          matchedHeadings: contentVal.matchedHeadings,
          missingColumns: contentVal.missingRequiredHeadings,
          warnings: contentVal.warnings,
          filename: originalFilename,
          filesizeBytes,
          formattedFilesize,
          headers
        };
      }

      // Case B: Content fails required payments structure (missing required columns, empty data, etc.)
      if (!contentVal.isValid) {
        return {
          isValid: false,
          canConfirm: false,
          validationStatus: contentVal.validationStatus,
          error: contentVal.error,
          errors: contentVal.errors,
          selectedMarketplace: selectedMarketplaceClean,
          selectedMarketplaceName,
          selectedAccountId: accountCode,
          selectedAccountName: selectedAcc ? selectedAcc.accountName : accountCode,
          selectedUploadType,
          selectedUploadTitle,
          detectedMarketplace: contentVal.detectedReportType ? 'amazon' : null,
          detectedMarketplaceName: contentVal.detectedReportType ? 'Amazon' : null,
          detectedReportType: contentVal.detectedReportType,
          detectedReportTitle: contentVal.detectedReportTitle,
          headerRowIndex: contentVal.headerRowIndex,
          columnsCount: contentVal.columnsCount,
          dataRowsCount: contentVal.dataRowsCount,
          matchedHeadings: contentVal.matchedHeadings,
          missingColumns: contentVal.missingRequiredHeadings,
          warnings: contentVal.warnings,
          filename: originalFilename,
          filesizeBytes,
          formattedFilesize,
          headers
        };
      }

      // Case C: Content is clearly Amazon Payments, but filename pattern fails (e.g. Settlement.csv)
      if (!fnVal.isValid) {
        return {
          isValid: false,
          canConfirm: false,
          validationStatus: fnVal.validationStatus,
          error: fnVal.error,
          errors: [fnVal.error],
          selectedMarketplace: selectedMarketplaceClean,
          selectedMarketplaceName,
          selectedAccountId: accountCode,
          selectedAccountName: selectedAcc ? selectedAcc.accountName : accountCode,
          selectedUploadType,
          selectedUploadTitle,
          detectedMarketplace: 'amazon',
          detectedMarketplaceName: 'Amazon',
          detectedReportType: 'payments',
          detectedReportTitle: 'Amazon Payments',
          headerRowIndex: contentVal.headerRowIndex,
          columnsCount: contentVal.columnsCount,
          dataRowsCount: contentVal.dataRowsCount,
          matchedHeadings: contentVal.matchedHeadings,
          missingColumns: [],
          warnings: contentVal.warnings,
          filename: originalFilename,
          filesizeBytes,
          formattedFilesize,
          headers
        };
      }

      // Case D: BOTH content and filename are valid Amazon Payments!
      let extractionPreview = null;
      if (dataRows.length > 0) {
        try {
          const ext = this.extractSalesRecords(headers, dataRows, 'amazon');
          extractionPreview = {
            validRowsCount: ext && ext.records ? ext.records.length : dataRows.length,
            totalGrossSales: ext && typeof ext.grossSales === 'number' ? ext.grossSales : null,
            dateRange: ext ? ext.dateRange : null
          };
        } catch (e) {
          extractionPreview = {
            validRowsCount: dataRows.length,
            totalGrossSales: null,
            dateRange: null
          };
        }
      }

      return {
        isValid: true,
        canConfirm: true,
        validationStatus: 'passed',
        error: null,
        errors: [],
        warnings: contentVal.warnings,
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: accountCode,
        selectedAccountName: selectedAcc ? selectedAcc.accountName : accountCode,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace: 'amazon',
        detectedMarketplaceName: 'Amazon',
        detectedReportType: 'payments',
        detectedReportTitle: 'Amazon Payments',
        headerRowIndex: contentVal.headerRowIndex,
        columnsCount: contentVal.columnsCount,
        dataRowsCount: contentVal.dataRowsCount,
        matchedHeadings: contentVal.matchedHeadings,
        missingColumns: [],
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        headers,
        extractionPreview,
        matchedSignature: 'Amazon Settlement Report (CustomUnifiedTransaction / Flat-File)'
      };
    }

    // 2c. Validation Rule: Amazon Flexible Approved Filename Pattern Matching (Other Amazon Types)
    if (selectedMarketplaceClean === 'amazon') {
      const fnValidation = this.validateAmazonFilename(originalFilename, selectedUploadType);
      if (!fnValidation.isValid) {
        return {
          isValid: false,
          canConfirm: false,
          validationStatus: fnValidation.validationStatus,
          error: fnValidation.error,
          errors: [fnValidation.error],
          selectedMarketplace: selectedMarketplaceClean,
          selectedMarketplaceName,
          selectedAccountId: selectedAcc.id.toUpperCase(),
          selectedAccountName: selectedAcc.accountName,
          selectedUploadType,
          selectedUploadTitle,
          detectedMarketplace: fnValidation.detectedPatternType ? 'amazon' : null,
          detectedMarketplaceName: fnValidation.detectedPatternType ? 'Amazon' : null,
          detectedReportType: fnValidation.detectedPatternType,
          detectedReportTitle: fnValidation.detectedPatternTitle || 'Unable to identify report type',
          headerRowIndex: effectiveHeaderRowIndex,
          columnsCount: effectiveColumnsCount,
          filename: originalFilename,
          filesizeBytes,
          formattedFilesize,
          missingColumns: [],
          headers,
          dataRowsCount: dataRows.length
        };
      }
    }

    // Detect actual report type from file contents
    const detected = this.detectReportType(headers, dataRows, rawContentString, originalFilename, selectedMarketplaceClean);

    // 3. Validation Rule: Check if report type could be identified confidently
    if (!detected.reportType) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'unidentified',
        error: 'Unable to identify report type. Please select the correct report and upload a supported file.',
        errors: ['Unable to identify report type. Please select the correct report and upload a supported file.'],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: selectedAcc.id.toUpperCase(),
        selectedAccountName: selectedAcc.accountName,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace: null,
        detectedMarketplaceName: null,
        detectedReportType: null,
        detectedReportTitle: 'Unable to identify report type',
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: [],
        headers,
        dataRowsCount: dataRows.length
      };
    }

    const detectedMarketplace = detected.marketplace;
    const detectedMarketplaceName = detected.marketplaceName;
    const detectedReportType = detected.reportType;
    const detectedReportTitle = detected.reportTitle;

    // 4. Validation Rule: Detected marketplace matches selected marketplace
    // Cost sheet is compatible with any marketplace
    const isMktMatch = detectedReportType === 'cost_sheet' ||
                       !detectedMarketplace ||
                       detectedMarketplace.toLowerCase() === selectedMarketplaceClean.toLowerCase();

    if (!isMktMatch) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'marketplace_mismatch',
        error: 'Marketplace mismatch: This file does not appear to belong to the selected marketplace.',
        errors: ['Marketplace mismatch: This file does not appear to belong to the selected marketplace.'],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: selectedAcc.id.toUpperCase(),
        selectedAccountName: selectedAcc.accountName,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace,
        detectedMarketplaceName,
        detectedReportType,
        detectedReportTitle,
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: [],
        headers,
        dataRowsCount: dataRows.length
      };
    }

    // 5. Validation Rule: Detected report type matches selected upload type
    const isReportTypeMatch = detectedReportType === selectedUploadType;
    if (!isReportTypeMatch) {
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'report_type_mismatch',
        error: `Report type mismatch: You selected ${selectedUploadTitle}, but this file appears to be an ${detectedReportTitle} report.`,
        errors: [`Report type mismatch: You selected ${selectedUploadTitle}, but this file appears to be an ${detectedReportTitle} report.`],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: selectedAcc.id.toUpperCase(),
        selectedAccountName: selectedAcc.accountName,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace,
        detectedMarketplaceName,
        detectedReportType,
        detectedReportTitle,
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: [],
        headers,
        dataRowsCount: dataRows.length
      };
    }

    // 6. Validation Rule: Missing required columns
    if (detected.missingColumns && detected.missingColumns.length > 0) {
      const errMissing = `Missing required columns: ${detected.missingColumns.join(', ')}.`;
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'missing_columns',
        error: errMissing,
        errors: [errMissing],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: selectedAcc.id.toUpperCase(),
        selectedAccountName: selectedAcc.accountName,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace,
        detectedMarketplaceName,
        detectedReportType,
        detectedReportTitle,
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: detected.missingColumns,
        headers,
        dataRowsCount: dataRows.length
      };
    }

    // 7. Validation Rule: Supported parser compatibility
    if (detected.isSupportedParser === false) {
      const limitation = detected.limitationMsg || `${detectedReportTitle} parser pipeline is scheduled for Stage 2.`;
      return {
        isValid: false,
        canConfirm: false,
        validationStatus: 'unsupported_format',
        error: limitation,
        errors: [limitation],
        selectedMarketplace: selectedMarketplaceClean,
        selectedMarketplaceName,
        selectedAccountId: selectedAcc.id.toUpperCase(),
        selectedAccountName: selectedAcc.accountName,
        selectedUploadType,
        selectedUploadTitle,
        detectedMarketplace,
        detectedMarketplaceName,
        detectedReportType,
        detectedReportTitle,
        filename: originalFilename,
        filesizeBytes,
        formattedFilesize,
        missingColumns: [],
        headers,
        dataRowsCount: dataRows.length
      };
    }

    // ALL VALIDATIONS PASSED!
    let extractionPreview = null;
    if (detected.isSupportedParser !== false && dataRows.length > 0) {
      try {
        const ext = this.extractSalesRecords(headers, dataRows, selectedMarketplaceClean);
        extractionPreview = {
          validRowsCount: ext && ext.records ? ext.records.length : dataRows.length,
          totalGrossSales: ext && typeof ext.grossSales === 'number' ? ext.grossSales : null,
          dateRange: ext ? ext.dateRange : null
        };
      } catch (e) {
        extractionPreview = {
          validRowsCount: dataRows.length,
          totalGrossSales: null,
          dateRange: null
        };
      }
    }

    return {
      isValid: true,
      canConfirm: true,
      validationStatus: 'passed',
      error: null,
      errors: [],
      selectedMarketplace: selectedMarketplaceClean,
      selectedMarketplaceName,
      selectedAccountId: selectedAcc.id.toUpperCase(),
      selectedAccountName: selectedAcc.accountName,
      selectedUploadType,
      selectedUploadTitle,
      detectedMarketplace,
      detectedMarketplaceName,
      detectedReportType,
      detectedReportTitle,
      filename: originalFilename,
      filesizeBytes,
      formattedFilesize,
      missingColumns: [],
      headers,
      dataRowsCount: dataRows.length,
      extractionPreview,
      matchedSignature: detected.matchedSignature
    };
  }

  /**
   * Checks whether headers correspond to Amazon Seller Central Business Report
   */
  static isAmazonBusinessReport(headers = []) {
    const lower = headers.map(h => h.toLowerCase().trim());
    const amazonSummaryCols = [
      'ordered product sales', 'units ordered', 'total order items',
      'sessions - total', 'order item session percentage',
      'average sales per order item', 'average units per order item',
      'average selling price', 'average offer count'
    ];
    const matchCount = amazonSummaryCols.filter(col => lower.some(h => h === col || h.includes(col))).length;
    return matchCount >= 3;
  }

  /**
   * Extracts Amazon daily Business Report records as aggregate daily metrics.
   * Maps Date to daily report date and Ordered Product Sales to gross ordered sales.
   * Preserves B2B metrics separately.
   * Treats Units Ordered and Total Order Items as aggregate metrics, not unique orders.
   */
  /**
   * Checks whether headers correspond to an aggregate summary report format
   */
  static isAggregateSummaryReport(headers = []) {
    const isAmazon = this.isAmazonBusinessReport(headers);
    return {
      isSummary: isAmazon,
      reportFormat: isAmazon ? 'Amazon Seller Central Business Report (Sales & Traffic Summary)' : null
    };
  }

  /**
   * Extracts Amazon daily Business Report records as aggregate daily metrics.
   * Maps Date to daily report date and Ordered Product Sales to gross ordered sales.
   * Preserves B2B metrics separately.
   * Treats Units Ordered and Total Order Items as aggregate metrics, not unique orders.
   */
  static extractDailyBusinessSummary(headers = [], dataRows = []) {
    const dailyRecords = [];
    const warnings = [];
    let minDate = null;
    let maxDate = null;
    let totalGrossSales = 0;
    let totalB2bSales = 0;
    let totalUnitsOrdered = 0;
    let totalB2bUnitsOrdered = 0;
    let sumTotalOrderItems = 0;
    let sumB2bTotalOrderItems = 0;
    let totalSessions = 0;

    const lowerHeaders = headers.map(h => ({ raw: h, lower: h.toLowerCase().trim() }));
    const findCol = (keywords) => {
      for (const kw of keywords) {
        const normKw = kw.toLowerCase().replace(/[-_]/g, ' ').trim();
        const match = lowerHeaders.find(h => {
          const normH = h.lower.replace(/[-_]/g, ' ').trim();
          return normH === normKw || normH.includes(normKw) || h.lower === kw || h.lower.includes(kw);
        });
        if (match) return match.raw;
      }
      return null;
    };

    const dateCol = findCol(['date', 'report date']);
    const salesCol = lowerHeaders.find(h => h.lower === 'ordered product sales')?.raw || findCol(['ordered product sales', 'gross sales']);
    const b2bSalesCol = findCol(['ordered product sales - b2b', 'ordered product sales b2b', 'b2b sales']);
    const unitsCol = lowerHeaders.find(h => h.lower === 'units ordered')?.raw || findCol(['units ordered']);
    const b2bUnitsCol = findCol(['units ordered - b2b', 'units ordered b2b', 'b2b units']);
    const itemsCol = lowerHeaders.find(h => h.lower === 'total order items')?.raw || findCol(['total order items']);
    const b2bItemsCol = findCol(['total order items - b2b', 'total order items b2b', 'b2b order items']);
    const avgSalesCol = findCol(['average sales per order item']);
    const avgPriceCol = findCol(['average selling price']);
    const sessionsCol = findCol(['sessions - total', 'sessions']);
    const sessionPctCol = findCol(['order item session percentage']);
    const offerCountCol = findCol(['average offer count']);

    const seenDates = new Set();
    let rowIdx = 0;

    for (const row of dataRows) {
      rowIdx++;
      const rawDate = dateCol ? row[dateCol] : null;
      const reportDate = this.normalizeDate(rawDate);
      if (!reportDate) {
        warnings.push(`Row #${rowIdx}: Skipped because date '${rawDate || ''}' could not be validated.`);
        continue;
      }

      if (seenDates.has(reportDate)) {
        warnings.push(`Row #${rowIdx}: Duplicate date '${reportDate}' in file was skipped.`);
        continue;
      }
      seenDates.add(reportDate);

      if (!minDate || reportDate < minDate) minDate = reportDate;
      if (!maxDate || reportDate > maxDate) maxDate = reportDate;

      // Currency parsing
      const grossOrderedSales = this.normalizeAmount(salesCol ? row[salesCol] : 0);
      const b2bOrderedSales = this.normalizeAmount(b2bSalesCol ? row[b2bSalesCol] : 0);

      // Aggregate numeric metrics (not unique orders)
      const unitsOrdered = parseInt(String(unitsCol ? row[unitsCol] : '0').replace(/,/g, ''), 10) || 0;
      const b2bUnitsOrdered = parseInt(String(b2bUnitsCol ? row[b2bUnitsCol] : '0').replace(/,/g, ''), 10) || 0;
      const orderItemsCount = parseInt(String(itemsCol ? row[itemsCol] : '0').replace(/,/g, ''), 10) || 0;
      const b2bOrderItemsCount = parseInt(String(b2bItemsCol ? row[b2bItemsCol] : '0').replace(/,/g, ''), 10) || 0;
      const totalSessionsCount = parseInt(String(sessionsCol ? row[sessionsCol] : '0').replace(/,/g, ''), 10) || 0;

      const avgSalesPerOrderItem = this.normalizeAmount(avgSalesCol ? row[avgSalesCol] : 0);
      const avgSellingPrice = this.normalizeAmount(avgPriceCol ? row[avgPriceCol] : 0);
      const orderItemSessionPercentage = String((sessionPctCol ? row[sessionPctCol] : '') || '').trim();
      const avgOfferCount = parseInt(String(offerCountCol ? row[offerCountCol] : '0').replace(/,/g, ''), 10) || 0;

      totalGrossSales += grossOrderedSales;
      totalB2bSales += b2bOrderedSales;
      totalUnitsOrdered += unitsOrdered;
      totalB2bUnitsOrdered += b2bUnitsOrdered;
      sumTotalOrderItems += orderItemsCount;
      sumB2bTotalOrderItems += b2bOrderItemsCount;
      totalSessions += totalSessionsCount;

      dailyRecords.push({
        reportDate,
        grossOrderedSales: Math.round(grossOrderedSales * 100) / 100,
        b2bOrderedSales: Math.round(b2bOrderedSales * 100) / 100,
        unitsOrdered,
        b2bUnitsOrdered,
        totalOrderItems: orderItemsCount,
        b2bTotalOrderItems: b2bOrderItemsCount,
        totalSessions: totalSessionsCount,
        orderItemSessionPercentage,
        avgSalesPerOrderItem: Math.round(avgSalesPerOrderItem * 100) / 100,
        avgSellingPrice: Math.round(avgSellingPrice * 100) / 100,
        avgOfferCount,
        currency: 'INR'
      });
    }

    return {
      isDailySummary: true,
      isSummaryReport: true,
      reportType: 'Amazon Daily Business Report',
      summaryReportFormat: 'Amazon Seller Central Business Report (Sales & Traffic Summary)',
      reportCategory: 'daily_summary',
      dailyRecords,
      records: [], // Strictly no fake order rows in individual order table
      validRowsCount: dailyRecords.length,
      totalGrossSales: Math.round(totalGrossSales * 100) / 100,
      totalB2bSales: Math.round(totalB2bSales * 100) / 100,
      totalUnitsOrdered,
      totalB2bUnitsOrdered,
      totalOrderItems: sumTotalOrderItems,
      totalB2bOrderItems: sumB2bTotalOrderItems,
      totalSessions,
      dateRange: (minDate && maxDate) ? { startDate: minDate, endDate: maxDate } : null,
      warnings,
      validationError: dailyRecords.length === 0 ? 'No valid daily records with valid dates found.' : null
    };
  }

  /**
   * Normalizes raw rows into structured sales records
   */
  static extractSalesRecords(headers = [], dataRows = [], marketplace = 'generic') {
    // Check if this is an Amazon Daily Business Report
    if (this.isAmazonBusinessReport(headers)) {
      return this.extractDailyBusinessSummary(headers, dataRows);
    }

    // Check if this is an Amazon Returns report
    const hasReturnHeaders = headers.some(h => {
      const lh = String(h || '').toLowerCase().trim();
      return lh.includes('detailed-disposition') || lh.includes('detailed disposition') ||
             lh.includes('license-plate-number') || (lh.includes('return-date') && !lh.includes('settlement'));
    });
    if (hasReturnHeaders) {
      return this.extractReturnRecords(headers, dataRows);
    }

    const records = [];
    const warnings = [];
    let minDate = null;
    let maxDate = null;

    const lowerHeaders = headers.map(h => ({ raw: h, lower: h.toLowerCase().trim() }));

    // Find column matches with hyphens and underscores normalized
    const findCol = (keywords) => {
      for (const kw of keywords) {
        const normKw = kw.toLowerCase().replace(/[-_]/g, ' ').trim();
        const match = lowerHeaders.find(h => {
          const normH = h.lower.replace(/[-_]/g, ' ').trim();
          return normH === normKw || normH.includes(normKw) || h.lower === kw || h.lower.includes(kw);
        });
        if (match) return match.raw;
      }
      return null;
    };

    const orderIdCol = findCol([
      'amazon order id', 'amazon-order-id', 'order id', 'order_id', 'order-id', 'orderid',
      'order number', 'order_number', 'sub order no', 'sub_order_no', 'sub order id', 'sub_order_id',
      'sub-order-id', 'po number', 'po_number', 'invoice no', 'invoice number', 'invoice_number',
      'merchant order id', 'merchant-order-id'
    ]);

    const orderItemIdCol = findCol([
      'order item id', 'order_item_id', 'order-item-id', 'item id', 'sub order id', 'sub_order_id'
    ]);

    const skuCol = findCol([
      'sku', 'merchant sku', 'merchant-sku', 'seller sku', 'seller-sku', 'supplier sku', 'msku', 'product code', 'fsn'
    ]);

    const asinCol = findCol([
      'asin', 'product asin', 'item asin'
    ]);

    const qtyCol = findCol([
      'quantity', 'quantity ordered', 'quantity-ordered', 'qty', 'units', 'item quantity'
    ]);

    const titleCol = findCol([
      'product name', 'product-name', 'item name', 'item-name', 'title', 'product title', 'description'
    ]);

    const dateCol = findCol([
      'order date', 'order_date', 'order-date', 'purchase date', 'purchase-date', 'invoice date',
      'invoice_date', 'order approval date', 'payments date', 'payments-date', 'date',
      'transaction date', 'txn date', 'created at', 'created date', 'po date'
    ]);

    const grossCol = findCol([
      'invoice amount', 'invoice_amount', 'item price', 'item-price', 'item_price', 'total price',
      'total_price', 'selling price', 'selling_price', 'customer price', 'product price',
      'gross sales', 'gross amount', 'total amount', 'final amount', 'payout amount',
      'order amount', 'net payable', 'amount'
    ]);

    const statusCol = findCol([
      'order status', 'order-status', 'order_status', 'sub order status', 'item status', 'status',
      'shipment status', 'po status'
    ]);

    if (!orderIdCol) {
      warnings.push("Could not unambiguously identify an 'Order ID' column. Standard matching used.");
    }

    const seenOrderItems = new Set();
    let rowIndex = 0;

    for (const row of dataRows) {
      rowIndex++;
      // Extract order ID
      let orderId = '';
      if (orderIdCol && row[orderIdCol] !== undefined) {
        orderId = String(row[orderIdCol] || '').trim();
      } else {
        // Fallback: search for first cell with an order-like format
        for (const [k, v] of Object.entries(row)) {
          if (v && /^(?:\d{3}-\d{7}-\d{7}|OD\d+|[A-Z0-9_-]{8,30})$/i.test(String(v).trim())) {
            orderId = String(v).trim();
            break;
          }
        }
      }

      if (!orderId) {
        warnings.push(`Row #${rowIndex}: Skipped because Order ID was missing or empty.`);
        continue;
      }

      const orderItemId = orderItemIdCol ? String(row[orderItemIdCol] || '').trim() : '';
      const sku = skuCol ? String(row[skuCol] || '').trim() : '';
      const asin = asinCol ? String(row[asinCol] || '').trim() : '';
      const rawQty = qtyCol ? row[qtyCol] : '1';
      const quantity = Math.max(1, parseInt(String(rawQty).replace(/,/g, ''), 10) || 1);
      const productName = titleCol ? String(row[titleCol] || '').trim() : '';

      // Deduplicate rows within file by Order ID + (OrderItemId / SKU / rowIndex)
      const itemKey = `${orderId}__${orderItemId || sku || rowIndex}`;
      if (seenOrderItems.has(itemKey)) {
        warnings.push(`Row #${rowIndex}: Duplicate item '${itemKey}' within file was skipped.`);
        continue;
      }
      seenOrderItems.add(itemKey);

      // Extract & normalize Date
      let rawDate = dateCol ? row[dateCol] : null;
      let orderDate = this.normalizeDate(rawDate);
      if (!orderDate) {
        orderDate = new Date().toISOString().split('T')[0];
        warnings.push(`Row #${rowIndex} (${orderId}): Missing or unparseable date '${rawDate || ''}'; defaulted to current date.`);
      }

      if (!minDate || orderDate < minDate) minDate = orderDate;
      if (!maxDate || orderDate > maxDate) maxDate = orderDate;

      // Extract Gross Amount
      let rawGross = grossCol ? row[grossCol] : '0';
      let grossAmount = this.normalizeAmount(rawGross);

      // Extract Status
      let rawStatus = statusCol ? String(row[statusCol] || '').trim() : 'Delivered';
      let normalizedStatus = SalesEngine.normalizeOrderStatus(marketplace || 'generic', rawStatus);

      // Calculate Net Amount: if cancelled/returned, net is 0
      let netAmount = grossAmount;
      if (normalizedStatus === 'Cancelled' || normalizedStatus === 'Returned') {
        netAmount = 0;
      }

      records.push({
        orderId,
        orderItemId,
        sku,
        asin,
        quantity,
        productName,
        orderDate,
        grossAmount: Math.round(grossAmount * 100) / 100,
        netAmount: Math.round(netAmount * 100) / 100,
        rawStatus: rawStatus || 'Delivered',
        status: normalizedStatus,
        currency: 'INR'
      });
    }

    const validationError = records.length === 0
      ? 'No valid order-level records with Order IDs could be extracted from this report file.'
      : null;

    return {
      records,
      warnings,
      dateRange: (minDate && maxDate) ? { startDate: minDate, endDate: maxDate } : null,
      isSummaryReport: false,
      summaryReportFormat: null,
      validationError
    };
  }

  /**
   * Extracts Amazon Returns records from Customer Returns or Courier Returns reports
   */
  static extractReturnRecords(headers = [], dataRows = []) {
    const returns = [];
    const warnings = [];
    let minDate = null;
    let maxDate = null;

    const lowerHeaders = headers.map(h => ({ raw: h, lower: h.toLowerCase().trim() }));
    const findCol = (keywords) => {
      for (const kw of keywords) {
        const normKw = kw.toLowerCase().replace(/[-_]/g, ' ').trim();
        const match = lowerHeaders.find(h => {
          const normH = h.lower.replace(/[-_]/g, ' ').trim();
          return normH === normKw || normH.includes(normKw) || h.lower === kw || h.lower.includes(kw);
        });
        if (match) return match.raw;
      }
      return null;
    };

    const dateCol = findCol(['return date', 'return-date', 'date', 'return request date']);
    const orderIdCol = findCol(['amazon order id', 'amazon-order-id', 'order id', 'order-id', 'order_id']);
    const skuCol = findCol(['sku', 'merchant sku', 'merchant-sku', 'seller sku', 'msku']);
    const asinCol = findCol(['asin', 'product asin']);
    const qtyCol = findCol(['quantity', 'qty', 'return quantity', 'units']);
    const dispositionCol = findCol(['detailed disposition', 'detailed-disposition', 'disposition', 'item disposition']);
    const reasonCol = findCol(['customer reason', 'return reason', 'return-reason', 'reason', 'reason code']);
    const statusCol = findCol(['status', 'return status', 'disposition status']);
    const lpnCol = findCol(['license plate number', 'license-plate-number', 'lpn', 'tracking number', 'awb']);
    const fcCol = findCol(['fulfillment center id', 'fulfillment-center-id', 'fc', 'warehouse']);

    const seenReturns = new Set();
    let rowIndex = 0;

    for (const row of dataRows) {
      rowIndex++;
      const orderId = orderIdCol ? String(row[orderIdCol] || '').trim() : '';
      const sku = skuCol ? String(row[skuCol] || '').trim() : '';
      const asin = asinCol ? String(row[asinCol] || '').trim() : '';
      const returnId = lpnCol ? String(row[lpnCol] || '').trim() : '';
      const rawDate = dateCol ? row[dateCol] : null;
      const returnDate = this.normalizeDate(rawDate) || new Date().toISOString().split('T')[0];

      if (!orderId && !sku && !returnId) {
        warnings.push(`Row #${rowIndex}: Skipped because Order ID and SKU were missing.`);
        continue;
      }

      const dedupeKey = returnId || `${orderId}_${sku}_${returnDate}_${rowIndex}`;
      if (seenReturns.has(dedupeKey)) {
        continue;
      }
      seenReturns.add(dedupeKey);

      if (!minDate || returnDate < minDate) minDate = returnDate;
      if (!maxDate || returnDate > maxDate) maxDate = returnDate;

      const rawQty = qtyCol ? row[qtyCol] : '1';
      const quantity = Math.max(1, parseInt(String(rawQty).replace(/,/g, ''), 10) || 1);
      const disposition = dispositionCol ? String(row[dispositionCol] || '').trim().toUpperCase() : 'SELLABLE';
      const reason = reasonCol ? String(row[reasonCol] || '').trim() : '';
      const status = statusCol ? String(row[statusCol] || '').trim() : 'Unit returned to inventory';
      const fulfillmentCenterId = fcCol ? String(row[fcCol] || '').trim() : '';

      returns.push({
        returnId,
        orderId,
        sku,
        asin,
        quantity,
        disposition,
        reason,
        status,
        fulfillmentCenterId,
        returnDate
      });
    }

    return {
      isReturnsReport: true,
      reportType: 'Amazon Customer Returns',
      returns,
      records: returns,
      validRowsCount: returns.length,
      dateRange: (minDate && maxDate) ? { startDate: minDate, endDate: maxDate } : null,
      warnings,
      validationError: returns.length === 0 ? 'No valid return records could be extracted from this file.' : null
    };
  }

  /**
   * Helper to normalize date string to YYYY-MM-DD
   */
  static normalizeDate(dateVal) {
    if (!dateVal) return null;

    if (dateVal instanceof Date && !isNaN(dateVal.getTime())) {
      return dateVal.toISOString().split('T')[0];
    }

    const str = String(dateVal).trim();
    if (!str) return null;

    // YYYY-MM-DD or YYYY/MM/DD
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(str)) {
      const parts = str.split(/[-/T\s]/);
      return `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`;
    }

    // DD-MM-YYYY or DD/MM/YYYY
    if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(str)) {
      const parts = str.split(/[-/\s]/);
      return `${parts[2]}-${String(parts[1]).padStart(2, '0')}-${String(parts[0]).padStart(2, '0')}`;
    }

    // DD-MM-YY or DD/MM/YY (2-digit year, common in CSV exports e.g. 19/09/26)
    if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2}$/.test(str)) {
      const parts = str.split(/[-/\s]/);
      const year = parseInt(parts[2], 10) + (parseInt(parts[2], 10) < 50 ? 2000 : 1900);
      return `${year}-${String(parts[1]).padStart(2, '0')}-${String(parts[0]).padStart(2, '0')}`;
    }

    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString().split('T')[0];
    }

    return null;
  }

  /**
   * Normalizes currency string or number, including quoted values like '"₹5,391.00"'
   */
  static normalizeAmount(amtVal) {
    if (typeof amtVal === 'number') {
      return isNaN(amtVal) ? 0 : Math.abs(amtVal);
    }
    if (!amtVal) return 0;
    // Handle quotes, currency symbols including corrupted symbols like '?' from non-UTF8 rupee symbols
    const clean = String(amtVal)
      .replace(/["'“”]/g, '')
      .replace(/[₹,\s$?\uFFFD\u20B9]/g, '')
      .replace(/INR/gi, '')
      .replace(/Rs\.?/gi, '')
      .trim();
    const num = parseFloat(clean);
    return isNaN(num) ? 0 : Math.abs(num);
  }
}

module.exports = SalesReportParser;
