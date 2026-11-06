/*

PluginWorkspace — placeholder workspace for plugin/Photoshop tooling.

*/

PluginWorkspace = function () {
};

PluginWorkspace.prototype = {

    constructor: PluginWorkspace,

    init: function (cinter, properties, callback) {
        this.properties = properties

        this.gCinter = cinter
        this.childViews = ["Forge"]
        this.initializedPromptText = false
        callback()
    },

    FillOptions: function () {
        this.gCinter.ShowHTML();
        for (view of this.childViews) {
            this.gCinter.gWorkspaces[view].FillOptions()
        }
    },

    HandleEvent: function (cinter, e) {
        for (view of this.childViews) {
            if (this.gCinter.gWorkspaces[view].HandleEvent(cinter, e)) {
                return true
            }
        }
        return false;
    },

    HandleCommand: function (optionSelected) {
        for (view of this.childViews) {
            if (this.gCinter.gWorkspaces[view].FillOptions(optionSelected)) {
                return true
            }
        }
        return false;
    },
    SyncHiddenGenerateFields: function (optionSelected) {
        this.gCinter.gWorkspaces[view].SyncHiddenGenerateFields(optionSelected)
    }

};
