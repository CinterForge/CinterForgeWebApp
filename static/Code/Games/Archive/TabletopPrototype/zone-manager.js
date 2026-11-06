/**
 * CinterForge Tabletop - Zone Manager (MVP)
 * Purpose: Bridges the gap between DOM interactions (CardsJS) and the State Engine.
 * 
 * It observes the Tabletop viewport and updates the State Engine when 
 * cards move between zones.
 */

class TabletopZoneManager {
    constructor(engine, viewportSelector) {
        this.engine = engine;
        this.viewport = document.querySelector(viewportSelector);
        this.init();
    }

    init() {
        if (!this.viewport) {
            console.error("TabletopZoneManager: Viewport not found.");
            return;
        }

        // We use Event Delegation to catch card movement/drop events
        this.viewport.addEventListener('drop', (event) => this.handleDrop(event));
        
        // In a real CardsJS implementation, we would hook into their 
        // specific 'onDragEnd' or 'onDrop' callback.
        console.log("TabletopZoneManager: Initialized and observing:", this.viewport);
    }

    /**
     * Handles the logic when a card is dropped into a new zone.
     * @param {Event} event 
     */
    handleDrop(event) {
        event.preventDefault();

        // 1. Identify the Card being moved (via data-card-id)
        const cardElement = event.target.closest('[data-card-id]');
        if (!cardElement) return;

        const cardId = cardElement.getAttribute('data-card-id');

        // 2. Identify the Target Zone (via data-zone)
        const targetZoneElement = event.target.closest('[data-zone]');
        if (!targetZoneElement) return;

        const newZoneId = targetZoneElement.getAttribute('data-zone');

        // 3. Identify the Source Zone (we must track where the card *was*)
        // For MVP, we assume the engine knows or we find the previous parent.
        const oldZoneElement = cardElement.parentElement.closest('[data-zone]');
        const oldZoneId = oldZoneElement ? oldZoneElement.getAttribute('data-zone') : 'unknown';

        if (oldZoneId !== 'unknown' && oldZoneId !== newZoneId) {
            console.log(`[ZoneManager] Moving ${cardId} from ${oldZoneId} to ${newZoneId}`);
            
            // 4. Update the Engine
            try {
                this.engine.moveCard(cardId, oldZoneId, newZoneId);
            } catch (error) {
                console.error("[ZoneManager] Move failed:", error.message);
            }
        }
    }
}

window.TabletopZoneManager = TabletopZoneManager;
