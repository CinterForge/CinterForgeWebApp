/* CollectionProfiles.js
 * Gallery profile registry for Collection and Brewery-adjacent card surfaces.
 *
 * Source codes such as SCRY, PTCG, and YGDB identify data sources. Profiles
 * identify the game/product rules used for search fields, filters, and sorts.
 */

CollectionProfiles = {
  _profiles: {},
  _aliases: {},

  registerProfile: function (profileId, profile) {
    if (!profileId || !profile) return;
    var id = String(profileId).toUpperCase();
    profile.id = profile.id || String(profileId).toLowerCase();
    this._profiles[id] = profile;

    var aliases = Array.isArray(profile.aliases) ? profile.aliases.slice() : [];
    aliases.push(profileId);
    if (Array.isArray(profile.sourceTypes)) {
      aliases = aliases.concat(profile.sourceTypes);
    }
    for (var i = 0; i < aliases.length; i++) {
      this.registerAlias(aliases[i], id);
    }

    console.log("[CollectionProfiles] Registered profile:", profileId);
  },

  registerAlias: function (alias, profileId) {
    alias = String(alias || "").trim();
    if (!alias) return;
    this._aliases[alias.toUpperCase()] = String(profileId || "").toUpperCase();
  },

  resolveProfileId: function (typeCode) {
    var key = String(typeCode || "DEFAULT").trim().toUpperCase();
    return this._aliases[key] || (this._profiles[key] ? key : "DEFAULT");
  },

  getProfile: function (typeCode) {
    var id = this.resolveProfileId(typeCode);
    return this._profiles[id] || this._profiles.DEFAULT;
  },

  getAllProfiles: function () {
    return this._profiles;
  },

  getAliases: function () {
    return Object.assign({}, this._aliases);
  },

  init: function () {
    this._profiles = {};
    this._aliases = {};

    this.registerProfile("DEFAULT", {
      id: "default",
      name: "Default",
      game: "generic",
      itemNounSingular: "card",
      itemNounPlural: "cards",
      metadataRequirements: {
        recommended: ["metadata.name", "metadata.title", "metadata.set", "metadata.rarity"]
      },
      sourceTypes: ["DEFAULT"],
      surfaceKinds: ["collection", "deck", "binder", "picker"],
      searchFields: [
        "name",
        "file",
        "uci",
        "artifact_name",
        "pack.artifact_name",
        "pack.pack_name",
        "pack.pack_title",
        "metadata.name",
        "metadata.title",
        "metadata.set"
      ],
      filters: [
        {
          name: "rarity",
          label: "Rarity",
          type: "multi-select",
          field: "metadata.rarity",
          operator: "in",
          description: "Filter by card rarity",
          options: [
            { value: "common", label: "Common" },
            { value: "uncommon", label: "Uncommon" },
            { value: "rare", label: "Rare" },
            { value: "mythic", label: "Mythic Rare" }
          ]
        },
        {
          name: "set",
          label: "Set",
          type: "multi-select",
          field: "metadata.set",
          operator: "in",
          description: "Filter by card set",
          options: [
            { value: "AICTRL", label: "AICTRL" },
            { value: "AICTRLCT", label: "AICTRLCT" },
            { value: "custom", label: "Custom" }
          ]
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "Rarity",
          options: [
            { value: "rarity_asc", label: "Rarity (Low to High)", field: "metadata.rarity", direction: "asc" },
            { value: "rarity_desc", label: "Rarity (High to Low)", field: "metadata.rarity", direction: "desc" }
          ]
        },
        {
          group: "Date",
          options: [
            { value: "date_asc", label: "Date (Oldest First)", field: "created", direction: "asc" },
            { value: "date_desc", label: "Date (Newest First)", field: "created", direction: "desc", default: true }
          ]
        }
      ]
    });

    this.registerProfile("CONTROL", {
      id: "control",
      name: "Control Cards",
      game: "utility",
      itemNounSingular: "control card",
      itemNounPlural: "control cards",
      aliases: ["Control", "Control Cards", "AICTRL", "AICTRL-Full", "CTRL"],
      sourceTypes: ["CRTL", "CTRL", "control", "aictrl-full"],
      surfaceKinds: ["collection", "forge", "picker", "browser"],
      searchFields: [
        "name",
        "file",
        "uci",
        "folder",
        "metadata.name",
        "metadata.title",
        "metadata.template_name",
        "metadata.template",
        "metadata.card_type",
        "metadata.prompt",
        "metadata.positive_prompt",
        "pack.artifact_name",
        "pack.pack_name",
        "pack.pack_title"
      ],
      filters: [
        {
          name: "template",
          label: "Template",
          type: "multi-select",
          field: "metadata.template_name",
          operator: "in",
          description: "Filter control cards by template",
          optionsSource: "metadata.template_name"
        },
        {
          name: "cardType",
          label: "Card Type",
          type: "multi-select",
          field: "metadata.card_type",
          operator: "in",
          description: "Filter control cards by card type",
          optionsSource: "metadata.card_type"
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "Template",
          options: [
            { value: "template_asc", label: "Template (A-Z)", field: "metadata.template_name", direction: "asc" },
            { value: "template_desc", label: "Template (Z-A)", field: "metadata.template_name", direction: "desc" }
          ]
        },
        {
          group: "Date",
          options: [
            { value: "date_asc", label: "Date (Oldest First)", field: "created", direction: "asc" },
            { value: "date_desc", label: "Date (Newest First)", field: "created", direction: "desc", default: true }
          ]
        }
      ]
    });

    this.registerProfile("SOURCE", {
      id: "source",
      name: "Source Cards",
      game: "utility",
      itemNounSingular: "source card",
      itemNounPlural: "source cards",
      aliases: ["Source", "Source Cards", "SRC"],
      sourceTypes: ["SRC", "SRCI", "SRCT", "SRC3", "SRCA", "SRCV", "SRCF", "source", "source-image", "source-text", "source-3d", "source-audio", "source-video", "source-file"],
      surfaceKinds: ["collection", "forge", "picker", "browser"],
      searchFields: [
        "name",
        "file",
        "uci",
        "folder",
        "scope",
        "kind",
        "metadata.name",
        "metadata.title",
        "metadata.source_type",
        "metadata.card_type",
        "metadata.source_image_name",
        "metadata.source_image_uri",
        "metadata.original_filename",
        "pack.artifact_name",
        "pack.pack_name",
        "pack.pack_title"
      ],
      filters: [
        {
          name: "sourceType",
          label: "Source Type",
          type: "multi-select",
          field: "scope",
          operator: "in",
          description: "Filter source cards by media type",
          options: [
            { value: "source-image", label: "Image" },
            { value: "source-text", label: "Text" },
            { value: "source-3d", label: "3D" },
            { value: "source-audio", label: "Audio" },
            { value: "source-video", label: "Video" },
            { value: "source-file", label: "File" }
          ]
        },
        {
          name: "cardType",
          label: "Card Type",
          type: "multi-select",
          field: "metadata.card_type",
          operator: "in",
          description: "Filter source cards by saved card type",
          optionsSource: "metadata.card_type"
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "Type",
          options: [
            { value: "type_asc", label: "Type (A-Z)", field: "scope", direction: "asc" },
            { value: "type_desc", label: "Type (Z-A)", field: "scope", direction: "desc" }
          ]
        },
        {
          group: "Size",
          options: [
            { value: "size_asc", label: "Size (Smallest First)", field: "size", direction: "asc" },
            { value: "size_desc", label: "Size (Largest First)", field: "size", direction: "desc" }
          ]
        },
        {
          group: "Date",
          options: [
            { value: "date_asc", label: "Date (Oldest First)", field: "created", direction: "asc" },
            { value: "date_desc", label: "Date (Newest First)", field: "created", direction: "desc", default: true }
          ]
        }
      ]
    });

    this.registerProfile("MAGIC", {
      id: "magic",
      name: "Magic: The Gathering",
      game: "magic",
      itemNounSingular: "Magic card",
      itemNounPlural: "Magic cards",
      metadataRequirements: {
        required: ["metadata.name"],
        recommended: ["metadata.set", "metadata.rarity", "metadata.color_identity", "metadata.type_line", "metadata.cmc", "metadata.legalities", "metadata.collector_number"]
      },
      aliases: ["MTG", "Magic"],
      sourceTypes: ["SCRY"],
      surfaceKinds: ["collection", "deck", "binder", "brewery", "picker"],
      searchFields: [
        "name",
        "file",
        "uci",
        "metadata.name",
        "metadata.oracle_text",
        "metadata.type_line",
        "metadata.card_faces.name",
        "metadata.card_faces.oracle_text",
        "pack.artifact_name",
        "pack.pack_name",
        "pack.pack_title"
      ],
      filters: [
        {
          name: "rarity",
          label: "Rarity",
          type: "multi-select",
          field: "metadata.rarity",
          operator: "in",
          description: "Filter by Magic card rarity",
          options: [
            { value: "common", label: "Common" },
            { value: "uncommon", label: "Uncommon" },
            { value: "rare", label: "Rare" },
            { value: "mythic", label: "Mythic Rare" },
            { value: "c", label: "Common" },
            { value: "u", label: "Uncommon" },
            { value: "r", label: "Rare" },
            { value: "m", label: "Mythic Rare" }
          ]
        },
        {
          name: "color",
          label: "Color Identity",
          type: "multi-select",
          field: "metadata.color_identity",
          operator: "containsAny",
          description: "Filter by Magic color identity",
          options: [
            { value: "W", label: "White" },
            { value: "U", label: "Blue" },
            { value: "B", label: "Black" },
            { value: "R", label: "Red" },
            { value: "G", label: "Green" },
            { value: "C", label: "Colorless" }
          ]
        },
        {
          name: "type",
          label: "Card Type",
          type: "multi-select",
          field: "metadata.type_line",
          operator: "containsAnyText",
          description: "Filter by Magic card type",
          options: [
            { value: "creature", label: "Creature" },
            { value: "artifact", label: "Artifact" },
            { value: "land", label: "Land" },
            { value: "enchantment", label: "Enchantment" },
            { value: "instant", label: "Instant" },
            { value: "sorcery", label: "Sorcery" },
            { value: "planeswalker", label: "Planeswalker" }
          ]
        },
        {
          name: "format",
          label: "Format",
          type: "single-select",
          field: "metadata.legalities",
          operator: "legality",
          description: "Filter by Magic format legality",
          options: [
            { value: "standard", label: "Standard" },
            { value: "pioneer", label: "Pioneer" },
            { value: "modern", label: "Modern" },
            { value: "commander", label: "Commander" },
            { value: "legacy", label: "Legacy" }
          ]
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "Mana Value",
          options: [
            { value: "mana_asc", label: "Mana Value (Low to High)", field: "metadata.cmc", direction: "asc" },
            { value: "mana_desc", label: "Mana Value (High to Low)", field: "metadata.cmc", direction: "desc" }
          ]
        },
        {
          group: "Rarity",
          options: [
            { value: "rarity_asc", label: "Rarity (Common to Mythic)", field: "metadata.rarity", direction: "asc" },
            { value: "rarity_desc", label: "Rarity (Mythic to Common)", field: "metadata.rarity", direction: "desc" }
          ]
        }
      ]
    });

    this.registerProfile("DECK", {
      id: "deck",
      name: "Deck",
      game: "container",
      itemNounSingular: "deck",
      itemNounPlural: "decks",
      metadataRequirements: {
        required: ["id", "name", "metadata.game"],
        recommended: ["metadata.format", "metadata.legality_status", "metadata.main_count", "metadata.sideboard_count", "metadata.maybe_count", "metadata.missing_cards", "metadata.modified"]
      },
      aliases: ["Decks", "VirtualDeck", "Virtual Deck"],
      sourceTypes: ["card-game-virtual-deck", "card-game-virtual-decks", "virtual-deck"],
      surfaceKinds: ["collection", "deck", "brewery", "picker"],
      searchFields: [
        "name",
        "id",
        "game",
        "metadata.game",
        "metadata.format",
        "metadata.title",
        "cards.uci",
        "cards.name"
      ],
      filters: [
        {
          name: "game",
          label: "Game",
          type: "multi-select",
          field: "metadata.game",
          operator: "in",
          description: "Filter decks by card game",
          optionsSource: "metadata.game"
        },
        {
          name: "format",
          label: "Format",
          type: "multi-select",
          field: "metadata.format",
          operator: "in",
          description: "Filter decks by format",
          optionsSource: "metadata.format"
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "Date",
          options: [
            { value: "date_asc", label: "Date (Oldest First)", field: "metadata.created", direction: "asc" },
            { value: "date_desc", label: "Date (Newest First)", field: "metadata.modified", direction: "desc", default: true }
          ]
        }
      ]
    });

    this.registerProfile("BINDER", {
      id: "binder",
      name: "Binder",
      game: "container",
      itemNounSingular: "binder",
      itemNounPlural: "binders",
      metadataRequirements: {
        required: ["id", "name", "metadata.game"],
        recommended: ["metadata.category", "metadata.ownership_state", "metadata.condition", "metadata.page_layout", "metadata.grouping", "metadata.modified"]
      },
      aliases: ["Binders", "Album", "Albums"],
      sourceTypes: ["binder", "virtual-binder", "album"],
      surfaceKinds: ["collection", "binder", "brewery", "picker"],
      searchFields: [
        "name",
        "id",
        "game",
        "metadata.game",
        "metadata.category",
        "metadata.title",
        "cards.uci",
        "cards.name"
      ],
      filters: [
        {
          name: "game",
          label: "Game",
          type: "multi-select",
          field: "metadata.game",
          operator: "in",
          description: "Filter binders by card game",
          optionsSource: "metadata.game"
        },
        {
          name: "category",
          label: "Category",
          type: "multi-select",
          field: "metadata.category",
          operator: "in",
          description: "Filter binders by collection category",
          optionsSource: "metadata.category"
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "Date",
          options: [
            { value: "date_asc", label: "Date (Oldest First)", field: "metadata.created", direction: "asc" },
            { value: "date_desc", label: "Date (Newest First)", field: "metadata.modified", direction: "desc", default: true }
          ]
        }
      ]
    });

    this.registerProfile("POKEMON", {
      id: "pokemon",
      name: "Pokemon",
      game: "pokemon",
      itemNounSingular: "Pokemon card",
      itemNounPlural: "Pokemon cards",
      metadataRequirements: {
        required: ["metadata.name"],
        recommended: ["metadata.set", "metadata.rarity", "metadata.types", "metadata.subtypes", "metadata.hp", "metadata.number", "metadata.rules", "metadata.attacks"]
      },
      aliases: ["Pokemon"],
      sourceTypes: ["PTCG"],
      surfaceKinds: ["collection", "deck", "binder", "brewery", "picker"],
      searchFields: [
        "name",
        "file",
        "uci",
        "metadata.name",
        "metadata.flavorText",
        "metadata.rules",
        "metadata.attacks.name",
        "metadata.attacks.text",
        "pack.artifact_name",
        "pack.pack_name",
        "pack.pack_title"
      ],
      filters: [
        {
          name: "rarity",
          label: "Rarity",
          type: "multi-select",
          field: "metadata.rarity",
          operator: "in",
          description: "Filter by Pokemon card rarity",
          options: [
            { value: "Common", label: "Common" },
            { value: "Uncommon", label: "Uncommon" },
            { value: "Rare", label: "Rare" },
            { value: "Rare Holo", label: "Holo Rare" },
            { value: "Secret Rare", label: "Secret Rare" }
          ]
        },
        {
          name: "type",
          label: "Pokemon Type",
          type: "multi-select",
          field: "metadata.types",
          operator: "containsAny",
          description: "Filter by Pokemon type",
          options: [
            { value: "Grass", label: "Grass" },
            { value: "Fire", label: "Fire" },
            { value: "Water", label: "Water" },
            { value: "Lightning", label: "Lightning" },
            { value: "Psychic", label: "Psychic" },
            { value: "Fighting", label: "Fighting" },
            { value: "Darkness", label: "Darkness" },
            { value: "Metal", label: "Metal" },
            { value: "Dragon", label: "Dragon" }
          ]
        },
        {
          name: "stage",
          label: "Stage",
          type: "multi-select",
          field: "metadata.subtypes",
          operator: "containsAny",
          description: "Filter by Pokemon stage",
          options: [
            { value: "Basic", label: "Basic" },
            { value: "Stage 1", label: "Stage 1" },
            { value: "Stage 2", label: "Stage 2" }
          ]
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "HP",
          options: [
            { value: "hp_asc", label: "HP (Low to High)", field: "metadata.hp", direction: "asc" },
            { value: "hp_desc", label: "HP (High to Low)", field: "metadata.hp", direction: "desc" }
          ]
        },
        {
          group: "Rarity",
          options: [
            { value: "rarity_asc", label: "Rarity (Common to Secret)", field: "metadata.rarity", direction: "asc" },
            { value: "rarity_desc", label: "Rarity (Secret to Common)", field: "metadata.rarity", direction: "desc" }
          ]
        }
      ]
    });

    this.registerProfile("YUGIOH", {
      id: "yugioh",
      name: "Yu-Gi-Oh!",
      game: "yugioh",
      itemNounSingular: "Yu-Gi-Oh! card",
      itemNounPlural: "Yu-Gi-Oh! cards",
      metadataRequirements: {
        required: ["metadata.name"],
        recommended: ["metadata.set", "metadata.rarity", "metadata.type", "metadata.race", "metadata.attribute", "metadata.level", "metadata.atk", "metadata.def", "metadata.archetype"]
      },
      aliases: ["Yu-Gi-Oh", "YuGiOh", "YGO"],
      sourceTypes: ["YGDB"],
      surfaceKinds: ["collection", "deck", "binder", "brewery", "picker"],
      searchFields: [
        "name",
        "file",
        "uci",
        "metadata.name",
        "metadata.desc",
        "metadata.type",
        "metadata.race",
        "metadata.attribute",
        "metadata.archetype",
        "pack.artifact_name",
        "pack.pack_name",
        "pack.pack_title"
      ],
      filters: [
        {
          name: "kind",
          label: "Card Kind",
          type: "multi-select",
          field: "metadata.type",
          operator: "containsAnyText",
          description: "Filter by Yu-Gi-Oh card kind",
          options: [
            { value: "Monster", label: "Monster" },
            { value: "Spell", label: "Spell" },
            { value: "Trap", label: "Trap" }
          ]
        },
        {
          name: "attribute",
          label: "Attribute",
          type: "multi-select",
          field: "metadata.attribute",
          operator: "in",
          description: "Filter by monster attribute",
          options: [
            { value: "DARK", label: "Dark" },
            { value: "LIGHT", label: "Light" },
            { value: "EARTH", label: "Earth" },
            { value: "WATER", label: "Water" },
            { value: "FIRE", label: "Fire" },
            { value: "WIND", label: "Wind" },
            { value: "DIVINE", label: "Divine" }
          ]
        },
        {
          name: "race",
          label: "Type",
          type: "multi-select",
          field: "metadata.race",
          operator: "in",
          description: "Filter by monster, spell, or trap type",
          optionsSource: "metadata.race"
        }
      ],
      sortOptions: [
        {
          group: "Name",
          options: [
            { value: "name_asc", label: "Name (A-Z)", field: "name", direction: "asc" },
            { value: "name_desc", label: "Name (Z-A)", field: "name", direction: "desc" }
          ]
        },
        {
          group: "Level/Rank/Link",
          options: [
            { value: "level_asc", label: "Level (Low to High)", field: "metadata.level", direction: "asc" },
            { value: "level_desc", label: "Level (High to Low)", field: "metadata.level", direction: "desc" }
          ]
        },
        {
          group: "ATK",
          options: [
            { value: "atk_asc", label: "ATK (Low to High)", field: "metadata.atk", direction: "asc" },
            { value: "atk_desc", label: "ATK (High to Low)", field: "metadata.atk", direction: "desc" }
          ]
        }
      ]
    });

    console.log("[CollectionProfiles] Initialization complete");
  }
};

// Auto-initialize when loaded
if (typeof window !== "undefined") {
  CollectionProfiles.init();
  window.CollectionProfiles = CollectionProfiles;
}
