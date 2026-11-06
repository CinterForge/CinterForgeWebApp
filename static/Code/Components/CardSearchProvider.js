/*
CardSearchProvider
------------------
Shared card-search primitives and adapters.

The text scoring intentionally mirrors the mature Identifire search behavior so
existing registry correction search keeps its current feel while other gallery
surfaces can reuse the same matching model.
*/
(function (global) {
  "use strict";

  function normalize(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
  }

  function compact(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  }

  function smallEditDistance(a, b, maxDistance) {
    a = String(a || "");
    b = String(b || "");
    maxDistance = maxDistance === undefined ? 3 : Number(maxDistance);
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;

    var prev = [];
    for (var j = 0; j <= b.length; j++) prev[j] = j;

    for (var i = 1; i <= a.length; i++) {
      var cur = [i];
      var rowMin = cur[0];
      for (var jj = 1; jj <= b.length; jj++) {
        var cost = a.charAt(i - 1) === b.charAt(jj - 1) ? 0 : 1;
        var v = Math.min(prev[jj] + 1, cur[jj - 1] + 1, prev[jj - 1] + cost);
        cur[jj] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > maxDistance) return maxDistance + 1;
      prev = cur;
    }

    return prev[b.length];
  }

  function compactVariants(value) {
    var base = compact(value);
    var seen = {};
    var list = [];

    function add(v) {
      v = String(v || "");
      if (!v || seen[v]) return;
      seen[v] = true;
      list.push(v);
    }

    add(base);
    add(base.replace(/0/g, "o").replace(/1/g, "l"));
    add(base.replace(/m/g, "rn"));
    add(base.replace(/rn/g, "m"));
    add(base.replace(/cl/g, "d"));
    return list;
  }

  function scoreLabel(query, label) {
    var q = normalize(query);
    var l = normalize(label);
    if (!q || !l) return -Infinity;

    var qc = compact(q);
    var lc = compact(l);
    if (!qc || !lc) return -Infinity;

    if (l === q || lc === qc) return 100000 - l.length;
    if (l.indexOf(q) === 0 || lc.indexOf(qc) === 0) return 90000 - l.length;
    if (l.indexOf(q) >= 0 || lc.indexOf(qc) >= 0) return 70000 - l.length;

    var qparts = q.split(/\s+/g).filter(Boolean);
    var hits = 0;
    for (var i = 0; i < qparts.length; i++) {
      if (l.indexOf(qparts[i]) >= 0) hits++;
    }
    if (hits) return 50000 + hits * 1000 - Math.abs(l.length - q.length);

    if (qc.length >= 4 && lc.length >= 4 && Math.abs(qc.length - lc.length) <= 3) {
      var variants = compactVariants(qc);
      var bestDist = 99;
      for (var vi = 0; vi < variants.length; vi++) {
        var v = variants[vi];
        if (v === lc) return 88000 - lc.length;
        if (lc.indexOf(v) === 0 || v.indexOf(lc) === 0) return 76000 - Math.abs(lc.length - v.length);
        var d = smallEditDistance(v, lc, 3);
        if (d < bestDist) bestDist = d;
      }
      if (bestDist <= 3) return 65000 - bestDist * 4000 - Math.abs(lc.length - qc.length);
    }

    return -Infinity;
  }

  var CardSearchText = {
    normalize: normalize,
    compact: compact,
    smallEditDistance: smallEditDistance,
    compactVariants: compactVariants,
    scoreLabel: scoreLabel
  };

  function valueAtPath(obj, path) {
    if (!obj || !path) return "";
    var parts = String(path).split(".");
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === undefined || cur === null) return "";
      if (Array.isArray(cur)) {
        var rest = parts.slice(i).join(".");
        var values = [];
        for (var a = 0; a < cur.length; a++) {
          var nested = valueAtPath(cur[a], rest);
          if (Array.isArray(nested)) values = values.concat(nested);
          else if (nested !== "") values.push(nested);
        }
        return values;
      }
      cur = cur[parts[i]];
    }
    return cur === undefined || cur === null ? "" : cur;
  }

  function collectValues(item, folderName, fields) {
    var fieldValues = collectFieldValues(item, folderName, fields);
    var list = [];
    for (var i = 0; i < fieldValues.length; i++) list.push(fieldValues[i].value);
    return list;
  }

  function collectFieldValues(item, folderName, fields) {
    var list = [];
    fields = Array.isArray(fields) && fields.length ? fields : [
      "name",
      "file",
      "uci",
      "artifact_name",
      "pack.artifact_name",
      "pack.pack_name",
      "pack.pack_title"
    ];

    for (var i = 0; i < fields.length; i++) {
      var value = valueAtPath(item, fields[i]);
      if (Array.isArray(value)) {
        for (var v = 0; v < value.length; v++) {
          if (value[v] !== "") list.push({ field: fields[i], value: String(value[v]) });
        }
      } else if (value !== "") {
        list.push({ field: fields[i], value: String(value) });
      }
    }
    if (folderName) list.push({ field: "folder", value: String(folderName) });
    return list;
  }

  function LocalGallerySearchAdapter(options) {
    this.options = Object.assign({
      minScore: -Infinity
    }, options || {});
  }

  LocalGallerySearchAdapter.prototype.getSearchFields = function (profile) {
    if (profile && Array.isArray(profile.searchFields) && profile.searchFields.length) return profile.searchFields;
    if (this.options && Array.isArray(this.options.searchFields) && this.options.searchFields.length) return this.options.searchFields;
    return null;
  };

  LocalGallerySearchAdapter.prototype.scoreItem = function (item, queryState, profile, folderName) {
    return this.evaluateItem(item, queryState, profile, folderName).score;
  };

  LocalGallerySearchAdapter.prototype.evaluateItem = function (item, queryState, profile, folderName) {
    var query = typeof queryState === "string" ? queryState : String((queryState && (queryState.query || queryState.search)) || "");
    query = query.trim();
    if (!query) {
      return {
        query: "",
        matched: true,
        score: 0,
        bestField: "",
        bestValue: "",
        fields: this.getSearchFields(profile) || []
      };
    }

    var fields = this.getSearchFields(profile);
    var values = collectFieldValues(item || {}, folderName, fields);
    var best = -Infinity;
    var bestField = "";
    var bestValue = "";
    for (var i = 0; i < values.length; i++) {
      var score = scoreLabel(query, values[i].value);
      if (score > best) {
        best = score;
        bestField = values[i].field;
        bestValue = values[i].value;
      }
    }
    return {
      query: query,
      matched: best > this.options.minScore,
      score: best,
      bestField: bestField,
      bestValue: bestValue,
      fields: fields || []
    };
  };

  LocalGallerySearchAdapter.prototype.matchItem = function (item, queryState, profile, folderName) {
    var query = typeof queryState === "string" ? queryState : String((queryState && (queryState.query || queryState.search)) || "");
    if (!query.trim()) return true;
    return this.evaluateItem(item, queryState, profile, folderName).matched;
  };

  LocalGallerySearchAdapter.prototype.compareItems = function (a, b, queryState, profile, folderName) {
    var query = typeof queryState === "string" ? queryState : String((queryState && (queryState.query || queryState.search)) || "");
    if (!query.trim()) return 0;
    var bs = this.scoreItem(b, queryState, profile, folderName);
    var as = this.scoreItem(a, queryState, profile, folderName);
    if (bs !== as) return bs - as;
    return 0;
  };

  function RegistryCardSearchAdapter(options) {
    this.options = Object.assign({}, options || {});
    this.cache = {};
  }

  RegistryCardSearchAdapter.prototype.searchLabels = function (query, entries, options) {
    options = options || {};
    entries = Array.isArray(entries) ? entries : [];
    var ranked = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      var label = String(entry.label || entry.name || entry.key || entry.value || "");
      var score = scoreLabel(query, label);
      if (!(score > -Infinity)) continue;
      ranked.push(Object.assign({}, entry, { label: label, score: score }));
    }
    ranked.sort(function (a, b) {
      return (b.score - a.score) || String(a.label || "").localeCompare(String(b.label || ""), undefined, { numeric: true, sensitivity: "base" });
    });
    if (options.limit && ranked.length > options.limit) return ranked.slice(0, options.limit);
    return ranked;
  };

  global.CardSearchText = CardSearchText;
  global.LocalGallerySearchAdapter = LocalGallerySearchAdapter;
  global.RegistryCardSearchAdapter = RegistryCardSearchAdapter;
  global.CardSearchProvider = {
    Text: CardSearchText,
    LocalGallerySearchAdapter: LocalGallerySearchAdapter,
    RegistryCardSearchAdapter: RegistryCardSearchAdapter
  };
})(typeof window !== "undefined" ? window : this);
