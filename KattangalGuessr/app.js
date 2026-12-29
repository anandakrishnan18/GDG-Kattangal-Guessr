/**
 * KattangalGuessr — Live Mapillary Edition
 * ---------------------------------------------------------
 * Stack:
 *  - Mapillary Graph API v4 (live bounding-box image discovery around Kattangal)
 *  - MapillaryJS 4.1.2 (WebGL interactive 360° & street-level viewer)
 *  - Leaflet 1.9.4 + OpenStreetMap tiles (guess, result, and summary maps)
 *  - Vanilla ES6 JS (Haversine distance, metre-calibrated scoring, Fisher–Yates shuffle)
 */

(() => {
  "use strict";

  // =========================================================
  // 1. CONFIGURATION & VERIFIED KATTANGAL COORDINATES
  // =========================================================
  const CONFIG = {
    TOTAL_ROUNDS: 5,
    MAX_SCORE_PER_ROUND: 5000,
    PERFECT_RADIUS_M: 15, // GPS accuracy tolerance
    SCORE_DECAY_SCALE_M: 450, // Calibrated for locality-scale distances (metres)
    ZERO_SCORE_CUTOFF_M: 3500,
    ROUND_TIME_SECONDS: 60,
    MIN_ROUND_SEPARATION_M: 100, // Keeps all 5 rounds spatially distinct
    DEFAULT_CENTER: [11.3202, 75.9362], // Kattangal / NIT Calicut
    DEFAULT_ZOOM: 15,
    /**
     * Mapillary API v4 bounding boxes: [minLon, minLat, maxLon, maxLat]
     * Note: Mapillary requires bbox area < 0.01 square degrees.
     *  - core:    0.043° × 0.036° = 0.00155 sq deg (Kattangal & NITC)
     *  - greater: 0.080° × 0.070° = 0.00560 sq deg (Kattangal, Chathamangalam, Poolacode)
     */
    BBOXES: {
      core: {
        label: "Core Kattangal & NITC",
        coords: [75.915, 11.302, 75.958, 11.338],
      },
      greater: {
        label: "Greater Kattangal (Chathamangalam & Poolacode)",
        coords: [75.895, 11.285, 75.975, 11.355],
      },
    },
    STORAGE_KEYS: {
      BEST: "kattangal_guessr_mapillary_best_v1",
      TOKEN: "kattangal_guessr_mapillary_token",
    },
  };

  /**
   * Verified Kattangal & surrounding locality reference coordinates.
   * Used via Haversine distance to give each live Mapillary capture
   * a human-readable locality label on the Result and Summary screens.
   */
  const KATTANGAL_LANDMARKS = [
    { name: "Kattangal Junction", lat: 11.3182165, lng: 75.9376146 },
    { name: "Kattangal Center", lat: 11.3208991, lng: 75.9340762 },
    { name: "NIT Calicut Campus", lat: 11.3228, lng: 75.9387 },
    { name: "Chathamangalam Village", lat: 11.3244641, lng: 75.9319188 },
    { name: "Chathamangalam West", lat: 11.308291, lng: 75.910555 },
    { name: "Chathamangalam Panchayath", lat: 11.3108949, lng: 75.9579358 },
    { name: "Poolacode", lat: 11.2934562, lng: 75.9390093 },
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
    // Viewer & Map instances
    mapillaryViewer: null,
    guessMap: null,
    guessMarker: null,
    resultMap: null,
    summaryMap: null,
    // Cache fetched Mapillary pools by zone so "Play Again" is instant
    poolCache: {},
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
    // Start screen
    tokenInput: document.getElementById("mapillary-token"),
    zoneSelect: document.getElementById("zone-select"),
    preferPanoToggle: document.getElementById("prefer-pano-toggle"),
    timerToggle: document.getElementById("timer-toggle"),
    bestScoreBadge: document.getElementById("best-score-badge"),
    bestScoreValue: document.getElementById("best-score-value"),
    startError: document.getElementById("start-error"),
    startStatus: document.getElementById("start-status"),
    startGameBtn: document.getElementById("start-game-btn"),
    // Game screen
    mapillaryContainer: document.getElementById("mapillary-viewer"),
    viewerLoading: document.getElementById("viewer-loading"),
    viewerLoadingText: document.getElementById("viewer-loading-text"),
    hudCaptureTag: document.getElementById("hud-capture-tag"),
    hudRound: document.getElementById("hud-round"),
    hudScore: document.getElementById("hud-score"),
    hudTimerWrap: document.getElementById("hud-timer-wrap"),
    hudTimer: document.getElementById("hud-timer"),
    resetSpotBtn: document.getElementById("reset-spot-btn"),
    quitGameBtn: document.getElementById("quit-game-btn"),
    mapWrapper: document.getElementById("map-wrapper"),
    mapExpandBtn: document.getElementById("map-expand-btn"),
    mapRecenterBtn: document.getElementById("map-recenter-btn"),
    mapCloseMobileBtn: document.getElementById("map-close-mobile-btn"),
    guessCoordsHint: document.getElementById("guess-coords-hint"),
    confirmGuessBtn: document.getElementById("confirm-guess-btn"),
    mobileMapToggleBtn: document.getElementById("mobile-map-toggle-btn"),
    mobilePinIndicator: document.getElementById("mobile-pin-indicator"),
    // Result screen
    resultRoundLabel: document.getElementById("result-round-label"),
    resultLocationName: document.getElementById("result-location-name"),
    resultLocationMeta: document.getElementById("result-location-meta"),
    resultPoints: document.getElementById("result-points"),
    resultDistance: document.getElementById("result-distance"),
    resultScoreBar: document.getElementById("result-score-bar"),
    resultFeedback: document.getElementById("result-feedback"),
    nextRoundBtn: document.getElementById("next-round-btn"),
    // Summary screen
    summaryTotalScore: document.getElementById("summary-total-score"),
    summaryRankBadge: document.getElementById("summary-rank-badge"),
    summaryAvgDistance: document.getElementById("summary-avg-distance"),
    summaryBestRound: document.getElementById("summary-best-round"),
    summaryBreakdownBody: document.getElementById("summary-breakdown-body"),
    playAgainBtn: document.getElementById("play-again-btn"),
    homeBtn: document.getElementById("home-btn"),
  };

  // =========================================================
  // 4. MATH, HAVERSINE & SCORING UTILITIES
  // =========================================================
  function shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  /**
   * Computes great-circle distance in metres using the Haversine formula.
   */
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

  /**
   * Locality-calibrated exponential scoring (metres, not kilometres).
   */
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
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "Date unknown";
    return date.toLocaleDateString("en-IN", { year: "numeric", month: "short" });
  }

  function describeNearestLandmark(lat, lng) {
    let closest = KATTANGAL_LANDMARKS[0];
    let minDist = Infinity;

    for (const lm of KATTANGAL_LANDMARKS) {
      const d = haversineDistanceMetres(lat, lng, lm.lat, lm.lng);
      if (d < minDist) {
        minDist = d;
        closest = lm;
      }
    }

    if (minDist < 120) {
      return `At ${closest.name}`;
    }
    return `Near ${closest.name} (~${formatDistance(minDist)})`;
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
  // 5. STORAGE & UI HELPERS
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
      ? "Searching Kattangal on Mapillary…"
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
      // Ignore restricted storage contexts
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
  // 6. MAPILLARY GRAPH API v4 — FETCHING KATTANGAL IMAGES
  // =========================================================
  async function queryMapillaryBbox(bboxCoords, token) {
    const url =
      "https://graph.mapillary.com/images?" +
      new URLSearchParams({
        bbox: bboxCoords.join(","),
        fields: "id,computed_geometry,geometry,is_pano,compass_angle,captured_at,sequence",
        limit: "500",
        access_token: token,
      }).toString();

    const response = await fetch(url);
    const payload = await response.json();

    if (!response.ok || payload.error) {
      const errMsg =
        payload?.error?.message ||
        "Mapillary API rejected the request. Check your Client Access Token.";
      throw new Error(errMsg);
    }

    const raw = Array.isArray(payload.data) ? payload.data : [];

    return raw
      .map((img) => {
        const coords = img.computed_geometry?.coordinates || img.geometry?.coordinates;
        if (!coords || coords.length < 2) return null;

        const lng = coords[0];
        const lat = coords[1];

        return {
          imageId: img.id,
          lat,
          lng,
          isPano: Boolean(img.is_pano),
          compassAngle: img.compass_angle ?? null,
          capturedAt: img.captured_at ?? null,
          sequence: img.sequence ?? null,
          name: describeNearestLandmark(lat, lng),
        };
      })
      .filter(Boolean);
  }

  /**
   * Picks 5 unique, spatially well-separated Mapillary images without repetition.
   */
  function selectDistinctRounds(pool, preferPano) {
    const ordered = preferPano
      ? [...shuffle(pool.filter((i) => i.isPano)), ...shuffle(pool.filter((i) => !i.isPano))]
      : shuffle(pool);

    const chosen = [];
    const usedIds = new Set();
    const usedSequences = new Set();

    // Pass 1: Prefer distinct capture sequences & >= 100m spacing
    for (const item of ordered) {
      if (chosen.length >= CONFIG.TOTAL_ROUNDS) break;
      if (item.sequence && usedSequences.has(item.sequence)) continue;

      const tooClose = chosen.some(
        (c) =>
          haversineDistanceMetres(c.lat, c.lng, item.lat, item.lng) <
          CONFIG.MIN_ROUND_SEPARATION_M
      );
      if (tooClose) continue;

      chosen.push(item);
      usedIds.add(item.imageId);
      if (item.sequence) usedSequences.add(item.sequence);
    }

    // Pass 2: Relax sequence constraint, keep >= 100m spacing
    for (const item of ordered) {
      if (chosen.length >= CONFIG.TOTAL_ROUNDS) break;
      if (usedIds.has(item.imageId)) continue;

      const tooClose = chosen.some(
        (c) =>
          haversineDistanceMetres(c.lat, c.lng, item.lat, item.lng) <
          CONFIG.MIN_ROUND_SEPARATION_M
      );
      if (tooClose) continue;

      chosen.push(item);
      usedIds.add(item.imageId);
    }

    // Pass 3: Fallback — top up with any remaining unique images
    for (const item of ordered) {
      if (chosen.length >= CONFIG.TOTAL_ROUNDS) break;
      if (usedIds.has(item.imageId)) continue;
      chosen.push(item);
      usedIds.add(item.imageId);
    }

    return chosen;
  }

  async function fetchKattangalRounds() {
    const token = dom.tokenInput.value.trim();
    if (!token) {
      throw new Error("Please enter your free Mapillary Client Access Token first.");
    }

    state.accessToken = token;
    try {
      localStorage.setItem(CONFIG.STORAGE_KEYS.TOKEN, token);
    } catch {
      // Ignore storage error
    }

    const selectedZone = dom.zoneSelect.value;
    const preferPano = dom.preferPanoToggle.checked;
    const cacheKey = `${selectedZone}:${token.slice(0, 16)}`;

    let pool = state.poolCache[cacheKey];

    if (!pool) {
      const zoneCfg = CONFIG.BBOXES[selectedZone];
      setStartLoading(true, `Querying Mapillary imagery in ${zoneCfg.label}…`);
      pool = await queryMapillaryBbox(zoneCfg.coords, token);

      // Auto-expand from Core Kattangal to Greater Kattangal if coverage is sparse
      if (pool.length < CONFIG.TOTAL_ROUNDS && selectedZone === "core") {
        setStartLoading(
          true,
          `Only ${pool.length} captures in core Kattangal — expanding to Chathamangalam & Poolacode…`
        );
        pool = await queryMapillaryBbox(CONFIG.BBOXES.greater.coords, token);
      }

      if (pool.length < CONFIG.TOTAL_ROUNDS) {
        throw new Error(
          `Mapillary returned only ${pool.length} street-level captures in the Kattangal area. You can contribute 360° photos of Kattangal via the Mapillary mobile app to expand coverage!`
        );
      }

      state.poolCache[cacheKey] = pool;
    }

    return selectDistinctRounds(pool, preferPano);
  }

  // =========================================================
  // 7. MAPILLARYJS 4.1.2 VIEWER LIFECYCLE
  // =========================================================
  function destroyMapillaryViewer() {
    if (state.mapillaryViewer) {
      try {
        state.mapillaryViewer.remove();
      } catch {
        // Safe cleanup
      }
      state.mapillaryViewer = null;
    }
    dom.mapillaryContainer.innerHTML = "";
  }

  function mountMapillaryViewer(roundItem) {
    destroyMapillaryViewer();

    dom.viewerLoading.classList.remove("hidden");
    dom.viewerLoadingText.textContent = roundItem.isPano
      ? "Loading 360° Mapillary panorama…"
      : "Loading Mapillary street-level capture…";

    dom.hudCaptureTag.textContent = roundItem.isPano ? "360° Pano" : "Street View";

    const { Viewer } = window.mapillary;

    state.mapillaryViewer = new Viewer({
      accessToken: state.accessToken,
      container: "mapillary-viewer",
      imageId: roundItem.imageId,
      component: {
        cover: false,
        bearing: true,
        direction: true, // Lets player step forward/back along the road
        zoom: true,
        sequence: false, // Hides auto-play slider
        attribution: true,
      },
    });

    state.mapillaryViewer.on("image", () => {
      dom.viewerLoading.classList.add("hidden");
    });

    // Ensure WebGL canvas fills viewport cleanly
    setTimeout(() => {
      if (state.mapillaryViewer) state.mapillaryViewer.resize();
      dom.viewerLoading.classList.add("hidden");
    }, 1600);
  }

  // =========================================================
  // 8. LEAFLET MAPS (GUESS, RESULT, SUMMARY)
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
  // 9. TIMER & CORE GAME FLOW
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
      showStartError(err?.message || "Failed to fetch Kattangal imagery from Mapillary.");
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
    mountMapillaryViewer(roundItem);
    initGuessMap();
    startRoundTimer();
  }

  function submitGuess(isTimeout = false) {
    if (!state.currentGuess && !isTimeout) return;

    clearRoundTimer();
    destroyMapillaryViewer();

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
  // 10. EVENT LISTENERS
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

  dom.startGameBtn.addEventListener("click", startNewGame);
  dom.confirmGuessBtn.addEventListener("click", () => submitGuess(false));
  dom.nextRoundBtn.addEventListener("click", advanceAfterResult);
  dom.playAgainBtn.addEventListener("click", startNewGame);

  dom.resetSpotBtn.addEventListener("click", () => {
    const loc = state.rounds[state.currentRoundIndex];
    if (loc && state.mapillaryViewer) {
      state.mapillaryViewer.moveTo(loc.imageId).catch(() => {});
    }
  });

  const returnToMenu = () => {
    clearRoundTimer();
    destroyMapillaryViewer();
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
    if (state.mapillaryViewer && !dom.screens.game.classList.contains("hidden")) {
      state.mapillaryViewer.resize();
    }
  });

  // Boot
  loadSavedPreferences();
  showScreen("start");
})();
