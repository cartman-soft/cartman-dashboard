/**
 * Stock Management API Routes
 */

const express = require('express');
const router = express.Router();
const { requireAuth, requireRole, logAudit } = require('../auth/middleware');
const StockEngine = require('../stock/stockEngine');

// 1. Stock Overview Analytics & KPI Summary
router.get('/overview', requireAuth, (req, res) => {
  try {
    const overview = StockEngine.getOverview();
    res.json({ success: true, ...overview });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. List Products (Search, Filters, Pagination, Sorting)
router.get('/products', requireAuth, (req, res) => {
  try {
    const result = StockEngine.getProducts(req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Get Single Product Details & Movement History
router.get('/products/:id', requireAuth, (req, res) => {
  try {
    const result = StockEngine.getProductById(req.params.id);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(404).json({ success: false, error: err.message });
  }
});

// 4. Create New Product
router.post('/products', requireAuth, requireRole(['Admin', 'Accounts']), (req, res) => {
  try {
    const product = StockEngine.createProduct(req.body);
    logAudit(req.user ? req.user.id : 'system', 'PRODUCT_CREATED', 'PRODUCTS', product.id, {
      sku: product.sku,
      name: product.name,
      openingStock: product.openingStock
    });
    res.json({ success: true, message: `Product '${product.sku}' created successfully.`, product });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 5. Update Product
router.put('/products/:id', requireAuth, requireRole(['Admin', 'Accounts']), (req, res) => {
  try {
    const updated = StockEngine.updateProduct(req.params.id, req.body);
    logAudit(req.user ? req.user.id : 'system', 'PRODUCT_UPDATED', 'PRODUCTS', updated.id, {
      sku: updated.sku,
      updates: req.body
    });
    res.json({ success: true, message: `Product '${updated.sku}' updated successfully.`, product: updated });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 6. Record Manual Stock Movement (Stock In, Stock Out, Damaged, Lost, Adjustment)
router.post('/movement', requireAuth, requireRole(['Admin', 'Accounts']), (req, res) => {
  try {
    const result = StockEngine.recordManualMovement(req.body);
    logAudit(req.user ? req.user.id : 'system', 'STOCK_MOVEMENT_RECORDED', 'STOCK_MOVEMENTS', result.movement.id, {
      sku: result.movement.sku,
      type: result.movement.type,
      quantity: result.movement.quantity,
      newStock: result.movement.newStock
    });
    res.json({
      success: true,
      message: `Stock movement '${result.movement.type}' recorded for SKU '${result.movement.sku}'.`,
      ...result
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 7. Movement History Ledger
router.get('/movements', requireAuth, (req, res) => {
  try {
    const result = StockEngine.getMovements(req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. Low Stock Alerts & Reorder Recommendations
router.get('/low-stock', requireAuth, (req, res) => {
  try {
    const result = StockEngine.getLowStockAlerts(req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. Stock Exceptions List
router.get('/exceptions', requireAuth, (req, res) => {
  try {
    const result = StockEngine.getExceptions(req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10. Resolve Stock Exception
router.post('/exceptions/:id/resolve', requireAuth, requireRole(['Admin', 'Accounts']), (req, res) => {
  try {
    const updated = StockEngine.resolveException(req.params.id, req.body);
    logAudit(req.user ? req.user.id : 'system', 'STOCK_EXCEPTION_RESOLVED', 'STOCK_EXCEPTIONS', updated.id, {
      action: req.body.action
    });
    res.json({ success: true, message: 'Exception resolved and stock updated successfully.', exception: updated });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 11. Export Stock Data (Excel or CSV)
router.get('/export', requireAuth, (req, res) => {
  try {
    const exportType = req.query.type === 'movements' ? 'movements' : 'products';
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const data = StockEngine.exportData(exportType, format);

    const timestamp = new Date().toISOString().split('T')[0];
    const filename = `Cartman_Stock_${exportType}_${timestamp}.${format}`;

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(data);
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(data);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12. Account-wise Stock Report (Summary Dashboard)
router.get('/account-reports', requireAuth, (req, res) => {
  try {
    const result = StockEngine.getAccountWiseReport(req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 13. Export Account-wise Stock Report (Excel or CSV)
router.get('/account-reports/export', requireAuth, (req, res) => {
  try {
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const data = StockEngine.exportAccountStockReport(format, req.query);

    const timestamp = new Date().toISOString().split('T')[0];
    const filename = `Cartman_Account_Stock_Report_${timestamp}.${format}`;

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(data);
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(data);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14. Account-wise Stock Report Details (Product Breakdown & Movements for single account)
router.get('/account-reports/:accountId', requireAuth, (req, res) => {
  try {
    const result = StockEngine.getAccountReportDetails(req.params.accountId, req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
