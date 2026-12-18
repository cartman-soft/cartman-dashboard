/**
 * Marketplace Accounts View Component
 * Multi-account drilldown, connection health, credential configuration, account editing,
 * deactivation, reactivation, and dependency-checked safe removal.
 */

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function invalidateAccountsCache() {
  if (window.SalesReportUploadView) {
    window.SalesReportUploadView.accounts = [];
  }
  if (window.StockView) {
    window.StockView.cachedAccounts = null;
  }
}

const AccountsView = {
  currentFilter: 'active', // 'active' | 'inactive' | 'all'
  activePlatformKey: null,
  allAccountsData: [],

  refreshCurrentView() {
    const viewContainer = document.getElementById('viewContainer');
    if (!viewContainer) return;
    if (this.activePlatformKey) {
      this.renderPlatformAccounts(viewContainer, this.activePlatformKey);
    } else {
      this.render(viewContainer);
    }
  },

  async render(container) {
    this.activePlatformKey = null;
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: var(--text-muted);">
        <div style="font-size: 24px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
        <div>Loading connected seller accounts...</div>
      </div>
    `;

    try {
      const filterParams = window.AppState ? window.AppState.getFilterParams() : {};
      const [overviewRes, accountsRes] = await Promise.all([
        API.dashboard.getOverview(filterParams).catch(() => ({ data: { allAccounts: [] } })),
        API.accounts.getAll().catch(() => ({ data: [] }))
      ]);

      const dbAccounts = (accountsRes && accountsRes.data) || [];
      const calculatedAccounts = (overviewRes && overviewRes.data && overviewRes.data.allAccounts) || [];

      // Create a unified accounts map keyed by ID
      const accountMap = new Map();

      for (const acc of calculatedAccounts) {
        const id = acc.accountId || acc.id;
        accountMap.set(id, {
          ...acc,
          id,
          accountId: id
        });
      }

      for (const dbAcc of dbAccounts) {
        const id = dbAcc.id || dbAcc.accountId;
        const existing = accountMap.get(id);
        if (existing) {
          existing.isActive = dbAcc.isActive !== false && dbAcc.connectionStatus !== 'disabled';
          existing.connectionStatus = dbAcc.connectionStatus || (existing.isActive ? 'connected' : 'disabled');
          existing.deactivatedAt = dbAcc.deactivatedAt || existing.deactivatedAt || null;
          existing.accountName = dbAcc.accountName || existing.accountName;
          existing.sellerId = dbAcc.sellerId || existing.sellerId;
          existing.marketplace = dbAcc.marketplace || existing.marketplace;
          existing.isCustom = !!dbAcc.isCustom;
        } else {
          accountMap.set(id, {
            id,
            accountId: id,
            accountName: dbAcc.accountName,
            sellerId: dbAcc.sellerId,
            marketplace: dbAcc.marketplace,
            connectionStatus: dbAcc.connectionStatus || 'connected',
            isActive: dbAcc.isActive !== false && dbAcc.connectionStatus !== 'disabled',
            deactivatedAt: dbAcc.deactivatedAt || null,
            isCustom: !!dbAcc.isCustom,
            isDemo: !!dbAcc.isDemo,
            grossSales: 0,
            netSales: 0,
            totalOrders: 0,
            cancelledOrders: 0,
            returnedOrders: 0,
            totalSettlements: 0,
            bankReceipts: 0,
            settlementPending: 0,
            lastSyncAt: null
          });
        }
      }

      const allAccounts = Array.from(accountMap.values());
      this.allAccountsData = allAccounts;

      const activeAccounts = allAccounts.filter(a => a.isActive !== false && a.connectionStatus !== 'disabled');
      const inactiveAccounts = allAccounts.filter(a => a.isActive === false || a.connectionStatus === 'disabled');

      let displayedAccounts = allAccounts;
      if (this.currentFilter === 'active') {
        displayedAccounts = activeAccounts;
      } else if (this.currentFilter === 'inactive') {
        displayedAccounts = inactiveAccounts;
      }

      const fInr = (v) => API.formatInr(v);

      container.innerHTML = `
        ${window.isDemoMode ? `
          <div style="background: #fffbeb; border: 1.5px solid #fde68a; border-radius: 8px; padding: 14px 18px; margin-bottom: 20px; display: flex; align-items: center; gap: 12px; color: #92400e;">
            <span style="font-size: 24px;">🔒</span>
            <div>
              <div style="font-weight: 700; font-size: 13.5px;">Disabled in Public Demo</div>
              <div style="font-size: 12px; margin-top: 2px;">Account additions, edits, deactivations, and removals are locked in public demo mode.</div>
            </div>
          </div>
        ` : ''}

        <div class="section-header" style="margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;">
          <div>
            <div class="section-title" style="font-size: 20px; font-weight: 800; color: #0f172a;">Connected Marketplace Seller Accounts</div>
            <div style="font-size: 13px; color: #64748b; margin-top: 2px;">Manage seller accounts across Amazon, Flipkart, Meesho, and Blinkit</div>
          </div>
          <button class="btn-primary" id="btnOpenAddAccountModal" ${window.isDemoMode ? 'style="opacity: 0.6; cursor: not-allowed;"' : ''}>
            ${window.isDemoMode ? '🔒 Connect New Account (Demo Locked)' : '➕ Connect New Seller Account'}
          </button>
        </div>

        <!-- Filter Pill Tabs: Active, Inactive, All -->
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; flex-wrap: wrap; gap: 12px;">
          <div style="display: inline-flex; background: #f1f5f9; padding: 4px; border-radius: 8px; border: 1px solid #e2e8f0;">
            <button type="button" class="btn-filter-tab ${this.currentFilter === 'active' ? 'active' : ''}" data-filter="active" style="border: none; background: ${this.currentFilter === 'active' ? '#ffffff' : 'transparent'}; color: ${this.currentFilter === 'active' ? '#0f172a' : '#64748b'}; font-weight: ${this.currentFilter === 'active' ? '700' : '500'}; padding: 7px 16px; border-radius: 6px; font-size: 13px; cursor: pointer; box-shadow: ${this.currentFilter === 'active' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'};">
              Active Accounts (${activeAccounts.length})
            </button>
            <button type="button" class="btn-filter-tab ${this.currentFilter === 'inactive' ? 'active' : ''}" data-filter="inactive" style="border: none; background: ${this.currentFilter === 'inactive' ? '#ffffff' : 'transparent'}; color: ${this.currentFilter === 'inactive' ? '#0f172a' : '#64748b'}; font-weight: ${this.currentFilter === 'inactive' ? '700' : '500'}; padding: 7px 16px; border-radius: 6px; font-size: 13px; cursor: pointer; box-shadow: ${this.currentFilter === 'inactive' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'};">
              Inactive / Deactivated (${inactiveAccounts.length})
            </button>
            <button type="button" class="btn-filter-tab ${this.currentFilter === 'all' ? 'active' : ''}" data-filter="all" style="border: none; background: ${this.currentFilter === 'all' ? '#ffffff' : 'transparent'}; color: ${this.currentFilter === 'all' ? '#0f172a' : '#64748b'}; font-weight: ${this.currentFilter === 'all' ? '700' : '500'}; padding: 7px 16px; border-radius: 6px; font-size: 13px; cursor: pointer; box-shadow: ${this.currentFilter === 'all' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'};">
              All Accounts (${allAccounts.length})
            </button>
          </div>
          <div style="font-size: 12.5px; color: #64748b;">
            ${this.currentFilter === 'inactive' ? 'Deactivated accounts remain visible for historical reconciliation, but are excluded from active upload selectors.' : 'Actions column displays immediate Edit, Deactivate, Reactivate, and Safe Remove controls.'}
          </div>
        </div>

        <div class="data-table-container" style="border-radius: 10px; box-shadow: 0 1px 3px rgba(0,0,0,0.06);">
          <table class="data-table">
            <thead>
              <tr>
                <th style="min-width: 170px;">Account &amp; Seller ID</th>
                <th style="min-width: 95px;">Marketplace</th>
                <th style="min-width: 105px;">Status</th>
                <th style="min-width: 230px; background: #f8fafc;" class="col-actions">Actions</th>
                <th class="text-right" style="min-width: 95px;">Gross Sales</th>
                <th class="text-right" style="min-width: 95px;">Net Sales</th>
                <th class="text-right" style="min-width: 80px;">Orders</th>
                <th class="text-right" style="min-width: 95px;">Settlements</th>
                <th class="text-right" style="min-width: 95px;">Bank Receipts</th>
                <th class="text-right" style="min-width: 110px;">Settlement Pending</th>
                <th style="min-width: 120px;">Last Synchronized</th>
              </tr>
            </thead>
            <tbody>
              ${displayedAccounts.length === 0 ? `
                <tr>
                  <td colspan="11" style="text-align: center; padding: 48px; color: var(--text-muted);">
                    <div style="font-size: 32px; margin-bottom: 8px;">📭</div>
                    <div style="font-weight: 700; font-size: 15px; color: #1e293b;">No ${this.currentFilter === 'inactive' ? 'inactive or deactivated' : 'matching'} accounts found</div>
                    <div style="font-size: 12.5px; color: #64748b; margin-top: 4px;">Select another filter tab or connect a new seller account.</div>
                  </td>
                </tr>
              ` : displayedAccounts.map(acc => {
                const isActive = acc.isActive !== false && acc.connectionStatus !== 'disabled';
                const accId = acc.accountId || acc.id;
                return `
                  <tr style="${!isActive ? 'background: #fafaf9;' : ''}">
                    <td>
                      <div style="font-weight: 700; color: #0f172a; font-size: 13.5px;">${escapeHtml(acc.accountName)}</div>
                      <div style="font-size: 11px; color: #64748b; margin-top: 2px;">
                        Seller ID: <code style="background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-weight: 600; color: #1e293b;">${escapeHtml(acc.sellerId || '—')}</code>
                        ${acc.isDemo ? '<span class="badge-status duplicate" style="margin-left: 4px; font-size: 9px; padding: 1px 4px;">DEMO</span>' : ''}
                        ${acc.isCustom ? '<span style="margin-left: 4px; font-size: 9px; padding: 1px 4px; background: #e0f2fe; color: #0369a1; border-radius: 4px; font-weight: 700;">CUSTOM</span>' : ''}
                        ${!isActive ? '<span style="margin-left: 4px; font-size: 9px; padding: 1px 4px; background: #fee2e2; color: #991b1b; border-radius: 4px; font-weight: 700;">DEACTIVATED</span>' : ''}
                      </div>
                    </td>
                    <td>
                      <span style="font-weight: 700; text-transform: uppercase; font-size: 11.5px; color: #475569;">
                        ${escapeHtml(acc.marketplace)}
                      </span>
                    </td>
                    <td>
                      <span class="badge-status ${isActive ? 'connected' : 'disabled'}">
                        ${isActive ? 'Active' : 'Deactivated'}
                      </span>
                      ${acc.deactivatedAt ? `
                        <div style="font-size: 10px; color: #64748b; margin-top: 3px;">
                          Closed: ${new Date(acc.deactivatedAt).toLocaleDateString('en-IN')}
                        </div>
                      ` : ''}
                      ${acc.lastError ? `
                        <div style="font-size: 10px; color: #ef4444; margin-top: 3px; max-width: 140px; word-break: break-word;">
                          ${escapeHtml(acc.lastError)}
                        </div>
                      ` : ''}
                    </td>
                    <!-- ACTIONS COLUMN: Placed in Column 4 for immediate front-and-center visibility -->
                    <td class="col-actions" style="white-space: nowrap;">
                      <div class="account-actions-group">
                        <button type="button" class="btn-account-action btn-action-edit" data-id="${accId}" title="Edit Account Name and Seller ID">
                          ✏️ Edit
                        </button>
                        ${isActive ? `
                          <button type="button" class="btn-account-action btn-action-deactivate" data-id="${accId}" title="Deactivate closed seller account">
                            ⏸️ Deactivate
                          </button>
                        ` : `
                          <button type="button" class="btn-account-action btn-action-reactivate" data-id="${accId}" title="Reactivate seller account">
                            ▶️ Reactivate
                          </button>
                        `}
                        <button type="button" class="btn-account-action btn-action-remove" data-id="${accId}" title="Safely remove account if no history exists">
                          🗑️ Remove
                        </button>
                      </div>
                    </td>
                    <td class="text-right" style="font-weight: 600;">${fInr(acc.grossSales)}</td>
                    <td class="text-right" style="font-weight: 700; color: #059669;">${fInr(acc.netSales)}</td>
                    <td class="text-right">
                      <strong>${acc.totalOrders}</strong>
                      <div style="font-size: 10.5px; color: #94a3b8;">${acc.cancelledOrders} Canc / ${acc.returnedOrders} Ret</div>
                    </td>
                    <td class="text-right">${fInr(acc.totalSettlements)}</td>
                    <td class="text-right" style="color: #0284c7;">${fInr(acc.bankReceipts)}</td>
                    <td class="text-right" style="color: #dc2626; font-weight: 700;">${fInr(acc.settlementPending)}</td>
                    <td style="font-size: 11px; color: #64748b;">
                      ${acc.lastSyncAt ? new Date(acc.lastSyncAt).toLocaleString('en-IN') : 'Never'}
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;

      this.bindEvents(container);
    } catch (err) {
      container.innerHTML = `<div class="callout-box warning">Failed to load accounts: ${err.message}</div>`;
    }
  },

  bindEvents(container) {
    // 1. Filter Tabs
    container.querySelectorAll('.btn-filter-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        const f = btn.getAttribute('data-filter');
        if (f && f !== this.currentFilter) {
          this.currentFilter = f;
          this.render(container);
        }
      });
    });

    // 2. Add Account Modal
    const addBtn = container.querySelector('#btnOpenAddAccountModal');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        if (window.isDemoMode) {
          API.toast('Disabled in Public Demo: File uploads, imports, account edits, and data-changing actions are locked in demo mode.', 'error');
          return;
        }
        this.showAddAccountModal();
      });
    }

    // 3. Delegated Row / Card Action Handlers (Edit, Deactivate, Reactivate, Remove)
    if (!container._accountsActionsBound) {
      container._accountsActionsBound = true;
      container.addEventListener('click', (e) => {
        const actionBtn = e.target.closest('.btn-account-action');
        if (!actionBtn) return;

        e.stopPropagation();
        const id = actionBtn.getAttribute('data-id');
        if (!id) return;

        if (window.isDemoMode) {
          API.toast('Disabled in Public Demo: Account modifications and removals are locked in demo mode.', 'error');
          return;
        }

        const acc = this.allAccountsData.find(a => a.id === id || a.accountId === id);
        if (!acc) {
          API.toast('Unable to locate the selected marketplace account. Please refresh the list.', 'error');
          return;
        }

        if (actionBtn.classList.contains('btn-action-edit')) {
          this.showEditAccountModal(acc);
        } else if (actionBtn.classList.contains('btn-action-deactivate')) {
          this.showDeactivateModal(acc);
        } else if (actionBtn.classList.contains('btn-action-reactivate')) {
          this.showReactivateModal(acc);
        } else if (actionBtn.classList.contains('btn-action-remove')) {
          this.showRemoveModal(acc);
        }
      });
    }
  },

  // Modal: Add Account
  showAddAccountModal(onSuccessCallback) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #0f172a;">Add Marketplace Seller Account</div>
          <div style="font-size: 12.5px; color: #64748b; margin-top: 2px;">Register a new seller account for manual report uploads and reconciliation.</div>
        </div>
        <button class="btn-close-modal" id="btnCloseModal" aria-label="Close modal">✕</button>
      </div>

      <div class="modal-body">
        <form id="addAccountForm" onsubmit="return false;">
          <div id="addAccountErrorBox" style="display: none; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 16px;"></div>

          <div class="form-group" style="margin-bottom: 16px;">
            <label class="form-label" style="display: block; font-size: 13px; font-weight: 700; color: #1e293b; margin-bottom: 6px;">
              Marketplace Platform <span style="color: #ef4444;">*</span>
            </label>
            <select class="form-control" id="accMarketplace" required style="width: 100%; padding: 10px 12px; font-size: 13.5px; border: 1.5px solid #cbd5e1; border-radius: 8px; background: #fff; color: #0f172a;">
              <option value="amazon">Amazon (Amazon Seller Central / SP-API)</option>
              <option value="flipkart">Flipkart (Flipkart Seller Hub)</option>
              <option value="meesho">Meesho (Meesho Supplier Panel)</option>
              <option value="blinkit">Blinkit (Blinkit Partner Portal)</option>
            </select>
          </div>

          <div class="form-group" style="margin-bottom: 16px;">
            <label class="form-label" style="display: block; font-size: 13px; font-weight: 700; color: #1e293b; margin-bottom: 6px;">
              Account Name <span style="color: #ef4444;">*</span>
            </label>
            <input type="text" class="form-control" id="accDisplayName" placeholder="e.g. Cartman Direct, Cartman North Store" required maxlength="80" style="width: 100%; padding: 10px 12px; font-size: 13.5px; border: 1.5px solid #cbd5e1; border-radius: 8px; box-sizing: border-box;">
            <div style="font-size: 11.5px; color: #64748b; margin-top: 4px;">Display name shown in dashboard tabs, upload selector, and analytics.</div>
          </div>

          <div class="form-group" style="margin-bottom: 18px;">
            <label class="form-label" style="display: block; font-size: 13px; font-weight: 700; color: #1e293b; margin-bottom: 6px;">
              Seller ID / Merchant ID <span style="color: #ef4444;">*</span>
            </label>
            <input type="text" class="form-control" id="accSellerId" placeholder="e.g. A236NPVTGV8S6Y, FK_SELLER_01, MSH_SUP_02" required maxlength="80" style="width: 100%; padding: 10px 12px; font-size: 13.5px; border: 1.5px solid #cbd5e1; border-radius: 8px; box-sizing: border-box;">
            <div style="font-size: 11.5px; color: #64748b; margin-top: 4px;">Official marketplace seller identifier used to map imported reports.</div>
          </div>

          <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px 14px; display: flex; align-items: flex-start; gap: 10px; color: #166534; font-size: 12.5px; line-height: 1.45;">
            <span style="font-size: 16px; flex-shrink: 0;">📄</span>
            <div>
              <strong>Manual Report Import:</strong> No marketplace passwords or API tokens are required. Sales reports, settlements, and tax invoices are uploaded manually under the Uploads tab.
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: 10px; padding: 14px 20px; border-top: 1px solid #f1f5f9;">
        <button type="button" class="btn-secondary" id="btnCancelModal" style="padding: 9px 16px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
          Cancel
        </button>
        <button type="button" class="btn-primary" id="btnSubmitAddAccount" style="padding: 9px 20px; background: #2563eb; color: #fff; border: none; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer;">
          Save Account
        </button>
      </div>
    `;

    modal.classList.add('active');

    const closeModal = () => {
      modal.classList.remove('active');
      card.innerHTML = '';
    };

    card.querySelector('#btnCloseModal').onclick = closeModal;
    card.querySelector('#btnCancelModal').onclick = closeModal;

    const errorBox = card.querySelector('#addAccountErrorBox');
    const submitBtn = card.querySelector('#btnSubmitAddAccount');

    submitBtn.onclick = async () => {
      errorBox.style.display = 'none';
      errorBox.textContent = '';

      const marketplace = card.querySelector('#accMarketplace').value.trim();
      const accountName = card.querySelector('#accDisplayName').value.trim();
      const sellerId = card.querySelector('#accSellerId').value.trim();

      if (!accountName) {
        errorBox.textContent = 'Account Name is required.';
        errorBox.style.display = 'block';
        card.querySelector('#accDisplayName').focus();
        return;
      }

      if (!sellerId) {
        errorBox.textContent = 'Seller ID / Merchant ID is required.';
        errorBox.style.display = 'block';
        card.querySelector('#accSellerId').focus();
        return;
      }

      submitBtn.textContent = '⏳ Saving Account...';
      submitBtn.disabled = true;

      try {
        const res = await API.accounts.create({
          marketplace,
          accountName,
          sellerId
        });

        API.toast(res.message || `Account '${accountName}' added successfully!`, 'success');
        closeModal();
        invalidateAccountsCache();

        if (typeof onSuccessCallback === 'function') {
          await onSuccessCallback(res.data);
        } else {
          const active = window.AppState ? window.AppState.get('activeView') : 'dashboard';
          if (active === 'accounts') {
            AccountsView.render(document.getElementById('viewContainer'));
          } else if (window.CartmanInstance && typeof window.CartmanInstance.refreshView === 'function') {
            window.CartmanInstance.refreshView();
          }
        }
      } catch (err) {
        errorBox.textContent = err.message || 'Failed to add account. Please check the details.';
        errorBox.style.display = 'block';
        submitBtn.textContent = 'Save Account';
        submitBtn.disabled = false;
      }
    };
  },

  // Modal: Edit Account
  showEditAccountModal(account) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    const accId = account.accountId || account.id;

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #0f172a;">Edit Marketplace Account</div>
          <div style="font-size: 12.5px; color: #64748b; margin-top: 2px;">Update display name and seller ID for ${escapeHtml(account.accountName)}.</div>
        </div>
        <button class="btn-close-modal" id="btnCloseEditModal" aria-label="Close modal">✕</button>
      </div>

      <div class="modal-body">
        <form id="editAccountForm" onsubmit="return false;">
          <div id="editAccountErrorBox" style="display: none; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 16px;"></div>

          <div class="form-group" style="margin-bottom: 16px;">
            <label class="form-label" style="display: block; font-size: 13px; font-weight: 700; color: #1e293b; margin-bottom: 6px;">
              Marketplace Platform
            </label>
            <input type="text" class="form-control" value="${escapeHtml(account.marketplace).toUpperCase()}" disabled style="width: 100%; padding: 10px 12px; font-size: 13.5px; border: 1.5px solid #e2e8f0; border-radius: 8px; background: #f8fafc; color: #64748b; font-weight: 600; box-sizing: border-box;">
            <div style="font-size: 11.5px; color: #64748b; margin-top: 4px;">Marketplace platform cannot be changed.</div>
          </div>

          <div class="form-group" style="margin-bottom: 16px;">
            <label class="form-label" style="display: block; font-size: 13px; font-weight: 700; color: #1e293b; margin-bottom: 6px;">
              Account Name <span style="color: #ef4444;">*</span>
            </label>
            <input type="text" class="form-control" id="editDisplayName" value="${escapeHtml(account.accountName)}" required maxlength="80" style="width: 100%; padding: 10px 12px; font-size: 13.5px; border: 1.5px solid #cbd5e1; border-radius: 8px; box-sizing: border-box;">
            <div style="font-size: 11.5px; color: #64748b; margin-top: 4px;">Display label used across the Cartman dashboard, upload selectors, and reports.</div>
          </div>

          <div class="form-group" style="margin-bottom: 18px;">
            <label class="form-label" style="display: block; font-size: 13px; font-weight: 700; color: #1e293b; margin-bottom: 6px;">
              Seller ID / Merchant ID <span style="color: #ef4444;">*</span>
            </label>
            <input type="text" class="form-control" id="editSellerId" value="${escapeHtml(account.sellerId || '')}" required maxlength="80" style="width: 100%; padding: 10px 12px; font-size: 13.5px; border: 1.5px solid #cbd5e1; border-radius: 8px; box-sizing: border-box;">
            <div style="font-size: 11.5px; color: #64748b; margin-top: 4px;">Official marketplace merchant identifier used to map imported reports.</div>
          </div>
        </form>
      </div>

      <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: 10px; padding: 14px 20px; border-top: 1px solid #f1f5f9;">
        <button type="button" class="btn-secondary" id="btnCancelEditModal" style="padding: 9px 16px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
          Cancel
        </button>
        <button type="button" class="btn-primary" id="btnSubmitEditAccount" style="padding: 9px 20px; background: #2563eb; color: #fff; border: none; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer;">
          Save Changes
        </button>
      </div>
    `;

    modal.classList.add('active');

    const closeModal = () => {
      modal.classList.remove('active');
      card.innerHTML = '';
    };

    card.querySelector('#btnCloseEditModal').onclick = closeModal;
    card.querySelector('#btnCancelEditModal').onclick = closeModal;

    const errorBox = card.querySelector('#editAccountErrorBox');
    const submitBtn = card.querySelector('#btnSubmitEditAccount');

    submitBtn.onclick = async () => {
      errorBox.style.display = 'none';
      errorBox.textContent = '';

      const accountName = card.querySelector('#editDisplayName').value.trim();
      const sellerId = card.querySelector('#editSellerId').value.trim();

      if (!accountName) {
        errorBox.textContent = 'Account Name is required.';
        errorBox.style.display = 'block';
        card.querySelector('#editDisplayName').focus();
        return;
      }

      if (!sellerId) {
        errorBox.textContent = 'Seller ID / Merchant ID is required.';
        errorBox.style.display = 'block';
        card.querySelector('#editSellerId').focus();
        return;
      }

      submitBtn.textContent = '⏳ Saving...';
      submitBtn.disabled = true;

      try {
        const res = await API.accounts.update(accId, { accountName, sellerId });
        API.toast(res.message || 'Account updated successfully!', 'success');
        closeModal();
        invalidateAccountsCache();
        AccountsView.refreshCurrentView();
      } catch (err) {
        errorBox.textContent = err.message || 'Failed to update account.';
        errorBox.style.display = 'block';
        submitBtn.textContent = 'Save Changes';
        submitBtn.disabled = false;
      }
    };
  },

  // Modal: Deactivate Account
  showDeactivateModal(account) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    const accId = account.accountId || account.id;

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #92400e;">Deactivate Seller Account</div>
          <div style="font-size: 12.5px; color: #64748b; margin-top: 2px;">Pause new uploads while safeguarding all historical data.</div>
        </div>
        <button class="btn-close-modal" id="btnCloseDeactModal" aria-label="Close modal">✕</button>
      </div>

      <div class="modal-body">
        <div style="background: #fffbeb; border: 1.5px solid #fde68a; border-radius: 8px; padding: 16px; margin-bottom: 16px; color: #92400e; font-size: 13px; line-height: 1.5;">
          <div style="font-weight: 800; font-size: 15px; margin-bottom: 8px; display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 20px;">⏸️</span> Confirm Account Deactivation
          </div>
          <div>
            Are you sure you want to deactivate <strong>${escapeHtml(account.accountName)}</strong> (${escapeHtml(account.marketplace).toUpperCase()})?
          </div>
          <div style="margin-top: 10px; padding: 10px 12px; background: #ffffff; border: 1px solid #fde68a; border-radius: 6px;">
            <div style="font-weight: 700; color: #1e293b; margin-bottom: 4px;">What happens when you deactivate:</div>
            <ul style="margin: 0; padding-left: 18px; color: #475569; font-size: 12.5px;">
              <li>The account is removed from the active upload selector for new reports.</li>
              <li><strong>All historical orders, settlements, uploaded reports, and reconciliation records remain fully preserved.</strong></li>
              <li>You can view inactive accounts and reactivate this account at any time.</li>
            </ul>
          </div>
        </div>
        <div id="deactivateErrorBox" style="display: none; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 16px;"></div>
      </div>

      <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: 10px; padding: 14px 20px; border-top: 1px solid #f1f5f9;">
        <button type="button" class="btn-secondary" id="btnCancelDeactModal" style="padding: 9px 16px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
          Cancel
        </button>
        <button type="button" class="btn-primary" id="btnSubmitDeactivate" style="padding: 9px 20px; background: #d97706; color: #fff; border: none; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer;">
          Confirm Deactivation
        </button>
      </div>
    `;

    modal.classList.add('active');

    const closeModal = () => {
      modal.classList.remove('active');
      card.innerHTML = '';
    };

    card.querySelector('#btnCloseDeactModal').onclick = closeModal;
    card.querySelector('#btnCancelDeactModal').onclick = closeModal;

    const errorBox = card.querySelector('#deactivateErrorBox');
    const submitBtn = card.querySelector('#btnSubmitDeactivate');

    submitBtn.onclick = async () => {
      submitBtn.textContent = '⏳ Deactivating...';
      submitBtn.disabled = true;

      try {
        const res = await API.accounts.deactivate(accId);
        API.toast(res.message || `Account '${account.accountName}' deactivated. Historical records preserved.`, 'success');
        closeModal();
        invalidateAccountsCache();
        AccountsView.refreshCurrentView();
      } catch (err) {
        errorBox.textContent = err.message || 'Failed to deactivate account.';
        errorBox.style.display = 'block';
        submitBtn.textContent = 'Confirm Deactivation';
        submitBtn.disabled = false;
      }
    };
  },

  // Modal: Reactivate Account
  showReactivateModal(account) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    const accId = account.accountId || account.id;

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #166534;">Reactivate Seller Account</div>
          <div style="font-size: 12.5px; color: #64748b; margin-top: 2px;">Restore seller account to active status for new report uploads.</div>
        </div>
        <button class="btn-close-modal" id="btnCloseReactModal" aria-label="Close modal">✕</button>
      </div>

      <div class="modal-body">
        <div style="background: #f0fdf4; border: 1.5px solid #bbf7d0; border-radius: 8px; padding: 16px; margin-bottom: 16px; color: #166534; font-size: 13px; line-height: 1.5;">
          <div style="font-weight: 800; font-size: 15px; margin-bottom: 8px; display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 20px;">▶️</span> Confirm Account Reactivation
          </div>
          <div>
            Are you sure you want to reactivate <strong>${escapeHtml(account.accountName)}</strong> (${escapeHtml(account.marketplace).toUpperCase()})?
          </div>
          <div style="margin-top: 10px; padding: 10px 12px; background: #ffffff; border: 1px solid #bbf7d0; border-radius: 6px; color: #166534; font-size: 12.5px;">
            ✅ Once reactivated, this account will immediately be available in account selectors to upload new sales, settlement, and tax reports.
          </div>
        </div>
        <div id="reactivateErrorBox" style="display: none; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 16px;"></div>
      </div>

      <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: 10px; padding: 14px 20px; border-top: 1px solid #f1f5f9;">
        <button type="button" class="btn-secondary" id="btnCancelReactModal" style="padding: 9px 16px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
          Cancel
        </button>
        <button type="button" class="btn-primary" id="btnSubmitReactivate" style="padding: 9px 20px; background: #059669; color: #fff; border: none; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer;">
          Reactivate Account
        </button>
      </div>
    `;

    modal.classList.add('active');

    const closeModal = () => {
      modal.classList.remove('active');
      card.innerHTML = '';
    };

    card.querySelector('#btnCloseReactModal').onclick = closeModal;
    card.querySelector('#btnCancelReactModal').onclick = closeModal;

    const errorBox = card.querySelector('#reactivateErrorBox');
    const submitBtn = card.querySelector('#btnSubmitReactivate');

    submitBtn.onclick = async () => {
      submitBtn.textContent = '⏳ Reactivating...';
      submitBtn.disabled = true;

      try {
        const res = await API.accounts.activate(accId);
        API.toast(res.message || `Account '${account.accountName}' reactivated successfully!`, 'success');
        closeModal();
        invalidateAccountsCache();
        AccountsView.refreshCurrentView();
      } catch (err) {
        errorBox.textContent = err.message || 'Failed to reactivate account.';
        errorBox.style.display = 'block';
        submitBtn.textContent = 'Reactivate Account';
        submitBtn.disabled = false;
      }
    };
  },

  // Modal: Safe Remove Account (Dependency checked)
  async showRemoveModal(account) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    const accId = account.accountId || account.id;

    // Show initial loading modal while checking dependencies
    card.innerHTML = `
      <div class="modal-header">
        <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #0f172a;">Checking Account Dependencies...</div>
        <button class="btn-close-modal" id="btnCloseRemoveModal" aria-label="Close modal">✕</button>
      </div>
      <div class="modal-body" style="text-align: center; padding: 40px 20px;">
        <div style="font-size: 32px; animation: spin 1s infinite linear; margin-bottom: 12px;">🔄</div>
        <div style="font-size: 14px; color: #475569; font-weight: 600;">Verifying historical orders, settlements, and reports for ${escapeHtml(account.accountName)}...</div>
      </div>
    `;
    modal.classList.add('active');

    const closeModal = () => {
      modal.classList.remove('active');
      card.innerHTML = '';
    };
    card.querySelector('#btnCloseRemoveModal').onclick = closeModal;

    try {
      const depRes = await API.accounts.getDependencies(accId);
      const deps = (depRes && depRes.dependencies) || { orders: 0, settlements: 0, uploads: 0, stockMovements: 0, total: 0 };
      const hasHistory = deps.total > 0;
      const mktLabel = escapeHtml((account.marketplace || '').toUpperCase());

      if (hasHistory) {
        // CASE A: Historical data exists -> Permanent Removal BLOCKED, confirm safe deactivation directly
        card.innerHTML = `
          <div class="modal-header">
            <div>
              <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #b91c1c;">Safe Account Removal — Historical Records Found</div>
              <div style="font-size: 12.5px; color: #64748b; margin-top: 2px;">Financial &amp; stock history must be preserved for compliance and reconciliation.</div>
            </div>
            <button class="btn-close-modal" id="btnCloseRemoveModal" aria-label="Close modal">✕</button>
          </div>

          <div class="modal-body">
            <div style="background: #fef2f2; border: 1.5px solid #fecaca; border-radius: 8px; padding: 16px; margin-bottom: 16px; color: #991b1b; font-size: 13px; line-height: 1.5;">
              <div style="font-weight: 800; font-size: 15px; margin-bottom: 8px; display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 20px;">🛡️</span> Permanent Deletion Disabled
              </div>
              <div>
                Account <strong>${escapeHtml(account.accountName)}</strong> (<strong>${mktLabel}</strong>) has linked historical records in Cartman:
              </div>

              <div style="background: #ffffff; border: 1px solid #fee2e2; border-radius: 6px; padding: 12px 16px; margin: 12px 0; font-size: 13px; color: #1e293b;">
                <div style="display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid #f1f5f9;">
                  <span>📦 Associated Orders:</span>
                  <strong>${deps.orders || 0}</strong>
                </div>
                <div style="display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid #f1f5f9;">
                  <span>💳 Settlement Statements:</span>
                  <strong>${deps.settlements || 0}</strong>
                </div>
                <div style="display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid #f1f5f9;">
                  <span>📄 Uploaded Sales Reports:</span>
                  <strong>${deps.uploads || 0}</strong>
                </div>
                <div style="display: flex; justify-content: space-between; padding: 4px 0;">
                  <span>🏭 Stock Ledger Movements (Out / Returns):</span>
                  <strong>${deps.stockMovements || 0}</strong>
                </div>
              </div>

              <div>
                Permanently deleting this account would break historical financial reconciliations and Account-wise Stock Reports.
              </div>

              <div style="margin-top: 12px; font-weight: 600; color: #7f1d1d; background: #fff1f2; padding: 8px 12px; border-radius: 6px;">
                💡 <strong>Safe Action:</strong> Deactivate this account instead. It will be removed from active selectors (including <em>Stock Out → Send To</em> and report uploads) while preserving all past orders and stock movements.
              </div>
            </div>
            <div id="removeAccountErrorBox" style="display: none; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 16px;"></div>
          </div>

          <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: 10px; padding: 14px 20px; border-top: 1px solid #f1f5f9;">
            <button type="button" class="btn-secondary" id="btnCancelRemoveModal" style="padding: 9px 16px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
              Cancel
            </button>
            <button type="button" class="btn-primary" id="btnDeactivateInstead" style="padding: 9px 20px; background: #d97706; color: #fff; border: none; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer;">
              ⏸️ Deactivate Account Instead
            </button>
          </div>
        `;

        card.querySelector('#btnCloseRemoveModal').onclick = closeModal;
        card.querySelector('#btnCancelRemoveModal').onclick = closeModal;

        const errorBox = card.querySelector('#removeAccountErrorBox');
        const deactivateBtn = card.querySelector('#btnDeactivateInstead');
        let isSubmitting = false;

        deactivateBtn.onclick = async () => {
          if (isSubmitting) return;
          isSubmitting = true;
          errorBox.style.display = 'none';
          deactivateBtn.textContent = '⏳ Deactivating...';
          deactivateBtn.disabled = true;

          try {
            const res = await API.accounts.deactivate(accId, 'Safe removal requested while preserving historical records');
            API.toast(res.message || `Account '${account.accountName}' deactivated safely. Historical records preserved.`, 'success');
            closeModal();
            invalidateAccountsCache();
            AccountsView.refreshCurrentView();
          } catch (err) {
            isSubmitting = false;
            errorBox.textContent = err.message || 'Failed to deactivate account.';
            errorBox.style.display = 'block';
            deactivateBtn.textContent = '⏸️ Deactivate Account Instead';
            deactivateBtn.disabled = false;
          }
        };
      } else {
        // CASE B: 0 dependencies -> Safe to permanently remove
        card.innerHTML = `
          <div class="modal-header">
            <div>
              <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #b91c1c;">Permanently Remove Account</div>
              <div style="font-size: 12.5px; color: #64748b; margin-top: 2px;">Zero historical dependencies found. Safe removal supported.</div>
            </div>
            <button class="btn-close-modal" id="btnCloseRemoveModal" aria-label="Close modal">✕</button>
          </div>

          <div class="modal-body">
            <div style="background: #fff7ed; border: 1.5px solid #ffedd5; border-radius: 8px; padding: 16px; margin-bottom: 16px; color: #9a3412; font-size: 13px; line-height: 1.5;">
              <div style="font-weight: 800; font-size: 15px; margin-bottom: 8px; display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 20px;">🗑️</span> Confirm Permanent Deletion
              </div>
              <div>
                Are you sure you want to permanently remove seller account <strong>${escapeHtml(account.accountName)}</strong> (<strong>${mktLabel}</strong>)?
              </div>

              <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; padding: 10px 14px; margin: 12px 0; color: #166534; font-size: 12.5px;">
                ✅ <strong>Safe Removal Verified:</strong> This account has 0 orders, 0 settlements, 0 report uploads, and 0 stock movements. Removing it will not affect any financial or stock history.
              </div>

              <div style="font-size: 12px; color: #b91c1c; margin-top: 6px;">
                ⚠️ <strong>Warning:</strong> This account will be permanently erased and cannot be recovered.
              </div>
            </div>
            <div id="removeAccountErrorBox" style="display: none; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 16px;"></div>
          </div>

          <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: 10px; padding: 14px 20px; border-top: 1px solid #f1f5f9;">
            <button type="button" class="btn-secondary" id="btnCancelRemoveModal" style="padding: 9px 16px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
              Cancel
            </button>
            <button type="button" class="btn-primary" id="btnConfirmDeleteAccount" style="padding: 9px 20px; background: #dc2626; color: #fff; border: none; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer;">
              Permanently Remove Account
            </button>
          </div>
        `;

        card.querySelector('#btnCloseRemoveModal').onclick = closeModal;
        card.querySelector('#btnCancelRemoveModal').onclick = closeModal;

        const errorBox = card.querySelector('#removeAccountErrorBox');
        const submitBtn = card.querySelector('#btnConfirmDeleteAccount');
        let isSubmitting = false;

        submitBtn.onclick = async () => {
          if (isSubmitting) return;
          isSubmitting = true;
          errorBox.style.display = 'none';
          submitBtn.textContent = '⏳ Removing...';
          submitBtn.disabled = true;

          try {
            const res = await API.accounts.remove(accId);
            API.toast(res.message || `Account '${account.accountName}' permanently removed.`, 'success');
            closeModal();
            invalidateAccountsCache();
            AccountsView.refreshCurrentView();
          } catch (err) {
            isSubmitting = false;
            errorBox.textContent = err.message || 'Failed to remove account.';
            errorBox.style.display = 'block';
            submitBtn.textContent = 'Permanently Remove Account';
            submitBtn.disabled = false;
          }
        };
      }
    } catch (err) {
      card.innerHTML = `
        <div class="modal-header">
          <div class="modal-title" style="color: #b91c1c;">Error Checking Dependencies</div>
          <button class="btn-close-modal" id="btnCloseRemoveModal" aria-label="Close modal">✕</button>
        </div>
        <div class="modal-body" style="padding: 20px;">
          <div style="color: #b91c1c; font-size: 13px;">${err.message || 'Failed to verify account dependencies.'}</div>
        </div>
        <div class="modal-footer" style="padding: 14px 20px; border-top: 1px solid #f1f5f9; display: flex; justify-content: flex-end;">
          <button class="btn-secondary" id="btnCancelRemoveModal">Close</button>
        </div>
      `;
      card.querySelector('#btnCloseRemoveModal').onclick = closeModal;
      card.querySelector('#btnCancelRemoveModal').onclick = closeModal;
    }
  },

  // Platform Accounts Cards View (Amazon, Flipkart, Meesho, Blinkit)
  async renderPlatformAccounts(container, platformKey = 'amazon') {
    const key = (platformKey || 'amazon').toLowerCase();
    this.activePlatformKey = key;
    const platformDefs = {
      amazon: {
        name: 'Amazon',
        logoSvg: `<span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;background:#232f3e;flex-shrink:0;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M4 15c4 3 12 3 16 0" stroke="#FF9900" stroke-width="2.5" stroke-linecap="round"/><path d="M17.5 13.5l2.5 1.5-1.5 2.5" fill="#FF9900"/><text x="6" y="12" fill="#FFFFFF" font-size="11" font-weight="900" font-family="Arial, sans-serif">a</text></svg></span>`
      },
      flipkart: {
        name: 'Flipkart',
        logoSvg: `<span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;background:#2874f0;flex-shrink:0;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M6 7h12l-1.5 13h-9L6 7z" fill="#FFFFFF"/><path d="M9 7V4.5a2.5 2.5 0 015 0V7" stroke="#FFFFFF" stroke-width="2"/><text x="9.5" y="16" fill="#2874f0" font-size="11" font-weight="900" font-style="italic" font-family="Arial, sans-serif">f</text></svg></span>`
      },
      meesho: {
        name: 'Meesho',
        logoSvg: `<span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;background:#9b2c89;flex-shrink:0;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M5 18V8.5a2 2 0 014 0v5a2 2 0 004 0v-5a2 2 0 014 0V18" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`
      },
      blinkit: {
        name: 'Blinkit',
        logoSvg: `<span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;background:#f8cb46;flex-shrink:0;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><text x="6" y="17" fill="#0c831f" font-size="16" font-weight="900" font-family="Arial, sans-serif">b</text></svg></span>`
      }
    };

    const pDef = platformDefs[key] || {
      name: key.charAt(0).toUpperCase() + key.slice(1),
      logoSvg: `<span style="font-size:20px;">🏪</span>`
    };

    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: var(--text-muted);">
        <div>Loading ${pDef.name} seller accounts...</div>
      </div>
    `;

    try {
      const filterParams = window.AppState ? window.AppState.getFilterParams() : { period: 'monthly' };
      const [overviewRes, accountsRes] = await Promise.all([
        API.dashboard.getOverview(filterParams).catch(() => ({ data: { allAccounts: [] } })),
        API.accounts.getAll().catch(() => ({ data: [] }))
      ]);

      const dbAccounts = (accountsRes && accountsRes.data) || [];
      const calculatedAccounts = (overviewRes && overviewRes.data && overviewRes.data.allAccounts) || [];

      const accountMap = new Map();
      for (const acc of calculatedAccounts) {
        const id = acc.accountId || acc.id;
        accountMap.set(id, { ...acc, id, accountId: id });
      }
      for (const dbAcc of dbAccounts) {
        const id = dbAcc.id || dbAcc.accountId;
        const existing = accountMap.get(id);
        if (existing) {
          existing.isActive = dbAcc.isActive !== false && dbAcc.connectionStatus !== 'disabled';
          existing.connectionStatus = dbAcc.connectionStatus || (existing.isActive ? 'connected' : 'disabled');
          existing.deactivatedAt = dbAcc.deactivatedAt || existing.deactivatedAt || null;
          existing.accountName = dbAcc.accountName || existing.accountName;
          existing.sellerId = dbAcc.sellerId || existing.sellerId;
          existing.marketplace = dbAcc.marketplace || existing.marketplace;
          existing.isCustom = !!dbAcc.isCustom;
        } else {
          accountMap.set(id, {
            id,
            accountId: id,
            accountName: dbAcc.accountName,
            sellerId: dbAcc.sellerId,
            marketplace: dbAcc.marketplace,
            connectionStatus: dbAcc.connectionStatus || 'connected',
            isActive: dbAcc.isActive !== false && dbAcc.connectionStatus !== 'disabled',
            deactivatedAt: dbAcc.deactivatedAt || null,
            isCustom: !!dbAcc.isCustom,
            grossSales: 0,
            netSales: 0,
            totalOrders: 0,
            cancelledOrders: 0,
            returnedOrders: 0,
            totalSettlements: 0,
            bankReceipts: 0,
            settlementPending: 0,
            lastSyncAt: null
          });
        }
      }

      const allAccounts = Array.from(accountMap.values());
      this.allAccountsData = allAccounts;
      const platformAccounts = allAccounts.filter(acc => acc && acc.marketplace && acc.marketplace.toLowerCase() === key);
      const fInr = (v) => API.formatInr(v);

      container.innerHTML = `
        <div style="background: #ffffff; border: 1px solid var(--border-color); border-top: 3px solid var(--primary); border-radius: var(--radius-md); padding: 28px 32px; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04); margin-bottom: 24px;">
          <div style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 18px; border-bottom: 1px solid var(--border-subtle); margin-bottom: 24px;">
            <div style="display: flex; align-items: center; gap: 16px;">
              <button id="btnBackToDashboard" style="display: inline-flex; align-items: center; gap: 6px; background: #ffffff; color: var(--text-main); border: 1.5px solid var(--border-color); padding: 8px 16px; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; transition: all 0.2s ease;" title="Return to Dashboard">
                <span style="color: #059669; font-weight: 700;">←</span> Back to Dashboard
              </button>
              <div>
                <h1 style="font-size: 20px; font-weight: 700; color: var(--text-main); margin: 0; display: flex; align-items: center; gap: 10px;">
                  ${pDef.logoSvg}
                  <span>${pDef.name} Accounts</span>
                </h1>
                <p style="font-size: 12.5px; color: var(--text-muted); margin: 3px 0 0 0;">
                  Dedicated seller accounts and sales performance for ${pDef.name}
                </p>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 10px;">
              <span style="display: inline-flex; align-items: center; gap: 6px; background: var(--primary-light); color: #059669; border: 1px solid var(--primary-border); padding: 4px 12px; border-radius: 20px; font-size: 12px; font-weight: 600;">
                ${platformAccounts.length} ${platformAccounts.length === 1 ? 'Account' : 'Accounts'}
              </span>
              <button class="btn-primary" id="btnOpenAddAccountModal" style="padding: 6px 12px; font-size: 12.5px;" ${window.isDemoMode ? 'disabled' : ''}>
                ➕ Add ${pDef.name} Account
              </button>
            </div>
          </div>

          ${platformAccounts.length === 0 ? `
            <div style="background: #f8fafc; border: 1.5px dashed var(--border-color); border-radius: 8px; padding: 48px 24px; text-align: center;">
              <div style="font-size: 38px; margin-bottom: 10px;">📭</div>
              <div style="font-size: 16px; font-weight: 700; color: var(--text-main); margin-bottom: 6px;">
                No accounts available
              </div>
              <div style="font-size: 13px; color: var(--text-muted); max-width: 440px; margin: 0 auto;">
                There are currently no connected seller accounts configured for ${pDef.name}.
              </div>
            </div>
          ` : `
            <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 18px;">
              ${platformAccounts.map(acc => {
                const isActive = acc.isActive !== false && acc.connectionStatus !== 'disabled';
                const accId = acc.accountId || acc.id;
                return `
                  <div style="background: #ffffff; border: 1px solid var(--border-color); border-left: 4px solid ${isActive ? '#10b981' : '#cbd5e1'}; border-radius: 8px; padding: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.04); display: flex; flex-direction: column; justify-content: space-between;">
                    <div>
                      <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 12px;">
                        <div>
                          <div style="font-size: 15px; font-weight: 700; color: var(--text-main); line-height: 1.3;">
                            ${escapeHtml(acc.accountName || 'Unnamed Account')}
                          </div>
                          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 4px;">
                            Seller ID: <code style="background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-size: 11px; color: var(--text-main); font-weight: 600;">${escapeHtml(acc.sellerId || acc.accountId || 'N/A')}</code>
                          </div>
                        </div>
                        <span style="font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 12px; background: ${isActive ? '#dcfce7' : '#f1f5f9'}; color: ${isActive ? '#166534' : '#64748b'}; border: 1px solid ${isActive ? '#86efac' : '#cbd5e1'}; text-transform: capitalize;">
                          ${isActive ? 'Active' : 'Deactivated'}
                        </span>
                      </div>

                      <div style="background: #f8fafc; border: 1px solid var(--border-subtle); border-radius: 6px; padding: 12px 14px; margin-top: 14px;">
                        <div style="font-size: 11px; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
                          Account Sales
                        </div>
                        <div style="font-size: 22px; font-weight: 800; color: #0f172a; letter-spacing: -0.5px;">
                          ${typeof acc.grossSales === 'number' ? fInr(acc.grossSales) : 'Sales data unavailable'}
                        </div>
                        ${typeof acc.netSales === 'number' && acc.netSales !== acc.grossSales ? `
                          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 4px;">
                            Net Sales: <strong style="color: #059669;">${fInr(acc.netSales)}</strong>
                          </div>
                        ` : ''}
                      </div>
                    </div>

                    <div style="margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--border-subtle);">
                      <div style="display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--text-dim); margin-bottom: 12px;">
                        <span>${typeof acc.totalOrders === 'number' ? `${acc.totalOrders} Orders` : 'Orders data unavailable'}</span>
                        <span style="font-size: 10.5px; color: var(--text-muted);">${acc.lastSyncAt ? `Synced: ${new Date(acc.lastSyncAt).toLocaleDateString('en-IN')}` : ''}</span>
                      </div>

                      <!-- Action Buttons on Card -->
                      <div class="account-actions-group" style="width: 100%; justify-content: flex-end;">
                        <button type="button" class="btn-account-action btn-action-edit" data-id="${accId}" title="Edit Account">
                          ✏️ Edit
                        </button>
                        ${isActive ? `
                          <button type="button" class="btn-account-action btn-action-deactivate" data-id="${accId}" title="Deactivate Account">
                            ⏸️ Deactivate
                          </button>
                        ` : `
                          <button type="button" class="btn-account-action btn-action-reactivate" data-id="${accId}" title="Reactivate Account">
                            ▶️ Reactivate
                          </button>
                        `}
                        <button type="button" class="btn-account-action btn-action-remove" data-id="${accId}" title="Remove Account">
                          🗑️ Remove
                        </button>
                      </div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      `;

      // Back to Dashboard button
      const backBtn = container.querySelector('#btnBackToDashboard');
      if (backBtn) {
        backBtn.addEventListener('click', () => {
          if (window.AppState) {
            window.AppState.setActiveView('dashboard');
          }
        });
      }

      this.bindEvents(container);
    } catch (err) {
      container.innerHTML = `
        <div style="padding: 24px;">
          <div style="margin-bottom: 16px;">
            <button id="btnBackToDashboardErr" style="background: #ffffff; color: var(--text-main); border: 1.5px solid var(--border-color); padding: 8px 16px; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer;">
              ← Back to Dashboard
            </button>
          </div>
          <div class="callout-box warning">Failed to load platform accounts: ${err.message}</div>
        </div>
      `;
      const errBack = container.querySelector('#btnBackToDashboardErr');
      if (errBack) {
        errBack.onclick = () => window.AppState.setActiveView('dashboard');
      }
    }
  }
};

window.AccountsView = AccountsView;
window.showAddAccountModal = (cb) => AccountsView.showAddAccountModal(cb);
