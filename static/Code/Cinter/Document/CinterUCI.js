/*
CinterUCI - strict v1.0 typed UCI parser.

There are two v1.0 UCI shapes. Both use the same fixed front fields and the
same # separator; neither supports legacy dotted registry UCIs.

Generated saved-card UCI:
  Publisher(6) + Type(4) + Date(YYYYMMDD) + Identifier(1..8) + # + CardNumber(variable safe string) + Language(2)

Source-registry UCI:
  Publisher(6) + SourceType(SCRY|YGDB|PTCG) + Year(YYYY) + SetCode(variable safe string) + # + CardNumber(variable safe string) + Language(2)

The # exists so the set/identity side and the card-number side can both be
variable-length strings. Parse forwards from the publisher/type prefix and
backwards from the end of the tail for the two-character language.
*/

UCI = function (uci_string) {
    this.init(uci_string);
};

UCI.prototype = {
    constructor: UCI,

    fail: function (message) {
        var text = "[CinterForgeUCI][FATAL] " + String(message || "invalid UCI");
        throw new Error(text);
    },

    stripExtension: function (value) {
        value = String(value || "").trim();
        if (/\.(jpg|jpeg)$/i.test(value)) value = value.replace(/\.(jpg|jpeg)$/i, "");
        return value;
    },

    isSourceRegistryType: function (typeCode) {
        typeCode = String(typeCode || "").trim().toUpperCase();
        return typeCode === "SCRY" || typeCode === "YGDB" || typeCode === "PTCG";
    },

    validateDate: function (yyyymmdd) {
        if (!/^\d{8}$/.test(yyyymmdd)) return false;
        var y = Number(yyyymmdd.substring(0, 4));
        var m = Number(yyyymmdd.substring(4, 6));
        var d = Number(yyyymmdd.substring(6, 8));
        var dt = new Date(Date.UTC(y, m - 1, d));
        return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
    },

    validateSafeSegment: function (label, value) {
        value = String(value || "");
        if (!/^[A-Za-z0-9_.-]+$/.test(value)) this.fail(label + " must be a non-empty safe string: " + value);
        return value;
    },

    init: function (uci_string) {
        this.publisherSize = 6;
        this.typeSize = 4;
        this.dateSize = 8;
        this.formatVersion = 3;
        this.is_set = false;
        this.is_generated_card_uci = false;
        this.is_source_registry_uci = false;
        this.publisher = "";
        this.type_code = "";
        this.date_string = "";
        this.identifier = "";
        this.year = 0;
        this.set_code = "";
        this.number = "";
        this.number_int = null;
        this.language = "";

        var value = this.stripExtension(uci_string);
        if (!value) return;

        if (value.indexOf("#") < 0) this.fail("UCI missing '#': " + value);
        var split = value.split("#");
        if (split.length !== 2) this.fail("UCI must contain exactly one '#': " + value);

        var head = split[0];
        var tail = split[1];
        if (head.length < 11) this.fail("UCI head too short: " + value);
        if (tail.length < 3) this.fail("UCI tail must be card-number+language(2): " + value);

        var publisher = head.substring(0, 6);
        var typeCode = head.substring(6, 10).toUpperCase();
        var rest = head.substring(10);
        var number = tail.substring(0, tail.length - 2);
        var language = tail.substring(tail.length - 2);

        if (!/^[A-Za-z0-9]{6}$/.test(publisher)) this.fail("publisher must be 6 alphanumeric chars: " + value);
        if (!/^[A-Za-z0-9]{4}$/.test(typeCode)) this.fail("type code must be 4 alphanumeric chars: " + value);
        this.validateSafeSegment("card number", number);
        if (!/^[A-Za-z]{2}$/.test(language)) this.fail("language must be two letters: " + value);

        this.publisher = publisher;
        this.type_code = typeCode;
        this.number = number;
        this.number_int = /^\d+$/.test(number) ? Number(number) : null;
        this.language = language.toLowerCase();

        var generatedDateString = rest.substring(0, 8);
        var generatedIdentifier = rest.substring(8);
        var looksGenerated = rest.length >= 9 && rest.length <= 16 && this.validateDate(generatedDateString) && /^[A-Za-z0-9_.-]{1,8}$/.test(generatedIdentifier);

        // SCRY/PTCG/YGDB are valid registry source types, but they are also valid
        // local generated saved-card type codes.  Disambiguate by shape: a full
        // YYYYMMDD+identifier tail is generated; YYYY+setcode remains registry.
        if (looksGenerated) {
            this.is_generated_card_uci = true;
            this.date_string = generatedDateString;
            this.identifier = generatedIdentifier;
            this.year = Number(generatedDateString.substring(0, 4));
            this.set_code = this.type_code + this.date_string + this.identifier;
            return;
        }

        if (this.isSourceRegistryType(typeCode)) {
            if (rest.length < 5) this.fail("source registry UCI rest must be YYYY+setcode: " + value);
            var sourceYear = rest.substring(0, 4);
            var sourceSetCode = rest.substring(4);
            if (!/^\d{4}$/.test(sourceYear)) this.fail("source registry year must be YYYY: " + value);
            this.validateSafeSegment("set code", sourceSetCode);
            this.is_source_registry_uci = true;
            this.year = Number(sourceYear);
            this.date_string = sourceYear;
            this.identifier = sourceSetCode;
            this.set_code = sourceSetCode;
            return;
        }

        this.fail("generated UCI rest must be YYYYMMDD+identifier(1..8): " + value);
    },

    initialize_from_card: function () {
        this.fail("legacy initialize_from_card is disabled in v1.0; use initialize_from_generated_card or initialize_from_source_registry");
    },

    initialize_from_generated_card: function (publisher, type_code, date_string, identifier, card_number, language) {
        this.init(String(publisher || "") + String(type_code || "") + String(date_string || "") + String(identifier || "") + "#" + String(card_number || "") + String(language || ""));
    },

    initialize_from_source_registry: function (publisher, type_code, set_code, card_number, language, year) {
        var y = String(year || "").trim();
        if (!/^\d{4}$/.test(y)) this.fail("initialize_from_source_registry requires YYYY year");
        this.init(String(publisher || "") + String(type_code || "") + y + String(set_code || "") + "#" + String(card_number || "") + String(language || ""));
    },

    initialzie_from_set: function () {
        this.fail("set-style UCIs are disabled in v1.0");
    },

    getSetUCIString: function () {
        if (this.is_source_registry_uci) return this.publisher + this.type_code + String(this.year || this.date_string || "") + this.set_code;
        return this.publisher + this.type_code + this.date_string + this.identifier;
    },

    getCardUCIString: function () {
        return this.getSetUCIString() + "#" + this.number + this.language;
    },

    getStorageFolder: function () {
        if (this.is_source_registry_uci) return String(this.year || this.date_string || "") + "/" + this.set_code;
        if (this.type_code === "SRCE") return this.identifier + "/" + this.date_string;
        return this.date_string;
    },

    getURL: function (viewerServiceBase) {
        var uci = this.getCardUCIString();
        var userRoot = "";
        if (window.Cinter && typeof window.Cinter.GetUserCardRootFolder === "function") {
            userRoot = window.Cinter.GetUserCardRootFolder(this.publisher);
        }
        if (!userRoot) this.fail("Steam visible Cards user folder is unavailable for publisher " + this.publisher);
        return String(viewerServiceBase || "").replace(/\/$/, "") +
            "/user?/Cards/" +
            encodeURIComponent(userRoot) + "/" +
            encodeURIComponent(this.type_code) + "/" +
            this.getStorageFolder().split("/").map(encodeURIComponent).join("/") + "/" +
            encodeURIComponent(uci) + ".jpg";
    },

    FromUCI: function (docToCopy) {
        if (!docToCopy || typeof docToCopy.getCardUCIString !== "function") this.fail("FromUCI requires a UCI object");
        this.init(docToCopy.getCardUCIString());
    },

    Copy: function () {
        return new UCI(this.getCardUCIString());
    },

    Serialize: function () {
        return this.getCardUCIString();
    },

    Deserialize: function (serializationData) {
        this.init(serializationData);
    }
};

UCIData = function () { };
UCIData.prototype = {
    constructor: UCIData,

    init: function (uci, card_name, card_type, set_name) {
        if (!uci || typeof uci.getCardUCIString !== "function") throw new Error("[CinterForgeUCI][FATAL] UCIData.init requires a UCI object");
        this.uci = uci;
        this.set_name = set_name || "";
        this.card_name = card_name || "";
        this.cf_card_type = card_type || "";
    },

    FromUCIData: function (docToCopy) {
        this.uci = docToCopy.uci.Copy();
        this.set_name = docToCopy.set_name;
        this.card_name = docToCopy.card_name;
        this.cf_card_type = docToCopy.cf_card_type;
    },

    Copy: function () {
        var newData = new UCIData();
        newData.init(this.uci.Copy(), this.card_name, this.cf_card_type, this.set_name);
        return newData;
    },

    Serialize: function () {
        return JSON.stringify({
            uci_string: this.uci.Serialize(),
            card_name: this.card_name,
            card_type: this.cf_card_type,
            set_name: this.set_name
        });
    },

    Deserialize: function (serializationData) {
        var o = JSON.parse(serializationData);
        this.uci = new UCI(o.uci_string);
        this.set_name = o.set_name || "";
        this.card_name = o.card_name || "";
        this.cf_card_type = o.cf_card_type || "";
    }
};
