const form = document.getElementById("tripForm");
const fromInput = document.getElementById("from");
const toInput = document.getElementById("to");
const priority = document.getElementById("priority");
const heading = document.getElementById("routeHeading");
const subheading = document.getElementById("routeSub");
const results = document.getElementById("routeResults");
const toast = document.getElementById("toast");
let toastTimer;
let lastTrip = null; // last calculated trip
let selectedMode = null;
let isLoading = false;
const placeCache = new Map();
let lastGeocodeAt = 0;

let routes = [
  {
    mode: "train",
    icon: "🚆",
    name: "Train + Walk",
    minutes: 38,
    fare: "₱35–₱55",
    fareLow: 35,
    fareHigh: 55,
    transfers: 1,
    tag: "Rail",
    desc: "A steady ride with a short walk at each end.",
    color: "lime",
  },
  {
    mode: "bus",
    icon: "🚌",
    name: "Bus",
    minutes: 52,
    fare: "₱15–₱30",
    fareLow: 15,
    fareHigh: 30,
    transfers: 0,
    tag: "Budget",
    desc: "A city bus along the main roads.",
    color: "blue",
  },
  {
    mode: "car",
    icon: "🚗",
    name: "Motorcycle / Car",
    minutes: 45,
    fare: "₱20–₱40",
    fareLow: 20,
    fareHigh: 40,
    transfers: 0,
    tag: "Flexible",
    desc: "Door-to-door ride. Low price is motorcycle, high price is car.",
    color: "orange",
  },
];

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

/* ---------- Time format ---------- */
// 59 and below: "59 min". 60 and above: "1 hr", "1 hr 5 min"
function formatDuration(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (!hours) return `${mins} min`;
  return mins ? `${hours} hr ${mins} min` : `${hours} hr`;
}

/* ---------- Google Maps ---------- */
// origin/destination: "lat,lon" of the matched places, so map and fare agree.
// pinned: the place names that were actually found, so you can check them.
function updateGoogleMaps(origin, destination, title, pinned) {
  const o = encodeURIComponent(origin);
  const d = encodeURIComponent(destination);

  document.getElementById("googleMap").src =
    `https://www.google.com/maps?saddr=${o}&daddr=${d}&hl=en&output=embed`;
  document.getElementById("mapTitle").textContent = title;
  document.getElementById("mapDescription").textContent =
    `Pinned as: ${pinned}. Wrong spot? Add the city, e.g. "Cubao, Quezon City". ` +
    "Open in Google Maps for live directions and traffic.";

  const base = `https://www.google.com/maps/dir/?api=1&origin=${o}&destination=${d}&hl=en`;
  document.getElementById("openDirections").href = base;
  document.getElementById("openTransit").href = `${base}&travelmode=transit`;
  document.getElementById("openWalking").href = `${base}&travelmode=walking`;
}

/* ---------- Distance (OpenStreetMap, no API key) ---------- */
async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("network");
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- Metro Manila only ---------- */
// Outer search box around Metro Manila
const AREA = { left: 120.9, top: 14.79, right: 121.14, bottom: 14.34 };
const inArea = (p) =>
  p.lat <= AREA.top &&
  p.lat >= AREA.bottom &&
  p.lon >= AREA.left &&
  p.lon <= AREA.right;

// The box also touches Cavite, Rizal, Bulacan and Laguna Bay, so a place must
// also fall inside this rough outline of Metro Manila ([lon, lat] points).
const NCR_OUTLINE = [
  [120.93, 14.725],
  [120.945, 14.765],
  [120.99, 14.78],
  [121.03, 14.79],
  [121.07, 14.775],
  [121.11, 14.75],
  [121.125, 14.69],
  [121.125, 14.63],
  [121.115, 14.595],
  [121.105, 14.555],
  [121.09, 14.5],
  [121.075, 14.43],
  [121.045, 14.35],
  [121.0, 14.36],
  [120.985, 14.4],
  [120.965, 14.43],
  [120.955, 14.5],
  [120.955, 14.55],
  [120.95, 14.6],
  [120.92, 14.64],
  [120.915, 14.69],
];
function insideOutline(p) {
  let inside = false;
  for (let i = 0, j = NCR_OUTLINE.length - 1; i < NCR_OUTLINE.length; j = i++) {
    const [xi, yi] = NCR_OUTLINE[i];
    const [xj, yj] = NCR_OUTLINE[j];
    if (
      yi > p.lat !== yj > p.lat &&
      p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

// If OpenStreetMap gives a region, it must say Metro Manila (NCR)
const NCR = /metro manila|national capital region|\bncr\b|PH-00/i;
function inMetroManila(item) {
  const point = { lat: Number(item.lat), lon: Number(item.lon) };
  if (!inArea(point)) return false;
  const address = item.address || {};
  const hasRegion = address.region || address.state;
  if (hasRegion) return NCR.test(Object.values(address).join(" "));
  return insideOutline(point);
}

/* ---------- Built-in Metro Manila places ---------- */
// Used first for well-known places and as a backup when OpenStreetMap finds
// nothing. [names, lat, lon, label]. Coordinates are approximate.
const PLACES = [
  // Cities
  [["manila", "city of manila"], 14.5995, 120.9842, "Manila"],
  [["quezon city", "quezon", "qc"], 14.676, 121.0437, "Quezon City"],
  [["makati", "makati city"], 14.5547, 121.0244, "Makati"],
  [["taguig", "taguig city"], 14.5176, 121.0509, "Taguig"],
  [["pasig", "pasig city"], 14.5764, 121.0851, "Pasig"],
  [["mandaluyong"], 14.5794, 121.0359, "Mandaluyong"],
  [["san juan", "san juan city"], 14.6019, 121.0355, "San Juan"],
  [["marikina", "marikina city"], 14.6507, 121.1029, "Marikina"],
  [["pasay", "pasay city"], 14.5378, 121.0014, "Pasay"],
  [["paranaque", "paranaque city"], 14.4793, 121.0198, "Parañaque"],
  [["las pinas", "las pinas city"], 14.4445, 120.9939, "Las Piñas"],
  [["muntinlupa", "muntinlupa city"], 14.4081, 121.0415, "Muntinlupa"],
  [["caloocan", "caloocan city"], 14.65, 120.983, "Caloocan"],
  [["malabon", "malabon city"], 14.6625, 120.957, "Malabon"],
  [["navotas", "navotas city"], 14.6667, 120.9417, "Navotas"],
  [["valenzuela", "valenzuela city"], 14.7011, 120.983, "Valenzuela"],
  [["pateros"], 14.5443, 121.0687, "Pateros"],
  // Taguig / Makati / Pasay
  [
    [
      "bgc",
      "bonifacio global city",
      "global city",
      "fort bonifacio",
      "bgc taguig",
    ],
    14.5494,
    121.0509,
    "Bonifacio Global City, Taguig",
  ],
  // Approximate (5th value): only used if the real place cannot be found
  [
    [
      "sti global city",
      "sti bgc",
      "sti academic center global city",
      "sti college global city",
      "sti academic center bgc",
    ],
    14.551,
    121.048,
    "STI Global City, BGC, Taguig (approximate)",
    true,
  ],
  [["mckinley hill"], 14.532, 121.054, "McKinley Hill, Taguig"],
  [
    ["one ayala", "ayala one", "one ayala makati"],
    14.549,
    121.028,
    "One Ayala, Makati",
  ],
  [
    ["ayala", "ayala center", "greenbelt", "glorietta"],
    14.5495,
    121.0245,
    "Ayala Center, Makati",
  ],
  [
    ["ayala avenue", "makati cbd", "makati central business district"],
    14.556,
    121.024,
    "Ayala Avenue, Makati",
  ],
  [["poblacion makati", "poblacion"], 14.565, 121.0305, "Poblacion, Makati"],
  [
    ["rockwell", "rockwell center"],
    14.5649,
    121.0368,
    "Rockwell Center, Makati",
  ],
  [["makati medical center"], 14.5599, 121.0145, "Makati Medical Center"],
  [
    ["sm mall of asia", "mall of asia", "moa"],
    14.5352,
    120.9822,
    "SM Mall of Asia, Pasay",
  ],
  [["aseana", "aseana city"], 14.523, 120.99, "Aseana City, Parañaque"],
  [
    ["pitx", "paranaque integrated terminal exchange"],
    14.5093,
    120.9912,
    "PITX, Parañaque",
  ],
  [["baclaran"], 14.534, 120.998, "Baclaran, Pasay"],
  [
    ["naia", "naia terminal 3", "ninoy aquino international airport"],
    14.5122,
    121.0178,
    "NAIA Terminal 3, Pasay",
  ],
  [
    ["alabang", "alabang town center"],
    14.4217,
    121.0318,
    "Alabang, Muntinlupa",
  ],
  [
    ["filinvest city", "filinvest corporate city"],
    14.4147,
    121.037,
    "Filinvest City, Muntinlupa",
  ],
  [["sm southmall", "southmall"], 14.435, 121.01, "SM Southmall, Las Piñas"],
  [["bicutan"], 14.4934, 121.045, "Bicutan, Taguig"],
  // Pasig / Mandaluyong / San Juan
  [["ortigas", "ortigas center"], 14.5866, 121.0614, "Ortigas Center, Pasig"],
  [["sm megamall", "megamall"], 14.5851, 121.0566, "SM Megamall, Mandaluyong"],
  [
    ["robinsons galleria", "galleria"],
    14.5896,
    121.0612,
    "Robinsons Galleria, Quezon City",
  ],
  [
    ["shaw boulevard", "shaw"],
    14.5813,
    121.0536,
    "Shaw Boulevard, Mandaluyong",
  ],
  [["kapitolyo"], 14.572, 121.061, "Kapitolyo, Pasig"],
  [
    ["eastwood", "eastwood city"],
    14.6093,
    121.0805,
    "Eastwood City, Quezon City",
  ],
  [
    ["greenhills", "greenhills san juan"],
    14.6026,
    121.0494,
    "Greenhills, San Juan",
  ],
  // Quezon City
  [
    ["cubao", "araneta city", "araneta center"],
    14.6203,
    121.0535,
    "Cubao, Quezon City",
  ],
  [
    ["sm north edsa", "sm north"],
    14.6566,
    121.0291,
    "SM North EDSA, Quezon City",
  ],
  [["trinoma"], 14.6544, 121.0332, "TriNoMa, Quezon City"],
  [
    ["quezon memorial circle", "memorial circle"],
    14.651,
    121.0495,
    "Quezon Memorial Circle",
  ],
  [
    ["up diliman", "university of the philippines diliman", "diliman"],
    14.6538,
    121.0685,
    "UP Diliman, Quezon City",
  ],
  [
    ["ateneo", "ateneo de manila", "loyola heights"],
    14.6395,
    121.078,
    "Ateneo de Manila, Quezon City",
  ],
  [["katipunan"], 14.634, 121.0733, "Katipunan, Quezon City"],
  [["tomas morato", "timog"], 14.629, 121.037, "Tomas Morato, Quezon City"],
  [
    ["fairview", "fairview quezon city"],
    14.7347,
    121.0585,
    "Fairview, Quezon City",
  ],
  [["novaliches"], 14.725, 121.036, "Novaliches, Quezon City"],
  [["batasan", "batasan hills"], 14.683, 121.097, "Batasan Hills, Quezon City"],
  // Manila
  [
    ["ust", "university of santo tomas", "espana"],
    14.6097,
    120.9894,
    "UST, Manila",
  ],
  [["intramuros"], 14.5896, 120.9747, "Intramuros, Manila"],
  [["rizal park", "luneta"], 14.5831, 120.9794, "Rizal Park, Manila"],
  [["ermita"], 14.5826, 120.9846, "Ermita, Manila"],
  [["malate"], 14.57, 120.989, "Malate, Manila"],
  [["divisoria"], 14.601, 120.971, "Divisoria, Manila"],
  [["quiapo"], 14.599, 120.983, "Quiapo, Manila"],
  [["binondo"], 14.6003, 120.975, "Binondo, Manila"],
  [["manila city hall"], 14.5906, 120.9815, "Manila City Hall"],
  [
    ["dlsu", "de la salle university", "taft avenue"],
    14.5648,
    120.9932,
    "De La Salle University, Manila",
  ],
  [["robinsons place manila"], 14.5788, 120.9827, "Robinsons Place Manila"],
  [
    ["pgh", "philippine general hospital"],
    14.577,
    120.986,
    "Philippine General Hospital, Manila",
  ],
  // Marikina / Caloocan
  [["monumento"], 14.6544, 120.9839, "Monumento, Caloocan"],
];

// Lower case, no accents or punctuation, and no "Metro Manila" / "Philippines"
const normalize = (text) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const cleanQuery = (text) => {
  let out = ` ${normalize(text)} `;
  for (let i = 0; i < 2; i++) {
    out = out.replace(
      / (metro manila|national capital region|ncr|philippines|ph) /g,
      " ",
    );
  }
  return out.trim();
};

const PLACE_INDEX = PLACES.flatMap(([names, lat, lon, label, approx]) =>
  names.map((name) => ({
    name: normalize(name),
    approx: Boolean(approx),
    point: { lat, lon, label },
  })),
).sort((a, b) => b.name.length - a.name.length);

// The whole name (or the part before the first comma) matches a known place
function localExact(query) {
  const whole = cleanQuery(query);
  const first = normalize(query.split(",")[0]);
  const hit = PLACE_INDEX.find(
    (p) => !p.approx && (p.name === whole || p.name === first),
  );
  return hit ? hit.point : null;
}

// A known place name appears somewhere inside what was typed
function localContains(query) {
  const text = ` ${cleanQuery(query)} `;
  const hit = PLACE_INDEX.find((p) => text.includes(` ${p.name} `));
  return hit ? hit.point : null;
}

/* ---------- Search on OpenStreetMap ---------- */
async function nominatim(query, bounded, limit = 8) {
  // Nominatim limit: 1 request per second
  const wait = 1100 - (Date.now() - lastGeocodeAt);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastGeocodeAt = Date.now();

  const box = `${AREA.left},${AREA.top},${AREA.right},${AREA.bottom}`;
  const area = bounded ? `&viewbox=${box}&bounded=1` : "";
  return fetchJson(
    `https://nominatim.openstreetmap.org/search?format=json&limit=${limit}&addressdetails=1&accept-language=en&countrycodes=ph${area}&q=${encodeURIComponent(query)}`,
  );
}

async function searchPlaces(query, bounded = true, limit = 8) {
  const data = await nominatim(query, bounded, limit);
  return data.filter(inMetroManila).map((item) => ({
    lat: Number(item.lat),
    lon: Number(item.lon),
    label: item.display_name.split(",").slice(0, 3).join(",").trim(),
    full: normalize(item.display_name),
  }));
}

/* ---------- Branches (STI, SM, Jollibee, Mercury Drug...) ---------- */
// OpenStreetMap names branches in different ways: "STI College Global City",
// "STI Academic Center Global City", and so on. So for "<name> <branch>" we
// list every Metro Manila place with that name and pick the best branch match.
const BRAND_NAMES = {
  sti: ["STI College", "STI Academic Center", "STI Education Systems"],
};
// Words that mean the same place when matching a branch
const BRANCH_SYNONYMS = {
  global: ["global", "bonifacio", "bgc", "taguig"],
  bgc: ["bgc", "bonifacio", "global", "taguig"],
  bonifacio: ["bonifacio", "bgc", "global", "taguig"],
  qc: ["qc", "quezon"],
};
const BRANCH_FILLER = new Set([
  "city",
  "branch",
  "campus",
  "college",
  "academic",
  "center",
  "centre",
  "the",
  "of",
  "in",
  "at",
]);

async function findBranch(query) {
  const words = cleanQuery(query).split(" ").filter(Boolean);
  if (words.length < 2) return null;
  const brand = words[0];
  const branchWords = words.slice(1).filter((word) => !BRANCH_FILLER.has(word));
  if (!branchWords.length) return null;

  const lists = BRAND_NAMES[brand] || [words[0]];
  let candidates = [];
  for (const name of lists) {
    candidates = candidates.concat(await searchPlaces(name, true, 40));
  }

  // Score = how many branch words appear in the place's full name
  const score = (place) =>
    branchWords.filter((word) =>
      (BRANCH_SYNONYMS[word] || [word]).some((alt) => place.full.includes(alt)),
    ).length;
  const best = candidates
    .map((place) => ({ place, points: score(place) }))
    .filter((item) => item.points === branchWords.length)
    .sort((a, b) => b.points - a.points)[0];
  return best ? best.place : null;
}

async function geocode(place) {
  const key = place.toLowerCase();
  if (placeCache.has(key)) return placeCache.get(key);

  // 1. Well-known places are matched right away
  let point = localExact(place);
  let networkFailed = false;

  // 2. Search OpenStreetMap, with and without "Metro Manila" added
  if (!point) {
    const queries = NCR.test(place)
      ? [place]
      : [place, `${place}, Metro Manila`];
    try {
      for (const query of queries) {
        const found = await searchPlaces(query);
        if (found.length) {
          point = found[0];
          break;
        }
      }
      // Looks like "<name> <branch>"? Find that branch of the name
      if (!point) point = await findBranch(place);
      // Still nothing? Search wider, then keep only Metro Manila results
      if (!point) {
        const found = await searchPlaces(queries[queries.length - 1], false);
        point = found[0];
      }
    } catch (error) {
      networkFailed = true;
      console.warn("Place search failed.", error);
    }
  }

  // 3. Backup: a known place or city named inside the text
  if (!point) point = localContains(place);

  if (!point) {
    if (networkFailed) throw new Error("network");
    // Is it a real place that is just outside Metro Manila?
    try {
      const anywhere = await nominatim(place, false);
      if (anywhere.length) throw new Error(`outside:${place}`);
    } catch (error) {
      if (error.message.startsWith("outside:")) throw error;
    }
    throw new Error(`notfound:${place}`);
  }

  placeCache.set(key, point);
  return point;
}

function straightLineKm(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) *
      Math.cos(rad(b.lat)) *
      Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

async function getDistanceKm(a, b) {
  try {
    const data = await fetchJson(
      `https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`,
    );
    if (data.code === "Ok") return data.routes[0].distance / 1000;
  } catch (error) {
    console.warn("Routing failed, using an estimate instead.", error);
  }
  return straightLineKm(a, b) * 1.3;
}

/* ---------- MRT / LRT coverage ---------- */
// Approximate station coordinates. Update this list when stations open.
const STATIONS = [
  ["LRT-1 FPJ", 14.6575, 121.0211],
  ["LRT-1 Balintawak", 14.6574, 121.004],
  ["LRT-1 Monumento", 14.6544, 120.9839],
  ["LRT-1 5th Avenue", 14.6444, 120.9836],
  ["LRT-1 R. Papa", 14.6361, 120.9823],
  ["LRT-1 Abad Santos", 14.6306, 120.9814],
  ["LRT-1 Blumentritt", 14.6227, 120.9829],
  ["LRT-1 Tayuman", 14.6167, 120.9827],
  ["LRT-1 Bambang", 14.6112, 120.9825],
  ["LRT-1 Doroteo Jose", 14.6054, 120.982],
  ["LRT-1 Carriedo", 14.5991, 120.9813],
  ["LRT-1 Central Terminal", 14.5928, 120.9816],
  ["LRT-1 United Nations", 14.5826, 120.9846],
  ["LRT-1 Pedro Gil", 14.5765, 120.9881],
  ["LRT-1 Quirino", 14.5703, 120.9916],
  ["LRT-1 Vito Cruz", 14.5634, 120.9948],
  ["LRT-1 Gil Puyat", 14.5542, 120.9971],
  ["LRT-1 Libertad", 14.5477, 120.9986],
  ["LRT-1 EDSA", 14.5388, 121.0006],
  ["LRT-1 Baclaran", 14.5343, 120.9983],
  ["LRT-1 Redemptorist-Aseana", 14.5303, 120.993],
  ["LRT-1 MIA Road", 14.5185, 120.993],
  ["LRT-1 PITX", 14.5093, 120.9912],
  ["LRT-1 Ninoy Aquino Avenue", 14.4999, 120.994],
  ["LRT-1 Dr. Santos", 14.4854, 120.989],
  ["LRT-2 Recto", 14.6035, 120.9834],
  ["LRT-2 Legarda", 14.6009, 120.9925],
  ["LRT-2 Pureza", 14.6017, 121.0052],
  ["LRT-2 V. Mapa", 14.6042, 121.0171],
  ["LRT-2 J. Ruiz", 14.6106, 121.0262],
  ["LRT-2 Gilmore", 14.6135, 121.0342],
  ["LRT-2 Betty Go-Belmonte", 14.6186, 121.0428],
  ["LRT-2 Cubao", 14.6227, 121.0527],
  ["LRT-2 Anonas", 14.628, 121.0647],
  ["LRT-2 Katipunan", 14.6311, 121.0725],
  ["LRT-2 Santolan", 14.6221, 121.086],
  ["LRT-2 Marikina-Pasig", 14.6204, 121.1003],
  ["MRT-3 North Avenue", 14.6521, 121.0323],
  ["MRT-3 Quezon Avenue", 14.6427, 121.0387],
  ["MRT-3 Kamuning", 14.6353, 121.0434],
  ["MRT-3 Cubao", 14.6195, 121.0511],
  ["MRT-3 Santolan-Annapolis", 14.6076, 121.0565],
  ["MRT-3 Ortigas", 14.5878, 121.0567],
  ["MRT-3 Shaw Boulevard", 14.5813, 121.0536],
  ["MRT-3 Boni", 14.5738, 121.0481],
  ["MRT-3 Guadalupe", 14.5668, 121.0454],
  ["MRT-3 Buendia", 14.5542, 121.0345],
  ["MRT-3 Ayala", 14.5491, 121.0279],
  ["MRT-3 Magallanes", 14.542, 121.0195],
  ["MRT-3 Taft Avenue", 14.5376, 121.0014],
];
// A place is covered if a station is this close (straight line)
const MAX_STATION_KM = 1.5;

// Where to change lines when the two stations are on different lines
const TRANSFER_POINTS = {
  "LRT-1|LRT-2": "Doroteo Jose ↔ Recto",
  "LRT-1|MRT-3": "EDSA ↔ Taft Avenue",
  "LRT-2|MRT-3": "Cubao",
};

function nearestStation(point) {
  return STATIONS.map(([name, lat, lon]) => ({
    name,
    lat,
    lon,
    km: straightLineKm(point, { lat, lon }),
  })).sort((a, b) => a.km - b.km)[0];
}

// Both pick-up and destination need a nearby station, and the two stations
// must be far enough apart to be worth a train ride
function trainCoverage(start, end) {
  const from = nearestStation(start);
  const to = nearestStation(end);
  const stationKm = straightLineKm(from, to);
  const available =
    from.km <= MAX_STATION_KM && to.km <= MAX_STATION_KM && stationKm >= 1.2;

  // "LRT-1 EDSA" → "LRT-1"
  const lineA = from.name.split(" ")[0];
  const lineB = to.name.split(" ")[0];
  const sameLine = lineA === lineB;
  const transferAt = sameLine
    ? null
    : TRANSFER_POINTS[[lineA, lineB].sort().join("|")];
  return {
    available,
    from: from.name,
    to: to.name,
    transfers: sameLine ? 0 : 1,
    transferAt,
    // Walking to the first station and from the last one (km, with a detour)
    walkKm: (from.km + to.km) * 1.3,
    // Distance on the train itself (km); longer when changing lines
    rideKm: stationKm * (sameLine ? 1.2 : 1.5),
  };
}

/* ---------- Price and time estimates ---------- */
// Fare: baseFare covers the first baseKm, then perKm for each extra km
function distanceFare(km, baseFare, baseKm, perKm) {
  return baseFare + Math.max(0, km - baseKm) * perKm;
}

function fareRange(low, high) {
  const a = Math.round(low);
  const b = Math.round(high);
  return a === b ? `₱${a}` : `₱${a}–₱${b}`;
}

function estimateRoutes(km, coverage) {
  const minutes = (distance, speedKph, extra) =>
    Math.round((distance / speedKph) * 60 + extra);

  // Train: based on LRT-1 (₱16.25 + ₱1.47/km, ₱20–₱55 single journey),
  // using the distance actually travelled on the train
  const trainLow = Math.min(55, Math.max(20, 16.25 + coverage.rideKm * 1.47));
  const trainHigh = Math.min(55, trainLow + 5);
  // City bus: ordinary to aircon (rates from Sept 28, 2026)
  const busLow = distanceFare(km, 15, 5, 2.49);
  const busHigh = distanceFare(km, 18, 5, 2.98);
  // Motorcycle taxi (pilot rate): ₱50 first 2 km, ₱10/km up to 7 km, then ₱15/km
  const motorcycle =
    50 + Math.max(0, Math.min(km, 7) - 2) * 10 + Math.max(0, km - 7) * 15;
  // Car (TNVS sedan): ₱65 + ₱15/km + ₱2/min, without surge or pickup fee
  const carMinutes = minutes(km, 20, 8);
  const car = 65 + km * 15 + carMinutes * 2;

  // Train: walk to the station (4.5 km/h), wait, ride (32 km/h), change lines
  const trainMinutes = Math.round(
    (coverage.walkKm / 4.5) * 60 +
      6 +
      (coverage.rideKm / 32) * 60 +
      coverage.transfers * 10,
  );

  // Train description names the real stations for this trip
  let trainDesc = "No MRT/LRT station covers this trip.";
  if (coverage.available) {
    trainDesc = coverage.transferAt
      ? `Board at ${coverage.from}, change lines at ${coverage.transferAt}, get off at ${coverage.to}.`
      : `Board at ${coverage.from}, get off at ${coverage.to}.`;
  }

  // Long bus trips usually need a second route
  const busTransfers = km > 15 ? 1 : 0;

  // Speeds and extra minutes (walking/waiting) are assumptions you can change
  const updates = {
    train: {
      available: coverage.available,
      desc: trainDesc,
      transfers: coverage.transfers,
      minutes: trainMinutes,
      fare: fareRange(trainLow, trainHigh),
      fareLow: Math.round(trainLow),
      fareHigh: Math.round(trainHigh),
    },
    bus: {
      desc: busTransfers
        ? "A long trip. You will likely need to change bus routes once."
        : "A city bus along the main roads. Routes vary, so check the sign.",
      transfers: busTransfers,
      minutes: minutes(km, 15, 10 + busTransfers * 10),
      fare: fareRange(busLow, busHigh),
      fareLow: Math.round(busLow),
      fareHigh: Math.round(busHigh),
    },
    car: {
      minutes: carMinutes,
      fare: fareRange(motorcycle, car),
      fareLow: Math.round(motorcycle),
      fareHigh: Math.round(car),
    },
  };
  return routes.map((route) => ({ ...route, ...updates[route.mode] }));
}

/* ---------- Display ---------- */
function renderRoutes() {
  const choice = priority.value;
  const sorted = [...routes];
  // Before a search there are no real numbers yet, so keep the default order
  if (lastTrip) {
    const midFare = (route) => (route.fareLow + route.fareHigh) / 2;
    const byFare = (a, b) => a.fareLow - b.fareLow || a.fareHigh - b.fareHigh;
    if (choice === "fast")
      sorted.sort((a, b) => a.minutes - b.minutes || byFare(a, b));
    if (choice === "cheap")
      sorted.sort((a, b) => byFare(a, b) || a.minutes - b.minutes);
    if (choice === "easy")
      sorted.sort((a, b) => a.transfers - b.transfers || a.minutes - b.minutes);
    if (choice === "balanced") {
      // Every transfer counts as 8 minutes and every ₱5 of fare as 1 minute
      const score = (route) =>
        route.minutes + route.transfers * 8 + midFare(route) / 5;
      sorted.sort((a, b) => score(a) - score(b));
    }
  }

  // Hide a route completely when it cannot be used for this trip
  const shown = sorted.filter((route) => route.available !== false);
  heading.textContent = `${shown.length} ${shown.length === 1 ? "way" : "ways"} to get there`;
  results.style.setProperty("--cols", shown.length);
  subheading.textContent = lastTrip
    ? `${lastTrip.from} → ${lastTrip.to} · about ${lastTrip.km.toFixed(1)} km · estimates only`
    : "Enter your locations to see time and price.";

  // Badges describe what each route is really best at for this trip
  const best = {
    cheapest: Math.min(...shown.map((route) => route.fareLow)),
    fastest: Math.min(...shown.map((route) => route.minutes)),
    fewest: Math.min(...shown.map((route) => route.transfers)),
    most: Math.max(...shown.map((route) => route.transfers)),
  };
  const badge = (route, index) => {
    if (!lastTrip) return route.tag;
    if (index === 0) return "Top match";
    if (route.fareLow === best.cheapest) return "Lowest cost";
    if (route.minutes === best.fastest) return "Fastest";
    if (route.transfers === best.fewest && best.fewest < best.most)
      return "Fewer transfers";
    return route.tag;
  };

  results.innerHTML = shown
    .map((route, index) => {
      const colorStyle =
        route.color === "lime" || (lastTrip && index === 0)
          ? ""
          : route.color === "blue"
            ? "color:var(--blue);background:#91b8ff20"
            : "color:var(--orange);background:#ff784f20";
      const time = lastTrip ? formatDuration(route.minutes) : "—";
      const fare = lastTrip ? route.fare : "—";
      return `<article class="route-card ${index === 0 ? "featured" : ""}" data-mode="${route.mode}">
      <div class="route-top"><div class="mode"><span class="mode-icon">${route.icon}</span>${route.name}</div><span class="tag" style="${colorStyle}">${badge(route, index)}</span></div>
      <div class="route-time">${time}</div>
      <p class="route-desc">${route.desc}</p>
      <div class="route-meta"><span>Estimated fare</span><span>${fare}</span></div>
      <div class="route-meta"><span>Transfers</span><strong>${route.transfers}</strong></div>
      <button class="btn btn-secondary" onclick="chooseRoute('${route.mode}')">Choose this route</button>
    </article>`;
    })
    .join("");

  // Timeline follows the chosen route, or the top card if none is chosen
  renderTimeline(
    shown.find((route) => route.mode === selectedMode) || shown[0],
  );
}

function renderTimeline(route) {
  const list = document.getElementById("stopList");
  const note = document.getElementById("timelineNote");
  list.textContent = "";
  if (!lastTrip) {
    note.textContent = "Compare routes to see your departure and arrival time.";
    return;
  }

  const now = new Date();
  const arrival = new Date(now.getTime() + route.minutes * 60000);
  const clock = (date) =>
    date.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Asia/Manila",
    });

  note.textContent = `${route.name} · ${formatDuration(route.minutes)} if you leave now (Philippine time).`;
  [
    ["📍", "Leave your starting point", lastTrip.from, clock(now), "Start"],
    [
      "🏁",
      "Arrive at your destination",
      lastTrip.to,
      clock(arrival),
      "Arrival",
    ],
  ].forEach(([icon, title, place, time, label]) => {
    const stop = document.createElement("div");
    stop.className = "stop";
    stop.innerHTML =
      '<div class="stop-icon"></div><div><strong></strong><small></small></div><div class="stop-time"><span></span><small></small></div>';
    stop.querySelector(".stop-icon").textContent = icon;
    stop.querySelector("strong").textContent = title;
    stop.querySelector("strong + small").textContent = place;
    stop.querySelector(".stop-time span").textContent = time;
    stop.querySelector(".stop-time small").textContent = label;
    list.append(stop);
  });
}

function resetMap() {
  document.getElementById("googleMap").src =
    "https://www.google.com/maps?q=Quezon+City%2C+Metro+Manila&hl=en&output=embed";
  document.getElementById("mapTitle").textContent = "Explore your commute";
  document.getElementById("mapDescription").textContent =
    "The map preview updates after you compare a trip.";
  const base = "https://www.google.com/maps/dir/?api=1&hl=en";
  document.getElementById("openDirections").href = base;
  document.getElementById("openTransit").href = `${base}&travelmode=transit`;
  document.getElementById("openWalking").href = `${base}&travelmode=walking`;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isLoading) return;
  const from = fromInput.value.trim();
  const to = toInput.value.trim();
  if (!from || !to) {
    showToast("Add both a starting point and destination.");
    return;
  }
  if (from.toLowerCase() === to.toLowerCase()) {
    showToast("Starting point and destination are the same.");
    return;
  }

  isLoading = true;
  showToast("Calculating your route...");

  try {
    const start = await geocode(from);
    const end = await geocode(to);
    if (straightLineKm(start, end) < 0.15) throw new Error("same");
    const km = await getDistanceKm(start, end);
    routes = estimateRoutes(km, trainCoverage(start, end));
    // Show the names exactly as you typed them
    lastTrip = { from, to, km };
    selectedMode = null;
    updateGoogleMaps(
      `${start.lat},${start.lon}`,
      `${end.lat},${end.lon}`,
      `${from} → ${to}`,
      `${start.label} → ${end.label}`,
    );
    renderRoutes();
    document
      .getElementById("routes")
      .scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("Estimated time and fare updated.");
  } catch (error) {
    // Never show old prices or an old map as if they were for the new destination
    lastTrip = null;
    resetMap();
    renderTimeline();
    heading.textContent = "No results";
    const msg = error.message || "";
    let text = "Could not get the distance. Please try again.";
    if (msg.startsWith("notfound:"))
      text = `Could not find "${msg.slice(9)}" in Metro Manila. Try adding the city, e.g. "Cubao, Quezon City".`;
    else if (msg.startsWith("outside:"))
      text = `"${msg.slice(8)}" is outside Metro Manila. ROAM only covers Metro Manila.`;
    else if (msg === "same")
      text =
        "Your starting point and destination are too close together. Try a different destination.";
    else if (msg === "network")
      text =
        "Could not reach the map service. Check your internet connection and try again.";
    subheading.textContent = text;
    results.innerHTML = "";
    showToast("Route could not be calculated.");
  } finally {
    isLoading = false;
  }
});

priority.addEventListener("change", () => {
  if (results.innerHTML.trim()) renderRoutes();
});

/* ---------- Demo booking (saved in this browser only) ---------- */
const bookingPanel = document.getElementById("myBooking");
const successDialog = document.getElementById("successDialog");
const BOOKING_KEY = "roamBooking";

// Made-up details for the demo. "DEMO" keeps them from looking real.
function sampleDetails() {
  const number = String(Math.floor(1000 + Math.random() * 9000));
  const names = ["Alex Sample", "Sam Sample", "Chris Sample", "Jamie Sample"];
  return {
    driver: names[Math.floor(Math.random() * names.length)],
    plate: `DEMO ${number}`,
  };
}

function fillDetails(list, booking) {
  list.textContent = "";
  const rows = [
    ["Route", booking.route],
    ["Driver", booking.driver],
    ["Plate number", booking.plate],
    ["Pick-up", booking.from],
    ["Destination", booking.to],
    ["Departure", booking.departure],
    ["Arrival", booking.arrival],
    ["Travel time", booking.time],
    ["Estimated fare", booking.fare],
    ["Booked on", booking.bookedAt],
  ];
  rows
    .filter(([, value]) => value)
    .forEach(([label, value]) => {
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = label;
      detail.textContent = value;
      list.append(term, detail);
    });
}

function showBooking(booking) {
  bookingPanel.hidden = !booking;
  if (booking) {
    document.getElementById("bookingTitle").textContent = "Your ride";
    fillDetails(document.getElementById("bookingDetails"), booking);
  }
}

function saveBooking(booking) {
  try {
    if (booking) localStorage.setItem(BOOKING_KEY, JSON.stringify(booking));
    else localStorage.removeItem(BOOKING_KEY);
  } catch (error) {
    console.warn("Could not save the booking.", error);
  }
}

function chooseRoute(mode) {
  if (isLoading) return;
  if (!lastTrip) {
    showToast("Enter your locations and compare routes first.");
    document.getElementById("planner").scrollIntoView({ behavior: "smooth" });
    return;
  }
  const route = routes.find((item) => item.mode === mode);
  selectedMode = mode;
  renderTimeline(route);

  // Bus and train are not booked: show only destination, time and fare
  if (mode !== "car") {
    showDialog({
      title: `${route.name} selected!`,
      note: "No booking needed. Just pay when you board.",
      button: "Got it",
      details: {
        from: lastTrip.from,
        to: lastTrip.to,
        time: formatDuration(route.minutes),
        fare: route.fare,
      },
      scroll: false,
    });
    return;
  }

  const now = new Date();
  const clock = (date) =>
    date.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Asia/Manila",
    });
  const booking = {
    ...sampleDetails(),
    departure: clock(now),
    arrival: clock(new Date(now.getTime() + route.minutes * 60000)),
    route: route.name,
    from: lastTrip.from,
    to: lastTrip.to,
    time: formatDuration(route.minutes),
    fare: route.fare,
    bookedAt: new Date().toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Manila",
    }),
  };
  saveBooking(booking);
  showBooking(booking);
  showDialog({
    title: "Route selected!",
    note: "Demo booking only. Nothing is actually reserved.",
    button: "View my booking",
    details: booking,
    scroll: true,
  });
}

let scrollToBooking = false;

function showDialog({ title, note, button, details, scroll }) {
  document.getElementById("successTitle").textContent = title;
  document.getElementById("successNote").textContent = note;
  document.getElementById("successClose").textContent = button;
  fillDetails(document.getElementById("successDetails"), details);
  scrollToBooking = scroll;
  successDialog.showModal();
}

successDialog.addEventListener("close", () => {
  if (scrollToBooking) {
    bookingPanel.scrollIntoView({ behavior: "smooth", block: "center" });
  }
});

document.getElementById("cancelBooking").addEventListener("click", () => {
  saveBooking(null);
  showBooking(null);
  showToast("Booking cancelled.");
});

try {
  const saved = JSON.parse(localStorage.getItem(BOOKING_KEY));
  // Drop old bus bookings saved by an earlier version
  if (saved && saved.route === "Bus") saveBooking(null);
  else showBooking(saved);
} catch (error) {
  console.warn("Could not load the saved booking.", error);
}
window.chooseRoute = chooseRoute;

renderRoutes();

/* ---------- Dark dropdown for "My priority" ---------- */
(function () {
  const box = document.getElementById("priorityDropdown");
  const button = document.getElementById("priorityButton");
  const list = box.querySelector(".dropdown-list");

  [...priority.options].forEach((option) => {
    const item = document.createElement("li");
    item.setAttribute("role", "option");
    item.dataset.value = option.value;
    item.textContent = option.textContent;
    list.append(item);
  });

  function close() {
    list.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }

  function mark() {
    list.querySelectorAll("li").forEach((item) => {
      item.setAttribute("aria-selected", item.dataset.value === priority.value);
    });
  }

  function choose(value) {
    priority.value = value;
    button.textContent = priority.selectedOptions[0].textContent;
    mark();
    close();
    priority.dispatchEvent(new Event("change"));
  }

  button.addEventListener("click", () => {
    const open = list.hidden;
    list.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    mark();
  });
  list.addEventListener("click", (event) => {
    const item = event.target.closest("li");
    if (item) choose(item.dataset.value);
  });
  document.addEventListener("click", (event) => {
    if (!box.contains(event.target)) close();
  });
  box.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      close();
      button.focus();
    }
  });
})();
