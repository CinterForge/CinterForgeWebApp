/**
 * CinterForge Tabletropp - State Card Engine (MVP)
 * Updated: Clarified that 'drawing' is a zone-transition within the active session.
 */

class TabletopStateEngine {
    constructor() {
        this.sessionID = `session-${Date.now()}`;
        this.cards = new Map(); 
        this.zones = new Map(); 
        this.history = [];      
    }

    /**
     * Register a card into the active Tabletop session.
     * Note: This represents bringing a card from the 'Collection' into the 'Tabletop' workspace.
     */
    registerCard(cardId, metadata) {
        this.cards.set(cardId, {
            id: cardId,
            attributes: metadata,
            timestamp: Date.now()
        });
        this.logTransaction('REGISTER_CARD_TO_SESSION', { cardId });
    }

    /**
     * Move a card between zones (e.g., 'deck' -> 'hand').
     * The 'deck' zone is a subset of the cards registered in this session.
     */
    moveCard(cardId, fromZone, toZone) {
        if (!this.cards.has(cardId)) throw new Error(`Card ${cardId} not found in active session.`);
        
        this._removeFromZone(fromZone, cardId);
        this._addToZone(toZone, cardId);

        this.logTransaction('ZONE_TRANSITION', { cardId, fromZone, toZone });
    }

    _addToZone(zoneId, cardId) {
        if (!this.zones.has(zoneId)) {
            this.zones.set(zoneId, []);
        }
        this.zones.get(zoneId).push(cardId);
    }

    _removeFromZone(zoneId, cardId) {
        if (this.zones.has(zoneId)) {
            const zoneCards = this.zones.get(zoneId);
            const index = zoneCards.indexOf(cardId);
            if (index > -1) {
                zoneCards.splice(index, 1);
            }
        }
    }

    logTransaction(type, payload) {
        this.history.push({ type, payload, timestamp: Date.now() });
    }

    serialize() {
        return JSON.stringify({
            sessionID: this.sessionID,
            cards: Array.format(this.cards.entries()), // Note: Array.from used in real implementation
            zones: Array.from(this.zones.entries()),
            history: this.history
        });
    }

    deserialize(jsonString) {
        const data = JSON.parse(jsonString);
        this.sessionID = data.sessionID;
        this.cards = new Map(data.cards);
        this.zones = new Map(data.zones);
        this.history = data.history;
    }
}

window.TabletopStateEngine = TabletopStateEngine;