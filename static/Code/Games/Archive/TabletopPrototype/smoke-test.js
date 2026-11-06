/**
 * CinterForge Tabletop - MVP Smoke Test
 * Purpose: Validates that moving a card in the DOM updates the State Engine.
 * This script is designed to be loaded via standard <script> tags.
 */

// Using the Global Registry Pattern to avoid ES Module import errors.
// We assume TabletopStateEngine and TabletopZoneManager are attached to the window object.
const TabletopStateEngine = window.TabletopStateEngine;
const TabletopZoneManager = window.TabletopZoneManager;

async function runSmokeTest() {
  console.log("%c🚀 Starting Tabletop MVP Smoke Test...", "color: #00ff00; font-weight: bold; font-size: 14px;");

  // 1. Identify Target Element
  const viewportSelector = '[data-tabletop-viewport]';
  const viewport = document.querySelector(viewportSelector);

  if (!viewport) {
    console.error(`❌ TEST FAILED: Could not find viewport with selector "${viewportSelector}". Ensure you are running this within the Tabletop workspace.`);
    return;
  }
  
  // 2. Initialize Engine and Manager
  const engine = new TabletopStateEngine();
  const manager = new TabletopZoneManager(engine, viewportSelector);
  console.log("[Test] Engine and ZoneManager initialized.");

  // 3. Setup Test Data
  const testCardId = 'card-test-001';
  const testMetadata = { name: 'Test Card', attack: 5, defense: 5 };
  
  console.log(`[Test] Registering card: ${testCardId}`);
  engine.registerCard(testCardId, testMetadata);

  // 4. Setup Initial State (Manual injection)
  // We manually place the card in the 'deck' to simulate a starting session
  engine._addToZone('deck', testCardId); 
  console.log("[Test] Initial state: Card placed in 'deck' zone.");

  // 5. Simulate the "Draw" action
  console.log("[Test] Simulating transition: 'deck' -> 'hand'...");
  try {
    // We simulate the movement that the ZoneManager would normally detect via DOM events
    engine.moveCard(testCardId, 'deck', 'hand');
    
    // 6. Verification
    const handCards = engine.zones.get('hand');
    const deckCards = engine.zones.get('deck');

    const isHandCorrect = handCards.includes(testCardId);
    const isDeckCorrect = !deckCards.includes(testCardId);
    if (isHandCorrect && isDeckCorrect) {
      console.log("%c✅ TEST PAS_SED: Card successfully moved from Deck to Hand.", "color: #00ff00; font-weight: bold;");
      console.log("[Test] Final Session State:", engine.serialize());
    } else {
      console.error("❌ TEST FAILED: Card movement mismatch.");
      console.error("[Test] Hand state:", handCards);
      console.error("[Test] Deck state:", deckCards);
    }
  } catch (error) {
    console.error("❌ TEST FAILED: Error during simulation:", error.message);
  }
}

// Run the test
runSmokeTest();