// Vault owns its workspace state; Collection owns the shared browser and inspector.
function VaultWorkspace() {}
VaultWorkspace.prototype = Object.create(CollectionWorkspace.prototype);
VaultWorkspace.prototype.constructor = VaultWorkspace;
VaultWorkspace.prototype.init = function (cinter, properties, callback) {
    CollectionWorkspace.prototype.init.call(this, cinter, properties);
    this._vaultOnly = true;
    this.cardfileGridStorageKey = "cinter.vault.cardfileGridMode";
    this.cardfileGridMode = this.loadCardfileGridMode();
    if (typeof callback === "function") callback();
};
