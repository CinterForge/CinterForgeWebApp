//========= Copyright 2025+, CinterForge, Inc. All rights reserved. ============
//
// Purpose: Collection workspace developer/debug command surface.
//
// Collection is the normal starting point for many CinterForge development
// workflows, so it is also the most useful place to expose temporary or
// engineering-only launch commands.  The visible Debug command is projected into Collection's existing action popover
// by CollectionSidebarController.  This class owns only the command behavior: it
// translates the IFPlayer launch into an ordinary CinterForge workspace transition.
//
// IFPlayer itself is NOT mounted by Collection.  Collection records itself as
// the return workspace, asks Cinter to enter Lobby, and leaves a pending Lobby
// launch request.  Lobby then owns the game surface and the IFPlayer iframe in
// exactly the same way it will for shipping game launches.  When IFPlayer's Quit
// completes backend shutdown, Lobby consumes the close message and switches Cinter
// back to the recorded Collection workspace.  Collection's existing teardown /
// re-entry persistence restores the user's gallery/sidebar context.
//
// This separation is intentional:
//   * Collection owns only the Debug command.
//   * Cinter owns workspace switching.
//   * Lobby owns the embedded viewer state.
//   * Cinter owns starting the IFPlayer supervisor process.
//   * IFPlayer owns shutting down its four runtimes.
//=============================================================================
(function (global) {
  'use strict';

  class CCollectionDebugMenu {
    /**
     * Queue a Lobby-owned all-mode IFPlayer session and enter Lobby.
     *
     * The pending launch request is written before switching workspaces because
     * Cinter tears Collection down during WorkspaceButtonClicked().  Lobby consumes
     * this request from its normal enter event after its own HTML exists.
     * @param {Object} cinter Global Cinter application controller.
     * @returns {Promise<void>} Resolves once the workspace transition is queued.
     */
    static async LaunchIFPlayerAll(cinter) {
      if (!cinter || typeof cinter.WorkspaceButtonClicked !== 'function') {
        throw new Error('Cinter workspace controller is unavailable');
      }

      var returnWorkspace = String(cinter.gCurrentWorkspaceName || cinter.gCurrentWorkspace || 'Collection').trim() || 'Collection';
      cinter.gPendingLobbyLaunch = {
        gameId: 'colossal-cave-adventure',
        options: {
          playMode: 'ifplayer',
          returnWorkspace: returnWorkspace,
          debugSession: 'ifplayer-all',
          runtimeHooks: {
            launchMode: 'all'
          }
        }
      };

      if (typeof cinter.UpdateStatusBar === 'function') {
        cinter.UpdateStatusBar('Launching IFPlayer (All)…', {
          state: 'info',
          origin: 'Collection.Debug'
        });
      }
      cinter.WorkspaceButtonClicked('Lobby');
    }
  }

  global.CCollectionDebugMenu = CCollectionDebugMenu;
})(window);
