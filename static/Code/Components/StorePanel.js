(function () {
    'use strict';

    // Cart selections are SKU identifiers, never prices or entitlement grants.
    // The catalog supplied by Hugo is an authored preview, not a payment quote.
    function createCart(catalog) {
        const products = catalog.products;
        const items = new Set();
        function includes(parent, child, visited = new Set()) {
            if (visited.has(parent)) return false;
            visited.add(parent);
            return (products[parent].includes || []).some(id =>
                id === child || includes(id, child, visited));
        }
        return {
            items: () => [...items],
            has: sku => items.has(sku),
            total: () => [...items].reduce((sum, sku) => sum + products[sku].price, 0),
            clear: () => items.clear(),
            remove: sku => items.delete(sku),
            add(sku) {
                if (!Object.hasOwn(products, sku) || sku === 'companion' || products[sku].price <= 0) {
                    throw new Error('Not a purchasable Store SKU: ' + sku);
                }
                const containing = [...items].find(id => id === sku || includes(id, sku));
                if (containing) return {added: false, containing};
                for (const id of items) if (includes(sku, id)) items.delete(id);
                items.add(sku);
                return {added: true};
            }
        };
    }

    if (typeof module === 'object' && module.exports) {
        module.exports = {createCart};
    }
    if (typeof window === 'undefined' || window.CinterStorePanel) return;

    let panel, catalog, cart, backend = null, previousFocus, busy = false;
    let currentView = 'home';
    let detailSKU = null;
    const money = value => value === 0 ? 'Free' : '$' + value;
    const esc = value => String(value).replace(/[&<>"']/g, character =>
        ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
    const find = selector => panel.querySelector(selector);

    function fitStore() {
        if (!panel?.open) return;
        const surface = find('[data-store-surface]');
        if (!surface) return;
        // offset sizes are unscaled CSS pixels. Keep the authored layout intact
        // and fit all content, including the footer, into the current WebView.
        const viewport = window.visualViewport;
        const width = viewport?.width || window.innerWidth;
        const height = viewport?.height || window.innerHeight;
        const scale = Math.min(1, Math.max(1, width - 36) / Math.max(1, surface.offsetWidth),
            Math.max(1, height - 36) / Math.max(1, surface.offsetHeight));
        const value = String(Math.floor(scale * 1000) / 1000 || scale);
        if (panel.style.getPropertyValue('--store-scale') !== value) panel.style.setProperty('--store-scale', value);
    }

    function initialize() {
        if (panel) return true;
        panel = document.querySelector('[data-store-panel]');
        if (!panel) return false;
        catalog = JSON.parse(panel.dataset.storeCatalog);
        window.addEventListener('resize', fitStore);
        window.visualViewport?.addEventListener('resize', fitStore);
        if (typeof ResizeObserver === 'function') {
            const observer = new ResizeObserver(fitStore);
            observer.observe(find('[data-store-surface]'));
        }
        cart = createCart(catalog);
        panel.addEventListener('click', handlePanelClick);
        panel.addEventListener('cancel', event => {
            if (currentView !== 'home') {
                event.preventDefault();
                showHome();
            }
        });
        panel.addEventListener('close', () => {
            document.body.removeAttribute('data-store-panel-open');
            if (previousFocus?.isConnected) previousFocus.focus();
            previousFocus = null;
        });
        window.addEventListener('cinterforge-account-changed', () => {
            updateMode();
            updateOwnership();
            updateCart();
            if (!busy && panel.open && currentView === 'cart') showCart();
        });
        updateCart();
        updateMode();
        updateOwnership();
        return true;
    }

    function notify(message) {
        find('[data-store-status]').textContent = message;
    }

    const testMode = () => window.CINTERFORGE_DESKTOP_HOST === true && window.Cinter?.gDesktopEntitlementTest === true;
    const sandboxMode = () => window.CINTERFORGE_PRIVATE_STAGING === true &&
        window.CINTERFORGE_DESKTOP_HOST !== true && window.Cinter?.Accounts?.state?.status === 'authenticated' &&
        window.Cinter.Accounts.state.account?.stripe_sandbox_checkout === true;

    const pendingCheckout = () => sandboxMode() ? window.Cinter.Accounts.state.account.stripe_sandbox_pending : null;
    const stagingBrowser = () => window.CINTERFORGE_PRIVATE_STAGING === true && window.CINTERFORGE_DESKTOP_HOST !== true;

    function updateMode() {
        if (!panel) return;
        find('[data-store-mode]').textContent = testMode() ? 'ENTITLEMENT TEST · No payment · Test grants only' : sandboxMode()
            ? 'Stripe sandbox · Test payments · Staging licenses only' : stagingBrowser()
            ? 'Stripe sandbox checkout unavailable' : backend
            ? 'Preview prices · final price confirmed by checkout'
            : 'Purchasing unavailable · browse products and ownership';
    }

    // The account authority already expands bundle ownership. Do not infer
    // licenses from prices, the cart, installation state or developer access.
    function isOwned(sku) {
        const state = window.Cinter?.Accounts?.state;
        return !testMode() && state?.status === 'authenticated' &&
            state.account?.owned_skus?.includes(sku) === true;
    }

    function updateOwnership() {
        if (!panel) return;
        for (const button of panel.querySelectorAll('[data-store-home] [data-store-product]')) {
            const owned = isOwned(button.dataset.storeProduct);
            const indicator = button.querySelector('[data-store-ownership]');
            const unowned = button.querySelector('[data-store-unowned]');
            if (indicator) indicator.hidden = !owned;
            if (unowned) unowned.hidden = owned;
        }
        if (busy) return;
        let removed = false;
        for (const sku of cart.items()) {
            if (isOwned(sku)) { cart.remove(sku); removed = true; }
        }
        if (removed) {
            updateCart();
            notify('Already-owned products removed from cart.');
        }
        if (panel.open && currentView === 'cart' && removed) showCart();
        if (currentView === 'detail' && detailSKU) {
            const button = find('[data-store-add]');
            if (button && catalog.products[detailSKU].price > 0) {
                button.disabled = isOwned(detailSKU);
                button.textContent = isOwned(detailSKU) ? 'Owned' : cart.has(detailSKU) ? 'View cart' : 'Add to cart';
            }
        }
    }

    function updateCart() {
        const count = cart.items().length;
        find('[data-store-count]').textContent = '(' + count + ')';
        find('[data-store-total]').textContent = count
            ? `${count} item${count === 1 ? '' : 's'} · ${money(cart.total())} ${sandboxMode() ? 'sandbox' : 'preview'} total`
            : 'Cart is empty';
    }

    let distributionRequest = 0;
    async function refreshTerminalDistribution() {
        if (window.CINTERFORGE_DESKTOP_HOST !== true) return;
        const status = find('[data-store-terminal-status]');
        if (!status) return;
        const request = ++distributionRequest;
        const links = [...panel.querySelectorAll('[data-store-terminal-platform]')];
        status.hidden = false;
        status.removeAttribute('data-update');
        status.textContent = 'Checking published Terminal builds…';
        for (const link of links) {
            link.setAttribute('aria-disabled', 'true');
            link.removeAttribute('data-installed');
        }
        try {
            const response = await fetch('/api/terminal/distribution', {cache: 'no-store'});
            if (!response.ok) throw new Error('Distribution service unavailable');
            const result = await response.json();
            if (request !== distributionRequest) return;
            find('[data-store-terminal-channel]').textContent = result.channel === 'beta' ? 'Staging builds' : 'Production builds';
            for (const link of links) {
                const platform = link.dataset.storeTerminalPlatform;
                link.href = result.downloads[platform];
                link.removeAttribute('aria-disabled');
                if (platform === result.platform) link.dataset.installed = 'true';
            }
            status.dataset.update = result.update;
            status.textContent = result.message;
        } catch (error) {
            if (request === distributionRequest) status.textContent = 'Unable to check the Terminal distribution. Reopen Store to retry.';
        }
    }

    function open(trigger) {
        if (!initialize()) return false;
        if (panel.open) return true;
        updateOwnership();
        void window.Cinter?.Accounts?.refresh();
        const active = trigger?.nodeType === 1 ? trigger : document.activeElement;
        // A menu item becomes hidden when its popover closes. Return to the
        // actual profile trigger instead of leaving focus on a hidden item.
        previousFocus = active?.closest('[data-popover="dropdown"]')?.querySelector('[data-role="trigger"]') || active;
        window.CinterPopoverDropdown?.closeAll?.();
        if (typeof window.playSound === 'function') window.playSound('Woom02b');
        showHome(false);
        panel.showModal();
        void refreshTerminalDistribution();
        fitStore();
        document.body.setAttribute('data-store-panel-open', 'true');
        find('[data-store-action="close"]').focus();
        return true;
    }

    function close() {
        if (panel?.open) panel.close();
    }

    function showHome(focus = true) {
        currentView = 'home';
        detailSKU = null;
        find('[data-store-home]').hidden = false;
        find('[data-store-view]').hidden = true;
        find('[data-store-action="home"]').hidden = true;
        find('[data-store-scroll]').scrollTop = 0;
        if (focus) find('[data-store-action="cart"]').focus();
    }

    function showView(view, title, html) {
        currentView = view;
        find('[data-store-home]').hidden = true;
        find('[data-store-view]').hidden = false;
        find('[data-store-action="home"]').hidden = false;
        find('#store-view-title').textContent = title;
        find('[data-store-view-content]').innerHTML = html;
        find('[data-store-scroll]').scrollTop = 0;
        if (panel.open) find('#store-view-title').focus();
    }

    function detail(sku) {
        const p = catalog.products[sku];
        if (!Object.hasOwn(catalog.products, sku)) return;
        if (sku === 'terminal' && find('[data-store-terminal]')) {
            showHome(false);
            find('[data-store-terminal-platform]')?.focus();
            return;
        }
        if (sku === 'companion') {
            showHome(false);
            find('[data-store-family="companion"] a')?.focus();
            return;
        }
        detailSKU = sku;
        const features = p.includes
            ? p.includes.filter(id => sku !== 'studio' || catalog.families.includes(id)).map(id => catalog.products[id].name)
            : (p.features || []);
        showView('detail', p.name, `
            <div data-store-detail>
                <img src="./${esc(p.image)}" alt="">
                <div><h3>${money(p.price)}</h3><p>${esc(p.desc)}</p>
                    <ul>${features.map(value => `<li>${esc(value)}</li>`).join('')}</ul>
                    ${p.note ? `<p>${esc(p.note)}</p>` : ''}
                </div>
            </div>
            <div data-store-view-actions>
                <button type="button" data-store-action="home">Continue browsing</button>
                <button type="button" data-store-add="${esc(sku)}" ${busy || isOwned(sku) ? 'disabled' : ''}>${p.price === 0 ? (backend?.getTerminal ? 'Get Terminal' : 'Preview Terminal acquisition') : isOwned(sku) ? 'Owned' : cart.has(sku) ? 'View cart' : 'Add to cart'}</button>
            </div>`);
    }

    function showCart() {
        const items = cart.items();
        const pending = pendingCheckout();
        const canPay = !busy && (testMode() || (stagingBrowser()
            ? sandboxMode() && items.length === 1 && (!pending || pending.sku === items[0])
            : Boolean(backend?.checkout)));
        showView('cart', 'Your cart', `
            ${items.length ? items.map(sku => `<div data-store-cart-line>
                <span><strong>${esc(catalog.products[sku].name)}</strong><br><button type="button" data-store-remove="${esc(sku)}" ${busy ? 'disabled' : ''}>Remove</button></span>
                <strong>${money(catalog.products[sku].price)}</strong></div>`).join('') : '<p>Your cart is empty.</p>'}
            <div data-store-cart-line><strong>${sandboxMode() ? 'Sandbox total' : 'Preview total'}</strong><strong>${money(cart.total())}</strong></div>
            <p>${testMode() ? 'Test checkout only. The local development owner grants test licenses; no real payment or account changes.' : sandboxMode() ? 'Stripe sandbox only. Select one Pack or Collection per checkout. Existing partial ownership is not credited against bundle prices. Staging licenses appear after verified payment.' : stagingBrowser() ? 'Stripe sandbox checkout is not available for this account.' : backend?.checkout ? 'The commerce service confirms final prices and eligibility. Entitlements are granted only by the server.' : 'Purchasing is not available in this environment. No payment or entitlement changes.'}</p>
            ${pending ? `<p>Pending checkout: ${esc(catalog.products[pending.sku]?.name || pending.sku)}. Resume this item or cancel the unpaid checkout before selecting another product.</p>` : ''}
            <div data-store-view-actions>
                <button type="button" data-store-action="home">Continue browsing</button>
                ${pending ? `<button type="button" data-store-action="resume-checkout" ${busy ? 'disabled' : ''}>Resume checkout</button>` : ''}
                ${pending?.can_cancel ? `<button type="button" data-store-action="cancel-checkout" ${busy ? 'disabled' : ''}>Cancel unpaid checkout</button>` : ''}
                ${items.length ? `<button type="button" data-store-action="checkout" ${!canPay ? 'disabled' : ''}>${busy ? 'Processing…' : testMode() ? 'Test checkout' : sandboxMode() ? 'Stripe test checkout' : backend?.checkout ? 'Continue to checkout' : 'Checkout unavailable'}</button>` : ''}
            </div>`);
    }

    function compare() {
        showView('compare', `Compare all ${catalog.order.length} products`, `
            <table data-store-table><thead><tr><th>Product</th><th>Price</th><th>Includes / role</th></tr></thead><tbody>
            ${catalog.order.map(sku => {
                const p = catalog.products[sku];
                const role = sku === 'studio' ? 'All six capabilities + three Packs' : p.includes
                    ? p.includes.map(id => catalog.products[id].name).join(' + ') : p.desc;
                const action = sku === 'companion'
                    ? (p.app_store_url ? `<a data-store-app-store href="${esc(p.app_store_url)}" target="_blank" rel="noopener noreferrer">${esc(p.name)}</a>` : `${esc(p.name)} · App Store listing coming soon`)
                    : `<button type="button" data-store-product="${esc(sku)}">${esc(p.name)}</button>`;
                return `<tr><td>${action}</td><td>${money(p.price)}</td><td>${esc(role)}</td></tr>`;
            }).join('')}
            </tbody></table><p>Companion is purchased only through the Apple App Store.</p>`);
    }

    function demoEvent(detail) {
        panel.dispatchEvent(new CustomEvent('cinterforge:store-action', {bubbles: true, detail}));
    }

    // The future commerce owner supplies this adapter using its existing
    // account/session transport. It receives only SKUs; it owns authentication,
    // order creation, authoritative pricing and the hosted checkout handoff.
    // A resolved adapter call is not proof of payment or ownership.
    async function invokeBackend(method, request) {
        if (busy) return;
        busy = true;
        const activeBackend = backend;
        for (const button of panel.querySelectorAll('[data-store-add], [data-store-remove], [data-store-action="checkout"]')) button.disabled = true;
        notify('Contacting the commerce service…');
        try {
            const result = await activeBackend[method](request);
            notify(typeof result?.message === 'string' ? result.message : 'Request sent to the commerce service.');
        } catch (error) {
            console.error('[Store] ' + method + ' failed', error);
            notify('Store request failed: ' + (error?.message || String(error)));
        } finally {
            busy = false;
            for (const button of panel.querySelectorAll('[data-store-add], [data-store-remove], [data-store-action="checkout"]')) button.disabled = false;
            updateOwnership();
            if (panel.open && currentView === 'cart') showCart();
        }
    }

    function add(sku) {
        if (busy || !Object.hasOwn(catalog.products, sku) || sku === 'companion' || isOwned(sku)) return;
        if (catalog.products[sku].price === 0) {
            if (backend?.getTerminal) return invokeBackend('getTerminal', {sku});
            demoEvent({action: 'get', sku, demo: true});
            showHome();
            notify('Terminal acquisition is simulated in this preview.');
            return;
        }
        const result = cart.add(sku);
        if (!result.added && result.containing !== sku) {
            notify(`${catalog.products[sku].name} is already included in ${catalog.products[result.containing].name}.`);
        } else notify('');
        updateCart();
        showCart();
    }

    async function checkout() {
        if (busy) return;
        updateOwnership();
        if (!cart.items().length) return;
        if (testMode()) {
            busy = true;
            showCart();
            try {
                const response = await fetch('/api/dev/entitlements', {
                    method: 'POST', credentials: 'same-origin',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({action: 'checkout', skus: cart.items()})
                });
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || 'Test checkout failed');
                window.Cinter.ApplyDevelopmentEntitlements(result);
                cart.clear();
                updateCart();
                showView('demo-complete', 'Test checkout complete', '<p>Test licenses granted. No payment or real account changes.</p><div data-store-view-actions><button type="button" data-store-action="home">Return to Store</button></div>');
                notify('');
            } catch (error) {
                notify('Test checkout failed: ' + error.message);
            } finally {
                busy = false;
                if (currentView === 'cart') showCart();
            }
            return;
        }
        if (stagingBrowser() && !sandboxMode()) return;
        if (sandboxMode()) {
            if (cart.items().length !== 1 || (pendingCheckout() && pendingCheckout().sku !== cart.items()[0])) return;
            busy = true;
            showCart();
            notify('Opening Stripe sandbox checkout…');
            try {
                const account = window.Cinter.Accounts.state.account;
                const result = await window.Cinter.Accounts.request('/api/v1/commerce/checkout',
                    {sku: cart.items()[0]}, account.csrf_token);
                const url = new URL(result.url);
                if (url.origin !== 'https://checkout.stripe.com' || url.username || url.password) {
                    throw new Error('Invalid Stripe checkout URL');
                }
                // No entitlement mutation here; normal account refresh is the
                // sole owner of the Store's purchased-license presentation.
                window.location.assign(url.href);
            } catch (error) {
                notify('Stripe checkout failed: ' + error.message);
                await window.Cinter.Accounts.refresh({fresh:true});
            } finally {
                busy = false;
                if (panel.open && currentView === 'cart') showCart();
            }
            return;
        }
        if (backend?.checkout) return invokeBackend('checkout', {skus: cart.items()});
        // Real Store sessions never simulate a completed purchase. Preserve the cart.
        notify('Checkout is unavailable. No payment or entitlement changes.');
    }

    async function cancelCheckout() {
        const pending = pendingCheckout();
        if (busy || !pending?.can_cancel) return;
        busy = true;
        showCart();
        try {
            await window.Cinter.Accounts.request('/api/v1/commerce/cancel',
                {order_id:pending.id}, window.Cinter.Accounts.state.account.csrf_token);
            notify('Unpaid Stripe checkout cancelled.');
        } catch (error) {
            notify('Unable to cancel checkout: ' + error.message);
        } finally {
            await window.Cinter.Accounts.refresh({fresh:true});
            busy = false;
            if (panel.open) showCart();
        }
    }

    function handlePanelClick(event) {
        if (event.target === panel) {
            // Native dialog backdrop clicks target the dialog itself.
            const rect = panel.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
            return;
        }
        const download = event.target.closest('[data-store-terminal-platform]');
        if (download && window.CINTERFORGE_DESKTOP_HOST === true) {
            event.preventDefault();
            if (download.getAttribute('aria-disabled') === 'true') return;
            fetch('/api/terminal/distribution/download/' + download.dataset.storeTerminalPlatform, {method: 'POST'})
                .then(response => { if (!response.ok) throw new Error('Download could not be opened'); })
                .catch(error => notify(error.message));
            return;
        }
        const button = event.target.closest('button');
        if (!button || !panel.contains(button) || button.disabled) return;
        const d = button.dataset;
        if (d.storeProduct) detail(d.storeProduct);
        else if (d.storeAdd) add(d.storeAdd);
        else if (d.storeRemove && !busy) {
            cart.remove(d.storeRemove);
            updateCart();
            notify('');
            showCart();
        } else switch (d.storeAction) {
            case 'close': close(); break;
            case 'home': showHome(); break;
            case 'cart': showCart(); break;
            case 'compare': compare(); break;
            case 'checkout': checkout(); break;
            case 'resume-checkout': {
                const pending = pendingCheckout();
                if (pending && !busy && Object.hasOwn(catalog.products,pending.sku)) {
                    cart.clear(); cart.add(pending.sku); updateCart(); checkout();
                }
                break;
            }
            case 'cancel-checkout': cancelCheckout(); break;
        }
    }

    document.addEventListener('click', event => {
        const trigger = event.target.closest?.('[data-action="open-store-panel"]');
        if (!trigger || trigger.closest('[data-popover="dropdown"]')) return;
        event.preventDefault();
        open(trigger);
    });

    // Returning from Stripe is not a payment receipt. Display current server
    // ownership and continue the normal account refresh, regardless of return.
    function reopenAfterCheckout() {
        if (window.CINTERFORGE_PRIVATE_STAGING !== true || new URLSearchParams(window.location.search).get('store') !== '1' ||
                window.Cinter?.Accounts?.state?.status !== 'authenticated' || !document.querySelector('[data-store-panel]')) return;
        const clean = new URL(window.location.href);
        clean.searchParams.delete('store');
        window.history.replaceState(window.history.state, '', clean);
        open();
        if (pendingCheckout()) showCart();
        notify('Stripe return received. Licenses update when UCReg verifies payment.');
        window.removeEventListener('cinterforge-account-changed', reopenAfterCheckout);
    }
    window.addEventListener('cinterforge-account-changed', reopenAfterCheckout);
    window.addEventListener('load', reopenAfterCheckout, {once: true});
    window.CinterStorePanel = {
        open,
        close,
        refreshTestMode() {
            updateMode();
            updateOwnership();
            if (!busy && panel?.open && currentView === 'cart') showCart();
        },
        setBackend(adapter) {
            if (busy) throw new Error('Cannot change Store backend during a request');
            if (adapter !== null && (!adapter || typeof adapter.checkout !== 'function' || typeof adapter.getTerminal !== 'function')) {
                throw new Error('Store backend requires checkout and getTerminal handlers');
            }
            backend = adapter;
            updateMode();
            if (panel?.open) showHome();
        }
    };
})();
