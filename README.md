<img width="1046" height="681" alt="image" src="https://github.com/user-attachments/assets/a72491ab-4241-456a-8138-30fbd8fdb9cd" /># KattangalGuessr

A web-based GeoGuessr-inspired location guessing game set in Kattangal, NIT Calicut, and Chathamangalam (Calicut, Kerala). Built for the GDSC Web Development Induction Task (Problem 1).

Players are dropped into 5 randomly selected, real street-level locations around Kattangal, inspect their surroundings, place a pin on an interactive guess map, and earn up to 5,000 points per round based on their accuracy.

## Features
* **Interactive Street-Level Viewer:** Displays real Kattangal street-level imagery with drag-to-pan, zoom, and view-reset controls via **Pannellum 2.5.7** (with automatic fallback to a zero-CORS pan/zoom stage and Mapillary's official photo-only embed viewer).
* **Interactive Guess Map:** Powered by **Leaflet 1.9.4** and **OpenStreetMap** tiles, supporting click-to-place and drag-to-adjust markers, an expandable desktop mini-map (`M` shortcut), and a slide-up drawer on mobile.
* **Haversine Distance Calculation:** Computes exact great-circle distance in metres between the guessed pin and the actual capture coordinates.
* **Locality-Calibrated Scoring:** Awards up to 5,000 points per round using an exponential decay curve tuned for metres (with a 15 m GPS tolerance zone).
* **5-Round Non-Repeating Game Flow:** Randomly selects 5 distinct Kattangal localities per game with zero repetition using the Fisher–Yates shuffle.
* **Per-Round Result Screen:** Displays both the guessed and actual pins, a connecting polyline, exact distance, points earned, and an animated score bar.
* **Final Summary Screen:** Shows total score out of 25,000, Explorer Rank, average distance, best round, a combined 5-round overview map, a round-by-round breakdown table, and a **Play Again** option.
* **Responsive Design:** Fully playable on desktop and mobile screens.
### Bonus Extensions Implemented

* **Mapillary Integration:** Dynamically discovers and loads live crowdsourced street-level imagery across Kattangal, NIT Calicut, Chathamangalam, Malayamma, and Poolacode without paid APIs. 
* **Timed Mode:** Optional 60-second countdown timer per round that auto-submits the current pin when time expires.
* **Personal Best Persistence:** Saves the player's highest score locally via `localStorage`.
* **Live Website:** I have deployed the final game as a website

---
## How to get the API Key
1. Go to https://www.mapillary.com/dashboard/developers and sign up.
2. Click on the developer section in the sidebar, and then click the Register Application button.
3. Fill in the fields with any random info, in the fields asking for company website, just fill in any website URL(like "https://google.com"). The info you enter is totally irrelevant.
4. Enable the Read option and click register.
5. Finally, you can view your client secret in the dashboard.

<img width="620" height="917" alt="image" src="https://github.com/user-attachments/assets/ce800f9a-8b9d-4d42-8a33-62c3e4814d37" />



## How to Play
### Localhost
1. Clone the repository
2. Navigate to the docs directory and setup a live server with index.html as the root page(You can either use the VS Code extension or launch a python server)
3. Go to the port where the live server is launched.
4. Enter the API Key and play.

### Website
1. Go to https://anandakrishnan18.github.io/GDG-Kattangal-Guessr/
2. Enter the API Key (Client Access Token) and hit Play

**IMPORTANT: If the images are not loading, try switching from public wifi to Mobile data/Hotspot.**
---

## Tech Stack & Libraries

| Layer | Technology / Library | Purpose |
| :--- | :--- | :--- |
| **Structure** | HTML5 | Four-screen semantic layout (Start, Gameplay, Round Result, Final Summary) |
| **Styling** | CSS3 (Custom Properties, Grid, Flexbox) | Expandable desktop map, and mobile slide-up drawer |
| **Logic** | Vanilla JavaScript (ES6+) | Game state, Fisher–Yates shuffle, Haversine math |
| **Imagery Source** | Mapillary Vector Tiles (`mly1_public`) & Graph API v4 | Free, live street-level imagery discovery and metadata across Kattangal |
| **Image Viewer** | Pannellum `2.5.7` (via cdnjs) | WebGL-accelerated panoramic and bounded static image viewer |
| **Interactive Map** | Leaflet `1.9.4` (via jsDelivr) + OpenStreetMap | Free, keyless interactive mapping, markers, polylines, and bounds fitting |
---

## Key Algorithms & Technical Implementation

### 1. Random 5-Round Selection (Fisher–Yates Shuffle)

To guarantee 5 unique locations per game without repetition, `KATTANGAL_LOCATIONS` (19 verified coordinates across Kattangal, NITC, and Chathamangalam) is copied and shuffled using the unbiased **Fisher–Yates shuffle** in $`O(n)`$ time. Each shuffled locality is matched to a live Mapillary street capture within 450 m, while enforcing at least **100 m** of separation between rounds so no two rounds occur on the same street corner.

### 2. Distance Calculation (Haversine Formula)

Given the guessed coordinate $`(\phi_1, \lambda_1)`$ and actual coordinate $`(\phi_2, \lambda_2)`$ in radians on Earth's sphere ($`R = 6,371,000\text{ m}`$):

```math
a = \sin^2\left(\frac{\Delta\phi}{2}\right) + \cos(\phi_1)\cos(\phi_2)\sin^2\left(\frac{\Delta\lambda}{2}\right)
```

```math
d = 2R \cdot \operatorname{atan2}\left(\sqrt{a}, \sqrt{1 - a}\right)
```

### 3. Metre-Calibrated Scoring Formula

Standard GeoGuessr decay curves span thousands of kilometres and would award nearly 5,000 points for any guess inside Kattangal. This implementation uses a **15 m GPS tolerance zone** (accounting for smartphone GPS drift) followed by exponential decay tuned to $`D_0 = 450\text{ m}`$:

```math
\text{Score}(d) = \begin{cases}
5000 & \text{if } d \le 15\text{ m} \\
\operatorname{round}\left(5000 \cdot e^{-\frac{d - 15}{450}}\right) & \text{if } 15\text{ m} < d < 3500\text{ m} \\
0 & \text{if } d \ge 3500\text{ m}
\end{cases}
```

| Distance from Actual Spot | Score Awarded |
| :--- | :--- |
| ≤ 15 m | **5,000 pts** (Perfect) |
| 50 m | ≈ 4,626 pts |
| 100 m | ≈ 4,140 pts |
| 250 m | ≈ 2,965 pts |
| 500 m | ≈ 1,702 pts |
| 1,000 m | ≈ 560 pts |
| ≥ 3,500 m | 0 pts |

### 4. Pure-JS Mapbox Vector Tile (MVT v2) Decoder

Instead of relying solely on Mapillary's `/images?bbox=` Graph search endpoint, `app.js` fetches zoom-14 `mly1_public` coverage vector tiles directly from `tiles.mapillary.com` (the same data source used by the official Mapillary web app) and decodes the protobuf `image` point layer in vanilla JavaScript using `BigInt` to preserve 64-bit Mapillary image IDs.

---

## Implementation Notes & Challenges

* **Mapillary Graph `/images?bbox=` Returning Empty Results:** Initial queries to `graph.mapillary.com/images?bbox=...` returned `0` captures despite visible coverage on Mapillary's website. Switching to a pure-JS protobuf decoder on `tiles.mapillary.com/maps/vtp/mly1_public/2/14/{x}/{y}` immediately resolved 750+ captures in Core Kattangal and 4,500+ across the wider corridor.
* **Flat Street Captures vs. 360° Panoramas:** Auditing all 4,595 Mapillary captures in the Kattangal–Chathamangalam–Mukkam corridor showed 0 true 360° equirectangular panoramas (`is_pano: true`). The viewer pipeline was engineered to handle flat street captures cleanly with bounded pan/zoom and Mapillary's photo-only embed fallback.
* **Campus/Institutional Wi-Fi & `fbcdn.net`:** Mapillary serves its viewer assets and street photos from Meta's CDN (`fbcdn.net`). Networks that block Facebook/Meta domains will time out (`ERR_CONNECTION_TIMED_OUT`) when loading imagery; switching to a mobile hotspot or enabling Secure DNS resolves this.
* **WebGL & Leaflet Lifecycle Hygiene:** Pannellum instances are explicitly destroyed between rounds to prevent WebGL context leaks, and `map.invalidateSize()` is called after every screen or drawer transition so Leaflet tiles never render clipped.

---

