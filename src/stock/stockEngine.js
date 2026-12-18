/**
 * Cartman Stock & Inventory Management Engine
 * Provides complete operational stock tracking:
 * 1. Product master catalog with cost and landed value tracking.
 * 2. Real-time Available Stock = Current Stock - Reserved Stock.
 * 3. Traceable immutable stock movements ledger.
 * 4. Idempotent Amazon Orders stock deduction and cancellation restoration.
 * 5. Idempotent Amazon Returns stock inwarding (sellable restock vs damaged tracking).
 * 6. Low stock and out-of-stock alert generation with suggested reorders.
 * 7. Exception handling for unmatched SKUs and unclear return dispositions.
 * 8. Excel & CSV export generation.
 */

const XLSX = require('xlsx');
const { db, TABLES } = require('../db');

class StockEngine {
  /**
   * Helper to format currency
   */
  static formatInr(val) {
    const num = Number(val) || 0;
    return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  /**
   * Retrieves high-level Stock Overview analytics & KPI card metrics
   */
  static getOverview() {
    const products = db.find(TABLES.PRODUCTS, p => p.status !== 'archived');
    const movements = db.find(TABLES.STOCK_MOVEMENTS);
    const exceptions = db.find(TABLES.STOCK_EXCEPTIONS, e => e.status === 'pending');

    let totalProducts = products.length;
    let totalStockQuantity = 0;
    let totalReservedStock = 0;
    let totalDamagedStock = 0;
    let totalInventoryValue = 0;
    let totalLandedValue = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;

    const enrichedProducts = products.map(p => {
      const current = Number(p.currentStock) || 0;
      const reserved = Number(p.reservedStock) || 0;
      const damaged = Number(p.damagedStock) || 0;
      const minLevel = Number(p.minStockLevel) || 10;
      const unitCost = Number(p.costPerUnit) || 0;
      const packagingCost = Number(p.packagingCost) || 0;
      const otherCost = Number(p.otherCost) || 0;
      const landedCost = unitCost + packagingCost + otherCost;

      const available = current - reserved;
      const stockValue = current * unitCost;
      const landedValue = current * landedCost;

      totalStockQuantity += current;
      totalReservedStock += reserved;
      totalDamagedStock += damaged;
      totalInventoryValue += stockValue;
      totalLandedValue += landedValue;

      let stockStatus = 'in_stock';
      if (available <= 0) {
        stockStatus = 'out_of_stock';
        outOfStockCount++;
      } else if (available <= minLevel) {
        stockStatus = 'low_stock';
        lowStockCount++;
      }

      return {
        ...p,
        currentStock: current,
        reservedStock: reserved,
        availableStock: available,
        damagedStock: damaged,
        minStockLevel: minLevel,
        costPerUnit: unitCost,
        landedCost,
        totalStockValue: Math.round(stockValue * 100) / 100,
        totalLandedValue: Math.round(landedValue * 100) / 100,
        stockStatus
      };
    });

    const totalAvailableStock = totalStockQuantity - totalReservedStock;

    // Movement Analytics
    let totalUnitsIn = 0;
    let totalUnitsOut = 0;
    const movementTypeCounts = {};

    for (const m of movements) {
      totalUnitsIn += (Number(m.quantityIn) || 0);
      totalUnitsOut += (Number(m.quantityOut) || 0);
      const t = m.type || 'OTHER';
      movementTypeCounts[t] = (movementTypeCounts[t] || 0) + (Number(m.quantity) || 0);
    }

    // Top Products by Stock
    const topStockProducts = [...enrichedProducts]
      .sort((a, b) => b.currentStock - a.currentStock)
      .slice(0, 5)
      .map(p => ({
        id: p.id,
        name: p.name,
        sku: p.sku,
        currentStock: p.currentStock,
        availableStock: p.availableStock,
        totalStockValue: p.totalStockValue
      }));

    // Critical Attention List (Out of stock and low stock)
    const criticalProducts = enrichedProducts
      .filter(p => p.stockStatus === 'out_of_stock' || p.stockStatus === 'low_stock')
      .sort((a, b) => a.availableStock - b.availableStock)
      .slice(0, 5)
      .map(p => ({
        id: p.id,
        name: p.name,
        sku: p.sku,
        availableStock: p.availableStock,
        minStockLevel: p.minStockLevel,
        shortfall: Math.max(0, p.minStockLevel - p.availableStock),
        suggestedReorder: Math.max(p.minStockLevel, (p.minStockLevel * 2) - p.availableStock),
        stockStatus: p.stockStatus
      }));

    return {
      summary: {
        totalProducts,
        totalStockQuantity,
        availableStock: totalAvailableStock,
        reservedStock: totalReservedStock,
        damagedStock: totalDamagedStock,
        lowStockProducts: lowStockCount,
        outOfStockProducts: outOfStockCount,
        totalInventoryValue: Math.round(totalInventoryValue * 100) / 100,
        totalLandedValue: Math.round(totalLandedValue * 100) / 100,
        pendingExceptionsCount: exceptions.length
      },
      analytics: {
        stockInTotal: totalUnitsIn,
        stockOutTotal: totalUnitsOut,
        netMovement: totalUnitsIn - totalUnitsOut,
        movementTypeCounts,
        topStockProducts,
        criticalProducts
      }
    };
  }

  /**
   * Retrieves filtered and paginated product inventory list
   */
  static getProducts(filter = {}) {
    const {
      search = '',
      status = 'all', // all, in_stock, low_stock, out_of_stock, damaged
      category = 'all',
      sortBy = 'name',
      sortOrder = 'asc',
      page = 1,
      limit = 10
    } = filter;

    let products = db.find(TABLES.PRODUCTS, p => p.status !== 'archived');

    // Enrich with computed available stock & status
    let enriched = products.map(p => {
      const current = Number(p.currentStock) || 0;
      const reserved = Number(p.reservedStock) || 0;
      const damaged = Number(p.damagedStock) || 0;
      const minLevel = Number(p.minStockLevel) || 10;
      const cost = Number(p.costPerUnit) || 0;
      const available = current - reserved;
      const totalStockValue = current * cost;

      let stockStatus = 'in_stock';
      if (available <= 0) {
        stockStatus = 'out_of_stock';
      } else if (available <= minLevel) {
        stockStatus = 'low_stock';
      }

      return {
        ...p,
        currentStock: current,
        reservedStock: reserved,
        availableStock: available,
        damagedStock: damaged,
        minStockLevel: minLevel,
        costPerUnit: cost,
        totalStockValue: Math.round(totalStockValue * 100) / 100,
        stockStatus
      };
    });

    // Summary counts across all active products before filter
    const summary = {
      totalProducts: enriched.length,
      totalQuantity: enriched.reduce((s, p) => s + p.currentStock, 0),
      totalValue: Math.round(enriched.reduce((s, p) => s + p.totalStockValue, 0) * 100) / 100,
      inStockCount: enriched.filter(p => p.stockStatus === 'in_stock').length,
      lowStockCount: enriched.filter(p => p.stockStatus === 'low_stock').length,
      outOfStockCount: enriched.filter(p => p.stockStatus === 'out_of_stock').length,
      damagedCount: enriched.filter(p => p.damagedStock > 0).length
    };

    // Filter by Search Query
    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      enriched = enriched.filter(p =>
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.asin && p.asin.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q))
      );
    }

    // Filter by Stock Status
    if (status && status !== 'all') {
      if (status === 'damaged') {
        enriched = enriched.filter(p => p.damagedStock > 0);
      } else {
        enriched = enriched.filter(p => p.stockStatus === status);
      }
    }

    // Filter by Category
    if (category && category !== 'all') {
      enriched = enriched.filter(p => (p.category || '').toLowerCase() === category.toLowerCase());
    }

    // Sort
    enriched.sort((a, b) => {
      let valA = a[sortBy];
      let valB = b[sortBy];

      if (typeof valA === 'string') valA = valA.toLowerCase();
      if (typeof valB === 'string') valB = valB.toLowerCase();

      if (valA < valB) return sortOrder === 'desc' ? 1 : -1;
      if (valA > valB) return sortOrder === 'desc' ? -1 : 1;
      return 0;
    });

    // Pagination
    const total = enriched.length;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 10);
    const totalPages = Math.ceil(total / limitNum) || 1;
    const offset = (pageNum - 1) * limitNum;
    const paginated = enriched.slice(offset, offset + limitNum);

    return {
      products: paginated,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      summary
    };
  }

  /**
   * Retrieves single product details and its recent movement history
   */
  static getProductById(id) {
    const product = db.findById(TABLES.PRODUCTS, id);
    if (!product) {
      throw new Error(`Product with ID '${id}' not found.`);
    }

    const current = Number(product.currentStock) || 0;
    const reserved = Number(product.reservedStock) || 0;
    const damaged = Number(product.damagedStock) || 0;
    const minLevel = Number(product.minStockLevel) || 10;
    const unitCost = Number(product.costPerUnit) || 0;
    const available = current - reserved;
    const totalStockValue = current * unitCost;

    let stockStatus = 'in_stock';
    if (available <= 0) {
      stockStatus = 'out_of_stock';
    } else if (available <= minLevel) {
      stockStatus = 'low_stock';
    }

    // Fetch movements for this product
    const movements = db.find(TABLES.STOCK_MOVEMENTS, m => m.productId === id || m.sku.toLowerCase() === product.sku.toLowerCase())
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 30);

    return {
      product: {
        ...product,
        currentStock: current,
        reservedStock: reserved,
        availableStock: available,
        damagedStock: damaged,
        minStockLevel: minLevel,
        costPerUnit: unitCost,
        totalStockValue: Math.round(totalStockValue * 100) / 100,
        stockStatus
      },
      movements
    };
  }

  /**
   * Adds a new product to Stock Master and records opening stock
   */
  static createProduct(data) {
    const name = String(data.name || '').trim();
    const sku = String(data.sku || '').trim().toUpperCase();

    if (!name) throw new Error('Product Name is required.');
    if (!sku) throw new Error('SKU is required.');

    // Check duplicate SKU
    const existing = db.findOne(TABLES.PRODUCTS, p => p.sku.toLowerCase() === sku.toLowerCase());
    if (existing) {
      throw new Error(`Product with SKU '${sku}' already exists.`);
    }

    const openingStock = Math.max(0, parseInt(data.openingStock, 10) || 0);
    const minStockLevel = Math.max(0, parseInt(data.minStockLevel, 10) || 10);
    const costPerUnit = Math.max(0, parseFloat(data.costPerUnit) || 0);
    const packagingCost = Math.max(0, parseFloat(data.packagingCost) || 0);
    const otherCost = Math.max(0, parseFloat(data.otherCost) || 0);

    const product = db.insert(TABLES.PRODUCTS, {
      name,
      sku,
      asin: String(data.asin || '').trim().toUpperCase(),
      imageUrl: String(data.imageUrl || '').trim(),
      openingStock,
      currentStock: openingStock,
      reservedStock: 0,
      damagedStock: 0,
      minStockLevel,
      costPerUnit,
      packagingCost,
      otherCost,
      category: String(data.category || 'General').trim(),
      status: 'active',
      isDemo: false
    });

    // Record Opening Stock movement if openingStock > 0
    if (openingStock > 0) {
      db.insert(TABLES.STOCK_MOVEMENTS, {
        productId: product.id,
        sku: product.sku,
        productName: product.name,
        type: 'STOCK_IN',
        quantity: openingStock,
        quantityIn: openingStock,
        quantityOut: 0,
        previousStock: 0,
        newStock: openingStock,
        source: 'manual',
        referenceId: data.referenceId || 'OPENING-STOCK',
        supplier: data.supplier || 'Initial Setup',
        unitCost: costPerUnit,
        reason: 'Initial Opening Stock Registration',
        notes: data.notes || `Created product with opening stock of ${openingStock} units.`,
        movementKey: `INIT_${product.sku}_${Date.now()}`
      });
    }

    return product;
  }

  /**
   * Updates product metadata
   */
  static updateProduct(id, data) {
    const product = db.findById(TABLES.PRODUCTS, id);
    if (!product) throw new Error(`Product with ID '${id}' not found.`);

    const updates = {
      updatedAt: new Date().toISOString()
    };

    if (data.name !== undefined) updates.name = String(data.name).trim();
    if (data.asin !== undefined) updates.asin = String(data.asin).trim().toUpperCase();
    if (data.category !== undefined) updates.category = String(data.category).trim();
    if (data.imageUrl !== undefined) updates.imageUrl = String(data.imageUrl).trim();
    if (data.minStockLevel !== undefined) updates.minStockLevel = Math.max(0, parseInt(data.minStockLevel, 10) || 0);
    if (data.costPerUnit !== undefined) updates.costPerUnit = Math.max(0, parseFloat(data.costPerUnit) || 0);
    if (data.packagingCost !== undefined) updates.packagingCost = Math.max(0, parseFloat(data.packagingCost) || 0);
    if (data.otherCost !== undefined) updates.otherCost = Math.max(0, parseFloat(data.otherCost) || 0);

    return db.update(TABLES.PRODUCTS, id, updates);
  }

  /**
   * Records a manual stock movement (Stock In, Stock Out, Damaged, Lost, Adjustment)
   */
  static recordManualMovement(data) {
    const {
      productId,
      sku: rawSku,
      type, // 'STOCK_IN' | 'STOCK_OUT' | 'DAMAGED' | 'LOST' | 'MANUAL_ADJUSTMENT' | 'RETURNED'
      quantity: rawQty,
      supplier = '',
      unitCost: rawCost,
      reason = '',
      referenceId = '',
      notes = '',
      date: movementDate,
      isAuthorizedAdjustment = false
    } = data;

    // Locate product by ID or SKU
    let product = null;
    if (productId) {
      product = db.findById(TABLES.PRODUCTS, productId);
    }
    if (!product && rawSku) {
      product = db.findOne(TABLES.PRODUCTS, p => p.sku.toLowerCase() === rawSku.toLowerCase().trim());
    }

    if (!product) {
      throw new Error(`Product not found for ID '${productId}' or SKU '${rawSku}'.`);
    }

    const quantity = parseInt(rawQty, 10);
    if (isNaN(quantity) || quantity <= 0) {
      throw new Error('Quantity must be a positive integer greater than zero.');
    }

    let targetAccountId = String(data.targetAccountId || data.accountId || '').trim();
    let targetMarketplace = String(data.targetMarketplace || data.marketplace || '').trim();
    let targetAccountName = String(data.targetAccountName || data.accountName || '').trim();

    // If targetAccountId is provided, validate against database and snapshot details
    if (targetAccountId) {
      const targetAcc = db.findById(TABLES.MARKETPLACE_ACCOUNTS, targetAccountId) ||
        db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a => a.id === targetAccountId || (a.sellerId && a.sellerId === targetAccountId));

      if (!targetAcc) {
        throw new Error(`Marketplace account with ID '${targetAccountId}' not found in registered accounts.`);
      }

      if (targetAcc.isActive === false || targetAcc.connectionStatus === 'disabled') {
        throw new Error(`Cannot send stock to '${targetAcc.accountName}' (${targetAcc.marketplace}) because the account is deactivated or disabled.`);
      }

      targetMarketplace = targetAcc.marketplace || targetMarketplace;
      targetAccountId = targetAcc.id || targetAccountId;
      targetAccountName = targetAcc.accountName || targetAccountName;
    }

    const prevStock = Number(product.currentStock) || 0;
    const reserved = Number(product.reservedStock) || 0;
    const prevDamaged = Number(product.damagedStock) || 0;
    const available = prevStock - reserved;

    let newStock = prevStock;
    let newDamaged = prevDamaged;
    let quantityIn = 0;
    let quantityOut = 0;
    let effectiveType = type ? type.toUpperCase() : 'STOCK_IN';

    if (effectiveType === 'STOCK_IN' || effectiveType === 'RETURNED') {
      quantityIn = quantity;
      newStock = prevStock + quantity;
      db.update(TABLES.PRODUCTS, product.id, {
        currentStock: newStock,
        updatedAt: new Date().toISOString()
      });
    } else if (effectiveType === 'STOCK_OUT' || effectiveType === 'LOST') {
      // Prevent negative available stock unless explicitly authorized
      if (quantity > available && !isAuthorizedAdjustment) {
        throw new Error(
          `Cannot deduct ${quantity} units. Only ${available} available units in stock (${prevStock} total, ${reserved} reserved). Negative available stock is strictly prevented unless an authorized override is enabled.`
        );
      }
      quantityOut = quantity;
      newStock = prevStock - quantity;
      db.update(TABLES.PRODUCTS, product.id, {
        currentStock: newStock,
        updatedAt: new Date().toISOString()
      });
    } else if (effectiveType === 'DAMAGED') {
      // Transfer from current stock into damaged stock
      if (quantity > available && !isAuthorizedAdjustment) {
        throw new Error(
          `Cannot mark ${quantity} units as damaged. Only ${available} available units in stock. Check authorized override if necessary.`
        );
      }
      quantityOut = quantity;
      newStock = prevStock - quantity;
      newDamaged = prevDamaged + quantity;
      db.update(TABLES.PRODUCTS, product.id, {
        currentStock: newStock,
        damagedStock: newDamaged,
        updatedAt: new Date().toISOString()
      });
    } else if (effectiveType === 'MANUAL_ADJUSTMENT') {
      // Recount: rawQty represents the new current stock count
      const targetCount = parseInt(data.newCount !== undefined ? data.newCount : rawQty, 10);
      if (isNaN(targetCount) || targetCount < 0) {
        throw new Error('Target stock count must be a non-negative number.');
      }
      const diff = targetCount - prevStock;
      if (diff >= 0) {
        quantityIn = diff;
        quantityOut = 0;
      } else {
        quantityIn = 0;
        quantityOut = Math.abs(diff);
      }
      newStock = targetCount;
      db.update(TABLES.PRODUCTS, product.id, {
        currentStock: newStock,
        updatedAt: new Date().toISOString()
      });
    } else {
      throw new Error(`Unsupported stock movement type: '${type}'.`);
    }

    const unitCost = rawCost !== undefined && !isNaN(parseFloat(rawCost))
      ? parseFloat(rawCost)
      : (product.costPerUnit || 0);

    const movementKey = `MAN_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const movement = db.insert(TABLES.STOCK_MOVEMENTS, {
      productId: product.id,
      sku: product.sku,
      productName: product.name,
      type: effectiveType,
      quantity,
      quantityIn,
      quantityOut,
      previousStock: prevStock,
      newStock,
      previousDamaged: prevDamaged,
      newDamaged,
      source: 'manual',
      referenceId: referenceId || `MAN-REF-${Date.now()}`,
      supplier: supplier || '',
      unitCost,
      reason: reason || 'Manual Stock Operation',
      notes: notes || '',
      targetMarketplace,
      targetAccountId,
      targetAccountName,
      marketplace: targetMarketplace,
      accountId: targetAccountId,
      accountName: targetAccountName,
      movementKey,
      isAuthorizedAdjustment: Boolean(isAuthorizedAdjustment),
      createdAt: movementDate ? new Date(movementDate).toISOString() : new Date().toISOString()
    });

    return {
      success: true,
      movement,
      product: {
        ...product,
        currentStock: newStock,
        availableStock: newStock - reserved,
        damagedStock: newDamaged
      }
    };
  }

  /**
   * Idempotently processes order items from Amazon Orders reports
   */
  static processOrderItems(orderItems = []) {
    if (!orderItems || orderItems.length === 0) {
      return { processed: 0, skipped: 0, exceptions: 0, restored: 0 };
    }

    let processed = 0;
    let skipped = 0;
    let exceptions = 0;
    let restored = 0;

    for (const item of orderItems) {
      const orderId = String(item.orderId || '').trim();
      const orderItemId = String(item.orderItemId || '').trim();
      const rawSku = String(item.sku || '').trim();
      const rawAsin = String(item.asin || '').trim();
      const quantity = Math.max(1, parseInt(item.quantity, 10) || 1);
      const status = String(item.status || item.rawStatus || 'New').trim();
      const isCancelled = status.toLowerCase().includes('cancel');

      if (!orderId) continue;

      const itemIdentifier = orderItemId || rawSku || 'ITEM-1';
      const orderMovementKey = `AMZ_ORD_${orderId}_${itemIdentifier}`;
      const cancelMovementKey = `AMZ_CAN_${orderId}_${itemIdentifier}`;

      // Check if order stock was already deducted
      const existingDeduction = db.findOne(TABLES.STOCK_MOVEMENTS, m => m.movementKey === orderMovementKey);

      if (existingDeduction) {
        // If order was cancelled and has NOT been restored yet, restore stock
        if (isCancelled) {
          const existingRestore = db.findOne(TABLES.STOCK_MOVEMENTS, m => m.movementKey === cancelMovementKey);
          if (!existingRestore) {
            const product = db.findById(TABLES.PRODUCTS, existingDeduction.productId);
            if (product) {
              const prev = Number(product.currentStock) || 0;
              const newStock = prev + existingDeduction.quantity;
              db.update(TABLES.PRODUCTS, product.id, {
                currentStock: newStock,
                updatedAt: new Date().toISOString()
              });

              db.insert(TABLES.STOCK_MOVEMENTS, {
                productId: product.id,
                sku: product.sku,
                productName: product.name,
                type: 'CANCEL_RESTORE',
                quantity: existingDeduction.quantity,
                quantityIn: existingDeduction.quantity,
                quantityOut: 0,
                previousStock: prev,
                newStock,
                source: 'Amazon Order',
                referenceId: orderId,
                unitCost: product.costPerUnit || 0,
                reason: 'Order cancelled before shipment, stock restored',
                notes: `Restored ${existingDeduction.quantity} units for cancelled Amazon Order ${orderId}`,
                movementKey: cancelMovementKey
              });
              restored++;
            }
          } else {
            skipped++;
          }
        } else {
          // Already deducted, duplicate import -> idempotent skip!
          skipped++;
        }
        continue;
      }

      // If new order is already cancelled upon initial import, do not deduct
      if (isCancelled) {
        skipped++;
        continue;
      }

      // If SKU is missing or empty
      if (!rawSku) {
        const exceptionKey = `EX_ORD_${orderId}_${itemIdentifier}`;
        const existingEx = db.findOne(TABLES.STOCK_EXCEPTIONS, e => e.exceptionKey === exceptionKey);
        if (!existingEx) {
          db.insert(TABLES.STOCK_EXCEPTIONS, {
            source: 'amazon_order',
            referenceId: orderId,
            rawSku: 'UNKNOWN_SKU',
            rawAsin,
            rawTitle: item.productName || 'Unspecified Order Item',
            quantity,
            reason: 'missing_sku',
            status: 'pending',
            notes: `Amazon Order ${orderId} missing product SKU.`,
            exceptionKey
          });
          exceptions++;
        }
        continue;
      }

      // Match product by SKU
      const product = db.findOne(TABLES.PRODUCTS, p => p.sku.toLowerCase() === rawSku.toLowerCase());

      if (!product) {
        // Unmatched SKU -> Log to exceptions for manual review
        const exceptionKey = `EX_ORD_${orderId}_${itemIdentifier}`;
        const existingEx = db.findOne(TABLES.STOCK_EXCEPTIONS, e => e.exceptionKey === exceptionKey);
        if (!existingEx) {
          db.insert(TABLES.STOCK_EXCEPTIONS, {
            source: 'amazon_order',
            referenceId: orderId,
            rawSku,
            rawAsin,
            rawTitle: item.productName || rawSku,
            quantity,
            reason: 'unmatched_sku',
            status: 'pending',
            notes: `Amazon Order ${orderId} contains SKU '${rawSku}' not found in stock master.`,
            exceptionKey
          });
          exceptions++;
        }
        continue;
      }

      // Matched product -> Deduct stock and record permanent movement
      const prev = Number(product.currentStock) || 0;
      const newStock = prev - quantity;
      db.update(TABLES.PRODUCTS, product.id, {
        currentStock: newStock,
        updatedAt: new Date().toISOString()
      });

      db.insert(TABLES.STOCK_MOVEMENTS, {
        productId: product.id,
        sku: product.sku,
        productName: product.name,
        type: 'AMAZON_ORDER',
        quantity,
        quantityIn: 0,
        quantityOut: quantity,
        previousStock: prev,
        newStock,
        source: 'Amazon Order',
        referenceId: orderId,
        unitCost: product.costPerUnit || 0,
        reason: 'Amazon Order Inward Dispatch',
        notes: `Amazon Order ${orderId}${orderItemId ? ` (Item: ${orderItemId})` : ''} - Status: ${status}`,
        movementKey: orderMovementKey
      });
      processed++;
    }

    return { processed, skipped, exceptions, restored };
  }

  /**
   * Idempotently processes physical returns from Amazon Returns reports
   */
  static processReturnItems(returnItems = []) {
    if (!returnItems || returnItems.length === 0) {
      return { processedRestock: 0, processedDamaged: 0, skipped: 0, exceptions: 0 };
    }

    let processedRestock = 0;
    let processedDamaged = 0;
    let skipped = 0;
    let exceptions = 0;

    for (const ret of returnItems) {
      const orderId = String(ret.orderId || '').trim();
      const rawSku = String(ret.sku || '').trim();
      const rawAsin = String(ret.asin || '').trim();
      const returnId = String(ret.returnId || ret.lpn || '').trim();
      const returnDate = String(ret.returnDate || '').trim();
      const quantity = Math.max(1, parseInt(ret.quantity, 10) || 1);
      const disposition = String(ret.disposition || '').trim().toUpperCase();
      const status = String(ret.status || '').trim().toLowerCase();
      const reason = String(ret.reason || '').trim();

      const uniqueReturnRef = returnId || `${orderId}_${rawSku}_${returnDate}`;
      const movementKey = `AMZ_RET_${uniqueReturnRef}`;

      const retAccountId = String(ret.targetAccountId || ret.accountId || '').trim();
      let retAccountName = String(ret.targetAccountName || ret.accountName || '').trim();
      let retMarketplace = String(ret.targetMarketplace || ret.marketplace || 'amazon').trim();

      if (retAccountId && !retAccountName) {
        const acc = db.findById(TABLES.MARKETPLACE_ACCOUNTS, retAccountId) ||
                    db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a => a.id === retAccountId || (a.sellerId && a.sellerId === retAccountId));
        if (acc) {
          retAccountName = acc.accountName;
          retMarketplace = acc.marketplace || retMarketplace;
        }
      }

      // Duplicate return prevention
      const existingMovement = db.findOne(TABLES.STOCK_MOVEMENTS, m => m.movementKey === movementKey);
      if (existingMovement) {
        skipped++;
        continue;
      }

      // Check if this is merely a return request (not physical receipt)
      if (status === 'return_requested' || status === 'approval_pending' || status === 'initiated') {
        skipped++;
        continue;
      }

      // If SKU is missing
      if (!rawSku) {
        const exceptionKey = `EX_RET_${uniqueReturnRef}`;
        const existingEx = db.findOne(TABLES.STOCK_EXCEPTIONS, e => e.exceptionKey === exceptionKey);
        if (!existingEx) {
          db.insert(TABLES.STOCK_EXCEPTIONS, {
            source: 'amazon_return',
            referenceId: orderId || uniqueReturnRef,
            rawSku: 'UNKNOWN_SKU',
            rawAsin,
            rawTitle: 'Unspecified Returned Item',
            quantity,
            disposition,
            reason: 'missing_sku',
            status: 'pending',
            notes: `Amazon Return missing product SKU.`,
            exceptionKey
          });
          exceptions++;
        }
        continue;
      }

      // Match product by SKU
      const product = db.findOne(TABLES.PRODUCTS, p => p.sku.toLowerCase() === rawSku.toLowerCase());

      if (!product) {
        // Unmatched SKU -> exception
        const exceptionKey = `EX_RET_${uniqueReturnRef}`;
        const existingEx = db.findOne(TABLES.STOCK_EXCEPTIONS, e => e.exceptionKey === exceptionKey);
        if (!existingEx) {
          db.insert(TABLES.STOCK_EXCEPTIONS, {
            source: 'amazon_return',
            referenceId: orderId || uniqueReturnRef,
            rawSku,
            rawAsin,
            rawTitle: rawSku,
            quantity,
            disposition,
            reason: 'unmatched_sku',
            status: 'pending',
            notes: `Amazon Return for order ${orderId}: SKU '${rawSku}' not found in stock master.`,
            exceptionKey
          });
          exceptions++;
        }
        continue;
      }

      // Determine condition / disposition
      const isSellable = disposition === 'SELLABLE' ||
        disposition === 'SELLABLE_GOOD' ||
        status.includes('returned to inventory') ||
        status.includes('repackaged');

      const isDamaged = disposition === 'CUSTOMER_DAMAGED' ||
        disposition === 'DEFECTIVE' ||
        disposition === 'CARRIER_DAMAGED' ||
        disposition === 'DAMAGED' ||
        disposition === 'FRAUD';

      if (isSellable) {
        // Restock into Sellable Stock
        const prev = Number(product.currentStock) || 0;
        const newStock = prev + quantity;
        db.update(TABLES.PRODUCTS, product.id, {
          currentStock: newStock,
          updatedAt: new Date().toISOString()
        });

        db.insert(TABLES.STOCK_MOVEMENTS, {
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          type: 'RETURN_RESTOCK',
          quantity,
          quantityIn: quantity,
          quantityOut: 0,
          previousStock: prev,
          newStock,
          source: 'Amazon Return',
          referenceId: orderId || uniqueReturnRef,
          unitCost: product.costPerUnit || 0,
          reason: 'Amazon Customer Return - Verified Sellable Condition',
          notes: `Restocked ${quantity} units from Amazon Order ${orderId}. LPN: ${returnId || 'N/A'}. Reason: ${reason || 'Customer Return'}`,
          targetAccountId: retAccountId,
          targetAccountName: retAccountName,
          targetMarketplace: retMarketplace,
          accountId: retAccountId,
          accountName: retAccountName,
          marketplace: retMarketplace,
          movementKey
        });
        processedRestock++;
      } else if (isDamaged) {
        // Record in Damaged Stock (do NOT add to sellable stock)
        const prevStock = Number(product.currentStock) || 0;
        const prevDamaged = Number(product.damagedStock) || 0;
        const newDamaged = prevDamaged + quantity;

        db.update(TABLES.PRODUCTS, product.id, {
          damagedStock: newDamaged,
          updatedAt: new Date().toISOString()
        });

        db.insert(TABLES.STOCK_MOVEMENTS, {
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          type: 'RETURN_DAMAGED',
          quantity,
          quantityIn: quantity,
          quantityOut: 0,
          previousStock: prevStock,
          newStock: prevStock, // Sellable stock untouched
          previousDamaged: prevDamaged,
          newDamaged,
          source: 'Amazon Return',
          referenceId: orderId || uniqueReturnRef,
          unitCost: product.costPerUnit || 0,
          reason: `Amazon Return - ${disposition}`,
          notes: `Recorded ${quantity} damaged units from Amazon Order ${orderId}. LPN: ${returnId || 'N/A'}. Customer Reason: ${reason || 'Damaged'}`,
          targetAccountId: retAccountId,
          targetAccountName: retAccountName,
          targetMarketplace: retMarketplace,
          accountId: retAccountId,
          accountName: retAccountName,
          marketplace: retMarketplace,
          movementKey
        });
        processedDamaged++;
      } else {
        // Unclear disposition -> exception for manual inspection
        const exceptionKey = `EX_RET_${uniqueReturnRef}`;
        const existingEx = db.findOne(TABLES.STOCK_EXCEPTIONS, e => e.exceptionKey === exceptionKey);
        if (!existingEx) {
          db.insert(TABLES.STOCK_EXCEPTIONS, {
            source: 'amazon_return',
            referenceId: orderId || uniqueReturnRef,
            rawSku,
            rawAsin,
            rawTitle: product.name,
            quantity,
            disposition: disposition || 'UNKNOWN',
            reason: 'unclear_disposition',
            status: 'pending',
            notes: `Amazon Return for order ${orderId} has unclear disposition '${disposition}'. Manual review required before restocking.`,
            exceptionKey
          });
          exceptions++;
        }
      }
    }

    return { processedRestock, processedDamaged, skipped, exceptions };
  }

  /**
   * Retrieves low stock and out-of-stock alert items with reorder recommendations
   */
  static getLowStockAlerts(filter = {}) {
    const { status = 'all', search = '' } = filter;
    const products = db.find(TABLES.PRODUCTS, p => p.status !== 'archived');

    let alerts = [];
    for (const p of products) {
      const current = Number(p.currentStock) || 0;
      const reserved = Number(p.reservedStock) || 0;
      const minLevel = Number(p.minStockLevel) || 10;
      const available = current - reserved;
      const cost = Number(p.costPerUnit) || 0;

      if (available <= minLevel) {
        const isOutOfStock = available <= 0;
        const shortfall = Math.max(0, minLevel - available);
        // Suggested reorder brings inventory up to 2x min level
        const suggestedReorder = Math.max(minLevel, (minLevel * 2) - available);
        const estimatedCost = Math.round(suggestedReorder * cost * 100) / 100;

        alerts.push({
          id: p.id,
          name: p.name,
          sku: p.sku,
          asin: p.asin,
          category: p.category,
          currentStock: current,
          reservedStock: reserved,
          availableStock: available,
          minStockLevel: minLevel,
          shortfall,
          suggestedReorder,
          costPerUnit: cost,
          estimatedCost,
          alertType: isOutOfStock ? 'out_of_stock' : 'low_stock'
        });
      }
    }

    // Filter by alertType
    if (status && status !== 'all') {
      alerts = alerts.filter(a => a.alertType === status);
    }

    // Filter by search
    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      alerts = alerts.filter(a =>
        a.name.toLowerCase().includes(q) ||
        a.sku.toLowerCase().includes(q) ||
        (a.asin && a.asin.toLowerCase().includes(q))
      );
    }

    // Sort: Out of stock first, then by largest shortfall
    alerts.sort((a, b) => {
      if (a.alertType === 'out_of_stock' && b.alertType !== 'out_of_stock') return -1;
      if (a.alertType !== 'out_of_stock' && b.alertType === 'out_of_stock') return 1;
      return b.shortfall - a.shortfall;
    });

    const summary = {
      totalAlerts: alerts.length,
      outOfStockCount: alerts.filter(a => a.alertType === 'out_of_stock').length,
      lowStockCount: alerts.filter(a => a.alertType === 'low_stock').length,
      totalReorderInvestment: Math.round(alerts.reduce((s, a) => s + a.estimatedCost, 0) * 100) / 100
    };

    return { alerts, summary };
  }

  /**
   * Retrieves stock movement history ledger
   */
  static getMovements(filter = {}) {
    const {
      sku = '',
      type = 'all', // all, STOCK_IN, STOCK_OUT, AMAZON_ORDER, CANCEL_RESTORE, RETURN_RESTOCK, RETURN_DAMAGED, DAMAGED, LOST, MANUAL_ADJUSTMENT
      source = 'all', // all, manual, Amazon Order, Amazon Return, Adjustment
      search = '',
      startDate,
      endDate,
      page = 1,
      limit = 20
    } = filter;

    let movements = db.find(TABLES.STOCK_MOVEMENTS);

    if (sku && sku.trim()) {
      const q = sku.trim().toLowerCase();
      movements = movements.filter(m => m.sku.toLowerCase() === q);
    }

    if (type && type !== 'all') {
      movements = movements.filter(m => (m.type || '').toUpperCase() === type.toUpperCase());
    }

    if (source && source !== 'all') {
      movements = movements.filter(m => (m.source || '').toLowerCase() === source.toLowerCase());
    }

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      movements = movements.filter(m =>
        (m.productName && m.productName.toLowerCase().includes(q)) ||
        (m.sku && m.sku.toLowerCase().includes(q)) ||
        (m.referenceId && m.referenceId.toLowerCase().includes(q)) ||
        (m.reason && m.reason.toLowerCase().includes(q)) ||
        (m.notes && m.notes.toLowerCase().includes(q)) ||
        (m.targetAccountName && m.targetAccountName.toLowerCase().includes(q)) ||
        (m.targetAccountId && m.targetAccountId.toLowerCase().includes(q)) ||
        (m.targetMarketplace && m.targetMarketplace.toLowerCase().includes(q))
      );
    }

    if (startDate) {
      movements = movements.filter(m => m.createdAt >= startDate);
    }
    if (endDate) {
      movements = movements.filter(m => m.createdAt <= `${endDate}T23:59:59.999Z`);
    }

    // Sort newest first
    movements.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const total = movements.length;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 20);
    const totalPages = Math.ceil(total / limitNum) || 1;
    const offset = (pageNum - 1) * limitNum;
    const paginated = movements.slice(offset, offset + limitNum);

    return {
      movements: paginated,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages
    };
  }

  /**
   * Retrieves pending stock exceptions
   */
  static getExceptions(filter = {}) {
    const { status = 'pending', source = 'all' } = filter;
    let list = db.find(TABLES.STOCK_EXCEPTIONS);

    if (status && status !== 'all') {
      list = list.filter(e => e.status === status);
    }
    if (source && source !== 'all') {
      list = list.filter(e => e.source === source);
    }

    list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return { exceptions: list, total: list.length };
  }

  /**
   * Resolves an exception (maps to product or creates new product and applies pending stock adjustment)
   */
  static resolveException(exceptionId, resolution = {}) {
    const exception = db.findById(TABLES.STOCK_EXCEPTIONS, exceptionId);
    if (!exception) throw new Error(`Exception '${exceptionId}' not found.`);

    const { action, targetProductId, newProductData } = resolution;
    let product = null;

    if (action === 'map') {
      if (!targetProductId) throw new Error('Target product ID is required to map exception.');
      product = db.findById(TABLES.PRODUCTS, targetProductId);
      if (!product) throw new Error(`Target product '${targetProductId}' not found.`);
    } else if (action === 'create') {
      if (!newProductData || !newProductData.name || !newProductData.sku) {
        throw new Error('Product Name and SKU are required to create a new product.');
      }
      product = this.createProduct(newProductData);
    } else if (action === 'ignore') {
      return db.update(TABLES.STOCK_EXCEPTIONS, exceptionId, {
        status: 'ignored',
        resolvedAt: new Date().toISOString(),
        notes: (exception.notes || '') + ' [Ignored by user]'
      });
    } else {
      throw new Error(`Unsupported resolution action: '${action}'.`);
    }

    // Apply the pending stock adjustment retroactively
    const qty = exception.quantity || 1;
    const prev = Number(product.currentStock) || 0;
    const prevDamaged = Number(product.damagedStock) || 0;

    if (exception.source === 'amazon_order') {
      // Deduct order stock
      const newStock = prev - qty;
      db.update(TABLES.PRODUCTS, product.id, {
        currentStock: newStock,
        updatedAt: new Date().toISOString()
      });

      db.insert(TABLES.STOCK_MOVEMENTS, {
        productId: product.id,
        sku: product.sku,
        productName: product.name,
        type: 'AMAZON_ORDER',
        quantity: qty,
        quantityIn: 0,
        quantityOut: qty,
        previousStock: prev,
        newStock,
        source: 'Amazon Order',
        referenceId: exception.referenceId,
        unitCost: product.costPerUnit || 0,
        reason: 'Resolved Exception - Amazon Order Retroactive Stock Deduction',
        notes: `Mapped from raw SKU '${exception.rawSku}' (Exception ID: ${exception.id})`,
        movementKey: `RES_ORD_${exception.id}`
      });
    } else if (exception.source === 'amazon_return') {
      const isDamaged = resolution.disposition === 'DAMAGED' ||
        exception.disposition === 'CUSTOMER_DAMAGED' ||
        exception.disposition === 'DEFECTIVE' ||
        exception.disposition === 'DAMAGED';

      if (isDamaged) {
        const newDamaged = prevDamaged + qty;
        db.update(TABLES.PRODUCTS, product.id, {
          damagedStock: newDamaged,
          updatedAt: new Date().toISOString()
        });

        db.insert(TABLES.STOCK_MOVEMENTS, {
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          type: 'RETURN_DAMAGED',
          quantity: qty,
          quantityIn: qty,
          quantityOut: 0,
          previousStock: prev,
          newStock: prev,
          previousDamaged: prevDamaged,
          newDamaged,
          source: 'Amazon Return',
          referenceId: exception.referenceId,
          unitCost: product.costPerUnit || 0,
          reason: 'Resolved Exception - Damaged Return Inward',
          notes: `Mapped from raw SKU '${exception.rawSku}' (Exception ID: ${exception.id})`,
          movementKey: `RES_RET_${exception.id}`
        });
      } else {
        // Sellable restock
        const newStock = prev + qty;
        db.update(TABLES.PRODUCTS, product.id, {
          currentStock: newStock,
          updatedAt: new Date().toISOString()
        });

        db.insert(TABLES.STOCK_MOVEMENTS, {
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          type: 'RETURN_RESTOCK',
          quantity: qty,
          quantityIn: qty,
          quantityOut: 0,
          previousStock: prev,
          newStock,
          source: 'Amazon Return',
          referenceId: exception.referenceId,
          unitCost: product.costPerUnit || 0,
          reason: 'Resolved Exception - Sellable Return Restocked',
          notes: `Mapped from raw SKU '${exception.rawSku}' (Exception ID: ${exception.id})`,
          movementKey: `RES_RET_${exception.id}`
        });
      }
    }

    return db.update(TABLES.STOCK_EXCEPTIONS, exceptionId, {
      status: 'resolved',
      resolvedProductId: product.id,
      resolvedAt: new Date().toISOString(),
      notes: (exception.notes || '') + ` [Resolved: mapped to ${product.sku}]`
    });
  }

  /**
   * Generates downloadable Excel (.xlsx) or CSV buffer for Stock List or Movements Ledger
   */
  static exportData(exportType = 'products', format = 'xlsx') {
    const wb = XLSX.utils.book_new();

    if (exportType === 'products') {
      const { products } = this.getProducts({ limit: 10000 });
      const rows = [
        ['Product Name', 'SKU', 'ASIN', 'Category', 'Opening Stock', 'Current Stock', 'Reserved Stock', 'Available Stock', 'Damaged Stock', 'Min Stock Level', 'Cost Per Unit (INR)', 'Total Stock Value (INR)', 'Stock Status', 'Last Updated'],
        ...products.map(p => [
          p.name,
          p.sku,
          p.asin || '',
          p.category || 'General',
          p.openingStock || 0,
          p.currentStock || 0,
          p.reservedStock || 0,
          p.availableStock || 0,
          p.damagedStock || 0,
          p.minStockLevel || 10,
          p.costPerUnit || 0,
          p.totalStockValue || 0,
          p.stockStatus.toUpperCase(),
          p.updatedAt || p.createdAt || ''
        ])
      ];

      const ws = XLSX.utils.aoa_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Stock Inventory');
    } else {
      const { movements } = this.getMovements({ limit: 10000 });
      const rows = [
        ['Date & Time', 'Product Name', 'SKU', 'Movement Type', 'Qty In', 'Qty Out', 'Previous Stock', 'New Stock', 'Source', 'Reference ID', 'Send To Account', 'Unit Cost (INR)', 'Reason', 'Notes'],
        ...movements.map(m => {
          const accountFormatted = m.targetAccountName
            ? `${(m.targetMarketplace ? m.targetMarketplace.charAt(0).toUpperCase() + m.targetMarketplace.slice(1).toLowerCase() + ' – ' : '')}${m.targetAccountName}`
            : (m.targetAccountId || '');
          return [
            m.createdAt || '',
            m.productName || '',
            m.sku,
            m.type,
            m.quantityIn || 0,
            m.quantityOut || 0,
            m.previousStock || 0,
            m.newStock || 0,
            m.source || 'manual',
            m.referenceId || '',
            accountFormatted || '',
            m.unitCost || 0,
            m.reason || '',
            m.notes || ''
          ];
        })
      ];

      const ws = XLSX.utils.aoa_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Stock Ledger');
    }

    if (format === 'csv') {
      const sheetName = wb.SheetNames[0];
      return XLSX.utils.sheet_to_csv(wb.Sheets[sheetName]);
    }

    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }

  /**
   * Generates Account-wise Stock Report
   */
  static getAccountWiseReport(params = {}) {
    const {
      marketplace = 'all',
      accountId = 'all',
      search = '',
      startDate = '',
      endDate = '',
      sortBy = 'netAllocated',
      sortOrder = 'desc',
      page = 1,
      limit = 20
    } = params;

    // 1. Build accounts master map
    const accountMap = new Map();

    const dbAccounts = db.find(TABLES.MARKETPLACE_ACCOUNTS);
    for (const a of dbAccounts) {
      accountMap.set(a.id, {
        id: a.id,
        accountId: a.id,
        accountName: a.accountName,
        marketplace: a.marketplace || 'other',
        sellerId: a.sellerId || null,
        isActive: a.isActive !== false && a.connectionStatus !== 'disabled',
        connectionStatus: a.connectionStatus || 'connected',
        totalSent: 0,
        totalReturned: 0,
        netAllocated: 0,
        lastStockOutDate: null,
        productMap: new Map()
      });
    }

    // 2. Query movements
    let allMovements = db.find(TABLES.STOCK_MOVEMENTS);

    if (startDate) {
      allMovements = allMovements.filter(m => m.createdAt >= startDate);
    }
    if (endDate) {
      allMovements = allMovements.filter(m => m.createdAt <= `${endDate}T23:59:59.999Z`);
    }

    // Preload product master for quick enrichment
    const productsList = db.find(TABLES.PRODUCTS);
    const prodMasterBySku = new Map();
    for (const p of productsList) {
      if (p.sku) prodMasterBySku.set(p.sku.toUpperCase(), p);
    }

    // 3. Process transactions
    for (const m of allMovements) {
      const accId = m.targetAccountId || m.accountId;
      if (!accId) continue;

      // Handle historical accounts that might not be in master table
      if (!accountMap.has(accId)) {
        accountMap.set(accId, {
          id: accId,
          accountId: accId,
          accountName: m.targetAccountName || m.accountName || accId,
          marketplace: m.targetMarketplace || m.marketplace || 'other',
          sellerId: null,
          isActive: false,
          connectionStatus: 'archived',
          totalSent: 0,
          totalReturned: 0,
          netAllocated: 0,
          lastStockOutDate: null,
          productMap: new Map()
        });
      }

      const accEntry = accountMap.get(accId);

      const isStockOut = m.type === 'STOCK_OUT';
      const isReturn = m.type === 'RETURN_RESTOCK' || m.type === 'RETURN_DAMAGED' || m.type === 'RETURNED';

      if (!isStockOut && !isReturn) continue;

      const sku = (m.sku || 'UNKNOWN').toUpperCase();
      if (!accEntry.productMap.has(sku)) {
        const pMaster = prodMasterBySku.get(sku) || {};
        accEntry.productMap.set(sku, {
          productId: m.productId || pMaster.id || '',
          sku,
          productName: pMaster.name || m.productName || sku,
          asin: pMaster.asin || '',
          imageUrl: pMaster.imageUrl || '',
          totalSent: 0,
          totalReturned: 0,
          netAllocated: 0,
          lastStockOutDate: null,
          lastReference: '',
          lastNotes: '',
          movements: []
        });
      }

      const pEntry = accEntry.productMap.get(sku);

      if (isStockOut) {
        const qty = Number(m.quantityOut || m.quantity) || 0;
        accEntry.totalSent += qty;
        pEntry.totalSent += qty;

        const mDate = m.createdAt;
        if (!accEntry.lastStockOutDate || new Date(mDate) > new Date(accEntry.lastStockOutDate)) {
          accEntry.lastStockOutDate = mDate;
        }
        if (!pEntry.lastStockOutDate || new Date(mDate) > new Date(pEntry.lastStockOutDate)) {
          pEntry.lastStockOutDate = mDate;
          if (m.referenceId) pEntry.lastReference = m.referenceId;
          if (m.notes) pEntry.lastNotes = m.notes;
        }
      } else if (isReturn) {
        const qty = Number(m.quantityIn || m.quantity) || 0;
        accEntry.totalReturned += qty;
        pEntry.totalReturned += qty;
      }

      pEntry.netAllocated = pEntry.totalSent - pEntry.totalReturned;
      pEntry.movements.push(m);
    }

    // 4. Finalize account records
    let accountRows = [];
    for (const acc of accountMap.values()) {
      acc.netAllocated = acc.totalSent - acc.totalReturned;
      acc.productCount = acc.productMap.size;
      acc.products = Array.from(acc.productMap.values());
      acc.productMap = undefined; // cleanup for serialization
      accountRows.push(acc);
    }

    // Overall summary before filtering
    const overallSummary = {
      totalAccounts: accountRows.length,
      totalStockSent: accountRows.reduce((s, a) => s + a.totalSent, 0),
      totalStockReturned: accountRows.reduce((s, a) => s + a.totalReturned, 0),
      netStockAllocated: accountRows.reduce((s, a) => s + a.netAllocated, 0),
      allocatedAccountsCount: accountRows.filter(a => a.netAllocated > 0).length,
      activeAccountsCount: accountRows.filter(a => a.isActive).length
    };

    // 5. Apply filters
    if (marketplace && marketplace !== 'all') {
      const mkt = marketplace.toLowerCase().trim();
      accountRows = accountRows.filter(a => (a.marketplace || '').toLowerCase() === mkt);
    }

    if (accountId && accountId !== 'all') {
      accountRows = accountRows.filter(a => a.id === accountId || a.accountId === accountId);
    }

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      accountRows = accountRows.filter(a => {
        const matchAccount = (a.accountName && a.accountName.toLowerCase().includes(q)) ||
                             (a.marketplace && a.marketplace.toLowerCase().includes(q)) ||
                             (a.sellerId && a.sellerId.toLowerCase().includes(q)) ||
                             (a.id && a.id.toLowerCase().includes(q));
        if (matchAccount) return true;

        // Check if any product within this account matches
        return a.products.some(p =>
          (p.productName && p.productName.toLowerCase().includes(q)) ||
          (p.sku && p.sku.toLowerCase().includes(q)) ||
          (p.asin && p.asin.toLowerCase().includes(q))
        );
      });
    }

    // Filter by product SKU or Name specifically if provided
    if (params.sku && params.sku.trim()) {
      const skuQ = params.sku.trim().toLowerCase();
      accountRows = accountRows.filter(a =>
        a.products.some(p => p.sku && p.sku.toLowerCase().includes(skuQ))
      );
    }
    if (params.productName && params.productName.trim()) {
      const prodQ = params.productName.trim().toLowerCase();
      accountRows = accountRows.filter(a =>
        a.products.some(p => p.productName && p.productName.toLowerCase().includes(prodQ))
      );
    }

    // 6. Sorting
    accountRows.sort((a, b) => {
      let valA = a[sortBy];
      let valB = b[sortBy];

      if (sortBy === 'lastStockOutDate') {
        valA = valA ? new Date(valA).getTime() : 0;
        valB = valB ? new Date(valB).getTime() : 0;
      } else if (typeof valA === 'string') {
        valA = valA.toLowerCase();
        valB = (valB || '').toLowerCase();
      }

      if (valA < valB) return sortOrder === 'desc' ? 1 : -1;
      if (valA > valB) return sortOrder === 'desc' ? -1 : 1;
      return 0;
    });

    // 7. Pagination
    const total = accountRows.length;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 20);
    const totalPages = Math.ceil(total / limitNum) || 1;
    const offset = (pageNum - 1) * limitNum;
    const paginated = accountRows.slice(offset, offset + limitNum);

    return {
      summary: overallSummary,
      accounts: paginated,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages
    };
  }

  /**
   * Retrieves detailed product-level stock allocation and movement history for a specific account
   */
  static getAccountReportDetails(accountId, params = {}) {
    if (!accountId) throw new Error('Account ID is required.');

    const {
      productSearch = '',
      sku = '',
      startDate = '',
      endDate = '',
      sortBy = 'netAllocated',
      sortOrder = 'desc'
    } = params;

    // Get account master
    const account = db.findById(TABLES.MARKETPLACE_ACCOUNTS, accountId) ||
                    db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a => a.id === accountId || a.sellerId === accountId) || {
                      id: accountId,
                      accountId,
                      accountName: accountId,
                      marketplace: 'other',
                      isActive: true
                    };

    // Query movements for this account
    let movements = db.find(TABLES.STOCK_MOVEMENTS, m =>
      (m.targetAccountId === accountId || m.accountId === accountId) &&
      (m.type === 'STOCK_OUT' || m.type === 'RETURN_RESTOCK' || m.type === 'RETURN_DAMAGED' || m.type === 'RETURNED')
    );

    if (startDate) {
      movements = movements.filter(m => m.createdAt >= startDate);
    }
    if (endDate) {
      movements = movements.filter(m => m.createdAt <= `${endDate}T23:59:59.999Z`);
    }

    // Sort movements newest first
    movements.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Products master lookup
    const productsList = db.find(TABLES.PRODUCTS);
    const prodMasterBySku = new Map();
    for (const p of productsList) {
      if (p.sku) prodMasterBySku.set(p.sku.toUpperCase(), p);
    }

    // Group by product SKU
    const productMap = new Map();

    for (const m of movements) {
      const sKey = (m.sku || 'UNKNOWN').toUpperCase();
      if (!productMap.has(sKey)) {
        const pMaster = prodMasterBySku.get(sKey) || {};
        productMap.set(sKey, {
          productId: m.productId || pMaster.id || '',
          sku: sKey,
          productName: pMaster.name || m.productName || sKey,
          asin: pMaster.asin || '',
          imageUrl: pMaster.imageUrl || '',
          totalSent: 0,
          totalReturned: 0,
          netAllocated: 0,
          lastStockOutDate: null,
          lastReference: '',
          lastNotes: '',
          movements: []
        });
      }

      const pEntry = productMap.get(sKey);
      const isStockOut = m.type === 'STOCK_OUT';
      const isReturn = m.type === 'RETURN_RESTOCK' || m.type === 'RETURN_DAMAGED' || m.type === 'RETURNED';

      if (isStockOut) {
        const qty = Number(m.quantityOut || m.quantity) || 0;
        pEntry.totalSent += qty;
        if (!pEntry.lastStockOutDate || new Date(m.createdAt) > new Date(pEntry.lastStockOutDate)) {
          pEntry.lastStockOutDate = m.createdAt;
          if (m.referenceId) pEntry.lastReference = m.referenceId;
          if (m.notes) pEntry.lastNotes = m.notes;
        }
      } else if (isReturn) {
        const qty = Number(m.quantityIn || m.quantity) || 0;
        pEntry.totalReturned += qty;
      }

      pEntry.netAllocated = pEntry.totalSent - pEntry.totalReturned;
      pEntry.movements.push(m);
    }

    let products = Array.from(productMap.values());

    // Search filter
    if (productSearch && productSearch.trim()) {
      const q = productSearch.trim().toLowerCase();
      products = products.filter(p =>
        (p.productName && p.productName.toLowerCase().includes(q)) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.asin && p.asin.toLowerCase().includes(q))
      );
    }

    if (sku && sku.trim()) {
      const sq = sku.trim().toLowerCase();
      products = products.filter(p => p.sku && p.sku.toLowerCase().includes(sq));
    }

    // Sort products
    products.sort((a, b) => {
      let valA = a[sortBy];
      let valB = b[sortBy];

      if (sortBy === 'lastStockOutDate') {
        valA = valA ? new Date(valA).getTime() : 0;
        valB = valB ? new Date(valB).getTime() : 0;
      } else if (typeof valA === 'string') {
        valA = valA.toLowerCase();
        valB = (valB || '').toLowerCase();
      }

      if (valA < valB) return sortOrder === 'desc' ? 1 : -1;
      if (valA > valB) return sortOrder === 'desc' ? -1 : 1;
      return 0;
    });

    const totalSent = products.reduce((s, p) => s + p.totalSent, 0);
    const totalReturned = products.reduce((s, p) => s + p.totalReturned, 0);
    const netAllocated = totalSent - totalReturned;

    return {
      account: {
        id: account.id,
        accountId: account.id,
        accountName: account.accountName,
        marketplace: account.marketplace,
        sellerId: account.sellerId || null,
        isActive: account.isActive !== false && account.connectionStatus !== 'disabled',
        totalSent,
        totalReturned,
        netAllocated,
        productCount: products.length,
        lastStockOutDate: products.reduce((max, p) => {
          if (!p.lastStockOutDate) return max;
          if (!max || new Date(p.lastStockOutDate) > new Date(max)) return p.lastStockOutDate;
          return max;
        }, null)
      },
      totalSent,
      totalReturned,
      netAllocated,
      products,
      totalProducts: products.length,
      allMovements: movements
    };
  }

  /**
   * Generates downloadable Excel (.xlsx) or CSV for Account-wise Stock Report
   */
  static exportAccountStockReport(format = 'xlsx', filters = {}) {
    const report = this.getAccountWiseReport({ ...filters, limit: 10000 });
    const accounts = report.accounts || [];

    const wb = XLSX.utils.book_new();

    // Sheet 1: Account Summary
    const summaryRows = [
      ['Marketplace', 'Account Name', 'Account ID', 'Seller ID', 'Total Stock Sent', 'Total Stock Returned', 'Net Stock Allocated', 'Products Count', 'Last Stock Out Date', 'Status'],
      ...accounts.map(a => [
        (a.marketplace || '').toUpperCase(),
        a.accountName || '',
        a.id || '',
        a.sellerId || '',
        a.totalSent || 0,
        a.totalReturned || 0,
        a.netAllocated || 0,
        a.productCount || 0,
        a.lastStockOutDate || '—',
        a.isActive ? 'ACTIVE' : 'INACTIVE'
      ])
    ];
    const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Account Summary');

    // Sheet 2: Product Breakdown
    const productRows = [
      ['Marketplace', 'Account Name', 'Account ID', 'Product Name', 'SKU', 'ASIN', 'Total Quantity Sent', 'Total Quantity Returned', 'Net Stock Allocated', 'Last Stock Out Date', 'Last Reference', 'Notes']
    ];

    for (const a of accounts) {
      for (const p of a.products || []) {
        productRows.push([
          (a.marketplace || '').toUpperCase(),
          a.accountName || '',
          a.id || '',
          p.productName || '',
          p.sku || '',
          p.asin || '',
          p.totalSent || 0,
          p.totalReturned || 0,
          p.netAllocated || 0,
          p.lastStockOutDate || '—',
          p.lastReference || '',
          p.lastNotes || ''
        ]);
      }
    }

    const wsProducts = XLSX.utils.aoa_to_sheet(productRows);
    XLSX.utils.book_append_sheet(wb, wsProducts, 'Product Allocation');

    if (format === 'csv') {
      return XLSX.utils.sheet_to_csv(wsProducts);
    }

    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }
}

module.exports = StockEngine;
