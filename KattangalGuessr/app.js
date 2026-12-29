/**
 * KattangalGuessr — Live Mapillary API Edition (18 Kattangal Localities)
 * ----------------------------------------------------------------------
 * Pipeline:
 *  1. Decodes live Mapillary street-level captures around Kattangal from
 *     zoom-14 mly1_public vector tiles (zero-dependency pure-JS MVT decoder).
 *  2. Shuffles 18 verified Kattangal/NITC/Chathamangalam coordinates via
 *     Fisher–Yates shuffle and randomly picks 5 unique localities per game,
 *     matching each locality to a real nearby Mapillary street capture.
 *  3. Enriches via Mapillary Graph API v4 for Pannellum 2.5.7 when available,
 *     or falls back seamlessly to Mapillary's official photo-only embed viewer.
 */

(() => {
  "use strict";

  // =========================================================
  // 1. CONFIGURATION & VERIFIED KATTANGAL LOCALITY COORDINATES
  // =========================================================
  const CONFIG = {
    TOTAL_ROUNDS: 5,
    MAX_SCORE_PER_ROUND: 5000,
    PERFECT_RADIUS_M: 15,
    SCORE_DECAY_SCALE_M: 450,
    ZERO_SCORE_CUTOFF_M: 3500,
    ROUND_TIME_SECONDS: 60,
    MIN_ROUND_SEPARATION_M: 100, // Minimum metres between any 2 rounds
    LOCALITY_MATCH_RADIUS_M: 450, // Max distance to snap a Mapillary photo to a locality
    DEFAULT_CENTER: [11.3202, 75.9362],
    DEFAULT_ZOOM: 15,
    TILE_ZOOM: 14,
    BBOXES: {
      core: {
        label: "Core Kattangal & NITC",
        // [minLon, minLat, maxLon, maxLat]
        coords: [75.915, 11.302, 75.958, 11.338],
      },
      greater: {
        label: "Greater Kattangal (Chathamangalam, Malayamma & Poolacode)",
        coords: [75.895, 11.285, 75.975, 11.355],
      },
    },
    STORAGE_KEYS: {
      BEST: "kattangal_guessr_mapillary_best_v2",
      TOKEN: "kattangal_guessr_mapillary_token",
    },
  };

  /**
   * 18 verified Kattangal, NIT Calicut & Chathamangalam area coordinates.
   * Each game shuffles this pool (Fisher–Yates) and picks 5 unique locations
   * matched to real live Mapillary street captures.
   */
  const KATTANGAL_LOCATIONS = [
    // --- Core Kattangal & NIT Calicut ---
    { name: "NIT Calicut Main Campus", lat: 11.32158, lng: 75.93421, zone: "core" },
    { name: "NIT Calicut Bus Stop (Main Gate)", lat: 11.31963, lng: 75.93119, zone: "core" },
    { name: "NITC Hostel Zone (East Campus)", lat: 11.3228, lng: 75.9387, zone: "core" },
    { name: "Kattangal Center", lat: 11.3209, lng: 75.93408, zone: "core" },
    { name: "Kattangal Junction", lat: 11.31822, lng: 75.93761, zone: "core" },
    { name: "Kattangal Town", lat: 11.31866, lng: 75.93951, zone: "core" },
    { name: "Panchayath Office, Chathamangalam", lat: 11.31922, lng: 75.93973, zone: "core" },
    { name: "Kattangal–Mukkam Highway (East)", lat: 11.31893, lng: 75.94089, zone: "core" },
    { name: "GVHSS Chathamangalam & NITC Post Office", lat: 11.3189, lng: 75.9297, zone: "core" },
    { name: "Chathamangalam Village / Dayapuram Road", lat: 11.32446, lng: 75.93192, zone: "core" },
    { name: "12th Mile (NIELIT Calicut Road)", lat: 11.31444, lng: 75.925, zone: "core" },
    { name: "Malayamma", lat: 11.33426, lng: 75.94678, zone: "core" },
    { name: "Poolacode (Pūlakkōd)", lat: 11.30975, lng: 75.94995, zone: "core" },

    // --- Greater Kattangal & Surrounding Localities ---
    { name: "Chuloor (Chūlūr)", lat: 11.30097, lng: 75.9423, zone: "greater" },
    { name: "Vennakkod", lat: 11.34313, lng: 75.95009, zone: "greater" },
    { name: "Erimala", lat: 11.30026, lng: 75.9614, zone: "greater" },
    { name: "Vellanoor", lat: 11.29664, lng: 75.9186, zone: "greater" },
    { name: "Poolacode South", lat: 11.29346, lng: 75.93901, zone: "greater" },
    { name: "Chathamangalam West", lat: 11.30829, lng: 75.91056, zone: "greater" },
  ];

  // =========================================================
  // 2. APPLICATION STATE
  // =========================================================
  const state = {
    accessToken: "",
    rounds: [],
    currentRoundIndex: 0,
    totalScore: 0,
    results: [],
    currentGuess: null,
    timedMode: false,
    secondsRemaining: CONFIG.ROUND_TIME_SECONDS,
    timerId: null,
    isMapExpanded: false,
    activeViewerMode: "native", // "native" | "embed"
    panoViewer: null,
    guessMap: null,
    guessMarker: null,
    resultMap: null,
    summaryMap: null,
    poolCache: {},
    imageMetaCache: {},
    pz: { scale: 1.08, x: 0, y: 0, dragging: false, startX: 0, startY: 0 },
  };

  // =========================================================
  // 3. DOM REFERENCES
  // =========================================================
  const dom = {
    screens: {
      start: document.getElementById("start-screen"),
      game: document.getElementById("game-screen"),
      result: document.getElementById("result-screen"),
      summary: document.getElementById("summary-screen"),
    },
    tokenInput: document.getElementById("mapillary-token"),
    zoneSelect: document.getElementById("zone-select"),
    preferPanoToggle: document.getElementById("prefer-pano-toggle"),
    timerToggle: document.getElementById("timer-toggle"),
    bestScoreBadge: document.getElementById("best-score-badge"),
    bestScoreValue: document.getElementById("best-score-value"),
    startError: document.getElementById("start-error"),
    startStatus: document.getElementById("start-status"),
    startGameBtn: document.getElementById("start-game-btn"),
    pannellumContainer: document.getElementById("pannellum-viewer"),
    panzoomContainer: document.getElementById("panzoom-viewer"),
    panzoomImage: document.getElementById("panzoom-image"),
    zoomInBtn: document.getElementById("zoom-in-btn"),
    zoomOutBtn: document.getElementById("zoom-out-btn"),
    embedViewer: document.getElementById("embed-viewer"),
    viewerLoading: document.getElementById("viewer-loading"),
    viewerLoadingText: document.getElementById("viewer-loading-text"),
    hudCaptureTag: document.getElementById("hud-capture-tag"),
    hudRound: document.getElementById("hud-round"),
    hudScore: document.getElementById("hud-score"),
    hudTimerWrap: document.getElementById("hud-timer-wrap"),
    hudTimer: document.getElementById("hud-timer"),
    toggleViewerModeBtn: document.getElementById("toggle-viewer-mode-btn"),
    resetViewBtn: document.getElementById("reset-view-btn"),
    quitGameBtn: document.getElementById("quit-game-btn"),
    mapWrapper: document.getElementById("map-wrapper"),
    mapExpandBtn: document.getElementById("map-expand-btn"),
    mapRecenterBtn: document.getElementById("map-recenter-btn"),
    mapCloseMobileBtn: document.getElementById("map-close-mobile-btn"),
    guessCoordsHint: document.getElementById("guess-coords-hint"),
    confirmGuessBtn: document.getElementById("confirm-guess-btn"),
    mobileMapToggleBtn: document.getElementById("mobile-map-toggle-btn"),
    mobilePinIndicator: document.getElementById("mobile-pin-indicator"),
    resultRoundLabel: document.getElementById("result-round-label"),
    resultLocationName: document.getElementById("result-location-name"),
    resultLocationMeta: document.getElementById("result-location-meta"),
    resultPoints: document.getElementById("result-points"),
    resultDistance: document.getElementById("result-distance"),
    resultScoreBar: document.getElementById("result-score-bar"),
    resultFeedback: document.getElementById("result-feedback"),
    nextRoundBtn: document.getElementById("next-round-btn"),
    summaryTotalScore: document.getElementById("summary-total-score"),
    summaryRankBadge: document.getElementById("summary-rank-badge"),
    summaryAvgDistance: document.getElementById("summary-avg-distance"),
    summaryBestRound: document.getElementById("summary-best-round"),
    summaryBreakdownBody: document.getElementById("summary-breakdown-body"),
    playAgainBtn: document.getElementById("play-again-btn"),
    homeBtn: document.getElementById("home-btn"),
  };

  // =========================================================
  // 4. PURE-JS MAPBOX VECTOR TILE (MVT v2) PROTOBUF DECODER
  // =========================================================
  const textDecoder = new TextDecoder("utf-8");

  class PbfReader {
    constructor(bytes, view, start = 0, end = bytes.length) {
      this.bytes = bytes;
      this.view = view;
      this.pos = start;
      this.end = end;
    }

    readVarintBigInt() {
      let result = 0n;
      let shift = 0n;
      while (this.pos < this.end) {
        const b = this.bytes[this.pos++];
        result |= BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0) return result;
        shift += 7n;
      }
      return result;
    }

    readVarint() {
      return Number(this.readVarintBigInt());
    }

    readString() {
      const len = this.readVarint();
      const slice = this.bytes.subarray(this.pos, this.pos + len);
      this.pos += len;
      return textDecoder.decode(slice);
    }

    readSubReader() {
      const len = this.readVarint();
      const start = this.pos;
      const end = Math.min(this.end, start + len);
      this.pos = end;
      return new PbfReader(this.bytes, this.view, start, end);
    }

    readFloat32() {
      const val = this.view.getFloat32(this.pos, true);
      this.pos += 4;
      return val;
    }

    readFloat64() {
      const val = this.view.getFloat64(this.pos, true);
      this.pos += 8;
      return val;
    }

    skipField(wireType) {
      if (wireType === 0) {
        this.readVarintBigInt();
      } else if (wireType === 1) {
        this.pos += 8;
      } else if (wireType === 2) {
        const len = this.readVarint();
        this.pos += len;
      } else if (wireType === 5) {
        this.pos += 4;
      } else {
        this.pos = this.end;
      }
    }
  }

  function decodeMvtValue(reader) {
    let val = null;
    while (reader.pos < reader.end) {
      const tag = reader.readVarint();
      const field = tag >>> 3;
      const wire = tag & 7;

      if (field === 1 && wire === 2) {
        val = reader.readString();
      } else if (field === 2 && wire === 5) {
        val = reader.readFloat32();
      } else if (field === 3 && wire === 1) {
        val = reader.readFloat64();
      } else if (field === 4 && wire === 0) {
        let n = reader.readVarintBigInt();
        if (n >= 1n << 63n) n -= 1n << 64n;
        val =
          n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)
            ? n.toString()
            : Number(n);
      } else if (field === 5 && wire === 0) {
        const n = reader.readVarintBigInt();
        val = n > BigInt(Number.MAX_SAFE_INTEGER) ? n.toString() : Number(n);
      } else if (field === 6 && wire === 0) {
        const raw = reader.readVarintBigInt();
        const n = (raw >> 1n) ^ -(raw & 1n);
        val =
          n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)
            ? n.toString()
            : Number(n);
      } else if (field === 7 && wire === 0) {
        val = reader.readVarintBigInt() !== 0n;
      } else {
        reader.skipField(wire);
      }
    }
    return val;
  }

  function decodeMvtFeature(reader) {
    let id = null;
    let type = 0;
    const tags = [];
    const geometry = [];

    while (reader.pos < reader.end) {
      const tag = reader.readVarint();
      const field = tag >>> 3;
      const wire = tag & 7;

      if (field === 1 && wire === 0) {
        id = reader.readVarintBigInt().toString();
      } else if (field === 2 && wire === 2) {
        const sub = reader.readSubReader();
        while (sub.pos < sub.end) tags.push(sub.readVarint());
      } else if (field === 3 && wire === 0) {
        type = reader.readVarint();
      } else if (field === 4 && wire === 2) {
        const sub = reader.readSubReader();
        while (sub.pos < sub.end) geometry.push(sub.readVarint());
      } else {
        reader.skipField(wire);
      }
    }

    return { id, type, tags, geometry };
  }

  function tilePixelToLatLng(px, py, extent, tileX, tileY, z) {
    const n = 2 ** z;
    const lng = ((tileX + px / extent) / n) * 360 - 180;
    const mercN = Math.PI - (2 * Math.PI * (tileY + py / extent)) / n;
    const lat = (180 / Math.PI) * Math.atan(Math.sinh(mercN));
    return { lat, lng };
  }

  function decodeMapillaryImageTile(arrayBuffer, tileX, tileY, z) {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length === 0) return [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const root = new PbfReader(bytes, view, 0, bytes.length);
    const images = [];

    while (root.pos < root.end) {
      const tag = root.readVarint();
      const field = tag >>> 3;
      const wire = tag & 7;

      if (field !== 3 || wire !== 2) {
        root.skipField(wire);
        continue;
      }

      const layerReader = root.readSubReader();
      let layerName = "";
      let extent = 4096;
      const keys = [];
      const values = [];
      const rawFeatures = [];

      while (layerReader.pos < layerReader.end) {
        const lTag = layerReader.readVarint();
        const lField = lTag >>> 3;
        const lWire = lTag & 7;

        if (lField === 1 && lWire === 2) {
          layerName = layerReader.readString();
        } else if (lField === 2 && lWire === 2) {
          rawFeatures.push(decodeMvtFeature(layerReader.readSubReader()));
        } else if (lField === 3 && lWire === 2) {
          keys.push(layerReader.readString());
        } else if (lField === 4 && lWire === 2) {
          values.push(decodeMvtValue(layerReader.readSubReader()));
        } else if (lField === 5 && lWire === 0) {
          extent = layerReader.readVarint();
        } else {
          layerReader.skipField(lWire);
        }
      }

      if (layerName !== "image") continue;

      for (const feat of rawFeatures) {
        if (feat.type !== 1 || feat.geometry.length < 3) continue;
        if ((feat.geometry[0] & 0x7) !== 1) continue;

        const dx = (feat.geometry[1] >>> 1) ^ -(feat.geometry[1] & 1);
        const dy = (feat.geometry[2] >>> 1) ^ -(feat.geometry[2] & 1);
        const { lat, lng } = tilePixelToLatLng(dx, dy, extent, tileX, tileY, z);

        const props = {};
        for (let i = 0; i + 1 < feat.tags.length; i += 2) {
          const k = keys[feat.tags[i]];
          const v = values[feat.tags[i + 1]];
          if (k !== undefined) props[k] = v;
        }

        const imageId = String(props.id ?? feat.id ?? "");
        if (!imageId) continue;

        images.push({
          imageId,
          lat,
          lng,
          isPano: Boolean(props.is_pano),
          compassAngle: props.compass_angle ?? props.cas ?? null,
          capturedAt: props.captured_at ?? null,
          sequence: props.sequence_id ? String(props.sequence_id) : null,
          name: describeNearestLandmark(lat, lng),
          imageUrl: null,
        });
      }
    }

    return images;
  }

  function lonToTileX(lon, z) {
    return Math.floor(((lon + 180) / 360) * 2 ** z);
  }

  function latToTileY(lat, z) {
    const rad = (lat * Math.PI) / 180;
    return Math.floor(
      ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z
    );
  }

  function getTilesForBbox([minLon, minLat, maxLon, maxLat], z) {
    const minX = lonToTileX(minLon, z);
    const maxX = lonToTileX(maxLon, z);
    const minY = latToTileY(maxLat, z);
    const maxY = latToTileY(minLat, z);
    const tiles = [];

    for (let x = minX; x <= maxX; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        tiles.push({ x, y, z });
      }
    }
    return tiles;
  }

  // =========================================================
  // 5. MATH, HAVERSINE, FISHER–YATES SHUFFLE & SCORING
  // =========================================================

  /**
   * Unbiased Fisher–Yates shuffle returning a new array (never mutates input).
   */
  function shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function haversineDistanceMetres(lat1, lng1, lat2, lng2) {
    const EARTH_RADIUS_M = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function calculateScore(distanceMetres) {
    if (distanceMetres === null || Number.isNaN(distanceMetres)) return 0;
    if (distanceMetres <= CONFIG.PERFECT_RADIUS_M) return CONFIG.MAX_SCORE_PER_ROUND;
    if (distanceMetres >= CONFIG.ZERO_SCORE_CUTOFF_M) return 0;

    const effectiveDist = distanceMetres - CONFIG.PERFECT_RADIUS_M;
    return Math.max(
      0,
      Math.round(
        CONFIG.MAX_SCORE_PER_ROUND * Math.exp(-effectiveDist / CONFIG.SCORE_DECAY_SCALE_M)
      )
    );
  }

  function formatDistance(metres) {
    if (metres === null) return "No guess placed";
    return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(2)} km`;
  }

  function formatTimer(secs) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function formatCaptureDate(timestamp) {
    if (!timestamp) return "Date unknown";
    const date = new Date(Number(timestamp));
    if (Number.isNaN(date.getTime())) return "Date unknown";
    return date.toLocaleDateString("en-IN", { year: "numeric", month: "short" });
  }

  function describeNearestLandmark(lat, lng) {
    let closest = KATTANGAL_LOCATIONS[0];
    let minDist = Infinity;

    for (const lm of KATTANGAL_LOCATIONS) {
      const d = haversineDistanceMetres(lat, lng, lm.lat, lm.lng);
      if (d < minDist) {
        minDist = d;
        closest = lm;
      }
    }

    return minDist < 120
      ? `At ${closest.name}`
      : `Near ${closest.name} (~${formatDistance(minDist)})`;
  }

  function getRoundFeedback(distanceMetres, score) {
    if (distanceMetres === null) return "Time ran out before a pin was dropped!";
    if (distanceMetres <= CONFIG.PERFECT_RADIUS_M) return "Pinpoint accuracy! Spot on.";
    if (score >= 4200) return "Sharp eye — you know this corner of Kattangal well!";
    if (score >= 3000) return "Solid guess, just a short walk away.";
    if (score >= 1500) return "Right locality, a little off the exact street.";
    return "Tricky spot — look closely at road curves and shop signs!";
  }

  function getRankTitle(totalScore) {
    if (totalScore >= 23000) return "Kattangal Native Legend";
    if (totalScore >= 19000) return "NITC Campus Navigator";
    if (totalScore >= 14000) return "Chathamangalam Regular";
    if (totalScore >= 8000) return "Weekend Explorer";
    return "Freshman Finding Rajpath";
  }

  function createPinIcon(type, label = "") {
    return L.divIcon({
      className: "custom-pin-wrapper",
      html: `<div class="custom-pin pin-${type}"><span>${label}</span></div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 24],
      popupAnchor: [0, -24],
    });
  }

  function addOsmTileLayer(mapInstance) {
    return L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    }).addTo(mapInstance);
  }

  // =========================================================
  // 6. STORAGE & UI HELPERS
  // =========================================================
  function showScreen(targetKey) {
    Object.entries(dom.screens).forEach(([key, el]) => {
      el.classList.toggle("hidden", key !== targetKey);
    });
  }

  function showStartError(message) {
    if (!message) {
      dom.startError.classList.add("hidden");
      dom.startError.textContent = "";
      return;
    }
    dom.startError.textContent = message;
    dom.startError.classList.remove("hidden");
  }

  function setStartLoading(isLoading, statusText = "") {
    dom.startGameBtn.disabled = isLoading;
    dom.startGameBtn.textContent = isLoading
      ? "Loading Kattangal Imagery…"
      : "Load Kattangal Imagery & Play";

    if (statusText) {
      dom.startStatus.textContent = statusText;
      dom.startStatus.classList.remove("hidden");
    } else {
      dom.startStatus.classList.add("hidden");
    }
  }

  function loadSavedPreferences() {
    try {
      const best = Number(localStorage.getItem(CONFIG.STORAGE_KEYS.BEST) || 0);
      if (best > 0) {
        dom.bestScoreValue.textContent = best.toLocaleString();
        dom.bestScoreBadge.classList.remove("hidden");
      }
      const savedToken = localStorage.getItem(CONFIG.STORAGE_KEYS.TOKEN);
      if (savedToken) dom.tokenInput.value = savedToken;
    } catch {
      // Ignore storage errors
    }
  }

  function saveBestScore(score) {
    try {
      const prev = Number(localStorage.getItem(CONFIG.STORAGE_KEYS.BEST) || 0);
      if (score > prev) {
        localStorage.setItem(CONFIG.STORAGE_KEYS.BEST, String(score));
      }
    } catch {
      // Ignore storage errors
    }
    loadSavedPreferences();
  }

  // =========================================================
  // 7. MAPILLARY FETCHING & RANDOM 5-LOCALITY SELECTION
  // =========================================================
  async function queryMapillaryVectorTiles(bboxCoords, token) {
    const [minLon, minLat, maxLon, maxLat] = bboxCoords;
    const tiles = getTilesForBbox(bboxCoords, CONFIG.TILE_ZOOM);
    console.info(
      `[KattangalGuessr] Fetching ${tiles.length} Mapillary z${CONFIG.TILE_ZOOM} vector tiles...`
    );

    const tileResults = await Promise.all(
      tiles.map(async ({ x, y, z }) => {
        const url = `https://tiles.mapillary.com/maps/vtp/mly1_public/2/${z}/${x}/${y}?access_token=${encodeURIComponent(
          token
        )}`;
        const res = await fetch(url);

        if (res.status === 401 || res.status === 403) {
          throw new Error(
            "Mapillary rejected this access token (401/403). Verify you copied the Client Token (starts with MLY|)."
          );
        }
        if (res.status === 204 || res.status === 404 || !res.ok) return [];

        const buf = await res.arrayBuffer();
        return decodeMapillaryImageTile(buf, x, y, z);
      })
    );

    const seen = new Set();
    const insideBbox = [];
    const allTilePoints = [];

    for (const list of tileResults) {
      for (const item of list) {
        if (seen.has(item.imageId)) continue;
        seen.add(item.imageId);
        allTilePoints.push(item);

        if (
          item.lng >= minLon &&
          item.lng <= maxLon &&
          item.lat >= minLat &&
          item.lat <= maxLat
        ) {
          insideBbox.push(item);
        }
      }
    }

    console.info(
      `[KattangalGuessr] Decoded ${allTilePoints.length} captures (${insideBbox.length} strictly inside bbox).`
    );

    return insideBbox.length >= CONFIG.TOTAL_ROUNDS ? insideBbox : allTilePoints;
  }

  async function tryEnrichImageViaGraph(candidate, token) {
    if (state.imageMetaCache[candidate.imageId]) {
      return { ok: true, item: state.imageMetaCache[candidate.imageId] };
    }

    const url =
      `https://graph.mapillary.com/${candidate.imageId}` +
      `?fields=id,thumb_2048_url,thumb_1024_url,is_pano,width,height` +
      `&access_token=${token}`;

    try {
      const res = await fetch(url);
      if (!res.ok) {
        let bodyText = "";
        try {
          bodyText = await res.text();
        } catch {
          // ignore
        }
        return { errorStatus: res.status, errorBody: bodyText };
      }

      const data = await res.json();
      const imageUrl = data.thumb_2048_url || data.thumb_1024_url;
      if (!imageUrl) {
        return { errorStatus: 200, errorBody: "No thumbnail URL in Graph response" };
      }

      const enriched = {
        ...candidate,
        imageUrl,
        isPano: Boolean(data.is_pano ?? candidate.isPano),
        width: data.width || 2048,
        height: data.height || 1024,
      };

      state.imageMetaCache[candidate.imageId] = enriched;
      return { ok: true, item: enriched };
    } catch (err) {
      return { errorStatus: 0, errorBody: err.message };
    }
  }

  /**
   * Shuffles the 18 Kattangal localities (Fisher–Yates) and matches up to `maxCount`
   * distinct localities to live nearby Mapillary captures, without repetition.
   * Tops up with spatially spread captures from the pool if fewer localities have nearby imagery.
   */
  function pickRandomLocalityCandidates(pool, selectedZone, preferPano, maxCount = 12) {
    const coreShuffled = shuffle(KATTANGAL_LOCATIONS.filter((l) => l.zone === "core"));
    const greaterShuffled = shuffle(
      KATTANGAL_LOCATIONS.filter((l) => l.zone === "greater")
    );

    const shuffledLocalities =
      selectedZone === "core"
        ? [...coreShuffled, ...greaterShuffled]
        : shuffle(KATTANGAL_LOCATIONS);

    const candidates = [];
    const usedIds = new Set();

    // Pass 1: Match each randomly shuffled locality to a real Mapillary capture nearby
    for (const locality of shuffledLocalities) {
      if (candidates.length >= maxCount) break;

      const nearby = pool.filter((img) => {
        if (usedIds.has(img.imageId)) return false;
        const distToLocality = haversineDistanceMetres(
          locality.lat,
          locality.lng,
          img.lat,
          img.lng
        );
        if (distToLocality > CONFIG.LOCALITY_MATCH_RADIUS_M) return false;

        // Ensure chosen rounds are at least 100m apart from each other
        return !candidates.some(
          (c) =>
            haversineDistanceMetres(c.lat, c.lng, img.lat, img.lng) <
            CONFIG.MIN_ROUND_SEPARATION_M
        );
      });

      if (nearby.length === 0) continue;

      // Prefer 360° panos if toggle is checked AND any exist here; otherwise pick any nearby capture
      const panosHere = preferPano ? nearby.filter((img) => img.isPano) : [];
      const pickPool = panosHere.length > 0 ? panosHere : nearby;
      const chosen = pickPool[Math.floor(Math.random() * pickPool.length)];
      const distM = haversineDistanceMetres(
        locality.lat,
        locality.lng,
        chosen.lat,
        chosen.lng
      );

      candidates.push({
        ...chosen,
        name:
          distM < 120
            ? `At ${locality.name}`
            : `Near ${locality.name} (~${formatDistance(distM)})`,
      });
      usedIds.add(chosen.imageId);
    }

    // Pass 2: Top up with spatially spread captures from the overall pool if needed
    const remainingPool = preferPano
      ? [...shuffle(pool.filter((i) => i.isPano)), ...shuffle(pool.filter((i) => !i.isPano))]
      : shuffle(pool);

    for (const item of remainingPool) {
      if (candidates.length >= maxCount) break;
      if (usedIds.has(item.imageId)) continue;

      const tooClose = candidates.some(
        (c) =>
          haversineDistanceMetres(c.lat, c.lng, item.lat, item.lng) <
          CONFIG.MIN_ROUND_SEPARATION_M
      );
      if (tooClose) continue;

      candidates.push(item);
      usedIds.add(item.imageId);
    }

    // Pass 3: Final safety top-up
    for (const item of remainingPool) {
      if (candidates.length >= CONFIG.TOTAL_ROUNDS) break;
      if (usedIds.has(item.imageId)) continue;
      candidates.push(item);
      usedIds.add(item.imageId);
    }

    return candidates;
  }

  /**
   * Probes Graph API once for high-res Pannellum photos; falls back cleanly to
   * Mapillary photo-only embed mode if Graph API returns HTTP 400/403.
   */
  async function selectPlayableRounds(pool, selectedZone, preferPano, token) {
    const shortlist = pickRandomLocalityCandidates(pool, selectedZone, preferPano, 12);
    if (shortlist.length < CONFIG.TOTAL_ROUNDS) {
      throw new Error(`Only ${shortlist.length} distinct Kattangal captures found.`);
    }

    setStartLoading(true, "Preparing 5 random Kattangal locations…");
    const probe = await tryEnrichImageViaGraph(shortlist[0], token);

    if (!probe.ok) {
      console.warn(
        `[KattangalGuessr] Graph API returned HTTP ${probe.errorStatus}; using Mapillary Photo Embed for all 5 rounds.`
      );
      const chosen5 = shortlist.slice(0, CONFIG.TOTAL_ROUNDS).map((item) => ({
        ...item,
        imageUrl: null,
        forceEmbed: true,
      }));
      console.info(
        "[KattangalGuessr] 5 random Kattangal rounds selected:",
        chosen5.map((r) => `${r.name} (${r.lat.toFixed(5)}, ${r.lng.toFixed(5)})`)
      );
      return chosen5;
    }

    const verified = [probe.item];
    const remaining = shortlist.slice(1);

    for (let i = 0; i < remaining.length && verified.length < CONFIG.TOTAL_ROUNDS; i += 4) {
      const batch = remaining.slice(i, i + 4);
      setStartLoading(
        true,
        `Loading high-res Kattangal photos (${verified.length}/${CONFIG.TOTAL_ROUNDS} ready)…`
      );
      const results = await Promise.all(
        batch.map((cand) => tryEnrichImageViaGraph(cand, token))
      );
      for (const res of results) {
        if (res.ok && verified.length < CONFIG.TOTAL_ROUNDS) {
          verified.push(res.item);
        }
      }
    }

    for (const cand of shortlist) {
      if (verified.length >= CONFIG.TOTAL_ROUNDS) break;
      if (!verified.some((v) => v.imageId === cand.imageId)) {
        verified.push({ ...cand, imageUrl: null, forceEmbed: true });
      }
    }

    console.info(
      "[KattangalGuessr] 5 random Kattangal rounds verified:",
      verified.map((r) => `${r.name} (${r.lat.toFixed(5)}, ${r.lng.toFixed(5)})`)
    );
    return verified;
  }

  async function fetchKattangalRounds() {
    const token = dom.tokenInput.value.trim();
    if (!token) {
      throw new Error("Please enter your free Mapillary Client Access Token first.");
    }
    if (!token.startsWith("MLY|")) {
      throw new Error(
        'That does not look like a Mapillary Client Token — it should start with "MLY|".'
      );
    }

    state.accessToken = token;
    try {
      localStorage.setItem(CONFIG.STORAGE_KEYS.TOKEN, token);
    } catch {
      // Ignore storage error
    }

    const selectedZone = dom.zoneSelect.value;
    const preferPano = dom.preferPanoToggle.checked;
    const cacheKey = `${selectedZone}:${token.slice(0, 18)}`;

    let pool = state.poolCache[cacheKey];

    if (!pool) {
      const zoneCfg = CONFIG.BBOXES[selectedZone];
      setStartLoading(true, `Reading Mapillary vector tiles for ${zoneCfg.label}…`);
      pool = await queryMapillaryVectorTiles(zoneCfg.coords, token);

      if (pool.length < CONFIG.TOTAL_ROUNDS && selectedZone === "core") {
        setStartLoading(
          true,
          `Found ${pool.length} captures in core Kattangal — expanding to Chathamangalam & Poolacode…`
        );
        pool = await queryMapillaryVectorTiles(CONFIG.BBOXES.greater.coords, token);
      }

      if (pool.length < CONFIG.TOTAL_ROUNDS) {
        throw new Error(`Found only ${pool.length} Mapillary captures in Kattangal.`);
      }

      state.poolCache[cacheKey] = pool;
    }

    return selectPlayableRounds(pool, selectedZone, preferPano, token);
  }

  // =========================================================
  // 8. MULTI-FALLBACK VIEWER (PANNELLUM / PAN-ZOOM / EMBED)
  // =========================================================
  function destroyAllViewers() {
    if (state.panoViewer) {
      try {
        state.panoViewer.destroy();
      } catch {
        // Safe cleanup
      }
      state.panoViewer = null;
    }
    dom.pannellumContainer.innerHTML = "";
    dom.pannellumContainer.classList.add("hidden");

    dom.panzoomContainer.classList.add("hidden");
    dom.panzoomImage.onload = null;
    dom.panzoomImage.onerror = null;
    dom.panzoomImage.src = "";

    dom.embedViewer.classList.add("hidden");
    dom.embedViewer.onload = null;
    dom.embedViewer.src = "about:blank";
  }

  function applyPanZoomTransform() {
    const { scale, x, y } = state.pz;
    dom.panzoomImage.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  }

  function mountPanZoomViewer(roundItem) {
    destroyAllViewers();
    state.activeViewerMode = "native";
    dom.toggleViewerModeBtn.textContent = "Interactive View";
    dom.toggleViewerModeBtn.classList.remove("hidden");
    dom.panzoomContainer.classList.remove("hidden");
    dom.viewerLoading.classList.remove("hidden");
    dom.viewerLoadingText.textContent = "Loading Kattangal street photo…";

    state.pz = { scale: 1.08, x: 0, y: 0, dragging: false, startX: 0, startY: 0 };
    applyPanZoomTransform();

    dom.panzoomImage.onload = () => {
      dom.viewerLoading.classList.add("hidden");
    };
    dom.panzoomImage.onerror = () => {
      dom.viewerLoading.classList.add("hidden");
      mountEmbedViewer(roundItem);
    };
    dom.panzoomImage.src = roundItem.imageUrl;
  }

  function mountEmbedViewer(roundItem) {
    destroyAllViewers();
    state.activeViewerMode = "embed";
    dom.toggleViewerModeBtn.classList.toggle("hidden", !roundItem.imageUrl);
    dom.toggleViewerModeBtn.textContent = "Fast Photo View";
    dom.embedViewer.classList.remove("hidden");
    dom.viewerLoading.classList.remove("hidden");
    dom.viewerLoadingText.textContent = "Loading Mapillary street view…";

    dom.embedViewer.onload = () => {
      dom.viewerLoading.classList.add("hidden");
    };
    dom.embedViewer.src = `https://www.mapillary.com/embed?image_key=${encodeURIComponent(
      roundItem.imageId
    )}&style=photo`;

    setTimeout(() => {
      dom.viewerLoading.classList.add("hidden");
    }, 2400);
  }

  function mountPannellumViewer(roundItem) {
    if (!roundItem.imageUrl || roundItem.forceEmbed) {
      mountEmbedViewer(roundItem);
      return;
    }

    destroyAllViewers();
    state.activeViewerMode = "native";
    dom.toggleViewerModeBtn.classList.remove("hidden");
    dom.toggleViewerModeBtn.textContent = "Interactive View";
    dom.pannellumContainer.classList.remove("hidden");
    dom.viewerLoading.classList.remove("hidden");
    dom.viewerLoadingText.textContent = roundItem.isPano
      ? "Rendering 360° Kattangal panorama…"
      : "Rendering interactive Kattangal street view…";

    let panoConfig;
    if (roundItem.isPano) {
      panoConfig = {
        type: "equirectangular",
        panorama: roundItem.imageUrl,
        autoLoad: true,
        crossOrigin: "anonymous",
        compass: true,
        showZoomCtrl: true,
        showFullscreenCtrl: false,
        pitch: 0,
        yaw: 0,
        hfov: 100,
      };
    } else {
      const aspect = (roundItem.width || 16) / (roundItem.height || 9);
      const haov = aspect >= 1 ? Math.min(120, Math.max(85, aspect * 62)) : 80 * aspect;
      const vaov = haov / aspect;
      panoConfig = {
        type: "equirectangular",
        panorama: roundItem.imageUrl,
        autoLoad: true,
        crossOrigin: "anonymous",
        haov,
        vaov,
        vOffset: 0,
        minYaw: -(haov / 2),
        maxYaw: haov / 2,
        minPitch: -(vaov / 2),
        maxPitch: vaov / 2,
        pitch: 0,
        yaw: 0,
        hfov: Math.min(haov * 0.82, 72),
        minHfov: 28,
        maxHfov: Math.min(haov, 95),
        backgroundColor: [0.04, 0.07, 0.13],
        showZoomCtrl: true,
        showFullscreenCtrl: false,
        compass: false,
      };
    }

    state.panoViewer = pannellum.viewer("pannellum-viewer", panoConfig);

    state.panoViewer.on("load", () => {
      dom.viewerLoading.classList.add("hidden");
    });

    state.panoViewer.on("error", () => {
      if (roundItem.isPano) {
        mountEmbedViewer(roundItem);
      } else {
        mountPanZoomViewer(roundItem);
      }
    });
  }

  function mountRoundViewer(roundItem) {
    dom.hudCaptureTag.textContent = roundItem.isPano ? "360° Pano" : "Street View";
    mountPannellumViewer(roundItem);
  }

  function resetCurrentView() {
    const loc = state.rounds[state.currentRoundIndex];
    if (!loc) return;

    if (state.activeViewerMode === "embed") {
      mountEmbedViewer(loc);
    } else if (state.panoViewer) {
      state.panoViewer.setPitch(0);
      state.panoViewer.setYaw(0);
      state.panoViewer.setHfov(loc.isPano ? 100 : 68);
    } else {
      state.pz = { scale: 1.08, x: 0, y: 0, dragging: false, startX: 0, startY: 0 };
      applyPanZoomTransform();
    }
  }

  // =========================================================
  // 9. LEAFLET MAPS (GUESS, RESULT, SUMMARY)
  // =========================================================
  function initGuessMap() {
    if (state.guessMap) {
      state.guessMap.setView(CONFIG.DEFAULT_CENTER, CONFIG.DEFAULT_ZOOM);
      if (state.guessMarker) {
        state.guessMap.removeLayer(state.guessMarker);
        state.guessMarker = null;
      }
      setTimeout(() => state.guessMap.invalidateSize(), 120);
      return;
    }

    state.guessMap = L.map("guess-map", {
      center: CONFIG.DEFAULT_CENTER,
      zoom: CONFIG.DEFAULT_ZOOM,
      zoomControl: true,
    });

    addOsmTileLayer(state.guessMap);

    state.guessMap.on("click", (event) => {
      placeOrMoveGuessMarker(event.latlng.lat, event.latlng.lng);
    });

    setTimeout(() => state.guessMap.invalidateSize(), 120);
  }

  function placeOrMoveGuessMarker(lat, lng) {
    state.currentGuess = { lat, lng };

    if (!state.guessMarker) {
      state.guessMarker = L.marker([lat, lng], {
        draggable: true,
        icon: createPinIcon("guess", "?"),
      }).addTo(state.guessMap);

      state.guessMarker.on("dragend", (evt) => {
        const pos = evt.target.getLatLng();
        state.currentGuess = { lat: pos.lat, lng: pos.lng };
        updateGuessUiState();
      });
    } else {
      state.guessMarker.setLatLng([lat, lng]);
    }

    updateGuessUiState();
  }

  function updateGuessUiState() {
    const hasGuess = Boolean(state.currentGuess);
    dom.confirmGuessBtn.disabled = !hasGuess;
    dom.confirmGuessBtn.textContent = hasGuess ? "Confirm Guess" : "Place a Pin to Guess";
    dom.mobilePinIndicator.classList.toggle("hidden", !hasGuess);

    dom.guessCoordsHint.textContent = hasGuess
      ? `Pin placed (${state.currentGuess.lat.toFixed(4)}, ${state.currentGuess.lng.toFixed(
          4
        )}) — drag to fine-tune`
      : "Click on the map to place your pin";
  }

  function renderResultMap(roundResult) {
    if (state.resultMap) {
      state.resultMap.remove();
      state.resultMap = null;
    }

    state.resultMap = L.map("result-map", {
      center: [roundResult.actual.lat, roundResult.actual.lng],
      zoom: 16,
    });

    addOsmTileLayer(state.resultMap);

    const actualLatLng = [roundResult.actual.lat, roundResult.actual.lng];
    L.marker(actualLatLng, { icon: createPinIcon("actual", "★") })
      .addTo(state.resultMap)
      .bindPopup(`<strong>Actual Spot:</strong> ${roundResult.location.name}`)
      .openPopup();

    if (roundResult.guess) {
      const guessLatLng = [roundResult.guess.lat, roundResult.guess.lng];
      L.marker(guessLatLng, { icon: createPinIcon("guess", "?") })
        .addTo(state.resultMap)
        .bindPopup("<strong>Your Guess</strong>");

      L.polyline([guessLatLng, actualLatLng], {
        color: "#f59e0b",
        weight: 3,
        dashArray: "8, 8",
        opacity: 0.9,
      }).addTo(state.resultMap);

      state.resultMap.fitBounds(L.latLngBounds([guessLatLng, actualLatLng]), {
        padding: [60, 60],
        maxZoom: 17,
      });
    }

    setTimeout(() => state.resultMap.invalidateSize(), 120);
  }

  function renderSummaryMap(results) {
    if (state.summaryMap) {
      state.summaryMap.remove();
      state.summaryMap = null;
    }

    state.summaryMap = L.map("summary-map", {
      center: CONFIG.DEFAULT_CENTER,
      zoom: CONFIG.DEFAULT_ZOOM,
    });

    addOsmTileLayer(state.summaryMap);

    const allPoints = [];

    results.forEach((entry, idx) => {
      const roundNum = idx + 1;
      const actualLatLng = [entry.actual.lat, entry.actual.lng];
      allPoints.push(actualLatLng);

      L.marker(actualLatLng, { icon: createPinIcon("actual", String(roundNum)) })
        .addTo(state.summaryMap)
        .bindPopup(
          `<strong>Round ${roundNum}: ${entry.location.name}</strong><br/>` +
            `Distance: ${formatDistance(entry.distanceMetres)} · ${entry.score.toLocaleString()} pts`
        );

      if (entry.guess) {
        const guessLatLng = [entry.guess.lat, entry.guess.lng];
        allPoints.push(guessLatLng);

        L.marker(guessLatLng, { icon: createPinIcon("guess", String(roundNum)) })
          .addTo(state.summaryMap)
          .bindPopup(`<strong>Round ${roundNum} Guess</strong>`);

        L.polyline([guessLatLng, actualLatLng], {
          color: "#f59e0b",
          weight: 2.5,
          dashArray: "6, 6",
          opacity: 0.85,
        }).addTo(state.summaryMap);
      }
    });

    if (allPoints.length > 0) {
      state.summaryMap.fitBounds(L.latLngBounds(allPoints), {
        padding: [40, 40],
        maxZoom: 16,
      });
    }

    setTimeout(() => state.summaryMap.invalidateSize(), 150);
  }

  // =========================================================
  // 10. TIMER & CORE GAME FLOW
  // =========================================================
  function clearRoundTimer() {
    if (state.timerId !== null) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    dom.hudTimerWrap.classList.remove("timer-warning");
  }

  function startRoundTimer() {
    clearRoundTimer();
    if (!state.timedMode) {
      dom.hudTimerWrap.classList.add("hidden");
      return;
    }

    state.secondsRemaining = CONFIG.ROUND_TIME_SECONDS;
    dom.hudTimer.textContent = formatTimer(state.secondsRemaining);
    dom.hudTimerWrap.classList.remove("hidden");

    state.timerId = setInterval(() => {
      state.secondsRemaining -= 1;
      dom.hudTimer.textContent = formatTimer(Math.max(0, state.secondsRemaining));

      if (state.secondsRemaining <= 10) {
        dom.hudTimerWrap.classList.add("timer-warning");
      }

      if (state.secondsRemaining <= 0) {
        clearRoundTimer();
        submitGuess(true);
      }
    }, 1000);
  }

  async function startNewGame() {
    showStartError("");
    state.timedMode = dom.timerToggle.checked;

    try {
      const rounds = await fetchKattangalRounds();
      setStartLoading(false);

      state.rounds = rounds;
      state.currentRoundIndex = 0;
      state.totalScore = 0;
      state.results = [];
      state.isMapExpanded = false;
      dom.mapWrapper.classList.remove("expanded", "mobile-open");

      startRound();
    } catch (err) {
      setStartLoading(false);
      showStartError(err?.message || "Failed to load Kattangal imagery from Mapillary.");
    }
  }

  function startRound() {
    const roundItem = state.rounds[state.currentRoundIndex];
    state.currentGuess = null;

    dom.hudRound.textContent = `${state.currentRoundIndex + 1} / ${CONFIG.TOTAL_ROUNDS}`;
    dom.hudScore.textContent = state.totalScore.toLocaleString();
    dom.mapWrapper.classList.remove("mobile-open");
    updateGuessUiState();

    showScreen("game");
    mountRoundViewer(roundItem);
    initGuessMap();
    startRoundTimer();
  }

  function submitGuess(isTimeout = false) {
    if (!state.currentGuess && !isTimeout) return;

    clearRoundTimer();
    destroyAllViewers();

    const location = state.rounds[state.currentRoundIndex];
    const guess = state.currentGuess ? { ...state.currentGuess } : null;

    const distanceMetres = guess
      ? haversineDistanceMetres(guess.lat, guess.lng, location.lat, location.lng)
      : null;

    const score = calculateScore(distanceMetres);
    state.totalScore += score;

    const roundResult = {
      roundNumber: state.currentRoundIndex + 1,
      location,
      actual: { lat: location.lat, lng: location.lng },
      guess,
      distanceMetres,
      score,
    };

    state.results.push(roundResult);
    showRoundResult(roundResult);
  }

  function showRoundResult(roundResult) {
    showScreen("result");

    const typeLabel = roundResult.location.isPano ? "360° Panorama" : "Street Capture";
    const dateLabel = formatCaptureDate(roundResult.location.capturedAt);

    dom.resultRoundLabel.textContent = `Round ${roundResult.roundNumber} of ${CONFIG.TOTAL_ROUNDS}`;
    dom.resultLocationName.textContent = roundResult.location.name;
    dom.resultLocationMeta.textContent = `Mapillary ${typeLabel} · Captured ${dateLabel} · (${roundResult.actual.lat.toFixed(
      5
    )}, ${roundResult.actual.lng.toFixed(5)})`;

    dom.resultPoints.textContent = roundResult.score.toLocaleString();
    dom.resultDistance.textContent =
      roundResult.distanceMetres !== null
        ? `Your guess was ${formatDistance(roundResult.distanceMetres)} from the actual spot`
        : "No guess placed before the timer expired";
    dom.resultFeedback.textContent = getRoundFeedback(
      roundResult.distanceMetres,
      roundResult.score
    );

    const isLast = state.currentRoundIndex === CONFIG.TOTAL_ROUNDS - 1;
    dom.nextRoundBtn.textContent = isLast ? "View Final Summary →" : "Next Round →";

    dom.resultScoreBar.style.width = "0%";
    requestAnimationFrame(() => {
      dom.resultScoreBar.style.width = `${
        (roundResult.score / CONFIG.MAX_SCORE_PER_ROUND) * 100
      }%`;
    });

    renderResultMap(roundResult);
  }

  function advanceAfterResult() {
    if (state.currentRoundIndex < CONFIG.TOTAL_ROUNDS - 1) {
      state.currentRoundIndex += 1;
      startRound();
    } else {
      showFinalSummary();
    }
  }

  function showFinalSummary() {
    showScreen("summary");
    saveBestScore(state.totalScore);

    dom.summaryTotalScore.textContent = state.totalScore.toLocaleString();
    dom.summaryRankBadge.textContent = getRankTitle(state.totalScore);

    const guessed = state.results.filter((r) => r.distanceMetres !== null);
    if (guessed.length > 0) {
      const avgDist =
        guessed.reduce((sum, r) => sum + r.distanceMetres, 0) / guessed.length;
      dom.summaryAvgDistance.textContent = formatDistance(avgDist);
    } else {
      dom.summaryAvgDistance.textContent = "—";
    }

    const bestRound = state.results.reduce(
      (best, curr) => (curr.score > best.score ? curr : best),
      state.results[0]
    );
    dom.summaryBestRound.textContent = `${bestRound.score.toLocaleString()} pts (R${
      bestRound.roundNumber
    })`;

    dom.summaryBreakdownBody.innerHTML = state.results
      .map(
        (r) => `
        <tr>
          <td>Round ${r.roundNumber}</td>
          <td>
            <strong>${r.location.name}</strong><br />
            <small style="color:#94a3b8">
              ${r.location.isPano ? "360° Pano" : "Street View"} · ${formatCaptureDate(
                r.location.capturedAt
              )}
            </small>
          </td>
          <td>${formatDistance(r.distanceMetres)}</td>
          <td class="score-cell">${r.score.toLocaleString()}</td>
        </tr>
      `
      )
      .join("");

    renderSummaryMap(state.results);
  }

  // =========================================================
  // 11. EVENT LISTENERS & PAN/ZOOM INTERACTION
  // =========================================================
  function toggleDesktopMapSize() {
    state.isMapExpanded = !state.isMapExpanded;
    dom.mapWrapper.classList.toggle("expanded", state.isMapExpanded);
    dom.mapExpandBtn.textContent = state.isMapExpanded ? "⤡" : "⤢";
    setTimeout(() => {
      if (state.guessMap) state.guessMap.invalidateSize();
    }, 260);
  }

  function setMobileMapOpen(isOpen) {
    dom.mapWrapper.classList.toggle("mobile-open", isOpen);
    if (isOpen) {
      setTimeout(() => {
        if (state.guessMap) state.guessMap.invalidateSize();
      }, 300);
    }
  }

  function adjustPanZoom(delta) {
    state.pz.scale = Math.min(3.5, Math.max(0.85, state.pz.scale + delta));
    applyPanZoomTransform();
  }

  dom.panzoomContainer.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".panzoom-controls")) return;
    state.pz.dragging = true;
    state.pz.startX = e.clientX - state.pz.x;
    state.pz.startY = e.clientY - state.pz.y;
    dom.panzoomContainer.setPointerCapture(e.pointerId);
  });

  dom.panzoomContainer.addEventListener("pointermove", (e) => {
    if (!state.pz.dragging) return;
    state.pz.x = e.clientX - state.pz.startX;
    state.pz.y = e.clientY - state.pz.startY;
    applyPanZoomTransform();
  });

  dom.panzoomContainer.addEventListener("pointerup", () => {
    state.pz.dragging = false;
  });

  dom.panzoomContainer.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      adjustPanZoom(e.deltaY < 0 ? 0.16 : -0.16);
    },
    { passive: false }
  );

  dom.zoomInBtn.addEventListener("click", () => adjustPanZoom(0.25));
  dom.zoomOutBtn.addEventListener("click", () => adjustPanZoom(-0.25));

  dom.toggleViewerModeBtn.addEventListener("click", () => {
    const loc = state.rounds[state.currentRoundIndex];
    if (!loc || !loc.imageUrl) return;
    if (state.activeViewerMode === "embed") {
      mountPannellumViewer(loc);
    } else {
      mountEmbedViewer(loc);
    }
  });

  dom.startGameBtn.addEventListener("click", startNewGame);
  dom.confirmGuessBtn.addEventListener("click", () => submitGuess(false));
  dom.nextRoundBtn.addEventListener("click", advanceAfterResult);
  dom.playAgainBtn.addEventListener("click", startNewGame);
  dom.resetViewBtn.addEventListener("click", resetCurrentView);

  const returnToMenu = () => {
    clearRoundTimer();
    destroyAllViewers();
    showScreen("start");
  };

  dom.homeBtn.addEventListener("click", returnToMenu);
  dom.quitGameBtn.addEventListener("click", returnToMenu);

  dom.mapExpandBtn.addEventListener("click", toggleDesktopMapSize);
  dom.mapRecenterBtn.addEventListener("click", () => {
    if (state.guessMap) state.guessMap.setView(CONFIG.DEFAULT_CENTER, CONFIG.DEFAULT_ZOOM);
  });

  dom.mobileMapToggleBtn.addEventListener("click", () => setMobileMapOpen(true));
  dom.mapCloseMobileBtn.addEventListener("click", () => setMobileMapOpen(false));

  window.addEventListener("keydown", (event) => {
    const isGameVisible = !dom.screens.game.classList.contains("hidden");
    const isResultVisible = !dom.screens.result.classList.contains("hidden");

    if (event.code === "Space" && document.activeElement.tagName !== "INPUT") {
      if (isGameVisible && state.currentGuess) {
        event.preventDefault();
        submitGuess(false);
      } else if (isResultVisible) {
        event.preventDefault();
        advanceAfterResult();
      }
    } else if (
      event.key.toLowerCase() === "m" &&
      isGameVisible &&
      document.activeElement.tagName !== "INPUT"
    ) {
      toggleDesktopMapSize();
    }
  });

  window.addEventListener("resize", () => {
    if (state.guessMap && !dom.screens.game.classList.contains("hidden")) {
      state.guessMap.invalidateSize();
    }
    if (state.resultMap && !dom.screens.result.classList.contains("hidden")) {
      state.resultMap.invalidateSize();
    }
    if (state.summaryMap && !dom.screens.summary.classList.contains("hidden")) {
      state.summaryMap.invalidateSize();
    }
  });

  // Boot
  loadSavedPreferences();
  showScreen("start");
})();
