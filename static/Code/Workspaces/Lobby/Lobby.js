(function (global) {
  'use strict';
  function LobbyWorkspace() { this.registry = new LobbyGameRegistry(); this.steam = new LobbySteamAdapter(global.CinterSteamInstance); this.loader = new LobbyGameLoader(this.registry); this.catalog = null; }
  LobbyWorkspace.prototype.init = function (cinter, properties, callback) { this.gCinter = cinter; this.properties = properties || {}; this.steam = new LobbySteamAdapter(global.CinterSteamInstance); if (!cinter.IsHostedBrowser?.()) this.registerBuiltins(); if (!this._ifplayerCloseHandler) { var self = this; this._ifplayerCloseHandler = function () { self.returnToLibrary(); }; global.addEventListener('cinterforge.ifplayer.close', this._ifplayerCloseHandler); } if (callback) callback(); };
  LobbyWorkspace.prototype.registerBuiltins = function () {
    this.registry.register({ id: 'story-ifccg', version: '1.0.0', title: 'STORY / IFCCG', description: 'Interactive fiction and card stories.', category: 'story', kind: 'ifccg', availability: 'planned', contentSource: 'steam', entry: { module: 'STORYIFCCG', defaultDisplayProfile: 'modern' }, requiredCapabilities: [] }); this.registry.register({ id: 'colossal-cave-adventure', version: '1.0.0', title: 'Colossal Cave Adventure', description: 'Explore the original cave adventure through the IFCCG story interface.', category: 'ifccg', kind: 'ifccg', availability: 'available', contentSource: 'collection', artwork: { hero: '/Assets/Images/Stories/colossal-cave-adventure-cover.png', game: '/Assets/Images/Stories/colossal-cave-adventure-cover.png', pack: '/Assets/Images/Packs/colossal-cave-adventure-pack.png' }, entry: { interpreter: 'z-machine', storyFile: 'colossal-cave-adventure', defaultDisplayProfile: 'modern' }, requiredCapabilities: [] }); this.registry.register({ id: 'zork-1', version: '1.0.0', title: 'Zork I: The Great Underground Empire', description: 'Enter the Great Underground Empire through the IFCCG story interface.', category: 'ifccg', kind: 'ifccg', availability: 'available', contentSource: 'collection', artwork: { hero: '/Assets/Images/Stories/zork-cover.png', game: '/Assets/Images/Stories/zork-cover.png', pack: '/Assets/Images/Packs/zork-i-the-great-underground-empire-pack.png' }, entry: { interpreter: 'z-machine', storyFile: 'zork-1', defaultDisplayProfile: 'modern' }, requiredCapabilities: [] }); this.registry.register({ id: 'lagomorph', version: '1.0.0', title: 'Lagomorph', description: 'A planned CinterForge game.', category: 'game', kind: 'game', availability: 'planned', contentSource: 'steam', entry: {}, requiredCapabilities: [] });
    [
      ['sample-solitaire', 'Solitaire+', 'A calm classic card game.', 'Card'],
      ['sample-puzzle', 'Everyday Puzzles+', 'A collection of quick brain teasers.', 'Puzzle'],
      ['sample-retro-racer', 'Retro Circuit', 'Arcade racing with a neon-era pulse.', 'Arcade'],
      ['sample-dungeon', 'Dungeon Clawler+', 'A playful claw-machine roguelike.', 'Adventure'],
      ['sample-word', 'Word Garden+', 'A relaxing daily word challenge.', 'Word'],
      ['sample-sports', 'Pocket League+', 'Fast, friendly sports action.', 'Sports']
    ].forEach(function (sample) { this.registry.register({ id: sample[0], version: '0.1.0', title: sample[1], description: sample[2], category: sample[3].toLowerCase(), kind: 'arcade', availability: 'available', contentSource: 'sample', artwork: { placeholder: true }, entry: { sample: true }, requiredCapabilities: [] }); }, this);
  };
  LobbyWorkspace.prototype.getPlayModes = function (game) { var entry = game && game.entry || {}; var supported = Array.isArray(entry.supportedPlayModes) && entry.supportedPlayModes.length ? entry.supportedPlayModes : (game && game.kind === 'ifccg' ? ['text', 'retro', 'modern'] : []); return ['text', 'retro', 'modern'].filter(function (mode) { return supported.indexOf(mode) >= 0; }); };
  LobbyWorkspace.prototype.renderPlayModeControls = function (game, compact) { if (game && game.kind === 'ifccg') { return '<div class="lobby-play-modes' + (compact ? ' lobby-play-modes--compact' : '') + '" role="group" aria-label="IFPlayer test launch"><div class="lobby-play-modes__buttons"><button type="button" class="lobby-action-button lobby-play-mode" data-lobby-launch="' + game.id + '" data-ifplayer-target="dracula">Launch Dracula</button><button type="button" class="lobby-action-button lobby-play-mode" data-lobby-launch="' + game.id + '" data-ifplayer-target="frobozz">Launch Frobozz</button></div></div>'; } var modes = this.getPlayModes(game); if (!modes.length) return '<button type="button" class="lobby-action-button" data-lobby-launch="' + game.id + '" ' + (game.availability === 'planned' || game.availability === 'unavailable' ? 'disabled' : '') + '>' + (game.availability === 'planned' ? 'Details' : (compact ? 'Play' : 'View Game')) + '</button>'; var labels = { text: 'Text', retro: 'Retro', modern: 'Modern' }; return '<div class="lobby-play-modes' + (compact ? ' lobby-play-modes--compact' : '') + '" role="group" aria-label="Play ' + game.title + ' in a mode">' + (compact ? '<span class="lobby-play-modes__label">Choose a game style</span>' : '') + '<div class="lobby-play-modes__buttons">' + modes.map(function (mode) { var buttonLabel = compact ? labels[mode] : 'Play ' + labels[mode]; var disabled = mode === 'modern' || game.availability === 'planned' || game.availability === 'unavailable'; return '<button type="button" class="lobby-action-button lobby-play-mode lobby-play-mode--' + mode + '" data-lobby-launch="' + game.id + '" data-play-mode="' + mode + '" aria-label="Play ' + game.title + ' in ' + labels[mode] + ' mode"' + (disabled ? ' disabled' : '') + '>' + buttonLabel + '</button>'; }).join('') + '</div></div>'; };
  LobbyWorkspace.prototype.drawerIdForSide = function (side) { return side === 'right' ? 'right-drawer' : 'left-drawer'; };
  LobbyWorkspace.prototype.getDrawerElement = function (root, side, id) { return root.querySelector('[data-drawer-id="' + (id || this.drawerIdForSide(side)) + '"]') || root.querySelector('[data-drawer="' + side + '"]'); };
  LobbyWorkspace.prototype.toggleDrawer = function (side) {
    var root = document.getElementById('lobby-wrapper'); if (!root) return false;
    side = side === 'right' ? 'right' : 'left';
    var closedClass = side === 'left' ? 'ws--no-left' : 'ws--no-right';
    var button = root.querySelector('[data-lobby-toolbar] [data-toggle="' + side + '"]');
    var drawer = this.getDrawerElement(root, side, button && (button.getAttribute('data-controls-drawer') || button.getAttribute('aria-controls')));
    var willOpen = root.classList.contains(closedClass);
    root.classList.toggle(closedClass);
    if (button) button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true');
    return true;
  };
  LobbyWorkspace.prototype.syncDrawerAriaFromClasses = function () {
    var root = document.getElementById('lobby-wrapper'); if (!root) return;
    ['left', 'right'].forEach(function (side) { var closed = root.classList.contains(side === 'left' ? 'ws--no-left' : 'ws--no-right'); var button = root.querySelector('[data-lobby-toolbar] [data-toggle="' + side + '"]'); var drawer = root.querySelector('[data-drawer="' + side + '"]'); if (button) button.setAttribute('aria-expanded', closed ? 'false' : 'true'); if (drawer) drawer.setAttribute('aria-hidden', closed ? 'true' : 'false'); });
  };
  LobbyWorkspace.prototype.bindDrawerToggles = function () { var root = document.getElementById('lobby-wrapper'); if (!root) return; var self = this;['left', 'right'].forEach(function (side) { var button = root.querySelector('[data-lobby-toolbar] [data-toggle="' + side + '"]'); if (!button || button.__lobbyToggleBound) return; button.__lobbyToggleBound = true; button.addEventListener('click', function (event) { event.preventDefault(); self.toggleDrawer(side); }); }); this.syncDrawerAriaFromClasses(); };
  LobbyWorkspace.prototype.bindWorkspaceHotkeys = function () { if (this._lobbyHotkeysBound) return; var self = this; this._lobbyHotkeysBound = function (event) { self.handleWorkspaceHotkey(event); }; document.addEventListener('keydown', this._lobbyHotkeysBound); };
  LobbyWorkspace.prototype.handleWorkspaceHotkey = function (event) { if (!event || event.defaultPrevented || event.ctrlKey || event.altKey) return; var root = document.getElementById('lobby-wrapper'); if (!root) return; var side = event.key === '[' || event.code === 'BracketLeft' ? 'left' : (event.key === ']' || event.code === 'BracketRight' ? 'right' : null); if (!side) return; if (event.metaKey && event.shiftKey) return; var button = root.querySelector('[data-lobby-toolbar] [data-toggle="' + side + '"]'); if (!button || button.disabled) return; event.preventDefault(); this.toggleDrawer(side); };
  LobbyWorkspace.prototype.unbindWorkspaceHotkeys = function () { if (this._lobbyHotkeysBound) document.removeEventListener('keydown', this._lobbyHotkeysBound); this._lobbyHotkeysBound = null; };
  LobbyWorkspace.prototype.CanHandleCommand = function (command) { command = String(command || ''); return command === 'toggle-left-drawer' || command === 'toggle-right-drawer'; };
  LobbyWorkspace.prototype.GetKeybindingContext = function () { return { workspace: 'Lobby', commands: ['toggle-left-drawer', 'toggle-right-drawer'], capabilities: { leftDrawer: true, rightDrawer: true } }; };
  LobbyWorkspace.prototype.HandleEvent = function (cinter, e) { if (!e) return false; if (e.type === 'enter') { this.bindDrawerToggles(); this.bindWorkspaceHotkeys(); this.renderBrowse(); var pending = cinter && cinter.gPendingLobbyLaunch; if (pending && pending.gameId) { cinter.gPendingLobbyLaunch = null; var self = this; setTimeout(function () { self.launch(pending.gameId, pending.options || {}).catch(function (error) { console.warn('[Lobby] pending story launch failed', error); var returnWorkspace = pending.options && String(pending.options.returnWorkspace || '').trim(); if (returnWorkspace && returnWorkspace !== 'Lobby' && cinter && typeof cinter.WorkspaceButtonClicked === 'function') cinter.WorkspaceButtonClicked(returnWorkspace); }); }, 0); } return true; } if (e.type === 'exit') { this.exitGameTakeover(); this.unbindWorkspaceHotkeys(); return true; } return false; };
  LobbyWorkspace.prototype.renderBrowse = function () { var root = document.querySelector('[data-lobby]'); if (!root) return; root.setAttribute('data-lobby-mode', this.loader.active ? 'play' : 'browse'); var self = this; if (this.gCinter.IsHostedBrowser?.()) { this.renderHostedGames(root); return; } this.catalog = new LobbyGameCatalog(this.registry, this.steam); this.catalog.load().then(function (games) { self.renderGallery(root, games); }); };
  LobbyWorkspace.prototype.renderHostedGames = async function (root) {
    const hero = root.querySelector('[data-lobby-hero]');
    const left = root.querySelector('[data-drawer="left"]');
    const right = root.querySelector('[data-drawer="right"]');
    // Existing Lobby gallery remains; native Steam/friends/apps controls are disabled.
    if (left) left.inert = true;
    if (right) right.inert = true;
    try {
      const response = await fetch(new URL('codeoss/if/games.json', document.baseURI), {cache:'no-store'});
      if (!response.ok) throw new Error('Game catalog HTTP ' + response.status);
      const data = await response.json();
      if (data.schema !== 'cinterforge.if.demo.v1' || !Array.isArray(data.games)) throw new Error('Invalid game catalog');
      if (!root.isConnected) return;
      const approved = data.games.filter(game => /^STORY-[A-Za-z0-9_-]+$/.test(game.id) && /^(?:z[1-8]|zblorb|zlb)$/.test(game.format || '') && /^games\/STORY-[A-Za-z0-9_-]+\/[A-Za-z0-9_. -]+$/.test(game.story || '') && /^[a-f0-9]{64}$/.test(game.story_sha256 || ''));
      const escapeTitle = value => String(value || '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
      const games = approved.map(game => this.registry.register({id:game.id, title:escapeTitle(game.title), description:'Interactive Fiction', kind:'game', category:'adventure', contentSource:'approved-catalog', availability:'unavailable', entry:{supportedPlayModes:['text'], approved:game}}));
      this.renderGallery(root, games);
      if (!games.length && hero) hero.textContent = 'No approved browser-playable games are published yet.';
    } catch (error) { if (root.isConnected && hero) hero.textContent = 'Game catalog unavailable: ' + error.message; }
  };
  LobbyWorkspace.prototype.renderGallery = function (root, games) {
    var self = this;
    var categories = ['All', 'Action', 'Adventure', 'Card', 'Casual', 'IFCCG', 'Indie', 'Puzzle', 'Strategy'];
    var rail = root.querySelector('[data-lobby-category-rail]');
    if (rail) rail.innerHTML = categories.map(function (category) { return '<button type="button" data-lobby-category="' + category.toLowerCase() + '"' + (category === 'All' ? ' aria-current="true"' : '') + '>' + category + '</button>'; }).join('');
    var hero = root.querySelector('[data-lobby-hero]');
    var featured = games.find(function (game) { return game.availability === 'available' || game.availability === 'installed'; }) || games[0];
    if (hero && featured) { var heroArt = featured.artwork && featured.artwork.hero || ''; hero.innerHTML = '<div class="lobby-hero__content"><span class="lobby-eyebrow">FEATURED GAME</span><h2>' + featured.title + '</h2><p>' + featured.description + '</p>' + self.renderPlayModeControls(featured) + '</div>'; if (heroArt) { hero.style.backgroundImage = 'linear-gradient(90deg, rgba(10,12,20,.94), rgba(10,12,20,.48)), url("' + heroArt + '")'; hero.style.backgroundPosition = 'center'; hero.style.backgroundSize = 'cover'; } }
    var shelves = root.querySelector('[data-lobby-shelves]');
    if (!shelves) return;
    var sections = [{ title: 'Top Arcade Games', description: 'Popular games in your library', entries: games.filter(function (g) { return g.availability === 'available' || g.availability === 'installed'; }) }, { title: 'IFCCG', description: 'Interactive fiction and card stories', entries: games.filter(function (g) { return g.kind === 'ifccg'; }) }, { title: 'Coming Soon', description: 'Planned experiences for Lobby', entries: games.filter(function (g) { return g.availability === 'planned'; }) }];
    shelves.innerHTML = sections.filter(function (section) { return section.entries.length; }).map(function (section) { var slug = section.title.toLowerCase().replace(/[^a-z]+/g, '-'); return '<section class="lobby-shelf" aria-labelledby="lobby-shelf-' + slug + '"><header><div><h2 id="lobby-shelf-' + slug + '">' + section.title + '</h2><p>' + section.description + '</p></div><div class="lobby-shelf__controls"><button type="button" class="lobby-shelf__previous" aria-label="Previous ' + section.title + ' page" disabled>‹</button><button type="button" class="lobby-shelf__next" aria-label="Next ' + section.title + ' page">›</button></div></header><div class="lobby-shelf__track" tabindex="0">' + section.entries.map(function (g) { return '<article class="lobby-game-card" data-game-id="' + g.id + '"><div class="lobby-game-card__art" aria-hidden="true"></div><span class="lobby-eyebrow">' + g.availability.toUpperCase() + '</span><h3>' + g.title + '</h3><p>' + g.description + '</p>' + self.renderPlayModeControls(g, true) + '</article>'; }).join('') + '</div></section>'; }).join('');
    // My Stories uses the title/Game card artwork. Keep conversation/save-state cards out of the Lobby catalog.
    root.querySelectorAll('.lobby-game-card').forEach(function (card) { var game = games.find(function (item) { return item.id === card.getAttribute('data-game-id'); }); var art = card.querySelector('.lobby-game-card__art'); var gameArt = game && game.artwork && game.artwork.game; if (art && gameArt) art.style.backgroundImage = 'url("' + gameArt + '")'; });
    root.querySelectorAll('[data-lobby-launch]').forEach(function (button) { button.disabled = button.disabled || !self.getPlayModes(games.find(function (game) { return game.id === button.getAttribute('data-lobby-launch'); })).length; button.onclick = function () { if (root.getAttribute('data-ifplayer-launching') === 'true') return; root.setAttribute('data-ifplayer-launching', 'true'); root.querySelectorAll('[data-lobby-launch]').forEach(function (item) { item.disabled = true; }); self.launch(button.getAttribute('data-lobby-launch'), { playMode: button.getAttribute('data-play-mode') || 'text', ifplayerTarget: button.getAttribute('data-ifplayer-target') || '' }).catch(function (error) { root.removeAttribute('data-ifplayer-launching'); root.querySelectorAll('[data-lobby-launch]').forEach(function (item) { item.disabled = false; }); console.warn('[Lobby] game launch failed', error); button.setAttribute('aria-describedby', 'lobby-launch-error'); var message = root.querySelector('#lobby-launch-error') || document.createElement('p'); message.id = 'lobby-launch-error'; message.className = 'lobby-launch-error'; message.textContent = 'This game is not available yet.'; if (!message.parentNode) button.parentNode.appendChild(message); }); }; });
    root.querySelectorAll('[data-lobby-category]').forEach(function (button) { button.onclick = function () { root.querySelectorAll('[data-lobby-category]').forEach(function (item) { item.removeAttribute('aria-current'); }); button.setAttribute('aria-current', 'true'); var category = button.getAttribute('data-lobby-category'); root.querySelectorAll('.lobby-game-card').forEach(function (card) { card.hidden = category !== 'all' && card.textContent.toLowerCase().indexOf(category) < 0; }); }; });
    root.querySelectorAll('.lobby-shelf').forEach(function (shelf) { var track = shelf.querySelector('.lobby-shelf__track'); var previous = shelf.querySelector('.lobby-shelf__previous'); var next = shelf.querySelector('.lobby-shelf__next'); var page = function () { return track.clientWidth; }; var sync = function () { previous.disabled = track.scrollLeft <= 1; next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1; }; previous.onclick = function () { track.scrollBy({ left: -page(), behavior: 'smooth' }); }; next.onclick = function () { track.scrollBy({ left: page(), behavior: 'smooth' }); }; track.addEventListener('wheel', function (event) { var horizontal = event.deltaX || 0; if (!horizontal || track.scrollWidth <= track.clientWidth) return; var atStart = track.scrollLeft <= 1 && horizontal < 0; var atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1 && horizontal > 0; if (atStart || atEnd) return; event.preventDefault(); event.stopPropagation(); track.scrollBy({ left: horizontal, top: 0, behavior: 'auto' }); }, { passive: false, capture: true }); track.addEventListener('scroll', sync, { passive: true }); window.addEventListener('resize', sync); sync(); });
    root.querySelectorAll('[data-lobby-directory-tab]').forEach(function (button) { button.onclick = function () { root.querySelectorAll('[data-lobby-directory-tab]').forEach(function (item) { item.setAttribute('aria-selected', item === button ? 'true' : 'false'); }); root.querySelectorAll('[data-lobby-directory-panel]').forEach(function (panel) { panel.hidden = panel.getAttribute('data-lobby-directory-panel') !== button.getAttribute('data-lobby-directory-tab'); }); }; });
    root.querySelectorAll('[data-lobby-action]').forEach(function (button) { button.onclick = function () { self.handleSocialAction(button.getAttribute('data-lobby-action'), button.getAttribute('data-friend-id')); }; });
  };
  LobbyWorkspace.prototype.handleSocialAction = function (action, friendId) {
    var capability = action === 'chat' ? 'chat' : 'achievements';
    var panel = document.querySelector('[data-lobby-' + capability + ']');
    return this.steam.capabilities().then(function (caps) {
      if (!caps[capability]) {
        if (panel) { var message = panel.querySelector('.lobby-panel__empty'); if (message) message.textContent = capability === 'chat' ? 'Chat is unavailable until Steam friends are connected.' : 'Achievements are unavailable until Steam achievements are connected.'; }
        return false;
      }
      if (panel) { var ready = panel.querySelector('.lobby-panel__empty'); if (ready) ready.textContent = friendId ? 'Opening ' + capability + ' for ' + friendId + '…' : 'Opening ' + capability + '…'; }
      return true;
    });
  };
  LobbyWorkspace.prototype.bindPlayControls = function () { var root = document.querySelector('[data-lobby]'); var surface = root && root.querySelector('[data-lobby-game-root]'); var slot = root && root.querySelector('[data-lobby-play-controls]'); var controls = surface && surface.querySelector('.lobby-game-surface__toolbar'); var screen = surface && surface.querySelector('.lobby-retro-screen'); if (!slot || !controls) return; slot.innerHTML = ''; var effects = document.createElement('button'); effects.type = 'button'; effects.className = 'lobby-action-button lobby-effects-toggle'; effects.textContent = 'Effects: On'; effects.setAttribute('aria-pressed', 'true'); effects.onclick = function () { var enabled = screen.getAttribute('data-effects') !== 'off'; screen.setAttribute('data-effects', enabled ? 'off' : 'on'); effects.textContent = enabled ? 'Effects: Off' : 'Effects: On'; effects.setAttribute('aria-pressed', enabled ? 'false' : 'true'); }; slot.appendChild(effects); slot.appendChild(controls); var save = document.createElement('button'); save.type = 'button'; save.className = 'lobby-action-button'; save.textContent = 'Save'; save.disabled = true; save.title = 'Save will be available when story persistence is connected.'; var quit = document.createElement('button'); quit.type = 'button'; quit.className = 'lobby-action-button'; quit.textContent = 'Quit'; quit.onclick = function () { this.returnToLibrary(); }.bind(this); slot.appendChild(save); slot.appendChild(quit); };
  LobbyWorkspace.prototype.enhanceDisplayProfileSelector = function (root) { var select = root && root.querySelector('[data-lobby-display-profile]'); if (!select || select.__lobbyComboboxReady) return; var options = Array.prototype.slice.call(select.options).sort(function (a, b) { return a.text.localeCompare(b.text); }); var selected = select.value; var wrap = document.createElement('div'); wrap.className = 'lobby-profile-combobox'; wrap.setAttribute('role', 'combobox'); wrap.setAttribute('aria-expanded', 'false'); wrap.setAttribute('aria-haspopup', 'listbox'); var input = document.createElement('input'); input.type = 'text'; input.value = select.options[select.selectedIndex].text; input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-label', 'Search display profiles'); var list = document.createElement('ul'); list.id = 'lobby-display-profile-options'; list.setAttribute('role', 'listbox'); options.forEach(function (option) { var item = document.createElement('li'); item.textContent = option.text; item.setAttribute('role', 'option'); item.dataset.value = option.value; list.appendChild(item); }); function close() { list.hidden = true; wrap.setAttribute('aria-expanded', 'false'); } function choose(value, label) { select.value = value; input.value = label; select.dispatchEvent(new Event('change')); close(); } input.onfocus = function () { list.hidden = false; wrap.setAttribute('aria-expanded', 'true'); filter(); }; input.oninput = filter; input.onkeydown = function (event) { if (event.key === 'Escape') close(); if (event.key === 'Enter') { var first = list.querySelector('[role="option"]:not([hidden])'); if (first) choose(first.dataset.value, first.textContent); } }; function filter() { var query = input.value.toLowerCase(); list.hidden = false; wrap.setAttribute('aria-expanded', 'true'); Array.prototype.forEach.call(list.children, function (item) { item.hidden = query && item.textContent.toLowerCase().indexOf(query) < 0; }); } Array.prototype.forEach.call(list.children, function (item) { item.onclick = function () { choose(item.dataset.value, item.textContent); }; }); select.hidden = true; wrap.appendChild(input); wrap.appendChild(list); select.parentNode.insertBefore(wrap, select); close(); select.__lobbyComboboxReady = true; };
  LobbyWorkspace.prototype.resetProfileCombobox = function (root) { var select = root && root.querySelector('[data-lobby-display-profile]'); var wrap = root && root.querySelector('.lobby-profile-combobox'); var input = wrap && wrap.querySelector('input'); var list = wrap && wrap.querySelector('[role="listbox"]'); if (!select || !wrap || !input || !list) return; var selectedLabel = function () { return select.options[select.selectedIndex] ? select.options[select.selectedIndex].text : ''; }; var close = function () { list.hidden = true; wrap.setAttribute('aria-expanded', 'false'); input.value = selectedLabel(); }; var filter = function () { var query = input.value.trim().toLowerCase(); list.hidden = false; wrap.setAttribute('aria-expanded', 'true'); Array.prototype.forEach.call(list.children, function (item) { item.hidden = !!query && item.textContent.toLowerCase().indexOf(query) < 0; }); }; input.onfocus = function () { input.value = ''; filter(); }; input.oninput = filter; input.onblur = function () { setTimeout(close, 120); }; input.onkeydown = function (event) { if (event.key === 'Escape') { event.preventDefault(); close(); input.blur(); } if (event.key === 'Enter') { var first = list.querySelector('[role="option"]:not([hidden])'); if (first) { first.click(); event.preventDefault(); } } }; close(); };
  /**
   * Put Lobby into game-takeover mode when a game owns the complete workspace.
   *
   * IFPlayer is a full application surface, not a panel inside the Lobby UI.
   * The Lobby DOM remains alive only as the lifecycle owner, while CSS removes
   * Lobby chrome from layout and stretches the game surface across the entire
   * workspace.  Keeping the DOM alive is important because the child viewer's
   * Quit message still needs a live Lobby controller to perform teardown and
   * restore the workspace that launched the game.
   *
   * @param {Object} context Active Lobby game-loader context.
   * @returns {void}
   */
  LobbyWorkspace.prototype.enterGameTakeover = function (context) {
    var root = document.querySelector('[data-lobby]');
    if (!root) return;
    // IFPlayer is identified by the mounted runtime, not by the Lobby play-mode
    // label. Shipping Lobby launches may still carry text/retro/modern as their
    // presentation choice even though the selected package is IFPlayer. Once
    // IFPlayer has mounted, it owns the whole CinterForge application surface.
    var ifplayerMounted = !!(context && context.ifplayerMounted);
    var ifplayerSurface = !!(context && context.surfaceRoot &&
      context.surfaceRoot.getAttribute('data-lobby-embedded-viewer') === 'ifplayer');
    var shouldTakeOver = !!(context && (context.playMode === 'ifplayer' || ifplayerMounted || ifplayerSurface));
    if (!shouldTakeOver) {
      this.exitGameTakeover();
      return;
    }

    root.setAttribute('data-lobby-game-takeover', 'ifplayer');

    // Preserve the exact host layout before changing it. The SASS also defines
    // this takeover geometry, but the runtime must not depend on a generated CSS
    // rebuild to hide Lobby chrome. Restore these exact inline/hidden states on exit.
    if (!this._gameTakeoverRegionState) {
      var capture = function (element) {
        if (!element) return null;
        return {
          element: element,
          hidden: element.hidden,
          style: element.getAttribute('style')
        };
      };
      var regions = [
        root,
        root.querySelector(':scope > .ws-lobby__toolbar'),
        root.querySelector(':scope > .ws-lobby__left'),
        root.querySelector(':scope > .ws-lobby__right'),
        root.querySelector(':scope > .ws__bottom'),
        root.querySelector(':scope > .ws-lobby__canvas'),
        root.querySelector(':scope > .ws-lobby__canvas > .canvas-toolbar'),
        root.querySelector(':scope > .ws-lobby__canvas > [data-lobby-view]'),
        root.querySelector('[data-lobby-game-root]'),
        root.querySelector('[data-ifplayer-viewer]'),
        root.querySelector('[data-ifplayer-viewer-toolbar]'),
        root.querySelector('[data-ifplayer-viewer-mount]')
      ];
      this._gameTakeoverRegionState = regions.map(capture).filter(Boolean);
    }

    var hideHostRegion = function (element) {
      if (!element) return;
      element.hidden = true;
      element.style.display = 'none';
    };
    hideHostRegion(root.querySelector(':scope > .ws-lobby__toolbar'));
    hideHostRegion(root.querySelector(':scope > .ws-lobby__left'));
    hideHostRegion(root.querySelector(':scope > .ws-lobby__right'));
    hideHostRegion(root.querySelector(':scope > .ws__bottom'));
    hideHostRegion(root.querySelector(':scope > .ws-lobby__canvas > .canvas-toolbar'));
    hideHostRegion(root.querySelector('[data-ifplayer-viewer-toolbar]'));

    // Fill the Lobby workspace with the direct IFPlayer DOM. The IFPlayer keeps
    // its own top status/title bar, including Score, Play/Solve and Quit.
    root.style.gap = '0';
    root.style.gridTemplateColumns = 'minmax(0, 1fr)';
    root.style.gridTemplateRows = 'minmax(0, 1fr)';
    root.style.gridTemplateAreas = '"canvas"';
    var canvas = root.querySelector(':scope > .ws-lobby__canvas');
    if (canvas) {
      canvas.style.gridArea = 'canvas';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.minWidth = '0';
      canvas.style.minHeight = '0';
      canvas.style.padding = '0';
      canvas.style.gap = '0';
      canvas.style.border = '0';
      canvas.style.borderRadius = '0';
      canvas.style.overflow = 'hidden';
      canvas.style.gridTemplateColumns = 'minmax(0, 1fr)';
      canvas.style.gridTemplateRows = 'minmax(0, 1fr)';
      canvas.style.gridTemplateAreas = '"canvas-view"';
    }
    var view = root.querySelector(':scope > .ws-lobby__canvas > [data-lobby-view]');
    if (view) {
      view.style.gridArea = 'canvas-view';
      view.style.width = '100%';
      view.style.height = '100%';
      view.style.maxHeight = 'none';
      view.style.minWidth = '0';
      view.style.minHeight = '0';
      view.style.padding = '0';
      view.style.margin = '0';
      view.style.border = '0';
      view.style.overflow = 'hidden';
    }
    var surface = root.querySelector('[data-lobby-game-root]');
    if (surface) {
      surface.hidden = false;
      // Kevin's game surface is the authoritative drawable CinterForge box.
      // Keep IFPlayer inside it so the host status bar / outer trim are excluded
      // naturally by the workspace layout instead of guessed viewport offsets.
      surface.style.position = 'relative';
      surface.style.width = '100%';
      surface.style.height = '100%';
      surface.style.minWidth = '0';
      surface.style.minHeight = '0';
      surface.style.margin = '0';
      surface.style.padding = '0';
      surface.style.border = '0';
      surface.style.overflow = 'hidden';
    }
    var viewer = root.querySelector('[data-ifplayer-viewer]');
    if (viewer) {
      viewer.hidden = false;
      // Bind to the game-surface rectangle, NOT the browser/WebView viewport.
      viewer.style.position = 'absolute';
      viewer.style.inset = '0';
      viewer.style.width = 'auto';
      viewer.style.height = 'auto';
      viewer.style.maxWidth = 'none';
      viewer.style.maxHeight = 'none';
      viewer.style.margin = '0';
      viewer.style.zIndex = '1';
      viewer.style.overflow = 'hidden';
    }
    var viewerMount = root.querySelector('[data-ifplayer-viewer-mount]');
    if (viewerMount) {
      viewerMount.style.top = '0';
      viewerMount.style.left = '0';
      viewerMount.style.right = '0';
      viewerMount.style.bottom = '0';
      viewerMount.style.width = '100%';
      viewerMount.style.height = '100%';
    }

    // IFPlayer owns keyboard input while it owns the application surface.
    // Remove CinterForge's capture-phase key binder entirely so keydown/keyup
    // pairs cannot be split between the host and nested game iframe.
    if (window.CinterKeybindingManager && typeof window.CinterKeybindingManager.suspend === 'function') {
      window.CinterKeybindingManager.suspend();
    }

    // Diagnostic only: trace bare Shift at the CinterForge/Lobby document boundary.
    // This listener deliberately does not prevent, stop, synthesize, or forward the event.
    if (!this._gameTakeoverShiftTrace) {
      this._gameTakeoverShiftTrace = function (event) {
        if (event.code !== 'ShiftLeft' && event.code !== 'ShiftRight' && event.key !== 'Shift') return;
        console.info('[shift-trace:lobby]', {
          type: event.type, key: event.key, code: event.code, location: event.location,
          shiftKey: event.shiftKey, repeat: event.repeat, defaultPrevented: event.defaultPrevented,
          target: event.target && (event.target.id || event.target.tagName || event.target.className || '')
        });
      };
      window.addEventListener('keydown', this._gameTakeoverShiftTrace, true);
      window.addEventListener('keyup', this._gameTakeoverShiftTrace, true);
    }

    // The long-lived CinterForge Babylon renderer is not visible during the
    // takeover. Suspend it before IFPlayer claims GPU/input resources; the scene
    // remains intact and is resumed when the view exits.
    this._gameTakeoverHost3D = this.gCinter && this.gCinter.g3D ? this.gCinter.g3D : null;
    if (this._gameTakeoverHost3D && typeof this._gameTakeoverHost3D.SuspendRendering === 'function') {
      this._gameTakeoverHost3D.SuspendRendering();
    }

    // IFPlayer owns the entire application surface during takeover. The global
    // CinterForge header lives outside the Lobby DOM, so preserve and hide every
    // header control as one reversible lifecycle state rather than chasing the
    // workspace switcher alone. Quit/exit restores each element exactly as it
    // was before IFPlayer launched.
    if (!this._gameTakeoverGlobalChromeState) {
      var chromeSelectors = [
        '[data-workspace-switcher]',
        '#CinterButton',
        '#ProfileIdentity',
        '#ProfileButton',
        '#HelpButton',
        '#status'
      ];
      this._gameTakeoverGlobalChromeState = chromeSelectors.map(function (selector) {
        var element = document.querySelector(selector);
        if (!element) return null;
        var state = {
          element: element,
          hidden: element.hidden,
          display: element.style.display
        };
        element.hidden = true;
        element.style.display = 'none';
        return state;
      }).filter(Boolean);
    }

    // Host takeover happens after the embedded IFPlayer starts initializing.
    // Give keyboard ownership back to Player after this final host layout change.
    var focusPlayerCommand = function () {
      var input = document.getElementById('session-input');
      if (!input || !document.body.classList.contains('session-mode')) return;
      try { global.focus(); } catch (_) { }
      try { input.focus({ preventScroll: true }); } catch (_) { try { input.focus(); } catch (_) { } }
    };
    requestAnimationFrame(function () { requestAnimationFrame(focusPlayerCommand); });
    setTimeout(focusPlayerCommand, 120);
  };

  /**
   * Restore Lobby's normal workspace geometry after a full-surface game exits.
   * This also restores global workspace navigation to precisely the visibility
   * state it had before IFPlayer took over the application surface.
   * @returns {void}
   */
  LobbyWorkspace.prototype.exitGameTakeover = function () {
    var root = document.querySelector('[data-lobby]');
    if (root) root.removeAttribute('data-lobby-game-takeover');

    // Restore CinterForge shortcuts only after the embedded game relinquishes
    // the application surface. resume() also starts from a clean key state.
    if (this._gameTakeoverShiftTrace) {
      window.removeEventListener('keydown', this._gameTakeoverShiftTrace, true);
      window.removeEventListener('keyup', this._gameTakeoverShiftTrace, true);
      this._gameTakeoverShiftTrace = null;
    }
    if (window.CinterKeybindingManager && typeof window.CinterKeybindingManager.resume === 'function') {
      window.CinterKeybindingManager.resume();
    }
    if (this._gameTakeoverHost3D && typeof this._gameTakeoverHost3D.ResumeRendering === 'function') {
      this._gameTakeoverHost3D.ResumeRendering();
    }
    this._gameTakeoverHost3D = null;

    var regionState = this._gameTakeoverRegionState || [];
    regionState.forEach(function (state) {
      if (!state || !state.element) return;
      state.element.hidden = state.hidden;
      if (state.style === null || state.style === undefined) state.element.removeAttribute('style');
      else state.element.setAttribute('style', state.style);
    });
    this._gameTakeoverRegionState = null;

    var chromeState = this._gameTakeoverGlobalChromeState || [];
    chromeState.forEach(function (state) {
      if (!state || !state.element) return;
      state.element.hidden = state.hidden;
      state.element.style.display = state.display;
    });
    this._gameTakeoverGlobalChromeState = null;
  };

  LobbyWorkspace.prototype.launch = function (id, options) { var self = this; return this.loader.load(id, options).then(function (context) { var root = document.querySelector('[data-lobby]'); var library = root && root.querySelector('.lobby-library'); var surface = root && root.querySelector('[data-lobby-game-root]'); if (root) { root.setAttribute('data-lobby-mode', 'play'); root.setAttribute('data-lobby-play-mode', context.playMode || 'text'); } if (library) library.hidden = true; if (surface) { surface.hidden = false; surface.setAttribute('data-play-mode', context.playMode || 'text'); } self.enterGameTakeover(context); self.bindPlayControls(); self.enhanceDisplayProfileSelector(root); self.resetProfileCombobox(root); return context; }); };
  LobbyWorkspace.prototype.returnToLibrary = function () { var self = this; var returnWorkspace = this.loader.active && this.loader.active.context ? String(this.loader.active.context.returnWorkspace || '').trim() : ''; return this.loader.unload().then(function () { var root = document.querySelector('[data-lobby]'); var library = root && root.querySelector('.lobby-library'); var surface = root && root.querySelector('[data-lobby-game-root]'); var controls = root && root.querySelector('[data-lobby-play-controls]'); self.exitGameTakeover(); if (root) { root.setAttribute('data-lobby-mode', 'browse'); root.removeAttribute('data-lobby-play-mode'); } if (surface) { var packageRoot = surface.querySelector('[data-lobby-game-package-root]'); surface.hidden = true; if (packageRoot) { packageRoot.innerHTML = ''; packageRoot.hidden = false; } surface.removeAttribute('data-play-mode'); surface.removeAttribute('data-lobby-embedded-viewer'); } if (controls) controls.innerHTML = ''; if (library) library.hidden = false; if (returnWorkspace && returnWorkspace !== 'Lobby' && self.gCinter && typeof self.gCinter.WorkspaceButtonClicked === 'function') { self.gCinter.WorkspaceButtonClicked(returnWorkspace); return; } self.renderBrowse(); }); };
  LobbyWorkspace.prototype.HandleCommand = function (command) { var name = String(command && (command.name || command.action || command.value) || ''); if (name === 'toggle-left-drawer') return this.toggleDrawer('left'); if (name === 'toggle-right-drawer') return this.toggleDrawer('right'); if (name === 'return-to-library') return this.returnToLibrary(); return false; };
  global.LobbyWorkspace = LobbyWorkspace;
  global.LobbyDisplayProfiles = global.LobbyDisplayProfiles || {
    modern: { id: 'modern', label: 'Modern', accessible: true },
    'apple-ii': { id: 'apple-ii', label: 'Apple II', accessible: true, resolution: { columns: 40, rows: 24 }, palette: { foreground: '#66FF66', background: '#001400', accent: '#B8FFB8' }, cursor: 'block', input: 'full ASCII keyboard', renderingModel: 'raster', timing: 'critical' },
    'commodore-pet': { id: 'commodore-pet', label: 'Commodore PET', accessible: true, resolution: { columns: 40, rows: 25 }, palette: { foreground: '#B7B7B7', background: '#1A1A1A', accent: '#FFFFFF' }, cursor: 'block', input: 'integrated keyboard', renderingModel: 'character-cell', timing: 'high' },
    'commodore-vic-20': { id: 'commodore-vic-20', label: 'Commodore VIC-20', accessible: true, resolution: { columns: 22, rows: 23 }, palette: { foreground: '#8FE8E8', background: '#18243D', accent: '#FFFFFF' }, cursor: 'block', input: 'full keyboard', renderingModel: 'character-cell', timing: 'high' },
    'commodore-64': { id: 'commodore-64', label: 'Commodore 64', accessible: true, resolution: { columns: 40, rows: 25 }, palette: { foreground: '#A8A8A8', background: '#352879' }, input: 'keyboard', renderingModel: 'character-cell' },
    'atari-400-800': { id: 'atari-400-800', label: 'Atari 400/800', accessible: true, resolution: { columns: 40, rows: 24 }, palette: { foreground: '#FFB84D', background: '#160900', accent: '#FFE0A3' }, cursor: 'block', input: 'full keyboard', renderingModel: 'raster', timing: 'critical' },
    'zx-spectrum': { id: 'zx-spectrum', label: 'ZX Spectrum', accessible: true, resolution: { columns: 256, rows: 192 }, palette: { foreground: '#FFFFFF', background: '#0000AA', accent: '#FFFF00' }, cursor: 'block', input: 'rubber-key keyboard', renderingModel: 'raster', timing: 'critical' },
    'bbc-micro': { id: 'bbc-micro', label: 'BBC Micro', accessible: true, resolution: { columns: 40, rows: 25 }, palette: { foreground: '#33FF33', background: '#001800', accent: '#FFFF33' }, cursor: 'block', input: 'full keyboard', renderingModel: 'raster', timing: 'high' },
    'msx1': { id: 'msx1', label: 'MSX1', accessible: true, resolution: { columns: 40, rows: 24 }, palette: { foreground: '#FFFFFF', background: '#183A8A', accent: '#FF4444' }, cursor: 'block', input: 'full keyboard', renderingModel: 'tile-and-sprite', timing: 'high' },
    'amstrad-cpc': { id: 'amstrad-cpc', label: 'Amstrad CPC', accessible: true, resolution: { columns: 320, rows: 200 }, palette: { foreground: '#FFFF00', background: '#000080', accent: '#00FFFF' }, cursor: 'block', input: 'full keyboard', renderingModel: 'raster', timing: 'high' },
    'ibm-pc-cga': { id: 'ibm-pc-cga', label: 'IBM PC with CGA', accessible: true, resolution: { columns: 80, rows: 25 }, palette: { foreground: '#55FFFF', background: '#0000AA', accent: '#FF55FF' }, cursor: 'underline', input: 'IBM PC 83-key keyboard', renderingModel: 'character-cell', timing: 'high' },
    'ibm-pc-ega': { id: 'ibm-pc-ega', label: 'IBM PC with EGA', accessible: true, resolution: { columns: 80, rows: 25 }, palette: { foreground: '#FFFF55', background: '#000055', accent: '#55FF55' }, cursor: 'underline', input: 'IBM PC 84/101-key keyboard', renderingModel: 'character-cell', timing: 'medium' },
    'ibm-pc-vga': { id: 'ibm-pc-vga', label: 'IBM PC with VGA', accessible: true, resolution: { columns: 80, rows: 25 }, palette: { foreground: '#E0E0E0', background: '#101820', accent: '#55AAFF' }, cursor: 'underline', input: 'IBM PC 101-key keyboard', renderingModel: 'windowed-framebuffer', timing: 'medium' },
    'vt100-terminal': { id: 'vt100-terminal', label: 'DEC VT100 Terminal', accessible: true, resolution: { columns: 80, rows: 24 }, palette: { foreground: '#33FF33', background: '#001800', accent: '#99FF99' }, cursor: 'block', input: 'ANSI terminal keyboard', renderingModel: 'terminal-stream', timing: 'high' },
    'unix-ansi-terminal': { id: 'unix-ansi-terminal', label: 'Unix ANSI Terminal', accessible: true, resolution: { columns: 80, rows: 24 }, palette: { foreground: '#FFB000', background: '#050505', accent: '#FFFF66' }, cursor: 'block', input: 'host keyboard mapped to terminal', renderingModel: 'terminal-stream', timing: 'medium' },
    'macintosh-128k': { id: 'macintosh-128k', label: 'Macintosh 128K', accessible: true, resolution: { columns: 512, rows: 342 }, palette: { foreground: '#000000', background: '#FFFFFF' }, cursor: 'bar', input: 'Mac keyboard', renderingModel: 'windowed-framebuffer', timing: 'medium' },
    'atari-st': { id: 'atari-st', label: 'Atari ST', accessible: true, resolution: { columns: 320, rows: 200 }, palette: { foreground: '#202020', background: '#C0C0C0', accent: '#000080' }, cursor: 'bar', input: 'full keyboard', renderingModel: 'windowed-framebuffer', timing: 'medium' },
    'amiga-ocs': { id: 'amiga-ocs', label: 'Amiga OCS', accessible: true, resolution: { columns: 320, rows: 200 }, palette: { foreground: '#FFFFFF', background: '#0055AA', accent: '#FF8800' }, cursor: 'bar', input: 'full keyboard', renderingModel: 'windowed-framebuffer', timing: 'critical' },
    'trs-80': { id: 'trs-80', label: 'TRS-80', accessible: true, resolution: { columns: 64, rows: 16 }, palette: { foreground: '#D8D8D8', background: '#000000' }, input: 'keyboard', renderingModel: 'character-cell' }
  };
  global.applyLobbyDisplayProfile = function (screen, profileId) { var profile = global.LobbyDisplayProfiles[profileId] || global.LobbyDisplayProfiles.modern; var columns = Number(profile.resolution && profile.resolution.columns) || 80; var scale = Math.max(.85, Math.min(1.8, 80 / columns)); screen.setAttribute('data-display-profile', profile.id); screen.style.setProperty('--retro-fg', profile.palette && profile.palette.foreground || '#d8d8d8'); screen.style.setProperty('--retro-bg', profile.palette && profile.palette.background || '#050505'); screen.style.setProperty('--retro-accent', profile.palette && (profile.palette.accent || profile.palette.foreground) || '#ffffff'); screen.style.setProperty('--retro-font-scale', scale); screen.style.setProperty('--retro-font-family', profile.fontFamily || 'Courier New, monospace'); };
  global.LobbyGamePackages = global.LobbyGamePackages || {};
  ['sample-solitaire', 'sample-puzzle', 'sample-retro-racer', 'sample-dungeon', 'sample-word', 'sample-sports'].forEach(function (id) { global.LobbyGamePackages[id] = { mount: function (context) { var surface = context.mountRoot; if (!surface) return; var profiles = Object.keys(global.LobbyDisplayProfiles || {}); surface.innerHTML = '<div class="lobby-game-surface__toolbar"><label for="lobby-display-profile">Display profile</label><select id="lobby-display-profile" data-lobby-display-profile>' + profiles.map(function (profile) { var item = global.LobbyDisplayProfiles[profile]; return '<option value="' + profile + '"' + (profile === context.displayProfile ? ' selected' : '') + '>' + item.label + '</option>'; }).join('') + '</select></div><div class="lobby-retro-screen" data-display-profile="' + context.displayProfile + '"><span class="lobby-eyebrow">SAMPLE GAME</span><h2>' + context.manifest.title + '</h2><p>' + context.manifest.description + '</p><div class="lobby-retro-screen__prompt">READY.<br>&gt; PLAY_' + context.manifest.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '</div><p class="lobby-retro-screen__hint">This sample surface will become the game-defined presentation layer.</p></div>'; var selector = surface.querySelector('[data-lobby-display-profile]'); var screen = surface.querySelector('.lobby-retro-screen'); if (screen) global.applyLobbyDisplayProfile(screen, context.displayProfile); if (selector) selector.onchange = function () { context.displayProfile = selector.value; global.applyLobbyDisplayProfile(screen, context.displayProfile); }; }, unmount: function (context) { if (context && context.mountRoot) context.mountRoot.innerHTML = ''; } }; });
  global.LobbyGamePackages['colossal-cave-adventure'] = global.LobbyGamePackages['sample-solitaire'];
  global.LobbyGamePackages['zork-1'] = global.LobbyGamePackages['sample-solitaire'];
  global.LobbyMountIFMonitor = function (context) {
    if (!context || !context.mountRoot || !context.manifest || context.manifest.kind !== 'ifccg') return;
    var screen = context.mountRoot.querySelector('.lobby-retro-screen');
    if (context.playMode && context.playMode !== 'text') {
      if (screen) { screen.setAttribute('data-play-mode', context.playMode); screen.innerHTML = '<span class="lobby-eyebrow">' + context.playMode.toUpperCase() + ' PLAY HOOK</span><h2>' + context.manifest.title + '</h2><p>This runtime is reserved for the ' + context.playMode + ' presentation. Engineering can mount its interpreter, map, scene, and state adapters through the Lobby game context.</p><p class="lobby-retro-screen__hint">Runtime hook ready · session ' + context.sessionId + '</p>'; }
      return;
    }
    if (!screen || screen.querySelector('[data-if-monitor]')) return;
    var prompt = screen.querySelector('.lobby-retro-screen__prompt');
    var transcript = document.createElement('div');
    transcript.className = 'lobby-if-monitor__transcript';
    transcript.setAttribute('data-if-transcript', '');
    var form = document.createElement('form');
    form.className = 'lobby-if-monitor__form';
    form.setAttribute('data-if-monitor', '');
    form.innerHTML = '<label for="lobby-if-command">Command</label><input id="lobby-if-command" class="lobby-if-monitor__input" autocomplete="off" spellcheck="false" placeholder="What do you want to do?" aria-label="Interactive fiction command"><button type="submit" class="lobby-action-button">Enter</button>';
    var input = form.querySelector('input');
    var append = function (role, text) { var line = document.createElement('div'); line.className = 'lobby-if-monitor__line lobby-if-monitor__line--' + role; line.textContent = text; transcript.appendChild(line); transcript.scrollTop = transcript.scrollHeight; };
    var history = context.ifCommandHistory || (context.ifCommandHistory = []);
    var historyIndex = history.length;
    append('system', 'The interpreter hook is ready. Enter a command to begin.');
    if (prompt) prompt.replaceWith(transcript);
    screen.appendChild(form);
    form.onsubmit = function (event) {
      event.preventDefault();
      var command = input.value.trim();
      if (!command) return;
      history.push(command); historyIndex = history.length; input.value = '';
      append('command', '> ' + command);
      if (typeof global.LobbyIFInterpreter === 'function') {
        Promise.resolve(global.LobbyIFInterpreter(command, context)).then(function (reply) { append('output', String(reply || '')); }).catch(function () { append('system', 'The IF interpreter could not answer this command yet.'); });
      } else {
        append('output', 'Interpreter hook received: ' + command);
      }
      input.focus();
    };
    input.onkeydown = function (event) {
      if (event.key === 'ArrowUp' && history.length) { event.preventDefault(); historyIndex = Math.max(0, historyIndex - 1); input.value = history[historyIndex]; }
      if (event.key === 'ArrowDown' && history.length) { event.preventDefault(); historyIndex = Math.min(history.length, historyIndex + 1); input.value = historyIndex === history.length ? '' : history[historyIndex]; }
    };
    setTimeout(function () { input.focus(); }, 0);
  };
  Object.keys(global.LobbyGamePackages).forEach(function (id) { var pkg = global.LobbyGamePackages[id]; if (!pkg || pkg.__ifMonitorWrapped) return; var mount = pkg.mount; pkg.mount = function (context) { mount(context); global.LobbyMountIFMonitor(context); }; pkg.__ifMonitorWrapped = true; });
  global.LaunchLobbyGame = function (id, options) { var ws = global.Cinter && global.Cinter.gWorkspaces ? global.Cinter.gWorkspaces.Lobby : null; return ws ? ws.launch(id, options) : Promise.reject(new Error('Lobby is unavailable')); };
})(window);
