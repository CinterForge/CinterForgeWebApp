// Account management belongs to the global Settings overlay, not UCReg.
// The shared Cinter.Accounts object remains the only browser session authority.
function AccountSettings(gCinter, root, panel) {
    this.gCinter = gCinter;
    this.root = root;
    this.panel = panel;
    this.section = 'account-federation';
    // A fragment stays out of HTTP requests and preview crawlers. The existing
    // login flow consumes the invitation only after verified enrollment.
    this.stagingInvitation = '';
    if (window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true) {
        try { this.stagingInvitation = sessionStorage.getItem('Cinter.Account.Invitation') || ''; } catch (_) {}
        if (!/^[0-9a-f]{64}$/.test(this.stagingInvitation)) this.stagingInvitation = '';
    }
    if (this.gCinter.Accounts.state.account) this.storeInvitation('');
    this.captureStagingInvitation();
    this.bind(root);
}
AccountSettings.prototype.captureStagingInvitation = function () {
    if (window.CINTERFORGE_PRIVATE_STAGING !== true && window.CINTERFORGE_PUBLIC_PRODUCTION !== true) return false;
    const match = /^#invite=([0-9a-f]{64})$/.exec(window.location.hash);
    if (!match) return false;
    // A signed-in account must never consume an invitation for another tester.
    this.storeInvitation(this.gCinter.Accounts.state.account ? '' : match[1]);
    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState(window.history.state, '', url.href);
    return true;
};
AccountSettings.prototype.storeInvitation = function (code) {
    this.stagingInvitation = code;
    if (window.CINTERFORGE_PRIVATE_STAGING !== true && window.CINTERFORGE_PUBLIC_PRODUCTION !== true) return;
    try {
        if (code) sessionStorage.setItem('Cinter.Account.Invitation',code);
        else sessionStorage.removeItem('Cinter.Account.Invitation');
    } catch (_) {}
};
AccountSettings.prototype.hostedEnvironment = function (account = this.gCinter.Accounts.state.account) {
    if (window.CINTERFORGE_PUBLIC_PRODUCTION === true) return 'production';
    if (window.CINTERFORGE_PRIVATE_STAGING === true) return 'staging';
    if (window.CINTERFORGE_DESKTOP_HOST === true && ['production','staging'].includes(account?.account_environment)) return account.account_environment;
    return '';
};
AccountSettings.prototype.signupNote = function () {
    return this.hostedEnvironment() === 'production' ? 'Create your CinterForge account using your invitation.' : 'Create your CinterForge account. Staging access is approved separately.';
};
AccountSettings.prototype.isSignup = function (state) {
    return (window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true) && !state.account && /^[0-9a-f]{64}$/.test(this.stagingInvitation);
};
AccountSettings.prototype.isVisible = function () {
    return this.root.isConnected && !this.root.hidden && !this.panel.hidden;
};
AccountSettings.prototype.renderSection = function (root, state) {
    const authenticated = state.status === 'authenticated';
    const admin = authenticated && state.account.role === 'admin';
    const usersNav = this.panel.querySelector('[data-settings-nav-item][data-section="account-users"]');
    usersNav.hidden = authenticated && !admin;
    if (authenticated && !admin && this.section === 'account-users' && !root.hidden) {
        this.section = 'account-federation';
        this.panel.querySelectorAll('[data-settings-nav-item]').forEach(item => {
            if (item.dataset.section === this.section) item.setAttribute('aria-current', 'page');
            else item.removeAttribute('aria-current');
        });
    }
    root.querySelector('[data-ucreg-signin-layout]').hidden = state.status === 'staging-pending' || (authenticated && this.section !== 'account-federation');
    const passwordSection = authenticated && this.section === 'account-password';
    const providerOnly = authenticated && state.account.password_configured === false;
    root.querySelector('[data-ucreg-password]').hidden = !passwordSection || providerOnly;
    const passwordNotice = root.querySelector('[data-ucreg-provider-password-notice]');
    if (passwordNotice) passwordNotice.hidden = !passwordSection || !providerOnly;
    root.querySelector('[data-ucreg-owned]').hidden = !authenticated || this.section !== 'account-licenses';
    root.querySelector('[data-ucreg-users]').hidden = !admin || this.section !== 'account-users';
};
AccountSettings.prototype.loadUsersIfSelected = async function (root) {
    const account = this.ucRegSession;
    if (!this.isVisible() || this.section !== 'account-users' || account?.role !== 'admin') return;
    try { await this.RefreshUCRegUsers(root); }
    catch (error) {
        if (this.ucRegSession === account && this.isVisible()) root.querySelector('[data-ucreg-user-status]').textContent = error.message;
    }
};
AccountSettings.prototype.activate = function (section, entering) {
    const enteringFederation = section === 'account-federation' && this.section !== section;
    this.section = section;
    const state = this.gCinter.Accounts.state;
    const invitation = this.captureStagingInvitation();
    if (entering || invitation || this.renderedState !== state) {
        this.renderedState = state;
        void this.RenderUCRegAccountState(this.root, state);
        // Refresh on entry, not on every left-nav click. A pending native claim
        // is owned by this controller, independent of the selected section.
        void this.gCinter.Accounts.refresh();
    } else {
        this.renderSection(this.root, state);
        void this.loadUsersIfSelected(this.root);
        if (enteringFederation) void this.gCinter.Accounts.refresh();
    }
};
AccountSettings.prototype.bind = function (root) {
    const form = root.querySelector('[data-ucreg-login]');
    const signout = root.querySelector('[data-ucreg-logout]');
    const invitationInput = root.querySelector('[data-ucreg-staging-invitation] input');
    invitationInput?.addEventListener('input', () => {
        this.storeInvitation(invitationInput.value);
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (this.ucRegAuthorization) {
            root.querySelector('[data-ucreg-account-status]').textContent = 'Complete or cancel the current service authorization first.';
            return;
        }
        const button = form.querySelector('button');
        if (button.disabled || this.gCinter.Accounts.changing) return;
        const signup = this.isSignup(this.gCinter.Accounts.state);
        const confirmation = form.elements.confirm_password;
        button.disabled = true;
        try {
            if (signup) {
                if (form.elements.password.value !== confirmation.value) throw new Error('Passwords do not match.');
                await this.gCinter.Accounts.signup(form.elements.email.value, form.elements.password.value, this.stagingInvitation);
            } else {
                await this.gCinter.Accounts.login(form.elements.email.value, form.elements.password.value);
            }
            form.elements.password.value = '';
            if (confirmation) confirmation.value = '';
        } catch (error) {
            root.querySelector('[data-ucreg-account-status]').textContent = error.message;
        } finally { button.disabled = false; }
    });
    root.querySelector('[data-ucreg-retry-account]').addEventListener('click', () => this.RefreshUCRegAccount(root, true));
    root.querySelector('[data-ucreg-check-staging]')?.addEventListener('click', () => this.RefreshUCRegAccount(root, true));
    root.querySelector('[data-ucreg-use-existing]')?.addEventListener('click', () => {
        this.storeInvitation('');
        void this.RenderUCRegAccountState(root, this.gCinter.Accounts.state);
    });
    // Back/forward cache can restore disabled provider controls from a navigation
    // abandoned at the provider. Rebuild the same controls, preserving the invite.
    window.addEventListener('pageshow', () => {
        if (this.isVisible() && window.CINTERFORGE_DESKTOP_HOST !== true && window.CINTERFORGE_PRIVATE_STAGING === true) {
            void this.RenderUCRegAccountState(root, this.gCinter.Accounts.state);
        }
    });
    signout.addEventListener('click', async () => {
        if (this.ucRegAuthorization) {
            root.querySelector('[data-ucreg-account-status]').textContent = 'Complete or cancel the current service authorization first.';
            return;
        }
        try {
            await this.gCinter.Accounts.logout();
            this.ucRegSession = null;
        } catch (error) { root.querySelector('[data-ucreg-account-status]').textContent = error.message; }
    });
    const passwordForm = root.querySelector('[data-ucreg-password]');
    if (passwordForm) passwordForm.addEventListener('submit', async event => {
        event.preventDefault();
        const account = this.ucRegSession;
        if (!account) return;
        const button = passwordForm.querySelector('button');
        button.disabled = true;
        try {
            await this.UCRegRequest('/api/v1/auth/password', {
                current_password: passwordForm.elements.current_password.value,
                new_password: passwordForm.elements.new_password.value
            }, account.csrf_token);
            passwordForm.reset();
            await this.RefreshUCRegAccount(root, true);
            root.querySelector('[data-ucreg-account-status]').textContent = 'Password changed. Sign in again.';
        } catch (error) { root.querySelector('[data-ucreg-account-status]').textContent = error.message; }
        finally { button.disabled = false; }
    });
    const userForm = root.querySelector('[data-ucreg-create-user]');
    userForm.addEventListener('submit', async event => {
        event.preventDefault();
        const status = root.querySelector('[data-ucreg-user-status]');
        if (this.ucRegSession?.role !== 'admin') return;
        const button = userForm.querySelector('button');
        button.disabled = true;
        try {
            await this.UCRegRequest('/api/v1/admin/users', {action: 'create', email: userForm.elements.email.value,
                password: userForm.elements.password.value, role: userForm.elements.role.value, is_active: 1}, this.ucRegSession.csrf_token);
            userForm.reset();
            status.textContent = 'User created.';
            await this.RefreshUCRegUsers(root);
        } catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
    });
    root.querySelector('[data-ucreg-refresh-account]').addEventListener('click', () => this.RefreshUCRegAccount(root, true));
    const licenseForm = root.querySelector('[data-ucreg-license-form]');
    licenseForm.addEventListener('submit', async event => {
        event.preventDefault();
        const status = root.querySelector('[data-ucreg-license-status]');
        const action = event.submitter?.value;
        if (!['grant', 'revoke'].includes(action) || !this.ucRegSession || !this.ucRegLicenseUser) return;
        const selected = this.ucRegLicenseUser;
        const session = this.ucRegSession;
        const buttons = Array.from(licenseForm.querySelectorAll('button'));
        buttons.forEach(button => { button.disabled = true; });
        try {
            const result = await this.UCRegRequest('/api/v1/admin/licenses', {
                action, id: selected.id, sku: licenseForm.elements.sku.value,
                reason: licenseForm.elements.reason.value
            }, session.csrf_token);
            if (root.isConnected && this.ucRegSession?.csrf_token === session.csrf_token && this.ucRegLicenseUser === selected) {
                this.RenderUCRegLicenses(root, result);
                status.textContent = result.changed ? 'License updated.' : 'No change to manual grants.';
                licenseForm.elements.reason.value = '';
            }
            // Even if navigation closed the admin panel, refresh the same
            // authenticated session after its own grant/revoke commits.
            if (selected.id === session.id && this.gCinter.Accounts.state.account?.csrf_token === session.csrf_token) {
                await this.gCinter.Accounts.refresh({fresh: true});
            }
        } catch (error) { if (this.ucRegLicenseUser === selected) status.textContent = error.message; }
        finally { buttons.forEach(button => { button.disabled = false; }); }
    });
    const recoveryForm = root.querySelector('[data-ucreg-recovery]');
    if (recoveryForm) recoveryForm.addEventListener('submit', async event => {
        event.preventDefault();
        const selected = this.ucRegLicenseUser, account = this.ucRegSession;
        if (!selected || account?.role !== 'admin') return;
        const button = recoveryForm.querySelector('button'), status = recoveryForm.querySelector('[data-ucreg-recovery-status]');
        button.disabled = true;
        try {
            const result = await this.UCRegRequest('/api/v1/admin/recovery', {
                id:selected.id,current_password:recoveryForm.elements.current_password.value,
                new_password:recoveryForm.elements.new_password.value,reason:recoveryForm.elements.reason.value,
                ...(!selected.email ? {email:recoveryForm.elements.email.value} : {})
            },account.csrf_token);
            recoveryForm.reset();
            status.textContent = 'Account recovered. Removed ' + result.identities_revoked + ' linked identities.';
            if (selected.id === account.id) await this.RefreshUCRegAccount(root, true);
        } catch(error) { status.textContent = error.message; }
        finally { button.disabled = false; }
    });
    window.addEventListener('cinterforge-account-changed', () => {
        if (!root.isConnected) return;
        const state = this.gCinter.Accounts.state;
        // Never retain old admin content or pending credential state after a
        // session change. Re-render on the next open when the overlay is hidden.
        if (!this.isVisible()) {
            this.renderedState = null;
            this.ucRegSession = null;
            this.ucRegLicenseUser = null;
            this.ClearStagingInvitationLink(root);
            if (state.account) this.storeInvitation('');
            root.querySelector('[data-ucreg-user-rows]').replaceChildren();
            root.querySelector('[data-ucreg-license-history]').replaceChildren();
            root.querySelector('[data-ucreg-license-summary]').textContent = '';
            root.querySelector('[data-ucreg-license-panel]').hidden = true;
            root.querySelectorAll('input[type=password]').forEach(input => { input.value = ''; });
            this.renderSection(root, state);
            return;
        }
        this.renderedState = state;
        void this.RenderUCRegAccountState(root, state);
    });
};
AccountSettings.prototype.UCRegRequest = function (path, body, csrf) {
    return this.gCinter.Accounts.request(path, body, csrf);
};

AccountSettings.prototype.RefreshUCRegAccount = async function (root, fresh = false) {
    const before = this.renderedState;
    await this.gCinter.Accounts.refresh({fresh});
    if (root.isConnected && this.isVisible()) {
        const state = this.gCinter.Accounts.state;
        // A changed snapshot was already rendered by the shared account event.
        if (this.renderedState === state && before !== state) return;
        this.renderedState = state;
        await this.RenderUCRegAccountState(root, state);
    }
};

AccountSettings.prototype.RenderUCRegAccountState = async function (root, state) {
    if (!root.isConnected) return;
    const status = root.querySelector('[data-ucreg-account-status]');
    const form = root.querySelector('[data-ucreg-login]');
    const logout = root.querySelector('[data-ucreg-logout]');
    const users = root.querySelector('[data-ucreg-users]');
    form.hidden = logout.hidden = users.hidden = true;
    root.querySelector('[data-ucreg-retry-account]').hidden = state.status !== 'offline';
    if (state.account) this.storeInvitation('');
    const signup = this.isSignup(state);
    const confirmation = form.elements.confirm_password;
    form.querySelector('[data-ucreg-email-heading]').textContent = signup ? 'Create account with email' : 'Sign in with email';
    form.querySelector('button').textContent = signup ? 'Create account' : 'Sign in';
    form.querySelector('[data-ucreg-email-note]').textContent = signup ? this.signupNote() : 'Use your existing CinterForge account. Connect external services after signing in.';
    form.elements.password.autocomplete = signup ? 'new-password' : 'current-password';
    form.elements.password.minLength = signup ? 12 : 1;
    form.elements.password.maxLength = 1024;
    confirmation.disabled = !signup;
    confirmation.required = signup;
    confirmation.minLength = 12;
    confirmation.maxLength = 1024;
    confirmation.closest('label').hidden = !signup;
    if (!signup) confirmation.value = '';
    const pending = state.status === 'staging-pending';
    const pendingPanel = root.querySelector('[data-ucreg-staging-pending]');
    if (pendingPanel) {
        pendingPanel.hidden = !pending;
        const production = this.hostedEnvironment(state.account) === 'production';
        pendingPanel.querySelector('p').textContent = production ? 'Your account access is unavailable. Contact CinterForge.' : 'Your CinterForge account is ready. Staging access requires separate administrator approval.';
        pendingPanel.querySelector('[data-ucreg-check-staging]').textContent = production ? 'Check account access' : 'Check staging access';
    }
    const existingButton = root.querySelector('[data-ucreg-use-existing]');
    if (existingButton) existingButton.hidden = !signup;
    root.querySelector('[data-ucreg-account-heading]').textContent = pending ? (this.hostedEnvironment(state.account) === 'production' ? 'Account access unavailable' : 'Staging access awaiting approval') : state.status === 'authenticated' ? (state.account.role === 'admin' ? 'Admin Console' : 'Your CinterForge account') : signup ? 'Sign Up' : window.CINTERFORGE_PRIVATE_STAGING === true ? 'Sign In' : 'Sign in to CinterForge';
    root.querySelector('[data-ucreg-owned]').hidden = true;
    root.querySelector('[data-ucreg-license-panel]').hidden = true;
    root.querySelector('[data-ucreg-user-rows]').replaceChildren();
    root.querySelector('[data-ucreg-license-history]').replaceChildren();
    root.querySelector('[data-ucreg-license-summary]').textContent = '';
    this.ucRegLicenseUser = null;
    this.ucRegSession = state.account || null;
    const passwordForm = root.querySelector('[data-ucreg-password]');
    if (passwordForm) passwordForm.reset();
    root.querySelector('[data-ucreg-create-user]').reset();
    const stagingAdmin = root.querySelector('[data-ucreg-staging-admin]');
    if (stagingAdmin) {
        stagingAdmin.hidden = true;
        this.ClearStagingInvitationLink(root);
        stagingAdmin.querySelector('[data-ucreg-invite-label]').value = '';
        stagingAdmin.querySelector('[data-ucreg-invite-list]').replaceChildren();
    }
    root.querySelector('[data-ucreg-recovery]').reset();
    root.querySelector('[data-ucreg-link-password] input').value = '';
    this.renderSection(root, state);
    void this.RenderUCRegProviders(root, state);
    if (state.status === 'authenticated') {
        const account = this.ucRegSession;
        status.textContent = (account.email || account.display_name || 'Provider account') + ' · ' + account.cinterforge_id + ' · ' + account.role;
        logout.hidden = false;
        this.RenderUCRegOwned(root, account);
        this.renderSection(root, state);
        await this.loadUsersIfSelected(root);
        return;
    } else if (pending) {
        status.textContent = (state.account.email || state.account.display_name || 'CinterForge account') + ' · ' + state.account.cinterforge_id;
        logout.hidden = false;
    } else if (state.status === 'anonymous' || state.status === 'expired') {
        status.textContent = signup ? 'Create your CinterForge account' : state.status === 'expired' ? 'Session expired. Sign in again.' : (window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true) ? 'Use your existing CinterForge account.' : 'Sign in with email or a service. First-time service sign-in creates a new account.';
        form.hidden = false;
    } else status.textContent = state.error || 'Checking account…';
    this.renderSection(root, state);
};

AccountSettings.prototype.RenderUCRegProviders = async function (root, state) {
    const panel = root.querySelector('[data-ucreg-federation]');
    if (!panel) return;
    // The authored provider catalog is always visible. Only the server can
    // advertise usable providers; a missing/failed discovery never enables one.
    const render = this.ucRegProviderRender = {};
    const current = () => root.isConnected && this.ucRegProviderRender === render && this.gCinter.Accounts.state === state;
    const account = state.status === 'authenticated' ? state.account : null;
    const ready = !!account || ['anonymous','expired'].includes(state.status);
    const connected = new Set(account?.connected_providers || []);
    const identities = Array.isArray(account?.connected_identities) ? account.connected_identities : [];
    const controls = Array.from(panel.querySelectorAll('[data-ucreg-provider]'));
    panel.querySelectorAll('[data-ucreg-identity-list]').forEach(list => list.remove());
    const identityLists = new Map();
    let removing = false;
    let authorizing = false;
    controls.sort((a,b) => Number(a.dataset.order) - Number(b.dataset.order));
    const invite = panel.querySelector('[data-ucreg-staging-invitation]');
    if (state.account) this.storeInvitation('');
    const signup = this.isSignup(state);
    if (invite) { invite.hidden = true; invite.querySelector('input').value = ''; }
    const password = panel.querySelector('[data-ucreg-link-password]');
    const input = password.querySelector('input');
    const status = panel.querySelector('[data-ucreg-provider-status]');
    const cancelAuthorization = panel.querySelector('[data-ucreg-cancel-authorization]');
    const showAuthorization = () => {
        const attempt = this.ucRegAuthorization;
        cancelAuthorization.hidden = !attempt;
        cancelAuthorization.disabled = !!attempt?.cancelRequested || !!attempt?.finishing;
        if (attempt) status.textContent = attempt.message;
    };
    cancelAuthorization.onclick = () => {
        const attempt = this.ucRegAuthorization;
        if (!attempt || attempt.cancelRequested || attempt.finishing) return;
        attempt.cancelRequested = true;
        attempt.message = 'Cancelling authorization…';
        showAuthorization();
    };
    const heading = panel.querySelector('[data-ucreg-provider-heading]');
    const linked = panel.querySelector('[data-ucreg-linked]');
    const active = panel.querySelector('[data-ucreg-provider-buttons]');
    const other = panel.querySelector('[data-ucreg-unavailable-buttons]');
    const details = panel.querySelector('[data-ucreg-unavailable]');
    const actionLabel = button => (account ? 'Connect ' : signup ? 'Create account with ' : 'Sign in with ') + button.dataset.label;
    let gameButton = null;
    let discordCommsButton = null;
    const removal = (body, label) => {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'ucreg-retry';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', 'Remove ' + label);
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'ucreg-retry';
        cancel.textContent = 'Cancel';
        cancel.hidden = true;
        const reset = () => { remove.textContent = 'Remove'; cancel.hidden = true; };
        cancel.onclick = () => { reset(); status.textContent = ''; };
        remove.onclick = async () => {
            if (!current() || removing || authorizing || this.ucRegAuthorization) return;
            if (cancel.hidden) {
                remove.textContent = 'Confirm removal';
                cancel.hidden = false;
                status.textContent = 'Remove this connection? Your CinterForge account and licenses remain. Other sessions will be signed out.';
                return;
            }
            removing = true;
            remove.disabled = true;
            try {
                await this.UCRegRequest('/api/v1/accounts/identities/unlink', body, account.csrf_token);
                await this.RefreshUCRegAccount(root, true);
            } catch (error) {
                if (current()) status.textContent = error.message;
            } finally {
                removing = false;
                remove.disabled = false;
                reset();
            }
        };
        const actions = document.createElement('div');
        actions.append(remove, cancel);
        return actions;
    };
    const present = (button, available, isLinked, badge) => {
        button.querySelector('[data-ucreg-provider-label]').textContent = available && !isLinked ? actionLabel(button) : button.dataset.label;
        const profiles = identities.filter(identity => identity.provider === button.dataset.ucregProvider);
        const profile = button.querySelector('[data-ucreg-provider-accounts]');
        profile.hidden = true;
        profile.textContent = '';
        identityLists.get(button)?.remove();
        identityLists.delete(button);
        const microsoft = button.dataset.ucregProvider === 'microsoft';
        if (microsoft) button.querySelector('[data-slot="info"]').textContent = 'Microsoft sign-in';
        button.querySelector('[data-ucreg-provider-badge]').textContent = badge;
        (account || available || isLinked ? active : other).appendChild(button);
        if (account && (profiles.length || microsoft)) {
            const list = document.createElement('div');
            list.setAttribute('data-ucreg-identity-list', button.dataset.ucregProvider);
            for (const identity of profiles) {
                const row = document.createElement('div');
                row.className = 'ucreg-identity-row';
                const description = document.createElement('span');
                const name = identity.name && (identity.provider !== 'microsoft' || identity.name !== identity.email) ? identity.name : '';
                const missingName = identity.provider === 'steam' ? ({
                    not_configured: 'Steam profile service not configured',
                    credentials_rejected: 'Steam profile service credentials rejected',
                    not_returned: 'Steam did not return a profile name',
                    unavailable: 'Steam profile service temporarily unavailable'
                }[identity.name_status] || 'Steam profile name unavailable') : identity.provider === 'microsoft'
                    ? 'Microsoft display name unavailable — reconnect to authorize profile access' : 'Display name unavailable';
                const reference = identity.provider === 'steam' ? 'Steam ID ' + identity.reference : 'Account ' + identity.reference;
                const source = identity.name_source === 'local_steam_client' ? 'Steam client' : identity.name_source === 'steam_web_api' ? 'Steam profile' : '';
                description.textContent = [name || missingName, identity.email && identity.email !== name ? identity.email : '', source, reference].filter(Boolean).join(' · ');
                row.append(description, removal({provider:identity.provider, reference:identity.reference}, button.dataset.label + ' account ' + (name || identity.email || reference)));
                list.appendChild(row);
            }
            if (button.dataset.ucregProvider === 'discord' && profiles.length && available) {
                const row = document.createElement('div'); row.className = 'ucreg-identity-row';
                const description = document.createElement('span');
                description.textContent = account.discord_comms_authorized ? 'Chat & Voice authorized for your CinterForge account' : 'Authorize Chat & Voice once for your connected Discord identity';
                discordCommsButton = document.createElement('button'); discordCommsButton.type = 'button'; discordCommsButton.className = 'ucreg-retry';
                discordCommsButton.textContent = account.discord_comms_authorized ? 'Renew Chat & Voice' : 'Authorize Chat & Voice';
                discordCommsButton.disabled = true; row.append(description, discordCommsButton); list.appendChild(row);
            }
            if (microsoft) {
                const game = account.minecraft_profile;
                const row = document.createElement('div');
                row.className = 'ucreg-identity-row';
                const description = document.createElement('span');
                const heading = document.createElement('strong');
                heading.textContent = 'Minecraft';
                description.appendChild(heading);
                const java = document.createElement('div');
                const javaConnected = game?.java?.name && (game.java.source !== 'local_server' || game.java.confirmed === true);
                java.textContent = 'Minecraft Java: ' + (javaConnected ? game.java.name + (game.java.source === 'local_server' ? ' (local server)' : '') : 'Log into a Minecraft Java server managed by Terminal');
                description.appendChild(java);
                const bedrock = document.createElement('div');
                bedrock.textContent = 'Minecraft Bedrock / Xbox: ' + (game?.bedrock?.name || game?.bedrock?.status || 'Not connected');
                description.appendChild(bedrock);
                const actions = document.createElement('div');
                gameButton = document.createElement('button');
                gameButton.type = 'button';
                gameButton.className = 'ucreg-retry';
                gameButton.textContent = game?.bedrock?.name ? 'Change Bedrock account' : 'Connect Bedrock';
                gameButton.disabled = !available;
                actions.appendChild(gameButton);
                if (game) actions.appendChild(removal({resource:'minecraft'}, 'Minecraft connection'));
                row.append(description, actions);
                list.appendChild(row);
                const offer = account.java_connection_offer;
                if (offer) {
                    const prompt = document.createElement('div');
                    prompt.className = 'ucreg-identity-row';
                    const question = document.createElement('span');
                    question.textContent = offer.replaces && offer.replaces !== offer.name
                        ? 'Replace Minecraft Java player ' + offer.replaces + ' with ' + offer.name + '?'
                        : 'Connect Minecraft Java player ' + offer.name + ' to your CinterForge account?';
                    const choices = document.createElement('div');
                    for (const [accept, label] of [[true, 'Connect'], [false, 'Not now']]) {
                        const choice = document.createElement('button');
                        choice.type = 'button'; choice.className = 'ucreg-retry'; choice.textContent = label;
                        choice.onclick = async () => {
                            if (!current() || removing || authorizing || this.ucRegAuthorization) return;
                            authorizing = true;
                            try {
                                await this.UCRegRequest('/api/v1/accounts/minecraft/java/confirm', {offer:offer.id, accept}, account.csrf_token);
                                await this.RefreshUCRegAccount(root, true);
                            } catch (error) {
                                if (current()) status.textContent = error.message;
                            } finally { authorizing = false; }
                        };
                        choices.appendChild(choice);
                    }
                    prompt.append(question, choices);
                    list.appendChild(prompt);
                    if (this.isVisible?.() && this.section === 'account-federation' && this.shownJavaOffer !== offer.id) {
                        // Scroll only once, after the list is attached below.
                        queueMicrotask(() => {
                            if (current() && prompt.isConnected && this.shownJavaOffer !== offer.id) {
                                this.shownJavaOffer = offer.id;
                                prompt.scrollIntoView?.({block:'nearest'});
                            }
                        });
                    }
                }
            }
            button.after(list);
            identityLists.set(button, list);
        }

    };
    panel.hidden = false;
    heading.textContent = account ? 'Connected services' : signup ? 'Create account with a service' : 'Sign in with a service';
    linked.textContent = account ? 'Connect another account using its service row, or remove an individual connection.' : 'Use a linked service to return to your account, or a new service identity to create an account. To add a service to an existing account, sign in to that account first.';
    password.hidden = true;
    input.value = '';
    for (const button of controls) {
        button.disabled = true;
        button.onclick = null;
        const isLinked = connected.has(button.dataset.ucregProvider);
        present(button, false, isLinked, isLinked ? 'Connected' : 'Unavailable');
    }
    details.hidden = !!account || controls.every(button => connected.has(button.dataset.ucregProvider));
    status.textContent = ready ? 'Checking provider availability…' : state.status === 'offline' ? 'Provider availability could not be checked. Reconnect to try again.' : 'Checking account…';
    showAuthorization();
    if (!ready) return;
    let result;
    try {
        result = await this.UCRegRequest('/api/v1/auth/providers');
        if (!Array.isArray(result.providers)) throw new Error('Invalid provider response');
    } catch (_) {
        if (current() && !this.ucRegAuthorization) status.textContent = 'Provider availability could not be checked. Reopen Account to try again.';
        return;
    }
    if (!current()) return;
    if (result.staging && !account) {
        if (invite) {
            invite.hidden = !signup;
            invite.querySelector('input').value = this.stagingInvitation;
        }
        linked.textContent = signup ? this.signupNote() : 'Sign in with a connected service. New members need a CinterForge invitation.';
    }
    const configured = new Set(result.providers);
    let requiresConfirmation = !!account && result.link_confirmation_required !== false;
    const enabled = [];
    const authorize = (button, provider, resource) => async () => {
            if (!current() || button.disabled || removing || authorizing || this.ucRegAuthorization) return;
            if (requiresConfirmation && !input.value) {
                if (account?.password_configured === false) {
                    status.textContent = 'Sign out and sign in again with a connected service before connecting another service.';
                    return;
                }
                status.textContent = 'Confirm your CinterForge password once to connect services.';
                password.hidden = false;
                input.focus?.();
                return;
            }
            const hasConfirmation = requiresConfirmation && !!input.value;
            authorizing = true;
            const native = window.CINTERFORGE_DESKTOP_HOST === true;
            // A native authorization belongs to the Settings controller, not
            // a particular render. Focus/periodic account refreshes and closing
            // and reopening Settings must not abandon its one-use claim.
            const attempt = native ? this.ucRegAuthorization = {
                message: 'Opening authorization in your browser…',
                cancelRequested: false, finishing: false
            } : null;
            let outcome = '', refreshProviders = false;
            enabled.forEach(control => { control.disabled = true; });
            if (attempt) showAuthorization();
            try {
                const pending = this.UCRegRequest('/api/v1/auth/start', {
                    provider, mode:account ? 'link' : 'login',
                    ...(resource ? {resource} : {}),
                    ...(result.staging && !account && invite?.querySelector('input').value.trim() ? {invitation:invite.querySelector('input').value.trim()} : {}),
                    ...(hasConfirmation ? {current_password:input.value} : {})
                }, account?.csrf_token);
                input.value = '';
                const response = await pending;
                if (!native && !current()) return;
                // Keep a valid invitation until account creation actually succeeds.
                // Returning from a cancelled provider must not lose it.
                requiresConfirmation = false;
                password.hidden = true;
                if (attempt) {
                    if (!/^[A-Za-z0-9_-]{64}$/.test(response.claim || '')) throw new Error('Invalid browser sign-in response');
                    if (!attempt.cancelRequested) attempt.message = 'Complete authorization in your browser. Terminal will update automatically. Cancel here if you want to try another service.';
                    showAuthorization();
                    const expires = Date.now() + 600000;
                    while (Date.now() < expires) {
                        if (!attempt.cancelRequested) await new Promise(resolve => setTimeout(resolve, 1000));
                        // Serialize polling and cancellation; never race two
                        // requests for the same one-use claim.
                        const cancel = attempt.cancelRequested;
                        const result = await this.UCRegRequest('/api/v1/auth/native/claim', {claim:response.claim, ...(cancel ? {cancel:true} : {})});
                        if (result.status === 'complete') {
                            attempt.finishing = true;
                            attempt.message = 'Authorization completed. Updating account…';
                            showAuthorization();
                            refreshProviders = true;
                            await this.RefreshUCRegAccount(root, true);
                            outcome = attempt.cancelRequested ? 'Authorization completed before cancellation.' : 'Authorization completed.';
                            return;
                        }
                        if (result.status === 'cancelled' && cancel) {
                            outcome = 'Authorization cancelled. Choose a service to try again.';
                            return;
                        }
                        if (result.status !== 'pending' || cancel) throw new Error('Invalid authorization result');
                    }
                    throw new Error('Browser authorization expired. Try again.');
                } else {
                    try { window.sessionStorage.setItem('Cinter.Account.ReturnSection', this.section); } catch (_) {}
                    window.location.assign(response.url);
                }
            } catch (error) {
                if (!attempt && !current()) return;
                outcome = error.message;
                input.value = '';
                status.textContent = outcome;
                if (account && (error.status === 428 || (error.status === 401 && hasConfirmation && error.message === 'Incorrect CinterForge password'))) {
                    requiresConfirmation = true;
                    if (account.password_configured !== false) {
                        password.hidden = false;
                        input.focus?.();
                    }
                } else if (error.status === 401 && account) {
                    await this.RefreshUCRegAccount(root, true);
                }
            } finally {
                authorizing = false;
                if (attempt && this.ucRegAuthorization === attempt) {
                    this.ucRegAuthorization = null;
                    showAuthorization();
                    if (root.isConnected && (!current() || refreshProviders)) {
                        await this.RenderUCRegProviders(root, this.gCinter.Accounts.state);
                    } else if (current()) {
                        enabled.forEach(control => { control.disabled = false; });
                    }
                    if (root.isConnected && !this.ucRegAuthorization && outcome) status.textContent = outcome;
                } else if (!native && current()) {
                    enabled.forEach(control => { control.disabled = false; });
                }
            }
    };
    for (const button of controls) {
        const provider = button.dataset.ucregProvider;
        const available = configured.has(provider);
        const isLinked = connected.has(provider);
        const reason = provider === 'microsoft' ? 'App registration required' : 'Not configured';
        present(button, available, isLinked, isLinked ? (available ? 'Connect / add account' : 'Connected') : available ? '' : reason);
        if (!available) continue;
        button.disabled = !!this.ucRegAuthorization;
        enabled.push(button);
        button.onclick = authorize(button, provider);
    }
    if (discordCommsButton && configured.has('discord')) {
        discordCommsButton.disabled = !!this.ucRegAuthorization;
        enabled.push(discordCommsButton);
        discordCommsButton.onclick = authorize(discordCommsButton, 'discord', 'discord_comms');
    }
    if (gameButton && configured.has('microsoft')) {
        gameButton.disabled = !!this.ucRegAuthorization;
        enabled.push(gameButton);
        gameButton.onclick = authorize(gameButton, 'microsoft', 'minecraft');
    }
    details.hidden = !!account || controls.every(button => configured.has(button.dataset.ucregProvider) || connected.has(button.dataset.ucregProvider));
    // Ask only when an actual connection needs confirmation.
    password.hidden = true;
    status.textContent = enabled.length ? '' : account ? 'No additional sign-in services are available on this host.' : 'No external sign-in is available on this host. Use your email and password.';
    if (account && !configured.has('microsoft')) {
        status.textContent += (status.textContent ? ' ' : '') + 'Microsoft sign-in requires the CinterForge Microsoft application registration.';
    }
    showAuthorization();
};

AccountSettings.prototype.ClearStagingInvitationLink = function (root) {
    const stage = root.querySelector('[data-ucreg-staging-admin]');
    if (!stage) return;
    stage.querySelector('[data-ucreg-invite-code]').textContent = '';
    const group = stage.querySelector('[data-ucreg-invite-link-group]');
    group.hidden = true;
    group.querySelector('input').value = '';
    group.querySelector('button').onclick = null;
};

AccountSettings.prototype.ShowStagingInvitationLink = function (root, response, session) {
    if (!/^[0-9a-f]{64}$/.test(response.code || '') || !Number.isFinite(response.expires) || response.expires * 1000 <= Date.now()) {
        throw new Error('Invalid staging invitation response');
    }
    const stage = root.querySelector('[data-ucreg-staging-admin]');
    const group = stage.querySelector('[data-ucreg-invite-link-group]');
    const input = group.querySelector('input');
    const button = group.querySelector('button');
    const status = root.querySelector('[data-ucreg-user-status]');
    // The account authority, not the local WebView or its Hugo metadata,
    // owns an invitation. A staging account must never produce a production link.
    const environment = this.hostedEnvironment(session);
    if (!environment) throw new Error('Invitation account authority unavailable');
    const url = new URL(environment === 'production' ? 'https://ucreg.io/' : 'https://staging.ucreg.io/');
    url.hash = 'invite=' + response.code;
    stage.querySelector('[data-ucreg-invite-code]').textContent = response.code;
    input.value = url.href;
    group.hidden = false;
    button.onclick = async () => {
        if (this.ucRegSession !== session || this.section !== 'account-users' || !this.isVisible() || group.hidden) return;
        if (response.expires * 1000 <= Date.now()) {
            this.ClearStagingInvitationLink(root);
            status.textContent = 'Invitation expired. Create another invitation.';
            return;
        }
        try {
            await navigator.clipboard.writeText(input.value);
            if (this.ucRegSession === session && !group.hidden) status.textContent = 'Invitation link copied.';
        } catch (_) {
            if (this.ucRegSession !== session || group.hidden) return;
            input.focus();
            input.select();
            status.textContent = 'Clipboard unavailable. Copy the selected invitation link manually.';
        }
    };
    return url.href;
};

AccountSettings.prototype.RefreshUCRegUsers = async function (root) {
    const session = this.ucRegSession;
    if (!session || session.role !== 'admin') return;
    const result = await this.UCRegRequest('/api/v1/admin/users', {action: 'read'}, session.csrf_token);
    if (!root.isConnected || this.ucRegSession !== session || this.section !== 'account-users') return;
    const rows = root.querySelector('[data-ucreg-user-rows]');
    const stage = root.querySelector('[data-ucreg-staging-admin]');
    const status = root.querySelector('[data-ucreg-user-status]');
    const change = async (body) => {
        try {
            const response = await this.UCRegRequest('/api/v1/admin/users', body, session.csrf_token);
            if (body.action === 'delete') {
                if (response.deleted !== 1) throw new Error('Tester account was not deleted.');
                if (this.ucRegSession === session && this.ucRegLicenseUser?.id === body.id) {
                    this.ucRegLicenseUser = null;
                    root.querySelector('[data-ucreg-license-panel]').hidden = true;
                    root.querySelector('[data-ucreg-recovery]').reset();
                }
            }
            if (this.ucRegSession !== session || this.section !== 'account-users' || !this.isVisible()) return;
            if (body.action === 'staging_invite') {
                this.ShowStagingInvitationLink(root, response, session);
                stage.querySelector('[data-ucreg-invite-label]').value = '';
            } else if (body.action === 'staging_invite_revoke') {
                // Revoke clears the selected link; list responses never include invitation codes.
                this.ClearStagingInvitationLink(root);
            }
            status.textContent = body.action === 'delete' ? (this.hostedEnvironment(session) === 'production' ? 'User' : 'Tester') + ' deleted. Create a new invitation to enroll again.' :
                body.action === 'staging_invite' ? 'Invitation created.' : body.action === 'staging_invite_revoke' ? 'Invitation revoked.' :
                this.hostedEnvironment(session) === 'production' ? 'Account access updated.' : 'Staging access updated.';
            await this.RefreshUCRegUsers(root);
        } catch (error) { if (this.ucRegSession === session) status.textContent = error.message; }
    };
    if (stage) {
        stage.hidden = result.staging !== true;
        if (result.staging) {
            const create = stage.querySelector('[data-ucreg-invite-create]');
            create.onclick = async () => {
                if (create.disabled) return;
                create.disabled = true;
                this.ClearStagingInvitationLink(root);
                try { await change({action:'staging_invite',label:stage.querySelector('[data-ucreg-invite-label]').value}); }
                finally { create.disabled = false; }
            };
            const list = stage.querySelector('[data-ucreg-invite-list]');
            list.replaceChildren();
            for (const invitation of result.invitations || []) {
                const row = document.createElement('div');
                row.textContent = invitation.label + ' · expires ' + new Date(invitation.expires*1000).toLocaleString() + ' ';
                const revoke = document.createElement('button');
                revoke.type = 'button'; revoke.textContent = 'Revoke invitation';
                revoke.onclick = () => change({action:'staging_invite_revoke',reference:invitation.reference});
                const copy = document.createElement('button');
                copy.type = 'button'; copy.textContent = 'Copy Link';
                copy.disabled = invitation.copyable !== 1 && invitation.copyable !== true;
                if (copy.disabled) copy.title = 'Older hash-only invitation. Create a new one to copy a link.';
                copy.onclick = async () => {
                    if (copy.disabled) return;
                    copy.disabled = true;
                    try {
                        // Safari requires clipboard.write to begin inside the click,
                        // not after the network request. Supply the text as a promise.
                        // Recover the secret only for the selected invitation.
                        const link = this.UCRegRequest('/api/v1/admin/users', {action:'staging_invite_copy',reference:invitation.reference}, session.csrf_token).then(response => {
                            if (this.ucRegSession !== session || this.section !== 'account-users' || !this.isVisible()) throw new Error('Invitation selection changed');
                            return this.ShowStagingInvitationLink(root,response,session);
                        });
                        let clipboard;
                        if (typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function') {
                            try {
                                const blob = link.then(value => new Blob([value], {type:'text/plain'}));
                                // Even if the browser rejects construction synchronously, handle the promise.
                                blob.catch(() => {});
                                clipboard = navigator.clipboard.write([new ClipboardItem({'text/plain':blob})]);
                                // Attach rejection handling immediately, even if retrieval fails.
                                clipboard = Promise.resolve(clipboard).then(() => true, () => false);
                            } catch (_) {}
                        }
                        await link;
                        if (this.ucRegSession !== session || this.section !== 'account-users' || !this.isVisible()) return;
                        if (clipboard && await clipboard) {
                            if (this.ucRegSession === session && this.section === 'account-users' && this.isVisible()) status.textContent = 'Invitation link copied.';
                        } else {
                            // Browsers without promise-backed clipboard support can copy
                            // the revealed link with a fresh trusted click.
                            const input = stage.querySelector('[data-ucreg-invite-link]');
                            input.focus(); input.select();
                            status.textContent = 'Invitation link ready. Click Copy Link below or copy the selected link manually.';
                        }
                    } catch (error) { if (this.ucRegSession === session) status.textContent = error.message; }
                    finally { copy.disabled = false; }
                };
                row.append(copy,revoke); list.appendChild(row);
            }
        }
    }
    rows.replaceChildren();
    for (const user of result.data) {
        const row = rows.insertRow();
        for (const value of [user.cinterforge_id, user.email || user.provider_email || user.display_name || 'Provider account', user.role, user.is_active ? 'Yes' : 'No']) {
            row.insertCell().textContent = value || '—';
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Manage';
        button.addEventListener('click', () => this.OpenUCRegLicenses(root, user));
        const actions = row.insertCell();
        actions.appendChild(button);
        if (result.staging && user.role !== 'admin') {
            const access = document.createElement('button');
            access.type = 'button';
            access.textContent = this.hostedEnvironment(session) === 'production' ? (user.staging_access ? 'Revoke access' : 'Grant access') : (user.staging_access ? 'Revoke staging' : 'Grant staging');
            access.onclick = () => change({action:'staging_access',id:user.id,allowed:!user.staging_access});
            actions.appendChild(access);
            const remove = document.createElement('button');
            remove.type = 'button'; remove.textContent = 'Delete user';
            const label = (user.email || user.provider_email || user.display_name || 'Provider account') + ' · ' + user.cinterforge_id;
            remove.setAttribute('aria-label', 'Delete user ' + label);
            const cancel = document.createElement('button');
            cancel.type = 'button'; cancel.textContent = 'Cancel'; cancel.hidden = true;
            const current = () => row.isConnected && this.ucRegSession === session && this.section === 'account-users' && this.isVisible();
            const reset = () => {
                remove.textContent = 'Delete user'; cancel.hidden = true;
                button.disabled = access.disabled = remove.disabled = cancel.disabled = false;
            };
            cancel.onclick = () => { if (current()) { reset(); status.textContent = ''; } };
            remove.onclick = async () => {
                if (!current() || remove.disabled) return;
                if (cancel.hidden) {
                    remove.textContent = 'Confirm deletion';
                    cancel.hidden = false;
                    button.disabled = access.disabled = true;
                    status.textContent = 'Delete ' + label + '? This signs out the tester and releases connected sign-in identities. The old account ID and license history are retained but cannot be reused. A new invitation is required to enroll again.';
                    return;
                }
                remove.disabled = cancel.disabled = true;
                try { await change({action:'delete',id:user.id,confirmation:user.cinterforge_id}); }
                finally { if (current()) reset(); }
            };
            actions.appendChild(remove);
            actions.appendChild(cancel);
        }
    }
};


// The server, not the browser, expands product bundles and computes ownership.
AccountSettings.prototype.RenderUCRegOwned = function (root, account) {
    root.querySelector('[data-ucreg-owned-skus]').textContent = 'Owned products: ' + ((account.owned_skus || []).join(', ') || 'None');
    root.querySelector('[data-ucreg-effective]').textContent = 'Paid capabilities: ' + ((account.entitlements || []).join(', ') || 'None');
};

AccountSettings.prototype.OpenUCRegLicenses = async function (root, user) {
    const session = this.ucRegSession;
    if (!session || session.role !== 'admin') return;
    this.ucRegLicenseUser = user;
    const recovery = root.querySelector('[data-ucreg-recovery]');
    if (recovery) {
        recovery.reset();
        recovery.querySelector('[data-ucreg-recovery-status]').textContent = '';
        const email = recovery.elements.email;
        if (email) { email.required = !user.email; email.closest('label').hidden = !!user.email; }
    }
    const panel = root.querySelector('[data-ucreg-license-panel]');
    const form = panel.querySelector('form');
    const status = root.querySelector('[data-ucreg-license-status]');
    panel.hidden = false;
    form.hidden = true;
    root.querySelector('[data-ucreg-license-title]').textContent = 'Licenses — ' + (user.email || user.provider_email || user.display_name || 'Provider account') + ' · ' + user.cinterforge_id;
    root.querySelector('[data-ucreg-license-summary]').textContent = '';
    root.querySelector('[data-ucreg-license-history]').replaceChildren();
    status.textContent = 'Loading licenses…';
    try {
        const result = await this.UCRegRequest('/api/v1/admin/licenses', {action: 'read', id: user.id}, session.csrf_token);
        if (!root.isConnected || this.ucRegSession !== session || this.ucRegLicenseUser !== user) return;
        this.RenderUCRegLicenses(root, result);
        form.hidden = false;
        status.textContent = '';
    } catch (error) { if (this.ucRegLicenseUser === user) status.textContent = error.message; }
};

AccountSettings.prototype.RenderUCRegLicenses = function (root, result) {
    const labels = {code:'Code', publisher:'Publisher', voxel:'Voxel', media:'Media', identifire:'Identifire', vault:'Vault', developer:'Developer Pack', designer:'Designer Pack', collectors:'Collectors Pack', studio:'Studio Collection'};
    const label = sku => labels[sku] || sku;
    const list = values => (values || []).map(label).join(', ') || 'None';
    root.querySelector('[data-ucreg-license-summary]').textContent = 'Manual grants: ' + list(result.manual_skus) + ' · Paid purchases: ' + list(result.paid_skus) + ' · Effective capabilities: ' + list(result.entitlements);
    const select = root.querySelector('[data-ucreg-license-form] select');
    const previous = select.value;
    select.replaceChildren();
    for (const sku of Object.keys(labels).filter(key => Object.hasOwn(result.products, key))) {
        const option = document.createElement('option');
        option.value = sku;
        option.textContent = label(sku) + (result.manual_skus.includes(sku) ? ' — manual grant' : '');
        select.appendChild(option);
    }
    if (Object.hasOwn(result.products, previous)) select.value = previous;
    const body = root.querySelector('[data-ucreg-license-history]');
    body.replaceChildren();
    const date = value => new Date(value * 1000).toLocaleString();
    for (const grant of result.history) {
        const row = body.insertRow();
        row.insertCell().textContent = label(grant.sku);
        row.insertCell().textContent = date(grant.granted_at) + ' · ' + grant.granted_by + ' · ' + grant.grant_reason;
        row.insertCell().textContent = grant.revoked_at === null ? 'Active' : date(grant.revoked_at) + ' · ' + grant.revoked_by + ' · ' + grant.revoke_reason;
    }
};

(function () {
	if (window.CinterSettingsPanel) return;
    var accountSettings = null;
	var HELPER_PROGRESS_KEY = 'Cinter.HelperOverlay.Progress';
	var HELPER_TOOLTIP_COOKIE_KEY = 'Cinter.HelperOverlay.TooltipsEnabled';
	var HELPER_DELAYED_TOOLTIP_COOKIE_KEY = 'Cinter.HelperOverlay.DelayedTooltipsEnabled';
	var STATUS_BAR_HOVER_COOKIE_KEY = 'Cinter.StatusBar.HoverStatusEnabled';
	var DEPRECATED_WORKSPACE_SWITCHER_KEY = 'cinter.deprecatedWorkspaceSwitcherVisible';

	function getPanel() {
		return document.querySelector('[data-settings-panel]');
	}

	function getSurface(panel) {
		return panel ? panel.querySelector('[data-settings-panel-surface]') : null;
	}

	function getNavItems(panel) {
		return panel ? panel.querySelectorAll('[data-settings-nav-item][data-section]') : [];
	}

	function getPanes(panel) {
		return panel ? panel.querySelectorAll('[data-settings-pane][data-section]') : [];
	}

	function getInitialSection(panel) {
		var navItems = getNavItems(panel);
		for (var i = 0; i < navItems.length; i++) {
			if (navItems[i].getAttribute('aria-current') === 'page') {
				return navItems[i].getAttribute('data-section') || 'general';
			}
		}
		return 'general';
	}

	function setActiveSection(panel, section) {
		if (!panel || !section) return;
        if (section === 'account' || document.body.hasAttribute('data-staging-locked')) section = 'account-federation';
        var state = window.Cinter?.Accounts?.state;
        var usersNav = panel.querySelector('[data-settings-nav-item][data-section="account-users"]');
        if (usersNav) usersNav.hidden = state?.status === 'authenticated' && state.account.role !== 'admin';
        if (section === 'account-users' && usersNav?.hidden) section = 'account-federation';
        var isAccount = section.startsWith('account-');
        var accountRoot = panel.querySelector('[data-account-settings]');
        var enteringAccount = !!accountRoot && (accountRoot.hidden || !accountSettings);

		var navItems = getNavItems(panel);
		for (var i = 0; i < navItems.length; i++) {
			var item = navItems[i];
			var isActive = item.getAttribute('data-section') === section;
			if (isActive) item.setAttribute('aria-current', 'page');
			else item.removeAttribute('aria-current');
		}

		var panes = getPanes(panel);
		for (var j = 0; j < panes.length; j++) {
			var pane = panes[j];
			var show = pane.getAttribute('data-section') === (isAccount ? 'account' : section);
			if (show) pane.removeAttribute('hidden');
			else pane.setAttribute('hidden', '');
		}
        if (accountRoot && window.Cinter?.Accounts && !accountSettings) {
            accountSettings = new AccountSettings(window.Cinter, accountRoot, panel);
        }
        if (isAccount && accountSettings) accountSettings.activate(section, enteringAccount);
	}

	function isOpen(panel) {
		return !!(panel && !panel.hasAttribute('hidden'));
	}

	function logMessage(message) {
		if (window.Cinter && typeof window.Cinter.log === 'function') {
			window.Cinter.log(message);
			return;
		}
		console.log(message);
	}

	function getHelperOverlayComponent() {
		if (!window.Cinter || !window.Cinter.gComponents) return null;
		return window.Cinter.gComponents.HelperOverlay || null;
	}

	function readHelperProgress() {
		try {
			var raw = window.localStorage.getItem(HELPER_PROGRESS_KEY);
			if (!raw) return {};
			var parsed = JSON.parse(raw);
			return parsed && typeof parsed === 'object' ? parsed : {};
		} catch (_) {
			return {};
		}
	}

	function writeHelperProgress(progress) {
		try {
			if (!progress || Object.keys(progress).length === 0) {
				window.localStorage.removeItem(HELPER_PROGRESS_KEY);
				return;
			}
			window.localStorage.setItem(HELPER_PROGRESS_KEY, JSON.stringify(progress));
		} catch (_) { }
	}

	function readTooltipEnabledCookie() {
		try {
			var cookies = (document.cookie || '').split(';');
			for (var i = 0; i < cookies.length; i++) {
				var entry = cookies[i].trim();
				if (entry.indexOf(HELPER_TOOLTIP_COOKIE_KEY + '=') !== 0) continue;
				var raw = decodeURIComponent(entry.substring((HELPER_TOOLTIP_COOKIE_KEY + '=').length)).toLowerCase();
				return !(raw === '0' || raw === 'false' || raw === 'off');
			}
		} catch (_) { }
		return true;
	}

	function writeTooltipEnabledCookie(enabled) {
		try {
			var value = enabled ? 'true' : 'false';
			document.cookie = HELPER_TOOLTIP_COOKIE_KEY + '=' + encodeURIComponent(value) + '; path=/; max-age=31536000; samesite=lax';
		} catch (_) { }
	}

	function setTooltipEnabled(enabled) {
		var next = enabled !== false;
		writeTooltipEnabledCookie(next);
		var helper = getHelperOverlayComponent();
		if (helper && typeof helper.SetTooltipsEnabled === 'function') {
			helper.SetTooltipsEnabled(next);
		}
		logMessage('Tooltips ' + (next ? 'enabled' : 'disabled'));
	}

	function readDelayedTooltipEnabledCookie() {
		try {
			var cookies = (document.cookie || '').split(';');
			for (var i = 0; i < cookies.length; i++) {
				var entry = cookies[i].trim();
				if (entry.indexOf(HELPER_DELAYED_TOOLTIP_COOKIE_KEY + '=') !== 0) continue;
				var raw = decodeURIComponent(entry.substring((HELPER_DELAYED_TOOLTIP_COOKIE_KEY + '=').length)).toLowerCase();
				return !(raw === '0' || raw === 'false' || raw === 'off');
			}
		} catch (_) { }
		return true;
	}

	function writeDelayedTooltipEnabledCookie(enabled) {
		try {
			var value = enabled ? 'true' : 'false';
			document.cookie = HELPER_DELAYED_TOOLTIP_COOKIE_KEY + '=' + encodeURIComponent(value) + '; path=/; max-age=31536000; samesite=lax';
		} catch (_) { }
	}

	function setDelayedTooltipEnabled(enabled) {
		var next = enabled !== false;
		writeDelayedTooltipEnabledCookie(next);
		var helper = getHelperOverlayComponent();
		if (helper && typeof helper.SetDelayedTooltipsEnabled === 'function') {
			helper.SetDelayedTooltipsEnabled(next);
		}
		logMessage('Delayed tooltips ' + (next ? 'enabled' : 'disabled'));
	}

	function readHoverStatusEnabledCookie() {
		try {
			if (window.Cinter && typeof window.Cinter.IsHoverStatusEnabled === 'function') {
				return window.Cinter.IsHoverStatusEnabled();
			}
			var cookies = (document.cookie || '').split(';');
			for (var i = 0; i < cookies.length; i++) {
				var entry = cookies[i].trim();
				if (entry.indexOf(STATUS_BAR_HOVER_COOKIE_KEY + '=') !== 0) continue;
				var raw = decodeURIComponent(entry.substring((STATUS_BAR_HOVER_COOKIE_KEY + '=').length)).toLowerCase();
				return !(raw === '0' || raw === 'false' || raw === 'off');
			}
		} catch (_) { }
		return true;
	}

	function writeHoverStatusEnabledCookie(enabled) {
		try {
			var value = enabled ? 'true' : 'false';
			document.cookie = STATUS_BAR_HOVER_COOKIE_KEY + '=' + encodeURIComponent(value) + '; path=/; max-age=31536000; samesite=lax';
		} catch (_) { }
	}

	function setHoverStatusEnabled(enabled) {
		var next = enabled !== false;
		if (window.Cinter && typeof window.Cinter.SetHoverStatusEnabled === 'function') {
			window.Cinter.SetHoverStatusEnabled(next);
		} else {
			writeHoverStatusEnabledCookie(next);
		}
		logMessage('Hover status updates ' + (next ? 'enabled' : 'disabled'));
	}

    function syncWorkspaceMotion(panel) {
        var row = panel && panel.querySelector('[data-browser-motion-setting]');
        if (!row) return;
        row.hidden = false;
        var switcher = window.Cinter?.gComponents?.WorkspaceSwitcher;
        var button = row.querySelector('[data-action="toggle-workspace-motion"]');
        if (!button) return;
        button.disabled = !switcher || typeof switcher.SetMotion !== 'function';
        var animated = switcher ? !switcher.fixed : true;
        button.setAttribute('aria-pressed', String(animated));
        button.setAttribute('data-state', animated ? 'on' : 'off');
        button.textContent = animated ? 'On' : 'Off';
    }

    function readDeprecatedWorkspaceSwitcherVisible() {
        try { return window.localStorage.getItem(DEPRECATED_WORKSPACE_SWITCHER_KEY) === 'true'; }
        catch (_) { return false; }
    }

    function syncDeprecatedWorkspaceSwitcherUI(panel) {
        if (!panel) return;
        var visible = readDeprecatedWorkspaceSwitcherVisible();
        panel.querySelectorAll('[data-settings-deprecated-workspace-switcher-toggle]').forEach(function (toggle) {
            toggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
            toggle.setAttribute('data-state', visible ? 'on' : 'off');
            toggle.textContent = visible ? 'On' : 'Off';
        });
    }

    function setDeprecatedWorkspaceSwitcherVisible(visible) {
        try { window.localStorage.setItem(DEPRECATED_WORKSPACE_SWITCHER_KEY, visible ? 'true' : 'false'); } catch (_) {}
        var switcher = window.Cinter?.gComponents?.WorkspaceSwitcher;
        if (switcher && typeof switcher.SetVisible === 'function') switcher.SetVisible(visible);
        syncDeprecatedWorkspaceSwitcherUI(getPanel());
    }

	function syncTooltipToggleUI(panel) {
		if (!panel) return;
		var enabled = readTooltipEnabledCookie();
		var toggles = panel.querySelectorAll('[data-settings-tooltip-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	function syncDelayedTooltipToggleUI(panel) {
		if (!panel) return;
		var enabled = readDelayedTooltipEnabledCookie();
		var toggles = panel.querySelectorAll('[data-settings-delayed-tooltip-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	function syncHoverStatusToggleUI(panel) {
		if (!panel) return;
		var enabled = readHoverStatusEnabledCookie();
		var toggles = panel.querySelectorAll('[data-settings-hover-status-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	/*
	FeatureManager master toggle (General settings).
	*/
	function readFeatureManagerEnabled() {
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.isActive === 'function') {
				return !!window.CinterFeatureManager.isActive();
			}
		} catch (_) { }
		return true;
	}

	function setFeatureManagerEnabled(enabled) {
		var next = enabled === true;
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.setActive === 'function') {
				window.CinterFeatureManager.setActive(next);
			}
		} catch (_) { }
		logMessage('Feature manager ' + (next ? 'enabled' : 'disabled'));
	}

	function syncFeatureManagerToggleUI(panel) {
		if (!panel) return;
		var enabled = readFeatureManagerEnabled();
		var toggles = panel.querySelectorAll('[data-settings-feature-manager-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	/*
	Forge feature toggle (Workspace > Forge settings).
	*/
	function readForgeImportClearEnabled() {
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.isEnabled === 'function') {
				return !!window.CinterFeatureManager.isEnabled('forge.importClear', { workspace: 'Forge' });
			}
		} catch (_) { }
		return false;
	}

	function setForgeImportClearEnabled(enabled) {
		var next = enabled === true;
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.setOverride === 'function') {
				window.CinterFeatureManager.setOverride('forge.importClear', next, {
					scope: 'user',
					workspace: 'Forge'
				});
			}
		} catch (_) { }
		logMessage('Forge import clear flag ' + (next ? 'enabled' : 'disabled'));
	}

	function syncForgeImportClearToggleUI(panel) {
		if (!panel) return;
		var enabled = readForgeImportClearEnabled();
		var toggles = panel.querySelectorAll('[data-settings-forge-import-clear-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	function shortcutRows() {
		if (!window.CinterKeybindingManager || typeof window.CinterKeybindingManager.getShortcutRows !== 'function') {
			return [];
		}
		try {
			return window.CinterKeybindingManager.getShortcutRows() || [];
		} catch (_) {
			return [];
		}
	}

	function shortcutGroupName(row) {
		var group = String(row.group || '').trim();
		if (group) return group;

		var scope = String(row.scope || '').trim();
		if (!scope) return 'Global';
		if (scope === 'Application' || scope === 'Workspace') return 'Global';
		return scope.split(/\s+/)[0];
	}

	function shortcutGroupOrder(name) {
		var order = [
			'Global',
			'Collection',
			'Cinter',
			'Forge',
			'Identifire',
			'Brewery',
			'IFPlayer',
			'Settings',
			'Help'
		];
		for (var i = 0; i < order.length; i++) {
			if (order[i] === name) return i;
		}
		return order.length + 1;
	}

	function makeShortcutRow(row) {
		var item = document.createElement('div');
		item.setAttribute('data-settings-action-row', '');
		item.setAttribute('data-settings-action-static', '');
		item.setAttribute('data-keybinding-id', row.id || '');
		item.setAttribute('data-keybinding-category', row.category || '');
		if (row.editable === true) item.setAttribute('data-keybinding-editable', 'true');

		var center = document.createElement('span');
		center.setAttribute('data-slot', 'center');

		var title = document.createElement('span');
		title.setAttribute('data-slot', 'title');

		var titleText = document.createElement('span');
		titleText.setAttribute('data-slot', 'title-text');
		titleText.textContent = row.title || row.id || 'Shortcut';

		var status = document.createElement('span');
		status.setAttribute('data-keybinding-status', row.managed === false ? 'existing' : 'managed');
		status.textContent = row.managed === false ? 'Existing' : 'Managed';

		title.appendChild(titleText);
		title.appendChild(status);

		var info = document.createElement('span');
		info.setAttribute('data-slot', 'info');

		var scope = document.createElement('span');
		scope.setAttribute('data-keybinding-scope', '');
		scope.textContent = shortcutGroupName(row);

		var detail = document.createElement('span');
		detail.setAttribute('data-keybinding-detail', '');
		detail.textContent = row.info || '';

		info.appendChild(scope);
		if (detail.textContent) info.appendChild(detail);

		center.appendChild(title);
		center.appendChild(info);

		var trailing = document.createElement('span');
		trailing.setAttribute('data-slot', 'trailing');
		appendShortcutKeys(trailing, row.displayKey || row.key || '');

		item.appendChild(center);
		item.appendChild(trailing);
		return item;
	}

	function appendShortcutKeys(container, shortcut) {
		var text = String(shortcut || '').trim();
		if (!text) return;

		var sequences = text.split(/\s+/);
		for (var sequenceIndex = 0; sequenceIndex < sequences.length; sequenceIndex++) {
			if (sequenceIndex > 0) {
				var spacer = document.createElement('span');
				spacer.setAttribute('data-keybinding-sequence-gap', '');
				spacer.textContent = 'then';
				container.appendChild(spacer);
			}

			var alternatives = sequences[sequenceIndex].split(/\s*\/\s*/);
			for (var altIndex = 0; altIndex < alternatives.length; altIndex++) {
				if (altIndex > 0) {
					var alt = document.createElement('span');
					alt.setAttribute('data-keybinding-alternative', '');
					alt.textContent = 'or';
					container.appendChild(alt);
				}
				appendShortcutChord(container, alternatives[altIndex]);
			}
		}
	}

	function appendShortcutChord(container, chord) {
		var parts = String(chord || '').split('+');
		for (var i = 0; i < parts.length; i++) {
			if (i > 0) {
				var plus = document.createElement('span');
				plus.setAttribute('data-keybinding-plus', '');
				plus.textContent = '+';
				container.appendChild(plus);
			}

			var key = document.createElement('kbd');
			key.textContent = parts[i];
			container.appendChild(key);
		}
	}

	function makeShortcutGroup(name, rows, separated) {
		var group = document.createElement('div');
		group.setAttribute('data-settings-group', '');
		if (separated === true) group.setAttribute('data-settings-keybinding-section', '');
		group.setAttribute('data-keybinding-group-name', name);

		var heading = document.createElement('div');
		heading.setAttribute('data-settings-group-heading', '');
		heading.textContent = name;
		group.appendChild(heading);

		var actions = document.createElement('div');
		actions.setAttribute('data-settings-actions', '');
		actions.setAttribute('data-settings-keybinding-actions', '');
		for (var i = 0; i < rows.length; i++) {
			actions.appendChild(makeShortcutRow(rows[i]));
		}
		group.appendChild(actions);

		return group;
	}

	function renderShortcutRows(panel) {
		if (!panel) return;
		var list = panel.querySelector('[data-settings-keybindings-list]');
		if (!list) return;

		while (list.firstChild) {
			list.removeChild(list.firstChild);
		}

		var rows = shortcutRows();
		if (!rows.length) {
			list.appendChild(makeShortcutGroup('Global', [{
				id: 'keybindings-empty',
				title: 'No shortcuts loaded',
				info: 'Shortcut definitions will appear when the keybinding manager is available.',
				key: 'Read-only',
				scope: 'Settings',
				managed: false
			}], false));
			return;
		}

		var groups = {};
		var groupNames = [];
		for (var i = 0; i < rows.length; i++) {
			var groupName = shortcutGroupName(rows[i]);
			if (!groups[groupName]) {
				groups[groupName] = [];
				groupNames.push(groupName);
			}
			groups[groupName].push(rows[i]);
		}

		groupNames.sort(function (a, b) {
			var orderA = shortcutGroupOrder(a);
			var orderB = shortcutGroupOrder(b);
			if (orderA !== orderB) return orderA - orderB;
			return a.localeCompare(b);
		});

		for (var groupIndex = 0; groupIndex < groupNames.length; groupIndex++) {
			var name = groupNames[groupIndex];
			list.appendChild(makeShortcutGroup(name, groups[name], groupIndex > 0));
		}
	}

	function resetAllOnboardingProgress() {
		try { window.localStorage.removeItem(HELPER_PROGRESS_KEY); } catch (_) { }

		var helper = getHelperOverlayComponent();
		if (helper && helper.gHelperState) {
			helper.gHelperState.progress = {};
		}
		logMessage('Reset all onboarding progress');
	}

	function resetWorkspaceOnboardingProgress(workspaceName) {
		if (!workspaceName) return;

		var progress = readHelperProgress();
		if (progress && Object.prototype.hasOwnProperty.call(progress, workspaceName)) {
			delete progress[workspaceName];
		}
		writeHelperProgress(progress);

		var helper = getHelperOverlayComponent();
		if (helper && helper.gHelperState && helper.gHelperState.progress) {
			delete helper.gHelperState.progress[workspaceName];
		}
		logMessage('Reset onboarding progress for ' + workspaceName);
	}

	function getAnimationBridge() {
		if (window.Cinter && window.Cinter.Animation && typeof window.Cinter.Animation.play === 'function') {
			return window.Cinter.Animation;
		}
		if (window.__AnimationManager && typeof window.__AnimationManager.play === 'function') {
			return window.__AnimationManager;
		}
		return null;
	}

	function showActionFeedback(actionEl) {
		if (!actionEl) return;
		var target = actionEl.querySelector('[data-slot="trailing"]') || actionEl;
		target.classList.remove('is-feedback');
		void target.offsetWidth;
		target.classList.add('is-feedback');

		var originalText = target.textContent;
		target.textContent = 'Done';

		var am = getAnimationBridge();
		if (am) {
			try { am.play(target, 'bounceIn', { durationMs: 280, delayMs: 0, iter: 1 }); } catch (_) { }
		}

		window.setTimeout(function () {
			target.classList.remove('is-feedback');
			target.textContent = originalText || 'Reset';
		}, 700);
	}

	function setOpen(open, section) {
		var panel = getPanel();
		if (!panel) return;
        if (document.body.hasAttribute('data-staging-locked')) {
            if (!open) return;
            section = 'account-federation';
        }

		if (open) {
			panel.removeAttribute('hidden');
			panel.setAttribute('aria-hidden', 'false');
			document.body.setAttribute('data-settings-panel-open', 'true');
			setActiveSection(panel, section || getInitialSection(panel));
			syncTooltipToggleUI(panel);
            syncDeprecatedWorkspaceSwitcherUI(panel);
            syncWorkspaceMotion(panel);
			syncDelayedTooltipToggleUI(panel);
			syncHoverStatusToggleUI(panel);
			syncFeatureManagerToggleUI(panel);
			syncForgeImportClearToggleUI(panel);
			renderShortcutRows(panel);
			renderControllerSettings(panel);
			if (window.CinterPopoverDropdown && typeof window.CinterPopoverDropdown.closeAll === 'function') {
				window.CinterPopoverDropdown.closeAll();
			}
			var surface = getSurface(panel);
			if (surface && typeof surface.focus === 'function') {
				surface.setAttribute('tabindex', '-1');
				surface.focus();
			}
			return;
		}

        panel.querySelectorAll('[data-account-settings] input[type=password]').forEach(input => { input.value = ''; });
		panel.setAttribute('hidden', '');
		panel.setAttribute('aria-hidden', 'true');
		document.body.removeAttribute('data-settings-panel-open');
	}

	function renderControllerSettings(panel) {
		if (window.CinterControllerSettingsView && typeof window.CinterControllerSettingsView.render === 'function') {
			window.CinterControllerSettingsView.render(panel);
		}
		/*
		var support = panel && panel.querySelector('[data-settings-controller-support]');
		var list = panel && panel.querySelector('[data-settings-controller-list]');
		if (!support || !list) return;
		var manager = window.CinterGamepadInputManager;
		if (!manager || !manager.isSupported()) { support.textContent = 'Gamepad API is not available in this browser or host.'; return; }
		support.textContent = 'Web Gamepad API available. Standard mappings are detected automatically.';
		var controllers = manager.getControllers(); list.innerHTML = '';
		if (!controllers.length) { list.innerHTML = '<div data-settings-action-row data-settings-action-static><span data-slot="center"><span data-slot="title">No controllers detected</span><span data-slot="info">Connect a controller and press a button if it is not listed.</span></span><span data-controller-status data-controller-status-state="disconnected">Disconnected</span></div>'; return; }
		var buttonNames = ['Cross', 'Circle', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', 'D-pad Up', 'D-pad Down', 'D-pad Left', 'D-pad Right', 'PS', 'Touchpad'];
		var axisNames = ['X', 'Y', 'X', 'Y'];
		controllers.forEach(function (controller) {
			var row = document.createElement('div'); row.setAttribute('data-settings-action-row', ''); row.setAttribute('data-settings-action-static', '');
			row.setAttribute('data-controller-index', String(controller.index));
			row.innerHTML = '<span data-slot="center"><span data-controller-heading><span data-slot="title"></span><span data-slot="info"></span></span><details data-controller-test><summary>Test Controller Inputs</summary><div data-controller-test-body><p data-controller-test-prompt>Press a button or move a stick to test input.</p><div data-controller-layout><div data-controller-slot="dpad"></div><div data-controller-slot="left-shoulder"></div><div data-controller-slot="center"></div><div data-controller-slot="right-shoulder"></div><div data-controller-slot="face"></div><div data-controller-stick data-stick="left"><span>Left stick</span><div data-stick-axis="left"><i></i><b></b><em></em><strong></strong></div></div><div data-controller-stick data-stick="right"><span>Right stick</span><div data-stick-axis="right"><i></i><b></b><em></em><strong></strong></div></div></div></div></details></span><span data-slot="trailing" data-controller-status data-controller-status-state="connected">Connected</span>';
			row.querySelector('[data-slot="title"]').textContent = controllerDisplayName(controller);
			row.querySelector('[data-slot="info"]').textContent = (controller.mapping === 'standard' ? 'Standard mapping' : 'Raw mapping') + ' • ' + controller.buttons.length + ' buttons • ' + controller.axes.length + ' axes' + (controllerHardwareInfo(controller) ? ' • ' + controllerHardwareInfo(controller) : '');
			var inputs = row.querySelector('[data-controller-test-body]');
			var slots = { 0: 'face', 1: 'face', 2: 'face', 3: 'face', 4: 'left-shoulder', 6: 'left-shoulder', 10: 'left-shoulder', 5: 'right-shoulder', 7: 'right-shoulder', 11: 'right-shoulder', 8: 'center', 9: 'center', 16: 'center', 17: 'center', 12: 'dpad', 13: 'dpad', 14: 'dpad', 15: 'dpad' };
			buttonNames.forEach(function (name, index) { var button = document.createElement('span'); button.setAttribute('data-controller-button', ''); button.setAttribute('data-button-index', String(index)); button.textContent = name; row.querySelector('[data-controller-slot="' + (slots[index] || 'center') + '"]').appendChild(button); });
			axisNames.forEach(function (name, index) { var axis = document.createElement('span'); axis.setAttribute('data-controller-axis', ''); axis.setAttribute('data-axis-index', String(index)); axis.setAttribute('data-axis-name', name); axis.innerHTML = '<span>' + name + '</span><strong></strong>'; row.querySelector('[data-stick="' + (index < 2 ? 'left' : 'right') + '"]').appendChild(axis); });
			updateControllerTestRow(row, controller);
			list.appendChild(row);
		});
		*/
	}

	function handleDocumentClick(event) {
        var motion = event.target.closest('[data-action="toggle-workspace-motion"]');
        if (motion) {
            event.preventDefault();
            var switcher = window.Cinter?.gComponents?.WorkspaceSwitcher;
            if (switcher && typeof switcher.SetMotion === 'function') switcher.SetMotion(switcher.fixed);
            syncWorkspaceMotion(getPanel());
            return;
        }
        var deprecatedSwitcherToggle = event.target.closest('[data-action="toggle-deprecated-workspace-switcher"]');
        if (deprecatedSwitcherToggle) {
            event.preventDefault();
            setDeprecatedWorkspaceSwitcherVisible(!readDeprecatedWorkspaceSwitcherVisible());
            return;
        }
        var accountTrigger = event.target.closest('[data-action="open-account"]');
        if (accountTrigger) {
            event.preventDefault();
            setOpen(true, 'account-federation');
            return;
        }
		var trigger = event.target.closest('[data-action="open-settings"]');
		if (trigger) {
			event.preventDefault();
			setOpen(true);
			return;
		}

		var resetAll = event.target.closest('[data-action="reset-onboarding-all"]');
		if (resetAll) {
			event.preventDefault();
			resetAllOnboardingProgress();
			showActionFeedback(resetAll);
			return;
		}

		var resetWorkspace = event.target.closest('[data-action="reset-onboarding-workspace"]');
		if (resetWorkspace) {
			event.preventDefault();
			resetWorkspaceOnboardingProgress(resetWorkspace.getAttribute('data-workspace-name'));
			showActionFeedback(resetWorkspace);
			return;
		}

		var toggleTooltips = event.target.closest('[data-action="toggle-tooltips"]');
		if (toggleTooltips) {
			event.preventDefault();
			var currentlyEnabled = readTooltipEnabledCookie();
			setTooltipEnabled(!currentlyEnabled);
			syncTooltipToggleUI(getPanel());
			return;
		}

		var toggleDelayedTooltips = event.target.closest('[data-action="toggle-delayed-tooltips"]');
		if (toggleDelayedTooltips) {
			event.preventDefault();
			var currentlyDelayedEnabled = readDelayedTooltipEnabledCookie();
			setDelayedTooltipEnabled(!currentlyDelayedEnabled);
			syncDelayedTooltipToggleUI(getPanel());
			return;
		}

		var toggleHoverStatus = event.target.closest('[data-action="toggle-hover-status"]');
		if (toggleHoverStatus) {
			event.preventDefault();
			var currentlyHoverStatusEnabled = readHoverStatusEnabledCookie();
			setHoverStatusEnabled(!currentlyHoverStatusEnabled);
			syncHoverStatusToggleUI(getPanel());
			return;
		}

		var toggleForgeImportClear = event.target.closest('[data-action="toggle-forge-import-clear"]');
		if (toggleForgeImportClear) {
			event.preventDefault();
			var currentlyForgeImportClearEnabled = readForgeImportClearEnabled();
			setForgeImportClearEnabled(!currentlyForgeImportClearEnabled);
			syncFeatureManagerToggleUI(getPanel());
			syncForgeImportClearToggleUI(getPanel());
			return;
		}

		var toggleFeatureManager = event.target.closest('[data-action="toggle-feature-manager"]');
		if (toggleFeatureManager) {
			event.preventDefault();
			var currentlyFeatureManagerEnabled = readFeatureManagerEnabled();
			setFeatureManagerEnabled(!currentlyFeatureManagerEnabled);
			syncForgeImportClearToggleUI(getPanel());
			syncFeatureManagerToggleUI(getPanel());
			return;
		}

		var closer = event.target.closest('[data-action="close-settings-panel"]');
		if (closer) {
			event.preventDefault();
			setOpen(false);
			return;
		}

		var navItem = event.target.closest('[data-settings-nav-item][data-section]');
		if (navItem) {
			event.preventDefault();
			var panel = getPanel();
			if (!panel) return;
			setActiveSection(panel, navItem.getAttribute('data-section'));
		}
	}

	function handleKeydown(event) {
		if (event.key !== 'Escape') return;
		var panel = getPanel();
		if (!isOpen(panel)) return;
		event.preventDefault();
		setOpen(false);
	}

	function init() {
		document.addEventListener('click', handleDocumentClick);
		document.addEventListener('keydown', handleKeydown);
		if (window.CinterGamepadInputManager && typeof window.CinterGamepadInputManager.subscribe === 'function') {
			window.CinterGamepadInputManager.subscribe(function (change) {
				var panel = getPanel();
				if (!change || !change.controller) return;
				var row = panel && panel.querySelector('[data-controller-index="' + change.controller.index + '"]');
				if (!row && panel) {
					var rows = panel.querySelectorAll('[data-controller-index]');
					for (var i = 0; i < rows.length; i++) {
						if (rows[i].getAttribute('data-controller-id') === change.controller.id) { row = rows[i]; break; }
					}
				}
				if (row && window.CinterControllerSettingsView && typeof window.CinterControllerSettingsView.update === 'function') {
					window.CinterControllerSettingsView.update(row, change.controller);
				} else {
					renderControllerSettings(panel);
				}
			});
		}
	}

    // A copied link can navigate to a new fragment in an already open tab.
    // Use the same account overlay, without reloading or redeeming on GET.
    function openStagingInvitation() {
        if ((window.CINTERFORGE_PRIVATE_STAGING !== true && window.CINTERFORGE_PUBLIC_PRODUCTION !== true) || !/^#invite=[0-9a-f]{64}$/.test(window.location.hash)) return;
        if (window.Cinter?.Accounts.state.account) {
            const url = new URL(window.location.href);
            url.hash = '';
            window.history.replaceState(window.history.state, '', url.href);
            return;
        }
        setOpen(true, 'account-federation');
    }
    window.addEventListener('hashchange', () => {
        if (window.Cinter?._stagingWorkspaceReady) openStagingInvitation();
    });

	window.CinterSettingsPanel = {
		init: init,
        openStagingInvitation: openStagingInvitation,
		open: function (section) { setOpen(true, section); },
        openAccountReturn: function () {
            var section = 'account-federation';
            try {
                var requested = window.sessionStorage.getItem('Cinter.Account.ReturnSection');
                window.sessionStorage.removeItem('Cinter.Account.ReturnSection');
                if (['account-federation', 'account-password', 'account-licenses', 'account-users'].includes(requested)) section = requested;
            } catch (_) {}
            setOpen(true, section);
        },
		close: function () { setOpen(false); },
		toggle: function () {
			var panel = getPanel();
			setOpen(!isOpen(panel));
		},
		getFeatureFlags: function () {
			return {
				forgeImportClearEnabled: readForgeImportClearEnabled()
			};
		}
	};

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () {
			window.CinterSettingsPanel.init();
		});
	} else {
		window.CinterSettingsPanel.init();
	}
})();
